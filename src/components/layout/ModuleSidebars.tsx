import { useMemo, useState, type ReactNode } from 'react';
import {
  Braces,
  ChevronDown,
  ChevronRight,
  Clock3,
  FileCode2,
  FileText,
  Image as ImageIcon,
  ListChecks,
  PanelTop,
  Table2
} from 'lucide-react';
import type { Document, ModuleId } from '@/types';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useI18n } from '@/i18n';
import { Badge, Button, Kbd } from '@/components/ui';
import { cn } from '@/lib/cn';
import {
  navigateTo,
  openEditorAtLine,
  openLayoutTab,
  openTableTab
} from '@/lib/navigation';
import { ProjectFileExplorer } from '@/modules/editor/ProjectFileExplorer';
import { findMainDocument } from '@/lib/sourceInsert';
import { dispatchLiteratureEvent, waitForElement, LITERATURE_WORKSPACE_SELECTOR } from '@/lib/eventBridge';

/* ----------------------------- primitives ----------------------------- */

function Section({
  title,
  icon: Icon,
  count,
  defaultOpen = true,
  action,
  children,
  testId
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
  title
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
  const projectRefs = refs.filter((r) => r.projectId === activeProjectId);
  const reading = projectRefs.filter((r) => r.status === 'reading' || r.status === 'unread');

  return (
    <div>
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
      <SidebarNote>{t('sidebar.prototypeNote')}</SidebarNote>
    </div>
  );
}

export function ModuleSidebarContent({ module }: { module: ModuleId }) {
  switch (module) {
    case 'editor':
      return <EditorSidebar />;
    case 'literature':
      return <LiteratureSidebar />;
    default:
      return null;
  }
}
