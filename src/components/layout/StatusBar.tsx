import { useMemo } from 'react';
import {
  AlertTriangle,
  CircleAlert,
  CircleCheck,
  CircleDot,
  HardDrive,
  LoaderCircle,
  PanelLeft,
  Sparkles,
  Target,
} from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useEditorStore } from '@/store/useEditorStore';
import { useToastStore, toast } from '@/store/useToastStore';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { formatNumber } from '@/lib/format';
import { MODULE_META, moduleHasSidebar } from '@/config/modules';
import { openMainEditor } from '@/lib/navigation';
import { saveAllWithToast } from '@/lib/editorActions';
import { ensureProjectEditorTabs, findMainDocument } from '@/lib/sourceInsert';

export function StatusBar() {
  const { t, locale } = useI18n();
  const activeModule = useAppStore((s) => s.activeModule);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const sidebarCollapsed = useAppStore((s) => s.layout.sidebarCollapsed);
  const aiOpen = useAppStore((s) => s.layout.aiOpen);
  const settings = useAppStore((s) => s.settings);
  const editorTabs = useAppStore((s) => s.editorTabs);
  const editorActiveTab = useAppStore((s) => s.editorActiveTab);
  const editorUi = useAppStore((s) => s.editorUi);
  const project = useProjectStore((s) => s.projects.find((p) => p.id === activeProjectId) ?? s.projects[0]);
  const documents = useProjectStore((s) => s.documents);
  const compile = useEditorStore((s) => s.compile);
  const cursor = useEditorStore((s) => s.cursor);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const toggleAi = useAppStore((s) => s.toggleAi);
  const setLocale = useAppStore((s) => s.setLocale);
  const setActiveModule = useAppStore((s) => s.setActiveModule);
  const setEditorUi = useAppStore((s) => s.setEditorUi);
  const setCompile = useEditorStore((s) => s.setCompile);

  const projectDocs = useMemo(() => documents.filter((d) => d.projectId === activeProjectId), [documents, activeProjectId]);
  const activeTabs = editorTabs[activeProjectId] ?? [];
  const activeTab = activeTabs.find((tab) => tab.id === editorActiveTab[activeProjectId]);
  const mainDoc = findMainDocument(activeProjectId, documents);
  const activeFileDoc = activeTab?.kind === 'file' ? projectDocs.find((d) => d.id === activeTab.fileId) : undefined;
  const doc = activeFileDoc ?? mainDoc;

  const isEditor = activeModule === 'editor';
  const meta = MODULE_META[activeModule];
  const langLabel =
    doc?.language === 'latex'
      ? t('status.lang.latex')
      : doc?.language === 'bibtex'
        ? t('status.lang.bibtex')
        : doc?.language === 'markdown'
          ? t('status.lang.markdown')
          : t('status.lang.text');

  const cursorLine = cursor && doc && cursor.documentId === doc.id ? cursor.line : 1;
  const cursorCol = cursor && doc && cursor.documentId === doc.id ? cursor.column : 1;

  const compileMeta =
    compile.status === 'compiling'
      ? { icon: LoaderCircle, label: t('status.compileCompiling'), cls: 'text-accent', spin: true }
      : compile.status === 'success'
        ? { icon: CircleCheck, label: t('status.compileSuccess'), cls: 'text-ok', spin: false }
        : compile.status === 'warning'
          ? { icon: AlertTriangle, label: t('status.compileWarning'), cls: 'text-warn', spin: false }
          : compile.status === 'error'
            ? { icon: CircleAlert, label: t('status.compileError'), cls: 'text-danger', spin: false }
            : compile.status === 'cancelled'
              ? { icon: CircleAlert, label: t('status.compileCancelled'), cls: 'text-muted', spin: false }
              : compile.status === 'timeout'
                ? { icon: CircleAlert, label: t('status.compileTimeout'), cls: 'text-danger', spin: false }
                : { icon: CircleDot, label: t('status.compileReady'), cls: 'text-muted', spin: false };
  const CompileIcon = compileMeta.icon;
  const compileSuffix =
    compile.status === 'idle' || compile.status === 'compiling'
      ? null
      : compile.compileSource === 'demo'
        ? t('status.demoBuild')
        : compile.compileSource === 'local'
          ? t('status.realBuild')
          : null;
  const compileTitle =
    (compile.compileSource === 'demo' ? t('status.demoCompileHint') : t('status.realCompileHint')) +
    (compile.stale ? ' · ' + t('status.stalePdf') : '');

  const handleCompileClick = () => {
    ensureProjectEditorTabs(activeProjectId);
    setActiveModule('editor');
    const tabs = useAppStore.getState().editorTabs[activeProjectId] ?? [];
    const activeId = useAppStore.getState().editorActiveTab[activeProjectId];
    const current = tabs.find((tab) => tab.id === activeId);
    if (!current || current.kind !== 'file') openMainEditor(activeProjectId);
    setEditorUi({ compileOpen: !useAppStore.getState().editorUi.compileOpen });
  };

  const cyclePage = () => {
    const pages = Math.max(1, compile.pages || 2);
    const next = compile.currentPage >= pages ? 1 : compile.currentPage + 1;
    setCompile({ currentPage: next });
  };

  const handleLocale = () => {
    const next = locale === 'zh' ? 'en' : 'zh';
    setLocale(next);
    toast({
      kind: 'info',
      title: next === 'en' ? 'Interface language switched to English' : '界面语言已切换为简体中文',
    });
  };

  const handleSave = () => {
    void saveAllWithToast();
  };

  const projectStatus = project ? t('project.status.' + project.status) : '';
  const statusDot =
    project?.status === 'writing'
      ? 'bg-accent'
      : project?.status === 'experiments'
        ? 'bg-teal'
        : project?.status === 'submission'
          ? 'bg-warn'
          : 'bg-violet';

  return (
    <footer
      data-testid="status-bar"
      className="relative z-40 flex h-6 shrink-0 select-none items-center justify-between gap-2 border-t border-line bg-[var(--statusbar)] pl-1 pr-1.5 text-[10.5px] text-muted"
    >
      <div className="flex min-w-0 items-center gap-0.5">
        {moduleHasSidebar(activeModule) ? (
          <button
            type="button"
            onClick={() => toggleSidebar()}
            title={sidebarCollapsed ? t('sidebar.expand') : t('sidebar.collapse')}
            aria-label={sidebarCollapsed ? t('sidebar.expand') : t('sidebar.collapse')}
            aria-pressed={!sidebarCollapsed}
            data-testid="status-sidebar-toggle"
            className="flex h-[20px] w-6 items-center justify-center rounded-sm text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
          >
            <PanelLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : null}
        {project ? (
          <button
            type="button"
            onClick={() => useAppStore.getState().setActiveModule('dashboard')}
            title={t('status.projectStatus')}
            data-testid="status-project"
            className="flex h-[20px] min-w-0 items-center gap-1.5 rounded-sm px-1.5 transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
          >
            <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', statusDot)} aria-hidden="true" />
            <span className="max-w-[110px] truncate font-medium text-ink-2">{project.name}</span>
            <span className="hidden truncate text-faint sm:inline">· {projectStatus}</span>
          </button>
        ) : null}
        <span className="mx-0.5 h-3 w-px bg-line" aria-hidden="true" />

        {isEditor ? (
          <>
            <span className="flex min-w-0 items-center gap-1.5 px-1.5" data-testid="status-file">
              <span className="max-w-[120px] truncate font-medium text-ink-2">{doc?.name ?? t('status.noDocument')}</span>
              {doc ? (
                <>
                  <span className="hidden text-faint md:inline" data-testid="status-language">{langLabel}</span>
                  <span className="hidden text-faint lg:inline" data-testid="status-encoding">UTF-8</span>
                </>
              ) : null}
            </span>
            {doc && activeTab?.kind !== 'table' && activeTab?.kind !== 'layout' ? (
              <>
                <span className="mx-0.5 h-3 w-px bg-line" aria-hidden="true" />
                <span className="hidden items-center gap-1 px-1.5 font-mono text-[10px] tabular-nums text-muted md:flex" data-testid="status-cursor">
                  {t('status.ln')} {cursorLine}, {t('status.colShort')} {cursorCol}
                </span>
              </>
            ) : null}
            <span className="mx-0.5 h-3 w-px bg-line" aria-hidden="true" />
          </>
        ) : (
          <>
            <span className="flex min-w-0 items-center gap-1.5 px-1.5" data-testid="status-module">
              <meta.icon className="h-3 w-3 text-faint" aria-hidden="true" />
              <span className="truncate font-medium text-ink-2">{t(meta.labelKey)}</span>
              <span className="hidden text-faint sm:inline">· {t('status.localOnly')}</span>
            </span>
            <span className="mx-0.5 h-3 w-px bg-line" aria-hidden="true" />
          </>
        )}

        <button
          type="button"
          onClick={handleCompileClick}
          title={t('status.openCompileLog') + ' · ' + compileTitle}
          data-testid="status-compile"
          data-status={compile.status}
          data-source={compile.compileSource ?? 'none'}
          data-stale={compile.stale ? '1' : '0'}
          className={cn(
            'flex h-[20px] items-center gap-1.5 rounded-sm px-1.5 transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
            compileMeta.cls,
          )}
        >
          <CompileIcon className={cn('h-3 w-3', compileMeta.spin && 'animate-spin-slow')} aria-hidden="true" />
          <span className="font-medium">{compileMeta.label}</span>
          {compileSuffix ? <span className="hidden text-faint xl:inline">· {compileSuffix}</span> : null}
          {compile.stale ? <span className="hidden text-warn xl:inline">· {t('status.stalePdf')}</span> : null}
        </button>

        <span className="mx-0.5 h-3 w-px bg-line" aria-hidden="true" />
        <button
          type="button"
          onClick={cyclePage}
          title={t('status.pageLabel')}
          data-testid="status-page"
          className="flex h-[20px] items-center gap-1 rounded-sm px-1.5 font-mono text-[10px] tabular-nums transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
        >
          <span className="text-faint">{t('status.page')}</span>
          <span className="text-ink-2">{Math.min(compile.currentPage, Math.max(1, compile.pages))}</span>
          <span className="text-faint">/</span>
          <span>{Math.max(1, compile.pages)}</span>
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        {isEditor && project ? (
          <>
            <span className="hidden items-center gap-1 px-1.5 tabular-nums text-faint lg:flex">
              {formatNumber(project.wordCount, locale)} {t('status.words')}
            </span>
            <span className="mx-0.5 hidden h-3 w-px bg-line lg:block" aria-hidden="true" />
          </>
        ) : null}
        <button
          type="button"
          onClick={handleLocale}
          title={t('status.toggleLocale')}
          data-testid="status-locale"
          className="flex h-[20px] items-center gap-1 rounded-sm px-1.5 transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
        >
          <span className="font-mono text-[9.5px] font-medium">{locale === 'zh' ? '中 / EN' : 'EN / 中'}</span>
        </button>
        <span className="mx-0.5 h-3 w-px bg-line" aria-hidden="true" />
        <button
          type="button"
          onClick={() => toggleAi()}
          title={t('status.toggleAi')}
          aria-pressed={aiOpen}
          data-testid="status-ai"
          className={cn(
            'flex h-[20px] items-center gap-1 rounded-sm px-1.5 transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
            aiOpen ? 'text-accent' : 'text-muted',
          )}
        >
          <Sparkles className="h-3 w-3" aria-hidden="true" />
          <span>{t('status.aiDemo')}</span>
        </button>
        <span className="mx-0.5 h-3 w-px bg-line" aria-hidden="true" />
        <button
          type="button"
          onClick={handleSave}
          title={t('status.savedTooltip')}
          data-testid="status-save"
          className="flex h-[20px] items-center gap-1 rounded-sm px-1.5 transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
        >
          <HardDrive className="h-3 w-3 text-ok" aria-hidden="true" />
          <span className="hidden sm:inline">{t('status.saved')}</span>
        </button>
      </div>
    </footer>
  );
}
