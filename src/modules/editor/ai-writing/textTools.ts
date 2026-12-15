/**
 * EasyTex V0.4 — pure helpers for the AI writing / compile-fix panel.
 * Diff, learning-explanation parsing, paragraph extraction, project snapshot
 * assembly and apply-gating rules (unit-testable; no React / network calls).
 */
import { diffWordsWithSpace } from 'diff';
import type {
  BilingualDraft,
  ProtectedContentCheck,
  ProjectSnapshot,
  WritingModelInfo,
  WritingResult,
} from '@shared/aiContracts';
import type {
  Experiment,
  Figure,
  PaperTable,
  Project,
  Reference,
  Task,
  Term,
} from '@/types';

export type DiffKind = 'same' | 'add' | 'del';

export interface DiffToken {
  kind: DiffKind;
  text: string;
}

export interface TextDiff {
  tokens: DiffToken[];
  additions: number;
  deletions: number;
  changed: boolean;
}

/** Word-level diff (keeps punctuation/whitespace) for original → suggestion. */
export function buildTextDiff(before: string, after: string): TextDiff {
  const a = typeof before === 'string' ? before : '';
  const b = typeof after === 'string' ? after : '';
  if (a === b) return { tokens: a ? [{ kind: 'same', text: a }] : [], additions: 0, deletions: 0, changed: false };
  const parts = diffWordsWithSpace(a, b);
  const tokens: DiffToken[] = [];
  let additions = 0;
  let deletions = 0;
  for (const part of parts) {
    const kind: DiffKind = part.added ? 'add' : part.removed ? 'del' : 'same';
    if (kind === 'add') additions += part.value.trim().split(/\s+/).filter(Boolean).length || 1;
    if (kind === 'del') deletions += part.value.trim().split(/\s+/).filter(Boolean).length || 1;
    tokens.push({ kind, text: part.value });
  }
  return { tokens, additions, deletions, changed: true };
}

/** FNV-1a hash used to cache realtime candidates by text + language. */
export function hashText(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36) + '-' + text.length.toString(36);
}

/** True when the text contains at least two CJK characters. */
export function looksChinese(text: string): boolean {
  const matches = (text ?? '').match(/[\u3400-\u9fff]/g);
  return Boolean(matches && matches.length >= 2);
}

/* ----------------------------- Learning explanation ----------------------------- */

export interface LearningExplanation {
  summary?: string;
  problems: string[];
  reasons: string[];
  style?: string;
  wordChoice: string[];
  grammar: string[];
  alternatives: string[];
}

export interface ParsedLearning {
  structured: LearningExplanation | null;
  raw: string;
}

function toStringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item ?? '').trim()).filter(Boolean);
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return [];
}

/**
 * Learning-mode explanations may be a JSON object (problems/reasons/style/
 * wordChoice/grammar/alternatives) or plain markdown/text. Parse defensively.
 */
export function parseLearningExplanation(raw: string): ParsedLearning {
  const text = typeof raw === 'string' ? raw : '';
  const trimmed = text.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (obj && typeof obj === 'object') {
        const structured: LearningExplanation = {
          summary: typeof obj.summary === 'string' ? obj.summary.trim() : undefined,
          problems: toStringList(obj.problems),
          reasons: toStringList(obj.reasons),
          style: typeof obj.style === 'string' ? obj.style.trim() : toStringList(obj.style).join(' '),
          wordChoice: toStringList(obj.wordChoice ?? obj['word-choice'] ?? obj.word_choice),
          grammar: toStringList(obj.grammar),
          alternatives: toStringList(obj.alternatives),
        };
        const hasContent =
          structured.summary ||
          structured.problems.length ||
          structured.reasons.length ||
          structured.style ||
          structured.wordChoice.length ||
          structured.grammar.length ||
          structured.alternatives.length;
        if (hasContent) return { structured, raw: text };
      }
    } catch {
      /* fall through to plain text */
    }
  }
  // Tolerate a JSON object embedded in prose / fenced code.
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
  if (fence && fence[1].trim().startsWith('{')) {
    const inner = parseLearningExplanation(fence[1]);
    if (inner.structured) return { structured: inner.structured, raw: text };
  }
  return { structured: null, raw: text };
}

/* ----------------------------- Paragraph extraction ----------------------------- */

export interface ParagraphInfo {
  id: string;
  index: number;
  start: number;
  end: number;
  text: string;
  label: string;
  line: number;
}

const SKIP_BLOCK_RE =
  /^(?:\\(?:documentclass|usepackage|title|author|date|maketitle|bibliography|bibliographystyle|section|subsection|subsubsection|label)\b|\\begin\{(?:document|thebibliography)\}|\\end\{(?:document|thebibliography)\})/;

function plainPreview(text: string, max = 54): string {
  const plain = text
    .replace(/\\[a-zA-Z@]+\*?(?:\[[^\]]*\])?(?:\{[^{}]*\})?/g, ' ')
    .replace(/[$#%&_{}~^\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > max ? plain.slice(0, max - 1) + '…' : plain;
}

function lineNumberAt(content: string, offset: number): number {
  let line = 1;
  const limit = Math.max(0, Math.min(content.length, offset));
  for (let i = 0; i < limit; i += 1) if (content[i] === '\n') line += 1;
  return line;
}

/**
 * Extract prose paragraphs (blank-line separated blocks) for the paragraph
 * picker. Preamble/structure-only blocks are skipped so the first entry is the
 * first real paragraph (abstract/introduction prose).
 */
export function extractParagraphs(content: string, limit = 80): ParagraphInfo[] {
  const source = typeof content === 'string' ? content : '';
  if (!source.trim()) return [];
  const out: ParagraphInfo[] = [];
  const re = /(?:^|\n)[ \t]*\n+/g;
  const blocks: { start: number; end: number }[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    const splitAt = match.index + (source[match.index] === '\n' ? 1 : 0);
    if (splitAt > cursor) blocks.push({ start: cursor, end: splitAt });
    cursor = re.lastIndex;
  }
  if (cursor < source.length) blocks.push({ start: cursor, end: source.length });

  for (const block of blocks) {
    let start = block.start;
    let end = block.end;
    while (start < end && /\s/.test(source[start])) start += 1;
    while (end > start && /\s/.test(source[end - 1])) end -= 1;
    if (end <= start) continue;
    const text = source.slice(start, end);
    const trimmed = text.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('%')) continue;
    if (SKIP_BLOCK_RE.test(trimmed)) continue;
    // Only prose-like blocks: must contain letters, and not be a single env/command line.
    if (!/[A-Za-z\u3400-\u9fff]/.test(trimmed)) continue;
    if (/^\\begin\{[^}]+\}[\s\S]*\\end\{[^}]+\}$/.test(trimmed)) {
      // Keep paragraphs inside document-level blocks only when they contain prose text.
      const withoutEnv = trimmed.replace(/\\begin\{[^}]+\}|\\end\{[^}]+\}/g, '').trim();
      if (!/[A-Za-z]{12,}/.test(withoutEnv)) continue;
    }
    const index = out.length;
    out.push({
      id: 'para-' + index,
      index,
      start,
      end,
      text,
      label: index + 1 + '. ' + plainPreview(text),
      line: lineNumberAt(source, start),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Locate a 1-based source line's character range (used by compile-fix preview). */
export function lineRangeAt(content: string, line: number): { start: number; end: number; text: string; line: number } | null {
  if (!content) return null;
  const lines = content.split('\n');
  const target = Math.max(1, Math.min(lines.length, Math.floor(line) || 1));
  let start = 0;
  for (let i = 0; i < target - 1; i += 1) start += lines[i].length + 1;
  let end = start + (lines[target - 1]?.length ?? 0);
  let text = content.slice(start, end);
  if (text.endsWith('\r')) {
    text = text.slice(0, -1);
    end -= 1;
  }
  return { start, end, text, line: target };
}

/* ----------------------------- Project snapshot ----------------------------- */

export interface SnapshotSources {
  project: Project | null;
  references: Reference[];
  experiments: Experiment[];
  tables: PaperTable[];
  tasks: Task[];
  figures: Figure[];
  terms: Term[];
}

/** Assemble the lightweight project-scoped snapshot sent with writing requests. */
export function buildProjectSnapshot(input: SnapshotSources): ProjectSnapshot {
  const project = input.project;
  const snapshot: ProjectSnapshot = {
    projectId: project?.id ?? '',
    ...(project
      ? {
          project: {
            id: project.id,
            name: project.name,
            title: project.title,
            description: project.description,
            targetVenue: project.targetVenue,
            template: project.template,
            mainFile: project.mainFile,
            origin: project.origin,
            trust: project.trust,
            field: project.field,
          },
        }
      : {}),
    references: input.references.map((ref) => ({
      id: ref.id,
      key: ref.key,
      title: ref.title,
      authors: ref.authors,
      year: ref.year,
      venue: ref.venue,
      doi: ref.doi,
      abstract: ref.abstract,
      pdfName: ref.pdfName,
      literatureId: ref.literatureId,
      tags: ref.tags,
    })),
    experiments: input.experiments.map((exp) => ({
      id: exp.id,
      name: exp.name,
      status: exp.status,
      dataset: exp.dataset,
      backbone: exp.backbone,
      metrics: exp.metrics.map((metric) => ({
        name: metric.name,
        value: metric.value,
        unit: metric.unit,
        direction: metric.direction,
      })),
      params: exp.params,
      notes: exp.notes,
      isMock: exp.isMock,
      projectId: exp.projectId,
    })),
    tables: input.tables.map((table) => ({
      id: table.id,
      label: table.label,
      caption: table.caption,
      projectId: table.projectId,
      columns: table.columns.map((column) => ({ key: column.id, label: column.label, direction: column.direction })),
      rows: table.rows.map((row) => ({
        label: row.cells[table.columns[0]?.id ?? ''] ?? row.id,
        values: Object.fromEntries(table.columns.map((column) => [column.id, row.cells[column.id] ?? ''])),
      })),
      isMock: false,
    })),
    tasks: input.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      priority: task.priority,
      category: task.category,
      description: task.description,
      projectId: task.projectId,
    })),
    figures: input.figures.map((figure) => ({
      id: figure.id,
      name: figure.name,
      kind: figure.kind,
      caption: figure.caption,
      projectId: figure.projectId,
      isMock: false,
    })),
    terms: input.terms.map((term) => ({
      id: term.id,
      zh: term.zh,
      en: term.en,
      abbr: term.abbr,
      sourcePaper: term.sourcePaper,
      status: term.status,
      projectId: term.projectId,
    })),
  };
  return snapshot;
}

/* ----------------------------- Model badge & apply gating ----------------------------- */

export type ModelBadgeKind = 'real' | 'local' | 'test' | 'demo';

export function modelBadge(model: WritingModelInfo | null | undefined): { kind: ModelBadgeKind; label: string; detail: string } {
  if (!model || model.provider === 'eastex-demo' || model.provider === 'none') {
    return { kind: 'demo', label: 'demo', detail: model?.model || 'eastex-demo' };
  }
  if (model.isTest || model.provider === 'eastex-test') {
    return { kind: 'test', label: 'test', detail: model.model || 'eastex-test' };
  }
  const local = model.provider === 'local-openai' || Boolean(model.simulated);
  return { kind: local ? 'local' : 'real', label: local ? 'local' : 'real', detail: model.model || String(model.provider) };
}

export interface ApplyGate {
  allowed: boolean;
  reasonKey: string;
  requiresConfirmNote: boolean;
}

/**
 * Apply is allowed only when the protected-content check passed, a plan exists
 * and was not trial-failed, and the real trial validation is satisfied or
 * partial. Learning/explain results never produce patches and cannot apply.
 */
export function evaluateApplyGate(result: WritingResult | null): ApplyGate {
  if (!result) return { allowed: false, reasonKey: 'editor.aiWriting.gate.noResult', requiresConfirmNote: false };
  if (result.error && !result.plan) return { allowed: false, reasonKey: 'editor.aiWriting.gate.error', requiresConfirmNote: false };
  if (!result.protectedContentCheck?.ok) {
    return { allowed: false, reasonKey: 'editor.aiWriting.gate.protection', requiresConfirmNote: false };
  }
  if (result.action === 'explain' || result.mode === 'learning') {
    return { allowed: false, reasonKey: 'editor.aiWriting.gate.noApplyExplain', requiresConfirmNote: false };
  }
  if (result.mode === 'realtime') {
    return { allowed: false, reasonKey: 'editor.aiWriting.gate.realtime', requiresConfirmNote: false };
  }
  const plan = result.plan;
  if (!plan) return { allowed: false, reasonKey: 'editor.aiWriting.gate.noPlan', requiresConfirmNote: false };
  if (plan.status === 'applied') return { allowed: false, reasonKey: 'editor.aiWriting.gate.applied', requiresConfirmNote: false };
  if (plan.status === 'discarded' || plan.status === 'expired') {
    return { allowed: false, reasonKey: 'editor.aiWriting.gate.expired', requiresConfirmNote: false };
  }
  if (plan.status === 'trial-failed') {
    return { allowed: false, reasonKey: 'editor.aiWriting.gate.trialFailed', requiresConfirmNote: false };
  }
  const validation = plan.validation ?? result.trial?.validation ?? null;
  if (!validation) {
    return { allowed: false, reasonKey: 'editor.aiWriting.gate.noTrial', requiresConfirmNote: false };
  }
  if (validation.status === 'compile-failed') {
    return { allowed: false, reasonKey: 'editor.aiWriting.gate.trialFailed', requiresConfirmNote: false };
  }
  if (validation.status === 'unsatisfied' || validation.status === 'unverifiable') {
    return { allowed: false, reasonKey: 'editor.aiWriting.gate.validationNotMet', requiresConfirmNote: false };
  }
  if (!plan.candidateId && !plan.candidatePdfUrl && !result.trial?.candidateId) {
    return { allowed: false, reasonKey: 'editor.aiWriting.gate.noCandidate', requiresConfirmNote: false };
  }
  if (plan.status !== 'trial-ready' && plan.status !== 'draft') {
    return { allowed: false, reasonKey: 'editor.aiWriting.gate.notReady', requiresConfirmNote: false };
  }
  return { allowed: true, reasonKey: '', requiresConfirmNote: validation.status === 'partial' };
}

/** Local staleness check for a loaded bilingual draft against the current source. */
export function draftStaleAgainstSource(draft: BilingualDraft, activeDoc: { path: string; content: string } | null): boolean {
  if (!draft || !activeDoc) return false;
  if (draft.file !== activeDoc.path) return false;
  const { start, end } = draft.range;
  if (start < 0 || end > activeDoc.content.length || end < start) return true;
  const current = activeDoc.content.slice(start, end);
  return current !== draft.englishOriginal;
}

/** Compact protection summary for badges (does not expose raw protected tokens). */
export function protectionSummary(check: ProtectedContentCheck | null | undefined): { ok: boolean; tokens: number; violations: number; mode: string } {
  return {
    ok: Boolean(check?.ok),
    tokens: check?.tokens?.length ?? 0,
    violations: check?.violations?.length ?? 0,
    mode: check?.mode ?? 'suggestion',
  };
}
