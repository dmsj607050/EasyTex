import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type {
  AppSettings,
  EditorUiState,
  Locale,
  ModuleId,
  ShortcutAction,
  Theme,
  WorkspaceTab,
} from '@/types';

export type DialogType =
  | 'new-project'
  | 'import-latex'
  | 'templates'
  | 'shortcuts'
  | 'about'
  | null;

export interface AppLayout {
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  aiWidth: number;
  aiOpen: boolean;
}

export const DEFAULT_SHORTCUTS: Record<ShortcutAction, string> = {
  commandPalette: 'Ctrl+K',
  save: 'Ctrl+S',
  toggleSidebar: 'Ctrl+B',
  toggleAi: 'Ctrl+J',
  compile: 'Ctrl+Enter',
  find: 'Ctrl+F',
  toggleTheme: 'Ctrl+Shift+L',
  formula: 'Ctrl+Shift+M',
};

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  locale: 'zh',
  editor: {
    fontSize: 13,
    fontFamily: "'Geist Mono Variable', 'Cascadia Code', Consolas, monospace",
    tabSize: 2,
    wordWrap: true,
    lineNumbers: true,
    minimap: false,
    autoSave: true,
    autoSaveDelay: 800,
    highlightActiveLine: true,
  },
  latex: {
    engine: 'xelatex',
    bibliography: 'auto',
    synctex: true,
    shellEscape: false,
    outputDir: 'build',
    installStatus: 'missing',
    texliveVersion: 'Not detected yet',
    autoCompile: false,
    autoCompileDelay: 1500,
    timeoutSec: 60,
  },
  ai: {
    provider: 'custom',
    model: '',
    apiKey: '',
    endpoint: '',
    temperature: 0.4,
    contextScope: 'project',
    stream: true,
    realtimeTranslate: false,
  },
  literature: {
    sources: { crossref: true, arxiv: true, semanticScholar: true, localPdf: true },
    autoFetchMetadata: true,
    defaultCitationStyle: 'ieee',
    pdfStorage: 'local://papers',
  },
  storage: {
    location: 'local',
    path: './EasyTex/projects',
    autoBackup: true,
    backupInterval: 'daily',
    lastBackupAt: '2026-12-14T21:00:00+08:00',
  },
  shortcuts: { ...DEFAULT_SHORTCUTS },
  shortcutsEnabled: true,
  reduceMotion: false,
  compactMode: false,
};

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function deepMerge<T>(base: T, patch: DeepPartial<T> | undefined): T {
  if (!patch) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (value === undefined) continue;
    const baseValue = out[key];
    if (isPlainObject(value) && isPlainObject(baseValue)) {
      out[key] = deepMerge(baseValue, value as DeepPartial<typeof baseValue>);
    } else {
      out[key] = value;
    }
  }
  return out as T;
}

const seedEditorTabs: Record<string, WorkspaceTab[]> = {};

const seedActiveTabs: Record<string, string> = {};

export const DEFAULT_LAYOUT: AppLayout = {
  sidebarWidth: 236,
  sidebarCollapsed: false,
  aiWidth: 316,
  aiOpen: true,
};

export const DEFAULT_EDITOR_UI: EditorUiState = {
  mode: 'split',
  previewZoom: 100,
  previewMode: 'auto',
  compileOpen: false,
  findOpen: false,
  selectedFigureId: null,
  selectedTableId: null,
};

interface AppState {
  settings: AppSettings;
  activeModule: ModuleId;
  activeProjectId: string;
  layout: AppLayout;
  editorTabs: Record<string, WorkspaceTab[]>;
  editorActiveTab: Record<string, string>;
  editorUi: EditorUiState;
  dialog: DialogType;
  paletteOpen: boolean;
  settingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;

  setActiveModule: (module: ModuleId) => void;
  setActiveProject: (projectId: string) => void;
  updateSettings: (patch: DeepPartial<AppSettings>) => void;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  setLocale: (locale: Locale) => void;
  resetSettings: () => void;
  setLayout: (patch: Partial<AppLayout>) => void;
  toggleSidebar: (force?: boolean) => void;
  toggleAi: (force?: boolean) => void;
  ensureEditorTabs: (projectId: string, defaults: WorkspaceTab[], defaultActiveId?: string) => void;
  openEditorTab: (projectId: string, tab: WorkspaceTab, options?: { activate?: boolean }) => void;
  closeEditorTab: (projectId: string, tabId: string, fallbackTab?: WorkspaceTab) => void;
  setActiveEditorTab: (projectId: string, tabId: string) => void;
  setEditorUi: (patch: Partial<EditorUiState>) => void;
  setDialog: (dialog: DialogType) => void;
  setPaletteOpen: (open: boolean) => void;
  resetAppState: () => void;
}

type PersistedAppState = Pick<
  AppState,
  'settings' | 'activeModule' | 'activeProjectId' | 'layout' | 'editorTabs' | 'editorActiveTab' | 'editorUi'
>;

function initialAppState(): PersistedAppState {
  return {
    settings: DEFAULT_SETTINGS,
    activeModule: 'dashboard',
    activeProjectId: '',
    layout: { ...DEFAULT_LAYOUT },
    editorTabs: seedEditorTabs,
    editorActiveTab: seedActiveTabs,
    editorUi: { ...DEFAULT_EDITOR_UI },
  };
}

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => ({
      ...initialAppState(),
      dialog: null,
      paletteOpen: false,
      settingsOpen: false,
      setSettingsOpen: (open) => set({ settingsOpen: open }),

      setActiveModule: (module) => set(module === 'settings' ? { settingsOpen: true } : { activeModule: module, settingsOpen: false }),

      setActiveProject: (projectId) => set({ activeProjectId: projectId }),

      updateSettings: (patch) => set((state) => ({ settings: deepMerge(state.settings, patch) })),

      setTheme: (theme) => set((state) => ({ settings: { ...state.settings, theme } })),

      toggleTheme: () =>
        set((state) => ({
          settings: { ...state.settings, theme: state.settings.theme === 'dark' ? 'light' : 'dark' },
        })),

      setLocale: (locale) => set((state) => ({ settings: { ...state.settings, locale } })),

      resetSettings: () => set({ settings: { ...DEFAULT_SETTINGS, shortcuts: { ...DEFAULT_SHORTCUTS } } }),

      setLayout: (patch) => set((state) => ({ layout: { ...state.layout, ...patch } })),

      toggleSidebar: (force) =>
        set((state) => ({
          layout: {
            ...state.layout,
            sidebarCollapsed: force === undefined ? !state.layout.sidebarCollapsed : force,
          },
        })),

      toggleAi: (force) =>
        set((state) => ({
          layout: { ...state.layout, aiOpen: force === undefined ? !state.layout.aiOpen : force },
        })),

      ensureEditorTabs: (projectId, defaults, defaultActiveId) => {
        const state = get();
        if (state.editorTabs[projectId]?.length) return;
        const tabs = defaults.length ? defaults : [{ id: 'layout', kind: 'layout' as const, closable: true }];
        set({
          editorTabs: { ...state.editorTabs, [projectId]: tabs },
          editorActiveTab: {
            ...state.editorActiveTab,
            [projectId]: defaultActiveId ?? tabs[0].id,
          },
        });
      },

      openEditorTab: (projectId, tab, options) => {
        const activate = options?.activate !== false;
        const state = get();
        const existing = state.editorTabs[projectId] ?? [];
        const exists = existing.some((t) => t.id === tab.id);
        const nextTabs = exists
          ? existing.map((t) => (t.id === tab.id ? { ...t, ...tab } : t))
          : [...existing, tab];
        set({
          editorTabs: { ...state.editorTabs, [projectId]: nextTabs },
          editorActiveTab: activate
            ? { ...state.editorActiveTab, [projectId]: tab.id }
            : state.editorActiveTab,
        });
      },

      closeEditorTab: (projectId, tabId, fallbackTab) => {
        const state = get();
        const tabs = state.editorTabs[projectId] ?? [];
        const index = tabs.findIndex((t) => t.id === tabId);
        if (index === -1) return;
        let nextTabs = tabs.filter((t) => t.id !== tabId);
        if (nextTabs.length === 0) {
          if (fallbackTab) nextTabs = [fallbackTab];
          else return;
        }
        const active = state.editorActiveTab[projectId];
        let nextActive = active;
        if (active === tabId) {
          nextActive = nextTabs[Math.min(index, nextTabs.length - 1)].id;
        }
        set({
          editorTabs: { ...state.editorTabs, [projectId]: nextTabs },
          editorActiveTab: { ...state.editorActiveTab, [projectId]: nextActive },
        });
      },

      setActiveEditorTab: (projectId, tabId) =>
        set((state) => ({ editorActiveTab: { ...state.editorActiveTab, [projectId]: tabId } })),

      setEditorUi: (patch) => set((state) => ({ editorUi: { ...state.editorUi, ...patch } })),

      setDialog: (dialog) => set({ dialog }),

      setPaletteOpen: (paletteOpen) => set({ paletteOpen }),

      resetAppState: () => {
        const fresh = initialAppState();
        set({
          ...fresh,
          dialog: null,
          paletteOpen: false,
        });
      },
    }),
    {
      name: 'eastex.app.v1',
      version: 2,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        // V0.4: API keys live only in the local AI service session memory / env.
        // Never persist a key in localStorage, even if a legacy value is still in state.
        settings: {
          ...state.settings,
          ai: { ...state.settings.ai, apiKey: '' },
        },
        activeModule: state.activeModule,
        activeProjectId: state.activeProjectId,
        layout: state.layout,
        editorTabs: state.editorTabs,
        editorActiveTab: state.editorActiveTab,
        editorUi: state.editorUi,
      }),
      migrate: (persistedState) => {
        const persisted = (persistedState ?? {}) as Partial<PersistedAppState>;
        const legacyIds = new Set(['proj-geoanchor', 'proj-lumina', 'proj-sketchmesh']);
        return {
          ...persisted,
          activeProjectId: legacyIds.has(persisted.activeProjectId ?? '') ? '' : persisted.activeProjectId,
          editorTabs: Object.fromEntries(Object.entries(persisted.editorTabs ?? {}).filter(([id]) => !legacyIds.has(id))),
          editorActiveTab: Object.fromEntries(Object.entries(persisted.editorActiveTab ?? {}).filter(([id]) => !legacyIds.has(id))),
          editorUi: { ...DEFAULT_EDITOR_UI, ...(persisted.editorUi ?? {}), selectedFigureId: null, selectedTableId: null },
        };
      },
      merge: (persistedState, currentState) => {
        const persisted = (persistedState ?? {}) as Partial<PersistedAppState>;
        const persistedSettings = persisted.settings ?? ({} as Partial<AppSettings>);
        // V0.4 migration: strip any legacy plaintext AI key from previous versions.
        const rawAi = (persistedSettings as { ai?: Partial<AppSettings['ai']> }).ai;
        const sanitizedPersistedSettings = {
          ...persistedSettings,
          ...(rawAi
            ? {
                ai: {
                  ...rawAi,
                  apiKey: '',
                  ...(rawAi.provider === 'eastex-demo' ? { provider: 'custom', model: '' } : {}),
                },
              }
            : {}),
        } as Partial<AppSettings>;
        return {
          ...currentState,
          ...persisted,
          activeModule: persisted.activeModule === 'settings' ? 'dashboard' : (persisted.activeModule ?? currentState.activeModule),
          settingsOpen: persisted.activeModule === 'settings',
          settings: deepMerge(DEFAULT_SETTINGS, {
            ...sanitizedPersistedSettings,
            shortcuts: { ...DEFAULT_SHORTCUTS, ...(sanitizedPersistedSettings.shortcuts ?? {}) },
          } as DeepPartial<AppSettings>),
          layout: { ...DEFAULT_LAYOUT, ...(persisted.layout ?? {}) },
          editorTabs: { ...seedEditorTabs, ...(persisted.editorTabs ?? {}) },
          editorActiveTab: { ...seedActiveTabs, ...(persisted.editorActiveTab ?? {}) },
          editorUi: { ...DEFAULT_EDITOR_UI, ...(persisted.editorUi ?? {}) },
        };
      },
      onRehydrateStorage: () => () => {
        purgeLegacyAiSecrets();
      },
    },
  ),
);

/**
 * V0.4 security cleanup: older EasyTex versions persisted settings.ai.apiKey in
 * plaintext under localStorage 'eastex.app.v1'. Remove it from the stored blob
 * as soon as the app boots (one-time migration; no key is ever written back).
 */
export function purgeLegacyAiSecrets(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem('eastex.app.v1');
    if (!raw) return;
    const parsed = JSON.parse(raw) as { state?: { settings?: { ai?: Record<string, unknown> } } };
    const ai = parsed?.state?.settings?.ai;
    if (!ai || typeof ai !== 'object') return;
    let changed = false;
    for (const key of ['apiKey', 'api_key', 'key', 'token']) {
      if (key in ai && ai[key] !== '') {
        ai[key] = '';
        changed = true;
      }
    }
    if (changed) localStorage.setItem('eastex.app.v1', JSON.stringify(parsed));
  } catch {
    /* corrupt storage is handled by zustand's own fallback */
  }
}

export function getEditorShortcut(action: ShortcutAction): string | undefined {
  const { settings } = useAppStore.getState();
  if (!settings.shortcutsEnabled) return undefined;
  return settings.shortcuts[action];
}
