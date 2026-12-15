import {
  approxTextWidth,
  buildScale,
  clampNumber,
  formatNumberShort,
  formatTick,
  resolveSeriesColors,
  toFiniteNumber,
} from './chartMath';
import { ChartEmpty, PAPER, PlotAxes, SANS, VALUE_LABEL, hoverProps, plotMargins } from './parts';
import type { ChartPlotProps } from './types';

interface ScatterPoint {
  x: number;
  y: number;
  label?: string;
  seriesIndex: number;
  seriesName: string;
  color: string;
}

interface PlacedLabel {
  text: string;
  x: number;
  y: number;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/**
 * Scatter chart renderer with collision-aware point labels, numeric axes and
 * graceful handling of empty / flat / single-point series.
 */
export function ScatterChart({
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
  const perSeries: ScatterPoint[][] = resolved.map((s, seriesIndex) =>
    s.data.flatMap((point) => {
      const x = toFiniteNumber(point.x);
      const y = toFiniteNumber(point.y);
      if (x === null || y === null) return [];
      return [
        {
          x,
          y,
          label: point.label && point.label.trim() ? point.label.trim() : undefined,
          seriesIndex,
          seriesName: s.name,
          color: s.color,
        },
      ];
    }),
  );
  const allPoints = perSeries.flat();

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

  const xScale = buildScale(
    allPoints.map((p) => p.x),
    { padRatio: 0.14, targetTicks: compact ? 4 : 5 },
  );
  const yScale = buildScale(
    allPoints.map((p) => p.y),
    { padRatio: 0.14, targetTicks: compact ? 4 : 5 },
  );
  if (!xScale || !yScale) {
    return <ChartEmpty width={width} height={height} label={emptyLabel} />;
  }

  const xSpan = xScale.max - xScale.min || 1;
  const ySpan = yScale.max - yScale.min || 1;
  const xPos = (value: number) => plot.x + ((value - xScale.min) / xSpan) * plot.w;
  const yPos = (value: number) => plot.y + plot.h - ((value - yScale.min) / ySpan) * plot.h;

  const tickFont = compact ? 11 : 13.5;
  const labelFont = compact ? 10.8 : 12.6;
  const markerR = compact ? 4.2 : allPoints.length > 24 ? 4.6 : 5.4;
  const xTicks = xScale.ticks.map((tick) => ({ pos: xPos(tick), label: formatTick(tick, xScale.decimals) }));
  const yTicks = yScale.ticks.map((tick) => ({ pos: yPos(tick), label: formatTick(tick, yScale.decimals) }));

  const zeroX = xScale.min <= 0 && xScale.max >= 0 ? xPos(0) : undefined;
  const zeroY = yScale.min <= 0 && yScale.max >= 0 ? yPos(0) : undefined;

  // ---- Collision-aware label placement ----
  const pointBoxes: Rect[] = allPoints.map((p) => ({ x: xPos(p.x) - 6, y: yPos(p.y) - 6, w: 12, h: 12 }));
  const placedRects: Rect[] = [];
  const placedLabels: PlacedLabel[] = [];

  for (const p of allPoints) {
    const singleSeriesPoint = perSeries[p.seriesIndex].length === 1;
    const text = p.label || (singleSeriesPoint ? p.seriesName : '');
    if (!text) continue;
    const px = xPos(p.x);
    const py = yPos(p.y);
    const textW = approxTextWidth(text, labelFont);
    const textH = labelFont;
    const candidates: { dx: number; dy: number; anchor: 'start' | 'end' | 'middle' }[] = [
      { dx: 10, dy: -9, anchor: 'start' },
      { dx: 10, dy: 16, anchor: 'start' },
      { dx: -10, dy: -9, anchor: 'end' },
      { dx: -10, dy: 16, anchor: 'end' },
      { dx: 0, dy: -16, anchor: 'middle' },
      { dx: 0, dy: 23, anchor: 'middle' },
      { dx: 15, dy: -19, anchor: 'start' },
      { dx: -15, dy: 24, anchor: 'end' },
    ];
    let chosen: { left: number; baseline: number } | null = null;
    for (const candidate of candidates) {
      const left =
        candidate.anchor === 'start'
          ? px + candidate.dx
          : candidate.anchor === 'end'
            ? px + candidate.dx - textW
            : px + candidate.dx - textW / 2;
      const baseline = py + candidate.dy;
      const rect: Rect = { x: left - 2, y: baseline - textH * 0.82 - 2, w: textW + 4, h: textH + 4 };
      const inside =
        rect.x >= plot.x + 1 &&
        rect.y >= plot.y + 1 &&
        rect.x + rect.w <= plot.x + plot.w - 1 &&
        rect.y + rect.h <= plot.y + plot.h - 1;
      if (!inside) continue;
      if ([...placedRects, ...pointBoxes].some((other) => rectsOverlap(rect, other))) continue;
      chosen = { left, baseline };
      break;
    }
    if (!chosen) {
      const left = clampNumber(px + 10, plot.x + 2, plot.x + plot.w - textW - 2);
      const baseline = clampNumber(py - 9, plot.y + textH + 2, plot.y + plot.h - 3);
      chosen = { left, baseline };
    }
    placedRects.push({ x: chosen.left - 2, y: chosen.baseline - textH * 0.82 - 2, w: textW + 4, h: textH + 4 });
    placedLabels.push({ text, x: chosen.left, y: chosen.baseline });
  }

  const hoverTextFor = (p: ScatterPoint) =>
    p.seriesName +
    (p.label ? ' · ' + p.label : '') +
    ' — ' +
    (xLabel || 'X') +
    ' ' +
    formatNumberShort(p.x) +
    ', ' +
    (yLabel || 'Y') +
    ' ' +
    formatNumberShort(p.y);

  const marks = (
    <g>
      {allPoints.map((p, index) => (
        <circle
          key={'pt-' + index}
          cx={xPos(p.x)}
          cy={yPos(p.y)}
          r={markerR}
          fill={p.color}
          stroke={PAPER}
          strokeWidth={1.8}
        >
          <title>{hoverTextFor(p)}</title>
        </circle>
      ))}

      {placedLabels.map((label, index) => (
        <text
          key={'lb-' + index}
          x={label.x}
          y={label.y}
          fontFamily={SANS}
          fontSize={labelFont}
          fontWeight={600}
          fill={VALUE_LABEL}
          paintOrder="stroke"
          stroke={PAPER}
          strokeWidth={3}
          strokeLinejoin="round"
          pointerEvents="none"
        >
          {label.text}
        </text>
      ))}

      {allPoints.map((p, index) => {
        const text = hoverTextFor(p);
        return (
          <circle
            key={'hit-' + index}
            cx={xPos(p.x)}
            cy={yPos(p.y)}
            r={compact ? 10 : 12}
            fill="transparent"
            {...hoverProps(interactive, onHover, text)}
          >
            <title>{text}</title>
          </circle>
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
      xGrid={showGrid}
      xLabel={xLabel}
      yLabel={yLabel}
      compact={compact}
      zeroX={zeroX}
      zeroY={zeroY}
      clipId={idPrefix + '-scatter-clip'}
    >
      {marks}
    </PlotAxes>
  );
}
