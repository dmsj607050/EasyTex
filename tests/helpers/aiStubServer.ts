/**
 * EasyTex V0.4 — local HTTP/SSE stub for AI provider tests.
 *
 * A real `node:http` server bound to 127.0.0.1:0 (never external network) that
 * speaks the OpenAI-compatible and Anthropic wire formats, including:
 * - GET  /v1/models             (OpenAI model list; auth enforced)
 * - POST /v1/chat/completions   (non-stream + SSE, tool_calls, usage, chunk delays)
 * - POST /v1/messages           (Anthropic non-stream + SSE, tool_use, usage)
 * Configurable failure scenarios: 401/403/429(+Retry-After)/400 context-length/
 * 413/5xx, redirects, hangs (timeout), slow SSE (cancellation), malformed SSE,
 * empty SSE, usage-less responses (estimated usage fallback).
 *
 * Every request (method, path, headers, raw + parsed body, aborted flag) is
 * recorded in `requests` so tests can assert wire format, headers and keys.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export const STUB_API_KEY = 'sk-stub-secret-key-0123456789';

export interface StubUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}

export interface StubAnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

export interface StubToolCallSpec {
  id?: string;
  name: string;
  arguments: string;
  /** Split argument JSON across two streamed delta chunks (tests accumulation). */
  splitArguments?: boolean;
}

export interface StubAnthropicToolUseSpec {
  id?: string;
  name: string;
  input?: unknown;
  /** Raw JSON emitted through input_json_delta (overrides input; may be deliberately invalid). */
  rawJson?: string;
  /** Split rawJson across two input_json_delta events. */
  splitJson?: boolean;
}

export interface StubTextBehavior {
  kind: 'text';
  text?: string;
  /** Explicit streamed chunks (defaults to splitting `text`). */
  chunks?: string[];
  /** Delay before/between streamed frames. */
  chunkDelayMs?: number;
  /** Provider usage; undefined = default stub usage, null = omit (forces estimation). */
  usage?: StubUsage | StubAnthropicUsage | null;
  finishReason?: string;
  stopReason?: string;
  model?: string;
  headers?: Record<string, string>;
  /** Stream ends after the finish/last chunk without the [DONE] sentinel (OpenAI). */
  omitDone?: boolean;
}

export interface StubToolCallsBehavior {
  kind: 'tool-calls';
  toolCalls: StubToolCallSpec[];
  text?: string;
  chunkDelayMs?: number;
  usage?: StubUsage | null;
  finishReason?: string;
  model?: string;
  headers?: Record<string, string>;
  omitDone?: boolean;
}

export interface StubAnthropicToolUseBehavior {
  kind: 'tool-use';
  toolUses: StubAnthropicToolUseSpec[];
  text?: string;
  chunkDelayMs?: number;
  usage?: StubAnthropicUsage | null;
  stopReason?: string;
  model?: string;
  headers?: Record<string, string>;
}

export interface StubErrorBehavior {
  kind: 'error';
  status: number;
  /** JSON body; default provider-shaped error envelope. */
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
  delayMs?: number;
}

export interface StubHangBehavior {
  kind: 'hang';
  /** How long to wait before giving up (default 10s); clients normally time out first. */
  delayMs?: number;
}

export interface StubRawBehavior {
  kind: 'raw';
  status?: number;
  contentType?: string;
  /** Single body or a list of chunks written sequentially. */
  body: string | string[];
  chunkDelayMs?: number;
  headers?: Record<string, string>;
}

export interface StubMalformedSseBehavior {
  kind: 'malformed-sse';
}

export interface StubEmptySseBehavior {
  kind: 'empty-sse';
}

export type OpenAiBehavior =
  | StubTextBehavior
  | StubToolCallsBehavior
  | StubErrorBehavior
  | StubHangBehavior
  | StubRawBehavior
  | StubMalformedSseBehavior
  | StubEmptySseBehavior;

export type AnthropicBehavior =
  | StubTextBehavior
  | StubAnthropicToolUseBehavior
  | StubErrorBehavior
  | StubHangBehavior
  | StubRawBehavior
  | StubMalformedSseBehavior
  | StubEmptySseBehavior;

export interface StubModelsBehavior {
  models?: string[];
  status?: number;
  body?: unknown;
  rawBody?: string;
  delayMs?: number;
  headers?: Record<string, string>;
}

export interface AiStubOptions {
  apiKey?: string;
  /** When true (default), OpenAI routes require Bearer and Anthropic routes require x-api-key. */
  enforceAuth?: boolean;
  models?: string[];
  openai?: OpenAiBehavior;
  anthropic?: AnthropicBehavior;
  modelsBehavior?: StubModelsBehavior;
}

export interface StubRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  rawBody: string;
  body: Record<string, unknown> | null;
  protocol: 'openai' | 'anthropic' | 'models' | 'unknown';
  aborted: boolean;
  receivedAt: number;
}

export interface AiStubServer {
  url: string;
  /** url + '/v1' (ready to use as an OpenAI-compatible endpoint). */
  endpoint: string;
  host: string;
  port: number;
  apiKey: string;
  requests: StubRequest[];
  openai: OpenAiBehavior;
  anthropic: AnthropicBehavior;
  modelsBehavior: StubModelsBehavior;
  setOpenAi(behavior: OpenAiBehavior): void;
  setAnthropic(behavior: AnthropicBehavior): void;
  setModels(behavior: StubModelsBehavior): void;
  reset(): void;
  lastRequest(predicate?: (request: StubRequest) => boolean): StubRequest | undefined;
  requestsFor(pathSuffix: string): StubRequest[];
  close(): Promise<void>;
}

const DEFAULT_OPENAI_TEXT = 'Hello from the AI stub.';
const DEFAULT_ANTHROPIC_TEXT = 'Hello from the Anthropic stub.';
const DEFAULT_OPENAI_USAGE: StubUsage = { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 };
const DEFAULT_ANTHROPIC_USAGE: StubAnthropicUsage = { input_tokens: 20, output_tokens: 5 };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

function splitText(text: string, size = 12): string[] {
  if (!text) return [];
  if (text.length <= size) return [text];
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
  return chunks;
}

function splitHalf(text: string): [string, string] {
  if (text.length < 2) return [text, ''];
  const mid = Math.ceil(text.length / 2);
  return [text.slice(0, mid), text.slice(mid)];
}

function defaultErrorBody(protocol: 'openai' | 'anthropic', status: number): unknown {
  if (status === 401) {
    return protocol === 'anthropic'
      ? { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }
      : { error: { message: 'Incorrect API key provided.', type: 'invalid_request_error', code: 'invalid_api_key' } };
  }
  if (status === 429) {
    return protocol === 'anthropic'
      ? { type: 'error', error: { type: 'rate_limit_error', message: 'Number of request tokens has exceeded your per-minute rate limit.' } }
      : { error: { message: 'Rate limit reached for requests.', type: 'requests', code: 'rate_limit_exceeded' } };
  }
  if (status === 400 || status === 413 || status === 422) {
    return protocol === 'anthropic'
      ? { type: 'error', error: { type: 'invalid_request_error', message: 'Invalid request.' } }
      : { error: { message: 'Invalid request.', type: 'invalid_request_error', code: 'invalid_request' } };
  }
  return protocol === 'anthropic'
    ? { type: 'error', error: { type: 'api_error', message: 'Internal server error.' } }
    : { error: { message: 'Internal server error.', type: 'server_error', code: 'internal_error' } };
}

function safeParseJson(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.writableEnded || res.destroyed) return;
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(payload));
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  res.end(payload);
}

function sendRaw(res: http.ServerResponse, status: number, body: string, headers: Record<string, string> = {}): void {
  if (res.writableEnded || res.destroyed) return;
  res.statusCode = status;
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  if (!res.hasHeader('Content-Type')) res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.end(body);
}

export async function startAiStubServer(options: AiStubOptions = {}): Promise<AiStubServer> {
  const apiKey = options.apiKey ?? STUB_API_KEY;
  const enforceAuth = options.enforceAuth !== false;
  const defaultModels = options.models ?? ['stub-model', 'stub-model-mini'];
  const pendingCleanups = new Set<() => void>();
  let closing = false;

  const defaultOpenAi = (): OpenAiBehavior => ({ kind: 'text', text: DEFAULT_OPENAI_TEXT });
  const defaultAnthropic = (): AnthropicBehavior => ({ kind: 'text', text: DEFAULT_ANTHROPIC_TEXT });

  const state = {
    openai: (options.openai ?? defaultOpenAi()) as OpenAiBehavior,
    anthropic: (options.anthropic ?? defaultAnthropic()) as AnthropicBehavior,
    modelsBehavior: { models: [...defaultModels], ...(options.modelsBehavior ?? {}) } as StubModelsBehavior,
  };
  const requests: StubRequest[] = [];

  function readBody(req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > 4 * 1024 * 1024) {
          reject(new Error('body-too-large'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', (error) => reject(error));
    });
  }

  async function waitAbortable(ms: number, res: http.ServerResponse): Promise<boolean> {
    if (ms <= 0) return !res.destroyed;
    return new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (value: boolean): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        pendingCleanups.delete(onClose);
        res.off('close', onClose);
        resolve(value);
      };
      const onClose = (): void => finish(false);
      const timer = setTimeout(() => finish(true), ms);
      if (typeof timer.unref === 'function') timer.unref();
      pendingCleanups.add(onClose);
      res.on('close', onClose);
      if (res.destroyed) finish(false);
    });
  }

  function beginSse(res: http.ServerResponse, headers: Record<string, string> = {}): void {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
    res.flushHeaders();
  }

  function writeSse(res: http.ServerResponse, data: string, event?: string): boolean {
    if (res.destroyed || res.writableEnded) return false;
    try {
      if (event) res.write('event: ' + event + '\n');
      res.write('data: ' + data + '\n\n');
      return true;
    } catch {
      return false;
    }
  }

  async function streamFrames(
    res: http.ServerResponse,
    frames: Array<{ data: string; event?: string }>,
    chunkDelayMs: number,
    headers: Record<string, string> = {},
  ): Promise<void> {
    beginSse(res, headers);
    for (let i = 0; i < frames.length; i += 1) {
      if (closing || res.destroyed || res.writableEnded) return;
      if (i > 0 && chunkDelayMs > 0) {
        const alive = await waitAbortable(chunkDelayMs, res);
        if (!alive) return;
      }
      if (!writeSse(res, frames[i].data, frames[i].event)) return;
      if (chunkDelayMs > 0 && res.socket) {
        // best-effort flush; Node writes unbuffered to sockets.
      }
    }
    if (!res.writableEnded && !res.destroyed) res.end();
  }

  function handleError(res: http.ServerResponse, protocol: 'openai' | 'anthropic', behavior: StubErrorBehavior): void {
    const body = behavior.rawBody !== undefined ? behavior.rawBody : JSON.stringify(behavior.body !== undefined ? behavior.body : defaultErrorBody(protocol, behavior.status));
    const headers = behavior.headers ?? {};
    if (behavior.rawBody !== undefined) sendRaw(res, behavior.status, body, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
    else sendJson(res, behavior.status, behavior.body !== undefined ? behavior.body : defaultErrorBody(protocol, behavior.status), headers);
  }

  async function handleHang(res: http.ServerResponse): Promise<void> {
    // Never respond; close the socket if the client disconnects or the stub closes.
    const keepAlive = setInterval(() => undefined, 1000);
    if (typeof keepAlive.unref === 'function') keepAlive.unref();
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        clearInterval(keepAlive);
        pendingCleanups.delete(finish);
        res.off('close', finish);
        resolve();
      };
      pendingCleanups.add(finish);
      res.on('close', finish);
      const timer = setTimeout(finish, 10_000);
      if (typeof timer.unref === 'function') timer.unref();
      if (res.destroyed) finish();
    });
    if (!res.destroyed && !res.writableEnded) {
      sendJson(res, 504, defaultErrorBody('openai', 504));
    }
  }

  async function handleRawBehavior(res: http.ServerResponse, behavior: StubRawBehavior): Promise<void> {
    const status = behavior.status ?? 200;
    const headers = behavior.headers ?? {};
    if (Array.isArray(behavior.body)) {
      res.statusCode = status;
      res.setHeader('Content-Type', behavior.contentType ?? 'text/event-stream; charset=utf-8');
      for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
      res.flushHeaders();
      for (let i = 0; i < behavior.body.length; i += 1) {
        if (closing || res.destroyed || res.writableEnded) return;
        const alive = await waitAbortable(behavior.chunkDelayMs ?? 0, res);
        if (!alive) return;
        if (!res.write(behavior.body[i])) {
          /* backpressure ignored for small test payloads */
        }
      }
      if (!res.writableEnded && !res.destroyed) res.end();
      return;
    }
    if (behavior.contentType) {
      sendRaw(res, status, behavior.body, { 'Content-Type': behavior.contentType, ...headers });
    } else {
      sendJson(res, status, safeParseJson(behavior.body) ?? behavior.body, headers);
    }
  }

  async function handleOpenAiChat(req: http.IncomingMessage, res: http.ServerResponse, body: Record<string, unknown>, reqRecord: StubRequest, rawBody: string): Promise<void> {
    const behavior = state.openai;
    if (behavior.kind === 'error') {
      if (behavior.delayMs) await waitAbortable(behavior.delayMs, res);
      if (!res.destroyed) handleError(res, 'openai', behavior);
      return;
    }
    if (behavior.kind === 'hang') {
      await handleHang(res);
      return;
    }
    if (behavior.kind === 'raw') {
      await handleRawBehavior(res, behavior);
      return;
    }
    const streamRequested = body.stream === true;
    if (behavior.kind === 'malformed-sse' || behavior.kind === 'empty-sse') {
      if (!streamRequested) {
        sendRaw(res, 200, '{"choices":[{"message":{"content":"broken"', { 'Content-Type': 'application/json' });
        return;
      }
      beginSse(res);
      if (behavior.kind === 'malformed-sse') {
        res.write('data: {"id":"chatcmpl-stub","choices":[{"index":0,"delta":{"content":"hi"');
        res.write('\n\n');
      } else {
        res.write('data: [DONE]\n\n');
      }
      res.end();
      return;
    }
    if (behavior.kind === 'text') {
      const text = behavior.text ?? DEFAULT_OPENAI_TEXT;
      const model = behavior.model ?? (typeof body.model === 'string' ? body.model : 'stub-model');
      const usage = behavior.usage === null ? undefined : behavior.usage ?? DEFAULT_OPENAI_USAGE;
      const finishReason = behavior.finishReason ?? 'stop';
      if (!streamRequested) {
        sendJson(
          res,
          200,
          {
            id: 'chatcmpl-stub',
            object: 'chat.completion',
            created: 1_700_000_000,
            model,
            choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: finishReason }],
            ...(usage ? { usage } : {}),
          },
          behavior.headers,
        );
        return;
      }
      const chunks = behavior.chunks ?? splitText(text);
      const frames: Array<{ data: string }> = [];
      for (const chunk of chunks) {
        frames.push({ data: JSON.stringify({ id: 'chatcmpl-stub', object: 'chat.completion.chunk', created: 1_700_000_000, model, choices: [{ index: 0, delta: { content: chunk }, finish_reason: null }] }) });
      }
      frames.push({ data: JSON.stringify({ id: 'chatcmpl-stub', object: 'chat.completion.chunk', created: 1_700_000_000, model, choices: [{ index: 0, delta: {}, finish_reason: finishReason }] }) });
      if (usage) frames.push({ data: JSON.stringify({ id: 'chatcmpl-stub', object: 'chat.completion.chunk', created: 1_700_000_000, model, choices: [], usage }) });
      if (!behavior.omitDone) frames.push({ data: '[DONE]' });
      await streamFrames(res, frames, behavior.chunkDelayMs ?? 0, behavior.headers ?? {});
      return;
    }
    // kind === 'tool-calls'
    const behaviorTools = behavior as StubToolCallsBehavior;
    const model = behaviorTools.model ?? (typeof body.model === 'string' ? body.model : 'stub-model');
    const usage = behaviorTools.usage === null ? undefined : behaviorTools.usage ?? DEFAULT_OPENAI_USAGE;
    const finishReason = behaviorTools.finishReason ?? 'tool_calls';
    const normalizedCalls = behaviorTools.toolCalls.map((call, index) => ({
      id: call.id ?? 'call_stub_' + (index + 1),
      name: call.name,
      arguments: call.arguments,
      splitArguments: call.splitArguments === true,
    }));
    if (!streamRequested) {
      sendJson(
        res,
        200,
        {
          id: 'chatcmpl-stub',
          object: 'chat.completion',
          created: 1_700_000_000,
          model,
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: behaviorTools.text ?? null,
                tool_calls: normalizedCalls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } })),
              },
              finish_reason: finishReason,
            },
          ],
          ...(usage ? { usage } : {}),
        },
        behaviorTools.headers,
      );
      return;
    }
    const frames: Array<{ data: string }> = [];
    if (behaviorTools.text) {
      const textChunks = splitText(behaviorTools.text, 24);
      for (const chunk of textChunks) {
        frames.push({ data: JSON.stringify({ id: 'chatcmpl-stub', object: 'chat.completion.chunk', created: 1_700_000_000, model, choices: [{ index: 0, delta: { content: chunk }, finish_reason: null }] }) });
      }
    }
    normalizedCalls.forEach((call, index) => {
      const [firstArgs, restArgs] = call.splitArguments ? splitHalf(call.arguments) : [call.arguments, ''];
      frames.push({
        data: JSON.stringify({
          id: 'chatcmpl-stub',
          object: 'chat.completion.chunk',
          created: 1_700_000_000,
          model,
          choices: [{ index: 0, delta: { tool_calls: [{ index, id: call.id, type: 'function', function: { name: call.name, arguments: firstArgs } }] }, finish_reason: null }],
        }),
      });
      if (restArgs) {
        frames.push({
          data: JSON.stringify({
            id: 'chatcmpl-stub',
            object: 'chat.completion.chunk',
            created: 1_700_000_000,
            model,
            choices: [{ index: 0, delta: { tool_calls: [{ index, function: { arguments: restArgs } }] }, finish_reason: null }],
          }),
        });
      }
    });
    frames.push({ data: JSON.stringify({ id: 'chatcmpl-stub', object: 'chat.completion.chunk', created: 1_700_000_000, model, choices: [{ index: 0, delta: {}, finish_reason: finishReason }] }) });
    if (usage) frames.push({ data: JSON.stringify({ id: 'chatcmpl-stub', object: 'chat.completion.chunk', created: 1_700_000_000, model, choices: [], usage }) });
    if (!behaviorTools.omitDone) frames.push({ data: '[DONE]' });
    await streamFrames(res, frames, behaviorTools.chunkDelayMs ?? 0, behaviorTools.headers ?? {});
  }

  async function handleAnthropicMessages(req: http.IncomingMessage, res: http.ServerResponse, body: Record<string, unknown>): Promise<void> {
    const behavior = state.anthropic;
    if (behavior.kind === 'error') {
      if (behavior.delayMs) await waitAbortable(behavior.delayMs, res);
      if (!res.destroyed) handleError(res, 'anthropic', behavior);
      return;
    }
    if (behavior.kind === 'hang') {
      await handleHang(res);
      return;
    }
    if (behavior.kind === 'raw') {
      await handleRawBehavior(res, behavior);
      return;
    }
    const streamRequested = body.stream === true;
    if (behavior.kind === 'malformed-sse' || behavior.kind === 'empty-sse') {
      if (!streamRequested) {
        sendRaw(res, 200, '{"type":"message","content":[', { 'Content-Type': 'application/json' });
        return;
      }
      beginSse(res);
      if (behavior.kind === 'malformed-sse') {
        res.write('event: message_start\ndata: {"type":"message_start","message":{"id":"msg_stub"');
        res.write('\n\n');
      } else {
        res.write('event: ping\ndata: {"type":"ping"}\n\n');
      }
      res.end();
      return;
    }
    const model = behavior.model ?? (typeof body.model === 'string' ? body.model : 'stub-claude');
    if (behavior.kind === 'text') {
      const text = behavior.text ?? DEFAULT_ANTHROPIC_TEXT;
      const usage = behavior.usage === null ? undefined : (behavior.usage as StubAnthropicUsage | undefined) ?? DEFAULT_ANTHROPIC_USAGE;
      const stopReason = behavior.stopReason ?? 'end_turn';
      const textModel = behavior.model ?? model;
      if (!streamRequested) {
        sendJson(
          res,
          200,
          {
            id: 'msg_stub',
            type: 'message',
            role: 'assistant',
            model: textModel,
            content: [{ type: 'text', text }],
            stop_reason: stopReason,
            stop_sequence: null,
            ...(usage ? { usage } : {}),
          },
          behavior.headers,
        );
        return;
      }
      const chunks = behavior.chunks ?? splitText(text);
      const inputTokens = usage?.input_tokens ?? 30;
      const outputTokens = usage?.output_tokens ?? 7;
      const frames: Array<{ data: string; event: string }> = [];
      frames.push({
        event: 'message_start',
        data: JSON.stringify({
          type: 'message_start',
          message: {
            id: 'msg_stub',
            type: 'message',
            role: 'assistant',
            model: textModel,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            ...(usage ? { usage: { input_tokens: inputTokens, output_tokens: 0, ...(usage.cache_creation_input_tokens !== undefined ? { cache_creation_input_tokens: usage.cache_creation_input_tokens } : {}), ...(usage.cache_read_input_tokens !== undefined ? { cache_read_input_tokens: usage.cache_read_input_tokens } : {}) } } : {}),
          },
        }),
      });
      frames.push({ event: 'content_block_start', data: JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) });
      for (const chunk of chunks) {
        frames.push({ event: 'content_block_delta', data: JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: chunk } }) });
      }
      frames.push({ event: 'content_block_stop', data: JSON.stringify({ type: 'content_block_stop', index: 0 }) });
      frames.push({
        event: 'message_delta',
        data: JSON.stringify({ type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, ...(usage ? { usage: { output_tokens: outputTokens } } : {}) }),
      });
      frames.push({ event: 'message_stop', data: JSON.stringify({ type: 'message_stop' }) });
      await streamFrames(res, frames, behavior.chunkDelayMs ?? 0, behavior.headers ?? {});
      return;
    }
    // kind === 'tool-use'
    const toolBehavior = behavior as StubAnthropicToolUseBehavior;
    const toolModel = toolBehavior.model ?? model;
    const usage = toolBehavior.usage === null ? undefined : toolBehavior.usage ?? DEFAULT_ANTHROPIC_USAGE;
    const stopReason = toolBehavior.stopReason ?? 'tool_use';
    const normalizedUses = toolBehavior.toolUses.map((use, index) => {
      const raw = use.rawJson !== undefined ? use.rawJson : JSON.stringify(use.input ?? {});
      let input: unknown = use.input ?? {};
      if (use.rawJson !== undefined) {
        try {
          input = JSON.parse(use.rawJson);
        } catch {
          input = {};
        }
      }
      return { id: use.id ?? 'toolu_stub_' + (index + 1), name: use.name, raw, input, splitJson: use.splitJson === true };
    });
    if (!streamRequested) {
      const content: Array<Record<string, unknown>> = [];
      if (toolBehavior.text) content.push({ type: 'text', text: toolBehavior.text });
      for (const use of normalizedUses) content.push({ type: 'tool_use', id: use.id, name: use.name, input: use.input });
      sendJson(
        res,
        200,
        {
          id: 'msg_stub',
          type: 'message',
          role: 'assistant',
          model: toolModel,
          content,
          stop_reason: stopReason,
          stop_sequence: null,
          ...(usage ? { usage } : {}),
        },
        toolBehavior.headers,
      );
      return;
    }
    const frames: Array<{ data: string; event: string }> = [];
    frames.push({
      event: 'message_start',
      data: JSON.stringify({
        type: 'message_start',
        message: {
          id: 'msg_stub',
          type: 'message',
          role: 'assistant',
          model: toolModel,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          ...(usage ? { usage: { input_tokens: usage.input_tokens ?? 30, output_tokens: 0, ...(usage.cache_creation_input_tokens !== undefined ? { cache_creation_input_tokens: usage.cache_creation_input_tokens } : {}), ...(usage.cache_read_input_tokens !== undefined ? { cache_read_input_tokens: usage.cache_read_input_tokens } : {}) } } : {}),
        },
      }),
    });
    let blockIndex = 0;
    if (toolBehavior.text) {
      frames.push({ event: 'content_block_start', data: JSON.stringify({ type: 'content_block_start', index: blockIndex, content_block: { type: 'text', text: '' } }) });
      for (const chunk of splitText(toolBehavior.text)) {
        frames.push({ event: 'content_block_delta', data: JSON.stringify({ type: 'content_block_delta', index: blockIndex, delta: { type: 'text_delta', text: chunk } }) });
      }
      frames.push({ event: 'content_block_stop', data: JSON.stringify({ type: 'content_block_stop', index: blockIndex }) });
      blockIndex += 1;
    }
    for (const use of normalizedUses) {
      frames.push({ event: 'content_block_start', data: JSON.stringify({ type: 'content_block_start', index: blockIndex, content_block: { type: 'tool_use', id: use.id, name: use.name, input: {} } }) });
      const parts = use.splitJson ? splitHalf(use.raw) : [use.raw];
      for (const part of parts) {
        if (part) frames.push({ event: 'content_block_delta', data: JSON.stringify({ type: 'content_block_delta', index: blockIndex, delta: { type: 'input_json_delta', partial_json: part } }) });
      }
      frames.push({ event: 'content_block_stop', data: JSON.stringify({ type: 'content_block_stop', index: blockIndex }) });
      blockIndex += 1;
    }
    frames.push({
      event: 'message_delta',
      data: JSON.stringify({ type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, ...(usage ? { usage: { output_tokens: usage.output_tokens ?? 7 } } : {}) }),
    });
    frames.push({ event: 'message_stop', data: JSON.stringify({ type: 'message_stop' }) });
    await streamFrames(res, frames, toolBehavior.chunkDelayMs ?? 0, toolBehavior.headers ?? {});
  }

  const server = http.createServer((req, res) => {
    void (async () => {
      const method = (req.method ?? 'GET').toUpperCase();
      const rawUrl = req.url ?? '/';
      let pathname = rawUrl;
      try {
        pathname = new URL(rawUrl, 'http://127.0.0.1').pathname;
      } catch {
        /* keep raw */
      }
      let rawBody = '';
      try {
        rawBody = method === 'GET' || method === 'HEAD' ? '' : await readBody(req);
      } catch {
        if (!res.headersSent) sendJson(res, 413, { error: { message: 'Request body too large.' } });
        return;
      }
      const parsedBody = rawBody ? safeParseJson(rawBody) : null;
      const protocol: StubRequest['protocol'] =
        pathname === '/v1/models' ? 'models' : pathname === '/v1/chat/completions' ? 'openai' : pathname === '/v1/messages' ? 'anthropic' : 'unknown';
      const record: StubRequest = {
        method,
        path: pathname,
        headers: { ...req.headers },
        rawBody,
        body: parsedBody,
        protocol,
        aborted: false,
        receivedAt: Date.now(),
      };
      let finished = false;
      res.on('finish', () => {
        finished = true;
      });
      res.on('close', () => {
        if (!finished) record.aborted = true;
      });
      requests.push(record);
      if (closing) {
        res.destroy();
        return;
      }

      try {
        if (protocol === 'models') {
          if (method !== 'GET') {
            sendJson(res, 405, { error: { message: 'Method not allowed.' } });
            return;
          }
          const behavior = state.modelsBehavior;
          if (behavior.delayMs) {
            const alive = await waitAbortable(behavior.delayMs, res);
            if (!alive) return;
          }
          const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
          const presented = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
          if (enforceAuth && presented !== apiKey) {
            handleError(res, 'openai', {
              kind: 'error',
              status: 401,
              body: { error: { message: 'Incorrect API key provided: ' + (presented || '(missing)') + '.', type: 'invalid_request_error', code: 'invalid_api_key' } },
            });
            return;
          }
          if (behavior.status !== undefined && behavior.status !== 200) {
            const body = behavior.rawBody !== undefined ? behavior.rawBody : JSON.stringify(behavior.body ?? defaultErrorBody('openai', behavior.status));
            if (behavior.rawBody !== undefined) sendRaw(res, behavior.status, body, { 'Content-Type': 'application/json; charset=utf-8', ...(behavior.headers ?? {}) });
            else sendJson(res, behavior.status, behavior.body ?? defaultErrorBody('openai', behavior.status), behavior.headers ?? {});
            return;
          }
          if (behavior.rawBody !== undefined) {
            sendRaw(res, 200, behavior.rawBody, { 'Content-Type': 'application/json; charset=utf-8', ...(behavior.headers ?? {}) });
            return;
          }
          if (behavior.body !== undefined) {
            sendJson(res, 200, behavior.body, behavior.headers ?? {});
            return;
          }
          const models = behavior.models ?? defaultModels;
          sendJson(res, 200, { object: 'list', data: models.map((id) => ({ id, object: 'model', owned_by: 'eastex-stub', created: 1_700_000_000 })) }, behavior.headers ?? {});
          return;
        }
        if (protocol === 'openai') {
          if (method !== 'POST') {
            sendJson(res, 405, { error: { message: 'Method not allowed.' } });
            return;
          }
          const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
          const presented = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
          if (enforceAuth && presented !== apiKey) {
            handleError(res, 'openai', {
              kind: 'error',
              status: 401,
              body: { error: { message: 'Incorrect API key provided: ' + (presented || '(missing)') + '.', type: 'invalid_request_error', code: 'invalid_api_key' } },
            });
            return;
          }
          if (!parsedBody) {
            handleError(res, 'openai', { kind: 'error', status: 400, body: { error: { message: 'Request body must be JSON.', type: 'invalid_request_error', code: 'invalid_json' } } });
            return;
          }
          await handleOpenAiChat(req, res, parsedBody, record, rawBody);
          return;
        }
        if (protocol === 'anthropic') {
          if (method !== 'POST') {
            sendJson(res, 405, { type: 'error', error: { type: 'invalid_request_error', message: 'Method not allowed.' } });
            return;
          }
          const presented = typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : '';
          if (enforceAuth && presented !== apiKey) {
            handleError(res, 'anthropic', {
              kind: 'error',
              status: 401,
              body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key: ' + (presented || '(missing)') } },
            });
            return;
          }
          if (typeof req.headers['anthropic-version'] !== 'string' || !req.headers['anthropic-version'].trim()) {
            handleError(res, 'anthropic', {
              kind: 'error',
              status: 400,
              body: { type: 'error', error: { type: 'invalid_request_error', message: 'anthropic-version: header is required' } },
            });
            return;
          }
          if (!parsedBody) {
            handleError(res, 'anthropic', { kind: 'error', status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: 'Request body must be JSON.' } } });
            return;
          }
          await handleAnthropicMessages(req, res, parsedBody);
          return;
        }
        sendJson(res, 404, { error: { message: 'Not found: ' + pathname } });
      } catch (error) {
        if (!res.headersSent && !res.destroyed) {
          sendJson(res, 500, { error: { message: 'Stub failure: ' + (error instanceof Error ? error.message : String(error)) } });
        } else if (!res.writableEnded && !res.destroyed) {
          try {
            res.end();
          } catch {
            /* ignore */
          }
        }
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;
  const host = '127.0.0.1';
  const port = address.port;
  const url = 'http://' + host + ':' + port;

  const stub: AiStubServer = {
    url,
    endpoint: url + '/v1',
    host,
    port,
    apiKey,
    requests,
    get openai(): OpenAiBehavior {
      return state.openai;
    },
    set openai(value: OpenAiBehavior) {
      state.openai = value;
    },
    get anthropic(): AnthropicBehavior {
      return state.anthropic;
    },
    set anthropic(value: AnthropicBehavior) {
      state.anthropic = value;
    },
    get modelsBehavior(): StubModelsBehavior {
      return state.modelsBehavior;
    },
    set modelsBehavior(value: StubModelsBehavior) {
      state.modelsBehavior = value;
    },
    setOpenAi(behavior: OpenAiBehavior): void {
      state.openai = behavior;
    },
    setAnthropic(behavior: AnthropicBehavior): void {
      state.anthropic = behavior;
    },
    setModels(behavior: StubModelsBehavior): void {
      state.modelsBehavior = { models: [...defaultModels], ...behavior };
    },
    reset(): void {
      state.openai = defaultOpenAi();
      state.anthropic = defaultAnthropic();
      state.modelsBehavior = { models: [...defaultModels] };
      requests.length = 0;
    },
    lastRequest(predicate?: (request: StubRequest) => boolean): StubRequest | undefined {
      for (let i = requests.length - 1; i >= 0; i -= 1) {
        if (!predicate || predicate(requests[i])) return requests[i];
      }
      return undefined;
    },
    requestsFor(pathSuffix: string): StubRequest[] {
      return requests.filter((request) => request.path.endsWith(pathSuffix));
    },
    async close(): Promise<void> {
      closing = true;
      for (const cleanup of Array.from(pendingCleanups)) {
        try {
          cleanup();
        } catch {
          /* ignore */
        }
      }
      pendingCleanups.clear();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        setTimeout(resolve, 1500);
      });
    },
  };
  return stub;
}

/** Wait until a predicate becomes true (for tests that poll stub state). */
export async function waitFor(predicate: () => boolean, timeoutMs = 5000, intervalMs = 20): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out after ' + timeoutMs + 'ms');
    await sleep(intervalMs);
  }
}
