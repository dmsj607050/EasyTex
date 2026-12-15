import { useMemo, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  BookMarked,
  BookOpen,
  Braces,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDot,
  ClipboardCheck,
  Clock3,
  FileCode2,
  FileText,
  FlaskConical,
  Folder,
  FolderOpen,
  Gauge,
  Image as ImageIcon,
  Info,
  Keyboard,
  Languages,
  LayoutDashboard,
  LayoutGrid,
  Library,
  ListChecks,
  Moon,
  PanelTop,
  Plus,
  Settings,
  Sparkles,
  Sun,
  Table2,
  Target,
  Upload,
} from 'lucide-react';
import type { Document, Experiment, Figure, ModuleId, PaperTable, Project, Reference, Submission, Task, Venue } from '@/types';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useI18n } from '@/i18n';
import { Badge, Button, Kbd } from '@/components/ui';
import { cn } from '@/lib/cn';
import { daysUntil, formatDate, formatDeadline } from '@/lib/format';
import { fieldLabel } from '@/data/taxonomy';
import {
  navigateTo,
  openDocumentTab,
  openEditorAtLine,
  openLayoutTab,
  openMainEditor,
  openTableTab,
  switchProject,
} from '@/lib/navigation';
import { prettyCombo } from '@/lib/shortcuts';
import { findMainDocument } from '@/lib/sourceInsert';
import { ProjectFileExplorer } from '@/modules/editor/ProjectFileExplorer';
import { dispatchLiteratureEvent, waitForElement, LITERATURE_WORKSPACE_SELECTOR } from '@/lib/eventBridge';

/* ----------------------------- primitives ----------------------------- */

function Section({
  title,
  icon: Icon,
  count,
  defaultOpen = true,
  action,
  children,
  testId,
}: {
  title: string;
  icon?: React.ComponentType<{ className?: string }>;
  count?: number;
  defaultOpen?: boolean;
  action?: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="border-b border-line/70 py-1" data-testid={testId}>
      <div className="flex items-center gap-1 px-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm px-1 py-1.5 text-left text-[10px] font-semibold uppercase tracking-[0.08em] text-faint transition-colors hover:text-ink-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
        >
          {open ? <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" /> : <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />}
          {Icon ? <Icon className="h-3 w-3 shrink-0" aria-hidden="true" /> : null}
          <span className="truncate">{title}</span>
          {typeof count === 'number' ? (
            <span className="ml-0.5 rounded-sm bg-surface-2 px-1 font-mono text-[9.5px] font-medium normal-case tracking-normal text-muted">{count}</span>
          ) : null}
        </button>
        {action}
      </div>
      {open ? <div className="px-1.5 pb-1.5">{children}</div> : null}
    </section>
  );
}

function SidebarNote({ children }: { children: ReactNode }) {
  return (
    <div className="mx-2.5 my-2 rounded-md border border-dashed border-line px-2.5 py-2 text-[10.5px] leading-relaxed text-faint">
      {children}
    </div>
  );
}

function NavRow({
  icon: Icon,
  label,
  meta,
  active,
  onClick,
  testId,
  title,
}: {
  icon?: React.ComponentType<{ className?: string }>;
  label: string;
  meta?: ReactNode;
  active?: boolean;
  onClick: () => void;
  testId?: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      data-testid={testId}
      onClick={onClick}
      className={cn(
        'group flex w-full items-center gap-2 rounded-md px-2 py-[5px] text-left text-[12px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
        active ? 'bg-accent-soft text-accent' : 'text-ink-2 hover:bg-surface-2 hover:text-ink',
      )}
    >
      {Icon ? <Icon className={cn('h-3.5 w-3.5 shrink-0', active ? 'text-accent' : 'text-muted group-hover:text-ink')} aria-hidden="true" /> : null}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {meta ? <span className="shrink-0 text-[10px] text-faint">{meta}</span> : null}
    </button>
  );
}

/* ----------------------------- shared helpers ----------------------------- */

function statusLabel(taskStatus: string, t: (k: string) => string) {
  return t('project.status.' + (taskStatus === 'writing' ? 'writing' : 'writing'));
}

function projectStatusTone(status: Project['status']) {
  switch (status) {
    case 'writing':
      return 'accent' as const;
    case 'experiments':
      return 'teal' as const;
    case 'submission':
      return 'warn' as const;
    case 'revision':
      return 'violet' as const;
  }
}

function submissionStatusLabel(status: Submission['status'], t: (key: string) => string): string {
  return t('submission.status.' + status);
}

/* ----------------------------- Dashboard ----------------------------- */

function DashboardSidebar() {
  const { t, locale } = useI18n();
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const projects = useProjectStore((s) => s.projects);
  const refs = useProjectStore((s) => s.references);
  const experiments = useProjectStore((s) => s.experiments);
  const tasks = useProjectStore((s) => s.tasks);
  const tables = useProjectStore((s) => s.tables);
  const project = projects.find((p) => p.id === activeProjectId) ?? projects[0];
  const projectRefs = refs.filter((r) => r.projectId === activeProjectId);
  const projectExps = experiments.filter((e) => e.projectId === activeProjectId);
  const projectTasks = tasks.filter((x) => x.projectId === activeProjectId && x.status !== 'done');
  const projectTables = tables.filter((tb) => tb.projectId === activeProjectId);
  const days = daysUntil(project?.deadline);

  const quick = [
    { id: 'editor', icon: ListChecks, label: t('sidebar.openEditor'), hint: projectTasks.length + ' ' + t('sidebar.tasks'), onClick: () => openMainEditor(activeProjectId) },
    { id: 'literature', icon: BookOpen, label: t('sidebar.openLibrary'), hint: projectRefs.length + ' ' + t('sidebar.refs'), onClick: () => navigateTo('literature') },
    { id: 'experiment', icon: FlaskConical, label: t('sidebar.openExperiment'), hint: projectExps.length + ' ' + t('sidebar.exps'), onClick: () => navigateTo('experiment') },
    { id: 'venue', icon: Target, label: t('sidebar.openVenue'), hint: project?.targetVenue ?? '', onClick: () => navigateTo('venue') },
  ];

  return (
    <div>
      {project ? (
        <div className="p-2.5">
          <div className="rounded-lg border border-line bg-surface/60 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="eyebrow">{t('sidebar.currentProject')}</span>
              <span className="h-2 w-2 rounded-full" style={{ background: project.color }} aria-hidden="true" />
            </div>
            <button
              type="button"
              onClick={() => openMainEditor(project.id)}
              className="mt-1.5 block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <div className="truncate text-[13px] font-semibold text-ink hover:text-accent">{project.name}</div>
              <div className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-muted">{project.title}</div>
            </button>
            <div className="mt-2 flex items-center justify-between text-[10.5px] text-faint">
              <span>{t('sidebar.target')} · {project.targetVenue}</span>
              {days !== null ? <span>{days >= 0 ? days + 'd' : t('sidebar.demo')}</span> : null}
            </div>
            <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-3">
              <div className="h-full rounded-full bg-accent" style={{ width: Math.min(100, project.progress) + '%' }} />
            </div>
          </div>
        </div>
      ) : null}

      <Section title={t('sidebar.quickLinks')} icon={LayoutGrid} testId="sidebar-quick-links">
        <div className="grid grid-cols-2 gap-1">
          {quick.map((q) => {
            const Icon = q.icon;
            return (
              <button
                key={q.id}
                type="button"
                onClick={q.onClick}
                className="group flex flex-col gap-1 rounded-md border border-line/70 bg-surface/40 p-2 text-left transition-colors hover:border-line-strong hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <Icon className="h-3.5 w-3.5 text-muted group-hover:text-accent" aria-hidden="true" />
                <span className="text-[11px] font-medium leading-tight text-ink-2">{q.label}</span>
                <span className="truncate text-[10px] text-faint">{q.hint}</span>
              </button>
            );
          })}
        </div>
      </Section>

      <Section title={t('sidebar.recentProjects')} icon={FolderOpen} count={projects.length} testId="sidebar-recent-projects">
        {projects.map((p) => (
          <NavRow
            key={p.id}
            icon={CircleDot}
            label={p.name}
            meta={p.progress + '%'}
            active={p.id === activeProjectId}
            onClick={() => switchProject(p.id)}
            testId={'sidebar-project-' + p.id}
            title={p.title}
          />
        ))}
        <button
          type="button"
          onClick={() => useAppStore.getState().setDialog('new-project')}
          className="mt-1 flex w-full items-center gap-2 rounded-md border border-dashed border-line-strong px-2 py-[5px] text-[11.5px] text-muted transition-colors hover:border-accent-line hover:text-accent"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          {t('menu.newProject')}
        </button>
      </Section>

      <Section title={t('sidebar.stats')} icon={Gauge} defaultOpen={false}>
        <div className="grid grid-cols-2 gap-1.5 px-1 py-0.5 text-[11px]">
          {[
            { label: t('sidebar.refs'), value: projectRefs.length },
            { label: t('sidebar.exps'), value: projectExps.length },
            { label: t('sidebar.tasks'), value: projectTasks.length },
            { label: t('sidebar.tables'), value: projectTables.length },
          ].map((s) => (
            <div key={s.label} className="rounded-md bg-surface/50 px-2 py-1.5">
              <div className="font-mono text-[13px] font-medium tabular-nums text-ink">{s.value}</div>
              <div className="text-[10px] text-faint">{s.label}</div>
            </div>
          ))}
        </div>
      </Section>

      <SidebarNote>{t('sidebar.prototypeNote')}</SidebarNote>
    </div>
  );
}

/* ----------------------------- Editor ----------------------------- */

interface OutlineEntry {
  title: string;
  level: number;
  line: number;
}

function parseOutline(content: string): OutlineEntry[] {
  const result: OutlineEntry[] = [];
  const lines = content.split('\n');
  let inComment = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!inComment && line.includes('\\begin{comment}')) {
      inComment = true;
      continue;
    }
    if (inComment) {
      if (line.includes('\\end{comment}')) inComment = false;
      continue;
    }
    const match = line.match(/^\s*\\(section|subsection|subsubsection)(?:\*)?\{([^}]*)\}/);
    if (match) {
      const level = match[1] === 'section' ? 0 : match[1] === 'subsection' ? 1 : 2;
      result.push({ title: match[2].replace(/\\[a-zA-Z]+\{([^}]*)\}/g, '$1').trim(), level, line: i + 1 });
    }
  }
  return result;
}

function docIcon(doc: Document) {
  if (doc.kind === 'bib') return Braces;
  if (doc.kind === 'markdown') return FileText;
  if (doc.kind === 'figure-tex' || doc.kind === 'table-tex') return FileCode2;
  return FileCode2;
}

function EditorSidebar() {
  const { t } = useI18n();
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const editorTabs = useAppStore((s) => s.editorTabs);
  const editorActiveTab = useAppStore((s) => s.editorActiveTab);
  const selectedFigureId = useAppStore((s) => s.editorUi.selectedFigureId);
  const docs = useProjectStore((s) => s.documents);
  const tables = useProjectStore((s) => s.tables);
  const figures = useProjectStore((s) => s.figures);
  const projectMainFile = useProjectStore((s) => s.projects.find((p) => p.id === activeProjectId)?.mainFile);

  const projectDocs = useMemo(() => docs.filter((d) => d.projectId === activeProjectId), [docs, activeProjectId]);
  const projectTables = useMemo(() => tables.filter((tb) => tb.projectId === activeProjectId), [tables, activeProjectId]);
  const projectFigures = useMemo(() => figures.filter((fg) => fg.projectId === activeProjectId), [figures, activeProjectId]);
  // Outline follows project.mainFile (falling back to main.tex / the first .tex).
  const mainDoc = useMemo(
    () => findMainDocument(activeProjectId, projectDocs),
    // projectMainFile is a dependency so the outline refreshes when the main entry changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeProjectId, projectDocs, projectMainFile],
  );
  const outline = useMemo(() => parseOutline(mainDoc?.content ?? ''), [mainDoc?.content]);
  const activeTabs = editorTabs[activeProjectId] ?? [];
  const activeId = editorActiveTab[activeProjectId];
  const activeTab = activeTabs.find((tab) => tab.id === activeId);

  return (
    <div>
      <ProjectFileExplorer />

      <Section title={t('sidebar.outline')} icon={ListChecks} count={outline.length} testId="sidebar-outline">
        {outline.length === 0 ? (
          <div className="px-2 py-1.5 text-[11px] text-faint">{t('sidebar.noOutline')}</div>
        ) : (
          outline.map((entry) => (
            <button
              key={entry.line + '-' + entry.title}
              type="button"
              onClick={() => {
                if (mainDoc) openEditorAtLine(activeProjectId, mainDoc.id, entry.line);
              }}
              title={entry.title + ' · L' + entry.line}
              className={cn(
                'flex w-full items-center gap-1.5 rounded-md py-[5px] pr-2 text-left text-[11.5px] transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                entry.level === 0 ? 'font-medium text-ink-2' : 'text-muted',
              )}
              style={{ paddingLeft: 8 + entry.level * 12 }}
            >
              {entry.level === 0 ? <span className="h-1 w-1 shrink-0 rounded-full bg-accent/70" aria-hidden="true" /> : <span className="h-px w-2 shrink-0 bg-line-strong" aria-hidden="true" />}
              <span className="min-w-0 flex-1 truncate">{entry.title}</span>
              <span className="shrink-0 font-mono text-[9.5px] text-faint">{entry.line}</span>
            </button>
          ))
        )}
      </Section>

      {projectTables.length > 0 ? (
        <Section title={t('sidebar.tables')} icon={Table2} count={projectTables.length} testId="sidebar-tables">
          {projectTables.map((table, index) => {
            const active = activeTab?.kind === 'table' && activeTab.tableId === table.id;
            return (
              <NavRow
                key={table.id}
                icon={Table2}
                label={t('sidebar.tableLabel', { index: index + 1 }, 'Table ' + (index + 1)) + ' · ' + table.label.replace(/^tab:/, '')}
                active={active}
                onClick={() => openTableTab(activeProjectId, table.id)}
                testId={'sidebar-table-' + table.id}
                title={table.caption}
              />
            );
          })}
        </Section>
      ) : null}

      <Section title={t('sidebar.figures')} icon={ImageIcon} count={projectFigures.length} testId="sidebar-figures">
        {projectFigures.length === 0 ? (
          <div className="px-2 py-1.5 text-[11px] text-faint">{t('sidebar.noFigures')}</div>
        ) : (
          projectFigures.map((fig, index) => {
            const active = activeTab?.kind === 'layout' && selectedFigureId === fig.id;
            return (
              <button
                key={fig.id}
                type="button"
                data-testid={'sidebar-figure-' + fig.id}
                onClick={() => {
                  useAppStore.getState().setEditorUi({ selectedFigureId: fig.id });
                  openLayoutTab(activeProjectId);
                }}
                title={fig.caption}
                className={cn(
                  'group flex w-full items-center gap-2 rounded-md px-2 py-[5px] text-left text-[11.5px] transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                  active ? 'bg-accent-soft text-accent' : 'text-ink-2',
                )}
              >
                <span className="flex h-7 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[4px] border border-line bg-paper">
                  {fig.assetUrl ? (
                    <img src={fig.assetUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
                  ) : (
                    <ImageIcon className="h-3.5 w-3.5 text-paper-muted" aria-hidden="true" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{'Fig. ' + (index + 1) + ' · ' + fig.name}</span>
                  <span className="block truncate text-[10px] text-faint">{fig.label}</span>
                </span>
              </button>
            );
          })
        )}
        <button
          type="button"
          onClick={() => openLayoutTab(activeProjectId)}
          className="mt-1 flex w-full items-center gap-2 rounded-md border border-dashed border-line-strong px-2 py-[5px] text-[11.5px] text-muted transition-colors hover:border-accent-line hover:text-accent"
        >
          <PanelTop className="h-3.5 w-3.5" aria-hidden="true" />
          {t('sidebar.openLayout')}
        </button>
      </Section>
    </div>
  );
}

/* ----------------------------- Literature ----------------------------- */

function LiteratureSidebar() {
  const { t } = useI18n();
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const refs = useProjectStore((s) => s.references);
  const terms = useProjectStore((s) => s.terms);
  const projectRefs = refs.filter((r) => r.projectId === activeProjectId);
  const projectTerms = terms.filter((x) => x.projectId === activeProjectId);
  const reading = projectRefs.filter((r) => r.status === 'reading' || r.status === 'unread');
  const pendingTerms = projectTerms.filter((x) => x.status !== 'approved');

  const openTab = (tab: 'library' | 'terms') => {
    navigateTo('literature');
    dispatchLiteratureEvent({ tab });
  };

  return (
    <div>
      <div className="grid grid-cols-2 gap-1.5 p-2.5">
        {[
          { label: t('sidebar.refs'), value: projectRefs.length, tone: 'text-ink' },
          { label: t('sidebar.reading'), value: projectRefs.filter((r) => r.status === 'reading').length, tone: 'text-accent' },
          { label: t('sidebar.terms'), value: projectTerms.length, tone: 'text-ink' },
          { label: t('sidebar.pendingTerms'), value: pendingTerms.length, tone: pendingTerms.length ? 'text-warn' : 'text-ok' },
        ].map((item) => (
          <div key={item.label} className="rounded-md border border-line/70 bg-surface/50 px-2.5 py-2">
            <div className={cn('font-mono text-[16px] font-medium leading-none tabular-nums', item.tone)}>{item.value}</div>
            <div className="mt-1 text-[10px] text-faint">{item.label}</div>
          </div>
        ))}
      </div>
      <Section title={t('sidebar.quickLinks')} icon={LayoutGrid} testId="sidebar-lit-nav">
        <NavRow icon={BookOpen} label={t('sidebar.openLibrary')} meta={projectRefs.length} onClick={() => openTab('library')} testId="sidebar-open-library" />
        <NavRow icon={BookMarked} label={t('sidebar.openTerms')} meta={projectTerms.length} onClick={() => openTab('terms')} testId="sidebar-open-terms" />
      </Section>
      <Section title={t('sidebar.readingQueue')} icon={Clock3} count={reading.length} testId="sidebar-reading-queue">
        {reading.length === 0 ? (
          <div className="px-2 py-1.5 text-[11px] text-faint">{t('sidebar.noReferences')}</div>
        ) : (
          reading.slice(0, 6).map((ref) => (
            <button
              key={ref.id}
              type="button"
              onClick={() => {
                navigateTo('literature');
                dispatchLiteratureEvent({ tab: 'library', id: ref.id });
              }}
              className="group flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <span className={cn('mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full', ref.status === 'reading' ? 'bg-accent' : 'bg-faint')} aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 text-[11.5px] leading-snug text-ink-2 group-hover:text-ink">{ref.title}</span>
                <span className="mt-0.5 block truncate text-[10px] text-faint">{ref.venueShort} · {ref.year}</span>
              </span>
            </button>
          ))
        )}
      </Section>
      <Section title={t('sidebar.pendingTerms')} icon={BookMarked} count={pendingTerms.length} defaultOpen={false}>
        {pendingTerms.length === 0 ? (
          <div className="px-2 py-1.5 text-[11px] text-faint">{t('sidebar.noReferences')}</div>
        ) : (
          pendingTerms.slice(0, 6).map((term) => (
            <button
              key={term.id}
              type="button"
              onClick={() => openTab('terms')}
              className="flex w-full items-center gap-2 rounded-md px-2 py-[5px] text-left text-[11.5px] text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <span className="min-w-0 flex-1 truncate">{term.zh} <span className="text-faint">/ {term.en}</span></span>
              <Badge variant={term.status === 'needs_review' ? 'danger' : 'warn'} size="xs">{term.status === 'needs_review' ? t('sidebar.termNeedsReview') : t('sidebar.termPending')}</Badge>
            </button>
          ))
        )}
      </Section>
      <SidebarNote>{t('sidebar.prototypeNote')}</SidebarNote>
    </div>
  );
}

/* ----------------------------- Experiment ----------------------------- */

function ExperimentSidebar() {
  const { t, locale } = useI18n();
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const experiments = useProjectStore((s) => s.experiments);
  const projectExps = experiments.filter((e) => e.projectId === activeProjectId);
  const completed = projectExps.filter((e) => e.status === 'completed').length;
  const running = projectExps.filter((e) => e.status === 'running').length;

  const select = (id: string) => {
    navigateTo('experiment');
    window.setTimeout(() => window.dispatchEvent(new CustomEvent('eastex:experiment-select', { detail: { id } })), 100);
  };

  return (
    <div>
      <div className="grid grid-cols-3 gap-1.5 p-2.5">
        {[
          { label: t('sidebar.exps'), value: projectExps.length },
          { label: t('sidebar.completed'), value: completed },
          { label: t('sidebar.running'), value: running },
        ].map((x) => (
          <div key={x.label} className="rounded-md border border-line/70 bg-surface/50 px-2 py-2 text-center">
            <div className="font-mono text-[15px] leading-none text-ink">{x.value}</div>
            <div className="mt-1 truncate text-[9.5px] text-faint">{x.label}</div>
          </div>
        ))}
      </div>
      <Section title={t('sidebar.openExperiment')} icon={FlaskConical} count={projectExps.length} testId="sidebar-exp-list">
        {projectExps.length === 0 ? (
          <div className="px-2 py-1.5 text-[11px] text-faint">{t('sidebar.noExperiments')}</div>
        ) : (
          projectExps.map((exp) => {
            const m = exp.metrics.find((x) => x.name === 'mIoU' || x.name === 'mAP@50');
            return (
              <button
                key={exp.id}
                type="button"
                onClick={() => select(exp.id)}
                className="group flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <span
                  className={cn(
                    'mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full',
                    exp.status === 'completed' ? 'bg-ok' : exp.status === 'running' ? 'animate-pulse-soft bg-accent' : exp.status === 'failed' ? 'bg-danger' : 'bg-faint',
                  )}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[11.5px] text-ink-2 group-hover:text-ink">{exp.name}</span>
                  <span className="mt-0.5 flex items-center gap-1.5 font-mono text-[9.5px] text-faint">
                    <span>{exp.runId}</span>
                    {m ? <span className="text-ok">{m.name} {m.value}{m.unit === '%' ? '%' : ''}</span> : null}
                    {exp.status === 'running' ? <span>{exp.progress ?? 0}%</span> : null}
                  </span>
                </span>
              </button>
            );
          })
        )}
        <div className="mt-1 grid grid-cols-2 gap-1">
          <Button variant="outline" size="xs" icon={Gauge} onClick={() => navigateTo('experiment')}>{t('sidebar.openCompare')}</Button>
          <Button variant="outline" size="xs" icon={Upload} onClick={() => navigateTo('experiment')}>{t('sidebar.importCsv')}</Button>
        </div>
      </Section>
      <SidebarNote>{t('sidebar.prototypeNote')}</SidebarNote>
    </div>
  );
}

/* ----------------------------- Figure ----------------------------- */

function FigureSidebar() {
  const { t } = useI18n();
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const figures = useProjectStore((s) => s.figures);
  const selectedFigureId = useAppStore((s) => s.editorUi.selectedFigureId);
  const projectFigures = figures.filter((f) => f.projectId === activeProjectId);

  const openFigure = (id: string) => {
    useAppStore.getState().setEditorUi({ selectedFigureId: id });
    navigateTo('figure');
    window.setTimeout(() => window.dispatchEvent(new CustomEvent('eastex:figure-select', { detail: { id } })), 100);
  };

  return (
    <div>
      <div className="p-2.5">
        <button
          type="button"
          onClick={() => openLayoutTab(activeProjectId)}
          className="flex w-full items-center gap-2 rounded-md border border-accent-line/50 bg-accent-soft px-2.5 py-2 text-left text-[12px] font-medium text-accent transition-colors hover:bg-accent-line/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
        >
          <PanelTop className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="flex-1">{t('sidebar.openLayout')}</span>
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
      <Section title={t('sidebar.figures')} icon={ImageIcon} count={projectFigures.length} testId="sidebar-figure-list">
        {projectFigures.length === 0 ? (
          <div className="px-2 py-1.5 text-[11px] text-faint">{t('sidebar.noFigures')}</div>
        ) : (
          projectFigures.map((fig, index) => (
            <button
              key={fig.id}
              type="button"
              onClick={() => openFigure(fig.id)}
              className={cn(
                'group flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                selectedFigureId === fig.id ? 'bg-accent-soft' : '',
              )}
            >
              <span className="flex h-9 w-11 shrink-0 items-center justify-center overflow-hidden rounded-[4px] border border-line bg-paper">
                {fig.assetUrl ? <img src={fig.assetUrl} alt="" className="h-full w-full object-cover" loading="lazy" /> : <ImageIcon className="h-3.5 w-3.5 text-paper-muted" aria-hidden="true" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[11.5px] text-ink-2 group-hover:text-ink">{'Fig. ' + (index + 1) + ' · ' + fig.name}</span>
                <span className="mt-0.5 block truncate font-mono text-[9.5px] text-faint">{fig.kind} · {fig.label}</span>
              </span>
            </button>
          ))
        )}
        <button
          type="button"
          onClick={() => navigateTo('figure')}
          className="mt-1 flex w-full items-center gap-2 rounded-md border border-dashed border-line-strong px-2 py-[5px] text-[11.5px] text-muted transition-colors hover:border-accent-line hover:text-accent"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          {t('sidebar.newChart')}
        </button>
      </Section>
      <SidebarNote>{t('sidebar.prototypeNote')}</SidebarNote>
    </div>
  );
}

/* ----------------------------- Venue ----------------------------- */

function VenueSidebar() {
  const { t, locale } = useI18n();
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const venues = useProjectStore((s) => s.venues);
  const submissions = useProjectStore((s) => s.submissions);
  const projectSubs = submissions.filter((s) => s.projectId === activeProjectId);
  const primary = projectSubs.find((s) => s.isPrimary) ?? projectSubs[0];
  const favorites = venues.filter((v) => v.favorite);
  const upcoming = venues
    .filter((v) => v.kind === 'conference' && v.submissionDeadline)
    .sort((a, b) => (a.submissionDeadline ?? '').localeCompare(b.submissionDeadline ?? ''))
    .slice(0, 4);

  return (
    <div>
      {primary ? (
        <div className="p-2.5">
          <div className="rounded-lg border border-line bg-surface/60 p-2.5">
            <div className="flex items-center justify-between">
              <span className="eyebrow">{t('sidebar.target')}</span>
              <Badge variant="accent" size="xs">{submissionStatusLabel(primary.status, t)}</Badge>
            </div>
            <div className="mt-1.5 text-[13px] font-semibold text-ink">{primary.venueName}</div>
            <div className="mt-1 text-[10.5px] text-faint">{primary.track ?? ''}</div>
            {primary.decisionDue ? (
              <div className="mt-2 flex items-center gap-1.5 text-[11px] text-ink-2">
                <CalendarDays className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                {t('sidebar.due')} · {formatDeadline(primary.decisionDue, locale)}
              </div>
            ) : null}
            <Button variant="primary" size="xs" className="mt-2.5 w-full" icon={Target} onClick={() => navigateTo('venue')}>
              {t('sidebar.openVenue')}
            </Button>
          </div>
        </div>
      ) : null}
      <Section title={t('sidebar.submissions')} icon={ClipboardCheck} count={projectSubs.length} testId="sidebar-venue-submissions">
        {projectSubs.length === 0 ? (
          <div className="px-2 py-1.5 text-[11px] text-faint">{t('sidebar.noSubmissions')}</div>
        ) : (
          projectSubs.map((sub) => (
            <NavRow key={sub.id} icon={Target} label={sub.venueName} meta={submissionStatusLabel(sub.status, t)} onClick={() => navigateTo('venue')} />
          ))
        )}
      </Section>
      <Section title={t('sidebar.upcoming')} icon={CalendarDays} count={upcoming.length} testId="sidebar-venue-upcoming">
        {upcoming.length === 0 ? (
          <div className="px-2 py-1.5 text-[11px] text-faint">{t('sidebar.noDeadlines')}</div>
        ) : (
          upcoming.map((v) => {
            const days = daysUntil(v.submissionDeadline);
            return (
              <button
                key={v.id}
                type="button"
                onClick={() => navigateTo('venue')}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <span className="flex h-8 w-9 shrink-0 flex-col items-center justify-center rounded-[4px] border border-line bg-surface text-[9px] leading-tight text-muted">
                  <span className="font-mono text-[11px] font-semibold text-ink">{v.submissionDeadline ? new Date(v.submissionDeadline).getDate() : '—'}</span>
                  <span>{v.submissionDeadline ? new Date(v.submissionDeadline).toLocaleDateString(locale === 'zh' ? 'zh-CN' : 'en-US', { month: 'short' }) : ''}</span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[11.5px] text-ink-2">{v.shortName} {v.year}</span>
                  <span className="block truncate text-[10px] text-faint">CCF {v.ccf} · {days !== null && days >= 0 ? days + 'd' : t('sidebar.demo')}</span>
                </span>
              </button>
            );
          })
        )}
      </Section>
      <Section title={t('sidebar.favorites')} icon={BookMarked} count={favorites.length} defaultOpen={false} testId="sidebar-venue-favorites">
        {favorites.length === 0 ? (
          <div className="px-2 py-1.5 text-[11px] text-faint">{t('sidebar.noDeadlines')}</div>
        ) : (
          favorites.map((v) => (
            <NavRow key={v.id} icon={BookMarked} label={v.shortName + ' ' + (v.year ?? '')} meta={'CCF ' + v.ccf} onClick={() => navigateTo('venue')} />
          ))
        )}
      </Section>
      <SidebarNote>{t('sidebar.demo')} · {t('sidebar.prototypeNote')}</SidebarNote>
    </div>
  );
}

/* ----------------------------- Review ----------------------------- */

function ReviewSidebar() {
  const { t, locale } = useI18n();
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const submissions = useProjectStore((s) => s.submissions);
  const comments = useProjectStore((s) => s.reviewComments);
  const tasks = useProjectStore((s) => s.tasks);
  const toggleTask = useProjectStore((s) => s.toggleTask);
  const projectSubs = submissions.filter((s) => s.projectId === activeProjectId);
  const projectComments = comments.filter((c) => c.projectId === activeProjectId);
  const openComments = projectComments.filter((c) => c.status === 'open' || c.status === 'in_progress');
  const reviewTasks = tasks.filter((x) => x.projectId === activeProjectId && (x.category === 'review' || x.reviewCommentId));

  return (
    <div>
      <div className="grid grid-cols-2 gap-1.5 p-2.5">
        <div className="rounded-md border border-line/70 bg-surface/50 px-2.5 py-2">
          <div className="font-mono text-[16px] leading-none text-ink">{openComments.length}</div>
          <div className="mt-1 text-[10px] text-faint">{t('nav.review')}</div>
        </div>
        <div className="rounded-md border border-line/70 bg-surface/50 px-2.5 py-2">
          <div className="font-mono text-[16px] leading-none text-ink">{reviewTasks.filter((x) => x.status !== 'done').length}</div>
          <div className="mt-1 text-[10px] text-faint">{t('sidebar.reviewTasks')}</div>
        </div>
      </div>
      <Section title={t('sidebar.submissions')} icon={ClipboardCheck} count={projectSubs.length} testId="sidebar-review-subs">
        {projectSubs.length === 0 ? (
          <div className="px-2 py-1.5 text-[11px] text-faint">{t('sidebar.noSubmissions')}</div>
        ) : (
          projectSubs.map((sub) => (
            <NavRow key={sub.id} icon={Target} label={sub.venueName} meta={submissionStatusLabel(sub.status, t)} onClick={() => navigateTo('review')} />
          ))
        )}
      </Section>
      <Section title={t('sidebar.reviewTasks')} icon={ListChecks} count={reviewTasks.filter((x) => x.status !== 'done').length} testId="sidebar-review-tasks">
        {reviewTasks.length === 0 ? (
          <div className="px-2 py-1.5 text-[11px] text-faint">{t('sidebar.noReviewTasks')}</div>
        ) : (
          reviewTasks.map((task) => {
            const title = localeText(task.titleZh, task.title);
            return (
              <label key={task.id} className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 transition-colors hover:bg-surface-2">
                <input
                  type="checkbox"
                  checked={task.status === 'done'}
                  onChange={() => toggleTask(task.id)}
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                  aria-label={title}
                />
                <span className="min-w-0 flex-1">
                  <span className={cn('block text-[11.5px] leading-snug', task.status === 'done' ? 'text-faint line-through' : 'text-ink-2')}>{title}</span>
                  {task.dueDate ? <span className="mt-0.5 block text-[9.5px] text-faint">{formatDate(task.dueDate, locale, { month: 'short', day: 'numeric' })}</span> : null}
                </span>
              </label>
            );
          })
        )}
        <button type="button" onClick={() => navigateTo('review')} className="mt-1 flex w-full items-center gap-2 rounded-md px-2 py-[5px] text-[11.5px] text-accent transition-colors hover:bg-accent-soft">
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          {t('sidebar.openReview')}
        </button>
      </Section>
      <SidebarNote>{t('sidebar.demo')} · {t('sidebar.prototypeNote')}</SidebarNote>
    </div>
  );
}

function localeText(zh: string | undefined, fallback: string): string {
  const locale = useAppStore.getState().settings.locale;
  return locale === 'zh' && zh ? zh : fallback;
}

/* ----------------------------- Settings ----------------------------- */

function SettingsSidebar() {
  const { t, locale } = useI18n();
  const theme = useAppStore((s) => s.settings.theme);
  const shortcutsEnabled = useAppStore((s) => s.settings.shortcutsEnabled);
  const shortcuts = useAppStore((s) => s.settings.shortcuts);
  const setTheme = useAppStore((s) => s.setTheme);
  const setLocale = useAppStore((s) => s.setLocale);
  return (
    <div>
      <Section title={t('sidebar.appearance')} icon={Sun} testId="sidebar-appearance">
        <div className="grid grid-cols-2 gap-1.5 px-1 py-1">
          {(['dark', 'light'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setTheme(mode)}
              aria-pressed={theme === mode}
              className={cn(
                'flex items-center gap-2 rounded-md border px-2.5 py-2 text-[11.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                theme === mode ? 'border-accent-line bg-accent-soft text-accent' : 'border-line bg-surface/50 text-ink-2 hover:bg-surface-2',
              )}
            >
              {mode === 'dark' ? <Moon className="h-3.5 w-3.5" aria-hidden="true" /> : <Sun className="h-3.5 w-3.5" aria-hidden="true" />}
              {mode === 'dark' ? t('theme.dark') : t('theme.light')}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-1.5 px-1 py-1">
          <button
            type="button"
            onClick={() => setLocale('zh')}
            aria-pressed={locale === 'zh'}
            className={cn('rounded-md border px-2 py-1.5 text-[11.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70', locale === 'zh' ? 'border-accent-line bg-accent-soft text-accent' : 'border-line bg-surface/50 text-ink-2 hover:bg-surface-2')}
          >
            简体中文
          </button>
          <button
            type="button"
            onClick={() => setLocale('en')}
            aria-pressed={locale === 'en'}
            className={cn('rounded-md border px-2 py-1.5 text-[11.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70', locale === 'en' ? 'border-accent-line bg-accent-soft text-accent' : 'border-line bg-surface/50 text-ink-2 hover:bg-surface-2')}
          >
            English
          </button>
        </div>
      </Section>
      <Section title={t('sidebar.shortcuts')} icon={Keyboard} testId="sidebar-shortcuts">
        <div className="space-y-0.5 px-1">
          {[
            ['commandPalette', 'palette.searchLabel'],
            ['save', 'menu.save'],
            ['toggleSidebar', 'menu.toggleSidebar'],
            ['toggleAi', 'menu.toggleAi'],
            ['compile', 'menu.compile'],
            ['find', 'menu.find'],
          ].map(([action, labelKey]) => (
            <div key={action} className="flex items-center justify-between gap-2 rounded-sm px-1.5 py-1 text-[11px]">
              <span className="min-w-0 truncate text-muted">{t(labelKey)}</span>
              {shortcutsEnabled ? <Kbd>{prettyCombo(shortcuts[action as keyof typeof shortcuts])}</Kbd> : <span className="text-[10px] text-faint">—</span>}
            </div>
          ))}
        </div>
        <button
          type="button"
          onClick={() => useAppStore.getState().setDialog('shortcuts')}
          className="mt-1 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[11.5px] text-accent transition-colors hover:bg-accent-soft"
        >
          <Keyboard className="h-3.5 w-3.5" aria-hidden="true" />
          {t('sidebar.shortcuts')}
        </button>
      </Section>
      <Section title={t('sidebar.appInfo')} icon={Info} testId="sidebar-app-info">
        <div className="space-y-1 px-2 py-1 text-[11px] text-muted">
          <div className="flex items-center justify-between"><span>{t('app.version')}</span><span className="inline-flex items-center gap-1 text-warn"><Sparkles className="h-3 w-3" aria-hidden="true" />{t('app.prototype')}</span></div>
          <p className="pt-1 text-[10.5px] leading-relaxed text-faint">{t('sidebar.prototypeNote')}</p>
        </div>
        <div className="mt-1 space-y-0.5 px-1">
          <NavRow icon={Info} label={t('sidebar.about')} onClick={() => useAppStore.getState().setDialog('about')} />
        </div>
      </Section>
    </div>
  );
}

export function ModuleSidebarContent({ module }: { module: ModuleId }) {
  switch (module) {
    case 'dashboard':
      return <DashboardSidebar />;
    case 'editor':
      return <EditorSidebar />;
    case 'literature':
      return <LiteratureSidebar />;
    case 'experiment':
      return <ExperimentSidebar />;
    case 'figure':
      return <FigureSidebar />;
    case 'venue':
      return <VenueSidebar />;
    case 'review':
      return <ReviewSidebar />;
    case 'settings':
      return <SettingsSidebar />;
    default:
      return null;
  }
}
