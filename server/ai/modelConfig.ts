/**
 * EasyTex V0.4 — model configuration store and secure API-key resolution.
 *
 * Persistence: `<dataDir>/ai/config.json` stores ONLY `ModelConfig` fields plus
 * `activeConfigId`/`version`/`updatedAt`. API keys are NEVER written to disk:
 * - session keys live only in this process's memory (`setSessionKey`),
 * - environment keys are read on demand from the process env or an injected env
 *   object (tests),
 * - `getConfigPublic()` / `getState()` only report `apiKeyConfigured`,
 *   `apiKeySource` and a human label.
 *
 * Key resolution order (first usable value wins):
 *   1. session-memory key set via setSessionKey(configId, apiKey)
 *   2. config.apiKeyEnv — ONLY if it matches the allowlist regex
 *      /^(EASYTEX_AI_[A-Z0-9_]+|OPENAI_API_KEY|ANTHROPIC_API_KEY|DEEPSEEK_API_KEY)$/
 *      (arbitrary env names are ignored, preventing env exfiltration);
 *   3. EASYTEX_AI_<CONFIGID>_API_KEY (config id upper-cased, non-alphanumerics -> _);
 *   4. EASYTEX_AI_API_KEY (global EasyTex key);
 *   5. provider-specific: OPENAI_API_KEY for openai-compatible (plus
 *      DEEPSEEK_API_KEY when the endpoint host contains deepseek),
 *      ANTHROPIC_API_KEY for anthropic. local-openai / eastex-test never
 *      auto-read OPENAI_API_KEY / ANTHROPIC_API_KEY, and eastex-test never
 *      uses a key at all.
 * Unsafe values (whitespace/control characters) are never sent; env values that
 * are not header-safe are ignored.
 *
 * Config validation (server-authoritative):
 * - id /^[a-z0-9][a-z0-9_-]{1,40}$/i, unique across the list; missing ids are
 *   generated as `cfg-<8 hex>`;
 * - temperature 0..2, maxTokens 64..32000 (integer), contextWindow 1024..1000000
 *   (integer), timeoutMs 3000..180000 (integer);
 * - provider must be one of the four ModelProviderIds;
 * - endpoint: https:// required for remote hosts, http:// only for 127.0.0.1 /
 *   localhost / [::1]; credentials/query/fragment rejected; trailing slash stripped;
 * - apiKeyEnv is kept only when it matches the allowlist (otherwise ignored);
 * - isLocal is forced true for local-openai / eastex-test / loopback endpoints;
 * - createdAt/updatedAt are server-controlled; unknown fields (including any
 *   `apiKey`, `apiKeyConfigured`, ...) are stripped and never persisted;
 * - updateConfigs preserves session keys for kept config ids and clears keys for
 *   removed configs; it is atomic (file written before memory state commits).
 *
 * A fresh dataDir is EMPTY (activeConfigId null, demoMode true) unless
 * `seedDefaultTestConfig: true` is passed; in that case one active config with
 * id `eastex-test` is seeded.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AiConfigState,
  AiConfigUpdateRequest,
  AiKeyStatus,
  ApiKeySource,
  ModelConfig,
  ModelConfigPublic,
  ModelProviderId,
} from '../../shared/aiContracts';
import { ApiError } from '../paths';
import {
  getProviderPreset,
  isModelProviderId,
  listProviders,
  providerDefaultConfig,
  providerIsLocal,
  providerRequiresKey,
} from './providers';
import { AiServiceError, isHeaderSafeApiKey, isLoopbackEndpoint, normalizeEndpoint, redactSecrets } from './providers/common';

export const AI_CONFIG_DIR_NAME = 'ai';
export const AI_CONFIG_FILE_NAME = 'config.json';
export const AI_CONFIG_VERSION = 1;
export const MAX_MODEL_CONFIGS = 32;
export const SEED_TEST_CONFIG_ID = 'eastex-test';

/** Config id rule (from the V0.4 lead contract). */
export const MODEL_CONFIG_ID_RE = /^[a-z0-9][a-z0-9_-]{1,40}$/i;
/** Allowed `config.apiKeyEnv` names only; any other env name is ignored. */
export const ALLOWED_API_KEY_ENV_RE = /^(EASYTEX_AI_[A-Z0-9_]+|OPENAI_API_KEY|ANTHROPIC_API_KEY|DEEPSEEK_API_KEY)$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const API_VERSION_RE = /^[0-9A-Za-z._-]{1,32}$/;

export const CONFIG_LIMITS = Object.freeze({
  temperature: Object.freeze({ min: 0, max: 2 }),
  maxTokens: Object.freeze({ min: 64, max: 32000 }),
  contextWindow: Object.freeze({ min: 1024, max: 1000000 }),
  timeoutMs: Object.freeze({ min: 3000, max: 180000 }),
  nameMax: 80,
  modelMax: 200,
  endpointMax: 500,
  apiKeyMax: 4096,
});

export interface ResolvedApiKey {
  apiKey: string | null;
  source: ApiKeySource;
  /** Human hint safe for UI/logs, e.g. '会话内存' or '环境变量 OPENAI_API_KEY'. Never contains the key. */
  label: string;
  /** Environment variable name that supplied the key, when source === 'env'. */
  envName?: string;
}

export interface ModelConfigStoreOptions {
  dataDir: string;
  /** Environment to read keys from. Defaults to process.env (live object). */
  env?: NodeJS.ProcessEnv;
  /** Seed one active `eastex-test` config on a fresh dataDir. Default false (demo mode). */
  seedDefaultTestConfig?: boolean;
}

export interface ModelConfigStore {
  readonly dataDir: string;
  readonly configFile: string;
  getState(): AiConfigState;
  getRawConfigs(): ModelConfig[];
  getConfig(configId: string): ModelConfig | null;
  getActiveConfigId(): string | null;
  /** Active config, or null when none is set or the active config is disabled. */
  getActiveConfig(): ModelConfig | null;
  updateConfigs(request: AiConfigUpdateRequest): AiConfigState;
  setSessionKey(configId: string, apiKey: string): AiKeyStatus;
  clearSessionKey(configId: string): AiKeyStatus;
  getKeyStatus(configId: string): AiKeyStatus;
  resolveApiKey(config: ModelConfig): ResolvedApiKey;
  getConfigPublic(config: ModelConfig): ModelConfigPublic;
  /** Re-read <dataDir>/ai/config.json from disk; session keys for removed ids are dropped. */
  reload(): void;
  /** Last load problem, if any (message only; never contains secrets). */
  getLoadWarning(): string | null;
}

export function aiConfigPath(dataDir: string): string {
  return path.join(path.resolve(dataDir), AI_CONFIG_DIR_NAME, AI_CONFIG_FILE_NAME);
}

/** True when the name is on the env allowlist accepted from config.apiKeyEnv. */
export function isAllowedApiKeyEnvName(name: unknown): name is string {
  return typeof name === 'string' && ALLOWED_API_KEY_ENV_RE.test(name.trim());
}

/** `EASYTEX_AI_<CONFIGID>_API_KEY` with the config id upper-cased and non-alphanumerics -> `_`. */
export function configKeyEnvName(configId: string): string {
  const normalized = String(configId ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return 'EASYTEX_AI_' + (normalized || 'CONFIG') + '_API_KEY';
}

function isDeepSeekEndpoint(endpoint: string): boolean {
  try {
    return /(^|\.)deepseek\./i.test(new URL(endpoint).hostname);
  } catch {
    return false;
  }
}

/**
 * Resolve the API key for a config (pure; no persistence). Exported for tests and
 * for callers that hold their own config object. `sessionKey` is this process's
 * in-memory key for the config (if any). Never logs or exposes the key in labels.
 */
export function resolveApiKeyForConfig(
  config: Pick<ModelConfig, 'id' | 'provider' | 'endpoint' | 'apiKeyEnv' | 'isLocal'>,
  options: { sessionKey?: string | null; env?: NodeJS.ProcessEnv } = {},
): ResolvedApiKey {
  const env = options.env ?? process.env;
  const provider = config.provider;
  if (provider === 'eastex-test') {
    return { apiKey: null, source: 'none', label: '无需密钥（测试提供方）' };
  }
  const localish = provider === 'local-openai' || providerIsLocal(provider) || Boolean(config.isLocal) || isLoopbackEndpoint(config.endpoint);
  const noneLabel = localish ? '无需密钥（本地模型）' : '未配置';
  const session = typeof options.sessionKey === 'string' ? options.sessionKey.trim() : '';
  if (session && isHeaderSafeApiKey(session)) {
    return { apiKey: session, source: 'session', label: '会话内存' };
  }
  const candidates: Array<{ name: string; label: string }> = [];
  const configuredEnv = typeof config.apiKeyEnv === 'string' ? config.apiKeyEnv.trim() : '';
  if (configuredEnv && isAllowedApiKeyEnvName(configuredEnv)) {
    candidates.push({ name: configuredEnv, label: '环境变量 ' + configuredEnv });
  }
  const perConfig = configKeyEnvName(config.id);
  if (!candidates.some((c) => c.name === perConfig)) candidates.push({ name: perConfig, label: '环境变量 ' + perConfig });
  if (!candidates.some((c) => c.name === 'EASYTEX_AI_API_KEY')) {
    candidates.push({ name: 'EASYTEX_AI_API_KEY', label: '环境变量 EASYTEX_AI_API_KEY' });
  }
  if (provider === 'anthropic') {
    if (!candidates.some((c) => c.name === 'ANTHROPIC_API_KEY')) candidates.push({ name: 'ANTHROPIC_API_KEY', label: '环境变量 ANTHROPIC_API_KEY' });
  } else if (provider === 'openai-compatible') {
    if (!candidates.some((c) => c.name === 'OPENAI_API_KEY')) candidates.push({ name: 'OPENAI_API_KEY', label: '环境变量 OPENAI_API_KEY' });
    if (isDeepSeekEndpoint(config.endpoint) && !candidates.some((c) => c.name === 'DEEPSEEK_API_KEY')) {
      candidates.push({ name: 'DEEPSEEK_API_KEY', label: '环境变量 DEEPSEEK_API_KEY' });
    }
  }
  for (const candidate of candidates) {
    const raw = env[candidate.name];
    if (typeof raw !== 'string') continue;
    const value = raw.trim();
    if (!value) continue;
    if (!isHeaderSafeApiKey(value)) continue;
    return { apiKey: value, source: 'env', label: candidate.label, envName: candidate.name };
  }
  return { apiKey: null, source: 'none', label: noneLabel };
}

export function redactConfigForLog(config: ModelConfig): Record<string, unknown> {
  // Config never contains a key; this helper exists for callers that want a log-safe view.
  return { ...config };
}

/* ========================================================================== */
/* Config normalization/validation                                            */
/* ========================================================================== */

function failConfig(message: string): never {
  throw new ApiError(400, 'invalid-model-config', message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function newConfigId(used: Set<string>): string {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const id = 'cfg-' + crypto.randomBytes(4).toString('hex');
    if (!used.has(id)) return id;
  }
  return 'cfg-' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex');
}

function isLoopbackOrLocal(provider: ModelProviderId, endpoint: string, rawIsLocal: unknown): boolean {
  if (provider === 'local-openai' || provider === 'eastex-test') return true;
  if (providerIsLocal(provider)) return true;
  if (rawIsLocal === true) return true;
  return isLoopbackEndpoint(endpoint);
}

export interface NormalizeConfigOptions {
  /** Existing config with the same id (preserves createdAt, name, and missing fields). */
  existing?: ModelConfig;
  /** Timestamp for createdAt (new) / updatedAt (always). Defaults to now. */
  now?: string;
  /** Used to avoid generated-id collisions. */
  usedIds?: Set<string>;
  /** Label used in error messages (e.g. `Config at index 2`). */
  where?: string;
}

/**
 * Validate + normalize one ModelConfig. Throws ApiError(400, 'invalid-model-config')
 * on invalid fields. Unknown fields are dropped, so a client-supplied `apiKey`
 * can never be persisted or echoed.
 */
export function normalizeModelConfig(raw: unknown, options: NormalizeConfigOptions = {}): ModelConfig {
  const where = options.where ?? 'Model config';
  const now = options.now ?? new Date().toISOString();
  if (!isPlainObject(raw)) failConfig(where + ' must be an object.');
  const existing = options.existing;
  const input = raw as Record<string, unknown>;

  const providerRaw = input.provider !== undefined ? input.provider : existing?.provider;
  if (typeof providerRaw !== 'string' || !isModelProviderId(providerRaw)) {
    failConfig(where + ' has an unknown provider ' + JSON.stringify(providerRaw ?? null) + '. Supported providers: openai-compatible, anthropic, local-openai, eastex-test.');
  }
  const provider: ModelProviderId = providerRaw;
  const defaults = providerDefaultConfig(provider);
  const preset = getProviderPreset(provider);

  // id
  let id: string;
  if (input.id === undefined || input.id === null || input.id === '') {
    if (existing) id = existing.id;
    else id = newConfigId(options.usedIds ?? new Set<string>());
  } else if (typeof input.id === 'string' && MODEL_CONFIG_ID_RE.test(input.id)) {
    id = input.id;
  } else {
    failConfig(where + ' id must match /^[a-z0-9][a-z0-9_-]{1,40}$/i.');
  }
  if (existing && existing.id !== id) {
    // A supplied id that differs from the matched existing config is validated above and treated as new.
  }
  const label = where + (id ? ' (' + id + ')' : '');

  // endpoint
  let endpoint: string;
  const endpointRaw = input.endpoint !== undefined ? input.endpoint : existing?.endpoint ?? defaults.endpoint;
  if (typeof endpointRaw !== 'string' || !endpointRaw.trim()) {
    failConfig(label + ' endpoint must be a non-empty string.');
  }
  try {
    endpoint = normalizeEndpoint(endpointRaw, { provider });
  } catch (error) {
    if (error instanceof AiServiceError) failConfig(label + ' endpoint is invalid: ' + error.info.message);
    throw error;
  }

  // model
  const modelRaw = input.model !== undefined ? input.model : existing?.model ?? defaults.model;
  if (typeof modelRaw !== 'string' || !modelRaw.trim()) failConfig(label + ' model must be a non-empty string.');
  const model = modelRaw.trim();
  if (model.length > CONFIG_LIMITS.modelMax) failConfig(label + ' model must be at most ' + CONFIG_LIMITS.modelMax + ' characters.');
  if (/[\x00-\x1f\x7f]/.test(model)) failConfig(label + ' model contains control characters.');

  // name
  const nameRaw = input.name !== undefined ? input.name : existing?.name ?? (preset.label + ' / ' + model);
  if (typeof nameRaw !== 'string' || !nameRaw.trim()) failConfig(label + ' name must be a non-empty string.');
  const name = nameRaw.trim();
  if (name.length > CONFIG_LIMITS.nameMax) failConfig(label + ' name must be at most ' + CONFIG_LIMITS.nameMax + ' characters.');
  if (/[\x00-\x1f\x7f]/.test(name)) failConfig(label + ' name contains control characters.');

  const numberField = (key: 'temperature' | 'maxTokens' | 'contextWindow' | 'timeoutMs', integer: boolean): number => {
    const limits = CONFIG_LIMITS[key];
    const fallback = existing ? existing[key] : defaults[key];
    const value = input[key] !== undefined ? input[key] : fallback;
    if (typeof value !== 'number' || !Number.isFinite(value)) failConfig(label + ' ' + key + ' must be a finite number.');
    if (value < limits.min || value > limits.max) failConfig(label + ' ' + key + ' must be between ' + limits.min + ' and ' + limits.max + '.');
    if (integer && !Number.isInteger(value)) failConfig(label + ' ' + key + ' must be an integer.');
    return value;
  };
  const temperature = numberField('temperature', false);
  const maxTokens = numberField('maxTokens', true);
  const contextWindow = numberField('contextWindow', true);
  const timeoutMs = numberField('timeoutMs', true);

  const boolField = (key: 'stream' | 'enabled'): boolean => {
    const fallback = existing ? existing[key] : key === 'stream' ? defaults.stream : true;
    const value = input[key] !== undefined ? input[key] : fallback;
    if (typeof value !== 'boolean') failConfig(label + ' ' + key + ' must be a boolean.');
    return value;
  };
  const stream = boolField('stream');
  const enabled = boolField('enabled');

  // apiKeyEnv: only allowlisted env names are ever honored; anything else is ignored.
  let apiKeyEnv: string | undefined;
  if (input.apiKeyEnv !== undefined) {
    const candidate = typeof input.apiKeyEnv === 'string' ? input.apiKeyEnv.trim() : '';
    apiKeyEnv = candidate && isAllowedApiKeyEnvName(candidate) ? candidate : undefined;
  } else if (existing?.apiKeyEnv && isAllowedApiKeyEnvName(existing.apiKeyEnv)) {
    apiKeyEnv = existing.apiKeyEnv;
  }

  // apiVersion (Anthropic only).
  let apiVersion: string | undefined;
  if (provider === 'anthropic') {
    const rawVersion = input.apiVersion !== undefined ? input.apiVersion : existing?.apiVersion ?? defaults.apiVersion;
    if (rawVersion !== undefined && rawVersion !== null && rawVersion !== '') {
      if (typeof rawVersion !== 'string' || !API_VERSION_RE.test(rawVersion.trim())) {
        failConfig(label + ' apiVersion must be a short header-safe string (e.g. "2023-06-01").');
      }
      apiVersion = rawVersion.trim();
    } else {
      apiVersion = defaults.apiVersion;
    }
  }

  const isLocal = isLoopbackOrLocal(provider, endpoint, input.isLocal !== undefined ? input.isLocal : existing?.isLocal);

  const createdAt = existing?.createdAt ?? now;
  const config: ModelConfig = {
    id,
    name,
    provider,
    endpoint,
    model,
    temperature,
    maxTokens,
    contextWindow,
    timeoutMs,
    stream,
    isLocal,
    enabled,
    ...(apiKeyEnv ? { apiKeyEnv } : {}),
    ...(apiVersion ? { apiVersion } : {}),
    createdAt,
    updatedAt: now,
  };
  return config;
}

/** Build a valid default config for a provider preset (useful for UI/tests/ad-hoc checks). */
export function createDefaultModelConfig(
  provider: ModelProviderId,
  overrides: Partial<ModelConfig> = {},
  now = new Date().toISOString(),
): ModelConfig {
  const defaults = providerDefaultConfig(provider);
  const preset = getProviderPreset(provider);
  const raw: Record<string, unknown> = {
    id: overrides.id ?? (provider === 'eastex-test' ? SEED_TEST_CONFIG_ID : undefined),
    name: overrides.name ?? (provider === 'eastex-test' ? preset.label : preset.label + ' / ' + (overrides.model ?? defaults.model)),
    provider,
    endpoint: defaults.endpoint,
    model: defaults.model,
    temperature: defaults.temperature,
    maxTokens: defaults.maxTokens,
    contextWindow: defaults.contextWindow,
    timeoutMs: defaults.timeoutMs,
    stream: defaults.stream,
    isLocal: defaults.isLocal,
    enabled: true,
    ...(defaults.apiVersion ? { apiVersion: defaults.apiVersion } : {}),
    ...overrides,
    createdAt: now,
    updatedAt: now,
  };
  return normalizeModelConfig(raw, { now, where: 'Default config' });
}

/** Seed config used when seedDefaultTestConfig is enabled. */
export function createSeedTestConfig(now = new Date().toISOString()): ModelConfig {
  const preset = getProviderPreset('eastex-test');
  return createDefaultModelConfig(
    'eastex-test',
    {
      id: SEED_TEST_CONFIG_ID,
      name: 'EasyTex 测试模型（模拟）',
      model: 'eastex-test',
      endpoint: preset.defaultEndpoint,
      contextWindow: 128000,
      maxTokens: 2048,
      temperature: 0.2,
      timeoutMs: 60000,
      stream: true,
      isLocal: true,
      enabled: true,
    },
    now,
  );
}

/* ========================================================================== */
/* Store implementation                                                        */
/* ========================================================================== */

interface PersistedConfigFile {
  version: number;
  activeConfigId: string | null;
  configs: ModelConfig[];
  updatedAt: string;
}

function cloneConfig(config: ModelConfig): ModelConfig {
  return { ...config };
}

function toConfigPublic(config: ModelConfig, resolved: ResolvedApiKey): ModelConfigPublic {
  return {
    ...cloneConfig(config),
    apiKeyConfigured: resolved.apiKey !== null,
    apiKeySource: resolved.source,
    apiKeyLabel: resolved.label,
  };
}

function validateApiKeyInput(apiKey: unknown): string {
  if (typeof apiKey !== 'string') throw new ApiError(400, 'invalid-api-key', 'API key must be a string.');
  const key = apiKey.trim();
  if (!key) throw new ApiError(400, 'invalid-api-key', 'API key must not be empty.');
  if (key.length > CONFIG_LIMITS.apiKeyMax) throw new ApiError(400, 'invalid-api-key', 'API key is too long.');
  if (!isHeaderSafeApiKey(key)) {
    throw new ApiError(400, 'invalid-api-key', 'API key contains invalid characters (whitespace and control characters are not allowed).');
  }
  return key;
}

export function createModelConfigStore(options: ModelConfigStoreOptions): ModelConfigStore {
  if (!options || typeof options.dataDir !== 'string' || !options.dataDir.trim()) {
    throw new Error('createModelConfigStore requires a dataDir.');
  }
  const dataDir = path.resolve(options.dataDir);
  const configFile = aiConfigPath(dataDir);
  const env: NodeJS.ProcessEnv = options.env ?? process.env;
  const seedDefaultTestConfig = options.seedDefaultTestConfig === true;
  const sessionKeys = new Map<string, string>();
  let configs: ModelConfig[] = [];
  let activeConfigId: string | null = null;
  let loadWarning: string | null = null;
  let loaded = false;

  const findConfig = (configId: string): ModelConfig | undefined => configs.find((c) => c.id === configId);

  const resolveApiKey = (config: ModelConfig): ResolvedApiKey =>
    resolveApiKeyForConfig(config, { sessionKey: sessionKeys.get(config.id) ?? null, env });

  const getConfigPublic = (config: ModelConfig): ModelConfigPublic => toConfigPublic(config, resolveApiKey(config));

  const getActiveConfig = (): ModelConfig | null => {
    ensureLoaded();
    if (!activeConfigId) return null;
    const config = findConfig(activeConfigId);
    if (!config || !config.enabled) return null;
    return cloneConfig(config);
  };

  const getState = (): AiConfigState => {
    ensureLoaded();
    return {
      configs: configs.map((config) => getConfigPublic(config)),
      activeConfigId,
      demoMode: getActiveConfig() === null,
      testProviderAvailable: true,
      providers: listProviders(),
      serverTime: new Date().toISOString(),
    };
  };

  const writeConfigFile = (nextConfigs: ModelConfig[], nextActive: string | null, now: string): void => {
    const payload: PersistedConfigFile = {
      version: AI_CONFIG_VERSION,
      activeConfigId: nextActive,
      configs: nextConfigs.map((config) => cloneConfig(config)),
      updatedAt: now,
    };
    const dir = path.dirname(configFile);
    const tmp = configFile + '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, configFile);
      try {
        fs.chmodSync(configFile, 0o600);
      } catch {
        /* chmod is best-effort (not meaningful on Windows). */
      }
    } catch (error) {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        /* ignore */
      }
      // Never include config content or keys in the error; only a short reason.
      const reason = error instanceof Error ? error.message.split('\n')[0].slice(0, 160) : 'unknown filesystem error';
      throw new ApiError(500, 'config-write-failed', 'Failed to persist AI model configuration: ' + reason);
    }
  };

  const loadFromDisk = (): void => {
    loadWarning = null;
    let nextConfigs: ModelConfig[] = [];
    let nextActive: string | null = null;
    let shouldSeed = seedDefaultTestConfig;
    if (fs.existsSync(configFile)) {
      shouldSeed = false;
      let parsed: unknown;
      try {
        parsed = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      } catch {
        loadWarning = 'ai/config.json could not be parsed; using defaults.';
        parsed = undefined;
      }
      if (isPlainObject(parsed) && parsed.version === AI_CONFIG_VERSION && Array.isArray(parsed.configs)) {
        const seen = new Set<string>();
        const now = new Date().toISOString();
        for (const rawConfig of parsed.configs) {
          if (nextConfigs.length >= MAX_MODEL_CONFIGS) break;
          if (!isPlainObject(rawConfig)) continue;
          const rawId = typeof rawConfig.id === 'string' ? rawConfig.id : '';
          if (!rawId || !MODEL_CONFIG_ID_RE.test(rawId) || seen.has(rawId)) continue;
          try {
            const normalized = normalizeModelConfig(rawConfig, { existing: undefined, now, usedIds: seen, where: 'Stored config' });
            if (seen.has(normalized.id)) continue;
            // Stored configs keep their original timestamps.
            if (typeof rawConfig.createdAt === 'string') normalized.createdAt = rawConfig.createdAt;
            if (typeof rawConfig.updatedAt === 'string') normalized.updatedAt = rawConfig.updatedAt;
            seen.add(normalized.id);
            nextConfigs.push(normalized);
          } catch {
            // Skip invalid stored entries instead of failing the whole store.
          }
        }
        const storedActive = parsed.activeConfigId;
        nextActive = typeof storedActive === 'string' && seen.has(storedActive) ? storedActive : null;
      } else if (parsed !== undefined) {
        loadWarning = 'ai/config.json has an unsupported shape; using defaults.';
      }
    }
    if (shouldSeed && nextConfigs.length === 0) {
      const seeded = createSeedTestConfig();
      nextConfigs = [seeded];
      nextActive = seeded.id;
    }
    configs = nextConfigs;
    activeConfigId = nextActive;
    loaded = true;
    // Session keys belong to config ids; drop keys for configs that no longer exist.
    for (const id of Array.from(sessionKeys.keys())) {
      if (!configs.some((c) => c.id === id)) sessionKeys.delete(id);
    }
  };

  const ensureLoaded = (): void => {
    if (!loaded) loadFromDisk();
  };

  const getConfig = (configId: string): ModelConfig | null => {
    ensureLoaded();
    const config = findConfig(String(configId ?? ''));
    return config ? cloneConfig(config) : null;
  };

  const getKeyStatus = (configId: string): AiKeyStatus => {
    ensureLoaded();
    const config = findConfig(configId);
    if (!config) throw new ApiError(404, 'unknown-config', 'Unknown model config id.');
    const resolved = resolveApiKey(config);
    return {
      configId: config.id,
      configured: resolved.apiKey !== null,
      source: resolved.source,
      label: resolved.label,
    };
  };

  const updateConfigs = (request: AiConfigUpdateRequest): AiConfigState => {
    ensureLoaded();
    if (!isPlainObject(request)) failConfig('Config update must be an object.');
    const input = request as unknown as Record<string, unknown>;
    if (!Array.isArray(input.configs)) failConfig('configs must be an array of model configs.');
    if (input.configs.length > MAX_MODEL_CONFIGS) failConfig('At most ' + MAX_MODEL_CONFIGS + ' model configs are allowed.');
    const now = new Date().toISOString();
    const existingById = new Map(configs.map((c) => [c.id, c] as const));
    const usedIds = new Set<string>();
    const next: ModelConfig[] = [];
    for (let i = 0; i < input.configs.length; i += 1) {
      const raw = input.configs[i];
      const rawId = isPlainObject(raw) && typeof raw.id === 'string' ? raw.id : undefined;
      const existing = rawId ? existingById.get(rawId) : undefined;
      const normalized = normalizeModelConfig(raw, { existing, now, usedIds, where: 'Config at index ' + i });
      if (usedIds.has(normalized.id)) {
        failConfig('Duplicate config id "' + normalized.id + '": config ids must be unique.');
      }
      usedIds.add(normalized.id);
      next.push(normalized);
    }
    const rawActive = input.activeConfigId;
    let nextActive: string | null;
    if (rawActive === undefined) {
      nextActive = activeConfigId && usedIds.has(activeConfigId) ? activeConfigId : next.length > 0 ? next[0].id : null;
    } else if (rawActive === null) {
      nextActive = null;
    } else if (typeof rawActive === 'string') {
      if (!usedIds.has(rawActive)) failConfig('activeConfigId "' + rawActive + '" does not match any config in this update.');
      nextActive = rawActive;
    } else {
      failConfig('activeConfigId must be a string or null.');
    }
    // Persist first: if the write fails, memory state stays unchanged.
    writeConfigFile(next, nextActive, now);
    configs = next;
    activeConfigId = nextActive;
    // Session keys: preserved for kept config ids, cleared for removed configs.
    for (const id of Array.from(sessionKeys.keys())) {
      if (!usedIds.has(id)) sessionKeys.delete(id);
    }
    return getState();
  };

  const setSessionKey = (configId: string, apiKey: string): AiKeyStatus => {
    ensureLoaded();
    const config = findConfig(String(configId ?? ''));
    if (!config) throw new ApiError(404, 'unknown-config', 'Unknown model config id.');
    if (config.provider === 'eastex-test') {
      // The deterministic test provider never uses a key; accept the call as a no-op.
      return { configId: config.id, configured: false, source: 'none', label: '无需密钥（测试提供方）' };
    }
    const key = validateApiKeyInput(apiKey);
    sessionKeys.set(config.id, key);
    const resolved = resolveApiKey(config);
    return {
      configId: config.id,
      configured: resolved.apiKey !== null,
      source: resolved.source,
      label: resolved.label,
    };
  };

  const clearSessionKey = (configId: string): AiKeyStatus => {
    ensureLoaded();
    const config = findConfig(String(configId ?? ''));
    if (!config) throw new ApiError(404, 'unknown-config', 'Unknown model config id.');
    sessionKeys.delete(config.id);
    return getKeyStatus(config.id);
  };

  return {
    dataDir,
    configFile,
    getState,
    getRawConfigs(): ModelConfig[] {
      ensureLoaded();
      return configs.map(cloneConfig);
    },
    getConfig,
    getActiveConfigId(): string | null {
      ensureLoaded();
      return activeConfigId;
    },
    getActiveConfig,
    updateConfigs,
    setSessionKey,
    clearSessionKey,
    getKeyStatus,
    resolveApiKey,
    getConfigPublic,
    reload(): void {
      loadFromDisk();
    },
    getLoadWarning(): string | null {
      ensureLoaded();
      return loadWarning;
    },
  };
}

/** Redact a key from arbitrary text before logging (re-exported convenience). */
export { redactSecrets };

/** True when a config's provider requires an API key (openai-compatible / anthropic). */
export function modelConfigRequiresKey(config: Pick<ModelConfig, 'provider'>): boolean {
  return providerRequiresKey(config.provider);
}

/** Env variable names that are allowed in config.apiKeyEnv (for docs/UI hints). */
export const ALLOWED_API_KEY_ENV_NAMES: readonly string[] = Object.freeze([
  'EASYTEX_AI_API_KEY',
  'EASYTEX_AI_<CONFIGID>_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'DEEPSEEK_API_KEY',
]);
