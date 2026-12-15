/**
 * EasyTex V0.4 — OpenAI-compatible model provider.
 *
 * Wire format: POST {endpoint}/chat/completions with `Authorization: Bearer`,
 * SSE streaming (`stream: true`, `stream_options: {include_usage: true}`) with
 * fragmented `delta.tool_calls[]` accumulation, and GET {endpoint}/models for
 * connection tests. The same implementation powers `local-openai` (no key
 * required, local endpoint default) through `createOpenAiCompatibleProvider`.
 *
 * Endpoint derivation:
 * - endpoint ending in /chat/completions is used as-is (models base = endpoint
 *   with /chat/completions stripped);
 * - otherwise /chat/completions and /models are appended (https://host/v1 ->
 *   https://host/v1/chat/completions, https://host/v1/models).
 *
 * Redirects are never followed (fetch redirect:'manual'); a 3xx response is
 * classified as `not-allowed` so API keys are never forwarded to another origin.
 */
import type {
  AiProviderMessage,
  AiStreamEvent,
  AiTestConnectionResponse,
  AiToolSchema,
  ChatRequest,
  ChatResponse,
  ModelCapabilities,
  ModelConfig,
  ModelProvider,
  ModelProviderId,
  StreamingResponse,
  ToolCall,
} from '../../../shared/aiContracts';
import {
  AiServiceError,
  MAX_ERROR_BODY_CHARS,
  baseCapabilities,
  classifyHttpError,
  classifyTransportError,
  collectSecrets,
  createAiError,
  createCallControl,
  createStreamController,
  estimateUsage,
  extractUsage,
  fallbackToolCallId,
  isHeaderSafeApiKey,
  mapFinishReason,
  normalizeAiError,
  normalizeToolArguments,
  nowIso,
  parseSseStream,
  providerLabel,
  redactSecrets,
  resolveOpenAiCompatibleUrls,
  assertEndpointAllowed,
  validateChatRequest,
  type ErrorContext,
  type ParsedErrorBody,
  type HeaderSource,
} from './common';

export interface OpenAiCompatProviderOptions {
  id: Extract<ModelProviderId, 'openai-compatible' | 'local-openai'>;
  label: string;
  /** True: OpenAI-compatible requires a key; false: local-openai may run keyless. */
  requireKey: boolean;
  /** Marks capabilities.isLocal regardless of config.isLocal. */
  isLocal: boolean;
}

interface ToolAcc {
  index: number;
  id?: string;
  name?: string;
  args: string;
}

const REDIRECT_ERROR_MESSAGE =
  'Provider endpoint attempted a redirect; redirects are not followed to protect API keys. Use the final endpoint URL.';

function isRedirectStatus(status: number): boolean {
  return status >= 300 && status < 400;
}

/** Extract assistant text from a string or an array of content parts. */
export function extractOpenAiText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    let out = '';
    for (const part of content) {
      if (typeof part === 'string') {
        out += part;
        continue;
      }
      if (!part || typeof part !== 'object') continue;
      const p = part as Record<string, unknown>;
      if (typeof p.text === 'string' && (p.type === 'text' || p.type === 'output_text' || p.type === undefined)) out += p.text;
      else if (p.text && typeof p.text === 'object' && typeof (p.text as Record<string, unknown>).value === 'string') {
        out += String((p.text as Record<string, unknown>).value);
      }
    }
    return out;
  }
  if (content && typeof content === 'object') {
    const obj = content as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text;
  }
  return '';
}

/** Convert contract messages to OpenAI chat-completions messages. */
export function toOpenAiMessages(messages: AiProviderMessage[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const message of messages) {
    if (message.role === 'system') {
      out.push({ role: 'system', content: message.content });
      continue;
    }
    if (message.role === 'user') {
      out.push({ role: 'user', content: message.content });
      continue;
    }
    if (message.role === 'assistant') {
      const hasTools = (message.toolCalls?.length ?? 0) > 0;
      const entry: Record<string, unknown> = {
        role: 'assistant',
        content: message.content === '' && hasTools ? null : message.content,
      };
      if (hasTools) {
        entry.tool_calls = (message.toolCalls ?? []).map((call, index) => ({
          id: call.id || fallbackToolCallId(index, call.name),
          type: 'function',
          function: { name: call.name, arguments: normalizeToolArguments(call.arguments) },
        }));
      }
      out.push(entry);
      continue;
    }
    // role === 'tool'
    out.push({ role: 'tool', tool_call_id: message.toolCallId ?? '', content: message.content });
  }
  return out;
}

/** Convert contract tool schemas to OpenAI function tools. */
export function toOpenAiTools(tools: AiToolSchema[]): Array<Record<string, unknown>> {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description ?? '',
      parameters: {
        ...tool.parameters,
        type: 'object',
        properties: tool.parameters?.properties ?? {},
      },
    },
  }));
}

/** Build the OpenAI chat-completions request body. */
export function buildOpenAiChatBody(
  config: ModelConfig,
  request: ChatRequest,
  stream: boolean,
): Record<string, unknown> {
  const model = request.model ?? config.model;
  const body: Record<string, unknown> = {
    model,
    messages: toOpenAiMessages(request.messages),
    stream,
  };
  const temperature = request.temperature ?? config.temperature;
  if (typeof temperature === 'number' && Number.isFinite(temperature)) body.temperature = temperature;
  const maxTokens = request.maxTokens ?? config.maxTokens;
  if (typeof maxTokens === 'number' && Number.isFinite(maxTokens) && maxTokens > 0) body.max_tokens = Math.round(maxTokens);
  if (request.tools && request.tools.length > 0) {
    body.tools = toOpenAiTools(request.tools);
    if (request.toolChoice) body.tool_choice = request.toolChoice;
  }
  if (stream) body.stream_options = { include_usage: true };
  return body;
}

export function buildOpenAiHeaders(apiKey: string | null, stream: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: stream ? 'text/event-stream' : 'application/json',
  };
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
  return headers;
}

export interface ParsedOpenAiCompletion {
  content: string;
  toolCalls: ToolCall[];
  finishReasonRaw: unknown;
  model?: string;
  usageRaw?: unknown;
}

/** Parse a non-streaming OpenAI chat-completions JSON payload (throws invalid-response). */
export function parseOpenAiCompletionPayload(payload: unknown, provider: ModelProviderId): ParsedOpenAiCompletion {
  if (!payload || typeof payload !== 'object') {
    throw createAiError('invalid-response', providerLabel(provider) + ' returned a non-object completion payload.', { provider });
  }
  const body = payload as Record<string, unknown>;
  const choices = body.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw createAiError('invalid-response', providerLabel(provider) + ' completion payload has no choices.', { provider });
  }
  const choiceRaw = choices.find((c) => c && typeof c === 'object' && (c as Record<string, unknown>).index === 0) ?? choices[0];
  if (!choiceRaw || typeof choiceRaw !== 'object') {
    throw createAiError('invalid-response', providerLabel(provider) + ' completion choice is malformed.', { provider });
  }
  const choice = choiceRaw as Record<string, unknown>;
  const messageRaw = choice.message ?? choice.delta;
  if (!messageRaw || typeof messageRaw !== 'object') {
    throw createAiError('invalid-response', providerLabel(provider) + ' completion choice has no message.', { provider });
  }
  const message = messageRaw as Record<string, unknown>;
  const content = extractOpenAiText(message.content);
  const toolCalls: ToolCall[] = [];
  const rawCalls = message.tool_calls;
  if (rawCalls !== undefined && rawCalls !== null) {
    if (!Array.isArray(rawCalls)) {
      throw createAiError('invalid-response', providerLabel(provider) + ' returned malformed tool_calls.', { provider });
    }
    for (let i = 0; i < rawCalls.length; i += 1) {
      const raw = rawCalls[i];
      if (!raw || typeof raw !== 'object') {
        throw createAiError('invalid-response', providerLabel(provider) + ' returned a malformed tool call.', { provider });
      }
      const tc = raw as Record<string, unknown>;
      const fn = tc.function && typeof tc.function === 'object' ? (tc.function as Record<string, unknown>) : {};
      const name = typeof fn.name === 'string' ? fn.name.trim() : '';
      if (!name) {
        throw createAiError('invalid-response', providerLabel(provider) + ' returned a tool call without a function name.', { provider });
      }
      toolCalls.push({
        id: typeof tc.id === 'string' && tc.id ? tc.id : fallbackToolCallId(i, name),
        name,
        arguments: normalizeToolArguments(fn.arguments),
      });
    }
  }
  return {
    content,
    toolCalls,
    finishReasonRaw: choice.finish_reason,
    model: typeof body.model === 'string' ? body.model : undefined,
    usageRaw: body.usage,
  };
}

function requireUsableKey(apiKey: string | null, options: OpenAiCompatProviderOptions, config: ModelConfig): string | null {
  const raw = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!raw) {
    if (options.requireKey) {
      throw createAiError(
        'not-configured',
        'No API key is configured for ' + options.label + ' config "' + config.name + '". Set a session key or configure an allowed environment variable.',
        { provider: options.id },
      );
    }
    return null;
  }
  if (!isHeaderSafeApiKey(raw)) {
    throw createAiError(
      'not-configured',
      'The configured API key for ' + options.label + ' contains invalid characters and was not sent.',
      { provider: options.id },
    );
  }
  return raw;
}

function fetchImplOf(options: { fetchImpl?: typeof fetch } | undefined): typeof fetch {
  const impl = options?.fetchImpl ?? globalThis.fetch;
  if (typeof impl !== 'function') {
    throw createAiError('network', 'The Fetch API is not available in this runtime.', { retryable: false });
  }
  return impl;
}

function assertUsableBaseUrls(config: ModelConfig, options: OpenAiCompatProviderOptions): { chatUrl: string; modelsUrl: string } {
  const endpoint = assertEndpointAllowed(config.endpoint, options.id);
  return resolveOpenAiCompatibleUrls(endpoint);
}

function malformedSseError(provider: ModelProviderId, data: string, status: number, requestId: string | undefined, secrets: string[]): AiServiceError {
  const snippet = redactSecrets(data.slice(0, 80), secrets);
  return createAiError(
    'invalid-response',
    providerLabel(provider) + ' stream sent malformed SSE JSON (status ' + status + '): ' + snippet,
    { provider, status, requestId, retryable: false },
  );
}

function buildFailureTestResponse(
  provider: ModelProviderId,
  config: ModelConfig,
  error: AiServiceError,
  latencyMs: number,
  capabilities: ModelCapabilities,
): AiTestConnectionResponse {
  return {
    ok: false,
    latencyMs,
    provider,
    model: config.model,
    capabilities,
    message: error.info.message,
    error: error.info,
    testedAt: nowIso(),
    testMode: 'real-http',
  };
}

function modelsFromPayload(payload: unknown): string[] | null {
  if (!payload || typeof payload !== 'object') return null;
  const body = payload as Record<string, unknown>;
  const list = Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : null;
  if (!list) return null;
  const ids: string[] = [];
  for (const entry of list) {
    if (typeof entry === 'string') ids.push(entry);
    else if (entry && typeof entry === 'object') {
      const e = entry as Record<string, unknown>;
      if (typeof e.id === 'string') ids.push(e.id);
      else if (typeof e.name === 'string') ids.push(e.name);
    }
  }
  return ids;
}

export function createOpenAiCompatibleProvider(options: OpenAiCompatProviderOptions): ModelProvider {
  const provider = options.id;

  function capabilities(config: ModelConfig): ModelCapabilities {
    return baseCapabilities(config, {
      provider,
      model: config.model,
      streaming: true,
      tools: true,
      jsonMode: false,
      vision: false,
      maxContextTokens: config.contextWindow,
      supportsSystemPrompt: true,
      isLocal: Boolean(config.isLocal) || options.isLocal,
      isTestProvider: false,
    });
  }

  async function chat(
    config: ModelConfig,
    request: ChatRequest,
    apiKey: string | null,
    callOptions?: { fetchImpl?: typeof fetch; signal?: AbortSignal; timeoutMs?: number },
  ): Promise<ChatResponse> {
    const startedAt = Date.now();
    const requestId = request?.requestId;
    const secrets = collectSecrets(apiKey);
    const ctx: ErrorContext = { provider, requestId, secrets };
    let control: ReturnType<typeof createCallControl> | null = null;
    try {
      validateChatRequest(request);
      const key = requireUsableKey(apiKey, options, config);
      const urls = assertUsableBaseUrls(config, options);
      const fetchImpl = fetchImplOf(callOptions);
      const body = buildOpenAiChatBody(config, request, false);
      control = createCallControl({
        timeoutMs: callOptions?.timeoutMs ?? config.timeoutMs,
        signals: [request.signal, callOptions?.signal],
        provider,
        requestId,
      });
      let res: Response;
      try {
        res = await fetchImpl(urls.chatUrl, {
          method: 'POST',
          headers: buildOpenAiHeaders(key, false),
          body: JSON.stringify(body),
          signal: control.signal,
          redirect: 'manual',
        });
      } catch (error) {
        throw classifyTransportError(error, control, ctx);
      }
      if (isRedirectStatus(res.status)) {
        try {
          await res.body?.cancel();
        } catch {
          /* ignore */
        }
        throw createAiError('not-allowed', REDIRECT_ERROR_MESSAGE + ' (HTTP ' + res.status + ')', { provider, status: res.status, retryable: false });
      }
      let text: string;
      try {
        text = await res.text();
      } catch (error) {
        throw classifyTransportError(error, control, ctx);
      }
      if (!res.ok) {
        throw classifyHttpError({
          provider,
          status: res.status,
          statusText: res.statusText,
          headers: res.headers,
          bodyText: text.slice(0, MAX_ERROR_BODY_CHARS),
          requestId,
          secrets,
        });
      }
      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        throw createAiError(
          'invalid-response',
          providerLabel(provider) + ' returned a non-JSON body: ' + redactSecrets(text.slice(0, 120), secrets),
          { provider, status: res.status, requestId },
        );
      }
      if (payload && typeof payload === 'object' && (payload as Record<string, unknown>).error) {
        throw classifyHttpError({
          provider,
          status: res.status >= 400 ? res.status : 200,
          headers: res.headers,
          bodyText: text.slice(0, MAX_ERROR_BODY_CHARS),
          requestId,
          secrets,
        });
      }
      const parsed = parseOpenAiCompletionPayload(payload, provider);
      const usage = extractUsage(parsed.usageRaw, request.messages, request.tools, parsed.content, parsed.toolCalls);
      const model = request.model ?? config.model;
      return {
        content: parsed.content,
        toolCalls: parsed.toolCalls,
        finishReason: mapFinishReason(parsed.finishReasonRaw, parsed.toolCalls.length > 0),
        usage,
        model: parsed.model ?? model,
        provider,
        latencyMs: Math.max(0, Date.now() - startedAt),
      };
    } catch (error) {
      throw normalizeAiError(error, ctx);
    } finally {
      control?.cleanup();
    }
  }

  function stream(
    config: ModelConfig,
    request: ChatRequest,
    apiKey: string | null,
    callOptions?: { fetchImpl?: typeof fetch; signal?: AbortSignal; timeoutMs?: number },
  ): StreamingResponse {
    const startedAt = Date.now();
    const requestId = request?.requestId;
    const secrets = collectSecrets(apiKey);
    const ctx: ErrorContext = { provider, requestId, secrets };
    const controller = createStreamController({
      provider,
      requestId,
      timeoutMs: callOptions?.timeoutMs ?? config.timeoutMs,
      signals: [request?.signal, callOptions?.signal],
      secrets,
    });
    const control = controller.control;

    const emitResponse = (parsed: ParsedOpenAiCompletion, model: string): void => {
      const usage = extractUsage(parsed.usageRaw, request.messages, request.tools, parsed.content, parsed.toolCalls);
      if (parsed.content) controller.emit({ type: 'text-delta', text: parsed.content });
      for (const toolCall of parsed.toolCalls) controller.emit({ type: 'tool-call', toolCall });
      controller.emit({ type: 'usage', usage });
      controller.succeed({
        content: parsed.content,
        toolCalls: parsed.toolCalls,
        finishReason: mapFinishReason(parsed.finishReasonRaw, parsed.toolCalls.length > 0),
        usage,
        model: parsed.model ?? model,
        provider,
        latencyMs: Math.max(0, Date.now() - startedAt),
      });
    };

    void (async () => {
      try {
        validateChatRequest(request);
        const key = requireUsableKey(apiKey, options, config);
        const urls = assertUsableBaseUrls(config, options);
        const fetchImpl = fetchImplOf(callOptions);
        const model = request.model ?? config.model;
        const body = buildOpenAiChatBody(config, request, true);
        let res: Response;
        try {
          res = await fetchImpl(urls.chatUrl, {
            method: 'POST',
            headers: buildOpenAiHeaders(key, true),
            body: JSON.stringify(body),
            signal: control.signal,
            redirect: 'manual',
          });
        } catch (error) {
          throw classifyTransportError(error, control, ctx);
        }
        if (isRedirectStatus(res.status)) {
          try {
            await res.body?.cancel();
          } catch {
            /* ignore */
          }
          throw createAiError('not-allowed', REDIRECT_ERROR_MESSAGE + ' (HTTP ' + res.status + ')', {
            provider,
            status: res.status,
            retryable: false,
          });
        }
        if (!res.ok) {
          let text = '';
          try {
            text = await res.text();
          } catch (error) {
            throw classifyTransportError(error, control, ctx);
          }
          throw classifyHttpError({
            provider,
            status: res.status,
            statusText: res.statusText,
            headers: res.headers,
            bodyText: text.slice(0, MAX_ERROR_BODY_CHARS),
            requestId,
            secrets,
          });
        }
        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (contentType.includes('application/json')) {
          // Some gateways ignore stream:true and return a regular completion.
          let text = '';
          try {
            text = await res.text();
          } catch (error) {
            throw classifyTransportError(error, control, ctx);
          }
          let payload: unknown;
          try {
            payload = JSON.parse(text);
          } catch {
            throw createAiError('invalid-response', providerLabel(provider) + ' returned a non-JSON body for a streaming request.', {
              provider,
              status: res.status,
              requestId,
            });
          }
          if (payload && typeof payload === 'object' && (payload as Record<string, unknown>).error) {
            throw classifyHttpError({ provider, status: 200, headers: res.headers, bodyText: text.slice(0, MAX_ERROR_BODY_CHARS), requestId, secrets });
          }
          emitResponse(parseOpenAiCompletionPayload(payload, provider), model);
          return;
        }
        if (!res.body) {
          throw createAiError('invalid-response', providerLabel(provider) + ' returned an empty streaming response body.', { provider, status: res.status, requestId });
        }
        let content = '';
        const toolAccs = new Map<number, ToolAcc>();
        let lastFinish: unknown;
        let usageRaw: unknown;
        let responseModel: string | undefined;
        let sawData = false;
        try {
          for await (const message of parseSseStream(res.body)) {
            if (controller.isClosed()) break;
            const data = message.data.trim();
            if (data === '') continue;
            if (data === '[DONE]') break;
            let chunk: unknown;
            try {
              chunk = JSON.parse(data);
            } catch {
              throw malformedSseError(provider, data, res.status, requestId, secrets);
            }
            if (!chunk || typeof chunk !== 'object') continue;
            sawData = true;
            const obj = chunk as Record<string, unknown>;
            if (obj.error !== undefined && obj.error !== null) {
              throw classifyHttpError({ provider, status: 200, headers: res.headers, bodyText: data, requestId, secrets });
            }
            if (obj.usage && typeof obj.usage === 'object') usageRaw = obj.usage;
            if (typeof obj.model === 'string' && obj.model) responseModel = obj.model;
            const choices = Array.isArray(obj.choices) ? obj.choices : [];
            if (choices.length === 0) continue;
            const choiceRaw =
              choices.find((c) => c && typeof c === 'object' && (c as Record<string, unknown>).index === 0) ?? choices[0];
            if (!choiceRaw || typeof choiceRaw !== 'object') continue;
            const choice = choiceRaw as Record<string, unknown>;
            const deltaRaw =
              choice.delta && typeof choice.delta === 'object'
                ? choice.delta
                : choice.message && typeof choice.message === 'object'
                  ? choice.message
                  : {};
            const delta = deltaRaw as Record<string, unknown>;
            const text = extractOpenAiText(delta.content);
            if (text) {
              content += text;
              controller.emit({ type: 'text-delta', text });
            }
            const rawToolCalls = delta.tool_calls;
            if (Array.isArray(rawToolCalls)) {
              for (let i = 0; i < rawToolCalls.length; i += 1) {
                const raw = rawToolCalls[i];
                if (!raw || typeof raw !== 'object') continue;
                const tc = raw as Record<string, unknown>;
                const index = typeof tc.index === 'number' && Number.isFinite(tc.index) ? tc.index : i;
                let acc = toolAccs.get(index);
                if (!acc) {
                  acc = { index, args: '' };
                  toolAccs.set(index, acc);
                }
                if (typeof tc.id === 'string' && tc.id && !acc.id) acc.id = tc.id;
                const fn = tc.function && typeof tc.function === 'object' ? (tc.function as Record<string, unknown>) : {};
                if (typeof fn.name === 'string' && fn.name) {
                  if (!acc.name) acc.name = fn.name;
                  else if (!acc.name.endsWith(fn.name)) acc.name += fn.name;
                }
                if (typeof fn.arguments === 'string') acc.args += fn.arguments;
                else if (fn.arguments !== undefined && fn.arguments !== null) acc.args += normalizeToolArguments(fn.arguments);
              }
            }
            if (choice.finish_reason !== undefined && choice.finish_reason !== null) lastFinish = choice.finish_reason;
          }
        } catch (error) {
          const abortErr = control.abortError();
          if (abortErr) throw abortErr;
          throw error;
        }
        if (!sawData) {
          throw createAiError('invalid-response', providerLabel(provider) + ' stream ended without any data chunks.', {
            provider,
            status: res.status,
            requestId,
          });
        }
        const toolCalls: ToolCall[] = [];
        const ordered = Array.from(toolAccs.values()).sort((a, b) => a.index - b.index);
        for (const acc of ordered) {
          if (!acc.name) {
            throw createAiError('invalid-response', providerLabel(provider) + ' stream returned a tool call without a function name.', {
              provider,
              status: res.status,
              requestId,
            });
          }
          toolCalls.push({
            id: acc.id || fallbackToolCallId(acc.index, acc.name),
            name: acc.name,
            arguments: normalizeToolArguments(acc.args),
          });
        }
        const usage = extractUsage(usageRaw, request.messages, request.tools, content, toolCalls);
        for (const toolCall of toolCalls) controller.emit({ type: 'tool-call', toolCall });
        controller.emit({ type: 'usage', usage });
        controller.succeed({
          content,
          toolCalls,
          finishReason: mapFinishReason(lastFinish, toolCalls.length > 0),
          usage,
          model: responseModel ?? model,
          provider,
          latencyMs: Math.max(0, Date.now() - startedAt),
        });
      } catch (error) {
        controller.fail(error);
      }
    })();

    return controller.streaming;
  }

  async function testConnection(
    config: ModelConfig,
    apiKey: string | null,
    callOptions?: { fetchImpl?: typeof fetch; timeoutMs?: number },
  ): Promise<AiTestConnectionResponse> {
    const startedAt = Date.now();
    const secrets = collectSecrets(apiKey);
    const ctx: ErrorContext = { provider, secrets };
    const caps = capabilities(config);
    let control: ReturnType<typeof createCallControl> | null = null;
    try {
      const key = requireUsableKey(apiKey, options, config);
      const urls = assertUsableBaseUrls(config, options);
      const fetchImpl = fetchImplOf(callOptions);
      control = createCallControl({ timeoutMs: callOptions?.timeoutMs ?? config.timeoutMs, signals: [], provider });

      const finishFailure = (error: unknown): AiTestConnectionResponse => {
        const normalized = normalizeAiError(error, ctx);
        return buildFailureTestResponse(provider, config, normalized, Math.max(0, Date.now() - startedAt), caps);
      };

      // 1) GET {endpoint}/models (OpenAI-compatible standard listing).
      let modelsRes: Response;
      try {
        modelsRes = await fetchImpl(urls.modelsUrl, {
          method: 'GET',
          headers: { Accept: 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
          signal: control.signal,
          redirect: 'manual',
        });
      } catch (error) {
        return finishFailure(classifyTransportError(error, control, ctx));
      }
      if (isRedirectStatus(modelsRes.status)) {
        try {
          await modelsRes.body?.cancel();
        } catch {
          /* ignore */
        }
        return finishFailure(createAiError('not-allowed', REDIRECT_ERROR_MESSAGE + ' (HTTP ' + modelsRes.status + ')', { provider, status: modelsRes.status }));
      }
      let modelsText = '';
      try {
        modelsText = await modelsRes.text();
      } catch (error) {
        return finishFailure(classifyTransportError(error, control, ctx));
      }
      if (modelsRes.ok) {
        let payload: unknown;
        try {
          payload = JSON.parse(modelsText);
        } catch {
          payload = undefined;
        }
        const ids = modelsFromPayload(payload);
        if (ids) {
          const hasModel = ids.includes(config.model);
          const message =
            'Connection successful: ' +
            providerLabel(provider) +
            ' returned ' +
            ids.length +
            ' model(s)' +
            (hasModel ? ' including ' + config.model + '.' : '.' + (config.model ? ' Note: configured model "' + config.model + '" is not in the returned list.' : ''));
          return {
            ok: true,
            latencyMs: Math.max(0, Date.now() - startedAt),
            provider,
            model: config.model,
            capabilities: caps,
            message,
            testedAt: nowIso(),
            testMode: 'real-http',
          };
        }
        // 200 but not a model list: fall through to the 1-token chat probe.
      } else if (modelsRes.status !== 404 && modelsRes.status !== 405 && modelsRes.status !== 501) {
        return finishFailure(
          classifyHttpError({
            provider,
            status: modelsRes.status,
            statusText: modelsRes.statusText,
            headers: modelsRes.headers,
            bodyText: modelsText.slice(0, MAX_ERROR_BODY_CHARS),
            secrets,
          }),
        );
      }

      // 2) Fallback / Anthropic-style probe: a 1-token chat completion.
      const probeBody = {
        model: config.model,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        stream: false,
      };
      let chatRes: Response;
      try {
        chatRes = await fetchImpl(urls.chatUrl, {
          method: 'POST',
          headers: buildOpenAiHeaders(key, false),
          body: JSON.stringify(probeBody),
          signal: control.signal,
          redirect: 'manual',
        });
      } catch (error) {
        return finishFailure(classifyTransportError(error, control, ctx));
      }
      if (isRedirectStatus(chatRes.status)) {
        try {
          await chatRes.body?.cancel();
        } catch {
          /* ignore */
        }
        return finishFailure(createAiError('not-allowed', REDIRECT_ERROR_MESSAGE + ' (HTTP ' + chatRes.status + ')', { provider, status: chatRes.status }));
      }
      let chatText = '';
      try {
        chatText = await chatRes.text();
      } catch (error) {
        return finishFailure(classifyTransportError(error, control, ctx));
      }
      if (!chatRes.ok) {
        return finishFailure(
          classifyHttpError({
            provider,
            status: chatRes.status,
            statusText: chatRes.statusText,
            headers: chatRes.headers,
            bodyText: chatText.slice(0, MAX_ERROR_BODY_CHARS),
            secrets,
          }),
        );
      }
      let probePayload: unknown;
      try {
        probePayload = JSON.parse(chatText);
      } catch {
        return finishFailure(createAiError('invalid-response', providerLabel(provider) + ' returned a non-JSON response to the 1-token chat probe.', { provider }));
      }
      if (probePayload && typeof probePayload === 'object' && (probePayload as Record<string, unknown>).error) {
        return finishFailure(
          classifyHttpError({ provider, status: 200, headers: chatRes.headers, bodyText: chatText.slice(0, MAX_ERROR_BODY_CHARS), secrets }),
        );
      }
      try {
        parseOpenAiCompletionPayload(probePayload, provider);
      } catch (error) {
        return finishFailure(error);
      }
      return {
        ok: true,
        latencyMs: Math.max(0, Date.now() - startedAt),
        provider,
        model: config.model,
        capabilities: caps,
        message:
          'Connection successful: ' +
          providerLabel(provider) +
          ' /models was unavailable; a 1-token chat completion with model "' + config.model + '" succeeded.',
        testedAt: nowIso(),
        testMode: 'real-http',
      };
    } catch (error) {
      const normalized = normalizeAiError(error, ctx);
      return buildFailureTestResponse(provider, config, normalized, Math.max(0, Date.now() - startedAt), caps);
    } finally {
      control?.cleanup();
    }
  }

  return { id: provider, label: options.label, capabilities, chat, stream, testConnection };
}

/** Default OpenAI-compatible provider (OpenAI, DeepSeek, OpenRouter, ...). */
export const openAiCompatibleProvider: ModelProvider = createOpenAiCompatibleProvider({
  id: 'openai-compatible',
  label: 'OpenAI-compatible',
  requireKey: true,
  isLocal: false,
});
