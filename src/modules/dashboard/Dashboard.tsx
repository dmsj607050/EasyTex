import { useEffect, useMemo, useState } from 'react';
import {
  Info,
  LayoutDashboard,
  LayoutTemplate,
  PenLine,
  Plus,
  Upload,
} from 'lucide-react';
import { Button } from '@/components/ui';
import { useI18n } from '@/i18n';
import { formatDate } from '@/lib/format';
import { navigateTo, openMainEditor } from '@/lib/navigation';
import { findMainDocument } from '@/lib/sourceInsert';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { AiRecommendations } from './components/AiRecommendations';
import { DeadlinePanel } from './components/DeadlinePanel';
import { ExperimentPanel } from './components/ExperimentPanel';
import { LiteraturePanel } from './components/LiteraturePanel';
import { ProgressPanel } from './components/ProgressPanel';
import { ProjectFilterBar } from './components/ProjectFilterBar';
import { ProjectHero } from './components/ProjectHero';
import { RecentProjects } from './components/RecentProjects';
import { TaskPanel } from './components/TaskPanel';
import { TemplatesStrip } from './components/TemplatesStrip';
import {
  PROJECT_STATUS_META,
  countSections,
  extractAbstract,
  greetingKeys,
  projectDeadline,
  resolveTargetVenue,
  targetVenueLabel,
  userFirstName,
} from './helpers';
import { daysUntil } from '@/lib/format';
import { filterProjectContent, normalizeQuery } from './search';

export default function Dashboard() {
  const { t, locale } = useI18n();
  const activeProjectId = useAppStore((state) => state.activeProjectId);
  const setDialog = useAppStore((state) => state.setDialog);

  const projects = useProjectStore((state) => state.projects);
  const documents = useProjectStore((state) => state.documents);
  const references = useProjectStore((state) => state.references);
  const experiments = useProjectStore((state) => state.experiments);
  const tasks = useProjectStore((state) => state.tasks);
  const figures = useProjectStore((state) => state.figures);
  const tables = useProjectStore((state) => state.tables);
  const terms = useProjectStore((state) => state.terms);
  const venues = useProjectStore((state) => state.venues);

  const project = useMemo(
    () => projects.find((item) => item.id === activeProjectId) ?? projects[0],
    [projects, activeProjectId],
  );

  const scoped = useMemo(() => {
    if (!project) return null;
    const projectId = project.id;
    const projectDocs = documents.filter((doc) => doc.projectId === projectId);
    const mainDoc = findMainDocument(projectId, projectDocs);
    const projectRefs = references.filter((ref) => ref.projectId === projectId);
    const projectExps = experiments.filter((exp) => exp.projectId === projectId);
    const projectTasks = tasks.filter((task) => task.projectId === projectId);
    const projectFigs = figures.filter((fig) => fig.projectId === projectId);
    const projectTables = tables.filter((table) => table.projectId === projectId);
    const projectTerms = terms.filter((term) => term.projectId === projectId);
    const heroFigure =
      projectFigs.find((fig) => fig.assetUrl && fig.assetUrl.includes('architecture')) ??
      projectFigs.find((fig) => fig.assetUrl && fig.kind === 'diagram') ??
      projectFigs.find((fig) => Boolean(fig.assetUrl));
    return {
      projectId,
      mainDoc,
      refs: projectRefs,
      exps: projectExps,
      tasks: projectTasks,
      figs: projectFigs,
      tables: projectTables,
      terms: projectTerms,
      heroFigure,
      venue: resolveTargetVenue(project, venues),
      deadline: projectDeadline(project, venues),
      venueLabel: targetVenueLabel(project, venues),
    };
  }, [project, documents, references, experiments, tasks, figures, tables, terms, venues]);

  const [query, setQuery] = useState('');
  const trimmedQuery = query.trim();
  const searching = trimmedQuery.length > 0;
  const tokens = useMemo(() => normalizeQuery(query), [query]);

  useEffect(() => {
    setQuery('');
  }, [project?.id]);

  const filtered = useMemo(() => {
    if (!scoped) return { tasks: [], references: [], experiments: [], count: 0 };
    if (!searching) {
      return { tasks: scoped.tasks, references: scoped.refs, experiments: scoped.exps, count: 0 };
    }
    return filterProjectContent({
      tasks: scoped.tasks,
      references: scoped.refs,
      experiments: scoped.exps,
      tokens,
    });
  }, [scoped, searching, tokens]);

  const clearSearch = () => setQuery('');

  const now = new Date();
  const greeting = greetingKeys(now.getHours());
  const firstName = userFirstName(project);
  const todayIso = now.toISOString();
  const dateText =
    formatDate(todayIso, locale, { year: 'numeric', month: 'long', day: 'numeric' }) +
    ' · ' +
    formatDate(todayIso, locale, { weekday: 'long' });

  const days = scoped ? daysUntil(scoped.deadline) : null;
  const highOpen = scoped
    ? scoped.tasks.filter((task) => task.status !== 'done' && task.priority === 'high').length
    : 0;

  let contextText: string;
  if (project && scoped) {
    const parts: string[] = [project.name, t(PROJECT_STATUS_META[project.status].key)];
    parts.push(
      scoped.venueLabel
        ? t('dashboard.context.target', { venue: scoped.venueLabel })
        : t('dashboard.context.noVenue'),
    );
    if (days !== null) {
      parts.push(
        days < 0
          ? t('dashboard.context.overdue', { days: Math.abs(days) })
          : days === 0
            ? t('dashboard.context.dueToday')
            : t('dashboard.context.daysLeft', { days }),
      );
    }
    if (highOpen > 0) parts.push(t('dashboard.context.highTasks', { count: highOpen }));
    contextText = parts.join(' · ');
  } else {
    contextText = t('dashboard.context.empty');
  }

  const handleContinue = () => {
    if (project) openMainEditor(project.id);
    else setDialog('new-project');
  };

  const sections = scoped ? countSections(scoped.mainDoc?.content) : 0;
  const citedReferences = scoped ? scoped.refs.filter((ref) => ref.status === 'cited').length : 0;

  return (
    <div data-testid="dashboard" className="h-full overflow-y-auto bg-canvas">
      <div className="@container mx-auto w-full max-w-[1320px] px-5 py-5 lg:px-6 lg:py-6">
        <div className="flex flex-col gap-4">
          <header className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="eyebrow inline-flex items-center gap-1.5">
                  <LayoutDashboard className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  {t('dashboard.eyebrow')}
                </span>
                <span className="h-3 w-px bg-line-strong" aria-hidden="true" />
                <span className="text-[11px] text-muted">{dateText}</span>
              </div>
              <span
                className="inline-flex items-center gap-1.5 text-[10px] text-faint"
                title={t('dashboard.demo.tooltip')}
              >
                <span className="demo-dot" aria-hidden="true" />
                {t('dashboard.prototypeBadge')}
              </span>
            </div>

            <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
              <div className="min-w-0 flex-1">
                <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.025em] text-ink">
                  {firstName ? t(greeting.named, { name: firstName }) : t(greeting.anon)}
                </h1>
                <p className="mt-1.5 max-w-2xl text-[12px] leading-relaxed text-muted [text-wrap:pretty]">
                  {contextText}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  icon={PenLine}
                  onClick={handleContinue}
                  data-testid="dashboard-continue-writing"
                >
                  {t('dashboard.actions.continueWriting')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={Plus}
                  onClick={() => setDialog('new-project')}
                  data-testid="dashboard-new-project"
                >
                  {t('dashboard.actions.newProject')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={Upload}
                  onClick={() => setDialog('import-latex')}
                  data-testid="dashboard-import-latex"
                >
                  {t('dashboard.actions.importLatex')}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={LayoutTemplate}
                  onClick={() => setDialog('templates')}
                  data-testid="dashboard-templates"
                >
                  {t('dashboard.actions.templates')}
                </Button>
              </div>
            </div>
          </header>

          {project && scoped ? (
            <>
              <div className="grid grid-cols-1 gap-4 @3xl:grid-cols-12">
                <div className="min-w-0 @3xl:col-span-8">
                  <ProjectHero
                    project={project}
                    venueLabel={scoped.venueLabel}
                    deadline={scoped.deadline}
                    figure={scoped.heroFigure}
                    abstract={extractAbstract(scoped.mainDoc?.content)}
                    onContinue={() => openMainEditor(project.id)}
                    onViewTargets={() => navigateTo('venue')}
                  />
                </div>
                <div className="min-w-0 @3xl:col-span-4">
                  <ProgressPanel
                    project={project}
                    venueLabel={scoped.venueLabel}
                    deadline={scoped.deadline}
                    sections={sections}
                    figures={scoped.figs.length}
                    tables={scoped.tables.length}
                    references={scoped.refs.length}
                    citedReferences={citedReferences}
                    experiments={scoped.exps}
                  />
                </div>
              </div>

              <RecentProjects projects={projects} activeProjectId={project.id} />

              <ProjectFilterBar
                query={query}
                onChange={setQuery}
                onClear={clearSearch}
                counts={{
                  tasks: filtered.tasks.length,
                  refs: filtered.references.length,
                  exps: filtered.experiments.length,
                  total: filtered.count,
                }}
              />

              <div className="grid grid-cols-1 gap-4 @2xl:grid-cols-12">
                <div className="min-w-0 @2xl:col-span-7 @5xl:col-span-4">
                  <TaskPanel
                    projectId={project.id}
                    tasks={filtered.tasks}
                    allTasks={scoped.tasks}
                    searching={searching}
                    searchQuery={trimmedQuery}
                    onClearSearch={clearSearch}
                  />
                </div>
                <div className="min-w-0 @2xl:col-span-5 @5xl:col-span-4">
                  <DeadlinePanel project={project} venues={venues} />
                </div>
                <div className="min-w-0 @2xl:col-span-6 @5xl:col-span-4">
                  <LiteraturePanel
                    references={filtered.references}
                    allReferences={scoped.refs}
                    searching={searching}
                    searchQuery={trimmedQuery}
                    onClearSearch={clearSearch}
                  />
                </div>
                <div className="min-w-0 @2xl:col-span-6 @5xl:col-span-6">
                  <ExperimentPanel
                    experiments={filtered.experiments}
                    allExperiments={scoped.exps}
                    searching={searching}
                    searchQuery={trimmedQuery}
                    onClearSearch={clearSearch}
                  />
                </div>
                <div className="min-w-0 @2xl:col-span-12 @5xl:col-span-6">
                  <AiRecommendations
                    project={project}
                    tasks={scoped.tasks}
                    terms={scoped.terms}
                    tables={scoped.tables}
                    experiments={scoped.exps}
                    references={scoped.refs}
                    figures={scoped.figs}
                    venues={venues}
                  />
                </div>
              </div>
            </>
          ) : (
            <section
              data-testid="dashboard-empty"
              className="relative overflow-hidden rounded-lg border border-line bg-surface shadow-sm"
            >
              <div className="dot-grid pointer-events-none absolute inset-0 opacity-70" aria-hidden="true" />
              <div className="relative flex flex-col items-start gap-4 px-6 py-7">
                <span className="grid h-10 w-10 place-items-center rounded-lg border border-accent-line/50 bg-accent-soft text-accent">
                  <LayoutDashboard className="h-[18px] w-[18px]" aria-hidden="true" />
                </span>
                <div>
                  <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-ink">
                    {t('dashboard.empty.title')}
                  </h2>
                  <p className="mt-1.5 max-w-lg text-[12.5px] leading-relaxed text-muted">
                    {t('dashboard.empty.desc')}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="primary"
                    size="md"
                    icon={Plus}
                    onClick={() => setDialog('new-project')}
                    data-testid="dashboard-empty-new"
                  >
                    {t('dashboard.empty.new')}
                  </Button>
                  <Button
                    variant="secondary"
                    size="md"
                    icon={LayoutTemplate}
                    onClick={() => setDialog('templates')}
                    data-testid="dashboard-empty-templates"
                  >
                    {t('dashboard.empty.templates')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="md"
                    icon={Upload}
                    onClick={() => setDialog('import-latex')}
                    data-testid="dashboard-empty-import"
                  >
                    {t('dashboard.empty.import')}
                  </Button>
                </div>
                <p className="flex items-start gap-1.5 text-[10.5px] leading-snug text-faint">
                  <Info className="mt-[1px] h-3 w-3 shrink-0" aria-hidden="true" />
                  {t('dashboard.empty.demo')}
                </p>
              </div>
            </section>
          )}

          <TemplatesStrip />

          <footer className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-line-soft pb-1 pt-3 text-[10px] leading-snug text-faint">
            <span className="inline-flex max-w-3xl items-start gap-1.5">
              <span className="mt-[4px] h-1.5 w-1.5 shrink-0 rounded-full bg-warn/80" aria-hidden="true" />
              <span>
                <span className="font-medium text-muted">{t('dashboard.footer.prototype')} · </span>
                {t('dashboard.footer.note')}
              </span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-ok/70" aria-hidden="true" />
              {t('dashboard.footer.local')}
            </span>
          </footer>
        </div>
      </div>
    </div>
  );
}