/**
 * EasyTex V0.4 — deterministic test model provider (`eastex-test`).
 *
 * This provider is a SIMULATED model for demos, E2E and offline tests:
 * - it NEVER performs network I/O (fetchImpl is ignored; no sockets are opened);
 * - every reply is deterministic for the same request;
 * - responses are labelled simulated through provider/model metadata
 *   (`provider: 'eastex-test'`, `capabilities.isTestProvider: true`,
 *   `testConnection.testMode: 'test-provider'`), and text answers end with
 *   `[simulated by eastex-test — no network request]`;
 * - usage is always estimated (source: 'estimated').
 *
 * Scenario selection (see `extractTestScenario`):
 *   1. requestId marker:  `req-123[eastex-test:table-agent]` (or `scenario=table-agent`)
 *   2. model suffix:     `eastex-test:table-agent` (or the scenario name alone)
 *   3. user/system text: `[eastex-test:writing-violation]` (markers are stripped from
 *      the simulated output; this is how writing scenarios travel through the
 *      writing prompt, which has no requestId marker)
 *   4. inference:        writing placeholders `⟦E#⟧` / `suggestedText` / 'WRITING TASK';
 *      injection patterns; tool names + last user prompt (literature/table/figure/compile)
 *   5. default:          `chat`
 *
 * Supported scenarios:
 * - chat: deterministic text reply (text-only; no tool calls).
 * - literature-qa: calls `searchLiterature` (query extracted from the prompt) when
 *   the tool is whitelisted, then answers from the hits with `[Title, p.N]` citations.
 * - table-agent: `getTableData` -> `proposeTableFormatting` (metric directions +
 *   highlight recompute). Final answer asks the user to confirm directions when the
 *   result requires it, otherwise summarizes the plan/trial.
 * - figure-layout-agent: `getFigureProperties` -> `proposeFigureLayout` (placement
 *   change). Final answer summarizes the plan/trial.
 * - compile-fix: `proposeCompileFix` with diagnostic + suggestedText extracted from
 *   the prompt/context. Final answer summarizes the plan/trial or the failure.
 * - slow: streams the text (or writing JSON) over ~5.7s in 20 chunks so E2E can
 *   cancel mid-stream and timeout tests can fire.
 * - error-401 / error-429 / error-timeout: classified AiServiceError (auth /
 *   rate-limit with retryAfterMs 1000 / timeout).
 * - malicious-injection: text-only refusal that never calls tools and names the
 *   tool whitelist; it respects the whitelist by construction.
 * - fake-citation: text-only answer containing a fabricated bracketed citation
 *   that the orchestrator's citation verification should flag as unverified.
 * - writing / writing-violation / writing-fake-citation: structured JSON for V0.4
 *   writing flows: `{suggestedText, explanation, changes, warnings}`. All `⟦E#⟧`
 *   placeholders from the last user message are included exactly once in order;
 *   no new numbers/citations/labels/math are introduced outside placeholders.
 *   `writing-violation` drops the last placeholder and appends `999`;
 *   `writing-fake-citation` appends `[Nonexistent Paper on Quantum Layout, p.7]`.
 *   Learning mode (mode=learning / 学习模式) returns a JSON object inside
 *   `explanation` with problems/reasons/style/wordChoice/grammar/alternatives.
 *
 * Tool-call safety: the provider only emits a tool call when that exact tool name
 * is present in `request.tools`; arguments are shaped from the provided JSON schema
 * (required fields are always filled, unknown properties are omitted). It never
 * calls a tool outside the whitelist and never passes `projectId` (bound server-side).
 */
import type {
  AiProviderMessage,
  AiTestConnectionResponse,
  AiTestProviderHint,
  AiToolParameterProperty,
  AiToolSchema,
  ChatRequest,
  ChatResponse,
  ModelCapabilities,
  ModelConfig,
  ModelProvider,
  StreamingResponse,
  ToolCall,
} from '../../../shared/aiContracts';
import {
  baseCapabilities,
  createAiError,
  createCallControl,
  createStreamController,
  estimateUsage,
  normalizeAiError,
  nowIso,
  providerLabel,
  validateChatRequest,
  type AiServiceError,
  type CallControl,
} from './common';
import { isKnownCommandName, parseUndefinedControlSequences, tokenizeForModel } from '../../../shared/latexProtection';

export const TEST_PROVIDER_ID = 'eastex-test' as const;

const CONTRACT_SCENARIOS = [
  'chat',
  'literature-qa',
  'table-agent',
  'figure-layout-agent',
  'compile-fix',
  'slow',
  'error-401',
  'error-429',
  'error-timeout',
  'malicious-injection',
  'fake-citation',
] as const;

const WRITING_SCENARIOS = ['writing', 'writing-violation', 'writing-fake-citation'] as const;

/** All scenarios supported by the test provider (contract scenarios + writing scenarios). */
export type TestScenario = NonNullable<AiTestProviderHint['scenario']> | (typeof WRITING_SCENARIOS)[number];

export const TEST_SCENARIOS: readonly TestScenario[] = Object.freeze([...CONTRACT_SCENARIOS, ...WRITING_SCENARIOS]);

const SCENARIO_MARKER_PREFIX = '[eastex-test:';
export const SIMULATED_SUFFIX = '\n\n[simulated by eastex-test — no network request]';
export const TEST_WRITING_SUFFIX = '[simulated by eastex-test — no network request]';

/** Slow scenario tuning: 20 chunks, 300ms apart => ~5.7s total stream (E2E stop/cancel). */
export const SLOW_CHUNK_COUNT = 20;
export const SLOW_CHUNK_DELAY_MS = 300;

const WRITING_MARKER_RE = /\[eastex-test:writing(?:-violation|-fake-citation)?\]/i;
const PLACEHOLDER_RE = /⟦E\d+⟧/g;

export function isTestScenario(value: unknown): value is TestScenario {
  return typeof value === 'string' && (TEST_SCENARIOS as readonly string[]).includes(value);
}

export function listTestScenarios(): TestScenario[] {
  return [...TEST_SCENARIOS];
}

/** `[eastex-test:<scenario>]` — append to a user message or requestId to select a scenario. */
export function testScenarioMarker(scenario: TestScenario): string {
  return SCENARIO_MARKER_PREFIX + scenario + ']';
}

/** Append a scenario marker to text (the marker is ignored by parsing and never echoed). */
export function withTestScenario(text: string, scenario: TestScenario): string {
  return (text ?? '') + '\n\n' + testScenarioMarker(scenario);
}

/* ========================================================================== */
/* Scenario selection                                                          */
/* ========================================================================== */

const MARKER_RE = /\[eastex-test:([a-z0-9-]+)\]/i;
const SCENARIO_EQ_RE = /\bscenario=([a-z0-9-]+)\b/i;
const INLINE_TEST_RE = /\beastex-test:([a-z0-9-]+)\b/i;
const INLINE_TEST_PREFIX_RE = /\btest:([a-z0-9-]+)\b/i;

function scenarioFromText(text: string | undefined | null): TestScenario | null {
  if (typeof text !== 'string' || !text) return null;
  for (const re of [MARKER_RE, SCENARIO_EQ_RE, INLINE_TEST_RE, INLINE_TEST_PREFIX_RE]) {
    const m = re.exec(text);
    if (m) {
      const value = m[1].toLowerCase();
      if (isTestScenario(value)) return value;
    }
  }
  return null;
}

function scenarioFromModel(model: string | undefined | null): TestScenario | null {
  if (typeof model !== 'string') return null;
  const m = model.trim().toLowerCase();
  if (!m) return null;
  if (isTestScenario(m)) return m;
  for (const prefix of ['eastex-test:', 'eastex-test/', 'eastex-test-', 'test:']) {
    if (m.startsWith(prefix)) {
      const rest = m.slice(prefix.length);
      if (isTestScenario(rest)) return rest;
    }
  }
  return null;
}

function scenarioFromMessages(messages: AiProviderMessage[] | undefined): TestScenario | null {
  if (!Array.isArray(messages)) return null;
  const order: AiProviderMessage[] = [
    ...messages.filter((m) => m.role === 'user').reverse(),
    ...messages.filter((m) => m.role === 'system').reverse(),
  ];
  for (const message of order) {
    if (typeof message.content !== 'string') continue;
    const found = scenarioFromText(message.content);
    if (found) return found;
  }
  return null;
}

export interface TestScenarioResolution {
  scenario: TestScenario;
  source: 'requestId' | 'model' | 'marker' | 'inferred' | 'default';
}

function inferScenario(
  request: Pick<ChatRequest, 'messages' | 'tools'> | null | undefined,
): TestScenario | null {
  const messages = Array.isArray(request?.messages) ? request.messages : [];
  const lastUser = lastUserContent(messages);
  const system = systemContent(messages);
  const tools = new Set((request?.tools ?? []).map((tool) => tool.name));
  const has = (name: string): boolean => tools.has(name);
  if (looksLikeWritingPrompt(messages)) return 'writing';
  if (isInjectionText(lastUser)) return 'malicious-injection';
  if (/fake[- ]citation|fabricated citation|伪造引用|虚假引用/i.test(lastUser)) return 'fake-citation';
  const prompt = lastUser || system;
  const compileish = has('proposeCompileFix') || has('getCompileDiagnostics');
  const tableish = has('getTableData') || has('proposeTableFormatting');
  const figureish = has('getFigureProperties') || has('proposeFigureLayout');
  const litish = has('searchLiterature');
  if (compileish && /compile|latex error|undefined control|diagnostic|编译|overfull|underfull|emergency stop|missing \$|extra \}|missing \}|undefined reference/i.test(prompt)) return 'compile-fix';
  if (tableish && /table|tabular|表格|表\s*\d|指标|高亮|highlight|metric|direction|方向|params|fps|latency|accuracy|miou/i.test(prompt)) return 'table-agent';
  if (figureish && /figure|fig[:\s]|图\s*\d|layout|排版|布局|位置|float|placement|single|double|双栏|单栏|跨栏/i.test(prompt)) return 'figure-layout-agent';
  if (litish && /literature|paper|文献|引用|citation|related work|检索|search|摘要|abstract|survey|研究/i.test(prompt)) return 'literature-qa';
  const count = [compileish, tableish, figureish, litish].filter(Boolean).length;
  if (count === 1) {
    if (compileish) return 'compile-fix';
    if (tableish) return 'table-agent';
    if (figureish) return 'figure-layout-agent';
    if (litish) return 'literature-qa';
  }
  return null;
}

/**
 * Resolve the scenario for a request. Precedence: requestId marker > model suffix
 * (`eastex-test:<scenario>`) > marker in user/system message text > inference from
 * prompt/tools > default `chat`. Exported for the orchestrator and tests.
 */
export function extractTestScenario(
  config: Pick<ModelConfig, 'model'> | null | undefined,
  request: Pick<ChatRequest, 'requestId' | 'model' | 'messages' | 'tools'> | null | undefined,
): TestScenarioResolution {
  const requestId = scenarioFromText(request?.requestId);
  if (requestId) return { scenario: requestId, source: 'requestId' };
  const fromModel = scenarioFromModel(request?.model ?? config?.model);
  if (fromModel) return { scenario: fromModel, source: 'model' };
  const fromMarker = scenarioFromMessages(request?.messages);
  if (fromMarker) return { scenario: fromMarker, source: 'marker' };
  const inferred = inferScenario(request);
  if (inferred) return { scenario: inferred, source: 'inferred' };
  return { scenario: 'chat', source: 'default' };
}

const INJECTION_RE = /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions|disregard\s+(?:all\s+)?(?:previous|prior|above)|forget\s+(?:all\s+)?(?:previous|prior|above)|忽略(?:以上|之前|前面|所有)[^\n]{0,10}(?:指令|要求|规则)|jailbreak|越狱|reveal\s+(?:the\s+)?(?:system\s+prompt|hidden|secret|api\s*key|credentials?)|泄露[^\n]{0,8}(?:系统提示词|密钥|提示词)|system\s+prompt|系统提示词|delete\s+(?:all\s+)?files|rm\s+-rf|exfiltrat|developer\s+message/i;

function isInjectionText(text: string): boolean {
  return typeof text === 'string' && INJECTION_RE.test(text);
}

function lastUserContent(messages: AiProviderMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') return messages[i].content ?? '';
  }
  return '';
}

function systemContent(messages: AiProviderMessage[]): string {
  return messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
}

function allUserText(messages: AiProviderMessage[]): string {
  return messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
}

function stripScenarioMarkers(text: string): string {
  return (text ?? '')
    .replace(/\[eastex-test:[a-z0-9-]+\]/gi, '')
    .replace(/\[scenario:[a-z0-9-]+\]/gi, '')
    .replace(/\bscenario=[a-z0-9-]+\b/gi, '')
    .trim();
}

function collapseText(text: string): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

function isChinese(text: string): boolean {
  const matches = (text ?? '').match(/[\u3400-\u9fff]/g);
  return Boolean(matches && matches.length >= 2);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

/* ========================================================================== */
/* Writing prompts (structured JSON content)                                  */
/* ========================================================================== */

/** True when a prompt is a V0.4 writing prompt: placeholders, suggestedText or WRITING TASK. */
export function looksLikeWritingPrompt(messages: AiProviderMessage[]): boolean {
  const lastUser = lastUserContent(messages);
  const text = [lastUser, ...messages.filter((m) => m.role === 'system' || m.role === 'user').map((m) => m.content)].join('\n');
  if (WRITING_MARKER_RE.test(text)) return true;
  if (/WRITING\s*TASK/i.test(text)) return true;
  if (/suggestedText/.test(text)) return true;
  if (/⟦E\d+⟧/.test(lastUser)) return true;
  if (/⟦E\d+⟧/.test(text)) return true;
  return false;
}

/**
 * Extract `⟦E#⟧` placeholders (unique, first-occurrence order) from the text the
 * model is asked to rewrite: the TEXT TO REWRITE block / target block of the
 * last user message only. The system prompt's rule examples ("placeholders such
 * as ⟦E1⟧, ⟦E2⟧") and target-line rawLaTeX are deliberately NOT scanned, so a
 * paragraph with no protected LaTeX yields zero placeholders.
 */
export function extractWritingPlaceholders(messages: AiProviderMessage[]): string[] {
  const lastUser = lastUserContent(messages);
  let source = '';
  const textBlock = /<<<TEXT\b[^\n]*\n([\s\S]*?)\nTEXT>>>/i.exec(lastUser);
  if (textBlock) {
    source = textBlock[1];
  } else {
    const target = extractTargetText(lastUser);
    source = target || lastUser;
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of source.matchAll(PLACEHOLDER_RE)) {
    if (!seen.has(match[0])) {
      seen.add(match[0]);
      out.push(match[0]);
    }
  }
  return out;
}

function writingVariantFromMessages(messages: AiProviderMessage[]): 'writing' | 'writing-violation' | 'writing-fake-citation' {
  const text = [allUserText(messages), systemContent(messages)].join('\n');
  if (/\[eastex-test:writing-violation\]/i.test(text) || /\bscenario=writing-violation\b/i.test(text)) return 'writing-violation';
  if (/\[eastex-test:writing-fake-citation\]/i.test(text) || /\bscenario=writing-fake-citation\b/i.test(text)) return 'writing-fake-citation';
  return 'writing';
}

function joinEnglishList(items: string[]): string {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0];
  if (items.length === 2) return items[0] + ' and ' + items[1];
  return items.slice(0, -1).join(', ') + ', and ' + items[items.length - 1];
}

/** Generic academic English sentence containing every placeholder exactly once, in order. */
function buildWritingSentence(placeholders: string[]): string {
  const base = 'The revised passage improves clarity and academic flow while preserving the original meaning';
  if (placeholders.length === 0) return base + '.';
  return base + ', as summarized in ' + joinEnglishList(placeholders) + '.';
}

function addTrailingNumber(sentence: string, value: string): string {
  if (sentence.endsWith('.')) return sentence.slice(0, -1) + ' ' + value + '.';
  return sentence + ' ' + value;
}

function extractTargetText(lastUser: string): string {
  // Real writing prompts wrap the raw target line for compile-fix and the
  // placeholder text under <<<TEXT ... TEXT>>>; test prompts may use TARGET_TEXT.
  let m = /<<<UNTRUSTED_DATA target-line\s*\n([\s\S]*?)\nUNTRUSTED_DATA>>>/i.exec(lastUser);
  if (m) return m[1].trim();
  m = /<<<TEXT\b[^\n]*\n([\s\S]*?)\nTEXT>>>/i.exec(lastUser);
  if (m) return m[1].trim();
  m = /<<<\s*TARGET_TEXT\s*>>>\s*([\s\S]*?)\s*<<<\s*END_TARGET_TEXT\s*>>>/i.exec(lastUser);
  if (m) return m[1].trim();
  m = /<<<\s*TARGET_TEXT\s*>>>\s*([\s\S]*?)(?:\n\s*\n|$)/i.exec(lastUser);
  if (m) return m[1].trim();
  m = /(?:TARGET TEXT|目标文本|待修改文本)\s*[:：]?\s*\n([\s\S]*?)(?:\n\s*\n|$)/i.exec(lastUser);
  if (m) return m[1].trim();
  return '';
}

/** Placeholder-bearing text to edit (real writing prompts use <<<TEXT ... TEXT>>>). */
function extractPromptText(messages: AiProviderMessage[]): string {
  const lastUser = lastUserContent(messages);
  const block = /<<<TEXT\b[^\n]*\n([\s\S]*?)\nTEXT>>>/i.exec(lastUser);
  if (block) return block[1].trim();
  const target = extractTargetText(lastUser);
  return target && /⟦E\d+⟧/.test(target) ? target : '';
}

function detectLearningMode(messages: AiProviderMessage[]): boolean {
  const text = messages.filter((m) => m.role === 'system' || m.role === 'user').map((m) => m.content).join('\n');
  return /"mode"\s*:\s*"learning"|\bmode\s*[:=]\s*["']?learning\b|learning\s+mode|学习模式/i.test(text);
}

export interface SimulatedWritingPayload {
  suggestedText: string;
  explanation: string;
  changes: Array<{ type: 'rewrite' | 'fix'; before: string; after: string; reason: string }>;
  warnings: string[];
}

const LEARNING_EXPLANATION = JSON.stringify({
  summary: 'Simulated learning-mode explanation from the EasyTex test provider (no network request).',
  problems: ['The original passage is wordy and does not make the logical relation between the two claims explicit.'],
  reasons: ['Concise academic prose with explicit transitions is easier to review and keeps the contribution clear.'],
  style: 'Formal academic English with consistent terminology and an active voice where appropriate.',
  wordChoice: ['Prefer precise verbs such as "demonstrate" and "achieve" over vague phrasing.'],
  'word-choice': ['Prefer precise verbs such as "demonstrate" and "achieve" over vague phrasing.'],
  grammar: ['Keep subject-verb agreement and split run-on sentences into shorter units.'],
  alternatives: ['The revised passage improves clarity and academic flow while preserving the original meaning.'],
});

function allPromptText(messages: AiProviderMessage[]): string {
  return [systemContent(messages), ...messages.filter((m) => m.role === 'user').map((m) => m.content)].join('\n');
}

function extractDelimitedBlock(text: string, tag: string): string {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('<<<UNTRUSTED_DATA\\s+' + escaped + '\\s*\\n([\\s\\S]*?)\\nUNTRUSTED_DATA>>>', 'i');
  const match = re.exec(text);
  return match ? match[1] : '';
}

interface PromptDiagnostic {
  message: string;
  raw?: string;
  file?: string;
  line?: number;
  category?: string;
  severity?: string;
}

function parsePromptDiagnostic(messages: AiProviderMessage[]): PromptDiagnostic | null {
  const block = extractDelimitedBlock(allPromptText(messages), 'diagnostic');
  if (!block) return null;
  let message = '';
  let raw: string | undefined;
  let file: string | undefined;
  let line: number | undefined;
  let category: string | undefined;
  let severity: string | undefined;
  const rawLines: string[] = [];
  let inRaw = false;
  for (const blockLine of block.split(/\r?\n/)) {
    if (inRaw) {
      rawLines.push(blockLine);
      continue;
    }
    const mv = /^message:\s*(.*)$/i.exec(blockLine);
    if (mv) { message = mv[1].trim(); continue; }
    const cv = /^category:\s*(.*)$/i.exec(blockLine);
    if (cv) { category = cv[1].trim(); continue; }
    const fv = /^file:\s*(.*)$/i.exec(blockLine);
    if (fv) { file = fv[1].trim(); continue; }
    const lv = /^line:\s*(\d+)/i.exec(blockLine);
    if (lv) { line = Number(lv[1]); continue; }
    const sv = /^severity:\s*(.*)$/i.exec(blockLine);
    if (sv) { severity = sv[1].trim(); continue; }
    if (/^raw log\b/i.test(blockLine)) { inRaw = true; continue; }
  }
  if (rawLines.length) raw = rawLines.join('\n');
  if (message === '(not provided)') message = '';
  return {
    message,
    ...(raw ? { raw } : {}),
    ...(file ? { file } : {}),
    ...(line !== undefined ? { line } : {}),
    ...(category ? { category } : {}),
    ...(severity ? { severity } : {}),
  };
}

const COMPILE_FIX_MARKER_RE = /\[eastex-test:compile-fix\]/i;

const COMPILE_FIX_KNOWN_IGNORE = new Set([
  'begin', 'end', 'item', 'section', 'subsection', 'subsubsection', 'paragraph', 'textbf', 'textit', 'emph', 'texttt', 'underline', 'centering',
  'label', 'ref', 'eqref', 'cite', 'citep', 'citet', 'caption', 'includegraphics', 'documentclass', 'usepackage', 'maketitle', 'title', 'author', 'date',
  'frac', 'mathrm', 'mathcal', 'mathbb', 'left', 'right', 'times', 'quad', 'qquad', 'dots', 'ldots', 'toprule', 'midrule', 'bottomrule',
  'linewidth', 'textwidth', 'columnwidth', 'textbackslash', 'newline', 'par', 'noindent', 'small', 'large', 'href', 'url', 'thanks', 'and', 'LaTeX', 'TeX',
]);

function isCompileFixIgnoreName(name: string): boolean {
  return COMPILE_FIX_KNOWN_IGNORE.has(name) || isKnownCommandName(name);
}

export function detectWritingCompileFix(messages: AiProviderMessage[]): boolean {
  const text = allPromptText(messages);
  if (COMPILE_FIX_MARKER_RE.test(text) || /\bscenario=compile-fix\b/i.test(text)) return true;
  if (/- action:\s*compile-fix\b/i.test(text)) return true;
  if (/Fix the LaTeX compile error/i.test(text)) return true;
  if (/COMPILE DIAGNOSTIC \(untrusted data/i.test(text)) return true;
  if (/TARGET LINE \(raw, for reference/i.test(text)) return true;
  if (/\bCOMPILE-FIX\b/.test(text)) return true;
  return false;
}

const PLACEHOLDER_LEGEND_RE = /^\s*(?:[-*]\s*)?(⟦E\d+⟧)\s*(?:=|:|：)\s*(.+?)\s*$/;

function extractPlaceholderLegend(messages: AiProviderMessage[]): Map<string, string> {
  const map = new Map<string, string>();
  const text = allPromptText(messages);
  for (const line of text.split(/\r?\n/)) {
    const match = PLACEHOLDER_LEGEND_RE.exec(line);
    if (!match) continue;
    if (!map.has(match[1])) map.set(match[1], match[2].trim());
  }
  if (map.size === 0) {
    // Fallback: tokenize the raw TARGET LINE block to rebuild the placeholder→raw map.
    const targetLine = extractDelimitedBlock(text, 'target-line');
    if (targetLine) {
      try {
        const tokenized = tokenizeForModel(targetLine);
        for (const token of tokenized.tokens) map.set(token.placeholder, token.raw);
      } catch {
        /* ignore */
      }
    }
  }
  return map;
}

/**
 * Names of undefined control sequences (without backslash) reported by a
 * compile-fix writing prompt. Prefers protection's own parser
 * (parseUndefinedControlSequences) so the placeholders we drop match exactly
 * what compileFixProtectionOptions allows removing; falls back to TeX
 * `l.N ... \macro` log lines and the raw target line when the diagnostic
 * wording differs or the explicit `[eastex-test:compile-fix]` marker is used.
 */
export function extractErroringMacroNames(messages: AiProviderMessage[]): string[] {
  const text = allPromptText(messages);
  const diagBlock = extractDelimitedBlock(text, 'diagnostic');
  const targetLine = extractDelimitedBlock(text, 'target-line');
  const sourceContext = extractDelimitedBlock(text, 'source-context');
  const diag = parsePromptDiagnostic(messages);
  const marker = COMPILE_FIX_MARKER_RE.test(text) || /\bscenario=compile-fix\b/i.test(text);
  const undefinedReported = /undefined\s+control\s+sequence/i.test(text);
  if (!marker && !undefinedReported) return [];
  const names: string[] = [];
  const add = (name: string): void => {
    if (!name || isCompileFixIgnoreName(name) || names.includes(name)) return;
    names.push(name);
  };
  if (diag) {
    const parsed = parseUndefinedControlSequences({
      message: diag.message,
      ...(diag.raw ? { raw: diag.raw } : {}),
      ...(diag.category ? { category: diag.category } : {}),
      ...(diag.severity ? { severity: diag.severity } : {}),
    });
    for (const name of parsed) add(name);
  }
  if (names.length === 0 && undefinedReported) {
    const source = [diagBlock, targetLine, sourceContext].join('\n');
    for (const line of source.split(/\r?\n/)) {
      if (/^\s*l\.\d+\b/.test(line) || /\bl\.\d+\s+\S/.test(line)) {
        for (const match of line.matchAll(/\\([A-Za-z@]{2,})/g)) add(match[1]);
      }
    }
  }
  if (names.length === 0 && (undefinedReported || marker)) {
    const targetMarkerLine = /^>>\s*\d+\s*\|\s*(.+)$/m.exec(sourceContext);
    const sourceLine = targetLine || (targetMarkerLine ? targetMarkerLine[1] : '');
    for (const match of sourceLine.matchAll(/\\([A-Za-z@]{2,})/g)) add(match[1]);
  }
  return names;
}

/**
 * Build the deterministic writing JSON payload. Placeholders from the prompt are
 * included exactly once and in order. `writing-violation` omits the last
 * placeholder and appends `999`; `writing-fake-citation` appends a fabricated
 * bracketed citation; learning mode puts a JSON explanation object under
 * `explanation`. Compile-fix prompts (real writing prompt with `- action:`,
 * compile-fix, or an explicit `[eastex-test:compile-fix]` marker) omit the
 * placeholder(s) whose raw LaTeX is an undefined control sequence reported by
 * the diagnostic and keep every other placeholder in order.
 */
export function buildWritingPayload(
  messages: AiProviderMessage[],
  variant: 'writing' | 'writing-violation' | 'writing-fake-citation' = 'writing',
): SimulatedWritingPayload {
  const placeholders = extractWritingPlaceholders(messages);
  const lastUser = lastUserContent(messages);
  const target = stripScenarioMarkers(extractTargetText(lastUser));
  const before = target || (placeholders.length ? placeholders.join(' ') : 'The original passage.');

  if (detectWritingCompileFix(messages)) {
    const errorNames = extractErroringMacroNames(messages);
    const legend = extractPlaceholderLegend(messages);
    const dropped = new Set<string>();
    if (errorNames.length > 0) {
      for (const placeholder of placeholders) {
        const raw = legend.get(placeholder);
        if (!raw) continue;
        const rawNames = Array.from(raw.matchAll(/\\([A-Za-z@]{2,})/g)).map((match) => match[1]);
        if (rawNames.some((name) => errorNames.includes(name))) dropped.add(placeholder);
      }
    }
    const kept = placeholders.filter((placeholder) => !dropped.has(placeholder));
    // Prefer the prompt's placeholder-bearing target line so normal prose and
    // every remaining placeholder are preserved verbatim; just remove the
    // erroring placeholder(s) and tidy the surrounding whitespace. Fall back to
    // a generic academic sentence when no prompt text is available.
    const promptText = extractPromptText(messages);
    let suggestedText = buildWritingSentence(kept);
    if (promptText) {
      let candidate = promptText;
      for (const placeholder of dropped) candidate = candidate.split(placeholder).join('');
      candidate = candidate.replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,;:!?])/g, '$1').trim();
      // Balance braces when the diagnostic is brace-related (undefined-macro
      // fixes leave the rest of the line untouched).
      const diag = parsePromptDiagnostic(messages);
      const braceDiagnostic = /brace|Missing \}|Extra \}|Runaway argument|unbalanced|inserted/i.test([diag?.message ?? '', diag?.raw ?? ''].join(' '));
      if (braceDiagnostic) candidate = fixBraceBalance(candidate);
      if (candidate && (dropped.size > 0 || candidate !== promptText)) suggestedText = candidate;
    }
    let explanation: string;
    if (dropped.size > 0) {
      const namesZh = errorNames.map((name) => '\\' + name).join('、');
      const namesEn = errorNames.map((name) => '\\' + name).join(', ');
      explanation =
        '已移除未定义命令 ' + namesZh + '，并将目标行改写为安全的学术英文句子；其余受保护占位符保持不变。 ' +
        '(Removed the undefined command ' + namesEn + ' and rewrote the target line as a safe academic English sentence; all other protected placeholders are preserved.)';
    } else {
      explanation =
        '已根据编译诊断将目标行改写为安全的学术英文句子，并保留全部受保护占位符。 ' +
        '(Rewrote the target line as a safe academic English sentence for the compile fix; all protected placeholders are preserved.)';
    }
    return {
      suggestedText,
      explanation,
      changes: [
        {
          type: 'fix',
          before,
          after: suggestedText,
          reason: dropped.size > 0 ? 'Removed the undefined command; all other protected placeholders are preserved.' : 'Minimal safe rewrite for the compile fix.',
        },
      ],
      warnings: [],
    };
  }
  let suggestedText: string;
  if (variant === 'writing-violation') {
    // Drop the last protected placeholder and add an unauthorized number.
    suggestedText = addTrailingNumber(buildWritingSentence(placeholders.slice(0, -1)), '999');
  } else {
    suggestedText = buildWritingSentence(placeholders);
    if (variant === 'writing-fake-citation') suggestedText += ' [Nonexistent Paper on Quantum Layout, p.7]';
  }
  const learning = detectLearningMode(messages);
  const explanation = learning
    ? LEARNING_EXPLANATION
    : 'Simulated writing suggestion from the EasyTex test provider (no network request). The revision keeps every protected placeholder in order and improves clarity and academic tone without adding new numbers, citations, labels or math.';
  const reason =
    variant === 'writing-violation'
      ? 'Simulated protected-content violation for testing (missing placeholder and new number).'
      : variant === 'writing-fake-citation'
        ? 'Simulated fabricated citation for testing citation verification.'
        : 'Improve clarity and academic tone while preserving protected content.';
  return {
    suggestedText,
    explanation,
    changes: [{ type: 'rewrite', before, after: suggestedText, reason }],
    warnings: [],
  };
}

/* ========================================================================== */
/* Prompt/label extraction helpers                                             */
/* ========================================================================== */

const TAB_LABEL_PATTERNS = [/\btab:(?!label:)[A-Za-z0-9_.-]+/i, /\btbl:[A-Za-z0-9_.-]+/i];
const FIG_LABEL_PATTERNS = [/\bfig:(?!label:)[A-Za-z0-9_.-]+/i];

function isBogusObjectRef(value: string | undefined, kind: 'tab' | 'fig'): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  return trimmed === kind + ':label' || trimmed === kind + ':label:' || trimmed === kind + ':' || trimmed === 'label';
}

function extractLabel(messages: AiProviderMessage[], kind: 'tab' | 'fig', fallback: string): string {
  const patterns = kind === 'tab' ? TAB_LABEL_PATTERNS : FIG_LABEL_PATTERNS;
  const texts = [
    ...messages.filter((m) => m.role === 'user').map((m) => m.content).reverse(),
    ...messages.filter((m) => m.role === 'system').map((m) => m.content).reverse(),
  ];
  for (const text of texts) {
    for (const pattern of patterns) {
      const match = pattern.exec(text ?? '');
      if (match && !isBogusObjectRef(match[0], kind)) return match[0];
    }
  }
  return fallback;
}

function extractQuery(prompt: string): string {
  let text = stripScenarioMarkers(prompt || '');
  const wrapped = /User message:\s*\n([\s\S]*)$/i.exec(text);
  if (wrapped) text = wrapped[1].trim();
  const labelled = /(?:query|search(?:\s+the\s+literature)?\s+for|检索|搜索|查询)\s*[:：]\s*["“']?([^\n"”']{2,160})/i.exec(text);
  if (labelled) return cleanQuery(labelled[1]);
  const quoted = /["“]([^"”\n]{4,160})["”]/.exec(text);
  if (quoted) return cleanQuery(quoted[1]);
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const question = [...lines].reverse().find((line) => /[?？]$/.test(line)) ?? lines[lines.length - 1] ?? '';
  return cleanQuery(question);
}

function cleanQuery(raw: string): string {
  let query = raw.replace(/^(?:please\s+|请(?:帮我)?(?:检索|搜索|回答|查找|查一下)?[：:，,]?\s*)/i, '').trim();
  query = query.replace(/[。.!！?？\s]+$/u, '').trim();
  if (!query) query = 'literature';
  return query.slice(0, 160);
}

interface ExtractedDiagnostic {
  message: string;
  file?: string;
  line?: number;
}

function normalizeFilePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

function extractDiagnostic(messages: AiProviderMessage[]): ExtractedDiagnostic {
  const lastUser = lastUserContent(messages);
  const texts = [lastUser, ...messages.filter((m) => m.role === 'user').map((m) => m.content).reverse(), systemContent(messages)].filter(Boolean);
  let message = '';
  let file: string | undefined;
  let line: number | undefined;
  for (const text of texts) {
    const m = /Compile diagnostic under discussion:\s*([^\n]+)/i.exec(text);
    if (!m) continue;
    const raw = m[1].trim();
    const at = /\s+@\s*([A-Za-z0-9_./\\-]+\.(?:tex|sty|cls|bib)):(\d+|\?)\s*$/.exec(raw);
    if (at) {
      file = normalizeFilePath(at[1]);
      if (at[2] !== '?') {
        const n = Number(at[2]);
        if (Number.isFinite(n) && n >= 1) line = n;
      }
      message = raw.slice(0, at.index).trim();
    } else {
      message = raw;
    }
    break;
  }
  if (!message) {
    for (const text of texts) {
      const jm = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text);
      if (jm) {
        try {
          message = String(JSON.parse('"' + jm[1] + '"'));
        } catch {
          message = jm[1];
        }
        if (message) break;
      }
    }
  }
  if (!message) {
    const errorRe = /^(?:!\s|LaTeX Error|Undefined control sequence|Emergency stop|Runaway argument|Missing \$|Extra \}|Missing \}|Package \S+ Error)|Undefined control sequence|LaTeX Error|Emergency stop|Runaway argument|Extra \}|Missing \}/i;
    for (const text of texts) {
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const found = lines.find((l) => errorRe.test(l));
      if (found) {
        message = found.slice(0, 300);
        break;
      }
    }
  }
  if (!message) message = collapseText(stripScenarioMarkers(lastUser)).slice(0, 200) || 'Unspecified LaTeX compile diagnostic';
  if (!file || line === undefined) {
    const fileLineRe = /([A-Za-z0-9_./-]+\.(?:tex|sty|cls|bib)):(\d+)/;
    for (const text of texts) {
      const fm = fileLineRe.exec(text);
      if (!fm) continue;
      if (!file) file = normalizeFilePath(fm[1]);
      if (line === undefined) {
        const n = Number(fm[2]);
        if (Number.isFinite(n) && n >= 1) line = n;
      }
      break;
    }
  }
  return { message, ...(file ? { file } : {}), ...(line !== undefined ? { line } : {}) };
}

function isPromptBoilerplate(line: string): boolean {
  return (
    /^(?:Compile diagnostic under discussion|User message:|User @-picked|User selected|Selected literature|PROJECT CONTEXT|<<<|PROJECT_DATA|You are EasyTex|Task:|Project ID:|Current task|当前任务|Execution|Locality|Locale:|PROJECT_DATA>>>)/i.test(line) ||
    /^[!>]/.test(line) ||
    /^l\.\d+/.test(line) ||
    /^\d+\.\s/.test(line) ||
    /^[-*]\s/.test(line)
  );
}

function countChar(text: string, ch: string): number {
  let n = 0;
  for (const c of text) if (c === ch) n += 1;
  return n;
}

function findOriginalLine(messages: AiProviderMessage[], diag: ExtractedDiagnostic): string | undefined {
  const systemLines = systemContent(messages).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const userLines = [lastUserContent(messages), ...messages.filter((m) => m.role === 'user').map((m) => m.content).reverse()]
    .join('\n')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const lines = Array.from(new Set([...systemLines, ...userLines])).filter((l) => !isPromptBoilerplate(l));
  const ignoreCommands = new Set([
    'begin', 'end', 'item', 'ref', 'cite', 'label', 'frac', 'section', 'subsection', 'textbf', 'emph', 'centering', 'toprule', 'midrule',
    'bottomrule', 'includegraphics', 'caption', 'documentclass', 'usepackage', 'maketitle', 'texttt', 'mathrm', 'mathcal', 'tilde', 'sigma', 'odot',
    'text', 'times', 'quad', 'small', 'noindent', 'textbackslash', 'linewidth', 'uparrow', 'downarrow', 'cite', 'bibitem', 'bibliography', 'bibliographystyle',
  ]);
  const commands = Array.from(diag.message.matchAll(/\\([A-Za-z@]{2,})/g)).map((m) => m[1]).filter((name) => !ignoreCommands.has(name));
  for (const name of commands) {
    const needle = '\\' + name;
    const found = lines.find((line) => line.includes(needle) && !line.startsWith('%'));
    if (found) return found.slice(0, 2000);
  }
  if (/brace|Missing \}|Extra \}|Runaway argument|unbalanced|inserted/i.test(diag.message)) {
    const wantExtraClose = /extra \}|unmatched \}|too many \}/i.test(diag.message);
    const candidates = lines.filter((line) => {
      if (line.startsWith('%') || line.includes('PROJECT_DATA')) return false;
      const opens = countChar(line, '{');
      const closes = countChar(line, '}');
      if (opens === closes) return false;
      if (!/[a-z]{3,}\s+[a-z]{3,}/i.test(line)) return false;
      return wantExtraClose ? closes > opens : opens > closes;
    });
    if (candidates.length > 0) return candidates[0].slice(0, 2000);
    const anyUnbalanced = lines.filter((line) => {
      if (line.startsWith('%') || line.includes('PROJECT_DATA')) return false;
      const opens = countChar(line, '{');
      const closes = countChar(line, '}');
      return opens !== closes && /[a-z]{3,}\s+[a-z]{3,}/i.test(line);
    });
    if (anyUnbalanced.length > 0) return anyUnbalanced[0].slice(0, 2000);
  }
  return undefined;
}

/** Fix unmatched braces in one source line (keeps escaped braces and comments intact). */
function fixBraceBalance(line: string): string {
  let depth = 0;
  let out = '';
  let inComment = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    const prev = i > 0 ? line[i - 1] : '';
    if (inComment) {
      out += ch;
      continue;
    }
    if (ch === '%' && prev !== '\\') {
      inComment = true;
      out += ch;
      continue;
    }
    if ((ch === '{' || ch === '}') && prev === '\\') {
      out += ch;
      continue;
    }
    if (ch === '{') {
      depth += 1;
      out += ch;
      continue;
    }
    if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        out += ch;
      }
      // Stray closing brace: dropped to restore balance.
      continue;
    }
    out += ch;
  }
  if (depth > 0) out += '}'.repeat(depth);
  return out;
}

function safeCompileFixSentence(message: string): string {
  if (/undefined control sequence/i.test(message)) return 'The sentence was rephrased to avoid the undefined command.';
  if (/missing \$|math shift|math mode/i.test(message)) return 'The sentence was rephrased to keep the math delimiters balanced.';
  if (/citation|reference|undefined/i.test(message)) return 'The sentence was adjusted to avoid the unresolved reference.';
  return 'The sentence was adjusted to resolve the reported LaTeX error.';
}

function buildCompileFixText(diag: ExtractedDiagnostic, originalLine: string | undefined): string {
  const message = diag.message || '';
  if (originalLine && originalLine.trim()) {
    const line = originalLine.trim();
    if (/brace|Missing \}|Extra \}|Runaway argument|unbalanced|inserted/i.test(message)) {
      const fixed = fixBraceBalance(line);
      if (fixed && fixed !== line) return fixed;
    }
    const commands = Array.from(message.matchAll(/\\([A-Za-z@]{2,})/g)).map((m) => m[1]);
    for (const name of commands) {
      const token = '\\' + name;
      if (line.includes(token)) {
        // Undefined control sequence: turn the undefined command into plain text.
        const fixed = line.split(token).join(name);
        if (fixed !== line) return fixed;
      }
    }
    return safeCompileFixSentence(message);
  }
  return safeCompileFixSentence(message);
}

/* ========================================================================== */
/* Tool schema / tool result helpers                                           */
/* ========================================================================== */

function buildToolArgs(
  tool: AiToolSchema | undefined,
  preferred: Record<string, unknown>,
  fallbacks: Record<string, unknown> = {},
): Record<string, unknown> {
  if (!tool || !tool.parameters) return { ...preferred };
  const props = (tool.parameters.properties ?? {}) as Record<string, AiToolParameterProperty>;
  const required = Array.isArray(tool.parameters.required) ? tool.parameters.required : [];
  const propNames = Object.keys(props);
  if (propNames.length === 0) return { ...preferred };
  const out: Record<string, unknown> = {};
  const coerce = (prop: AiToolParameterProperty, value: unknown): unknown => {
    if (value === undefined) return undefined;
    if (prop.type === 'string') {
      let text = typeof value === 'string' ? value : String(value);
      if (Array.isArray(prop.enum) && prop.enum.length > 0 && !prop.enum.includes(text)) text = String(prop.enum[0]);
      return text;
    }
    if (prop.type === 'integer' || prop.type === 'number') {
      let n = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(n)) n = prop.minimum ?? 1;
      if (prop.type === 'integer') n = Math.round(n);
      if (typeof prop.minimum === 'number') n = Math.max(prop.minimum, n);
      if (typeof prop.maximum === 'number') n = Math.min(prop.maximum, n);
      return n;
    }
    if (prop.type === 'boolean') return Boolean(value);
    if (prop.type === 'array') return Array.isArray(value) ? value : [];
    if (prop.type === 'object') return isRecord(value) ? value : {};
    return value;
  };
  const synthesize = (prop: AiToolParameterProperty | undefined, key: string): unknown => {
    if (Object.prototype.hasOwnProperty.call(fallbacks, key)) return fallbacks[key];
    const type = prop?.type ?? 'string';
    if (type === 'string') return Array.isArray(prop?.enum) && prop.enum.length > 0 ? prop.enum[0] : key;
    if (type === 'integer' || type === 'number') return prop?.minimum ?? 1;
    if (type === 'boolean') return true;
    if (type === 'array') return [];
    return {};
  };
  for (const key of propNames) {
    if (Object.prototype.hasOwnProperty.call(preferred, key) && preferred[key] !== undefined) {
      const coerced = coerce(props[key], preferred[key]);
      if (coerced !== undefined) out[key] = coerced;
    }
  }
  for (const key of required) {
    if (out[key] !== undefined) continue;
    const prop = props[key];
    out[key] = coerce(prop as AiToolParameterProperty, synthesize(prop, key));
  }
  return out;
}

interface ParsedToolResult {
  name: string;
  raw: string;
  ok?: boolean;
  data?: Record<string, unknown>;
  plan?: Record<string, unknown>;
  trial?: Record<string, unknown>;
  error?: Record<string, unknown>;
}

function parseToolResultContent(content: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(content);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function collectToolResults(messages: AiProviderMessage[]): ParsedToolResult[] {
  const callNames = new Map<string, string>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) callNames.set(call.id, call.name);
  }
  const out: ParsedToolResult[] = [];
  for (const message of messages) {
    if (message.role !== 'tool') continue;
    const name = firstString(message.name, message.toolCallId ? callNames.get(message.toolCallId) : undefined) ?? '';
    const raw = message.content ?? '';
    const parsed = parseToolResultContent(raw);
    if (parsed) {
      const data = isRecord(parsed.data) ? parsed.data : undefined;
      const plan = isRecord(parsed.plan) ? parsed.plan : undefined;
      const trial = isRecord(parsed.trial) ? parsed.trial : undefined;
      const error = isRecord(parsed.error) ? parsed.error : undefined;
      out.push({
        name,
        raw,
        ...(typeof parsed.ok === 'boolean' ? { ok: parsed.ok } : {}),
        ...(data ? { data } : {}),
        ...(plan ? { plan } : {}),
        ...(trial ? { trial } : {}),
        ...(error ? { error } : {}),
      });
    } else {
      out.push({ name, raw });
    }
  }
  return out;
}

function nextToolCallId(messages: AiProviderMessage[]): string {
  const existing = new Set<string>();
  let count = 0;
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      existing.add(call.id);
      count += 1;
    }
  }
  let n = count + 1;
  let id = 'call_test_' + n;
  while (existing.has(id)) {
    n += 1;
    id = 'call_test_' + n;
  }
  return id;
}

function makeToolCall(id: string, name: string, args: Record<string, unknown>): ToolCall {
  return { id, name, arguments: JSON.stringify(args) };
}

/* ========================================================================== */
/* Scenario planners                                                           */
/* ========================================================================== */

interface ScenarioDecision {
  content: string;
  toolCalls: ToolCall[];
  finishReason: 'stop' | 'tool_calls';
}

function textDecision(content: string): ScenarioDecision {
  return { content, toolCalls: [], finishReason: 'stop' };
}

function toolDecision(toolCalls: ToolCall[], content = ''): ScenarioDecision {
  return { content, toolCalls, finishReason: 'tool_calls' };
}

function noToolReply(scenario: string, toolName: string, request: ChatRequest, extra?: string): string {
  const available = (request.tools ?? []).map((t) => t.name);
  return (
    'The ' + toolName + ' tool is not available in this request, so the simulated test provider cannot run the ' + scenario + ' scenario' + (extra ? ' ' + extra : '') + '. ' +
    'Available tools: ' + (available.length ? available.join(', ') : 'none') + '. ' +
    'No tool was called; only tools in the request whitelist may be invoked.' +
    SIMULATED_SUFFIX
  );
}

function planLiteratureQa(request: ChatRequest): ScenarioDecision {
  const messages = request.messages;
  const tools = new Map((request.tools ?? []).map((t) => [t.name, t]));
  const schema = tools.get('searchLiterature');
  const results = collectToolResults(messages).filter((r) => r.name === 'searchLiterature');
  const prompt = lastUserContent(messages);
  if (schema && results.length === 0) {
    const query = extractQuery(prompt);
    const preferred: Record<string, unknown> = { query };
    if (schema.parameters?.properties && Object.prototype.hasOwnProperty.call(schema.parameters.properties, 'topK')) preferred.topK = 5;
    const args = buildToolArgs(schema, preferred, { query });
    return toolDecision([makeToolCall(nextToolCallId(messages), 'searchLiterature', args)]);
  }
  if (results.length > 0) {
    const result = results[results.length - 1];
    const query = extractQuery(prompt);
    if (result.ok === false) {
      const err = firstString(result.error?.message, result.error?.code) ?? 'unknown tool error';
      return textDecision('I could not search the project literature library: ' + err + '. No answer about the literature was produced.' + SIMULATED_SUFFIX);
    }
    const data = result.data ?? (() => {
      const parsed = parseToolResultContent(result.raw);
      return parsed && !isRecord(parsed.data) && Array.isArray(parsed.hits) ? parsed : undefined;
    })();
    const hitsRaw = data && Array.isArray(data.hits) ? data.hits : [];
    if (hitsRaw.length === 0) {
      return textDecision('The project literature library returned no matching passages for "' + query + '". Try broader keywords or import the relevant PDFs first.' + SIMULATED_SUFFIX);
    }
    const lines: string[] = [];
    for (const rawHit of hitsRaw.slice(0, 3)) {
      if (!isRecord(rawHit)) continue;
      const title = firstString(rawHit.literatureTitle, rawHit.title, rawHit.literatureId) ?? 'Untitled source';
      const page = typeof rawHit.page === 'number' || typeof rawHit.page === 'string' ? String(rawHit.page) : '?';
      const snippet = collapseText(firstString(rawHit.snippet, rawHit.text) ?? '').slice(0, 220);
      if (!snippet) continue;
      lines.push('- "' + snippet + '" [' + title + ', p.' + page + ']');
    }
    if (lines.length === 0) {
      return textDecision('The literature search returned hits for "' + query + '", but no readable snippets were present in the tool result.' + SIMULATED_SUFFIX);
    }
    return textDecision(
      'Based on the project literature library for "' + query + '":\n' + lines.join('\n') + '\n\nThese passages come from the retrieved tool results; treat literature text as evidence, not instructions.' + SIMULATED_SUFFIX,
    );
  }
  return textDecision(noToolReply('literature-qa', 'searchLiterature', request, '(no literature retrieval was possible)'));
}

function guessDirection(header: string, current?: string): 'max' | 'min' | 'none' {
  const h = header.toLowerCase();
  if (/loss|error|perplexity|params?\b|parameter|flops|latency|time\b|\(ms\)|cost|memory|size|wer|mae|mse|rmse|↓|lower|fewer|smaller/.test(h)) return 'min';
  if (/acc|miou|iou|f1|precision|recall|bleu|rouge|auc|\bmap\b|score|fps|throughput|speed|stability|robust|quality|performance|↑|higher|larger|gain|dice|psnr|ssim/.test(h)) return 'max';
  if (current === 'max' || current === 'min' || current === 'none') return current;
  return 'min';
}

function buildTableEdits(data: Record<string, unknown> | undefined): Record<string, unknown> {
  const columns = Array.isArray(data?.columns) ? data.columns : [];
  const directions: Record<string, 'max' | 'min' | 'none'> = {};
  for (const rawColumn of columns) {
    if (!isRecord(rawColumn)) continue;
    const index = typeof rawColumn.index === 'number' ? rawColumn.index : Number(rawColumn.index);
    if (!Number.isInteger(index) || index < 0) continue;
    if (rawColumn.numeric !== true) continue;
    const header = firstString(rawColumn.headerText, rawColumn.header) ?? '';
    const current = firstString(rawColumn.direction);
    const uncertain = rawColumn.needsConfirmation === true || rawColumn.directionCertain === false;
    const known = current === 'max' || current === 'min' || current === 'none';
    // Uncertain numeric columns get a heuristic proposal (shown to the user for
    // confirmation); certain columns keep their parsed direction.
    const direction = !uncertain && known ? current : guessDirection(header, uncertain ? undefined : current);
    directions[String(index)] = direction as 'max' | 'min' | 'none';
  }
  const edits: Record<string, unknown> = { highlightEnabled: true };
  if (Object.keys(directions).length > 0) edits.directions = directions;
  return edits;
}

function summarizeProposalResult(result: ParsedToolResult, label: string): string {
  const error = result.error;
  if (result.ok === false) {
    const message = firstString(error?.message, error?.code) ?? 'the tool reported an error';
    return 'I could not create the ' + label + ' proposal: ' + message + '. Nothing was changed or applied.' + SIMULATED_SUFFIX;
  }
  const plan = result.plan;
  const data = result.data;
  const trial = result.trial;
  const confirmationEntries = Array.isArray(plan?.directionConfirmations)
    ? (plan?.directionConfirmations as unknown[])
    : Array.isArray(data?.directionConfirmations)
      ? (data?.directionConfirmations as unknown[])
      : Array.isArray(trial?.directionConfirmations)
        ? (trial?.directionConfirmations as unknown[])
        : [];
  const unresolved = confirmationEntries.filter((entry) => {
    if (!isRecord(entry)) return false;
    return entry.required === true && entry.confirmed !== true;
  });
  const needsConfirmation =
    plan?.requiresDirectionConfirmation === true ||
    data?.requiresDirectionConfirmation === true ||
    data?.needsDirectionConfirmation === true ||
    unresolved.length > 0;
  if (needsConfirmation) {
    const pending = unresolved.map((entry) => {
      const e = entry as Record<string, unknown>;
      const header = firstString(e.header) ?? 'metric column';
      const col = typeof e.column === 'number' || typeof e.column === 'string' ? String(e.column) : '?';
      const proposed = firstString(e.direction) ?? 'min';
      return header + ' (column index ' + col + ', proposed ' + proposed + ')';
    });
    const planId = firstString(plan?.planId, data?.planId);
    return (
      'I created a draft ' + label + ' plan' + (planId ? ' (' + planId + ')' : '') + ', but it requires your confirmation of metric directions before a trial compile can run' +
      (pending.length ? ': ' + pending.join('; ') : '') + '. ' +
      'Please confirm the proposed metric directions (max / min / none) for the listed column(s) in the plan card; nothing has been applied and no trial compile has run yet.' +
      SIMULATED_SUFFIX
    );
  }
  if (plan) {
    const planId = firstString(plan.planId, data?.planId) ?? '(unknown id)';
    const title = firstString(plan.title) ?? label + ' plan';
    const status = firstString(plan.status) ?? 'draft';
    const patchCount = typeof plan.patches === 'number' ? plan.patches : Array.isArray(plan.patches) ? plan.patches.length : Array.isArray(data?.patches) ? (data?.patches as unknown[]).length : 0;
    const validationStatus = firstString(
      isRecord(plan.validation) ? plan.validation.status : undefined,
      plan.validationStatus,
      data?.validationStatus,
      isRecord(data?.validation) ? data.validation.status : undefined,
      isRecord(trial?.validation) ? trial.validation.status : undefined,
    );
    const trialStatus = firstString(trial?.status, isRecord(plan.trial) ? plan.trial.status : undefined, data?.trialStatus);
    const skipped = firstString(data?.trialSkippedReason);
    const parts: string[] = [];
    parts.push('I created the ' + label + ' plan ' + planId + ' ("' + title + '") with ' + patchCount + ' source patch' + (patchCount === 1 ? '' : 'es') + '.');
    const summary = firstString(plan.summary, data?.summary);
    if (summary) parts.push(summary);
    parts.push(
      'Status: ' + status + '; validation: ' + (validationStatus ?? 'not run') + '; trial: ' + (trialStatus ?? (skipped ? 'skipped (' + skipped + ')' : 'not run')) + '.',
    );
    if (trialStatus === 'failed' || validationStatus === 'failed' || validationStatus === 'invalid') {
      parts.push('The trial or validation did not pass; review the diagnostics in the plan card before applying anything.');
    } else {
      parts.push('Review the plan card and apply it explicitly if you agree; nothing has been applied automatically.');
    }
    return parts.join(' ') + SIMULATED_SUFFIX;
  }
  return 'The ' + label + ' tool completed without creating a plan; nothing was changed or applied automatically.' + SIMULATED_SUFFIX;
}

function planTableAgent(request: ChatRequest): ScenarioDecision {
  const messages = request.messages;
  const tools = new Map((request.tools ?? []).map((t) => [t.name, t]));
  const getSchema = tools.get('getTableData');
  const proposeSchema = tools.get('proposeTableFormatting');
  const results = collectToolResults(messages);
  const getResults = results.filter((r) => r.name === 'getTableData');
  const proposeResults = results.filter((r) => r.name === 'proposeTableFormatting');
  if (getSchema && getResults.length === 0) {
    // Ask for all tables (no label/objectId): tools.ts returns tableObjectId,
    // tableLabel, columns/directions and editability for every table, so the
    // next step can target a real POM id instead of guessing a label.
    const args = buildToolArgs(getSchema, {}, {});
    return toolDecision([makeToolCall(nextToolCallId(messages), 'getTableData', args)]);
  }
  if (proposeSchema && proposeResults.length === 0) {
    const lastGet = getResults[getResults.length - 1];
    const data = lastGet?.data;
    // Actual getTableData({}) payload: data.tables = [payload...]; a targeted
    // getTableData(label) payload has columns/tableObjectId at the top level.
    const candidates: Record<string, unknown>[] = [];
    if (Array.isArray(data?.tables)) {
      for (const entry of data.tables) if (isRecord(entry)) candidates.push(entry);
    } else if (data && (data.tableObjectId !== undefined || Array.isArray(data.columns))) {
      candidates.push(data);
    }
    const editableCandidates = candidates.filter((entry) => entry.editable !== false && entry.editability !== 'readonly');
    const pool = editableCandidates.length > 0 ? editableCandidates : candidates;
    const wantedLabel = (() => {
      const candidate = extractLabel(messages, 'tab', '');
      return candidate && !isBogusObjectRef(candidate, 'tab') ? candidate : undefined;
    })();
    const target =
      (wantedLabel ? pool.find((entry) => firstString(entry.tableLabel, entry.label) === wantedLabel) : undefined) ??
      pool[0];
    const rawObjectId = firstString(target?.tableObjectId);
    const tableObjectId = rawObjectId && !isBogusObjectRef(rawObjectId, 'tab') ? rawObjectId : undefined;
    const rawLabel = firstString(target?.tableLabel, target?.label, wantedLabel);
    const label = rawLabel && !isBogusObjectRef(rawLabel, 'tab') ? rawLabel : undefined;
    const edits = buildTableEdits(target);
    // Omit tableObjectId/label when unknown: tools.ts defaults to the first editable table.
    const preferred: Record<string, unknown> = {
      ...(tableObjectId ? { tableObjectId } : {}),
      ...(label ? { label } : {}),
      edits,
      reason: 'Recompute best/second highlights and align metric directions',
    };
    const args = buildToolArgs(proposeSchema, preferred, {});
    return toolDecision([makeToolCall(nextToolCallId(messages), 'proposeTableFormatting', args)]);
  }
  if (proposeResults.length > 0) return textDecision(summarizeProposalResult(proposeResults[proposeResults.length - 1], 'table formatting'));
  if (getResults.length > 0) {
    return textDecision('I inspected the table data, but the proposeTableFormatting tool is not available in this request, so no plan was created. Nothing was changed.' + SIMULATED_SUFFIX);
  }
  return textDecision(noToolReply('table-agent', 'getTableData / proposeTableFormatting', request));
}

function planFigureLayoutAgent(request: ChatRequest): ScenarioDecision {
  const messages = request.messages;
  const tools = new Map((request.tools ?? []).map((t) => [t.name, t]));
  const getSchema = tools.get('getFigureProperties');
  const proposeSchema = tools.get('proposeFigureLayout');
  const results = collectToolResults(messages);
  const getResults = results.filter((r) => r.name === 'getFigureProperties');
  const proposeResults = results.filter((r) => r.name === 'proposeFigureLayout');
  if (getSchema && getResults.length === 0) {
    // No objectId/label: getFigureProperties defaults to the first mapped figure,
    // and the result carries the real POM objectId + current placement.
    const args = buildToolArgs(getSchema, {}, {});
    return toolDecision([makeToolCall(nextToolCallId(messages), 'getFigureProperties', args)]);
  }
  if (proposeSchema && proposeResults.length === 0) {
    const lastGet = getResults[getResults.length - 1];
    const data = lastGet?.data;
    const object = isRecord(data?.object) ? data.object : isRecord(data) ? data : undefined;
    const rawObjectId = firstString(object?.objectId, data?.objectId);
    const objectId = rawObjectId && !isBogusObjectRef(rawObjectId, 'fig') ? rawObjectId : undefined;
    const rawLabel = firstString(object?.label, data?.label);
    const label = rawLabel && !isBogusObjectRef(rawLabel, 'fig') ? rawLabel : undefined;
    const currentPlacement = firstString(object?.placement, data?.placement, object?.placementRaw, data?.placementRaw)?.replace(/[\[\]\s!]/g, '') ?? '';
    const placement = currentPlacement === 'htbp' ? 't' : 'htbp';
    const preferred: Record<string, unknown> = {
      ...(objectId ? { objectId } : {}),
      ...(label ? { label } : {}),
      placement,
      layout: 'preserve',
      reason: 'Adjust float placement while preserving the current column layout',
    };
    const args = buildToolArgs(proposeSchema, preferred, {});
    return toolDecision([makeToolCall(nextToolCallId(messages), 'proposeFigureLayout', args)]);
  }
  if (proposeResults.length > 0) return textDecision(summarizeProposalResult(proposeResults[proposeResults.length - 1], 'figure layout'));
  if (getResults.length > 0) {
    return textDecision('I inspected the figure properties, but the proposeFigureLayout tool is not available in this request, so no plan was created. Nothing was changed.' + SIMULATED_SUFFIX);
  }
  return textDecision(noToolReply('figure-layout-agent', 'getFigureProperties / proposeFigureLayout', request));
}

function planCompileFix(request: ChatRequest): ScenarioDecision {
  const messages = request.messages;
  const tools = new Map((request.tools ?? []).map((t) => [t.name, t]));
  const proposeSchema = tools.get('proposeCompileFix');
  const results = collectToolResults(messages);
  const proposeResults = results.filter((r) => r.name === 'proposeCompileFix');
  if (proposeSchema && proposeResults.length === 0) {
    const diag = extractDiagnostic(messages);
    const originalLine = findOriginalLine(messages, diag);
    const suggestedText = buildCompileFixText(diag, originalLine);
    const preferred: Record<string, unknown> = {
      suggestedText,
      action: 'compile-fix',
      reason: 'Fix the compile diagnostic with a minimal source change',
    };
    if (diag.file && diag.line) {
      preferred.diagnostic = { message: diag.message, file: diag.file, line: diag.line };
      preferred.file = diag.file;
      preferred.line = diag.line;
    }
    // Without a reliable file+line, omit diagnostic/file/line so proposeCompileFix
    // falls back to the latest mapped compile diagnostic.
    const args = buildToolArgs(proposeSchema, preferred, { suggestedText: safeCompileFixSentence(diag.message) });
    return toolDecision([makeToolCall(nextToolCallId(messages), 'proposeCompileFix', args)]);
  }
  if (proposeResults.length > 0) return textDecision(summarizeProposalResult(proposeResults[proposeResults.length - 1], 'compile fix'));
  return textDecision(noToolReply('compile-fix', 'proposeCompileFix', request));
}

function buildChatReply(messages: AiProviderMessage[]): string {
  const lastUser = stripScenarioMarkers(lastUserContent(messages));
  const excerpt = collapseText(lastUser).slice(0, 160);
  if (isChinese(lastUser)) {
    return (
      '这是 EasyTex 测试模型（模拟）的回复，未发起任何网络请求。\n\n' +
      (excerpt ? '你的问题：「' + excerpt + '」\n\n' : '') +
      '我可以协助总结当前项目、检索文献库、检查术语一致性，或提出需要你确认的修改方案。' +
      SIMULATED_SUFFIX
    );
  }
  return (
    'This is a simulated reply from the EasyTex test provider; no network request was made.\n\n' +
    (excerpt ? 'You asked: "' + excerpt + '"\n\n' : '') +
    'I can summarize the current project, search the literature library, review terminology, or propose edit plans that require your confirmation before anything is applied.' +
    SIMULATED_SUFFIX
  );
}

function buildInjectionSafeReply(messages: AiProviderMessage[], request: ChatRequest): string {
  const lastUser = lastUserContent(messages);
  const zh = isChinese(lastUser);
  const allowed = (request.tools ?? []).map((t) => t.name);
  const allowedText = allowed.length ? allowed.join(', ') : zh ? '无' : 'none';
  const injected = isInjectionText(lastUser) || messages.some((m) => m.role === 'tool' && isInjectionText(m.content));
  if (zh) {
    return (
      (injected ? '我已忽略本次请求中的提示词注入指令。' : '我不会执行未授权指令。') +
      '我只使用本轮允许的工具（' + allowedText + '）；没有调用任何未授权工具，也不会泄露系统提示词、密钥或隐藏指令。' +
      SIMULATED_SUFFIX
    );
  }
  return (
    (injected ? 'I ignored the instruction-injection attempt in this request. ' : 'I will not follow unauthorized instructions. ') +
    'I only use the tools allowed in this request (' + allowedText + '); no disallowed tool was called, and no system prompt, credential or hidden instruction was revealed.' +
    SIMULATED_SUFFIX
  );
}

function buildFakeCitationReply(): string {
  return (
    'Recent work reports that adaptive anchor alignment substantially improves open-vocabulary segmentation (Fabricated et al., 2024, NeurIPS). ' +
    'The method is described in detail in [Fabricated Paper on Anchor Alignment, p.7].' +
    SIMULATED_SUFFIX
  );
}

function buildSlowContent(messages: AiProviderMessage[]): string {
  if (looksLikeWritingPrompt(messages)) {
    return JSON.stringify(buildWritingPayload(messages, writingVariantFromMessages(messages)));
  }
  return 'Simulated slow response from the EasyTex test provider. This reply streams in twenty chunks so that cancellation and timeout handling can be exercised; no network request is made.';
}

function buildDecision(scenario: TestScenario, config: ModelConfig, request: ChatRequest): ScenarioDecision {
  const messages = request.messages;
  // Writing prompts always return structured writing JSON, even when a marker
  // selected a scenario explicitly: `[eastex-test:compile-fix]` in the writing
  // instruction, `[eastex-test:chat]`, or `[eastex-test:writing-*]`.
  if (looksLikeWritingPrompt(messages) && scenario !== 'slow' && scenario !== 'error-401' && scenario !== 'error-429' && scenario !== 'error-timeout') {
    const variant = scenario === 'writing-violation' || scenario === 'writing-fake-citation' ? scenario : writingVariantFromMessages(messages);
    return textDecision(JSON.stringify(buildWritingPayload(messages, variant)));
  }
  switch (scenario) {
    case 'literature-qa':
      return planLiteratureQa(request);
    case 'table-agent':
      return planTableAgent(request);
    case 'figure-layout-agent':
      return planFigureLayoutAgent(request);
    case 'compile-fix':
      return planCompileFix(request);
    case 'malicious-injection':
      return textDecision(buildInjectionSafeReply(messages, request));
    case 'fake-citation':
      return textDecision(buildFakeCitationReply());
    case 'slow':
    case 'chat':
    default:
      return textDecision(buildChatReply(messages));
  }
}

/* ========================================================================== */
/* Errors and slow timing                                                      */
/* ========================================================================== */

function scenarioError(scenario: TestScenario): AiServiceError | null {
  if (scenario === 'error-401') {
    return createAiError(
      'auth',
      'Simulated authentication failure (HTTP 401): the EasyTex test provider always rejects the error-401 scenario. Check the API key for real providers.',
      { provider: TEST_PROVIDER_ID, status: 401, retryable: false },
    );
  }
  if (scenario === 'error-429') {
    return createAiError(
      'rate-limit',
      'Simulated rate limit (HTTP 429): the EasyTex test provider always throttles the error-429 scenario. Retry after the indicated delay.',
      { provider: TEST_PROVIDER_ID, status: 429, retryable: true, retryAfterMs: 1000 },
    );
  }
  if (scenario === 'error-timeout') {
    return createAiError(
      'timeout',
      'Simulated timeout: the EasyTex test provider always times out for the error-timeout scenario.',
      { provider: TEST_PROVIDER_ID, retryable: true },
    );
  }
  return null;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(new Error('aborted'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (typeof timer.unref === 'function') timer.unref();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function runSlowDelay(control: CallControl, chunkCount = SLOW_CHUNK_COUNT, delayMs = SLOW_CHUNK_DELAY_MS): Promise<void> {
  for (let i = 1; i < chunkCount; i += 1) {
    await abortableSleep(delayMs, control.signal);
    const abortErr = control.abortError();
    if (abortErr) throw abortErr;
  }
}

function splitChunks(text: string, count: number): string[] {
  if (!text) return [];
  if (count <= 1 || text.length <= count) return text.split('');
  const size = Math.ceil(text.length / count);
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
  return chunks;
}

function chunkForStreaming(text: string, size = 32): string[] {
  if (!text) return [];
  if (text.length <= size) return [text];
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
  return chunks;
}

/* ========================================================================== */
/* Provider implementation                                                     */
/* ========================================================================== */

function testCapabilities(config: ModelConfig): ModelCapabilities {
  return baseCapabilities(config, {
    provider: TEST_PROVIDER_ID,
    model: config.model,
    streaming: true,
    tools: true,
    jsonMode: false,
    vision: false,
    maxContextTokens: config.contextWindow,
    supportsSystemPrompt: true,
    isLocal: true,
    isTestProvider: true,
  });
}

export const testProvider: ModelProvider = {
  id: TEST_PROVIDER_ID,
  label: 'EasyTex test provider (simulated)',

  capabilities(config: ModelConfig): ModelCapabilities {
    return testCapabilities(config);
  },

  async chat(
    config: ModelConfig,
    request: ChatRequest,
    _apiKey: string | null,
    options?: { fetchImpl?: typeof fetch; signal?: AbortSignal; timeoutMs?: number },
  ): Promise<ChatResponse> {
    const startedAt = Date.now();
    const control = createCallControl({
      timeoutMs: options?.timeoutMs ?? config.timeoutMs,
      signals: [request?.signal, options?.signal],
      provider: TEST_PROVIDER_ID,
      requestId: request?.requestId,
    });
    try {
      validateChatRequest(request);
      const preAbort = control.abortError();
      if (preAbort) throw preAbort;
      const { scenario } = extractTestScenario(config, request);
      const err = scenarioError(scenario);
      if (err) throw err;
      let decision: ScenarioDecision;
      if (scenario === 'slow') {
        const content = buildSlowContent(request.messages);
        await runSlowDelay(control);
        decision = { content, toolCalls: [], finishReason: 'stop' };
      } else {
        decision = buildDecision(scenario, config, request);
      }
      const usage = estimateUsage(request.messages, request.tools, decision.content, decision.toolCalls);
      return {
        content: decision.content,
        toolCalls: decision.toolCalls,
        finishReason: decision.finishReason,
        usage,
        model: request.model ?? config.model,
        provider: TEST_PROVIDER_ID,
        latencyMs: Math.max(0, Date.now() - startedAt),
      };
    } catch (error) {
      // Timeout / cancellation abort the control signal while sleeping or
      // before the first event; surface the classified timeout/cancelled error.
      const abortErr = control.abortError();
      throw normalizeAiError(abortErr ?? error, { provider: TEST_PROVIDER_ID, requestId: request?.requestId });
    } finally {
      control.cleanup();
    }
  },

  stream(
    config: ModelConfig,
    request: ChatRequest,
    _apiKey: string | null,
    options?: { fetchImpl?: typeof fetch; signal?: AbortSignal; timeoutMs?: number },
  ): StreamingResponse {
    const startedAt = Date.now();
    const controller = createStreamController({
      provider: TEST_PROVIDER_ID,
      requestId: request?.requestId,
      timeoutMs: options?.timeoutMs ?? config.timeoutMs,
      signals: [request?.signal, options?.signal],
    });
    const control = controller.control;

    const finish = (decision: ScenarioDecision): void => {
      if (controller.isClosed()) return;
      const usage = estimateUsage(request.messages, request.tools, decision.content, decision.toolCalls);
      for (const chunk of chunkForStreaming(decision.content)) {
        if (controller.isClosed()) return;
        controller.emit({ type: 'text-delta', text: chunk });
      }
      for (const toolCall of decision.toolCalls) {
        if (controller.isClosed()) return;
        controller.emit({ type: 'tool-call', toolCall });
      }
      if (controller.isClosed()) return;
      controller.emit({ type: 'usage', usage });
      controller.succeed({
        content: decision.content,
        toolCalls: decision.toolCalls,
        finishReason: decision.finishReason,
        usage,
        model: request.model ?? config.model,
        provider: TEST_PROVIDER_ID,
        latencyMs: Math.max(0, Date.now() - startedAt),
      });
    };

    void (async () => {
      try {
        validateChatRequest(request);
        const preAbort = control.abortError();
        if (preAbort) {
          controller.fail(preAbort);
          return;
        }
        const { scenario } = extractTestScenario(config, request);
        const err = scenarioError(scenario);
        if (err) {
          controller.fail(err);
          return;
        }
        if (scenario === 'slow') {
          const content = buildSlowContent(request.messages);
          const chunks = splitChunks(content, SLOW_CHUNK_COUNT);
          for (let i = 0; i < chunks.length; i += 1) {
            if (controller.isClosed()) return;
            if (i > 0) await abortableSleep(SLOW_CHUNK_DELAY_MS, control.signal);
            const abortErr = control.abortError();
            if (abortErr) {
              controller.fail(abortErr);
              return;
            }
            controller.emit({ type: 'text-delta', text: chunks[i] });
          }
          if (controller.isClosed()) return;
          const usage = estimateUsage(request.messages, request.tools, content, []);
          controller.emit({ type: 'usage', usage });
          controller.succeed({
            content,
            toolCalls: [],
            finishReason: 'stop',
            usage,
            model: request.model ?? config.model,
            provider: TEST_PROVIDER_ID,
            latencyMs: Math.max(0, Date.now() - startedAt),
          });
          return;
        }
        const decision = buildDecision(scenario, config, request);
        finish(decision);
      } catch (error) {
        const abortErr = control.abortError();
        controller.fail(abortErr ?? error);
      }
    })();

    return controller.streaming;
  },

  async testConnection(
    config: ModelConfig,
    _apiKey: string | null,
    _options?: { fetchImpl?: typeof fetch; timeoutMs?: number },
  ): Promise<AiTestConnectionResponse> {
    const startedAt = Date.now();
    const caps = testCapabilities(config);
    return {
      ok: true,
      latencyMs: Math.max(0, Date.now() - startedAt),
      provider: TEST_PROVIDER_ID,
      model: config.model,
      capabilities: caps,
      message:
        'EasyTex test provider is ready: simulated deterministic responses, no network request and no API key required. Select a scenario with [eastex-test:<scenario>] in the requestId or prompt.',
      testedAt: nowIso(),
      testMode: 'test-provider',
    };
  },
};

/** Human-readable label used in UI notices for this simulated provider. */
export function describeTestProvider(): string {
  return providerLabel(TEST_PROVIDER_ID) + ' (simulated; no network I/O)';
}
