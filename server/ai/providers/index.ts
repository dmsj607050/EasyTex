/**
 * EasyTex V0.4 — model provider registry.
 *
 * `listProviders()` returns the four `AiProviderPreset` entries used by the
 * settings UI; `getProvider(id)` returns the singleton `ModelProvider` adapter.
 * Business/orchestration code must obtain adapters through this registry (or
 * through `createModelService`) and never hardcode vendor endpoints/wire formats.
 *
 * Also re-exported here for convenience: provider defaults, redaction/error
 * helpers, and the eastex-test scenario helpers (`extractTestScenario` etc.).
 */
import type { AiProviderPreset, ModelProvider, ModelProviderId } from '../../../shared/aiContracts';
import { createAiError } from './common';
import { openAiCompatibleProvider } from './openaiCompatible';
import { anthropicProvider } from './anthropic';
import { LOCAL_OPENAI_DEFAULT_CONTEXT_WINDOW, LOCAL_OPENAI_DEFAULT_ENDPOINT, LOCAL_OPENAI_DEFAULT_MODEL, localOpenAiProvider } from './localOpenai';
import { testProvider } from './testProvider';

export const MODEL_PROVIDER_IDS: readonly ModelProviderId[] = Object.freeze([
  'openai-compatible',
  'anthropic',
  'local-openai',
  'eastex-test',
]);

const PRESETS: Readonly<Record<ModelProviderId, AiProviderPreset>> = Object.freeze({
  'openai-compatible': {
    id: 'openai-compatible',
    label: 'OpenAI 兼容接口',
    labelEn: 'OpenAI-compatible',
    description: '兼容 /chat/completions 的服务（OpenAI、DeepSeek、OpenRouter 等）。远程地址必须使用 https://；需要 API Key。',
    defaultEndpoint: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    requiresKey: true,
    isLocal: false,
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic Claude',
    labelEn: 'Anthropic Claude',
    description: 'Anthropic Messages API（/v1/messages），使用 x-api-key 与 anthropic-version；需要 API Key。',
    defaultEndpoint: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-20250514',
    requiresKey: true,
    isLocal: false,
  },
  'local-openai': {
    id: 'local-openai',
    label: '本地 OpenAI 兼容服务',
    labelEn: 'Local OpenAI-compatible',
    description: 'Ollama / llama.cpp / vLLM 等本地服务，默认 http://127.0.0.1:11434/v1，无需 API Key；不上传项目数据到云端。',
    defaultEndpoint: LOCAL_OPENAI_DEFAULT_ENDPOINT,
    defaultModel: LOCAL_OPENAI_DEFAULT_MODEL,
    requiresKey: false,
    isLocal: true,
  },
  'eastex-test': {
    id: 'eastex-test',
    label: 'EasyTex 测试模型（模拟）',
    labelEn: 'EasyTex Test Model (simulated)',
    description: '确定性模拟提供方：不发起任何网络请求、不需要 API Key，仅用于演示、E2E 与离线测试；所有输出均标注为模拟。',
    defaultEndpoint: 'test://eastex-test',
    defaultModel: 'eastex-test',
    requiresKey: false,
    isLocal: true,
    isTestProvider: true,
  },
});

export interface ProviderDefaults {
  endpoint: string;
  model: string;
  contextWindow: number;
  maxTokens: number;
  temperature: number;
  timeoutMs: number;
  stream: boolean;
  isLocal: boolean;
  requiresKey: boolean;
  apiVersion?: string;
}

const DEFAULTS: Readonly<Record<ModelProviderId, ProviderDefaults>> = Object.freeze({
  'openai-compatible': {
    endpoint: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    contextWindow: 128000,
    maxTokens: 2048,
    temperature: 0.2,
    timeoutMs: 60000,
    stream: true,
    isLocal: false,
    requiresKey: true,
  },
  anthropic: {
    endpoint: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-20250514',
    contextWindow: 200000,
    maxTokens: 2048,
    temperature: 0.2,
    timeoutMs: 60000,
    stream: true,
    isLocal: false,
    requiresKey: true,
    apiVersion: '2023-06-01',
  },
  'local-openai': {
    endpoint: LOCAL_OPENAI_DEFAULT_ENDPOINT,
    model: LOCAL_OPENAI_DEFAULT_MODEL,
    contextWindow: LOCAL_OPENAI_DEFAULT_CONTEXT_WINDOW,
    maxTokens: 2048,
    temperature: 0.2,
    timeoutMs: 60000,
    stream: true,
    isLocal: true,
    requiresKey: false,
  },
  'eastex-test': {
    endpoint: 'test://eastex-test',
    model: 'eastex-test',
    contextWindow: 128000,
    maxTokens: 2048,
    temperature: 0.2,
    timeoutMs: 60000,
    stream: true,
    isLocal: true,
    requiresKey: false,
  },
});

const PROVIDERS: Readonly<Record<ModelProviderId, ModelProvider>> = Object.freeze({
  'openai-compatible': openAiCompatibleProvider,
  anthropic: anthropicProvider,
  'local-openai': localOpenAiProvider,
  'eastex-test': testProvider,
});

export function isModelProviderId(value: unknown): value is ModelProviderId {
  return typeof value === 'string' && (MODEL_PROVIDER_IDS as readonly string[]).includes(value);
}

/** Presets in display order (cloned so callers cannot mutate registry state). */
export function listProviders(): AiProviderPreset[] {
  return MODEL_PROVIDER_IDS.map((id) => ({ ...PRESETS[id] }));
}

export function getProviderPreset(id: ModelProviderId): AiProviderPreset {
  return { ...PRESETS[id] };
}

/** Get the singleton adapter for a provider id; throws AiServiceError('unsupported') for unknown ids. */
export function getProvider(id: string): ModelProvider {
  if (!isModelProviderId(id)) {
    throw createAiError('unsupported', 'Unknown model provider "' + String(id) + '". Supported providers: ' + MODEL_PROVIDER_IDS.join(', ') + '.', { retryable: false });
  }
  return PROVIDERS[id];
}

export function providerRequiresKey(id: ModelProviderId): boolean {
  return DEFAULTS[id].requiresKey;
}

export function providerIsLocal(id: ModelProviderId): boolean {
  return DEFAULTS[id].isLocal;
}

/** Defaults used when normalizing configs (cloned). */
export function providerDefaultConfig(id: ModelProviderId): ProviderDefaults {
  const defaults = DEFAULTS[id];
  return { ...defaults, ...(defaults.apiVersion ? { apiVersion: defaults.apiVersion } : {}) };
}

export const TEST_PROVIDER_PRESET_ID: ModelProviderId = 'eastex-test';

/* Re-exports for a single provider-layer import surface. */
export {
  AiServiceError,
  createAiError,
  isAiServiceError,
  normalizeAiError,
  redactSecrets,
  collectSecrets,
  toAiErrorInfo,
  providerLabel,
  resolveOpenAiCompatibleUrls,
} from './common';
export { openAiCompatibleProvider, createOpenAiCompatibleProvider } from './openaiCompatible';
export { anthropicProvider } from './anthropic';
export {
  localOpenAiProvider,
  LOCAL_OPENAI_DEFAULT_ENDPOINT,
  LOCAL_OPENAI_DEFAULT_MODEL,
  LOCAL_OPENAI_DEFAULT_CONTEXT_WINDOW,
} from './localOpenai';
export {
  testProvider,
  TEST_PROVIDER_ID,
  TEST_SCENARIOS,
  SIMULATED_SUFFIX,
  testScenarioMarker,
  withTestScenario,
  extractTestScenario,
  isTestScenario,
  listTestScenarios,
  buildWritingPayload,
  extractWritingPlaceholders,
  looksLikeWritingPrompt,
  detectWritingCompileFix,
  extractErroringMacroNames,
  describeTestProvider,
  type TestScenario,
  type TestScenarioResolution,
  type SimulatedWritingPayload,
} from './testProvider';
