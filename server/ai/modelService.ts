/**
 * EasyTex V0.4 — model service (config store + provider invocation).
 *
 * `createModelService(dataDir)` is the single entry point the server routes and
 * the orchestrator should use. It owns the config store, key resolution, context
 * budgeting and the provider adapter registry, and exposes:
 *
 * - config/state:   getState(), getConfigState(), updateConfigs(req),
 *                   setSessionKey(configId, apiKey) / setSessionKeyState(...),
 *                   clearSessionKey(configId) / clearSessionKeyState(...),
 *                   getKeyStatus(configId), getConfigPublic(config), resolveApiKey(config),
 *                   getConfig(configId), getLoadWarning()
 * - active model:   resolveActiveConfig(): ModelConfig | null (null => demo mode),
 *                   getActiveModelInfo(): WritingModelInfo | null,
 *                   getModelInfo(configOrId), getCapabilities(configOrId),
 *                   getProvider(id), listProviders()
 * - calls:          prepareRequest(req) -> {config, request, budget},
 *                   chatWithConfig(req, options?) -> ChatResponse,
 *                   streamWithConfig(req, options?) -> ServiceStreamHandle,
 *                   testConnection(req, options?) -> AiTestConnectionResponse
 *
 * Chat/stream contract details:
 * - `req.configId` selects a specific enabled config; otherwise the active config
 *   is used. Missing/disabled/unknown config or missing key -> AiServiceError
 *   `not-configured` (chat rejects; stream emits a terminal error event).
 * - `req.signal` cancels the call. Timeout comes from `config.timeoutMs` (or the
 *   advanced `options.timeoutMs` override used by tests).
 * - Context budgeting (`prepareChatRequest` in providers/common): when estimated
 *   input tokens exceed the input budget (min(90% of contextWindow, contextWindow
 *   - effective maxTokens)), the OLDEST history turns before the last user
 *   message are dropped in whole groups; system messages, the last user message
 *   and the whole tool loop after it are never truncated. If the protected part
 *   still exceeds the budget, the request is sent unchanged and the provider's
 *   authoritative context-length error (400/413) is classified as `context-length`.
 *   Metadata is surfaced via `options.onBudget(budget)`, `handle.budget` and
 *   `prepareRequest()`; the shared ChatResponse contract is unchanged.
 * - `streamWithConfig` never throws synchronously: every failure is delivered as
 *   a terminal `{type:'error', error}` event and `completed` rejects with the same
 *   AiServiceError. Events always end with exactly one terminal `done` or `error`.
 *   `abort(reason?)` cancels the in-flight provider request and immediately queues
 *   the terminal `cancelled` error event.
 * - testConnection: connection failures (auth/network/timeout/missing key/invalid
 *   ad-hoc config) return `ok: false` with `error`; unknown configId throws
 *   ApiError(404); no config to test throws ApiError(400). Ad-hoc configs and
 *   ad-hoc `apiKey` are used for the single call only, never persisted or echoed.
 */
import type {
  AiConfigState,
  AiConfigUpdateRequest,
  AiErrorInfo,
  AiKeyRequest,
  AiKeyStatus,
  AiProviderPreset,
  AiTestConnectionRequest,
  AiTestConnectionResponse,
  ChatRequest,
  ChatResponse,
  ModelCapabilities,
  ModelConfig,
  ModelConfigPublic,
  ModelProvider,
  ModelProviderId,
  StreamingResponse,
  WritingModelInfo,
} from '../../shared/aiContracts';
import { ApiError } from '../paths';
import {
  configKeyEnvName,
  createDefaultModelConfig,
  createModelConfigStore,
  modelConfigRequiresKey,
  normalizeModelConfig,
  type ModelConfigStore,
  type ResolvedApiKey,
} from './modelConfig';
import {
  getProvider as getProviderFromRegistry,
  isModelProviderId,
  listProviders as listProvidersFromRegistry,
  providerRequiresKey,
} from './providers';
import {
  AiServiceError,
  budgetChatRequest,
  collectSecrets,
  createAiError,
  createFailedStream,
  isAiServiceError,
  isHeaderSafeApiKey,
  normalizeAiError,
  redactSecrets,
  type ContextBudgetMetadata,
  type ErrorContext,
} from './providers/common';

export interface ModelCallOptions {
  fetchImpl?: typeof fetch;
  /** Advanced/testing override for the configured timeout (ms). */
  timeoutMs?: number;
  /** Called once before the provider call with the context-budget metadata. */
  onBudget?: (budget: ContextBudgetMetadata) => void;
}

export interface ServiceStreamHandle extends StreamingResponse {
  readonly configId: string;
  readonly provider: ModelProviderId;
  readonly model: string;
  readonly budget: ContextBudgetMetadata;
}

export interface PreparedServiceRequest {
  config: ModelConfig;
  request: ChatRequest;
  budget: ContextBudgetMetadata;
}

export interface ModelTestConnectionOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface ModelService {
  readonly dataDir: string;
  readonly store: ModelConfigStore;
  readonly configFile: string;
  /* config & keys */
  getState(): AiConfigState;
  getConfigState(): AiConfigState;
  updateConfigs(req: AiConfigUpdateRequest): AiConfigState;
  /** Set an in-memory session key; returns the key status. Accepts (configId, apiKey) or AiKeyRequest. */
  setSessionKey(configId: string | AiKeyRequest, apiKey?: string): AiKeyStatus;
  /** Convenience for POST /api/ai/keys: set the key and return the full public state. */
  setSessionKeyState(configId: string | AiKeyRequest, apiKey?: string): AiConfigState;
  clearSessionKey(configId: string): AiKeyStatus;
  /** Convenience for DELETE /api/ai/keys/:id: clear the key and return the full public state. */
  clearSessionKeyState(configId: string): AiConfigState;
  getKeyStatus(configId: string): AiKeyStatus;
  resolveApiKey(config: ModelConfig): ResolvedApiKey;
  getConfigPublic(config: ModelConfig): ModelConfigPublic;
  getConfig(configId: string): ModelConfig | null;
  getLoadWarning(): string | null;
  /* active model & capabilities */
  /** Active config, or null when no configs exist / activeConfigId is null / active config is disabled. */
  resolveActiveConfig(): ModelConfig | null;
  /** {provider, model, isTest, simulated} for the active config, or null in demo mode. */
  getActiveModelInfo(): WritingModelInfo | null;
  getModelInfo(configOrId?: ModelConfig | string | null): WritingModelInfo | null;
  getCapabilities(configOrId?: ModelConfig | string | null): ModelCapabilities;
  getProvider(id: ModelProviderId | string): ModelProvider;
  listProviders(): AiProviderPreset[];
  /* calls */
  prepareRequest(request: ChatRequest, configOverride?: ModelConfig): PreparedServiceRequest;
  chatWithConfig(request: ChatRequest, options?: ModelCallOptions): Promise<ChatResponse>;
  streamWithConfig(request: ChatRequest, options?: ModelCallOptions): ServiceStreamHandle;
  testConnection(request: AiTestConnectionRequest, options?: ModelTestConnectionOptions): Promise<AiTestConnectionResponse>;
}

export interface ModelServiceOptions {
  dataDir: string;
  /** Environment used for key resolution. Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  /** Seed one active `eastex-test` config on a fresh dataDir. Default false (empty => demo mode). */
  seedDefaultTestConfig?: boolean;
  /** Default fetch implementation for all calls (tests may inject). */
  fetchImpl?: typeof fetch;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isTestProviderId(provider: ModelProviderId | 'eastex-demo' | 'none'): boolean {
  return provider === 'eastex-test';
}

function writingModelInfo(config: ModelConfig): WritingModelInfo {
  const isTest = config.provider === 'eastex-test';
  return { provider: config.provider, model: config.model, isTest, simulated: isTest };
}

function missingKeyMessage(config: ModelConfig): string {
  const label = config.provider === 'anthropic' ? 'Anthropic' : config.provider === 'local-openai' ? 'local OpenAI-compatible' : 'OpenAI-compatible';
  const providerEnv = config.provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY';
  return (
    'No API key is configured for ' + label + ' config "' + config.name + '" (' + config.id + '). ' +
    'Add a session key in Settings → AI, or set an allowed environment variable (' + providerEnv + ', EASYTEX_AI_API_KEY or ' + configKeyEnvName(config.id) + ').'
  );
}

function emptyBudget(request: ChatRequest, provider: ModelProviderId = 'openai-compatible'): ContextBudgetMetadata {
  return {
    provider,
    model: typeof request?.model === 'string' ? request.model : '',
    contextWindow: 0,
    requestedMaxTokens: typeof request?.maxTokens === 'number' ? request.maxTokens : 0,
    effectiveMaxTokens: 0,
    inputBudgetTokens: 0,
    estimatedInputTokensBefore: 0,
    estimatedInputTokens: 0,
    droppedMessages: 0,
    droppedMessageIndices: [],
    truncated: false,
    overBudget: false,
    notes: ['No model config resolved; context budget was not computed.'],
  };
}

function combineSignals(...signals: Array<AbortSignal | null | undefined>): AbortSignal | undefined {
  const list = signals.filter((s): s is AbortSignal => Boolean(s));
  if (list.length === 0) return undefined;
  if (list.length === 1) return list[0];
  const controller = new AbortController();
  for (const signal of list) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      break;
    }
    signal.addEventListener('abort', () => {
      if (!controller.signal.aborted) controller.abort(signal.reason);
    }, { once: true });
  }
  return controller.signal;
}

function testModeFor(provider: ModelProviderId): 'real-http' | 'test-provider' {
  return provider === 'eastex-test' ? 'test-provider' : 'real-http';
}

function buildTestFailure(
  provider: ModelProviderId,
  model: string,
  error: AiErrorInfo,
  latencyMs: number,
  testedAt: string,
  capabilities?: ModelCapabilities,
): AiTestConnectionResponse {
  return {
    ok: false,
    latencyMs: Math.max(0, latencyMs),
    provider,
    model,
    ...(capabilities ? { capabilities } : {}),
    message: error.message,
    error,
    testedAt,
    testMode: testModeFor(provider),
  };
}

function keyStatusOf(configId: string, resolved: ResolvedApiKey): AiKeyStatus {
  return { configId, configured: resolved.apiKey !== null, source: resolved.source, label: resolved.label };
}

export function createModelService(dataDirOrOptions: string | ModelServiceOptions): ModelService {
  const options: ModelServiceOptions = typeof dataDirOrOptions === 'string' ? { dataDir: dataDirOrOptions } : dataDirOrOptions;
  if (!options || typeof options.dataDir !== 'string' || !options.dataDir.trim()) {
    throw new Error('createModelService requires a dataDir.');
  }
  const store = createModelConfigStore({
    dataDir: options.dataDir,
    ...(options.env ? { env: options.env } : {}),
    seedDefaultTestConfig: options.seedDefaultTestConfig === true,
  });
  const dataDir = store.dataDir;
  const defaultFetchImpl = options.fetchImpl;

  const getState = (): AiConfigState => store.getState();

  const setSessionKey = (configIdOrRequest: string | AiKeyRequest, apiKey?: string): AiKeyStatus => {
    if (configIdOrRequest && typeof configIdOrRequest === 'object') {
      return store.setSessionKey(String(configIdOrRequest.configId ?? ''), String(configIdOrRequest.apiKey ?? ''));
    }
    return store.setSessionKey(String(configIdOrRequest ?? ''), apiKey ?? '');
  };

  const clearSessionKey = (configId: string): AiKeyStatus => store.clearSessionKey(String(configId ?? ''));

  const getConfig = (configId: string): ModelConfig | null => store.getConfig(configId);

  const resolveActiveConfig = (): ModelConfig | null => store.getActiveConfig();

  const getModelInfo = (configOrId?: ModelConfig | string | null): WritingModelInfo | null => {
    if (configOrId && typeof configOrId === 'object') return writingModelInfo(configOrId);
    if (typeof configOrId === 'string') {
      const config = store.getConfig(configOrId);
      return config ? writingModelInfo(config) : null;
    }
    const active = store.getActiveConfig();
    return active ? writingModelInfo(active) : null;
  };

  const getActiveModelInfo = (): WritingModelInfo | null => {
    const active = store.getActiveConfig();
    return active ? writingModelInfo(active) : null;
  };

  const resolveConfig = (configId?: string): ModelConfig => {
    if (configId !== undefined && configId !== null && configId !== '') {
      const config = store.getConfig(String(configId));
      if (!config) throw createAiError('not-configured', 'Unknown model config "' + String(configId) + '".', { retryable: false });
      if (!config.enabled) {
        throw createAiError('not-configured', 'Model config "' + config.name + '" (' + config.id + ') is disabled.', { provider: config.provider, retryable: false });
      }
      return config;
    }
    const active = store.getActiveConfig();
    if (!active) {
      throw createAiError('not-configured', 'No active AI model is configured. Configure and enable a model in Settings → AI, or use demo mode.', { retryable: false });
    }
    return active;
  };

  const prepareRequest = (request: ChatRequest, configOverride?: ModelConfig): PreparedServiceRequest => {
    if (!request || typeof request !== 'object') {
      throw createAiError('bad-request', 'Chat request must be an object.', { retryable: false });
    }
    const config = configOverride ?? resolveConfig(request.configId);
    const prepared = budgetChatRequest(config, request);
    return { config, request: prepared.request, budget: prepared.budget };
  };

  const getProvider = (id: ModelProviderId | string): ModelProvider => getProviderFromRegistry(String(id));

  const getCapabilities = (configOrId?: ModelConfig | string | null): ModelCapabilities => {
    let config: ModelConfig | null;
    if (configOrId && typeof configOrId === 'object') config = configOrId;
    else if (typeof configOrId === 'string') {
      config = store.getConfig(configOrId);
      if (!config) throw createAiError('not-configured', 'Unknown model config "' + configOrId + '".', { retryable: false });
    } else {
      config = store.getActiveConfig();
      if (!config) throw createAiError('not-configured', 'No active AI model is configured.', { retryable: false });
    }
    return getProviderFromRegistry(config.provider).capabilities(config);
  };

  const callOptionsFor = (callOptions?: ModelCallOptions): { fetchImpl?: typeof fetch; timeoutMs?: number } => {
    const out: { fetchImpl?: typeof fetch; timeoutMs?: number } = {};
    const fetchImpl = callOptions?.fetchImpl ?? defaultFetchImpl;
    if (fetchImpl) out.fetchImpl = fetchImpl;
    if (typeof callOptions?.timeoutMs === 'number' && Number.isFinite(callOptions.timeoutMs) && callOptions.timeoutMs > 0) out.timeoutMs = Math.floor(callOptions.timeoutMs);
    return out;
  };

  async function chatWithConfig(request: ChatRequest, callOptions?: ModelCallOptions): Promise<ChatResponse> {
    let config: ModelConfig | null = null;
    let secrets: string[] = [];
    const requestId = request && typeof request === 'object' ? request.requestId : undefined;
    try {
      const prepared = prepareRequest(request);
      config = prepared.config;
      if (callOptions?.onBudget) callOptions.onBudget(prepared.budget);
      const resolved = store.resolveApiKey(config);
      secrets = collectSecrets(resolved.apiKey);
      if (providerRequiresKey(config.provider) && !resolved.apiKey) {
        throw createAiError('not-configured', missingKeyMessage(config), { provider: config.provider, retryable: false });
      }
      const provider = getProviderFromRegistry(config.provider);
      const response = await provider.chat(config, prepared.request, resolved.apiKey, callOptionsFor(callOptions));
      return response;
    } catch (error) {
      throw normalizeAiError(error, { ...(config ? { provider: config.provider } : {}), ...(requestId ? { requestId } : {}), secrets });
    }
  }

  function streamWithConfig(request: ChatRequest, callOptions?: ModelCallOptions): ServiceStreamHandle {
    let config: ModelConfig | null = null;
    let budget: ContextBudgetMetadata = emptyBudget(request);
    let secrets: string[] = [];
    const requestId = request && typeof request === 'object' ? request.requestId : undefined;
    try {
      const prepared = prepareRequest(request);
      config = prepared.config;
      budget = prepared.budget;
      if (callOptions?.onBudget) callOptions.onBudget(prepared.budget);
      const resolved = store.resolveApiKey(config);
      secrets = collectSecrets(resolved.apiKey);
      if (providerRequiresKey(config.provider) && !resolved.apiKey) {
        throw createAiError('not-configured', missingKeyMessage(config), { provider: config.provider, retryable: false });
      }
      const provider = getProviderFromRegistry(config.provider);
      const controller = new AbortController();
      const combined = combineSignals(prepared.request.signal, controller.signal);
      const providerRequest: ChatRequest = combined ? { ...prepared.request, signal: combined } : prepared.request;
      const providerHandle = provider.stream(config, providerRequest, resolved.apiKey, callOptionsFor(callOptions));
      const resolvedConfig = config;
      const abort = (reason?: string): void => {
        try {
          controller.abort(reason);
        } catch {
          /* ignore */
        }
        try {
          providerHandle.abort(reason);
        } catch {
          /* ignore */
        }
      };
      const completed = providerHandle.completed.catch((error: unknown) => {
        throw normalizeAiError(error, { provider: resolvedConfig.provider, ...(requestId ? { requestId } : {}), secrets });
      });
      completed.catch(() => undefined);
      return {
        events: providerHandle.events,
        abort,
        completed,
        configId: resolvedConfig.id,
        provider: resolvedConfig.provider,
        model: providerRequest.model ?? resolvedConfig.model,
        budget,
      };
    } catch (error) {
      const normalized = normalizeAiError(error, { ...(config ? { provider: config.provider } : {}), ...(requestId ? { requestId } : {}), secrets });
      const failed = createFailedStream(normalized);
      return {
        events: failed.events,
        abort: () => undefined,
        completed: failed.completed,
        configId: config?.id ?? (typeof request?.configId === 'string' ? request.configId : ''),
        provider: config?.provider ?? budget.provider,
        model: request?.model ?? config?.model ?? '',
        budget,
      };
    }
  }

  async function testConnection(request: AiTestConnectionRequest, callOptions?: ModelTestConnectionOptions): Promise<AiTestConnectionResponse> {
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      throw new ApiError(400, 'invalid-test-request', 'Test connection body must be an object.');
    }
    const testedAt = new Date().toISOString();
    let existing: ModelConfig | null = null;
    const hasConfigId = typeof request.configId === 'string' && request.configId.trim() !== '';
    if (hasConfigId) {
      existing = store.getConfig(request.configId as string);
      if (!existing) throw new ApiError(404, 'unknown-config', 'Unknown model config id.');
    }
    const hasAdHocConfig = request.config !== undefined && request.config !== null;
    if (!hasAdHocConfig && !existing) {
      existing = store.getActiveConfig();
      if (!existing) throw new ApiError(400, 'no-config', 'No model config is available to test. Provide a configId or an ad-hoc config.');
    }

    const fetchImpl = callOptions?.fetchImpl ?? defaultFetchImpl;
    const timeoutMs = typeof callOptions?.timeoutMs === 'number' && Number.isFinite(callOptions.timeoutMs) && callOptions.timeoutMs > 0 ? Math.floor(callOptions.timeoutMs) : undefined;
    const providerOptions: { fetchImpl?: typeof fetch; timeoutMs?: number } = {};
    if (fetchImpl) providerOptions.fetchImpl = fetchImpl;
    if (timeoutMs !== undefined) providerOptions.timeoutMs = timeoutMs;

    let config: ModelConfig;
    let adHoc = false;
    let providerForError: ModelProviderId = existing?.provider ?? 'openai-compatible';
    let modelForError = existing?.model ?? '';
    if (hasAdHocConfig) {
      adHoc = true;
      const rawCfg = request.config as unknown;
      if (!isPlainObject(rawCfg)) {
        const info: AiErrorInfo = { code: 'bad-request', message: 'Ad-hoc config must be an object.', retryable: false, provider: providerForError };
        return buildTestFailure(providerForError, modelForError, info, 0, testedAt);
      }
      if (isModelProviderId(rawCfg.provider)) providerForError = rawCfg.provider;
      if (typeof rawCfg.model === 'string') modelForError = rawCfg.model.trim();
      try {
        if (rawCfg.provider !== undefined && !isModelProviderId(rawCfg.provider)) {
          throw new ApiError(400, 'invalid-model-config', 'Unknown provider ' + JSON.stringify(rawCfg.provider) + '.');
        }
        const provider = providerForError;
        const baseExisting =
          existing && existing.provider === provider
            ? existing
            : createDefaultModelConfig(provider, { id: existing?.id ?? 'adhoc-check', ...(existing ? { createdAt: existing.createdAt } : {}) }, testedAt);
        const merged: Record<string, unknown> = { ...baseExisting, ...rawCfg, id: rawCfg.id ?? baseExisting.id };
        config = normalizeModelConfig(merged, { existing: baseExisting, now: testedAt, where: 'Ad-hoc config' });
        providerForError = config.provider;
        modelForError = config.model;
      } catch (error) {
        const info: AiErrorInfo = isAiServiceError(error)
          ? error.info
          : { code: 'bad-request', message: error instanceof Error ? error.message : 'Invalid ad-hoc config.', retryable: false, provider: providerForError };
        return buildTestFailure(providerForError, modelForError, info, 0, testedAt);
      }
    } else {
      config = existing as ModelConfig;
      providerForError = config.provider;
      modelForError = config.model;
    }

    const provider = getProviderFromRegistry(config.provider);
    const capabilities = provider.capabilities(config);
    const startedAt = Date.now();
    const resolved = store.resolveApiKey(config);
    let apiKey = resolved.apiKey;
    if (typeof request.apiKey === 'string') {
      const adHocKey = request.apiKey.trim();
      if (adHocKey) {
        if (!isHeaderSafeApiKey(adHocKey)) {
          const info: AiErrorInfo = {
            code: 'bad-request',
            message: 'The ad-hoc API key contains invalid characters and was not sent.',
            retryable: false,
            provider: config.provider,
          };
          return buildTestFailure(config.provider, config.model, info, 0, testedAt, capabilities);
        }
        apiKey = adHocKey;
      }
    } else if (request.apiKey !== undefined && request.apiKey !== null) {
      const info: AiErrorInfo = { code: 'bad-request', message: 'apiKey must be a string.', retryable: false, provider: config.provider };
      return buildTestFailure(config.provider, config.model, info, 0, testedAt, capabilities);
    }
    const secrets = collectSecrets(apiKey);
    if (modelConfigRequiresKey(config) && !apiKey) {
      const info: AiErrorInfo = {
        code: 'not-configured',
        message: missingKeyMessage(config),
        retryable: false,
        provider: config.provider,
      };
      return buildTestFailure(config.provider, config.model, info, 0, testedAt, capabilities);
    }
    try {
      const rawResponse = await provider.testConnection(config, apiKey, providerOptions);
      const safeMessage = redactSecrets(String(rawResponse.message ?? ''), secrets);
      const safeError = rawResponse.error
        ? { ...rawResponse.error, message: redactSecrets(String(rawResponse.error.message ?? ''), secrets), ...(config.provider ? { provider: rawResponse.error.provider ?? config.provider } : {}) }
        : undefined;
      const response: AiTestConnectionResponse = {
        ok: rawResponse.ok === true,
        latencyMs: Math.max(0, Number.isFinite(rawResponse.latencyMs) ? rawResponse.latencyMs : Date.now() - startedAt),
        provider: rawResponse.provider ?? config.provider,
        model: rawResponse.model ?? config.model,
        ...(rawResponse.capabilities ?? capabilities ? { capabilities: rawResponse.capabilities ?? capabilities } : {}),
        message: safeMessage,
        ...(safeError ? { error: safeError } : {}),
        testedAt: rawResponse.testedAt ?? testedAt,
        testMode: rawResponse.testMode === 'test-provider' ? 'test-provider' : testModeFor(config.provider),
      };
      return response;
    } catch (error) {
      const normalized = normalizeAiError(error, { provider: config.provider, secrets });
      return buildTestFailure(config.provider, config.model, normalized.info, Date.now() - startedAt, testedAt, capabilities);
    }
  }

  return {
    dataDir,
    store,
    configFile: store.configFile,
    getState,
    getConfigState: getState,
    updateConfigs: (req) => store.updateConfigs(req),
    setSessionKey,
    setSessionKeyState: (configIdOrRequest, apiKey) => {
      setSessionKey(configIdOrRequest, apiKey);
      return getState();
    },
    clearSessionKey,
    clearSessionKeyState: (configId) => {
      clearSessionKey(configId);
      return getState();
    },
    getKeyStatus: (configId) => store.getKeyStatus(String(configId ?? '')),
    resolveApiKey: (config) => store.resolveApiKey(config),
    getConfigPublic: (config) => store.getConfigPublic(config),
    getConfig,
    getLoadWarning: () => store.getLoadWarning(),
    resolveActiveConfig,
    getActiveModelInfo,
    getModelInfo,
    getCapabilities,
    getProvider,
    listProviders: () => listProvidersFromRegistry(),
    prepareRequest,
    chatWithConfig,
    streamWithConfig,
    testConnection,
  };
}

/* Re-exports for a single model-layer import surface. */
export {
  AiServiceError,
  budgetChatRequest,
  collectSecrets,
  createAiError,
  isAiServiceError,
  normalizeAiError,
  redactSecrets,
  type ContextBudgetMetadata,
  type ErrorContext,
} from './providers/common';
export {
  createModelConfigStore,
  createDefaultModelConfig,
  createSeedTestConfig,
  resolveApiKeyForConfig,
  isAllowedApiKeyEnvName,
  configKeyEnvName,
  modelConfigRequiresKey,
  type ModelConfigStore,
  type ResolvedApiKey,
} from './modelConfig';
export {
  getProvider,
  listProviders,
  isModelProviderId,
  providerRequiresKey,
  TEST_PROVIDER_ID,
  TEST_SCENARIOS,
  testScenarioMarker,
  withTestScenario,
  extractTestScenario,
  isTestScenario,
  listTestScenarios,
} from './providers';
