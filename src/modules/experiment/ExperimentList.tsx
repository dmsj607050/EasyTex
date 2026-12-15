import { useMemo, useState } from 'react';
import { Filter, FlaskConical, Plus, Search, SearchX, Upload, X } from 'lucide-react';
import { Badge, Button, EmptyState, ProgressBar } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { formatDate, formatDateTime } from '@/lib/format';
import type { Experiment, ExperimentStatus } from '@/types';
import { ExperimentStatusBadge } from './StatusBadge';
import { EXPERIMENT_STATUSES, formatMetricValue, keyMetricOf } from './utils';

type StatusFilter = ExperimentStatus | 'all';

interface ExperimentListProps {
  experiments: Experiment[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onImport: () => void;
}

/**
 * Left run list: search + status filter + count, cards with key metric and
 * progress, and project-level / no-result empty states. Own scroll area.
 * Mounted with key={projectId} so filters reset on project switch.
 */
export function ExperimentList({ experiments, selectedId, onSelect, onAdd, onImport }: ExperimentListProps) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const counts = useMemo(() => {
    const map: Record<StatusFilter, number> = { all: experiments.length, completed: 0, running: 0, queued: 0, failed: 0 };
    for (const experiment of experiments) map[experiment.status] += 1;
    return map;
  }, [experiments]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return experiments.filter((experiment) => {
      if (statusFilter !== 'all' && experiment.status !== statusFilter) return false;
      if (!needle) return true;
      const haystack = [
        experiment.name,
        experiment.runId,
        experiment.dataset,
        experiment.backbone ?? '',
        ...(experiment.tags ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [experiments, query, statusFilter]);

  const clearFilters = () => {
    setQuery('');
    setStatusFilter('all');
  };

  return (
    <aside className="exp-list-panel panel-card min-w-0" aria-label={t('experiment.list.title')}>
      <div className="shrink-0 border-b border-line px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <FlaskConical className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
            <h2 className="truncate text-[12.5px] font-semibold tracking-[-0.01em] text-ink">
              {t('experiment.list.title')}
            </h2>
            <Badge variant="neutral" size="xs" className="tabular-nums" data-testid="exp-list-total">
              {experiments.length}
            </Badge>
          </div>
          <span className="shrink-0 text-[10px] tabular-nums text-faint" data-testid="exp-list-count">
            {t('experiment.list.count', { shown: filtered.length, total: experiments.length })}
          </span>
        </div>

        <div className="relative mt-2">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint"
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}
            placeholder={t('experiment.list.searchPlaceholder')}
            aria-label={t('experiment.list.searchLabel')}
            autoComplete="off"
            spellCheck={false}
            data-testid="exp-search"
            onChange={(event) => setQuery(event.target.value)}
            className="exp-field exp-field-md w-full pl-7 pr-7"
          />
          {query ? (
            <button
              type="button"
              aria-label={t('experiment.list.clearSearch')}
              title={t('experiment.list.clearSearch')}
              data-testid="exp-search-clear"
              onClick={() => setQuery('')}
              className="absolute right-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-sm text-faint transition-colors hover:bg-surface-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="mt-1.5 flex items-center gap-1.5">
          <Filter className="h-3 w-3 shrink-0 text-faint" aria-hidden="true" />
          <select
            value={statusFilter}
            aria-label={t('experiment.list.filterLabel')}
            data-testid="exp-status-filter"
            onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}
            className="exp-select exp-select-md min-w-0 flex-1"
          >
            <option value="all">
              {t('experiment.status.all')} ({counts.all})
            </option>
            {EXPERIMENT_STATUSES.map((status) => (
              <option key={status} value={status}>
                {t(`experiment.status.${status}`)} ({counts[status]})
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="exp-list-scroll p-2" data-testid="exp-list">
        {experiments.length === 0 ? (
          <EmptyState
            compact
            icon={FlaskConical}
            title={t('experiment.list.emptyTitle')}
            description={t('experiment.list.emptyDesc')}
            className="border-line bg-surface/60"
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button variant="primary" size="sm" icon={Plus} data-testid="exp-empty-add" onClick={onAdd}>
                  {t('experiment.empty.ctaLog')}
                </Button>
                <Button variant="outline" size="sm" icon={Upload} data-testid="exp-empty-import" onClick={onImport}>
                  {t('experiment.empty.ctaImport')}
                </Button>
              </div>
            }
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            compact
            icon={SearchX}
            title={t('experiment.list.noResultsTitle')}
            description={t('experiment.list.noResultsDesc')}
            className="border-line bg-surface/60"
            action={
              <Button variant="secondary" size="sm" icon={X} data-testid="exp-clear-filters" onClick={clearFilters}>
                {t('experiment.list.clearFilters')}
              </Button>
            }
          />
        ) : (
          <ul className="space-y-1.5" aria-label={t('experiment.list.title')}>
            {filtered.map((experiment) => {
              const selected = experiment.id === selectedId;
              const running = experiment.status === 'running';
              const keyMetric = keyMetricOf(experiment);
              const updatedTitle = t('experiment.list.updatedTitle', {
                time: formatDateTime(experiment.updatedAt, locale),
              });
              return (
                <li key={experiment.id}>
                  <button
                    type="button"
                    data-testid={`exp-item-${experiment.id}`}
                    data-status={experiment.status}
                    data-selected={selected ? 'true' : undefined}
                    aria-current={selected ? 'true' : undefined}
                    onClick={() => onSelect(experiment.id)}
                    title={experiment.name}
                    className={cn(
                      'group block w-full rounded-md border px-2.5 py-2 text-left transition-colors duration-100',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas',
                      selected
                        ? 'border-accent-line bg-accent-soft shadow-sm'
                        : 'border-line bg-surface hover:border-line-strong hover:bg-surface-2',
                      !selected && running && 'border-accent-line/45 bg-accent-softer',
                    )}
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <span className="line-clamp-2 min-w-0 flex-1 text-[12px] font-medium leading-snug text-ink">
                        {experiment.name}
                      </span>
                      <ExperimentStatusBadge
                        status={experiment.status}
                        progress={experiment.progress}
                        size="xs"
                        className="mt-px"
                      />
                    </div>
                    <div className="mt-1 flex items-center gap-1.5">
                      <span className="mono truncate text-[10px] text-faint">{experiment.runId}</span>
                      {experiment.loggedBy === 'CSV Import' ? (
                        <span className="shrink-0 rounded-sm border border-line bg-surface-2 px-1 text-[9px] font-medium uppercase tracking-[0.04em] text-faint">
                          {t('experiment.list.csvTag')}
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1.5 flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-[11px] tabular-nums text-ink-2">
                        {keyMetric ? (
                          <>
                            <span className="text-muted">{keyMetric.name}</span>{' '}
                            <span className="font-semibold text-ink">
                              {formatMetricValue(keyMetric.value, keyMetric.unit)}
                            </span>
                          </>
                        ) : (
                          <span className="text-[10.5px] text-faint">{t('experiment.list.noMetrics')}</span>
                        )}
                      </span>
                      <span className="shrink-0 text-[10px] tabular-nums text-faint" title={updatedTitle}>
                        <time dateTime={experiment.updatedAt}>
                          {formatDate(experiment.updatedAt, locale, { month: 'short', day: 'numeric' })}
                        </time>
                      </span>
                    </div>
                    {running ? (
                      <ProgressBar
                        value={experiment.progress ?? 0}
                        tone="accent"
                        size="xs"
                        className="mt-1.5"
                        label={t('experiment.list.progress', { value: Math.round(experiment.progress ?? 0) })}
                      />
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
