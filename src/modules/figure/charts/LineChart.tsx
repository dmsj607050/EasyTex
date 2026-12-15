import {
  approxTextWidth,
  buildScale,
  collectCategories,
  displayCategory,
  formatNumberShort,
  formatTick,
  hasNumericX,
  resolveSeriesColors,
  toFiniteNumber,
  truncateText,
} from './chartMath';
import { ChartEmpty, PAPER, PlotAxes, SANS, VALUE_LABEL, hoverProps, plotMargins } from './parts';
import type { ChartPlotProps } from './types';

interface LinePoint {
  rawX: string;
  xNum: number | null;
  y: number;
  label?: string;
}

/**
 * Line chart renderer. Uses a numeric X axis when every X is numeric, otherwise
 * plots categories at band centres. Handles negative values, single points and gaps.
 */
export function LineChart({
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
  const seriesPoints: LinePoint[][] = resolved.map((s) =>
    s.data.flatMap((point) => {
      const y = toFiniteNumber(point.y);
      if (y === null) return [];
      return [{ rawX: String(point.x ?? ''), xNum: toFiniteNumber(point.x), y, label: point.label }];
    }),
  );
  const allPoints = seriesPoints.flat();

  if (allPoints.length === 0 || width < 80 || height < 80) {
    return <ChartEmpty width={width} height={height} label={emptyLabel} />;
  }

  const margins = plotMargins(compact, Boolean(xLabel), Boolean(yLabel));
  const plot = {
    x: margins.left,
    y: margins.top,
    w: Math.max(30, width - margins.left - margins.right),
    h: Math.max(30, height - margins.top - margins.bottom),
  };

  const ys = allPoints.map((p) => p.y);
  const numericX = hasNumericX(resolved);
  const yScale = buildScale(ys, { includeZero: Math.min(...ys) <= 0, padRatio: 0.14, targetTicks: 5 });
  const xScale = numericX
    ? buildScale(
        allPoints.map((p) => p.xNum).filter((v): v is number => v !== null),
        { padRatio: 0.1, targetTicks: compact ? 4 : 5 },
      )
    : null;
  if (!yScale || (numericX && !xScale)) {
    return <ChartEmpty width={width} height={height} label={emptyLabel} />;
  }

  const ySpan = yScale.max - yScale.min || 1;
  const yPos = (value: number) => plot.y + plot.h - ((value - yScale.min) / ySpan) * plot.h;

  const tickFont = compact ? 11 : 13.5;
  const labelFont = compact ? 11 : 12.5;
  const markerR = compact ? 3.6 : 4.4;
  const strokeW = compact ? 2.1 : 2.4;
  const showValueLabels = resolved.length === 1 && allPoints.length <= 8;

  const yTicks = yScale.ticks.map((tick) => ({ pos: yPos(tick), label: formatTick(tick, yScale.decimals) }));
  const zeroY = yScale.min <= 0 && yScale.max >= 0 ? yPos(0) : undefined;

  let xTicks: { pos: number; label: string }[] = [];
  let categories: string[] = [];
  let band = plot.w;
  let xPosNumeric: ((value: number) => number) | null = null;
  let xPosCategory: ((key: string) => number) | null = null;
  let categoryIndex = new Map<string, number>();

  if (numericX && xScale) {
    const xSpan = xScale.max - xScale.min || 1;
    xPosNumeric = (value: number) => plot.x + ((value - xScale.min) / xSpan) * plot.w;
    xTicks = xScale.ticks.map((tick) => ({ pos: xPosNumeric!(tick), label: formatTick(tick, xScale.decimals) }));
  } else {
    categories = collectCategories(resolved);
    band = plot.w / Math.max(1, categories.length);
    categoryIndex = new Map(categories.map((category, index) => [category, index]));
    xPosCategory = (key: string) => {
      const index = categoryIndex.get(key) ?? 0;
      return plot.x + band * (index + 0.5);
    };
    xTicks = categories.map((category, index) => ({
      pos: plot.x + band * (index + 0.5),
      label: truncateText(displayCategory(category), Math.max(22, band - 6), tickFont),
    }));
  }

  interface PlottedPoint {
    key: string;
    x: number;
    y: number;
    value: number;
    xValue?: number;
    rawX: string;
    label?: string;
    seriesIndex: number;
    seriesName: string;
    color: string;
  }

  const plotted: PlottedPoint[][] = resolved.map((s, seriesIndex) => {
    const points = seriesPoints[seriesIndex];
    if (numericX && xPosNumeric) {
      return points
        .filter((p): p is LinePoint & { xNum: number } => p.xNum !== null)
        .slice()
        .sort((a, b) => a.xNum - b.xNum)
        .map((p, index): PlottedPoint => ({
          key: seriesIndex + '-' + index,
          x: xPosNumeric!(p.xNum),
          y: yPos(p.y),
          value: p.y,
          xValue: p.xNum,
          rawX: p.rawX,
          label: p.label,
          seriesIndex,
          seriesName: s.name,
          color: s.color,
        }));
    }
    // Category mode: first valid value per category, in category order.
    const byCategory = new Map<string, LinePoint>();
    for (const point of points) {
      if (!byCategory.has(point.rawX)) byCategory.set(point.rawX, point);
    }
    return categories.flatMap((category, index): PlottedPoint[] => {
      const point = byCategory.get(category);
      if (!point || !xPosCategory) return [];
      return [
        {
          key: seriesIndex + '-' + index,
          x: xPosCategory(category),
          y: yPos(point.y),
          value: point.y,
          rawX: point.rawX,
          label: point.label,
          seriesIndex,
          seriesName: s.name,
          color: s.color,
        },
      ];
    });
  });

  // Value labels only when one series, few points, and enough horizontal room.
  let canLabel = showValueLabels;
  if (canLabel) {
    const xs = plotted[0].map((p) => p.x);
    for (let i = 1; i < xs.length; i += 1) {
      if (xs[i] - xs[i - 1] < (compact ? 22 : 28)) {
        canLabel = false;
        break;
      }
    }
  }

  const hoverTextFor = (p: PlottedPoint) => {
    if (numericX) {
      return p.seriesName + ': ' + (xLabel || 'X') + ' ' + formatNumberShort(p.xValue ?? 0) + ' · ' + (yLabel || 'Y') + ' ' + formatNumberShort(p.value);
    }
    return p.seriesName + ': ' + displayCategory(p.rawX) + ' · ' + (yLabel || 'Y') + ' ' + formatNumberShort(p.value);
  };

  const marks = (
    <g>
      {plotted.map((points, seriesIndex) => {
        if (points.length === 0) return null;
        const pathD = points.map((p, index) => (index === 0 ? 'M ' : 'L ') + p.x.toFixed(1) + ' ' + p.y.toFixed(1)).join(' ');
        return (
          <g key={resolved[seriesIndex].id || 'line-' + seriesIndex}>
            {points.length > 1 ? (
              <path d={pathD} fill="none" stroke={resolved[seriesIndex].color} strokeWidth={strokeW} strokeLinecap="round" strokeLinejoin="round" />
            ) : null}
            {points.map((p) => (
              <circle
                key={p.key}
                cx={p.x}
                cy={p.y}
                r={markerR}
                fill={PAPER}
                stroke={resolved[seriesIndex].color}
                strokeWidth={2.2}
              >
                <title>{hoverTextFor(p)}</title>
              </circle>
            ))}
          </g>
        );
      })}

      {canLabel
        ? plotted[0].map((p) => (
            <text
              key={'label-' + p.key}
              x={p.x}
              y={p.y - 10 < plot.y + 12 ? p.y + 19 : p.y - 10}
              fontFamily={SANS}
              fontSize={labelFont}
              fontWeight={600}
              fill={VALUE_LABEL}
              textAnchor="middle"
              paintOrder="stroke"
              stroke={PAPER}
              strokeWidth={3}
              strokeLinejoin="round"
              pointerEvents="none"
            >
              {formatNumberShort(p.value)}
            </text>
          ))
        : null}

      {plotted.map((points, seriesIndex) =>
        points.map((p) => {
          const text = hoverTextFor(p);
          return (
            <circle
              key={'hit-' + p.key}
              cx={p.x}
              cy={p.y}
              r={compact ? 10 : 12}
              fill="transparent"
              {...hoverProps(interactive, onHover, text)}
            >
              <title>{text}</title>
            </circle>
          );
        }),
      )}
    </g>
  );

  return (
    <PlotAxes
      plot={plot}
      xTicks={xTicks}
      yTicks={yTicks}
      showGrid={showGrid}
      xGrid={numericX && showGrid}
      xLabel={xLabel}
      yLabel={yLabel}
      compact={compact}
      zeroY={zeroY}
      clipId={idPrefix + '-line-clip'}
    >
      {marks}
    </PlotAxes>
  );
}
