import type { AiSettings, Locale, ShortcutAction } from '@/types';
import type { TranslateFn } from '@/i18n';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useAiStore } from '@/store/useAiStore';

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

export function buildBackupPayload(): Record<string, unknown> {
  const app = useAppStore.getState();
  const projectState = useProjectStore.getState();
  const ai = useAiStore.getState();
  return {
    app: 'EasyTex',
    kind: 'eastex-project-backup',
    version: '0.1.0',
    exportedAt: new Date().toISOString(),
    settings: app.settings,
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
    ai: { messages: ai.messages, citations: ai.citations },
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
