import { useEffect, useMemo, useRef, useState } from 'react';
import { Image as ImageIcon, ImageOff, Inbox, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import type { Figure } from '@/types';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { IconButton } from '@/components/ui';
import { MiniChart } from '../charts';
import { chartTypeLabelKey, isSeededFigure, kindLabelKey } from '../figureUtils';

type RailFilter = 'all' | 'charts' | 'assets';

export interface AssetRailProps {
  projectId: string;
  figures: Figure[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
}

function isChartFigure(figure: Figure): boolean {
  return Boolean(figure.chartConfig) || figure.kind === 'chart';
}

export function AssetRail({ projectId, figures, selectedId, onSelect, collapsed, onToggleCollapsed }: AssetRailProps) {
  const { t } = useI18n();
  const [filter, setFilter] = useState<RailFilter>('all');
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setFilter('all');
  }, [projectId]);

  // Keep the selected asset visible inside the rail's own scroll area.
  useEffect(() => {
    if (collapsed) return;
    const target = listRef.current?.querySelector<HTMLElement>('[aria-current="true"]');
    target?.scrollIntoView({ block: 'nearest' });
  }, [selectedId, filter, collapsed]);

  const chartCount = useMemo(() => figures.filter(isChartFigure).length, [figures]);
  const assetCount = figures.length - chartCount;
  const visible = useMemo(() => {
    if (filter === 'charts') return figures.filter(isChartFigure);
    if (filter === 'assets') return figures.filter((figure) => !isChartFigure(figure));
    return figures;
  }, [figures, filter]);

  if (collapsed) {
    return (
      <aside
        data-testid="figure-assets"
        data-collapsed="true"
        aria-label={t('figure.rail.title')}
        className="flex w-[38px] shrink-0 flex-col items-center gap-2 border-r border-line bg-panel py-2.5"
      >
        <IconButton
          label={t('figure.actions.expandRail')}
          icon={PanelLeftOpen}
          size="sm"
          onClick={onToggleCollapsed}
          data-testid="figure-rail-toggle"
          aria-expanded={false}
        />
        <span
          className="select-none text-[9px] font-semibold uppercase tracking-[0.16em] text-faint"
          style={{ writingMode: 'vertical-rl' }}
          aria-hidden="true"
        >
          {t('figure.rail.title')}
        </span>
        <span className="mt-auto rounded-full bg-surface-2 px-1.5 py-0.5 text-[9px] tabular-nums text-muted" aria-hidden="true">
          {figures.length}
        </span>
      </aside>
    );
  }

  const filters: { id: RailFilter; label: string; count: number; testId: string }[] = [
    { id: 'all', label: t('figure.rail.all'), count: figures.length, testId: 'figure-filter-all' },
    { id: 'charts', label: t('figure.rail.charts'), count: chartCount, testId: 'figure-filter-charts' },
    { id: 'assets', label: t('figure.rail.assets'), count: assetCount, testId: 'figure-filter-assets' },
  ];

  return (
    <aside
      data-testid="figure-assets"
      data-collapsed="false"
      aria-label={t('figure.rail.title')}
      className="flex w-[200px] shrink-0 flex-col border-r border-line bg-panel/70"
    >
      <header className="flex items-center justify-between gap-2 px-2.5 pb-1.5 pt-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <ImageIcon className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
          <h2 className="truncate text-[12px] font-semibold text-ink">{t('figure.rail.title')}</h2>
          <span
            className="rounded-full bg-surface-2 px-1.5 py-px text-[9.5px] font-medium tabular-nums text-muted"
            data-testid="figure-asset-count"
          >
            {figures.length}
          </span>
        </div>
        <IconButton
          label={t('figure.actions.collapseRail')}
          icon={PanelLeftClose}
          size="sm"
          onClick={onToggleCollapsed}
          data-testid="figure-rail-toggle"
          aria-expanded={true}
        />
      </header>

      <div role="group" aria-label={t('figure.rail.title')} className="flex flex-wrap gap-1 px-2.5 pb-2 pt-0.5">
        {filters.map((item) => {
          const active = filter === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={active}
              data-testid={item.testId}
              onClick={() => setFilter(item.id)}
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                active
                  ? 'border-accent-line/70 bg-accent-soft text-accent'
                  : 'border-line bg-surface text-muted hover:border-line-strong hover:text-ink',
              )}
            >
              {item.label}
              <span className={cn('tabular-nums text-[9.5px]', active ? 'text-accent/80' : 'text-faint')}>{item.count}</span>
            </button>
          );
        })}
      </div>

      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2.5 thin-scroll">
        {visible.length === 0 ? (
          <div className="mt-4 flex flex-col items-center gap-2 rounded-lg border border-dashed border-line-strong px-3 py-6 text-center" data-testid="figure-rail-empty">
            <Inbox className="h-5 w-5 text-faint" aria-hidden="true" />
            <p className="text-[11.5px] font-medium text-ink-2">{figures.length === 0 ? t('figure.rail.empty') : t('figure.rail.emptyFilter')}</p>
            <p className="text-[10.5px] leading-relaxed text-faint">{t('figure.rail.emptyHint')}</p>
          </div>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {visible.map((figure) => {
              const selected = figure.id === selectedId;
              const seeded = isSeededFigure(figure);
              const isChart = isChartFigure(figure);
              const metaLabel = figure.chartConfig
                ? t(chartTypeLabelKey(figure.chartConfig.chartType))
                : t(kindLabelKey(figure.kind));
              return (
                <li key={figure.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(figure.id)}
                    aria-current={selected ? 'true' : undefined}
                    aria-label={figure.name}
                    title={figure.name}
                    data-testid={'figure-asset-' + figure.id}
                    data-kind={figure.kind}
                    className={cn(
                      'figure-rail-item group flex w-full flex-col gap-1.5 rounded-lg border p-1.5 text-left transition-colors',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                      selected
                        ? 'border-accent-line/80 bg-accent-soft'
                        : 'border-transparent hover:border-line hover:bg-surface-2/70',
                    )}
                  >
                    <span
                      className={cn(
                        'relative block h-[68px] w-full overflow-hidden rounded-[5px] border bg-[#fbfaf6]',
                        selected ? 'border-accent-line' : 'border-line',
                      )}
                    >
                      {isChart && figure.chartConfig ? (
                        <MiniChart config={figure.chartConfig} />
                      ) : figure.assetUrl ? (
                        <img
                          src={figure.assetUrl}
                          alt=""
                          loading="lazy"
                          draggable={false}
                          className="block h-full w-full select-none object-contain"
                        />
                      ) : (
                        <span className="flex h-full w-full items-center justify-center text-[#8a8f98]">
                          <ImageOff className="h-4 w-4" aria-hidden="true" />
                        </span>
                      )}
                      {seeded ? (
                        <span className="absolute right-1 top-1 inline-flex items-center gap-1 rounded-sm border border-[#e6dfd0] bg-[#fbfaf6]/95 px-1 py-px text-[8.5px] font-semibold tracking-wide text-[#8a6a2a]">
                          <span className="h-1 w-1 rounded-full bg-[#c98b4a]" aria-hidden="true" />
                          {t('figure.rail.demoShort')}
                        </span>
                      ) : null}
                    </span>
                    <span className="min-w-0 px-0.5 pb-0.5">
                      <span
                        className={cn(
                          'line-clamp-2 block text-[11.5px] font-medium leading-snug',
                          selected ? 'text-ink' : 'text-ink-2 group-hover:text-ink',
                        )}
                      >
                        {figure.name}
                      </span>
                      <span className="mt-0.5 flex items-center justify-between gap-1">
                        <span className="truncate text-[9.5px] text-faint">{metaLabel}</span>
                        {!seeded ? (
                          <span className="shrink-0 text-[9px] text-faint">{t('figure.editor.customBadge')}</span>
                        ) : null}
                      </span>
                    </span>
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
