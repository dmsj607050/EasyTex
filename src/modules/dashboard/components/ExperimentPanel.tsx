import { ArrowRight, FlaskConical, Plus, SearchX } from 'lucide-react';
import { Badge, Button, EmptyState, ProgressBar } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { relativeTime } from '@/lib/format';
import { navigateTo } from '@/lib/navigation';
import type { Experiment } from '@/types';
import { ActionLink, DashboardPanel, PanelFooter, PanelHeader } from './Panel';
import { EXPERIMENT_STATUS_META, formatMetricValue, sortExperiments } from '../helpers';

interface ExperimentPanelProps {
  /** Experiments after the in-project filter (or all project experiments when not searching). */
  experiments: Experiment[];
  allExperiments: Experiment[];
  searching: boolean;
  searchQuery: string;
  onClearSearch: () => void;
}

export function ExperimentPanel({
  experiments,
  allExperiments,
  searching,
  searchQuery,
  onClearSearch,
}: ExperimentPanelProps) {
  const { t, locale } = useI18n();
  const sorted = sortExperiments(experiments);
  const top = sorted.slice(0, 4);
  const total = allExperiments.length;
  const matched = experiments.length;
  const running = allExperiments.filter((exp) => exp.status === 'running').length;
  const meta = searching
    ? t('dashboard.exp.metaMatched', { matched, total })
    : running > 0
      ? t('dashboard.exp.meta', { total }) + ' · ' + t('dashboard.exp.runningCount', { count: running })
      : t('dashboard.exp.meta', { total });

  return (
    <DashboardPanel data-testid="dashboard-experiments">
      <PanelHeader
        icon={FlaskConical}
        tone="violet"
        title={t('dashboard.exp.title')}
        meta={meta}
        demo={t('dashboard.exp.demo')}
        demoTooltip={t('dashboard.demo.tooltip')}
      />

      {total === 0 ? (
        <EmptyState
          compact
          icon={FlaskConical}
          title={t('dashboard.exp.empty')}
          description={t('dashboard.exp.emptyHint')}
          className="mx-4 my-4"
        />
      ) : matched === 0 && searching ? (
        <EmptyState
          compact
          icon={SearchX}
          title={t('dashboard.exp.emptySearch')}
          description={t('dashboard.exp.emptySearchDesc', { query: searchQuery })}
          className="mx-4 my-4"
          action={
            <Button size="xs" variant="secondary" onClick={onClearSearch}>
              {t('dashboard.filter.clearSearch')}
            </Button>
          }
        />
      ) : (
        <ul className="flex-1 divide-y divide-line-soft">
          {top.map((experiment, index) => {
            const status = EXPERIMENT_STATUS_META[experiment.status];
            const isRunning = experiment.status === 'running';
            const updated = t('dashboard.exp.updated', {
              time: relativeTime(experiment.updatedAt, locale),
            });
            const progress = Math.min(100, Math.max(0, Math.round(experiment.progress ?? 0)));
            return (
              <li key={experiment.id} className={index === 3 ? 'hidden @5xl:block' : undefined}>
                <button
                  type="button"
                  onClick={() => navigateTo('experiment')}
                  data-testid={'dashboard-exp-' + experiment.id}
                  aria-label={t('dashboard.exp.openAria', { name: experiment.name })}
                  title={experiment.runId}
                  className="group flex w-full flex-col gap-1.5 px-4 py-2.5 text-left transition-colors hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="line-clamp-2 min-w-0 text-[12.5px] font-medium leading-snug text-ink transition-colors group-hover:text-accent">
                      {experiment.name}
                    </span>
                    <Badge
                      variant={status.variant}
                      size="xs"
                      dot
                      dotClassName={status.pulse ? 'animate-pulse-soft' : undefined}
                      className="mt-[1px]"
                    >
                      {t(status.key)}
                    </Badge>
                  </div>

                  {experiment.metrics.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      {experiment.metrics.slice(0, 2).map((metric, index) => (
                        <span key={metric.name} className="inline-flex items-baseline gap-1">
                          {index > 0 ? (
                            <span className="mr-1 text-faint" aria-hidden="true">·</span>
                          ) : null}
                          <span className="text-[9.5px] font-medium uppercase tracking-[0.04em] text-faint">
                            {metric.name}
                          </span>
                          <span className="text-[11.5px] font-semibold tabular-nums leading-none text-ink-2">
                            {formatMetricValue(metric.value, metric.unit)}
                          </span>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="truncate text-[10.5px] leading-snug text-muted">
                      {isRunning
                        ? (experiment.backbone ?? experiment.dataset)
                        : t('dashboard.exp.noMetrics')}
                    </div>
                  )}

                  {isRunning ? (
                    <div>
                      <div className="flex items-center justify-between gap-2 text-[10px] leading-none">
                        <span className="tabular-nums text-muted">
                          {t('dashboard.exp.progress', { pct: progress })}
                        </span>
                        <span className="text-faint">{updated}</span>
                      </div>
                      <ProgressBar
                        value={progress}
                        size="xs"
                        className="mt-1.5"
                        label={experiment.name + ' ' + progress + '%'}
                      />
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2 text-[10px] leading-none text-faint">
                      <span className="truncate font-mono">{experiment.runId}</span>
                      <span className="shrink-0">{updated}</span>
                    </div>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <PanelFooter>
        <ActionLink
          iconRight={ArrowRight}
          onClick={() => navigateTo('experiment')}
          data-testid="dashboard-exp-view-all"
        >
          {t('dashboard.exp.viewAll')}
        </ActionLink>
        <Button
          size="xs"
          variant="subtle"
          icon={Plus}
          onClick={() => navigateTo('experiment')}
          data-testid="dashboard-exp-log"
        >
          {t('dashboard.exp.log')}
        </Button>
      </PanelFooter>
    </DashboardPanel>
  );
}
