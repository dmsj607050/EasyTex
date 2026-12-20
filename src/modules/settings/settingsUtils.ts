import type { AiSettings, Locale, ShortcutAction } from '@/types';
import type {
  AiProviderPreset as ServerAiProviderPreset,
  ModelConfig,
  ModelConfigPublic,
  ModelProviderId,
} from '@shared/aiContracts';
import type { TranslateFn } from '@/i18n';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useAiStore } from '@/store/useAiStore';
import { redactBackupSecrets } from '@/lib/secretRedaction';

export { redactBackupSecrets, containsSecretLikeValue, REDACTED } from '@/lib/secretRedaction';

/* ----------------------------- Constants ----------------------------- */

export const EDITOR_FONTS: Array<{ id: string; labelKey: string; stack: string }> = [
  {
    id: 'geist',
    labelKey: 'settings.editor.fontGeist',
    stack: "'Geist Mono Variable', 'Cascadia Code', Consolas, monospace",
  },
  {
    id: 'cascadia',
    labelKey: 'settings.editor.fontCascadia',
    stack: "'Cascadia Code', 'Cascadia Mono', 'Geist Mono Variable', Consolas, monospace",
  },
  {
    id: 'jetbrains',
    labelKey: 'settings.editor.fontJetBrains',
    stack: "'JetBrains Mono', 'Geist Mono Variable', 'Cascadia Code', Consolas, monospace",
  },
  {
    id: 'consolas',
    labelKey: 'settings.editor.fontConsolas',
    stack: "Consolas, 'Cascadia Code', 'Geist Mono Variable', monospace",
  },
];

export function resolveFontId(fontFamily: string): string {
  const found = EDITOR_FONTS.find((font) => font.stack === fontFamily);
  return found ? found.id : EDITOR_FONTS[0].id;
}

export function resolveFontStack(fontFamily: string): string {
  const found = EDITOR_FONTS.find((font) => font.stack === fontFamily);
  return found ? found.stack : EDITOR_FONTS[0].stack;
}

export interface EditorPreviewLine {
  indent: number;
  text: string;
}

export const EDITOR_PREVIEW_LINES: EditorPreviewLine[] = [
  { indent: 0, text: '% EasyTex — sample manuscript snippet' },
  { indent: 0, text: '\\documentclass{cvpr}' },
  { indent: 0, text: '\\usepackage{graphicx}' },
  { indent: 0, text: '\\begin{document}' },
  { indent: 0, text: '\\section{Method}' },
  { indent: 1, text: '\\begin{equation}' },
  { indent: 2, text: '\\mathcal{L} = \\mathcal{L}_{align} + \\lambda \\mathcal{L}_{orth}' },
  { indent: 1, text: '\\end{equation}' },
  { indent: 0, text: '\\end{document}' },
];

export const EDITOR_PREVIEW_ACTIVE_LINE = 5;

/* ----------------------------- AI providers ----------------------------- */

export type AiProvider = AiSettings['provider'];

export interface AiProviderPreset {
  model: string;
  endpoint: string;
  models: string[];
}

export const AI_PROVIDER_ORDER: AiProvider[] = [
  'eastex-demo',
  'openai',
  'anthropic',
  'deepseek',
  'ollama',
  'custom',
];

export const AI_PROVIDER_PRESETS: Record<AiProvider, AiProviderPreset> = {
  'eastex-demo': { model: 'eastex-research-demo', endpoint: '', models: ['eastex-research-demo'] },
  openai: {
    model: 'gpt-4.1',
    endpoint: 'https://api.openai.com/v1',
    models: ['gpt-4.1', 'gpt-4.1-mini', 'o4-mini'],
  },
  anthropic: {
    model: 'claude-sonnet-4-5',
    endpoint: 'https://api.anthropic.com',
    models: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-haiku-4-5'],
  },
  deepseek: {
    model: 'deepseek-chat',
    endpoint: 'https://api.deepseek.com',
    models: ['deepseek-chat', 'deepseek-reasoner'],
  },
  ollama: {
    model: 'llama3.1:8b',
    endpoint: 'http://localhost:11434',
    models: ['llama3.1:8b', 'qwen2.5:14b', 'deepseek-r1:14b'],
  },
  custom: { model: '', endpoint: '', models: [] },
};

/* ----------------------------- AI server configs (V0.4) ----------------------------- */

/**
 * V0.4 model configs live in the local AI service (GET/PUT /api/ai/config).
 * These helpers are pure and drive the Settings AI section + assistant model bar.
 * API keys are never part of these structures.
 */

export const AI_SERVER_PROVIDER_ORDER: ModelProviderId[] = [
  'openai-compatible',
  'anthropic',
  'local-openai',
  'eastex-test',
];

export interface AiServerProviderFallback {
  defaultEndpoint: string;
  defaultModel: string;
  contextWindow: number;
  requiresKey: boolean;
  isLocal: boolean;
  isTestProvider?: boolean;
}

/** Client-side fallback defaults, used when the service cannot be reached or omits a preset. */
export const AI_SERVER_PROVIDER_FALLBACKS: Record<ModelProviderId, AiServerProviderFallback> = {
  'openai-compatible': {
    defaultEndpoint: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    contextWindow: 128000,
    requiresKey: true,
    isLocal: false,
  },
  anthropic: {
    defaultEndpoint: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-20250514',
    contextWindow: 200000,
    requiresKey: true,
    isLocal: false,
  },
  'local-openai': {
    defaultEndpoint: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:7b',
    contextWindow: 128000,
    requiresKey: false,
    isLocal: true,
  },
  'eastex-test': {
    defaultEndpoint: 'test://eastex-test',
    defaultModel: 'eastex-test',
    contextWindow: 128000,
    requiresKey: false,
    isLocal: true,
    isTestProvider: true,
  },
};

export interface AiServerProviderView {
  provider: ModelProviderId;
  labelKey: string;
  description: string;
  defaultEndpoint: string;
  defaultModel: string;
  requiresKey: boolean;
  isLocal: boolean;
  isTestProvider: boolean;
}

export function aiServerProviderLabelKey(provider: ModelProviderId): string {
  return 'settings.ai.studio.provider.' + provider;
}

/**
 * Resolve a provider's display/description/defaults. Prefers server-preset
 * defaults (so UI and server never drift) while keeping localized labels in
 * base.ts; falls back to local defaults when the service list is unavailable.
 */
export function aiServerProviderView(
  provider: ModelProviderId,
  providers: ServerAiProviderPreset[] | undefined,
  locale: Locale,
): AiServerProviderView {
  const fallback = AI_SERVER_PROVIDER_FALLBACKS[provider] ?? AI_SERVER_PROVIDER_FALLBACKS['openai-compatible'];
  const preset = providers?.find((item) => item.id === provider);
  const description = preset ? (locale === 'en' ? preset.labelEn : preset.description) : '';
  return {
    provider,
    labelKey: aiServerProviderLabelKey(provider),
    description,
    defaultEndpoint: preset?.defaultEndpoint ?? fallback.defaultEndpoint,
    defaultModel: preset?.defaultModel ?? fallback.defaultModel,
    requiresKey: preset?.requiresKey ?? fallback.requiresKey,
    isLocal: preset?.isLocal ?? fallback.isLocal,
    isTestProvider: preset?.isTestProvider ?? fallback.isTestProvider ?? provider === 'eastex-test',
  };
}

/** Strip public-only key fields before sending a config back to PUT /api/ai/config. */
export function toModelConfig(config: ModelConfigPublic | ModelConfig): ModelConfig {
  return {
    id: config.id,
    name: config.name,
    provider: config.provider,
    endpoint: config.endpoint,
    model: config.model,
    temperature: config.temperature,
    maxTokens: config.maxTokens,
    contextWindow: config.contextWindow,
    timeoutMs: config.timeoutMs,
    stream: config.stream,
    isLocal: config.isLocal,
    enabled: config.enabled,
    ...(config.apiKeyEnv ? { apiKeyEnv: config.apiKeyEnv } : {}),
    ...(config.apiVersion ? { apiVersion: config.apiVersion } : {}),
    createdAt: config.createdAt,
    updatedAt: config.updatedAt,
  };
}

export function toModelConfigs(configs: ModelConfigPublic[]): ModelConfig[] {
  return configs.map(toModelConfig);
}

/** Generate a fresh config id matching the server rule /^[a-z0-9][a-z0-9_-]{1,40}$/i. */
export function nextAiConfigId(existingIds: string[] = []): string {
  const used = new Set(existingIds);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const stamp = Date.now().toString(36);
    const rand = Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(2, 6) || 'x';
    const id = ('cfg-' + stamp + rand).slice(0, 36);
    if (/^[a-z0-9][a-z0-9_-]{1,40}$/i.test(id) && !used.has(id)) return id;
  }
  return 'cfg-' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
}

export interface CreateAiConfigDraftOptions {
  providers?: ServerAiProviderPreset[];
  existingIds?: string[];
  name?: string;
  id?: string;
  now?: string;
}

/** Build a valid new config draft with provider defaults (never includes a key). */
export function createAiConfigDraft(provider: ModelProviderId, options: CreateAiConfigDraftOptions = {}): ModelConfig {
  const fallback = AI_SERVER_PROVIDER_FALLBACKS[provider] ?? AI_SERVER_PROVIDER_FALLBACKS['openai-compatible'];
  const preset = options.providers?.find((item) => item.id === provider);
  const now = options.now ?? new Date().toISOString();
  const defaultModel = preset?.defaultModel ?? fallback.defaultModel;
  const providerLabel =
    provider === 'openai-compatible'
      ? 'OpenAI 兼容接口'
      : provider === 'anthropic'
        ? 'Anthropic Claude'
        : provider === 'local-openai'
          ? '本地 OpenAI 兼容服务'
          : 'EasyTex 测试模型（模拟）';
  return {
    id: options.id ?? nextAiConfigId(options.existingIds ?? []),
    name: options.name ?? (provider === 'eastex-test' ? 'EasyTex 测试模型（模拟）' : providerLabel + ' / ' + defaultModel),
    provider,
    endpoint: preset?.defaultEndpoint ?? fallback.defaultEndpoint,
    model: defaultModel,
    temperature: 0.2,
    maxTokens: 2048,
    contextWindow: fallback.contextWindow,
    timeoutMs: 60000,
    stream: true,
    isLocal: preset?.isLocal ?? fallback.isLocal,
    enabled: true,
    ...(provider === 'anthropic' ? { apiVersion: '2023-06-01' } : {}),
    createdAt: now,
    updatedAt: now,
  };
}

/** Build a config draft from an existing public config (drops key metadata). */
export function editAiConfigDraft(config: ModelConfigPublic): ModelConfig {
  return toModelConfig(config);
}

/** Fill required default endpoint/model/name so ad-hoc test requests pass validation. */
export function normalizeAiConfigDraft(draft: ModelConfig, providers?: ServerAiProviderPreset[], locale: Locale = 'zh'): ModelConfig {
  const view = aiServerProviderView(draft.provider, providers, locale);
  const firstProviderPreset = providers?.find((item) => item.id === draft.provider);
  return {
    ...draft,
    name: draft.name.trim() || firstProviderPreset?.label || view.labelKey,
    endpoint: draft.endpoint.trim() || view.defaultEndpoint,
    model: draft.model.trim() || view.defaultModel,
  };
}

/* ----------------------------- LaTeX ----------------------------- */

export const LATEX_ENGINES: Array<'xelatex' | 'pdflatex' | 'lualatex'> = [
  'xelatex',
  'pdflatex',
  'lualatex',
];

export const LATEX_BIB_TOOLS: Array<'auto' | 'biber' | 'bibtex'> = ['auto', 'biber', 'bibtex'];

export const DEMO_TEX_VERSION = 'Demo · 未检测到本地 TeX 发行版';
export const CHECKED_TEX_VERSION = 'Demo · 模拟检测 · 未发现本地 TeX 发行版';

export function texEngineLabel(engine: 'xelatex' | 'pdflatex' | 'lualatex', t: TranslateFn): string {
  if (engine === 'pdflatex') return t('settings.latex.enginePdflatex');
  if (engine === 'lualatex') return t('settings.latex.engineLualatex');
  return t('settings.latex.engineXelatex');
}

export function texBibLabel(bib: 'auto' | 'biber' | 'bibtex', t: TranslateFn): string {
  if (bib === 'auto') return t('settings.latex.bibAuto', undefined, 'Auto (detect from source)');
  return bib === 'bibtex' ? t('settings.latex.bibBibtex') : t('settings.latex.bibBiber');
}

export function texVersionDisplay(version: string | undefined, t: TranslateFn): string {
  if (!version || version === DEMO_TEX_VERSION) return t('settings.latex.versionDefault');
  if (version === CHECKED_TEX_VERSION) return t('settings.latex.versionChecked');
  return version;
}

/* ----------------------------- Shortcuts ----------------------------- */

export const SHORTCUT_ACTIONS: ShortcutAction[] = [
  'commandPalette',
  'save',
  'toggleSidebar',
  'toggleAi',
  'compile',
  'find',
  'toggleTheme',
  'formula',
];

/** Split a combo into Kbd parts, keeping the literal "+" key intact. */
export function comboParts(combo: string): string[] {
  const raw = combo.split('+');
  const parts: string[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const part = raw[index];
    if (part === '') {
      if (index < raw.length - 1 && raw[index + 1] === '') {
        parts.push('+');
        index += 1;
      } else if (index === raw.length - 1) {
        parts.push('+');
      }
      continue;
    }
    parts.push(part);
  }
  return parts.length > 0 ? parts : [combo];
}

/* ----------------------------- Storage usage ----------------------------- */

const STORAGE_KEYS = {
  app: 'eastex.app.v1',
  project: 'eastex.project.v1',
  ai: 'eastex.ai.v1',
};

export const STORAGE_QUOTA_BYTES = 5 * 1024 * 1024;

export interface StorageUsageEntry {
  key: string;
  labelKey: string;
  bytes: number;
  /** false when the key has not been written to LocalStorage yet (seed data lives in memory). */
  persisted: boolean;
}

export interface StorageUsage {
  available: boolean;
  totalBytes: number;
  quotaBytes: number;
  pct: number;
  entries: StorageUsageEntry[];
  anyPending: boolean;
}

function estimateBytes(key: string, value: string): number {
  /* LocalStorage stores UTF-16 code units in major browsers; this is an estimate. */
  return (key.length + value.length) * 2;
}

/** LocalStorage is only written on the first store mutation; until then the demo
 *  seed lives in memory. Estimate that payload so the usage card is meaningful
 *  on a fresh session, and flag it as pending. */
function estimateMemoryPayload(key: string): string {
  if (key === STORAGE_KEYS.app) {
    const app = useAppStore.getState();
    return JSON.stringify({
      state: {
        settings: app.settings,
        activeModule: app.activeModule,
        activeProjectId: app.activeProjectId,
        layout: app.layout,
        editorTabs: app.editorTabs,
        editorActiveTab: app.editorActiveTab,
        editorUi: app.editorUi,
      },
      version: 1,
    });
  }
  if (key === STORAGE_KEYS.project) {
    const project = useProjectStore.getState();
    return JSON.stringify({
      state: {
        projects: project.projects,
        documents: project.documents,
        figures: project.figures,
        tables: project.tables,
        references: project.references,
        terms: project.terms,
        experiments: project.experiments,
        tasks: project.tasks,
        submissions: project.submissions,
        reviewComments: project.reviewComments,
        venues: project.venues,
      },
      version: 1,
    });
  }
  if (key === STORAGE_KEYS.ai) {
    const ai = useAiStore.getState();
    return JSON.stringify({ state: { messages: ai.messages, citations: ai.citations }, version: 1 });
  }
  return '';
}

export function estimateStorageUsage(): StorageUsage {
  const empty: StorageUsage = {
    available: false,
    totalBytes: 0,
    quotaBytes: STORAGE_QUOTA_BYTES,
    pct: 0,
    entries: [],
    anyPending: false,
  };
  if (typeof window === 'undefined') return empty;
  try {
    const storage = window.localStorage;
    const map = new Map<string, number>();
    let actualTotal = 0;
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (!key || !key.startsWith('eastex.')) continue;
      const value = storage.getItem(key) ?? '';
      const bytes = estimateBytes(key, value);
      map.set(key, bytes);
      actualTotal += bytes;
    }
    const specs: Array<{ key: string; labelKey: string }> = [
      { key: STORAGE_KEYS.app, labelKey: 'settings.storage.usageKeyApp' },
      { key: STORAGE_KEYS.project, labelKey: 'settings.storage.usageKeyProject' },
      { key: STORAGE_KEYS.ai, labelKey: 'settings.storage.usageKeyAi' },
    ];
    const entries: StorageUsageEntry[] = specs.map((spec) => {
      const actual = map.get(spec.key);
      if (typeof actual === 'number') {
        return { ...spec, bytes: actual, persisted: true };
      }
      return { ...spec, bytes: estimateBytes(spec.key, estimateMemoryPayload(spec.key)), persisted: false };
    });
    const knownActual = specs.reduce((sum, spec) => sum + (map.get(spec.key) ?? 0), 0);
    const otherBytes = Math.max(0, actualTotal - knownActual);
    const total = entries.reduce((sum, entry) => sum + entry.bytes, 0) + otherBytes;
    entries.push({
      key: 'other',
      labelKey: 'settings.storage.usageKeyOther',
      bytes: otherBytes,
      persisted: true,
    });
    return {
      available: true,
      totalBytes: total,
      quotaBytes: STORAGE_QUOTA_BYTES,
      pct: Math.min(100, Math.round((total / STORAGE_QUOTA_BYTES) * 100)),
      entries,
      anyPending: entries.some((entry) => !entry.persisted),
    };
  } catch {
    return empty;
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return Math.round(bytes) + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

/* ----------------------------- Backup helpers ----------------------------- */

export function backupFileName(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    'eastex-backup-' +
    now.getFullYear() +
    pad(now.getMonth() + 1) +
    pad(now.getDate()) +
    '-' +
    pad(now.getHours()) +
    pad(now.getMinutes()) +
    '.json'
  );
}

/* V0.4: credential redaction lives in src/lib/secretRedaction.ts (pure, unit-tested). */

export function buildBackupPayload(): Record<string, unknown> {
  const app = useAppStore.getState();
  const projectState = useProjectStore.getState();
  const ai = useAiStore.getState();
  const safeAiSettings = redactBackupSecrets({ ...app.settings.ai, apiKey: '' });
  // Fail rather than silently export an incomplete backup if storage is unreadable.
  const rawWriting = window.localStorage.getItem('eastex.writing-architecture.v1');
  const writingArchitecture: unknown = rawWriting === null ? [] : JSON.parse(rawWriting);
  if (!Array.isArray(writingArchitecture)) throw new Error('Invalid writing architecture records');
  return {
    app: 'EasyTex',
    kind: 'eastex-project-backup',
    version: '0.4.0',
    exportedAt: new Date().toISOString(),
    // API keys are never exported: V0.4 keeps them in local-service memory or env only.
    settings: { ...app.settings, ai: safeAiSettings },
    projects: projectState.projects,
    documents: projectState.documents,
    figures: projectState.figures,
    tables: projectState.tables,
    references: projectState.references,
    terms: projectState.terms,
    experiments: projectState.experiments,
    tasks: projectState.tasks,
    submissions: projectState.submissions,
    reviewComments: projectState.reviewComments,
    venues: projectState.venues,
    writingArchitecture: redactBackupSecrets(writingArchitecture),
    ai: redactBackupSecrets({ messages: ai.messages, citations: ai.citations }),
  };
}

export function downloadTextFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function formatClock(ts: number, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ts));
}
