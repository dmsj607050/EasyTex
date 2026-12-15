import type { MouseEvent, ReactNode } from 'react';
import type { ChartSeries } from '@/types';
import { approxTextWidth, truncateText } from './chartMath';
import type { AxisTick, HoverHandler, PlotBox } from './types';

/* ============================================================
 * Shared, export-safe SVG chart primitives.
 * All styling is inline attributes (no CSS classes / variables) so the
 * serialized SVG renders identically as a standalone file and on canvas.
 * ============================================================ */

export const SANS = "'Segoe UI', 'Helvetica Neue', Arial, sans-serif";
export const SERIF = "Georgia, 'Times New Roman', serif";
export const PAPER = '#fbfaf6';
export const INK = '#1c2026';
export const INK_2 = '#3f4652';
export const MUTED = '#5f6672';
export const FAINT = '#8a8f98';
export const AXIS = '#b3ab98';
export const GRID = '#ebe6d9';
export const GRID_X = '#f2eee4';
export const VALUE_LABEL = '#2f3742';
export const ZERO_LINE = '#8e8776';

export function plotMargins(compact: boolean, hasXLabel: boolean, hasYLabel: boolean) {
  return {
    top: compact ? 10 : 14,
    right: compact ? 16 : 28,
    bottom: hasXLabel ? (compact ? 42 : 52) : compact ? 26 : 30,
    left: hasYLabel ? (compact ? 50 : 64) : compact ? 36 : 46,
  };
}

export interface LegendEntry {
  key: string;
  label: string;
  color: string;
  x: number;
  swatchW: number;
  textW: number;
}

export interface LegendLayout {
  entries: LegendEntry[];
  totalWidth: number;
}

export function layoutLegend(
  series: ChartSeries[],
  palette: string[],
  options: { maxWidth: number; fontSize: number; align: 'left' | 'center' | 'right'; startX: number; maxLabelWidth?: number },
): LegendLayout {
  const n = series.length;
  if (n === 0) return { entries: [], totalWidth: 0 };
  const swatchW = Math.max(8, options.fontSize * 0.68);
  const swatchGap = 6;
  const itemGap = Math.max(12, options.fontSize * 1.15);
  const base = n * (swatchW + swatchGap) + (n - 1) * itemGap;
  const budget = Math.max(28, (options.maxWidth - base) / n);
  const maxLabel = options.maxLabelWidth !== undefined ? Math.min(options.maxLabelWidth, budget) : budget;
  const labels = series.map((s, i) => truncateText(s.name || 'Series ' + (i + 1), maxLabel, options.fontSize));
  const widths = labels.map((label) => approxTextWidth(label, options.fontSize));
  const totalWidth = base + widths.reduce((sum, w) => sum + w, 0);
  let x =
    options.align === 'center'
      ? options.startX + (options.maxWidth - totalWidth) / 2
      : options.align === 'right'
        ? options.startX + options.maxWidth - totalWidth
        : options.startX;
  if (x < options.startX) x = options.startX;
  const safePalette = palette.length > 0 ? palette : ['#4f84f2'];
  const entries: LegendEntry[] = series.map((s, i) => {
    const color = s.color && s.color.trim() ? s.color : safePalette[i % safePalette.length];
    const entry: LegendEntry = {
      key: s.id || 'legend-' + i,
      label: labels[i],
      color,
      x,
      swatchW,
      textW: widths[i],
    };
    x += swatchW + swatchGap + widths[i] + itemGap;
    return entry;
  });
  return { entries, totalWidth };
}

export function Legend({
  layout,
  baselineY,
  fontSize,
}: {
  layout: LegendLayout;
  baselineY: number;
  fontSize: number;
}) {
  const swatchSize = Math.max(8, fontSize * 0.68);
  const swatchY = baselineY - fontSize * 0.34 - swatchSize / 2;
  return (
    <g>
      {layout.entries.map((entry) => (
        <g key={entry.key}>
          <rect x={entry.x} y={swatchY} width={entry.swatchW} height={swatchSize} rx={2} fill={entry.color} />
          <text x={entry.x + entry.swatchW + 6} y={baselineY} fontFamily={SANS} fontSize={fontSize} fill={INK_2}>
            {entry.label}
          </text>
        </g>
      ))}
    </g>
  );
}

export interface PlotAxesProps {
  plot: PlotBox;
  xTicks: AxisTick[];
  yTicks: AxisTick[];
  showGrid: boolean;
  xGrid?: boolean;
  xLabel?: string;
  yLabel?: string;
  compact?: boolean;
  zeroX?: number;
  zeroY?: number;
  clipId?: string;
  children?: ReactNode;
}

/** Grid, axes, tick labels and axis titles, with marks rendered in between. */
export function PlotAxes({
  plot,
  xTicks,
  yTicks,
  showGrid,
  xGrid = false,
  xLabel,
  yLabel,
  compact = false,
  zeroX,
  zeroY,
  clipId,
  children,
}: PlotAxesProps) {
  const tickFont = compact ? 11 : 13.5;
  const labelFont = compact ? 12 : 14.5;
  const xTickY = plot.y + plot.h + (compact ? 14 : 16);
  const xLabelY = plot.y + plot.h + (compact ? 33 : 39);
  const yLabelX = compact ? 13 : 20;
  const yMid = plot.y + plot.h / 2;

  const marks = clipId ? (
    <g clipPath={'url(#' + clipId + ')'}>{children}</g>
  ) : (
    <>{children}</>
  );

  return (
    <g>
      {showGrid ? (
        <g>
          {yTicks.map((tick, i) => (
            <line key={'gy-' + i} x1={plot.x} y1={tick.pos} x2={plot.x + plot.w} y2={tick.pos} stroke={GRID} strokeWidth={1} />
          ))}
          {xGrid
            ? xTicks.map((tick, i) => (
                <line key={'gx-' + i} x1={tick.pos} y1={plot.y} x2={tick.pos} y2={plot.y + plot.h} stroke={GRID_X} strokeWidth={1} />
              ))
            : null}
        </g>
      ) : null}

      <line x1={plot.x} y1={plot.y} x2={plot.x} y2={plot.y + plot.h} stroke={AXIS} strokeWidth={1.2} />
      <line x1={plot.x} y1={plot.y + plot.h} x2={plot.x + plot.w} y2={plot.y + plot.h} stroke={AXIS} strokeWidth={1.2} />
      {zeroY !== undefined ? (
        <line x1={plot.x} y1={zeroY} x2={plot.x + plot.w} y2={zeroY} stroke={ZERO_LINE} strokeWidth={1.1} />
      ) : null}
      {zeroX !== undefined ? (
        <line x1={zeroX} y1={plot.y} x2={zeroX} y2={plot.y + plot.h} stroke={ZERO_LINE} strokeWidth={1.1} />
      ) : null}

      {clipId ? (
        <defs>
          <clipPath id={clipId}>
            <rect x={plot.x} y={plot.y} width={plot.w} height={plot.h} />
          </clipPath>
        </defs>
      ) : null}
      {marks}

      <g stroke={AXIS} strokeWidth={1.1}>
        {yTicks.map((tick, i) => (
          <line key={'ty-' + i} x1={plot.x - 6} y1={tick.pos} x2={plot.x} y2={tick.pos} />
        ))}
        {xTicks.map((tick, i) => (
          <line key={'tx-' + i} x1={tick.pos} y1={plot.y + plot.h} x2={tick.pos} y2={plot.y + plot.h + 5} />
        ))}
      </g>

      <g fontFamily={SANS} fontSize={tickFont} fill="#4d5561">
        {yTicks.map((tick, i) => (
          <text key={'ly-' + i} x={plot.x - 9} y={tick.pos + tickFont * 0.34} textAnchor="end">
            {tick.label}
          </text>
        ))}
        {xTicks.map((tick, i) => (
          <text key={'lx-' + i} x={tick.pos} y={xTickY} textAnchor="middle">
            {tick.label}
          </text>
        ))}
      </g>

      {xLabel ? (
        <text x={plot.x + plot.w / 2} y={xLabelY} fontFamily={SANS} fontSize={labelFont} fill={INK_2} textAnchor="middle">
          {xLabel}
        </text>
      ) : null}
      {yLabel ? (
        <text
          x={yLabelX}
          y={yMid}
          fontFamily={SANS}
          fontSize={labelFont}
          fill={INK_2}
          textAnchor="middle"
          transform={'rotate(-90 ' + yLabelX + ' ' + yMid + ')'}
        >
          {yLabel}
        </text>
      ) : null}
    </g>
  );
}

export function ChartEmpty({ width, height, label }: { width: number; height: number; label?: string }) {
  const boxW = Math.max(120, Math.min(230, width - 24));
  return (
    <g>
      <rect
        x={width / 2 - boxW / 2}
        y={height / 2 - 32}
        width={boxW}
        height={64}
        rx={10}
        fill="none"
        stroke="#ddd7c8"
        strokeWidth={1.1}
        strokeDasharray="5 4"
      />
      <text x={width / 2} y={height / 2 + 4.5} fontFamily={SANS} fontSize={13.5} fill={FAINT} textAnchor="middle">
        {label || 'No data to plot'}
      </text>
    </g>
  );
}

/** Spreadable hover handlers for SVG marks (only active in interactive previews). */
export function hoverProps(interactive: boolean | undefined, onHover: HoverHandler | undefined, text: string) {
  if (!interactive || !onHover) return {};
  return {
    onMouseEnter: (event: MouseEvent<SVGElement>) => onHover({ text, clientX: event.clientX, clientY: event.clientY }),
    onMouseMove: (event: MouseEvent<SVGElement>) => onHover({ text, clientX: event.clientX, clientY: event.clientY }),
    onMouseLeave: () => onHover(null),
  };
}
