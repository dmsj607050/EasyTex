import { useEffect, useRef, useState } from 'react';
import { Info, Plus, Trash2, X } from 'lucide-react';
import type { ChartPoint, ChartSeries } from '@/types';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { Button, IconButton } from '@/components/ui';
import { createPoint, createSeries, resolvePaletteColors, toFiniteNumber } from '../figureUtils';

function formatEditableNumber(value: number): string {
  return Number.isFinite(value) ? String(value) : '';
}

/** Numeric input with a tolerant local draft: commits only valid finite numbers. */
function NumField({
  value,
  onCommit,
  ariaLabel,
  testId,
}: {
  value: number;
  onCommit: (value: number) => void;
  ariaLabel: string;
  testId: string;
}) {
  const [text, setText] = useState<string>(() => formatEditableNumber(value));
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) setText(formatEditableNumber(value));
  }, [value]);

  return (
    <input
      type="text"
      inputMode="decimal"
      value={text}
      aria-label={ariaLabel}
      data-testid={testId}
      className="figure-input figure-input-sm min-w-0 tabular-nums"
      onFocus={() => {
        focusedRef.current = true;
      }}
      onChange={(event) => {
        const raw = event.target.value;
        setText(raw);
        const trimmed = raw.trim();
        if (trimmed === '') return;
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed)) onCommit(parsed);
      }}
      onBlur={() => {
        focusedRef.current = false;
        const trimmed = text.trim();
        const parsed = trimmed === '' ? Number.NaN : Number(trimmed);
        if (Number.isFinite(parsed)) {
          setText(formatEditableNumber(parsed));
          if (parsed !== value) onCommit(parsed);
        } else {
          setText(formatEditableNumber(value));
        }
      }}
    />
  );
}

export interface ChartDataEditorProps {
  series: ChartSeries[];
  chartType: 'bar' | 'line' | 'scatter';
  palette: string[];
  onChange: (series: ChartSeries[]) => void;
  idPrefix: string;
}

/**
 * Generic series / point data editor shared by single charts and subplots.
 * Bar & line charts edit categorical (or numeric) X + numeric Y; scatter charts
 * additionally expose per-point labels.
 */
export function ChartDataEditor({ series, chartType, palette, onChange, idPrefix }: ChartDataEditorProps) {
  const { t } = useI18n();
  const colors = resolvePaletteColors(palette);
  const isScatter = chartType === 'scatter';
  const gridCols = isScatter
    ? 'grid-cols-[18px_minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.8fr)_28px]'
    : 'grid-cols-[18px_minmax(0,1fr)_minmax(0,1fr)_28px]';

  const updateSeries = (index: number, patch: Partial<ChartSeries>) => {
    onChange(series.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  };

  const updatePoint = (seriesIndex: number, pointIndex: number, patch: Partial<ChartPoint>) => {
    onChange(
      series.map((item, i) =>
        i === seriesIndex
          ? { ...item, data: item.data.map((point, p) => (p === pointIndex ? { ...point, ...patch } : point)) }
          : item,
      ),
    );
  };

  const addSeries = () => {
    const reference = series[0];
    onChange([...series, createSeries(series.length, colors[series.length % colors.length], chartType, reference)]);
  };

  const addPoint = (seriesIndex: number) => {
    const target = series[seriesIndex];
    if (!target) return;
    updateSeries(seriesIndex, { data: [...target.data, createPoint(chartType, target)] });
  };

  return (
    <div data-testid={idPrefix + '-data-editor'} className="min-w-0">
      <p className="mb-2.5 flex items-start gap-1.5 rounded-md border border-line bg-surface-2/40 px-2.5 py-2 text-[10.5px] leading-relaxed text-muted">
        <Info className="mt-[1px] h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
        <span>{t(isScatter ? 'figure.data.hintScatter' : 'figure.data.hintBarLine')}</span>
      </p>

      {series.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-line-strong px-3 py-5 text-center">
          <p className="text-[12px] font-medium text-ink-2">{t('figure.data.emptyTitle')}</p>
          <p className="text-[10.5px] leading-relaxed text-faint">{t('figure.data.emptyHint')}</p>
          <Button variant="secondary" size="sm" icon={Plus} onClick={addSeries} data-testid="chart-series-add">
            {t('figure.data.addSeries')}
          </Button>
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-2.5">
            {series.map((item, seriesIndex) => {
              const color = item.color || colors[seriesIndex % colors.length];
              const colorValue = /^#[0-9a-f]{6}$/i.test(color) ? color : '#4f84f2';
              const seriesLabel = item.name || t('figure.data.series', { n: seriesIndex + 1 });
              return (
                <div
                  key={item.id || 'series-' + seriesIndex}
                  data-testid={'chart-series-' + seriesIndex}
                  className="min-w-0 rounded-md border border-line bg-surface-2/40 p-2"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <input
                      type="color"
                      value={colorValue}
                      onChange={(event) => updateSeries(seriesIndex, { color: event.target.value })}
                      aria-label={t('figure.data.seriesColor') + ' · ' + seriesLabel}
                      title={t('figure.data.seriesColor')}
                      data-testid={'chart-series-color-' + seriesIndex}
                      className="h-7 w-7 shrink-0 cursor-pointer rounded-md border border-line-strong bg-surface p-0.5"
                    />
                    <input
                      type="text"
                      value={item.name}
                      onChange={(event) => updateSeries(seriesIndex, { name: event.target.value })}
                      aria-label={t('figure.data.seriesName')}
                      placeholder={t('figure.data.seriesNamePlaceholder')}
                      data-testid={'chart-series-name-' + seriesIndex}
                      className="figure-input figure-input-sm min-w-0 flex-1 font-medium"
                    />
                    <span className="hidden shrink-0 rounded-sm bg-surface px-1.5 py-0.5 text-[9.5px] tabular-nums text-faint sm:inline">
                      {t('figure.data.pointsCount', { count: item.data.length })}
                    </span>
                    <IconButton
                      label={t('figure.data.removeSeries', { n: seriesIndex + 1 })}
                      icon={Trash2}
                      size="sm"
                      variant="ghost"
                      onClick={() => onChange(series.filter((_, i) => i !== seriesIndex))}
                      data-testid={'chart-series-remove-' + seriesIndex}
                      className="h-7 w-7 shrink-0 text-muted hover:text-danger"
                    />
                  </div>

                  <div className="mt-2 flex min-w-0 flex-col gap-1">
                    <div
                      className={cn(
                        'grid items-center gap-1.5 px-0.5 text-[9.5px] font-semibold uppercase tracking-[0.06em] text-faint',
                        gridCols,
                      )}
                      aria-hidden="true"
                    >
                      <span className="text-center">#</span>
                      <span>{t('figure.data.x')}</span>
                      <span>{t('figure.data.y')}</span>
                      {isScatter ? <span>{t('figure.data.label')}</span> : null}
                      <span />
                    </div>

                    {item.data.length === 0 ? (
                      <p className="rounded-md border border-dashed border-line px-2 py-2 text-center text-[10.5px] text-faint">
                        {t('figure.data.emptyTitle')}
                      </p>
                    ) : null}

                    {item.data.map((point, pointIndex) => {
                      const invalidX = isScatter && toFiniteNumber(point.x) === null;
                      const pointLabel = seriesLabel + ' · ' + t('figure.data.pointIndex', { n: pointIndex + 1 });
                      return (
                        <div key={pointIndex} className={cn('grid min-w-0 items-center gap-1.5', gridCols)}>
                          <span className="text-center text-[9.5px] tabular-nums text-faint">{pointIndex + 1}</span>
                          <input
                            type="text"
                            value={String(point.x ?? '')}
                            onChange={(event) => updatePoint(seriesIndex, pointIndex, { x: event.target.value })}
                            aria-label={pointLabel + ' ' + t('figure.data.x')}
                            aria-invalid={invalidX || undefined}
                            title={invalidX ? t('figure.data.scatterXInvalid') : undefined}
                            placeholder={isScatter ? t('figure.data.xPlaceholderNumber') : t('figure.data.xPlaceholderCategory')}
                            data-testid={'chart-point-x-' + seriesIndex + '-' + pointIndex}
                            className={cn('figure-input figure-input-sm min-w-0', invalidX && 'border-danger')}
                            style={invalidX ? { borderColor: 'var(--danger)' } : undefined}
                          />
                          <NumField
                            value={point.y}
                            onCommit={(value) => updatePoint(seriesIndex, pointIndex, { y: value })}
                            ariaLabel={pointLabel + ' ' + t('figure.data.y')}
                            testId={'chart-point-y-' + seriesIndex + '-' + pointIndex}
                          />
                          {isScatter ? (
                            <input
                              type="text"
                              value={point.label ?? ''}
                              onChange={(event) =>
                                updatePoint(seriesIndex, pointIndex, { label: event.target.value || undefined })
                              }
                              aria-label={pointLabel + ' ' + t('figure.data.label')}
                              placeholder={t('figure.data.labelPlaceholder')}
                              data-testid={'chart-point-label-' + seriesIndex + '-' + pointIndex}
                              className="figure-input figure-input-sm min-w-0"
                            />
                          ) : null}
                          <IconButton
                            label={t('figure.data.removePoint', { n: pointIndex + 1 })}
                            icon={X}
                            size="sm"
                            variant="ghost"
                            onClick={() => updateSeries(seriesIndex, { data: item.data.filter((_, p) => p !== pointIndex) })}
                            data-testid={'chart-point-remove-' + seriesIndex + '-' + pointIndex}
                            className="h-7 w-7 justify-self-center text-muted hover:text-danger"
                          />
                        </div>
                      );
                    })}
                  </div>

                  <div className="mt-2 flex items-center justify-between gap-2">
                    <Button
                      variant="ghost"
                      size="xs"
                      icon={Plus}
                      onClick={() => addPoint(seriesIndex)}
                      data-testid="chart-point-add"
                      data-series-index={seriesIndex}
                      className="text-accent hover:bg-accent-soft"
                    >
                      {t('figure.data.addPoint')}
                    </Button>
                    <span className="text-[9.5px] tabular-nums text-faint sm:hidden">
                      {t('figure.data.pointsCount', { count: item.data.length })}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mt-2.5">
            <Button variant="secondary" size="sm" icon={Plus} onClick={addSeries} data-testid="chart-series-add">
              {t('figure.data.addSeries')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
