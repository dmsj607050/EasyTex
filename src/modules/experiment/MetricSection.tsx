import { CircleAlert, Gauge, Plus, Trash2 } from 'lucide-react';
import { Badge, Button, IconButton } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { parseMetricInput, type MetricDirection } from './utils';
import type { ExperimentDraftActions, MetricDraftRow } from './useExperimentDraft';

type MetricActions = Pick<
  ExperimentDraftActions,
  | 'addMetric'
  | 'removeMetric'
  | 'changeMetricName'
  | 'changeMetricValue'
  | 'changeMetricUnit'
  | 'changeMetricDirection'
  | 'blurMetricName'
  | 'blurMetricValue'
  | 'blurMetricUnit'
>;

interface MetricSectionProps {
  rows: MetricDraftRow[];
  autoFocusKey: string | null;
  hasIncomplete: boolean;
  actions: MetricActions;
}

/**
 * Editable metric rows: name / value / unit / direction, plus add & remove.
 * Used inside the experiment detail; persistence and validation live in the
 * draft hook so rows never lose focus while typing.
 */
export function MetricSection({ rows, autoFocusKey, hasIncomplete, actions }: MetricSectionProps) {
  const { t } = useI18n();
  return (
    <section
      className="panel-card overflow-hidden"
      data-testid="exp-metrics"
      aria-labelledby="exp-metrics-heading"
    >
      <header className="flex items-start justify-between gap-3 border-b border-line px-3.5 py-2.5">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-line bg-surface-2 text-accent">
            <Gauge className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="exp-metrics-heading" className="text-[13px] font-semibold tracking-[-0.01em] text-ink">
                {t('experiment.metrics.title')}
              </h2>
              <Badge variant="neutral" size="xs" className="tabular-nums">
                {rows.length}
              </Badge>
            </div>
            <p className="mt-1 max-w-[52ch] text-[11px] leading-relaxed text-muted">{t('experiment.metrics.desc')}</p>
          </div>
        </div>
        <Button
          variant="subtle"
          size="xs"
          icon={Plus}
          onClick={actions.addMetric}
          data-testid="exp-add-metric"
        >
          {t('experiment.metrics.add')}
        </Button>
      </header>

      <div className="px-3.5 py-3">
        {rows.length === 0 ? (
          <div className="rounded-md border border-dashed border-line-strong bg-surface-2/40 px-3 py-4 text-center">
            <p className="text-[11.5px] leading-relaxed text-muted">{t('experiment.metrics.empty')}</p>
          </div>
        ) : (
          <>
            <div className="exp-metric-grid mb-1 px-0.5" aria-hidden="true">
              <span className="eyebrow text-[9.5px]">{t('experiment.metrics.colName')}</span>
              <span className="eyebrow text-right text-[9.5px]">{t('experiment.metrics.colValue')}</span>
              <span className="eyebrow text-[9.5px]">{t('experiment.metrics.colUnit')}</span>
              <span className="eyebrow text-[9.5px]">{t('experiment.metrics.colDirection')}</span>
              <span />
            </div>
            <div className="space-y-1.5">
              {rows.map((row, index) => {
                const position = index + 1;
                const nameInvalid = row.touched && !row.name.trim();
                const valueInvalid = parseMetricInput(row.value).invalid;
                const rowName = row.name.trim();
                const removeLabel = rowName
                  ? t('experiment.metrics.remove', { name: rowName })
                  : t('experiment.metrics.removeUnnamed', { index: position });
                const directionLabel =
                  row.direction === 'lower' ? t('experiment.direction.lower') : t('experiment.direction.higher');
                return (
                  <div
                    key={row.key}
                    className="exp-metric-grid"
                    data-testid={`exp-metric-row-${index}`}
                    data-metric-name={rowName || undefined}
                  >
                    <input
                      type="text"
                      className="exp-field"
                      value={row.name}
                      placeholder={t('experiment.metrics.namePlaceholder')}
                      aria-label={`${t('experiment.metrics.colName')} ${position}`}
                      aria-invalid={nameInvalid || undefined}
                      autoFocus={autoFocusKey === row.key}
                      autoComplete="off"
                      spellCheck={false}
                      data-testid={`exp-metric-name-${index}`}
                      onChange={(event) => actions.changeMetricName(row.key, event.target.value)}
                      onBlur={() => actions.blurMetricName(row.key)}
                    />
                    <input
                      type="text"
                      inputMode="decimal"
                      className="exp-field text-right tabular-nums"
                      value={row.value}
                      placeholder={t('experiment.metrics.valuePlaceholder')}
                      aria-label={`${t('experiment.metrics.colValue')} ${position}`}
                      aria-invalid={valueInvalid || undefined}
                      autoComplete="off"
                      spellCheck={false}
                      data-testid={`exp-metric-value-${index}`}
                      onChange={(event) => actions.changeMetricValue(row.key, event.target.value)}
                      onBlur={() => actions.blurMetricValue(row.key)}
                    />
                    <input
                      type="text"
                      className="exp-field"
                      value={row.unit}
                      placeholder={t('experiment.metrics.unitPlaceholder')}
                      aria-label={`${t('experiment.metrics.colUnit')} ${position}`}
                      autoComplete="off"
                      spellCheck={false}
                      data-testid={`exp-metric-unit-${index}`}
                      onChange={(event) => actions.changeMetricUnit(row.key, event.target.value)}
                      onBlur={() => actions.blurMetricUnit(row.key)}
                    />
                    <select
                      className={cn('exp-select')}
                      value={row.direction}
                      title={directionLabel}
                      aria-label={`${t('experiment.direction.aria')} ${position}`}
                      data-testid={`exp-metric-direction-${index}`}
                      onChange={(event) =>
                        actions.changeMetricDirection(row.key, event.target.value as MetricDirection)
                      }
                    >
                      <option value="higher">{t('experiment.direction.higherShort')}</option>
                      <option value="lower">{t('experiment.direction.lowerShort')}</option>
                    </select>
                    <IconButton
                      label={removeLabel}
                      icon={Trash2}
                      size="sm"
                      variant="ghost"
                      className="text-muted hover:bg-danger-soft hover:text-danger"
                      data-testid={`exp-metric-remove-${index}`}
                      onClick={() => actions.removeMetric(row.key)}
                    />
                  </div>
                );
              })}
            </div>
          </>
        )}
        {rows.length > 0 && hasIncomplete ? (
          <p className="mt-2 flex items-start gap-1.5 text-[10.5px] leading-relaxed text-warn" role="status">
            <CircleAlert className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            <span>{t('experiment.metrics.incompleteHint')}</span>
          </p>
        ) : null}
      </div>
    </section>
  );
}
