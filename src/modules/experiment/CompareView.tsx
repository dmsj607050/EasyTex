import { useMemo } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  CircleAlert,
  CircleCheck,
  Info,
  Scale,
  Sparkles,
  Table2,
  Trophy,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Badge, Button, EmptyState } from '@/components/ui';
import { useI18n, type TranslateFn } from '@/i18n';
import { cn } from '@/lib/cn';
import type { Experiment } from '@/types';
import {
  buildCompareInsights,
  buildCompareMatrix,
  type CompareInsight,
  type CompareMatrix,
} from './compare';
import { ExperimentStatusBadge } from './StatusBadge';

interface CompareViewProps {
  experiments: Experiment[];
  selectedIds: string[];
  onToggle: (id: string) => void;
  onSelectAll: () => void;
  onSelectCompleted: () => void;
  onClear: () => void;
  onConvert: (matrix: CompareMatrix) => void;
  onAdd: () => void;
  onImport: () => void;
}

function describeInsight(insight: CompareInsight, t: TranslateFn): { icon: LucideIcon; tone: string; text: string } {
  switch (insight.kind) {
    case 'best':
      return {
        icon: Trophy,
        tone: 'text-ok',
        text: t(
          insight.direction === 'lower'
            ? 'experiment.compare.insightBestLower'
            : 'experiment.compare.insightBestHigher',
          { metric: insight.metric, value: insight.value, name: insight.name },
        ),
      };
    case 'tradeoff':
      return {
        icon: Scale,
        tone: 'text-accent',
        text: t('experiment.compare.insightTradeoff', {
          primaryName: insight.primaryName,
          primaryMetric: insight.primaryMetric,
          primaryValue: insight.primaryValue,
          costName: insight.costName,
          costMetric: insight.costMetric,
          costValue: insight.costValue,
          primaryCostValue: insight.primaryCostValue,
        }),
      };
    case 'noTradeoff':
      return {
        icon: CircleCheck,
        tone: 'text-ok',
        text: t('experiment.compare.insightNoTradeoff', {
          name: insight.name,
          primaryMetric: insight.primaryMetric,
          costMetric: insight.costMetric,
        }),
      };
    case 'costMissing':
      return {
        icon: CircleAlert,
        tone: 'text-warn',
        text: t('experiment.compare.insightCostMissing', {
          costName: insight.costName,
          costMetric: insight.costMetric,
          costValue: insight.costValue,
          primaryName: insight.primaryName,
        }),
      };
    case 'coverage':
      return {
        icon: Info,
        tone: 'text-info',
        text: t('experiment.compare.insightCoverage', { reported: insight.reported, total: insight.total }),
      };
    case 'allReported':
      return {
        icon: CircleCheck,
        tone: 'text-ok',
        text: t('experiment.compare.insightAllReported', { count: insight.count }),
      };
    case 'noCost':
    default:
      return { icon: Info, tone: 'text-muted', text: t('experiment.compare.insightNoCost') };
  }
}

/**
 * Compare tab: selection chips, always-visible Smart Table action bar,
 * helpful empty states, comparison matrix with best/second-best marks,
 * and automatic summary insights.
 */
export function CompareView({
  experiments,
  selectedIds,
  onToggle,
  onSelectAll,
  onSelectCompleted,
  onClear,
  onConvert,
  onAdd,
  onImport,
}: CompareViewProps) {
  const { t } = useI18n();

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedExperiments = useMemo(
    () => experiments.filter((experiment) => selectedSet.has(experiment.id)),
    [experiments, selectedSet],
  );
  const matrix = useMemo(() => buildCompareMatrix(selectedExperiments), [selectedExperiments]);
  const insights = useMemo(() => buildCompareInsights(matrix), [matrix]);

  const selectedCount = selectedExperiments.length;
  const completedCount = experiments.filter((experiment) => experiment.status === 'completed').length;
  const hasMetrics = matrix.columns.length > 0;
  const canConvert = selectedCount >= 2 && hasMetrics;
  const hint =
    selectedCount < 2
      ? t('experiment.compare.convertHintZero')
      : !hasMetrics
        ? t('experiment.compare.convertHintNoMetrics')
        : t('experiment.compare.convertHint');

  const selectCompletedButton = completedCount > 0 ? (
    <Button
      key="completed"
      variant="secondary"
      size="sm"
      icon={Check}
      onClick={onSelectCompleted}
      data-testid="exp-compare-empty-select-completed"
    >
      {t('experiment.compare.selectCompleted')}
    </Button>
  ) : null;
  const selectAllButton = (
    <Button key="all" variant="secondary" size="sm" icon={Check} onClick={onSelectAll} data-testid="exp-compare-empty-select-all">
      {t('experiment.compare.selectAll')}
    </Button>
  );

  const renderEmpty = () => {
    if (experiments.length === 0) {
      return (
        <div data-testid="exp-compare-empty">
          <EmptyState
            icon={Table2}
            title={t('experiment.compare.noneTitle')}
            description={t('experiment.compare.noneDesc')}
            action={
              <>
                <Button variant="primary" size="sm" icon={Trophy} onClick={onAdd} data-testid="exp-compare-empty-add">
                  {t('experiment.empty.ctaLog')}
                </Button>
                <Button variant="outline" size="sm" icon={Table2} onClick={onImport} data-testid="exp-compare-empty-import">
                  {t('experiment.empty.ctaImport')}
                </Button>
              </>
            }
          />
        </div>
      );
    }
    if (selectedCount === 0) {
      return (
        <div data-testid="exp-compare-empty">
          <EmptyState
            icon={Table2}
            title={t('experiment.compare.pickTitle')}
            description={t('experiment.compare.pickDesc')}
            action={
              <>
                {completedCount > 0 ? selectCompletedButton : selectAllButton}
                {completedCount > 0 ? selectAllButton : null}
              </>
            }
          />
        </div>
      );
    }
    if (selectedCount === 1) {
      return (
        <div data-testid="exp-compare-empty">
          <EmptyState
            icon={Table2}
            title={t('experiment.compare.oneTitle')}
            description={t('experiment.compare.oneDesc', { name: selectedExperiments[0].name })}
            action={
              <>
                {selectAllButton}
                {completedCount > 0 ? selectCompletedButton : null}
              </>
            }
          />
        </div>
      );
    }
    return (
      <div data-testid="exp-compare-empty">
        <EmptyState
          icon={Table2}
          title={t('experiment.compare.noMetricsTitle')}
          description={t('experiment.compare.noMetricsDesc')}
          action={
            <>
              {completedCount > 0 ? selectCompletedButton : null}
              <Button variant="secondary" size="sm" icon={X} onClick={onClear} data-testid="exp-compare-empty-clear">
                {t('experiment.compare.clear')}
              </Button>
            </>
          }
        />
      </div>
    );
  };

  const renderSelection = () => (
<section className="panel-card overflow-hidden" data-testid="exp-compare-select-panel" aria-labelledby="exp-compare-select-heading">
        <header className="flex flex-wrap items-start justify-between gap-2 border-b border-line px-3.5 py-2.5">
          <div className="flex min-w-0 items-start gap-2.5">
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-line bg-surface-2 text-accent">
              <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="exp-compare-select-heading" className="text-[13px] font-semibold tracking-[-0.01em] text-ink">
                  {t('experiment.compare.selectTitle')}
                </h2>
                <Badge variant="accent" size="xs" className="tabular-nums" data-testid="exp-compare-count">
                  {t('experiment.compare.selectedCount', { count: selectedCount })}
                </Badge>
              </div>
              <p className="mt-0.5 max-w-[58ch] text-[11px] leading-relaxed text-muted">
                {t('experiment.compare.defaultHint')}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              variant="secondary"
              size="xs"
              icon={Check}
              disabled={experiments.length === 0}
              onClick={onSelectAll}
              data-testid="exp-compare-select-all"
            >
              {t('experiment.compare.selectAll')}
            </Button>
            <Button
              variant="ghost"
              size="xs"
              icon={X}
              disabled={selectedCount === 0}
              onClick={onClear}
              data-testid="exp-compare-clear"
            >
              {t('experiment.compare.clear')}
            </Button>
          </div>
        </header>
        <div className="px-3.5 py-3">
          {experiments.length === 0 ? (
            <p className="text-[11.5px] leading-relaxed text-muted">{t('experiment.compare.noneDesc')}</p>
          ) : (
            <div className="exp-compare-chips" role="group" aria-label={t('experiment.compare.selectTitle')}>
              {experiments.map((experiment) => {
                const checked = selectedSet.has(experiment.id);
                return (
                  <label
                    key={experiment.id}
                    data-testid={`exp-compare-chip-${experiment.id}`}
                    title={`${experiment.name} · ${experiment.runId}`}
                    className={cn(
                      'exp-compare-chip flex cursor-pointer items-start gap-2 rounded-md border px-2.5 py-2 transition-colors duration-100',
                      checked
                        ? 'border-accent-line bg-accent-soft'
                        : 'border-line bg-surface hover:border-line-strong hover:bg-surface-2',
                    )}
                  >
                    <input
                      type="checkbox"
                      className="exp-check mt-0.5"
                      checked={checked}
                      aria-label={t('experiment.compare.selectLabel', { name: experiment.name })}
                      data-testid={`exp-compare-select-${experiment.id}`}
                      onChange={() => onToggle(experiment.id)}
                    />
                    <span className="line-clamp-2 min-w-0 flex-1 text-[11.5px] font-medium leading-snug text-ink">
                      {experiment.name}
                    </span>
                    <ExperimentStatusBadge status={experiment.status} progress={experiment.progress} size="xs" className="mt-px" />
                  </label>
                );
              })}
            </div>
          )}
        </div>
      </section>
  );

  return (
    <div className="space-y-3" data-testid="exp-compare">
      {/* ----------------------------- Action bar ----------------------------- */}
      <div
        className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-line bg-surface px-3.5 py-2.5"
        data-testid="exp-compare-actions"
      >
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-line bg-surface-2 text-violet">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[12.5px] font-semibold text-ink">{t('experiment.compare.toolbarTitle')}</h2>
              {canConvert ? (
                <Badge variant="accent" size="xs" className="tabular-nums" data-testid="exp-compare-summary">
                  {t('experiment.compare.actionSummary', { runs: selectedCount, metrics: matrix.columns.length })}
                </Badge>
              ) : null}
            </div>
            {canConvert ? (
              <p className="mt-0.5 text-[10.5px] leading-relaxed text-muted">{t('experiment.compare.toolbarDesc')}</p>
            ) : (
              <p
                id="exp-compare-convert-hint"
                className="mt-0.5 flex items-start gap-1.5 text-[10.5px] leading-relaxed text-muted"
                data-testid="exp-compare-convert-hint"
              >
                <CircleAlert className="mt-0.5 h-3 w-3 shrink-0 text-warn" aria-hidden="true" />
                <span>{hint}</span>
              </p>
            )}
          </div>
        </div>
        <Button
          variant="primary"
          size="sm"
          icon={Table2}
          disabled={!canConvert}
          aria-describedby={!canConvert ? 'exp-compare-convert-hint' : undefined}
          title={canConvert ? t('experiment.compare.convertAria') : hint}
          data-testid="exp-compare-convert"
          onClick={() => {
            if (canConvert) onConvert(matrix);
          }}
        >
          {t('experiment.compare.convert')}
        </Button>
      </div>

      {/* ----------------------------- Empty states / matrix ----------------------------- */}
      {selectedCount < 2 || !hasMetrics ? (
        <>
          {renderEmpty()}
          {renderSelection()}
        </>
      ) : (
        <>
          {renderSelection()}
          <section className="panel-card overflow-hidden" aria-labelledby="exp-compare-matrix-heading">
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3.5 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-line bg-surface-2 text-accent">
                  <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 id="exp-compare-matrix-heading" className="text-[13px] font-semibold tracking-[-0.01em] text-ink">
                      {t('experiment.compare.matrixTitle')}
                    </h2>
                    <Badge variant="neutral" size="xs" className="tabular-nums">
                      {selectedCount} × {matrix.columns.length}
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-muted">{t('experiment.compare.subtitle')}</p>
                </div>
              </div>
            </header>
            <div className="exp-matrix-scroll" data-testid="exp-compare-table">
              <table className="exp-matrix" data-testid="exp-compare-matrix">
                <caption className="sr-only">{t('experiment.compare.matrixTitle')}</caption>
                <thead>
                  <tr>
                    <th scope="col" className="exp-matrix-label">
                      {t('experiment.compare.method')}
                    </th>
                    {matrix.columns.map((column) => {
                      const directionLabel =
                        column.direction === 'lower'
                          ? t('experiment.compare.lowerBetter')
                          : t('experiment.compare.higherBetter');
                      return (
                        <th
                          key={column.id}
                          scope="col"
                          title={directionLabel}
                          data-testid={`exp-compare-col-${column.id}`}
                          data-direction={column.direction}
                        >
                          <span className="inline-flex items-center justify-center gap-1">
                            {column.label}
                            {column.direction === 'lower' ? (
                              <ArrowDown className="h-3 w-3 text-accent" aria-hidden="true" />
                            ) : (
                              <ArrowUp className="h-3 w-3 text-accent" aria-hidden="true" />
                            )}
                            <span className="sr-only">({directionLabel})</span>
                          </span>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {matrix.rows.map((row) => (
                    <tr
                      key={row.experiment.id}
                      data-testid={`exp-compare-row-${row.experiment.id}`}
                      data-status={row.experiment.status}
                    >
                      <th scope="row" className="exp-matrix-label">
                        <div className="text-[11.5px] font-medium leading-snug text-ink">{row.experiment.name}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                          <span className="mono text-[9.5px] font-normal text-faint">{row.experiment.runId}</span>
                          {row.experiment.status !== 'completed' ? (
                            <ExperimentStatusBadge
                              status={row.experiment.status}
                              progress={row.experiment.progress}
                              size="xs"
                            />
                          ) : null}
                        </div>
                      </th>
                      {matrix.columns.map((column) => {
                        const cell = row.cells[column.id];
                        const missing = cell.value === undefined;
                        const cellTitle = missing
                          ? t('experiment.compare.missing')
                          : cell.isBest
                            ? t('experiment.compare.cellBest')
                            : cell.isSecond
                              ? t('experiment.compare.cellSecond')
                              : undefined;
                        return (
                          <td
                            key={column.id}
                            title={cellTitle}
                            data-testid={`exp-compare-cell-${row.experiment.id}-${column.id}`}
                            data-best={cell.isBest ? 'true' : undefined}
                            data-second={cell.isSecond ? 'true' : undefined}
                            className={cn(
                              'tabular-nums',
                              missing ? 'text-faint' : 'text-ink-2',
                              cell.isBest && 'font-bold text-ink',
                              cell.isSecond && 'underline decoration-ink-2/80 decoration-[1.5px] underline-offset-2',
                            )}
                          >
                            {cell.text}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <footer className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line px-3.5 py-2.5 text-[10.5px]">
              <span className="font-bold text-ink">{t('experiment.compare.legendBest')}</span>
              <span className="text-ink-2 underline decoration-ink-2/80 underline-offset-2">
                {t('experiment.compare.legendSecond')}
              </span>
              <span className="text-muted">{t('experiment.compare.legendMissing')}</span>
              <span className="ml-auto inline-flex items-center gap-1.5 text-faint">
                <ArrowUp className="h-2.5 w-2.5" aria-hidden="true" />
                {t('experiment.compare.higherBetter')}
                <span aria-hidden="true">·</span>
                <ArrowDown className="h-2.5 w-2.5" aria-hidden="true" />
                {t('experiment.compare.lowerBetter')}
              </span>
            </footer>
          </section>

          <section className="panel-card overflow-hidden" aria-labelledby="exp-compare-insights-heading" data-testid="exp-compare-insights">
            <header className="flex items-center gap-2.5 border-b border-line px-3.5 py-2.5">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-line bg-surface-2 text-violet">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 id="exp-compare-insights-heading" className="text-[13px] font-semibold tracking-[-0.01em] text-ink">
                  {t('experiment.compare.insightsTitle')}
                </h2>
                <p className="mt-0.5 text-[11px] leading-relaxed text-muted">{t('experiment.compare.insightHint')}</p>
              </div>
            </header>
            <ul className="divide-y divide-line">
              {insights.map((insight, index) => {
                const meta = describeInsight(insight, t);
                const Icon = meta.icon;
                return (
                  <li
                    key={`${insight.kind}-${index}`}
                    className="flex items-start gap-2.5 px-3.5 py-2.5"
                    data-testid={`exp-compare-insight-${insight.kind}`}
                  >
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-sm border border-line bg-surface-2">
                      <Icon className={cn('h-3 w-3', meta.tone)} aria-hidden="true" />
                    </span>
                    <span className="min-w-0 text-[11.5px] leading-relaxed text-ink-2">{meta.text}</span>
                  </li>
                );
              })}
              <li
                className="flex items-start gap-2.5 bg-warn-soft/40 px-3.5 py-2.5"
                data-testid="exp-compare-demo-note"
              >
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-sm border border-warn/25 bg-warn-soft">
                  <Info className="h-3 w-3 text-warn" aria-hidden="true" />
                </span>
                <span className="min-w-0 text-[11px] leading-relaxed text-warn">
                  {t('experiment.compare.demoNote')}
                </span>
              </li>
            </ul>
          </section>
        </>
      )}
    </div>
  );
}