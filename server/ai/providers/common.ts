/**
 * EasyTex V0.4 — shared model-provider plumbing.
 *
 * This module is the single place for cross-provider concerns:
 * - AiServiceError + AiErrorInfo construction/classification and secret redaction
 * - request abort/timeout control (caller cancel vs. configured timeout)
 * - HTTP status / provider error-body classification (401/403, 429 + Retry-After,
 *   400/413 context-length, 5xx, network, timeout, cancelled, invalid-response)
 * - SSE parsing, streaming event queue with exactly one terminal event
 * - token estimation (chars/4), provider usage normalization and context budgeting
 * - endpoint validation/derivation (https-only remote, loopback http allowed,
 *   no embedded credentials, no redirects) and request validation
 * - tool-call argument normalization.
 *
 * Security invariant: API keys are passed in via the `apiKey` argument only; they
 * are never persisted, logged, or returned. Error messages are passed through
 * redactSecrets() with the known key(s) before they leave this layer.
 */
import type {
  AiErrorCode,
  AiErrorInfo,
  AiProviderMessage,
  AiStreamEvent,
  AiToolSchema,
  ChatRequest,
  ChatResponse,
  ModelCapabilities,
  ModelConfig,
  ModelProviderId,
  StreamingResponse,
  ToolCall,
  Usage,
} from '../../../shared/aiContracts';

export const DEFAULT_TIMEOUT_MS = 60_000;
export const MAX_ERROR_MESSAGE_CHARS = 600;
export const MAX_ERROR_BODY_CHARS = 16_384;
export const DEFAULT_ANTHROPIC_VERSION = '2023-06-01';

export const PROVIDER_LABELS: Record<ModelProviderId, string> = {
  'openai-compatible': 'OpenAI-compatible',
  anthropic: 'Anthropic',
  'local-openai': 'Local OpenAI-compatible',
  'eastex-test': 'EasyTex test provider',
};

export function providerLabel(provider: ModelProviderId): string {
  return PROVIDER_LABELS[provider] ?? provider;
}

/* ========================================================================== */
/* Errors                                                                      */
/* ========================================================================== */

/**
 * Error thrown by all model-layer entry points. `info` is the contract-shaped,
 * redacted, serializable description (safe for SSE/JSON responses and logs).
 */
export class AiServiceError extends Error {
  readonly info: AiErrorInfo;

  constructor(info: AiErrorInfo, options?: { cause?: unknown }) {
    super(info.message, options);
    this.name = 'AiServiceError';
    this.info = info;
  }

  get code(): AiErrorCode {
    return this.info.code;
  }

  get retryable(): boolean {
    return this.info.retryable;
  }

  get status(): number | undefined {
    return this.info.status;
  }

  get retryAfterMs(): number | undefined {
    return this.info.retryAfterMs;
  }

  get provider(): ModelProviderId | undefined {
    return this.info.provider;
  }
}

export function isAiServiceError(error: unknown): error is AiServiceError {
  return error instanceof AiServiceError;
}

export function isRetryableCode(code: AiErrorCode): boolean {
  return code === 'rate-limit' || code === 'timeout' || code === 'network' || code === 'server';
}

export interface ErrorContext {
  provider?: ModelProviderId;
  requestId?: string;
  secrets?: Array<string | null | undefined>;
}

/** Build an AiServiceError with default retryability and redacted message. */
export function createAiError(
  code: AiErrorCode,
  message: string,
  extra: Partial<Omit<AiErrorInfo, 'code' | 'message'>> & { secrets?: Array<string | null | undefined> } = {},
): AiServiceError {
  const { secrets, retryable, ...rest } = extra;
  const clean = redactSecrets(message, secrets).slice(0, MAX_ERROR_MESSAGE_CHARS);
  const info: AiErrorInfo = {
    code,
    message: clean,
    retryable: retryable ?? isRetryableCode(code),
    ...rest,
  };
  return new AiServiceError(info);
}

/** Convert any thrown value to a redacted, contract-shaped AiErrorInfo. */
export function normalizeAiError(error: unknown, ctx: ErrorContext = {}): AiServiceError {
  if (isAiServiceError(error)) {
    const clean = redactSecrets(error.info.message, ctx.secrets).slice(0, MAX_ERROR_MESSAGE_CHARS);
    const info: AiErrorInfo = {
      ...error.info,
      message: clean,
      ...(error.info.provider ? {} : ctx.provider ? { provider: ctx.provider } : {}),
      ...(error.info.requestId ? {} : ctx.requestId ? { requestId: ctx.requestId } : {}),
    };
    const changed = info.message !== error.info.message || info.provider !== error.info.provider || info.requestId !== error.info.requestId;
    return changed ? new AiServiceError(info, { cause: error }) : error;
  }
  const raw = error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Unknown model error');
  const name = raw.name || '';
  if (name === 'AbortError') {
    return createAiError('cancelled', 'Request was cancelled.', { ...ctx, retryable: false });
  }
  if (name === 'TimeoutError') {
    return createAiError('timeout', 'Request timed out.', { ...ctx, retryable: true });
  }
  return createAiError('unknown', raw.message || 'Unknown model error', ctx);
}

export function toAiErrorInfo(error: unknown, ctx: ErrorContext = {}): AiErrorInfo {
  return normalizeAiError(error, ctx).info;
}

/* ========================================================================== */
/* Secret redaction                                                            */
/* ========================================================================== */

/** Collect usable secret strings (trimmed, length >= 4) from any arguments. */
export function collectSecrets(...values: Array<string | null | undefined | Array<string | null | undefined>>): string[] {
  const out: string[] = [];
  const visit = (value: string | null | undefined): void => {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (trimmed.length >= 4) out.push(trimmed);
  };
  for (const value of values) {
    if (Array.isArray(value)) value.forEach(visit);
    else visit(value);
  }
  return Array.from(new Set(out));
}

/**
 * Redact API keys and credential-shaped substrings from text that may be
 * logged or returned in an error. Replaces known secret values verbatim, then
 * scrubs common credential patterns (Bearer tokens, sk-* keys, api_key=...).
 */
export function redactSecrets(input: string, secrets: Array<string | null | undefined> = []): string {
  let text = typeof input === 'string' ? input : String(input ?? '');
  for (const secret of secrets) {
    if (typeof secret !== 'string') continue;
    const value = secret.trim();
    if (value.length < 4) continue;
    if (text.includes(value)) text = text.split(value).join('[REDACTED]');
  }
  // Authorization: Bearer <token> (also bare "Bearer <token>" in echoed headers).
  text = text.replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]');
  // Common vendor key prefixes.
  text = text.replace(/\b(?:sk|rk|pk)-(?:ant-|or-|proj-|live-|test-)?[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]');
  text = text.replace(/\b(?:gsk|xai|hf|glpat)[_-][A-Za-z0-9_-]{8,}\b/g, '[REDACTED]');
  // key=value / key: value / "x-api-key": "..." patterns.
  text = text.replace(
    /(\b(?:api[_-]?key|x-api-key|x-goog-api-key|authorization)\b["']?\s*[:=]\s*["']?)(?!Bearer\b)([^\s"',;}\]]{4,})/gi,
    '$1[REDACTED]',
  );
  return text;
}

/* ========================================================================== */
/* Endpoint validation & URL derivation                                        */
/* ========================================================================== */

export const LOOPBACK_HOSTNAMES = ['127.0.0.1', 'localhost', '[::1]', '::1'];

export function isLoopbackHost(hostname: string): boolean {
  const host = (hostname || '').trim().toLowerCase();
  return LOOPBACK_HOSTNAMES.includes(host);
}

export function isLoopbackEndpoint(endpoint: string): boolean {
  try {
    return isLoopbackHost(new URL(endpoint).hostname);
  } catch {
    return false;
  }
}

/**
 * Validate and normalize a provider endpoint URL.
 *
 * Rules (see lead security requirements):
 * - real providers: https:// required; http:// allowed only for 127.0.0.1 /
 *   localhost / [::1]; endpoints with credentials (user:pass@host), query strings
 *   or fragments are rejected;
 * - eastex-test: any non-empty marker string (never dialed), default test://eastex-test;
 * - trailing slashes are stripped; paths are preserved (e.g. https://host/v1).
 *
 * Throws AiServiceError (not-allowed / bad-request); callers wrapping config
 * validation convert it into ApiError(400).
 */
export function normalizeEndpoint(endpoint: string, options: { provider: ModelProviderId }): string {
  const provider = options.provider;
  const raw = typeof endpoint === 'string' ? endpoint.trim() : '';
  if (provider === 'eastex-test') {
    if (!raw) return 'test://eastex-test';
    if (raw.length > 500) throw createAiError('bad-request', 'Test provider endpoint must be at most 500 characters.', { provider });
    return raw.replace(/\/+$/, '') || 'test://eastex-test';
  }
  if (!raw) throw createAiError('bad-request', 'Provider endpoint is required.', { provider });
  if (raw.length > 500) throw createAiError('bad-request', 'Provider endpoint must be at most 500 characters.', { provider });
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw createAiError('bad-request', 'Provider endpoint is not a valid URL.', { provider });
  }
  if (url.username || url.password) {
    throw createAiError('not-allowed', 'Provider endpoint must not contain embedded credentials (user:password@host); configure the API key separately.', { provider });
  }
  if (url.search || raw.includes('?')) {
    throw createAiError('bad-request', 'Provider endpoint must not contain a query string; use the full endpoint path instead.', { provider });
  }
  if (url.hash || raw.includes('#')) {
    throw createAiError('bad-request', 'Provider endpoint must not contain a fragment (#...).', { provider });
  }
  const protocol = url.protocol.toLowerCase();
  if (protocol !== 'https:' && protocol !== 'http:') {
    throw createAiError('bad-request', 'Provider endpoint must use https:// (http:// is allowed only for 127.0.0.1, localhost or [::1]).', { provider });
  }
  if (protocol === 'http:' && !isLoopbackHost(url.hostname)) {
    throw createAiError('not-allowed', 'Remote model endpoints must use https://; plain http:// is allowed only for 127.0.0.1, localhost or [::1].', { provider });
  }
  if (!url.hostname) throw createAiError('bad-request', 'Provider endpoint has no host.', { provider });
  return raw.replace(/\/+$/, '');
}

/** Re-validate an already-normalized endpoint before any network request. */
export function assertEndpointAllowed(endpoint: string, provider: ModelProviderId): string {
  return normalizeEndpoint(endpoint, { provider });
}

/**
 * OpenAI-compatible URL derivation.
 * - if endpoint ends with /chat/completions it is used as-is for chat;
 * - otherwise /chat/completions is appended (endpoint may end with /v1 or not);
 * - /models is derived from the API base (with /chat/completions stripped).
 */
export function resolveOpenAiCompatibleUrls(endpoint: string): { apiBase: string; chatUrl: string; modelsUrl: string } {
  const base = endpoint.trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(base)) {
    const apiBase = base.replace(/\/chat\/completions$/i, '');
    return { apiBase, chatUrl: base, modelsUrl: apiBase + '/models' };
  }
  return { apiBase: base, chatUrl: base + '/chat/completions', modelsUrl: base + '/models' };
}

/**
 * Anthropic URL derivation: base endpoint + /v1/messages unless the caller
 * already supplied /v1/messages (or a /messages endpoint); an endpoint ending
 * in /v1 gets /messages appended.
 */
export function resolveAnthropicMessagesUrl(endpoint: string): { messagesUrl: string } {
  const base = endpoint.trim().replace(/\/+$/, '');
  if (/\/v1\/messages$/i.test(base)) return { messagesUrl: base };
  if (/\/messages$/i.test(base)) return { messagesUrl: base };
  if (/\/v1$/i.test(base)) return { messagesUrl: base + '/messages' };
  return { messagesUrl: base + '/v1/messages' };
}

/* ========================================================================== */
/* Token estimation, usage extraction and context budgeting                    */
/* ========================================================================== */

/** Deterministic token estimate used when a provider does not report usage: chars / 4. */
export function estimateTokensFromChars(chars: number): number {
  if (!Number.isFinite(chars) || chars <= 0) return 0;
  return Math.ceil(chars / 4);
}

/** Prompt chars = message contents + optional name/toolCallId/toolCall data + tool schemas. */
export function promptCharsOfMessages(messages: AiProviderMessage[], tools?: AiToolSchema[]): number {
  let chars = 0;
  for (const message of messages ?? []) {
    if (typeof message.content === 'string') chars += message.content.length;
    if (message.name) chars += message.name.length;
    if (message.toolCallId) chars += message.toolCallId.length;
    for (const call of message.toolCalls ?? []) chars += call.name.length + call.arguments.length;
  }
  if (tools && tools.length > 0) {
    try {
      chars += JSON.stringify(tools).length;
    } catch {
      /* ignore non-serializable schemas */
    }
  }
  return chars;
}

export function estimatePromptTokens(messages: AiProviderMessage[], tools?: AiToolSchema[]): number {
  return estimateTokensFromChars(promptCharsOfMessages(messages, tools));
}

export function estimateCompletionTokens(content: string, toolCalls: ToolCall[] = []): number {
  let chars = typeof content === 'string' ? content.length : 0;
  for (const call of toolCalls) chars += call.name.length + call.arguments.length;
  return estimateTokensFromChars(chars);
}

export function estimateUsage(
  messages: AiProviderMessage[],
  tools: AiToolSchema[] | undefined,
  content: string,
  toolCalls: ToolCall[] = [],
): Usage {
  const promptTokens = estimatePromptTokens(messages, tools);
  const completionTokens = estimateCompletionTokens(content, toolCalls);
  return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, source: 'estimated' };
}

function nonNegativeInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.round(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n) && n >= 0) return Math.round(n);
  }
  return undefined;
}

/**
 * Normalize provider-reported usage. Accepts OpenAI ({prompt_tokens,
 * completion_tokens, total_tokens}), Anthropic ({input_tokens, output_tokens,
 * cache_creation_input_tokens, cache_read_input_tokens}) and generic camelCase
 * shapes. Falls back to chars/4 estimation (source: 'estimated') when the
 * provider reported nothing usable.
 */
export function extractUsage(
  raw: unknown,
  messages: AiProviderMessage[],
  tools: AiToolSchema[] | undefined,
  content: string,
  toolCalls: ToolCall[] = [],
): Usage {
  if (raw && typeof raw === 'object') {
    const u = raw as Record<string, unknown>;
    const inputTokens = nonNegativeInt(u.input_tokens);
    const cacheCreate = nonNegativeInt(u.cache_creation_input_tokens) ?? 0;
    const cacheRead = nonNegativeInt(u.cache_read_input_tokens) ?? 0;
    let promptTokens = nonNegativeInt(u.prompt_tokens) ?? nonNegativeInt(u.promptTokens);
    if (promptTokens === undefined && inputTokens !== undefined) {
      promptTokens = inputTokens + cacheCreate + cacheRead;
    }
    let completionTokens =
      nonNegativeInt(u.completion_tokens) ?? nonNegativeInt(u.completionTokens) ?? nonNegativeInt(u.output_tokens);
    let totalTokens = nonNegativeInt(u.total_tokens) ?? nonNegativeInt(u.totalTokens);
    if (totalTokens === undefined && promptTokens !== undefined && completionTokens !== undefined) {
      totalTokens = promptTokens + completionTokens;
    }
    if (promptTokens !== undefined || completionTokens !== undefined || totalTokens !== undefined) {
      const usage: Usage = { source: 'provider' };
      if (promptTokens !== undefined) usage.promptTokens = promptTokens;
      if (completionTokens !== undefined) usage.completionTokens = completionTokens;
      if (totalTokens !== undefined) usage.totalTokens = totalTokens;
      return usage;
    }
  }
  return estimateUsage(messages, tools, content, toolCalls);
}

export interface ContextBudgetMetadata {
  provider: ModelProviderId;
  model: string;
  /** Configured context window in tokens. */
  contextWindow: number;
  /** maxTokens requested by the caller/config before clamping. */
  requestedMaxTokens: number;
  /** maxTokens actually sent to the provider (clamped to fit the context window). */
  effectiveMaxTokens: number;
  /** Input token budget: min(90% of contextWindow, contextWindow - effectiveMaxTokens). */
  inputBudgetTokens: number;
  estimatedInputTokensBefore: number;
  /** Estimated input tokens after dropping old history turns. */
  estimatedInputTokens: number;
  /** Number of messages removed from the request history. */
  droppedMessages: number;
  /** Original indices of the removed messages. */
  droppedMessageIndices: number[];
  /** True when at least one old history message was dropped. */
  truncated: boolean;
  /** True when the request still exceeds the input budget after dropping droppable history. */
  overBudget: boolean;
  notes: string[];
}

export interface PreparedChatRequest {
  request: ChatRequest;
  budget: ContextBudgetMetadata;
}

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

/**
 * Context-window budgeting for one chat request.
 *
 * Policy (kept deliberately conservative so required context is never silently
 * mangled):
 * - system messages are never dropped or truncated;
 * - the last user message and every message after it (tool loop) are protected;
 * - only older history turns before the last user message are dropped, oldest
 *   first, in whole groups (an assistant tool_calls turn together with its tool
 *   results) until the estimated input fits the input budget;
 * - if the protected part alone still exceeds the budget, nothing else is
 *   truncated: `overBudget` is reported and the request is sent as-is so the
 *   provider can return an authoritative context-length error (400/413), which
 *   is classified as `context-length`;
 * - `effectiveMaxTokens` is clamped so output reservation fits the context window;
 * - the returned request has `maxTokens` set to the effective value and
 *   `temperature` defaulted from the config.
 *
 * Budget metadata is surfaced through `onBudget` callbacks, the service stream
 * handle (`.budget`) and the exported prepare/prepareRequest helpers; the
 * shared ChatResponse contract is left unchanged.
 */
export function budgetChatRequest(config: ModelConfig, request: ChatRequest): PreparedChatRequest {
  const contextWindow = Math.max(256, Math.round(config.contextWindow || 8192));
  const requestedMaxTokens = Math.max(1, Math.round(request.maxTokens ?? config.maxTokens ?? 1024));
  const effectiveMaxTokens = clampInt(requestedMaxTokens, 1, Math.max(1, contextWindow - 64));
  const inputBudgetTokens = Math.max(64, Math.min(Math.floor(contextWindow * 0.9), contextWindow - effectiveMaxTokens));
  const notes: string[] = [];
  if (effectiveMaxTokens !== requestedMaxTokens) {
    notes.push('maxTokens clamped from ' + requestedMaxTokens + ' to ' + effectiveMaxTokens + ' to fit contextWindow ' + contextWindow + '.');
  }
  const baseMessages = Array.isArray(request.messages) ? request.messages : [];
  const beforeTokens = estimatePromptTokens(baseMessages, request.tools);
  const temperature = request.temperature ?? config.temperature;
  const baseRequest: ChatRequest = {
    ...request,
    temperature,
    maxTokens: effectiveMaxTokens,
  };
  const budget: ContextBudgetMetadata = {
    provider: config.provider,
    model: request.model ?? config.model,
    contextWindow,
    requestedMaxTokens,
    effectiveMaxTokens,
    inputBudgetTokens,
    estimatedInputTokensBefore: beforeTokens,
    estimatedInputTokens: beforeTokens,
    droppedMessages: 0,
    droppedMessageIndices: [],
    truncated: false,
    overBudget: beforeTokens > inputBudgetTokens,
    notes,
  };
  if (beforeTokens <= inputBudgetTokens) {
    return { request: baseRequest, budget };
  }

  // Find protected tail: last user message (inclusive) and everything after it.
  let lastUserIndex = -1;
  for (let i = baseMessages.length - 1; i >= 0; i -= 1) {
    if (baseMessages[i].role === 'user') {
      lastUserIndex = i;
      break;
    }
  }
  const protectedFrom = lastUserIndex >= 0 ? lastUserIndex : Math.max(0, baseMessages.length - 1);

  // Group droppable history: assistant tool_calls + following tool results are one group.
  interface DropGroup {
    indices: number[];
  }
  const groups: DropGroup[] = [];
  let i = 0;
  while (i < protectedFrom) {
    const message = baseMessages[i];
    if (message.role === 'system') {
      i += 1;
      continue;
    }
    if (message.role === 'assistant' && (message.toolCalls?.length ?? 0) > 0) {
      const indices = [i];
      let j = i + 1;
      while (j < protectedFrom && baseMessages[j].role === 'tool') {
        indices.push(j);
        j += 1;
      }
      groups.push({ indices });
      i = j;
      continue;
    }
    if (message.role === 'tool') {
      // Orphan tool message without matching assistant in history: drop alone.
      groups.push({ indices: [i] });
      i += 1;
      continue;
    }
    groups.push({ indices: [i] });
    i += 1;
  }

  const dropped = new Set<number>();
  let currentTokens = beforeTokens;
  for (const group of groups) {
    if (currentTokens <= inputBudgetTokens) break;
    const kept = baseMessages.filter((_, idx) => idx < protectedFrom || idx >= protectedFrom);
    void kept;
    // Remove this whole group and recompute the exact estimate.
    for (const idx of group.indices) dropped.add(idx);
    const remaining = baseMessages.filter((_, idx) => !dropped.has(idx));
    currentTokens = estimatePromptTokens(remaining, request.tools);
  }

  const remainingMessages = baseMessages.filter((_, idx) => !dropped.has(idx));
  const droppedIndices = Array.from(dropped).sort((a, b) => a - b);
  if (droppedIndices.length > 0) {
    budget.droppedMessages = droppedIndices.length;
    budget.droppedMessageIndices = droppedIndices;
    budget.estimatedInputTokens = currentTokens;
    budget.truncated = true;
    budget.overBudget = currentTokens > inputBudgetTokens;
    notes.push(
      'Dropped ' + droppedIndices.length + ' older message(s) before the last user message to fit the context budget (' +
        beforeTokens + ' -> ' + currentTokens + ' estimated tokens, budget ' + inputBudgetTokens + ').',
    );
  }
  if (budget.overBudget) {
    notes.push(
      'Protected system/tool/latest-user content still exceeds the input budget (' +
        currentTokens + ' > ' + inputBudgetTokens + '); request sent unchanged so the provider can report context-length.',
    );
  }
  const nextRequest: ChatRequest = droppedIndices.length > 0 ? { ...baseRequest, messages: remainingMessages } : baseRequest;
  budget.estimatedInputTokens = currentTokens;
  return { request: nextRequest, budget };
}

/* ========================================================================== */
/* Call control (timeout + cancellation)                                       */
/* ========================================================================== */

export const TIMEOUT_ABORT_REASON = 'eastex-ai-timeout';

export interface CallControl {
  /** Signal to hand to fetch() and stream readers. Aborts on timeout or cancel. */
  readonly signal: AbortSignal;
  /** True once the configured timeout fired. */
  timedOut(): boolean;
  /** True once any abort (timeout or caller cancel) happened. */
  aborted(): boolean;
  /** Cancel the call from the caller side (used by streaming.abort()). */
  cancel(reason?: string): void;
  timeoutError(): AiServiceError;
  cancelledError(reason?: string): AiServiceError;
  /** Timeout/cancel error if the control was aborted, else null. */
  abortError(): AiServiceError | null;
  cleanup(): void;
}

export interface CallControlOptions {
  timeoutMs?: number;
  signals?: Array<AbortSignal | null | undefined>;
  provider?: ModelProviderId;
  requestId?: string;
  defaultTimeoutMs?: number;
}

export function createCallControl(options: CallControlOptions = {}): CallControl {
  const provider = options.provider;
  const requestId = options.requestId;
  const rawTimeout = options.timeoutMs;
  const timeoutMs = typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout > 0
    ? Math.max(1, Math.floor(rawTimeout))
    : options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  let cancelled = false;
  let cancelReason: string | undefined;
  let cleaned = false;
  const listeners: Array<{ signal: AbortSignal; handler: () => void }> = [];

  const onExternalAbort = (signal: AbortSignal): void => {
    if (timedOut || cancelled) return;
    cancelled = true;
    const reason = signal.reason;
    if (typeof reason === 'string' && reason !== TIMEOUT_ABORT_REASON) cancelReason = reason;
    else if (reason instanceof Error && reason.name !== 'AbortError' && reason.message) cancelReason = reason.message;
    if (!controller.signal.aborted) controller.abort(reason);
  };

  for (const signal of options.signals ?? []) {
    if (!signal) continue;
    if (signal.aborted) {
      onExternalAbort(signal);
      continue;
    }
    const handler = (): void => onExternalAbort(signal);
    signal.addEventListener('abort', handler, { once: true });
    listeners.push({ signal, handler });
  }

  const timer = setTimeout(() => {
    if (controller.signal.aborted) return;
    timedOut = true;
    controller.abort(TIMEOUT_ABORT_REASON);
  }, timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();

  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(timer);
    for (const { signal, handler } of listeners) {
      try {
        signal.removeEventListener('abort', handler);
      } catch {
        /* ignore */
      }
    }
    listeners.length = 0;
  };

  const timeoutError = (): AiServiceError =>
    createAiError('timeout', 'Request timed out after ' + timeoutMs + ' ms.', { provider, requestId, retryable: true });
  const cancelledError = (reason?: string): AiServiceError => {
    const suffix = reason && reason !== TIMEOUT_ABORT_REASON ? ': ' + reason : '';
    return createAiError('cancelled', 'Request was cancelled' + suffix + '.', { provider, requestId, retryable: false });
  };
  const abortError = (): AiServiceError | null => {
    if (timedOut) return timeoutError();
    if (cancelled || controller.signal.aborted) return cancelledError(cancelReason);
    return null;
  };

  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    aborted: () => controller.signal.aborted,
    cancel(reason?: string) {
      if (timedOut || cancelled) return;
      cancelled = true;
      cancelReason = reason;
      if (!controller.signal.aborted) controller.abort(reason ?? 'cancelled');
    },
    timeoutError,
    cancelledError,
    abortError,
    cleanup,
  };
}

export function isAbortLikeError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { name?: string; code?: string };
  return e.name === 'AbortError' || e.name === 'TimeoutError' || e.code === 'ABORT_ERR';
}

function errorCauseCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const e = error as { code?: unknown; cause?: unknown };
  if (typeof e.code === 'string') return e.code;
  const cause = e.cause;
  if (cause && typeof cause === 'object') {
    const c = cause as { code?: unknown; errno?: unknown; message?: unknown };
    if (typeof c.code === 'string') return c.code;
    if (typeof c.errno === 'string') return c.errno;
  }
  return undefined;
}

function errorMessageOf(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown }).cause;
    if (cause instanceof Error && cause.message && cause.message !== error.message) return error.message + ' (' + cause.message + ')';
    return error.message || error.name;
  }
  return typeof error === 'string' ? error : 'unknown error';
}

/**
 * Classify a fetch/stream transport failure: timeout/cancel first (from the
 * call control), then network. All messages are redacted and never include
 * request headers or keys.
 */
export function classifyTransportError(error: unknown, control: CallControl, ctx: ErrorContext = {}): AiServiceError {
  const abortErr = control.abortError();
  if (abortErr) {
    const redacted = normalizeAiError(abortErr, ctx);
    return redacted;
  }
  const name = error && typeof error === 'object' ? (error as { name?: string }).name : undefined;
  if (name === 'TimeoutError') return createAiError('timeout', 'Request timed out.', { ...ctx, retryable: true });
  if (name === 'AbortError') return createAiError('cancelled', 'Request was cancelled.', { ...ctx, retryable: false });
  const code = errorCauseCode(error);
  const detail = errorMessageOf(error);
  const message = 'Network error contacting ' + providerLabel(ctx.provider ?? 'openai-compatible') + ' endpoint: ' + (code ? code + ' — ' : '') + detail;
  return createAiError('network', message, { ...ctx, retryable: true });
}

/* ========================================================================== */
/* HTTP error classification                                                   */
/* ========================================================================== */

export type HeaderSource = Headers | Record<string, string | string[] | undefined>;

export function getHeader(headers: HeaderSource | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  if (typeof (headers as Headers).get === 'function') {
    const value = (headers as Headers).get(name);
    return value === null ? undefined : value;
  }
  const target = name.toLowerCase();
  for (const key of Object.keys(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === target) {
      const value = (headers as Record<string, unknown>)[key];
      if (Array.isArray(value)) return value.length ? String(value[0]) : undefined;
      return value === undefined || value === null ? undefined : String(value);
    }
  }
  return undefined;
}

export interface ParsedErrorBody {
  message?: string;
  code?: string;
  type?: string;
  retryAfterMs?: number;
}

/** Extract a human message/code/retry hint from an OpenAI/Anthropic/generic error body. */
export function parseErrorBody(bodyText: string | undefined): ParsedErrorBody {
  const text = (bodyText ?? '').trim();
  if (!text) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { message: text.slice(0, 400) };
  }
  if (!parsed || typeof parsed !== 'object') return { message: text.slice(0, 400) };
  const body = parsed as Record<string, unknown>;
  const out: ParsedErrorBody = {};
  const err = body.error;
  if (err && typeof err === 'object') {
    const e = err as Record<string, unknown>;
    if (typeof e.message === 'string') out.message = e.message;
    else if (typeof e.msg === 'string') out.message = e.msg;
    if (typeof e.code === 'string') out.code = e.code;
    if (typeof e.type === 'string') out.type = e.type;
    if (e.code === undefined && typeof e.code === 'number') out.code = String(e.code);
    const retry = e.retry_after ?? e.retry_after_ms ?? e.retryAfterMs;
    if (typeof retry === 'number' && Number.isFinite(retry) && retry >= 0) {
      out.retryAfterMs = e.retry_after_ms !== undefined || e.retryAfterMs !== undefined ? Math.round(retry) : Math.round(retry * 1000);
    }
  } else if (typeof err === 'string') {
    out.message = err;
  }
  if (out.message === undefined) {
    if (typeof body.message === 'string') out.message = body.message;
    else if (typeof body.msg === 'string') out.message = body.msg;
    else if (typeof body.detail === 'string') out.message = body.detail;
  }
  if (out.code === undefined) {
    if (typeof body.code === 'string') out.code = body.code;
    else if (typeof body.code === 'number') out.code = String(body.code);
  }
  if (out.type === undefined && typeof body.type === 'string') out.type = body.type;
  if (out.retryAfterMs === undefined) {
    const retry = body.retry_after ?? body.retry_after_ms ?? body.retryAfterMs;
    if (typeof retry === 'number' && Number.isFinite(retry) && retry >= 0) {
      out.retryAfterMs = body.retry_after_ms !== undefined || body.retryAfterMs !== undefined ? Math.round(retry) : Math.round(retry * 1000);
    }
  }
  return out;
}

/** Parse retry hints from headers and/or a parsed error body into milliseconds. */
export function parseRetryAfterMs(headers: HeaderSource | undefined, body?: ParsedErrorBody): number | undefined {
  const headerMs = getHeader(headers, 'retry-after-ms');
  if (headerMs !== undefined && headerMs.trim() !== '') {
    const n = Number(headerMs);
    if (Number.isFinite(n) && n >= 0) return Math.round(n);
  }
  const retryAfter = getHeader(headers, 'retry-after');
  if (retryAfter !== undefined && retryAfter.trim() !== '') {
    const raw = retryAfter.trim();
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
    const at = Date.parse(raw);
    if (Number.isFinite(at)) return Math.max(0, at - Date.now());
  }
  const resetAfter = getHeader(headers, 'x-ratelimit-reset-after');
  if (resetAfter !== undefined && resetAfter.trim() !== '') {
    const seconds = Number(resetAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  }
  if (body?.retryAfterMs !== undefined) return body.retryAfterMs;
  return undefined;
}

const CONTEXT_LENGTH_PATTERNS: RegExp[] = [
  /context[ _-]?length/i,
  /maximum context/i,
  /context window/i,
  /prompt is too long/i,
  /input (?:length|is too long)/i,
  /too many tokens/i,
  /reduce the length of the messages/i,
  /max_tokens[^.]*exceed/i,
  /exceeds? (?:the )?(?:maximum|model'?s?) (?:context|token)/i,
  /token limit/i,
  /上下文长度|超出.*上下文|提示词过长/,
];

export function looksLikeContextLength(text: string): boolean {
  return CONTEXT_LENGTH_PATTERNS.some((re) => re.test(text));
}

export interface HttpErrorContext extends ErrorContext {
  provider: ModelProviderId;
  status: number;
  headers?: HeaderSource;
  bodyText?: string;
  /** Override the status text used when the body has no message. */
  statusText?: string;
}

/**
 * Classify a provider HTTP error response into a redacted AiServiceError.
 * Mapping: 401/403 -> auth; 429 -> rate-limit (retryable, retryAfterMs from
 * Retry-After/body); 408 -> timeout; 413 -> context-length; 400/422 ->
 * context-length when the body looks like a context/token-limit error else
 * bad-request; 5xx -> server (retryable); other 4xx -> bad-request;
 * non-error status carrying an error payload -> best-effort by error type/code.
 */
export function classifyHttpError(ctx: HttpErrorContext): AiServiceError {
  const parsed = parseErrorBody(ctx.bodyText);
  const rawMessage = (parsed.message ?? '').trim();
  const errCode = (parsed.code ?? '').trim();
  const errType = (parsed.type ?? '').trim();
  const haystack = [errCode, errType, rawMessage].filter(Boolean).join(' ');
  const status = ctx.status;
  const retryAfterMs = parseRetryAfterMs(ctx.headers, parsed);
  const requestId =
    getHeader(ctx.headers, 'x-request-id') ??
    getHeader(ctx.headers, 'request-id') ??
    getHeader(ctx.headers, 'openai-request-id') ??
    getHeader(ctx.headers, 'anthropic-request-id') ??
    ctx.requestId;
  const secrets = collectSecrets(ctx.secrets, ctx.requestId);
  const label = providerLabel(ctx.provider);
  let code: AiErrorCode;
  let retryable: boolean;
  const bodyLower = haystack.toLowerCase();
  if (status === 401 || status === 403) {
    code = 'auth';
    retryable = false;
  } else if (status === 429) {
    code = 'rate-limit';
    retryable = true;
  } else if (status === 408) {
    code = 'timeout';
    retryable = true;
  } else if (status === 413) {
    code = 'context-length';
    retryable = false;
  } else if (status === 400 || status === 422) {
    if (looksLikeContextLength(haystack)) {
      code = 'context-length';
      retryable = false;
    } else {
      code = 'bad-request';
      retryable = false;
    }
  } else if (status >= 500) {
    code = 'server';
    retryable = true;
  } else if (status >= 300 && status < 400) {
    code = 'not-allowed';
    retryable = false;
  } else if (status >= 400) {
    code = 'bad-request';
    retryable = false;
  } else {
    // 2xx carrying an error payload: classify by error type/code/message.
    if (/auth|invalid_api_key|invalid x-api-key|permission/i.test(bodyLower)) {
      code = 'auth';
      retryable = false;
    } else if (/rate[_-]?limit|too many requests|quota/i.test(bodyLower)) {
      code = 'rate-limit';
      retryable = true;
    } else if (looksLikeContextLength(haystack)) {
      code = 'context-length';
      retryable = false;
    } else if (/invalid_request|bad[_-]?request|invalid[_-]?argument/i.test(bodyLower)) {
      code = 'bad-request';
      retryable = false;
    } else if (/overloaded|api_error|server_error|internal/i.test(bodyLower)) {
      code = 'server';
      retryable = true;
    } else {
      code = 'invalid-response';
      retryable = false;
    }
  }
  let message = rawMessage;
  if (!message) {
    const statusText = ctx.statusText ? ' ' + ctx.statusText : '';
    message = label + ' request failed with HTTP ' + status + statusText + '.';
  } else {
    message = label + ' error (HTTP ' + status + '): ' + message;
  }
  message = redactSecrets(message, secrets).slice(0, MAX_ERROR_MESSAGE_CHARS);
  const info: AiErrorInfo = {
    code,
    message,
    status,
    retryable,
    provider: ctx.provider,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(requestId ? { requestId } : {}),
  };
  return new AiServiceError(info);
}

/**
 * Classify an Anthropic SSE `error` event payload (HTTP 200 stream).
 * Mirrors classifyHttpError's type mapping but uses the stream error envelope.
 */
export function classifyAnthropicStreamError(payload: unknown, ctx: ErrorContext & { provider: ModelProviderId }): AiServiceError {
  const obj = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const err = obj.error && typeof obj.error === 'object' ? (obj.error as Record<string, unknown>) : {};
  const type = typeof err.type === 'string' ? err.type : typeof obj.type === 'string' ? obj.type : '';
  const message = typeof err.message === 'string' ? err.message : 'Anthropic stream reported an error.';
  const lower = (type + ' ' + message).toLowerCase();
  let code: AiErrorCode;
  let status: number | undefined;
  let retryAfterMs: number | undefined;
  if (/authentication|permission|invalid x-api-key/.test(lower)) {
    code = 'auth';
    status = 401;
  } else if (/rate_limit|too many requests/.test(lower)) {
    code = 'rate-limit';
    retryAfterMs = 1000;
  } else if (/overloaded/.test(lower)) {
    code = 'server';
    status = 529;
  } else if (looksLikeContextLength(lower)) {
    code = 'context-length';
  } else if (/invalid_request/.test(lower)) {
    code = 'bad-request';
  } else {
    code = 'server';
    status = 500;
  }
  const info: AiErrorInfo = {
    code,
    message: redactSecrets('Anthropic stream error (' + (type || 'error') + '): ' + message, ctx.secrets).slice(0, MAX_ERROR_MESSAGE_CHARS),
    retryable: isRetryableCode(code),
    provider: ctx.provider,
    ...(status !== undefined ? { status } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(ctx.requestId ? { requestId: ctx.requestId } : {}),
  };
  return new AiServiceError(info);
}

/* ========================================================================== */
/* SSE parsing                                                                 */
/* ========================================================================== */

export interface SseMessage {
  event: string;
  data: string;
  id?: string;
}

/**
 * Incremental SSE parser over a fetch Response body. Handles chunk boundaries,
 * CRLF/LF, multi-line data, comments and event ids; yields one message per
 * dispatched event. The underlying reader is cancelled in `finally`.
 */
export async function* parseSseStream(body: ReadableStream<Uint8Array>): AsyncGenerator<SseMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let eventName = '';
  let dataLines: string[] = [];
  let lastId: string | undefined;

  const dispatch = (): SseMessage | null => {
    if (dataLines.length === 0) {
      eventName = '';
      return null;
    }
    const message: SseMessage = { event: eventName || 'message', data: dataLines.join('\n'), ...(lastId ? { id: lastId } : {}) };
    eventName = '';
    dataLines = [];
    return message;
  };

  const processLine = (rawLine: string): SseMessage | null => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') return dispatch();
    if (line.startsWith(':')) return null;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') eventName = value;
    else if (field === 'data') dataLines.push(value);
    else if (field === 'id') lastId = value;
    return null;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        const message = processLine(line);
        if (message) yield message;
        newline = buffer.indexOf('\n');
      }
    }
    if (buffer.length > 0) {
      const lines = buffer.split('\n');
      buffer = '';
      for (const line of lines) {
        const message = processLine(line);
        if (message) yield message;
      }
    }
    const tail = dispatch();
    if (tail) yield tail;
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* reader may already be closed/errored */
    }
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
}

/* ========================================================================== */
/* Streaming event queue + controller                                          */
/* ========================================================================== */

/** Unbounded async queue: pushes events as they arrive and lets consumers iterate. */
export class AsyncEventQueue<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiters: Array<(result: IteratorResult<T>) => void> = [];
  private closed = false;

  push(item: T): void {
    if (this.closed && this.items.length === 0) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value: item, done: false });
    else this.items.push(item);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      if (waiter) waiter({ value: undefined as unknown as T, done: true });
    }
  }

  get isClosed(): boolean {
    return this.closed && this.items.length === 0;
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        if (this.items.length > 0) {
          const value = this.items.shift() as T;
          return Promise.resolve({ value, done: false });
        }
        if (this.closed) return Promise.resolve({ value: undefined as unknown as T, done: true });
        return new Promise<IteratorResult<T>>((resolve) => {
          this.waiters.push(resolve);
        });
      },
      return: (): Promise<IteratorResult<T>> => {
        this.items.length = 0;
        this.close();
        return Promise.resolve({ value: undefined as unknown as T, done: true });
      },
    };
  }
}

export interface StreamController {
  /** Contract StreamingResponse handed to callers. */
  streaming: StreamingResponse;
  /** Abort/timeout control used by the provider runner. */
  control: CallControl;
  /** Push a non-terminal event (ignored after the stream closed). */
  emit(event: AiStreamEvent): void;
  /** Emit the terminal `done` event and resolve completed (no-op if closed). */
  succeed(response: ChatResponse): void;
  /** Emit the terminal `error` event and reject completed (no-op if closed). */
  fail(error: unknown): void;
  isClosed(): boolean;
}

export interface StreamControllerOptions {
  provider: ModelProviderId;
  requestId?: string;
  timeoutMs?: number;
  signals?: Array<AbortSignal | null | undefined>;
  secrets?: Array<string | null | undefined>;
}

/**
 * Create a StreamingResponse plus the sink a provider runner writes into.
 * Guarantees:
 * - `events` ends with exactly one terminal event: `{type:'done', response}` or
 *   `{type:'error', error}`;
 * - `completed` resolves with the final ChatResponse or rejects with AiServiceError;
 * - `abort(reason)` aborts the in-flight fetch/runner AND immediately queues the
 *   terminal `{type:'error', code:'cancelled'}` event (so cancellation never
 *   hangs even if the transport is slow);
 * - timeout is classified as `timeout`, caller cancellation as `cancelled`;
 * - `completed` has an internal no-op catch attached, so consumers that only
 *   iterate events never trigger unhandled-rejection warnings; awaiting
 *   `completed` still rejects normally.
 */
export function createStreamController(options: StreamControllerOptions): StreamController {
  const provider = options.provider;
  const requestId = options.requestId;
  const secrets = collectSecrets(options.secrets);
  const control = createCallControl({
    timeoutMs: options.timeoutMs,
    signals: options.signals,
    provider,
    requestId,
  });
  const queue = new AsyncEventQueue<AiStreamEvent>();
  let closed = false;
  let resolveCompleted!: (response: ChatResponse) => void;
  let rejectCompleted!: (error: AiServiceError) => void;
  const completed = new Promise<ChatResponse>((resolve, reject) => {
    resolveCompleted = resolve;
    rejectCompleted = reject;
  });
  // Prevent unhandled-rejection noise when callers only consume `events`;
  // callers that await `completed` still receive the rejection.
  completed.catch(() => undefined);

  const finishError = (error: unknown): void => {
    if (closed) return;
    closed = true;
    let err = normalizeAiError(error, { provider, requestId, secrets });
    if (control.timedOut()) err = control.timeoutError();
    else if (control.aborted()) {
      const abortErr = control.abortError();
      if (abortErr) err = abortErr;
    }
    const clean = normalizeAiError(err, { provider, requestId, secrets });
    control.cleanup();
    queue.push({ type: 'error', error: clean.info });
    queue.close();
    rejectCompleted(clean);
  };

  const streaming: StreamingResponse = {
    events: queue,
    abort(reason?: string) {
      if (closed) return;
      control.cancel(reason);
      finishError(control.cancelledError(reason));
    },
    completed,
  };

  return {
    streaming,
    control,
    emit(event: AiStreamEvent) {
      if (closed) return;
      queue.push(event);
    },
    succeed(response: ChatResponse) {
      if (closed) return;
      closed = true;
      control.cleanup();
      queue.push({ type: 'done', response });
      queue.close();
      resolveCompleted(response);
    },
    fail(error: unknown) {
      finishError(error);
    },
    isClosed: () => closed,
  };
}

/** A StreamingResponse that immediately yields one terminal error event and rejects completed. */
export function createFailedStream(error: AiServiceError): StreamingResponse {
  const queue = new AsyncEventQueue<AiStreamEvent>();
  queue.push({ type: 'error', error: error.info });
  queue.close();
  const completed = Promise.reject<ChatResponse>(error);
  completed.catch(() => undefined);
  return {
    events: queue,
    abort() {
      /* already terminal */
    },
    completed,
  };
}

/* ========================================================================== */
/* Request / message helpers                                                   */
/* ========================================================================== */

export function validateChatRequest(request: ChatRequest): void {
  if (!request || typeof request !== 'object') {
    throw createAiError('bad-request', 'Chat request must be an object.', { retryable: false });
  }
  if (!Array.isArray(request.messages) || request.messages.length === 0) {
    throw createAiError('bad-request', 'Chat request must include at least one message.', { retryable: false });
  }
  const roles = new Set(['system', 'user', 'assistant', 'tool']);
  for (let i = 0; i < request.messages.length; i += 1) {
    const message = request.messages[i];
    if (!message || typeof message !== 'object' || !roles.has(message.role)) {
      throw createAiError('bad-request', 'Message ' + i + ' has an invalid role.', { retryable: false });
    }
    if (typeof message.content !== 'string') {
      throw createAiError('bad-request', 'Message ' + i + ' content must be a string.', { retryable: false });
    }
    if (message.role === 'tool' && !message.toolCallId) {
      throw createAiError('bad-request', 'Tool message ' + i + ' is missing toolCallId.', { retryable: false });
    }
    if (message.toolCalls !== undefined && !Array.isArray(message.toolCalls)) {
      throw createAiError('bad-request', 'Message ' + i + ' toolCalls must be an array.', { retryable: false });
    }
  }
  if (request.tools !== undefined) {
    if (!Array.isArray(request.tools)) {
      throw createAiError('bad-request', 'tools must be an array of AiToolSchema.', { retryable: false });
    }
    for (let i = 0; i < request.tools.length; i += 1) {
      const tool = request.tools[i];
      if (!tool || typeof tool.name !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(tool.name)) {
        throw createAiError('bad-request', 'Tool ' + i + ' has an invalid name.', { retryable: false });
      }
      if (!tool.parameters || typeof tool.parameters !== 'object') {
        throw createAiError('bad-request', 'Tool ' + tool.name + ' has no JSON schema parameters.', { retryable: false });
      }
    }
  }
  if (request.toolChoice !== undefined && request.toolChoice !== 'auto' && request.toolChoice !== 'none') {
    throw createAiError('bad-request', 'toolChoice must be "auto" or "none".', { retryable: false });
  }
  if (request.temperature !== undefined && (typeof request.temperature !== 'number' || !Number.isFinite(request.temperature))) {
    throw createAiError('bad-request', 'temperature must be a finite number.', { retryable: false });
  }
  if (request.maxTokens !== undefined && (typeof request.maxTokens !== 'number' || !Number.isFinite(request.maxTokens) || request.maxTokens < 1)) {
    throw createAiError('bad-request', 'maxTokens must be a positive number.', { retryable: false });
  }
}

/** Normalize model tool-call arguments into a raw JSON string (contract ToolCall.arguments). */
export function normalizeToolArguments(raw: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed === '' ? '{}' : raw;
  }
  if (raw === null || raw === undefined) return '{}';
  try {
    return JSON.stringify(raw);
  } catch {
    return '{}';
  }
}

/** Safe JSON parse that returns undefined instead of throwing. */
export function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function mapFinishReason(raw: unknown, hasToolCalls: boolean): ChatResponse['finishReason'] {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (value === 'tool_calls' || value === 'tool_use' || value === 'function_call') return 'tool_calls';
  if (value === 'length' || value === 'max_tokens' || value === 'max_output_tokens') return 'length';
  if (value === 'content_filter' || value === 'refusal' || value === 'safety') return 'content_filter';
  if (value === 'stop' || value === 'end_turn' || value === 'stop_sequence' || value === 'eos' || value === 'complete') {
    return hasToolCalls ? 'tool_calls' : 'stop';
  }
  if (value === 'cancelled' || value === 'canceled') return 'cancelled';
  if (value === 'error') return 'error';
  if (!value) return hasToolCalls ? 'tool_calls' : 'stop';
  return hasToolCalls ? 'tool_calls' : 'unknown';
}

/** Build a deterministic-looking fallback tool call id (used when a provider omits one). */
export function fallbackToolCallId(index: number, name: string): string {
  return 'call_' + index + '_' + (name.replace(/[^A-Za-z0-9]/g, '').slice(0, 16) || 'tool');
}

export function nowIso(): string {
  return new Date().toISOString();
}

/** Normalize an HTTP header value (e.g. model/version strings) so header injection is impossible. */
export function isHeaderSafeValue(value: string): boolean {
  return typeof value === 'string' && /^[\x21-\x7E]{1,256}$/.test(value);
}

/** API keys must be header-safe printable ASCII without whitespace/control chars. */
export function isHeaderSafeApiKey(value: string): boolean {
  return typeof value === 'string' && /^[\x21-\x7E]{1,4096}$/.test(value);
}

export function typeIfTestProvider(provider: ModelProviderId): boolean {
  return provider === 'eastex-test';
}

export function baseCapabilities(config: ModelConfig, overrides: Partial<ModelCapabilities> = {}): ModelCapabilities {
  return {
    provider: config.provider,
    model: config.model,
    streaming: true,
    tools: true,
    jsonMode: true,
    vision: false,
    maxContextTokens: config.contextWindow,
    supportsSystemPrompt: true,
    isLocal: config.isLocal,
    isTestProvider: config.provider === 'eastex-test',
    ...overrides,
  };
}

export type { AiProviderMessage, ChatResponse, ModelCapabilities, ModelConfig, ToolCall };
