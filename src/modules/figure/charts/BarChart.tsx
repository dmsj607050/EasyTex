import {
  buildScale,
  collectCategories,
  collectFiniteY,
  displayCategory,
  formatNumberShort,
  formatTick,
  resolveSeriesColors,
  toFiniteNumber,
  truncateText,
} from './chartMath';
import { ChartEmpty, PlotAxes, SANS, VALUE_LABEL, hoverProps, plotMargins } from './parts';
import type { ChartPlotProps } from './types';

/**
 * Grouped bar chart renderer (SVG group, local coordinates 0..width / 0..height).
 * Robust for empty series, zero values, negative values and a single category.
 */
export function BarChart({
  series,
  xLabel = '',
  yLabel = '',
  showGrid,
  palette,
  width,
  height,
  compact = false,
  interactive,
  onHover,
  emptyLabel,
  idPrefix,
}: ChartPlotProps) {
  const resolved = resolveSeriesColors(series, palette);
  const categories = collectCategories(resolved);
  const valueMaps = resolved.map((s) => {
    const map = new Map<string, number>();
    for (const point of s.data) {
      const key = String(point.x ?? '');
      const value = toFiniteNumber(point.y);
      if (value !== null && !map.has(key)) map.set(key, value);
    }
    return map;
  });
  const values = collectFiniteY(resolved);

  if (categories.length === 0 || values.length === 0 || width < 80 || height < 80) {
    return <ChartEmpty width={width} height={height} label={emptyLabel} />;
  }

  const margins = plotMargins(compact, Boolean(xLabel), Boolean(yLabel));
  const plot = {
    x: margins.left,
    y: margins.top,
    w: Math.max(30, width - margins.left - margins.right),
    h: Math.max(30, height - margins.top - margins.bottom),
  };
  const scale = buildScale(values, { includeZero: true, targetTicks: 5 });
  if (!scale) return <ChartEmpty width={width} height={height} label={emptyLabel} />;

  const span = scale.max - scale.min || 1;
  const yPos = (value: number) => plot.y + plot.h - ((value - scale.min) / span) * plot.h;
  const zeroY = yPos(Math.min(scale.max, Math.max(scale.min, 0)));
  const yTicks = scale.ticks.map((tick) => ({ pos: yPos(tick), label: formatTick(tick, scale.decimals) }));

  const tickFont = compact ? 11 : 13.5;
  const categoryCount = categories.length;
  const band = plot.w / categoryCount;
  const seriesCount = Math.max(1, resolved.length);
  const groupW = Math.min(band * 0.66, 86 * seriesCount);
  const barGap = seriesCount > 1 ? 4 : 0;
  const barW = Math.max(2.5, (groupW - barGap * (seriesCount - 1)) / seriesCount);

  const labelFont = compact ? 11 : 12.5;
  const longestLabel = Math.max(...values.map((v) => formatNumberShort(v).length));
  const showValues = categoryCount * seriesCount <= 18 && barW >= longestLabel * labelFont * 0.6 + 5;

  const xTicks = categories.map((category, index) => ({
    pos: plot.x + band * (index + 0.5),
    label: truncateText(displayCategory(category), Math.max(22, band - 6), tickFont),
  }));

  const marks = (
    <g>
      {categories.map((category, categoryIndex) => {
        const groupStart = plot.x + band * categoryIndex + (band - groupW) / 2;
        const hoverParts = resolved
          .map((s, seriesIndex) => {
            const value = valueMaps[seriesIndex].get(category);
            return value === undefined ? null : s.name + ': ' + formatNumberShort(value);
          })
          .filter((part): part is string => part !== null);
        const hoverText = displayCategory(category) + (hoverParts.length > 0 ? ' — ' + hoverParts.join(' · ') : '');

        return (
          <g key={'category-' + categoryIndex + '-' + category}>
            {resolved.map((s, seriesIndex) => {
              const value = valueMaps[seriesIndex].get(category);
              if (value === undefined) return null;
              const x = groupStart + seriesIndex * (barW + barGap);
              const yValue = yPos(value);
              const positive = value >= 0;
              const top = positive ? yValue : zeroY;
              const barHeight = positive ? zeroY - yValue : yValue - zeroY;
              if (!(barHeight > 0.5)) return null;
              return (
                <g key={s.id || 'series-' + seriesIndex}>
                  <rect
                    x={x}
                    y={top}
                    width={barW}
                    height={barHeight}
                    rx={Math.min(3, barW / 3)}
                    fill={s.color}
                  >
                    <title>{s.name + ' · ' + displayCategory(category) + ': ' + formatNumberShort(value)}</title>
                  </rect>
                  {showValues ? (
                    <text
                      x={x + barW / 2}
                      y={positive ? top - 6.5 : top + barHeight + 13.5}
                      fontFamily={SANS}
                      fontSize={labelFont}
                      fontWeight={600}
                      fill={VALUE_LABEL}
                      textAnchor="middle"
                      pointerEvents="none"
                    >
                      {formatNumberShort(value)}
                    </text>
                  ) : null}
                </g>
              );
            })}
            <rect
              x={plot.x + band * categoryIndex}
              y={plot.y}
              width={band}
              height={plot.h}
              fill="transparent"
              {...hoverProps(interactive, onHover, hoverText)}
            >
              <title>{hoverText}</title>
            </rect>
          </g>
        );
      })}
    </g>
  );

  return (
    <PlotAxes
      plot={plot}
      xTicks={xTicks}
      yTicks={yTicks}
      showGrid={showGrid}
      xLabel={xLabel}
      yLabel={yLabel}
      compact={compact}
      zeroY={scale.min < 0 ? zeroY : undefined}
      clipId={idPrefix + '-bar-clip'}
    >
      {marks}
    </PlotAxes>
  );
}
