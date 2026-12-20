import { Suspense, lazy, useEffect, useRef, type ComponentType, type LazyExoticComponent } from 'react';
import { LoaderCircle, Settings, Sparkles } from 'lucide-react';
import { Modal } from '@/components/ui';
import type { ModuleId } from '@/types';
import { useAppStore } from '@/store/useAppStore';
import { useI18n } from '@/i18n';
import { MODULE_META, moduleHasSidebar } from '@/config/modules';
import { eventToCombo } from '@/lib/shortcuts';
import { MenuBar } from './MenuBar';
import { ActivityBar } from './ActivityBar';
import { Sidebar } from './Sidebar';
import { ResizeHandle } from './ResizeHandle';
import { StatusBar } from './StatusBar';
import { CommandPalette } from './CommandPalette';
import { Dialogs } from './Dialogs';
import { Toaster } from './Toaster';
import { ErrorBoundary } from './ErrorBoundary';
import { AIAssistant } from '@/components/ai/AIAssistant';
import { saveAllWithToast } from '@/lib/editorActions';
import { initializeProjectFiles } from '@/lib/projectFiles';
import { useToastStore } from '@/store/useToastStore';
import { useCollabStore } from '@/store/useCollabStore';

const MODULE_COMPONENTS: Record<ModuleId, LazyExoticComponent<ComponentType>> = {
  dashboard: lazy(() => import('@/modules/dashboard/Dashboard')),
  editor: lazy(() => import('@/modules/editor/EditorWorkspace')),
  literature: lazy(() => import('@/modules/literature/LiteratureWorkspace')),
  experiment: lazy(() => import('@/modules/experiment/ExperimentWorkspace')),
  figure: lazy(() => import('@/modules/figure/FigureWorkspace')),
  venue: lazy(() => import('@/modules/venue/VenueWorkspace')),
  review: lazy(() => import('@/modules/review/ReviewWorkspace')),
  settings: lazy(() => import('@/modules/settings/SettingsWorkspace')),
};

const SettingsDialogContent = MODULE_COMPONENTS.settings;
const CollabWorkspace = lazy(() => import('@/modules/collab/CollabWorkspace').then((module) => ({ default: module.CollabWorkspace })));

function ModuleSkeleton({ label }: { label: string }) {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-center" data-testid="module-loading">
      <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-line bg-surface text-accent shadow-sm">
        <LoaderCircle className="h-4.5 w-4.5 animate-spin-slow" aria-hidden="true" />
      </div>
      <div className="text-[12px] font-medium text-ink-2">{label}</div>
      <div className="h-1 w-28 overflow-hidden rounded-full bg-surface-3">
        <div className="h-full w-1/2 animate-pulse-soft rounded-full bg-accent/70" />
      </div>
    </div>
  );
}

export function AppShell() {
  const { t, locale } = useI18n();
  const activeModule = useAppStore((s) => s.activeModule);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const layout = useAppStore((s) => s.layout);
  const setLayout = useAppStore((s) => s.setLayout);
  const settings = useAppStore((s) => s.settings);
  const dialog = useAppStore((s) => s.dialog);
  const paletteOpen = useAppStore((s) => s.paletteOpen);
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const collabOpen = useCollabStore((s) => s.open);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const autoCollapsedRef = useRef(false);

  // Boot the V0.2 local-service + project filesystem bridge (hydrates seed
  // documents, real figure PDFs and autosave subscriptions).
  useEffect(() => {
    void initializeProjectFiles();
  }, []);

  // Sync document chrome with store settings.
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = settings.theme;
    root.lang = locale === 'zh' ? 'zh-CN' : 'en';
    root.dataset.reduceMotion = settings.reduceMotion ? 'true' : 'false';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', settings.theme === 'dark' ? '#0b0e13' : '#f7f8fa');
  }, [settings.theme, settings.reduceMotion, locale]);

  useEffect(() => {
    const meta = MODULE_META[activeModule];
    document.title = t(meta.labelKey) + ' · EasyTex';
  }, [activeModule, t]);

  // Preload the editor chunk so menu/command-palette actions land immediately.
  useEffect(() => {
    const preload = () => {
      void import('@/modules/editor/EditorWorkspace');
    };
    const w = window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number };
    if (typeof w.requestIdleCallback === 'function') {
      const id = w.requestIdleCallback(preload, { timeout: 1800 });
      return () => {
        const cancel = (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
        if (cancel) cancel(id);
      };
    }
    const timer = window.setTimeout(preload, 900);
    return () => window.clearTimeout(timer);
  }, []);

  // Conform to narrower desktop windows: collapse the AI panel under 1180px once.
  useEffect(() => {
    if (autoCollapsedRef.current) return;
    autoCollapsedRef.current = true;
    if (window.innerWidth < 1180 && useAppStore.getState().layout.aiOpen) {
      setLayout({ aiOpen: false });
    }
  }, [setLayout]);

  // Global shortcuts (customizable in Settings).
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.repeat) return;
      const state = useAppStore.getState();
      if (!state.settings.shortcutsEnabled) return;
      if (state.paletteOpen || state.dialog) return;
      const combo = eventToCombo(event).toLowerCase();
      const sc = state.settings.shortcuts;
      if (combo === sc.commandPalette.toLowerCase()) {
        event.preventDefault();
        state.setPaletteOpen(true);
        return;
      }
      if (combo === sc.save.toLowerCase()) {
        event.preventDefault();
        saveAllWithToast();
        return;
      }
      if (combo === sc.toggleTheme.toLowerCase()) {
        event.preventDefault();
        const next = state.settings.theme === 'dark' ? 'light' : 'dark';
        state.setTheme(next);
        useToastStore.getState().push({
          kind: 'info',
          title: state.settings.locale === 'zh' ? '已切换主题' : 'Theme changed',
          description: next === 'dark' ? (state.settings.locale === 'zh' ? '深色' : 'Dark') : (state.settings.locale === 'zh' ? '浅色' : 'Light'),
        });
        return;
      }
      if (combo === sc.toggleSidebar.toLowerCase()) {
        event.preventDefault();
        if (moduleHasSidebar(state.activeModule)) state.toggleSidebar();
        return;
      }
      if (combo === sc.toggleAi.toLowerCase()) {
        event.preventDefault();
        state.toggleAi();
        return;
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const ActiveModule = MODULE_COMPONENTS[activeModule];
  const meta = MODULE_META[activeModule];

  if (collabOpen) {
    return (
      <ErrorBoundary resetKey="collab">
        <Suspense fallback={<div className="flex h-full w-full items-center justify-center bg-canvas text-[12px] text-muted" data-testid="collab-loading">正在加载协作工作台…</div>}>
          <CollabWorkspace onClose={() => useCollabStore.getState().setOpen(false)} />
        </Suspense>
      </ErrorBoundary>
    );
  }

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden bg-canvas text-ink"
      data-testid="app-shell"
      data-module={activeModule}
      data-project={activeProjectId}
    >
      <MenuBar />
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <ActivityBar />
        {moduleHasSidebar(activeModule) && !layout.sidebarCollapsed ? (
          <>
            <Sidebar />
            <ResizeHandle
              value={layout.sidebarWidth}
              min={196}
              max={400}
              defaultWidth={236}
              direction="sidebar"
              onChange={(value) => setLayout({ sidebarWidth: value })}
              label={t('sidebar.resize')}
              testId="resizer-sidebar"
            />
          </>
        ) : null}

        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-center" aria-label={t(meta.labelKey)}>
          <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
            <ErrorBoundary resetKey={activeModule}>
              <Suspense fallback={<ModuleSkeleton label={t(meta.labelKey)} />}>
                <ActiveModule />
              </Suspense>
            </ErrorBoundary>
          </div>
        </main>

        {layout.aiOpen ? (
          <>
            <ResizeHandle
              value={layout.aiWidth}
              min={284}
              max={480}
              defaultWidth={316}
              direction="ai"
              onChange={(value) => setLayout({ aiWidth: value })}
              label={t('ai.resize')}
              testId="resizer-ai"
            />
            <AIAssistant />
          </>
        ) : (
          <aside
            data-testid="ai-rail"
            aria-label={t('ai.title')}
            className="flex h-full w-9 shrink-0 flex-col items-center justify-between border-l border-line bg-panel py-2"
          >
            <button
              type="button"
              onClick={() => useAppStore.getState().toggleAi(true)}
              aria-label={t('ai.expandPanel')}
              title={t('ai.expandPanel')}
              data-testid="ai-rail-open"
              className="group relative flex h-8 w-7 items-center justify-center rounded-md text-accent transition-colors hover:bg-accent-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-warn" aria-hidden="true" />
              <span className="pointer-events-none absolute right-[calc(100%+7px)] top-1/2 z-[80] -translate-y-1/2 whitespace-nowrap rounded-md border border-line-strong bg-panel px-2.5 py-1.5 text-[11.5px] font-medium text-ink opacity-0 shadow-[var(--shadow-md)] transition-opacity group-hover:opacity-100">
                {t('ai.expandPanel')}
              </span>
            </button>
            <span className="rotate-180 select-none text-[9px] font-semibold uppercase tracking-[0.16em] text-faint [writing-mode:vertical-rl]">
              {t('ai.title')}
            </span>
          </aside>
        )}
      </div>
      <StatusBar />
      <CommandPalette />
      {settingsOpen ? (
        <Modal open onClose={() => setSettingsOpen(false)} title={t('settings.title')} icon={<Settings className="h-4 w-4" />} size="xl" className="h-[min(680px,85vh)]" bodyClassName="overflow-hidden p-0">
          <ErrorBoundary resetKey="settings">
            <Suspense fallback={<ModuleSkeleton label={t('settings.title')} />}>
              <SettingsDialogContent />
            </Suspense>
          </ErrorBoundary>
        </Modal>
      ) : null}
      <Dialogs />
      <Toaster />
    </div>
  );
}
