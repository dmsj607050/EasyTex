import type { CSSProperties } from 'react';
import { CircleAlert, CircleCheck, Clock, FlaskConical, LoaderCircle, Trophy, type LucideIcon } from 'lucide-react';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { formatDate, formatDateTime, relativeTime } from '@/lib/format';
import type { Experiment } from '@/types';
import { formatMetricValue } from './utils';

interface StatCellProps {
  testId: string;
  icon: LucideIcon;
  iconClass?: string;
  label: string;
  value: string;
  hint?: string;
  hintTitle?: string;
  valueTitle?: string;
}

function StatCell({ testId, icon: Icon, iconClass, label, value, hint, hintTitle, valueTitle }: StatCellProps) {
  // Long relative times (e.g. "24 seconds ago" in English) step down a size so
  // they never get cut off in the narrow 6-column strip.
  const longValue = value.length > 10;
  return (
    <div className="exp-stat" data-testid={testId}>
      <div className="flex items-center gap-1.5 text-[9.5px] font-semibold uppercase tracking-[0.08em] text-faint">
        <Icon className={cn('h-3 w-3 shrink-0', iconClass)} aria-hidden="true" />
        <span className="truncate">{label}</span>
      </div>
      <div
        className={cn(
          'mt-1.5 truncate font-semibold leading-none tracking-[-0.02em] text-ink tabular-nums',
          longValue ? 'text-[13px]' : 'text-[17px]',
        )}
        title={valueTitle ?? value}
        data-testid={`${testId}-value`}
      >
        {value}
      </div>
      {hint ? (
        <div className="mt-1.5 truncate text-[10px] leading-none text-faint" title={hintTitle ?? hint}>
          {hint}
        </div>
      ) : (
        <div className="mt-1.5 h-[10px]" aria-hidden="true" />
      )}
    </div>
  );
}

/**
 * Top stats strip: total runs, completed, running, queued/failed, best mIoU
 * (only when a run reports mIoU) and last updated. All values are derived
 * from the simulated experiments currently in the project.
 */
export function StatsStrip({ experiments }: { experiments: Experiment[] }) {
  const { t, locale } = useI18n();

  let completed = 0;
  let running = 0;
  let queued = 0;
  let failed = 0;
  let runningProgressSum = 0;
  let bestMiou: { value: number; unit?: string; name: string } | null = null;
  let lastUpdated: string | undefined;
  let lastUpdatedMs = Number.NEGATIVE_INFINITY;

  for (const experiment of experiments) {
    if (experiment.status === 'completed') completed += 1;
    else if (experiment.status === 'running') {
      running += 1;
      runningProgressSum += experiment.progress ?? 0;
    } else if (experiment.status === 'queued') queued += 1;
    else if (experiment.status === 'failed') failed += 1;

    for (const metric of experiment.metrics) {
      if (/^miou$/i.test(metric.name.trim()) && Number.isFinite(metric.value)) {
        if (!bestMiou || metric.value > bestMiou.value) {
          bestMiou = { value: metric.value, unit: metric.unit, name: experiment.name };
        }
      }
    }

    const updatedMs = Date.parse(experiment.updatedAt);
    if (!Number.isNaN(updatedMs) && updatedMs > lastUpdatedMs) {
      lastUpdatedMs = updatedMs;
      lastUpdated = experiment.updatedAt;
    }
  }

  const total = experiments.length;
  const queuedFailed = queued + failed;
  const avgProgress = running > 0 ? Math.round(runningProgressSum / running) : 0;
  const columnCount = 4 + (bestMiou ? 1 : 0) + 1;
  const updatedRelative = lastUpdated ? relativeTime(lastUpdated, locale) : t('experiment.stats.never');
  const updatedHint = lastUpdated
    ? formatDate(lastUpdated, locale, { month: 'short', day: 'numeric' })
    : undefined;
  const updatedTitle = lastUpdated ? formatDateTime(lastUpdated, locale) : undefined;

  return (
    <div
      className="exp-stats mt-3.5"
      style={{ '--exp-stat-cols': columnCount } as CSSProperties}
      data-testid="exp-stats"
      role="group"
      aria-label={t('experiment.eyebrow')}
    >
      <StatCell
        testId="exp-stat-total"
        icon={FlaskConical}
        iconClass="text-accent"
        label={t('experiment.stats.total')}
        value={String(total)}
      />
      <StatCell
        testId="exp-stat-completed"
        icon={CircleCheck}
        iconClass="text-ok"
        label={t('experiment.stats.completed')}
        value={String(completed)}
        hint={total > 0 ? t('experiment.stats.completionRate', { value: Math.round((completed / total) * 100) }) : undefined}
      />
      <StatCell
        testId="exp-stat-running"
        icon={LoaderCircle}
        iconClass={cn('text-accent', running > 0 && 'animate-spin-slow')}
        label={t('experiment.stats.running')}
        value={String(running)}
        hint={running > 0 ? t('experiment.stats.runningHint', { value: avgProgress }) : undefined}
      />
      <StatCell
        testId="exp-stat-queued-failed"
        icon={CircleAlert}
        iconClass={failed > 0 ? 'text-danger' : queuedFailed > 0 ? 'text-warn' : 'text-faint'}
        label={t('experiment.stats.queuedFailed')}
        value={String(queuedFailed)}
        hint={queuedFailed > 0 ? t('experiment.stats.queuedFailedHint', { queued, failed }) : undefined}
      />
      {bestMiou ? (
        <StatCell
          testId="exp-stat-best-miou"
          icon={Trophy}
          iconClass="text-ok"
          label={t('experiment.stats.bestMiou')}
          value={formatMetricValue(bestMiou.value, bestMiou.unit)}
          hint={t('experiment.stats.bestMiouHint', { name: bestMiou.name })}
          hintTitle={bestMiou.name}
        />
      ) : null}
      <StatCell
        testId="exp-stat-updated"
        icon={Clock}
        iconClass="text-faint"
        label={t('experiment.stats.updated')}
        value={updatedRelative}
        hint={updatedHint}
        valueTitle={updatedTitle}
      />
    </div>
  );
}
