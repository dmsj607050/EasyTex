import { ArrowRight, ArrowUpRight, FolderKanban, Plus } from 'lucide-react';
import { Badge, Button, EmptyState, ProgressBar } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { relativeTime } from '@/lib/format';
import { navigateTo, switchProject } from '@/lib/navigation';
import { useAppStore } from '@/store/useAppStore';
import type { Project } from '@/types';
import { AvatarStack } from './atoms';
import { ActionLink, DemoTag } from './Panel';
import { PROJECT_STATUS_META, clampPct } from '../helpers';

interface RecentProjectsProps {
  projects: Project[];
  activeProjectId: string;
}

export function RecentProjects({ projects, activeProjectId }: RecentProjectsProps) {
  const { t } = useI18n();
  const setDialog = useAppStore((state) => state.setDialog);
  const sorted = [...projects].sort((a, b) =>
    (b.lastOpenedAt ?? b.updatedAt).localeCompare(a.lastOpenedAt ?? a.updatedAt),
  );

  const openProject = (projectId: string) => {
    switchProject(projectId);
    navigateTo('editor');
  };

  return (
    <section data-testid="dashboard-recent-projects" className="min-w-0">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <h2 className="text-[14px] font-semibold tracking-[-0.015em] text-ink">
            {t('dashboard.recent.title')}
          </h2>
          <span className="text-[10.5px] tabular-nums text-faint">
            {t('dashboard.recent.meta', { count: projects.length })}
          </span>
          {projects.length > 0 ? (
            <DemoTag label={t('dashboard.recent.demo')} tooltip={t('dashboard.demo.tooltip')} />
          ) : null}
        </div>
        <ActionLink
          iconRight={ArrowRight}
          onClick={() => setDialog('templates')}
          data-testid="dashboard-recent-templates"
        >
          {t('dashboard.recent.templates')}
        </ActionLink>
      </div>

      {sorted.length === 0 ? (
        <EmptyState
          compact
          icon={FolderKanban}
          title={t('dashboard.recent.empty')}
          description={t('dashboard.recent.emptyHint')}
          action={
            <Button
              size="sm"
              variant="primary"
              icon={Plus}
              onClick={() => setDialog('new-project')}
              data-testid="dashboard-recent-empty-new"
            >
              {t('dashboard.actions.newProject')}
            </Button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-3 @md:grid-cols-2 @4xl:grid-cols-4">
          {sorted.map((project) => (
            <ProjectCard
              key={project.id}
              project={project}
              active={project.id === activeProjectId}
              onOpen={openProject}
            />
          ))}
          <button
            type="button"
            onClick={() => setDialog('new-project')}
            data-testid="dashboard-recent-new-project"
            aria-label={t('dashboard.recent.newAria')}
            className={cn(
              'group flex min-h-[132px] min-w-0 flex-col items-start justify-center gap-1.5 rounded-lg border border-dashed border-line-strong bg-surface/40 p-3 text-left transition-colors',
              'hover:border-accent-line hover:bg-accent-softer',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
            )}
          >
            <span className="mb-1 grid h-7 w-7 place-items-center rounded-md border border-line bg-surface-2 text-muted transition-colors group-hover:border-accent-line/60 group-hover:bg-accent-soft group-hover:text-accent">
              <Plus className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="text-[12.5px] font-semibold text-ink">{t('dashboard.recent.newTitle')}</span>
            <span className="text-[11px] leading-snug text-muted">{t('dashboard.recent.newDesc')}</span>
          </button>
        </div>
      )}
    </section>
  );
}

function ProjectCard({
  project,
  active,
  onOpen,
}: {
  project: Project;
  active: boolean;
  onOpen: (projectId: string) => void;
}) {
  const { t, locale } = useI18n();
  const status = PROJECT_STATUS_META[project.status];
  const progress = clampPct(project.progress);
  return (
    <button
      type="button"
      onClick={() => onOpen(project.id)}
      aria-current={active ? 'true' : undefined}
      aria-label={t('dashboard.recent.openAria', { name: project.name })}
      data-testid={'dashboard-project-card-' + project.id}
      className={cn(
        'group relative flex min-w-0 flex-col gap-2 rounded-lg border p-3 text-left transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
        active
          ? 'border-accent-line/70 bg-accent-softer shadow-sm'
          : 'border-line bg-surface hover:border-line-strong hover:bg-surface-2/60',
      )}
    >
      <div className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-md text-[10px] font-bold leading-none text-[#081120] shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]"
          style={{ backgroundColor: project.color }}
        >
          {project.name.slice(0, 1).toUpperCase()}
        </span>
        <span className="truncate text-[13px] font-semibold tracking-[-0.01em] text-ink">
          {project.name}
        </span>
        {active ? (
          <Badge variant="accent" size="xs" dot>
            {t('dashboard.recent.current')}
          </Badge>
        ) : null}
        <ArrowUpRight
          className="ml-auto h-3.5 w-3.5 shrink-0 text-faint opacity-60 transition-all group-hover:-translate-y-px group-hover:translate-x-px group-hover:text-accent group-hover:opacity-100"
          aria-hidden="true"
        />
      </div>

      <p className="line-clamp-2 font-serif text-[12px] leading-[1.45] text-ink-2/90" title={project.title}>
        {project.title}
      </p>

      <div className="mt-auto flex flex-col gap-2 pt-0.5">
        <div className="flex items-center gap-2">
          <Badge variant={status.variant} size="xs" dot>
            {t(status.key)}
          </Badge>
          <ProgressBar
            value={progress}
            size="xs"
            className="flex-1"
            label={project.name + ' ' + progress + '%'}
          />
          <span className="w-7 shrink-0 text-right text-[10.5px] font-medium tabular-nums text-muted">
            {progress}%
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <AvatarStack collaborators={project.collaborators} max={3} size="xs" />
          <span className="shrink-0 text-[10px] text-faint">
            {t('dashboard.recent.updated', { time: relativeTime(project.updatedAt, locale) })}
          </span>
        </div>
      </div>
    </button>
  );
}
