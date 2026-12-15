import { useEffect, useState } from 'react';
import {
  BarChart3,
  ChartLine,
  ChartScatter,
  Info,
  LayoutGrid,
  Palette,
  Plus,
  SlidersHorizontal,
  Table2,
  Trash2,
} from 'lucide-react';
import type { ChartConfig, ChartSubplot, Figure } from '@/types';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { Badge, Button, IconButton } from '@/components/ui';
import { toastInfo } from '@/store/useToastStore';
import {
  PALETTES,
  SUBPLOT_PRESET_TITLES,
  applyPalette,
  buildDefaultSubplots,
  chartTypeLabelKey,
  coerceSeriesForType,
  makeDefaultSubplotPreset,
  resolvePaletteColors,
} from '../figureUtils';
import { ChartDataEditor } from './ChartDataEditor';
import { CardSection, Field, ToggleRow } from './Fields';

const TYPE_ICONS = {
  bar: BarChart3,
  line: ChartLine,
  scatter: ChartScatter,
  multi: LayoutGrid,
} as const;

const SUBPLOT_TYPE_ICONS = {
  bar: BarChart3,
  line: ChartLine,
  scatter: ChartScatter,
} as const;

const CHART_TYPES: ChartConfig['chartType'][] = ['bar', 'line', 'scatter', 'multi'];
const SUBPLOT_TYPES: ('bar' | 'line' | 'scatter')[] = ['bar', 'line', 'scatter'];

export interface ChartBuilderProps {
  figure: Figure;
  config: ChartConfig;
  onChange: (next: ChartConfig) => void;
}

/**
 * Live chart builder: type switching, data editing (single + subplots), style
 * controls and palette presets. Every change is persisted immediately by the parent.
 */
export function ChartBuilder({ figure, config, onChange }: ChartBuilderProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<'data' | 'style'>('data');
  const [selectedSubplotId, setSelectedSubplotId] = useState<string | null>(null);

  useEffect(() => {
    setSelectedSubplotId(null);
  }, [figure.id]);

  const palette = resolvePaletteColors(config.palette);
  const subplots = config.subplots ?? [];
  const activeSubplot: ChartSubplot | null = subplots.find((sp) => sp.id === selectedSubplotId) ?? subplots[0] ?? null;
  const isMulti = config.chartType === 'multi';
  const singleType: 'bar' | 'line' | 'scatter' =
    config.chartType === 'line' ? 'line' : config.chartType === 'scatter' ? 'scatter' : 'bar';

  const handleTypeChange = (nextType: ChartConfig['chartType']) => {
    if (nextType === config.chartType) return;
    if (nextType === 'multi') {
      const hasSubplots = Boolean(config.subplots && config.subplots.length >= 2);
      const nextSubplots = hasSubplots ? (config.subplots as ChartSubplot[]) : buildDefaultSubplots();
      onChange({ ...config, chartType: 'multi', subplots: nextSubplots });
      setSelectedSubplotId(nextSubplots[0]?.id ?? null);
      setTab('data');
      if (!hasSubplots) toastInfo(t('figure.builder.switchedMulti'));
      return;
    }

    let baseSeries = config.series;
    let sourceType: ChartConfig['chartType'] = config.chartType;
    if (baseSeries.length === 0 && config.subplots && config.subplots.length > 0) {
      const donor = config.subplots.find((sp) => sp.chartType === nextType) ?? config.subplots[0];
      baseSeries = donor.series;
      sourceType = donor.chartType;
    } else if (config.chartType === 'multi') {
      sourceType = 'bar';
    }
    const coerced = coerceSeriesForType(baseSeries, sourceType, nextType);
    onChange({ ...config, chartType: nextType, series: coerced });
    setTab('data');
  };

  const updateSubplot = (patch: Partial<ChartSubplot>) => {
    if (!activeSubplot) return;
    onChange({
      ...config,
      subplots: subplots.map((sp) => (sp.id === activeSubplot.id ? { ...sp, ...patch } : sp)),
    });
  };

  const nextSubplotPresetIndex = (): number => {
    const used = new Set(subplots.map((sp) => sp.title.trim()));
    for (let i = 0; i < SUBPLOT_PRESET_TITLES.length; i += 1) {
      if (!used.has(SUBPLOT_PRESET_TITLES[i])) return i;
    }
    return subplots.length % SUBPLOT_PRESET_TITLES.length;
  };

  const handleAddSubplot = () => {
    if (subplots.length >= 4) {
      toastInfo(t('figure.builder.subplotMax'));
      return;
    }
    if (subplots.length === 0) {
      const defaults = buildDefaultSubplots();
      onChange({ ...config, subplots: defaults });
      setSelectedSubplotId(defaults[0]?.id ?? null);
      return;
    }
    const preset = makeDefaultSubplotPreset(nextSubplotPresetIndex());
    const nextSubplots = [...subplots, preset];
    onChange({ ...config, subplots: nextSubplots });
    setSelectedSubplotId(preset.id);
    setTab('data');
    toastInfo(t('figure.builder.subplotAdded', { letter: String.fromCharCode(97 + (nextSubplots.length - 1)) }));
  };

  const handleRemoveSubplot = () => {
    if (subplots.length <= 2) {
      toastInfo(t('figure.builder.subplotMin'));
      return;
    }
    if (!activeSubplot) return;
    const index = subplots.findIndex((sp) => sp.id === activeSubplot.id);
    const nextSubplots = subplots.filter((sp) => sp.id !== activeSubplot.id);
    onChange({ ...config, subplots: nextSubplots });
    const neighbor = nextSubplots[Math.min(Math.max(index, 0), nextSubplots.length - 1)] ?? null;
    setSelectedSubplotId(neighbor?.id ?? null);
    toastInfo(t('figure.builder.subplotRemoved'));
  };

  const handleSubplotType = (nextType: 'bar' | 'line' | 'scatter') => {
    if (!activeSubplot || activeSubplot.chartType === nextType) return;
    updateSubplot({
      chartType: nextType,
      series: coerceSeriesForType(activeSubplot.series, activeSubplot.chartType, nextType),
    });
  };

  const layoutLabel = subplots.length <= 2 ? '1×2' : '2×2';

  return (
    <CardSection
      icon={SlidersHorizontal}
      title={t('figure.builder.title')}
      action={<Badge variant="neutral" size="xs">{t(chartTypeLabelKey(config.chartType))}</Badge>}
      testId="chart-builder"
    >
      {/* Type switcher */}
      <div className="mb-3">
        <div className="mb-1.5 text-[11.5px] font-medium text-ink-2">{t('figure.builder.type')}</div>
        <div
          role="group"
          aria-label={t('figure.builder.type')}
          className="figure-type-grid rounded-md border border-line bg-surface-2/70 p-0.5"
        >
          {CHART_TYPES.map((type) => {
            const Icon = TYPE_ICONS[type];
            const active = config.chartType === type;
            return (
              <button
                key={type}
                type="button"
                aria-pressed={active}
                data-testid={'chart-type-' + type}
                onClick={() => handleTypeChange(type)}
                className={cn(
                  'inline-flex h-8 min-w-0 items-center justify-center gap-1.5 rounded-[5px] px-1.5 text-[11.5px] font-medium transition-colors',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                  active
                    ? 'bg-surface text-ink shadow-sm ring-1 ring-line-strong'
                    : 'text-muted hover:bg-surface/60 hover:text-ink',
                )}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{t('figure.type.' + type)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Tabs */}
      <div role="tablist" aria-label={t('figure.builder.title')} className="mb-3 flex items-center gap-0.5 border-b border-line">
        {(
          [
            { id: 'data' as const, label: t('figure.builder.tabData'), icon: Table2, testId: 'chart-tab-data' },
            { id: 'style' as const, label: t('figure.builder.tabStyle'), icon: Palette, testId: 'chart-tab-style' },
          ]
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={item.testId}
              onClick={() => setTab(item.id)}
              className={cn(
                'inline-flex h-8 items-center gap-1.5 border-b-2 px-2.5 text-[11.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                active ? '-mb-px border-accent text-ink' : 'border-transparent text-muted hover:text-ink',
              )}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* Data tab */}
      {tab === 'data' ? (
        <div role="tabpanel" aria-label={t('figure.builder.tabData')}>
          {isMulti ? (
            subplots.length === 0 || !activeSubplot ? (
              <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-line-strong px-3 py-5 text-center">
                <p className="text-[12px] font-medium text-ink-2">{t('figure.builder.emptySeries')}</p>
                <p className="text-[10.5px] leading-relaxed text-faint">{t('figure.subplot.countHint')}</p>
                <Button variant="secondary" size="sm" icon={Plus} onClick={handleAddSubplot} data-testid="subplot-add">
                  {t('figure.subplot.add')}
                </Button>
              </div>
            ) : (
              <>
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[10.5px] text-muted" data-testid="subplot-layout">
                    {t('figure.builder.subplotCount', { count: subplots.length })} · {layoutLabel}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="secondary"
                      size="xs"
                      icon={Plus}
                      onClick={handleAddSubplot}
                      disabled={subplots.length >= 4}
                      title={subplots.length >= 4 ? t('figure.builder.subplotMax') : t('figure.subplot.add')}
                      data-testid="subplot-add"
                    >
                      {t('figure.subplot.add')}
                    </Button>
                    <IconButton
                      label={t('figure.subplot.remove')}
                      icon={Trash2}
                      size="sm"
                      variant="ghost"
                      onClick={handleRemoveSubplot}
                      disabled={subplots.length <= 2}
                      data-testid="subplot-remove"
                      className="text-muted hover:text-danger disabled:opacity-40"
                    />
                  </div>
                </div>

                <div className="mb-1.5 flex flex-wrap gap-1" role="group" aria-label={t('figure.builder.title')}>
                  {subplots.map((subplot, index) => {
                    const letter = String.fromCharCode(97 + (index % 26));
                    const active = subplot.id === activeSubplot.id;
                    return (
                      <button
                        key={subplot.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSelectedSubplotId(subplot.id)}
                        data-testid={'subplot-tab-' + index}
                        className={cn(
                          'inline-flex h-7 max-w-full items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                          active
                            ? 'border-accent-line/80 bg-accent-soft text-accent'
                            : 'border-line bg-surface text-muted hover:border-line-strong hover:text-ink',
                        )}
                      >
                        <span>({letter})</span>
                        <span className="max-w-[140px] truncate">
                          {subplot.title.trim() || t('figure.subplot.defaultTitle', { n: index + 1 })}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <p className="mb-2.5 text-[10.5px] leading-relaxed text-faint">{t('figure.builder.subplotHint')}</p>

                <div className="rounded-md border border-line bg-surface-2/30 p-2.5">
                  <Field label={t('figure.subplot.title')} htmlFor="figure-subplot-title">
                    <input
                      id="figure-subplot-title"
                      type="text"
                      value={activeSubplot.title}
                      onChange={(event) => updateSubplot({ title: event.target.value })}
                      placeholder={t('figure.subplot.titlePlaceholder')}
                      data-testid="subplot-title"
                      className="figure-input font-medium"
                    />
                  </Field>

                  <div className="mt-2.5">
                    <div className="mb-1.5 text-[11.5px] font-medium text-ink-2">{t('figure.subplot.type')}</div>
                    <div
                      role="group"
                      aria-label={t('figure.subplot.type')}
                      className="grid grid-cols-3 gap-1 rounded-md border border-line bg-surface-2/70 p-0.5"
                    >
                      {SUBPLOT_TYPES.map((type) => {
                        const Icon = SUBPLOT_TYPE_ICONS[type];
                        const active = activeSubplot.chartType === type;
                        return (
                          <button
                            key={type}
                            type="button"
                            aria-pressed={active}
                            data-testid={'subplot-type-' + type}
                            onClick={() => handleSubplotType(type)}
                            className={cn(
                              'inline-flex h-7 min-w-0 items-center justify-center gap-1.5 rounded-[5px] px-1.5 text-[11px] font-medium transition-colors',
                              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                              active
                                ? 'bg-surface text-ink shadow-sm ring-1 ring-line-strong'
                                : 'text-muted hover:bg-surface/60 hover:text-ink',
                            )}
                          >
                            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">{t('figure.type.' + type)}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <Field label={t('figure.builder.xLabel')} htmlFor="figure-subplot-xlabel">
                      <input
                        id="figure-subplot-xlabel"
                        type="text"
                        value={activeSubplot.xLabel ?? ''}
                        onChange={(event) => updateSubplot({ xLabel: event.target.value })}
                        data-testid="subplot-xlabel"
                        className="figure-input"
                      />
                    </Field>
                    <Field label={t('figure.builder.yLabel')} htmlFor="figure-subplot-ylabel">
                      <input
                        id="figure-subplot-ylabel"
                        type="text"
                        value={activeSubplot.yLabel ?? ''}
                        onChange={(event) => updateSubplot({ yLabel: event.target.value })}
                        data-testid="subplot-ylabel"
                        className="figure-input"
                      />
                    </Field>
                  </div>

                  <div className="mt-3 border-t border-line pt-3">
                    <ChartDataEditor
                      series={activeSubplot.series}
                      chartType={activeSubplot.chartType}
                      palette={palette}
                      onChange={(series) => updateSubplot({ series })}
                      idPrefix={'subplot-' + activeSubplot.id}
                    />
                  </div>
                </div>
              </>
            )
          ) : (
            <ChartDataEditor
              series={config.series}
              chartType={singleType}
              palette={palette}
              onChange={(series) => onChange({ ...config, series })}
              idPrefix="chart"
            />
          )}
        </div>
      ) : (
        /* Style tab */
        <div role="tabpanel" aria-label={t('figure.builder.tabStyle')} className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t('figure.builder.chartTitle')} htmlFor="figure-chart-title" className="sm:col-span-2">
              <input
                id="figure-chart-title"
                type="text"
                value={config.title}
                onChange={(event) => onChange({ ...config, title: event.target.value })}
                placeholder={t('figure.builder.titlePlaceholder')}
                data-testid="chart-title"
                className="figure-input"
              />
            </Field>
            <Field label={t('figure.builder.subtitle')} htmlFor="figure-chart-subtitle" className="sm:col-span-2">
              <input
                id="figure-chart-subtitle"
                type="text"
                value={config.subtitle ?? ''}
                onChange={(event) => onChange({ ...config, subtitle: event.target.value || undefined })}
                placeholder={t('figure.builder.subtitlePlaceholder')}
                data-testid="chart-subtitle"
                className="figure-input"
              />
            </Field>
            {isMulti ? (
              <p className="flex items-start gap-1.5 rounded-md border border-line bg-surface-2/40 px-2.5 py-2 text-[10.5px] leading-relaxed text-muted sm:col-span-2">
                <Info className="mt-[1px] h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
                <span>{t('figure.builder.subplotAxisHint')}</span>
              </p>
            ) : (
              <>
                <Field label={t('figure.builder.xLabel')} htmlFor="figure-chart-xlabel">
                  <input
                    id="figure-chart-xlabel"
                    type="text"
                    value={config.xLabel ?? ''}
                    onChange={(event) => onChange({ ...config, xLabel: event.target.value })}
                    data-testid="chart-xlabel"
                    className="figure-input"
                  />
                </Field>
                <Field label={t('figure.builder.yLabel')} htmlFor="figure-chart-ylabel">
                  <input
                    id="figure-chart-ylabel"
                    type="text"
                    value={config.yLabel ?? ''}
                    onChange={(event) => onChange({ ...config, yLabel: event.target.value })}
                    data-testid="chart-ylabel"
                    className="figure-input"
                  />
                </Field>
              </>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <ToggleRow
              label={t('figure.builder.showLegend')}
              checked={config.showLegend}
              onChange={(checked) => onChange({ ...config, showLegend: checked })}
              testId="chart-show-legend"
            />
            <ToggleRow
              label={t('figure.builder.showGrid')}
              checked={config.showGrid}
              onChange={(checked) => onChange({ ...config, showGrid: checked })}
              testId="chart-show-grid"
            />
          </div>

          <div>
            <div className="mb-1.5 text-[11.5px] font-medium text-ink-2">{t('figure.builder.palette')}</div>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3" role="group" aria-label={t('figure.builder.palette')}>
              {PALETTES.map((preset) => {
                const active = palette.join(',') === preset.colors.join(',');
                return (
                  <button
                    key={preset.key}
                    type="button"
                    aria-pressed={active}
                    data-testid={'chart-palette-' + preset.key}
                    onClick={() => onChange(applyPalette(config, preset.colors))}
                    className={cn(
                      'flex min-w-0 items-center gap-2 rounded-md border px-2 py-1.5 text-left transition-colors',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                      active
                        ? 'border-accent-line bg-accent-soft'
                        : 'border-line bg-surface hover:border-line-strong hover:bg-surface-2',
                    )}
                  >
                    <span className="flex shrink-0 -space-x-1" aria-hidden="true">
                      {preset.colors.slice(0, 4).map((color) => (
                        <span
                          key={color}
                          className="h-3 w-3 rounded-full border border-surface"
                          style={{ background: color }}
                        />
                      ))}
                    </span>
                    <span className={cn('truncate text-[10.5px] font-medium', active ? 'text-accent' : 'text-ink-2')}>
                      {t('figure.palette.' + preset.key)}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="mt-1.5 text-[10.5px] leading-relaxed text-faint">{t('figure.builder.paletteHint')}</p>
          </div>
        </div>
      )}
    </CardSection>
  );
}
