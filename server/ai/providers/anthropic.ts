/**
 * EasyTex V0.4 — Anthropic Messages API provider.
 *
 * Wire format: POST {endpoint}/v1/messages (or the supplied /v1/messages or
 * /messages URL) with `x-api-key` + `anthropic-version` headers, top-level
 * `system`, alternating user/assistant messages, tool_result blocks for tool
 * messages, tool_use blocks for assistant tool calls, and SSE streaming
 * (message_start, content_block_start/delta/stop, input_json_delta tool_use
 * arguments, message_delta stop_reason + output usage, message_stop).
 *
 * Notes:
 * - Anthropic requires `max_tokens` and a temperature in [0, 1]; this adapter
 *   always sends max_tokens and clamps temperature for the wire.
 * - The streaming tool_use `input_json_delta` fragments are concatenated into
 *   the raw ToolCall.arguments JSON string (validated later by the tool layer).
 * - Connection tests use a 1-token POST /v1/messages probe because /v1/models
 *   is not universally available on Anthropic-compatible gateways.
 * - Redirects are never followed; keys are never logged or returned.
 */
import type {
  AiProviderMessage,
  AiTestConnectionResponse,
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
  AiServiceError,
  DEFAULT_ANTHROPIC_VERSION,
  MAX_ERROR_BODY_CHARS,
  assertEndpointAllowed,
  baseCapabilities,
  classifyAnthropicStreamError,
  classifyHttpError,
  classifyTransportError,
  collectSecrets,
  createAiError,
  createCallControl,
  createStreamController,
  extractUsage,
  fallbackToolCallId,
  isHeaderSafeApiKey,
  isHeaderSafeValue,
  mapFinishReason,
  normalizeAiError,
  normalizeToolArguments,
  nowIso,
  parseSseStream,
  redactSecrets,
  resolveAnthropicMessagesUrl,
  validateChatRequest,
  type ErrorContext,
} from './common';

const REDIRECT_ERROR_MESSAGE =
  'Provider endpoint attempted a redirect; redirects are not followed to protect API keys. Use the final endpoint URL.';

function isRedirectStatus(status: number): boolean {
  return status >= 300 && status < 400;
}

export interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: Array<Record<string, unknown>>;
}

function parseArgumentsObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  return {};
}

/**
 * Convert contract messages to Anthropic's system + alternating message list.
 * - system messages are concatenated into the top-level `system` string;
 * - tool messages become user `tool_result` blocks (merged with adjacent user
 *   content, as required for a single tool-result turn);
 * - assistant toolCalls become `tool_use` blocks (arguments parsed to objects;
 *   malformed history arguments become {} so the conversation can continue);
 * - consecutive same-role messages are merged into one content-block array.
 */
export function toAnthropicMessages(messages: AiProviderMessage[]): { system: string | undefined; messages: AnthropicMessage[] } {
  const systemParts: string[] = [];
  const out: AnthropicMessage[] = [];
  const pushUser = (blocks: Array<Record<string, unknown>>): void => {
    if (blocks.length === 0) return;
    const last = out[out.length - 1];
    if (last && last.role === 'user') last.content.push(...blocks);
    else out.push({ role: 'user', content: [...blocks] });
  };
  const pushAssistant = (blocks: Array<Record<string, unknown>>): void => {
    if (blocks.length === 0) return;
    const last = out[out.length - 1];
    if (last && last.role === 'assistant') last.content.push(...blocks);
    else out.push({ role: 'assistant', content: [...blocks] });
  };

  for (const message of messages) {
    if (message.role === 'system') {
      if (message.content.trim()) systemParts.push(message.content);
      continue;
    }
    if (message.role === 'user') {
      pushUser([{ type: 'text', text: message.content.trim() ? message.content : ' ' }]);
      continue;
    }
    if (message.role === 'assistant') {
      const blocks: Array<Record<string, unknown>> = [];
      if (message.content.trim()) blocks.push({ type: 'text', text: message.content });
      const calls = message.toolCalls ?? [];
      for (let i = 0; i < calls.length; i += 1) {
        const call = calls[i];
        blocks.push({
          type: 'tool_use',
          id: call.id || fallbackToolCallId(i, call.name),
          name: call.name,
          input: parseArgumentsObject(call.arguments),
        });
      }
      pushAssistant(blocks);
      continue;
    }
    // role === 'tool'
    pushUser([
      {
        type: 'tool_result',
        tool_use_id: message.toolCallId ?? '',
        content: message.content.trim() ? message.content : '(empty tool result)',
      },
    ]);
  }
  return { system: systemParts.length ? systemParts.join('\n\n') : undefined, messages: out };
}

/** Convert contract tool schemas to Anthropic tools (input_schema). */
export function toAnthropicTools(tools: AiToolSchema[]): Array<Record<string, unknown>> {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description ?? '',
    input_schema: {
      ...tool.parameters,
      type: 'object',
      properties: tool.parameters?.properties ?? {},
    },
  }));
}

/** Build the Anthropic /v1/messages request body. */
export function buildAnthropicBody(config: ModelConfig, request: ChatRequest, stream: boolean): Record<string, unknown> {
  const { system, messages } = toAnthropicMessages(request.messages);
  if (messages.length === 0) {
    throw createAiError('bad-request', 'Anthropic requests require at least one user or assistant message.', { provider: 'anthropic' });
  }
  if (messages[0].role !== 'user') {
    throw createAiError('bad-request', 'Anthropic conversation must start with a user message.', { provider: 'anthropic' });
  }
  const model = request.model ?? config.model;
  const maxTokensRaw = request.maxTokens ?? config.maxTokens ?? 1024;
  const maxTokens = Math.max(1, Math.round(maxTokensRaw));
  const temperatureRaw = request.temperature ?? config.temperature;
  const temperature =
    typeof temperatureRaw === 'number' && Number.isFinite(temperatureRaw)
      ? Math.max(0, Math.min(1, temperatureRaw))
      : undefined;
  const body: Record<string, unknown> = { model, max_tokens: maxTokens, messages };
  if (system) body.system = system;
  if (temperature !== undefined) body.temperature = temperature;
  if (stream) body.stream = true;
  if (request.tools && request.tools.length > 0) {
    body.tools = toAnthropicTools(request.tools);
    if (request.toolChoice) body.tool_choice = { type: request.toolChoice };
  }
  return body;
}

export function resolveAnthropicVersion(config: ModelConfig): string {
  const version = (config.apiVersion ?? '').trim() || DEFAULT_ANTHROPIC_VERSION;
  if (!isHeaderSafeValue(version)) {
    throw createAiError('bad-request', 'Anthropic apiVersion contains characters that are not allowed in an HTTP header.', { provider: 'anthropic' });
  }
  return version;
}

export function buildAnthropicHeaders(apiKey: string, config: ModelConfig, stream: boolean): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Accept: stream ? 'text/event-stream' : 'application/json',
    'x-api-key': apiKey,
    'anthropic-version': resolveAnthropicVersion(config),
  };
}

function requireAnthropicKey(apiKey: string | null): string {
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!key) {
    throw createAiError(
      'not-configured',
      'No API key is configured for Anthropic. Set a session key or configure ANTHROPIC_API_KEY (or EASYTEX_AI_API_KEY / EASYTEX_AI_<CONFIGID>_API_KEY).',
      { provider: 'anthropic' },
    );
  }
  if (!isHeaderSafeApiKey(key)) {
    throw createAiError('not-configured', 'The configured Anthropic API key contains invalid characters and was not sent.', { provider: 'anthropic' });
  }
  return key;
}

function fetchImplOf(options: { fetchImpl?: typeof fetch } | undefined): typeof fetch {
  const impl = options?.fetchImpl ?? globalThis.fetch;
  if (typeof impl !== 'function') {
    throw createAiError('network', 'The Fetch API is not available in this runtime.', { retryable: false });
  }
  return impl;
}

export interface ParsedAnthropicMessage {
  content: string;
  toolCalls: ToolCall[];
  stopReason?: string;
  model?: string;
  usageRaw?: unknown;
}

/** Parse a non-streaming Anthropic message payload (throws invalid-response). */
export function parseAnthropicMessagePayload(payload: unknown): ParsedAnthropicMessage {
  if (!payload || typeof payload !== 'object') {
    throw createAiError('invalid-response', 'Anthropic returned a non-object message payload.', { provider: 'anthropic' });
  }
  const body = payload as Record<string, unknown>;
  if (!Array.isArray(body.content)) {
    throw createAiError('invalid-response', 'Anthropic message payload has no content array.', { provider: 'anthropic' });
  }
  let content = '';
  const toolCalls: ToolCall[] = [];
  for (const rawBlock of body.content) {
    if (!rawBlock || typeof rawBlock !== 'object') continue;
    const block = rawBlock as Record<string, unknown>;
    if (block.type === 'text') {
      if (typeof block.text === 'string') content += block.text;
      continue;
    }
    if (block.type === 'tool_use') {
      const name = typeof block.name === 'string' ? block.name.trim() : '';
      if (!name) {
        throw createAiError('invalid-response', 'Anthropic returned a tool_use block without a name.', { provider: 'anthropic' });
      }
      const rawInput = block.input;
      let args: string;
      if (typeof rawInput === 'string') args = normalizeToolArguments(rawInput);
      else if (rawInput === undefined || rawInput === null) args = '{}';
      else args = normalizeToolArguments(rawInput);
      toolCalls.push({
        id: typeof block.id === 'string' && block.id ? block.id : fallbackToolCallId(toolCalls.length, name),
        name,
        arguments: args,
      });
    }
    // thinking / redacted_thinking blocks are intentionally ignored.
  }
  return {
    content,
    toolCalls,
    stopReason: typeof body.stop_reason === 'string' ? body.stop_reason : undefined,
    model: typeof body.model === 'string' ? body.model : undefined,
    usageRaw: body.usage,
  };
}

function malformedSseError(data: string, status: number, requestId: string | undefined, secrets: string[]): AiServiceError {
  const snippet = redactSecrets(data.slice(0, 80), secrets);
  return createAiError(
    'invalid-response',
    'Anthropic stream sent malformed SSE JSON (status ' + status + '): ' + snippet,
    { provider: 'anthropic', status, requestId, retryable: false },
  );
}

interface AnthropicToolBlock {
  index: number;
  id?: string;
  name?: string;
  inputJson: string;
  initialInput?: Record<string, unknown>;
  emitted: boolean;
}

function buildFailureTestResponse(
  config: ModelConfig,
  error: AiServiceError,
  latencyMs: number,
  capabilities: ModelCapabilities,
): AiTestConnectionResponse {
  return {
    ok: false,
    latencyMs,
    provider: 'anthropic',
    model: config.model,
    capabilities,
    message: error.info.message,
    error: error.info,
    testedAt: nowIso(),
    testMode: 'real-http',
  };
}

function anthropicCapabilities(config: ModelConfig): ModelCapabilities {
  return baseCapabilities(config, {
    provider: 'anthropic',
    model: config.model,
    streaming: true,
    tools: true,
    jsonMode: false,
    vision: false,
    maxContextTokens: config.contextWindow,
    supportsSystemPrompt: true,
    isLocal: Boolean(config.isLocal),
    isTestProvider: false,
  });
}

export const anthropicProvider: ModelProvider = {
  id: 'anthropic',
  label: 'Anthropic',

  capabilities(config: ModelConfig): ModelCapabilities {
    return anthropicCapabilities(config);
  },

  async chat(
    config: ModelConfig,
    request: ChatRequest,
    apiKey: string | null,
    callOptions?: { fetchImpl?: typeof fetch; signal?: AbortSignal; timeoutMs?: number },
  ): Promise<ChatResponse> {
    const startedAt = Date.now();
    const requestId = request?.requestId;
    const secrets = collectSecrets(apiKey);
    const ctx: ErrorContext = { provider: 'anthropic', requestId, secrets };
    let control: ReturnType<typeof createCallControl> | null = null;
    try {
      validateChatRequest(request);
      const key = requireAnthropicKey(apiKey);
      const endpoint = assertEndpointAllowed(config.endpoint, 'anthropic');
      const { messagesUrl } = resolveAnthropicMessagesUrl(endpoint);
      const headers = buildAnthropicHeaders(key, config, false);
      const fetchImpl = fetchImplOf(callOptions);
      const body = buildAnthropicBody(config, request, false);
      control = createCallControl({
        timeoutMs: callOptions?.timeoutMs ?? config.timeoutMs,
        signals: [request.signal, callOptions?.signal],
        provider: 'anthropic',
        requestId,
      });
      let res: Response;
      try {
        res = await fetchImpl(messagesUrl, {
          method: 'POST',
          headers,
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
        throw createAiError('not-allowed', REDIRECT_ERROR_MESSAGE + ' (HTTP ' + res.status + ')', { provider: 'anthropic', status: res.status });
      }
      let text: string;
      try {
        text = await res.text();
      } catch (error) {
        throw classifyTransportError(error, control, ctx);
      }
      if (!res.ok) {
        throw classifyHttpError({
          provider: 'anthropic',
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
        throw createAiError('invalid-response', 'Anthropic returned a non-JSON body: ' + redactSecrets(text.slice(0, 120), secrets), {
          provider: 'anthropic',
          status: res.status,
          requestId,
        });
      }
      if (payload && typeof payload === 'object' && ((payload as Record<string, unknown>).type === 'error' || (payload as Record<string, unknown>).error)) {
        throw classifyHttpError({
          provider: 'anthropic',
          status: res.status >= 400 ? res.status : 200,
          headers: res.headers,
          bodyText: text.slice(0, MAX_ERROR_BODY_CHARS),
          requestId,
          secrets,
        });
      }
      const parsed = parseAnthropicMessagePayload(payload);
      const usage = extractUsage(parsed.usageRaw, request.messages, request.tools, parsed.content, parsed.toolCalls);
      return {
        content: parsed.content,
        toolCalls: parsed.toolCalls,
        finishReason: mapFinishReason(parsed.stopReason, parsed.toolCalls.length > 0),
        usage,
        model: parsed.model ?? request.model ?? config.model,
        provider: 'anthropic',
        latencyMs: Math.max(0, Date.now() - startedAt),
      };
    } catch (error) {
      throw normalizeAiError(error, ctx);
    } finally {
      control?.cleanup();
    }
  },

  stream(
    config: ModelConfig,
    request: ChatRequest,
    apiKey: string | null,
    callOptions?: { fetchImpl?: typeof fetch; signal?: AbortSignal; timeoutMs?: number },
  ): StreamingResponse {
    const startedAt = Date.now();
    const requestId = request?.requestId;
    const secrets = collectSecrets(apiKey);
    const ctx: ErrorContext = { provider: 'anthropic', requestId, secrets };
    const controller = createStreamController({
      provider: 'anthropic',
      requestId,
      timeoutMs: callOptions?.timeoutMs ?? config.timeoutMs,
      signals: [request?.signal, callOptions?.signal],
      secrets,
    });
    const control = controller.control;

    const emitParsedResponse = (parsed: ParsedAnthropicMessage, model: string): void => {
      const usage = extractUsage(parsed.usageRaw, request.messages, request.tools, parsed.content, parsed.toolCalls);
      if (parsed.content) controller.emit({ type: 'text-delta', text: parsed.content });
      for (const toolCall of parsed.toolCalls) controller.emit({ type: 'tool-call', toolCall });
      controller.emit({ type: 'usage', usage });
      controller.succeed({
        content: parsed.content,
        toolCalls: parsed.toolCalls,
        finishReason: mapFinishReason(parsed.stopReason, parsed.toolCalls.length > 0),
        usage,
        model: parsed.model ?? model,
        provider: 'anthropic',
        latencyMs: Math.max(0, Date.now() - startedAt),
      });
    };

    void (async () => {
      try {
        validateChatRequest(request);
        const key = requireAnthropicKey(apiKey);
        const endpoint = assertEndpointAllowed(config.endpoint, 'anthropic');
        const { messagesUrl } = resolveAnthropicMessagesUrl(endpoint);
        const headers = buildAnthropicHeaders(key, config, true);
        const fetchImpl = fetchImplOf(callOptions);
        const model = request.model ?? config.model;
        const body = buildAnthropicBody(config, request, true);
        let res: Response;
        try {
          res = await fetchImpl(messagesUrl, {
            method: 'POST',
            headers,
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
          throw createAiError('not-allowed', REDIRECT_ERROR_MESSAGE + ' (HTTP ' + res.status + ')', { provider: 'anthropic', status: res.status });
        }
        if (!res.ok) {
          let text = '';
          try {
            text = await res.text();
          } catch (error) {
            throw classifyTransportError(error, control, ctx);
          }
          throw classifyHttpError({
            provider: 'anthropic',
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
            throw createAiError('invalid-response', 'Anthropic returned a non-JSON body for a streaming request.', { provider: 'anthropic', status: res.status, requestId });
          }
          if (payload && typeof payload === 'object' && ((payload as Record<string, unknown>).type === 'error' || (payload as Record<string, unknown>).error)) {
            throw classifyHttpError({ provider: 'anthropic', status: 200, headers: res.headers, bodyText: text.slice(0, MAX_ERROR_BODY_CHARS), requestId, secrets });
          }
          emitParsedResponse(parseAnthropicMessagePayload(payload), model);
          return;
        }
        if (!res.body) {
          throw createAiError('invalid-response', 'Anthropic returned an empty streaming response body.', { provider: 'anthropic', status: res.status, requestId });
        }

        let content = '';
        let responseModel: string | undefined;
        let stopReason: string | undefined;
        let inputTokens: number | undefined;
        let outputTokens: number | undefined;
        let cacheCreate: number | undefined;
        let cacheRead: number | undefined;
        const toolBlocks = new Map<number, AnthropicToolBlock>();
        const textSeen = new Set<number>();
        let sawData = false;

        const recordUsage = (rawUsage: unknown): void => {
          if (!rawUsage || typeof rawUsage !== 'object') return;
          const u = rawUsage as Record<string, unknown>;
          if (typeof u.input_tokens === 'number') inputTokens = u.input_tokens;
          if (typeof u.output_tokens === 'number') outputTokens = u.output_tokens;
          if (typeof u.cache_creation_input_tokens === 'number') cacheCreate = u.cache_creation_input_tokens;
          if (typeof u.cache_read_input_tokens === 'number') cacheRead = u.cache_read_input_tokens;
        };

        const emitToolBlock = (block: AnthropicToolBlock): void => {
          if (block.emitted) return;
          block.emitted = true;
          const name = (block.name ?? '').trim();
          if (!name) {
            throw createAiError('invalid-response', 'Anthropic stream returned a tool_use block without a name.', { provider: 'anthropic', status: res.status, requestId });
          }
          let argsRaw = block.inputJson;
          if (!argsRaw.trim() && block.initialInput && Object.keys(block.initialInput).length > 0) {
            argsRaw = JSON.stringify(block.initialInput);
          }
          const toolCall: ToolCall = {
            id: block.id || fallbackToolCallId(block.index, name),
            name,
            arguments: normalizeToolArguments(argsRaw),
          };
          controller.emit({ type: 'tool-call', toolCall });
        };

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
              throw malformedSseError(data, res.status, requestId, secrets);
            }
            if (!chunk || typeof chunk !== 'object') continue;
            sawData = true;
            const obj = chunk as Record<string, unknown>;
            const type = typeof obj.type === 'string' ? obj.type : message.event;
            if (type === 'error') {
              throw classifyAnthropicStreamError(obj, { provider: 'anthropic', requestId, secrets });
            }
            if (type === 'message_start') {
              const msg = obj.message && typeof obj.message === 'object' ? (obj.message as Record<string, unknown>) : {};
              if (typeof msg.model === 'string' && msg.model) responseModel = msg.model;
              recordUsage(msg.usage);
              continue;
            }
            if (type === 'content_block_start') {
              const index = typeof obj.index === 'number' ? obj.index : 0;
              const block = obj.content_block && typeof obj.content_block === 'object' ? (obj.content_block as Record<string, unknown>) : {};
              if (block.type === 'text') {
                textSeen.add(index);
                if (typeof block.text === 'string' && block.text) {
                  content += block.text;
                  controller.emit({ type: 'text-delta', text: block.text });
                }
              } else if (block.type === 'tool_use') {
                toolBlocks.set(index, {
                  index,
                  id: typeof block.id === 'string' && block.id ? block.id : undefined,
                  name: typeof block.name === 'string' ? block.name : undefined,
                  inputJson: '',
                  initialInput: block.input && typeof block.input === 'object' && !Array.isArray(block.input) ? (block.input as Record<string, unknown>) : undefined,
                  emitted: false,
                });
              }
              continue;
            }
            if (type === 'content_block_delta') {
              const index = typeof obj.index === 'number' ? obj.index : 0;
              const delta = obj.delta && typeof obj.delta === 'object' ? (obj.delta as Record<string, unknown>) : {};
              if (delta.type === 'text_delta' && typeof delta.text === 'string') {
                if (delta.text) {
                  textSeen.add(index);
                  content += delta.text;
                  controller.emit({ type: 'text-delta', text: delta.text });
                }
              } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
                let block = toolBlocks.get(index);
                if (!block) {
                  block = { index, inputJson: '', emitted: false };
                  toolBlocks.set(index, block);
                }
                block.inputJson += delta.partial_json;
              }
              // thinking_delta / signature_delta / citations_delta are ignored.
              continue;
            }
            if (type === 'content_block_stop') {
              const index = typeof obj.index === 'number' ? obj.index : 0;
              const block = toolBlocks.get(index);
              if (block) emitToolBlock(block);
              continue;
            }
            if (type === 'message_delta') {
              const delta = obj.delta && typeof obj.delta === 'object' ? (obj.delta as Record<string, unknown>) : {};
              if (typeof delta.stop_reason === 'string' && delta.stop_reason) stopReason = delta.stop_reason;
              recordUsage(obj.usage);
              continue;
            }
            if (type === 'message_stop') {
              break;
            }
            // ping and unknown event types are ignored for forward compatibility.
            void textSeen;
          }
        } catch (error) {
          const abortErr = control.abortError();
          if (abortErr) throw abortErr;
          throw error;
        }

        if (!sawData) {
          throw createAiError('invalid-response', 'Anthropic stream ended without any data events.', { provider: 'anthropic', status: res.status, requestId });
        }

        // Finalize tool blocks that never received content_block_stop, in index order.
        const orderedBlocks = Array.from(toolBlocks.values()).sort((a, b) => a.index - b.index);
        for (const block of orderedBlocks) emitToolBlock(block);
        if (controller.isClosed()) return;
        const toolCalls: ToolCall[] = orderedBlocks.map((block) => ({
          id: block.id || fallbackToolCallId(block.index, block.name ?? ''),
          name: (block.name ?? '').trim(),
          arguments: normalizeToolArguments(
            !block.inputJson.trim() && block.initialInput && Object.keys(block.initialInput).length > 0
              ? JSON.stringify(block.initialInput)
              : block.inputJson,
          ),
        }));
        const rawUsage: Record<string, unknown> = {};
        if (inputTokens !== undefined) rawUsage.input_tokens = inputTokens;
        if (outputTokens !== undefined) rawUsage.output_tokens = outputTokens;
        if (cacheCreate !== undefined) rawUsage.cache_creation_input_tokens = cacheCreate;
        if (cacheRead !== undefined) rawUsage.cache_read_input_tokens = cacheRead;
        const usage = extractUsage(Object.keys(rawUsage).length ? rawUsage : undefined, request.messages, request.tools, content, toolCalls);
        controller.emit({ type: 'usage', usage });
        controller.succeed({
          content,
          toolCalls,
          finishReason: mapFinishReason(stopReason, toolCalls.length > 0),
          usage,
          model: responseModel ?? model,
          provider: 'anthropic',
          latencyMs: Math.max(0, Date.now() - startedAt),
        });
      } catch (error) {
        controller.fail(error);
      }
    })();

    return controller.streaming;
  },

  async testConnection(
    config: ModelConfig,
    apiKey: string | null,
    callOptions?: { fetchImpl?: typeof fetch; timeoutMs?: number },
  ): Promise<AiTestConnectionResponse> {
    const startedAt = Date.now();
    const secrets = collectSecrets(apiKey);
    const ctx: ErrorContext = { provider: 'anthropic', secrets };
    const caps = anthropicCapabilities(config);
    let control: ReturnType<typeof createCallControl> | null = null;
    try {
      const key = requireAnthropicKey(apiKey);
      const endpoint = assertEndpointAllowed(config.endpoint, 'anthropic');
      const { messagesUrl } = resolveAnthropicMessagesUrl(endpoint);
      const headers = buildAnthropicHeaders(key, config, false);
      const fetchImpl = fetchImplOf(callOptions);
      const version = resolveAnthropicVersion(config);
      control = createCallControl({ timeoutMs: callOptions?.timeoutMs ?? config.timeoutMs, signals: [], provider: 'anthropic' });
      const finishFailure = (error: unknown): AiTestConnectionResponse => {
        const normalized = normalizeAiError(error, ctx);
        return buildFailureTestResponse(config, normalized, Math.max(0, Date.now() - startedAt), caps);
      };
      const probe = {
        model: config.model,
        max_tokens: 1,
        messages: [{ role: 'user', content: 'ping' }],
      };
      let res: Response;
      try {
        res = await fetchImpl(messagesUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(probe),
          signal: control.signal,
          redirect: 'manual',
        });
      } catch (error) {
        return finishFailure(classifyTransportError(error, control, ctx));
      }
      if (isRedirectStatus(res.status)) {
        try {
          await res.body?.cancel();
        } catch {
          /* ignore */
        }
        return finishFailure(createAiError('not-allowed', REDIRECT_ERROR_MESSAGE + ' (HTTP ' + res.status + ')', { provider: 'anthropic', status: res.status }));
      }
      let text = '';
      try {
        text = await res.text();
      } catch (error) {
        return finishFailure(classifyTransportError(error, control, ctx));
      }
      if (!res.ok) {
        return finishFailure(
          classifyHttpError({
            provider: 'anthropic',
            status: res.status,
            statusText: res.statusText,
            headers: res.headers,
            bodyText: text.slice(0, MAX_ERROR_BODY_CHARS),
            secrets,
          }),
        );
      }
      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        return finishFailure(createAiError('invalid-response', 'Anthropic returned a non-JSON response to the 1-token probe.', { provider: 'anthropic' }));
      }
      if (payload && typeof payload === 'object' && ((payload as Record<string, unknown>).type === 'error' || (payload as Record<string, unknown>).error)) {
        return finishFailure(classifyHttpError({ provider: 'anthropic', status: 200, headers: res.headers, bodyText: text.slice(0, MAX_ERROR_BODY_CHARS), secrets }));
      }
      try {
        parseAnthropicMessagePayload(payload);
      } catch (error) {
        return finishFailure(error);
      }
      return {
        ok: true,
        latencyMs: Math.max(0, Date.now() - startedAt),
        provider: 'anthropic',
        model: config.model,
        capabilities: caps,
        message: 'Connection successful: Anthropic Messages API accepted a 1-token probe for model "' + config.model + '" (anthropic-version ' + version + ').',
        testedAt: nowIso(),
        testMode: 'real-http',
      };
    } catch (error) {
      const normalized = normalizeAiError(error, ctx);
      return buildFailureTestResponse(config, normalized, Math.max(0, Date.now() - startedAt), caps);
    } finally {
      control?.cleanup();
    }
  },
};
