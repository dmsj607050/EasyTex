import type { ReactNode } from 'react';
import type { ChartConfig, ChartSeries } from '@/types';
import { resolvePaletteColors } from '../figureUtils';
import { buildScale, collectCategories, resolveSeriesColors, toFiniteNumber } from './chartMath';

const MINI_W = 168;
const MINI_H = 92;

interface MiniPlotProps {
  chartType: 'bar' | 'line' | 'scatter';
  series: ChartSeries[];
  palette: string[];
  x: number;
  y: number;
  w: number;
  h: number;
}

interface MiniPoint {
  x: number;
  y: number;
  color: string;
  key: string;
}

function MiniPlot({ chartType, series, palette, x, y, w, h }: MiniPlotProps) {
  const resolved = resolveSeriesColors(series, palette);
  const padX = Math.max(5, w * 0.07);
  const padY = Math.max(5, h * 0.14);
  const px = x + padX;
  const py = y + padY;
  const pw = Math.max(4, w - padX * 2);
  const ph = Math.max(4, h - padY * 2);
  const baselineY = y + h - 4;

  if (chartType === 'bar') {
    const categories = collectCategories(resolved);
    const maps = resolved.map((s, si) => {
      const map = new Map<string, number>();
      for (const point of s.data) {
        const value = toFiniteNumber(point.y);
        const key = String(point.x ?? '');
        if (value !== null && !map.has(key)) map.set(key, value);
      }
      return map;
    });
    const values: number[] = [];
    maps.forEach((map) => map.forEach((value) => values.push(value)));
    const scale = buildScale(values, { includeZero: true, targetTicks: 3 });
    if (!scale || categories.length === 0) {
      return <line x1={x + 4} y1={baselineY} x2={x + w - 4} y2={baselineY} stroke="#ddd7c8" strokeWidth={1} />;
    }
    const span = scale.max - scale.min || 1;
    const yPos = (value: number) => py + ph - ((value - scale.min) / span) * ph;
    const zeroY = Math.min(py + ph, Math.max(py, yPos(0)));
    const band = pw / categories.length;
    const seriesCount = Math.max(1, resolved.length);
    const groupW = Math.min(band * 0.68, 24 * seriesCount);
    const gap = seriesCount > 1 ? 1.5 : 0;
    const barW = Math.max(1.4, (groupW - gap * (seriesCount - 1)) / seriesCount);
    const bars: ReactNode[] = [];
    categories.forEach((category, ci) => {
      resolved.forEach((s, si) => {
        const value = maps[si].get(category);
        if (value === undefined) return;
        const yValue = yPos(value);
        const positive = value >= 0;
        const top = positive ? yValue : zeroY;
        const barHeight = positive ? zeroY - yValue : yValue - zeroY;
        if (!(barHeight > 0.4)) return;
        const bx = px + band * ci + (band - groupW) / 2 + si * (barW + gap);
        bars.push(
          <rect
            key={ci + '-' + si}
            x={bx}
            y={top}
            width={barW}
            height={barHeight}
            rx={Math.min(1.6, barW / 2)}
            fill={s.color}
          />,
        );
      });
    });
    return (
      <g>
        <line x1={x + 4} y1={baselineY} x2={x + w - 4} y2={baselineY} stroke="#ddd7c8" strokeWidth={1} />
        {bars}
      </g>
    );
  }

  if (chartType === 'scatter') {
    const points: MiniPoint[] = [];
    resolved.forEach((s, si) => {
      s.data.forEach((point, pi) => {
        const xv = toFiniteNumber(point.x);
        const yv = toFiniteNumber(point.y);
        if (xv !== null && yv !== null) points.push({ x: xv, y: yv, color: s.color, key: si + '-' + pi });
      });
    });
    if (points.length === 0) return <g />;
    const xScale = buildScale(points.map((p) => p.x), { padRatio: 0.16, targetTicks: 3 });
    const yScale = buildScale(points.map((p) => p.y), { padRatio: 0.16, targetTicks: 3 });
    if (!xScale || !yScale) return <g />;
    const xSpan = xScale.max - xScale.min || 1;
    const ySpan = yScale.max - yScale.min || 1;
    const xPos = (value: number) => px + ((value - xScale.min) / xSpan) * pw;
    const yPos = (value: number) => py + ph - ((value - yScale.min) / ySpan) * ph;
    return (
      <g>
        <line x1={px} y1={py + ph / 2} x2={px + pw} y2={py + ph / 2} stroke="#ede8dc" strokeWidth={1} />
        <line x1={px + pw / 2} y1={py} x2={px + pw / 2} y2={py + ph} stroke="#ede8dc" strokeWidth={1} />
        <line x1={x + 4} y1={baselineY} x2={x + w - 4} y2={baselineY} stroke="#ddd7c8" strokeWidth={1} />
        {points.map((p) => (
          <circle key={p.key} cx={xPos(p.x)} cy={yPos(p.y)} r={3} fill={p.color} stroke="#fbfaf6" strokeWidth={1} />
        ))}
      </g>
    );
  }

  // line chart
  const ys: number[] = [];
  resolved.forEach((s) => {
    s.data.forEach((p) => {
      const v = toFiniteNumber(p.y);
      if (v !== null) ys.push(v);
    });
  });
  if (ys.length === 0) return <g />;
  const yScale = buildScale(ys, { includeZero: Math.min(...ys) <= 0, padRatio: 0.16, targetTicks: 3 });
  if (!yScale) return <g />;
  const ySpan = yScale.max - yScale.min || 1;
  const yPos = (value: number) => py + ph - ((value - yScale.min) / ySpan) * ph;
  const numeric = resolved.every((s) => s.data.every((p) => toFiniteNumber(p.x) !== null));
  let perSeries: MiniPoint[][] = [];

  if (numeric) {
    const xs: number[] = [];
    resolved.forEach((s) => s.data.forEach((p) => { const v = toFiniteNumber(p.x); if (v !== null) xs.push(v); }));
    const xScale = buildScale(xs, { padRatio: 0.1, targetTicks: 3 });
    if (!xScale) return <g />;
    const xSpan = xScale.max - xScale.min || 1;
    const xPos = (value: number) => px + ((value - xScale.min) / xSpan) * pw;
    perSeries = resolved.map((s, si) => {
      const pts: MiniPoint[] = [];
      s.data.forEach((p, pi) => {
        const xv = toFiniteNumber(p.x);
        const yv = toFiniteNumber(p.y);
        if (xv !== null && yv !== null) pts.push({ x: xPos(xv), y: yPos(yv), color: s.color, key: si + '-' + pi });
      });
      return pts.sort((a, b) => a.x - b.x);
    });
  } else {
    const categories = collectCategories(resolved);
    const band = pw / Math.max(1, categories.length);
    perSeries = resolved.map((s, si) => {
      const map = new Map<string, number>();
      s.data.forEach((p) => {
        const yv = toFiniteNumber(p.y);
        const key = String(p.x ?? '');
        if (yv !== null && !map.has(key)) map.set(key, yv);
      });
      const pts: MiniPoint[] = [];
      categories.forEach((category, ci) => {
        const yv = map.get(category);
        if (yv !== undefined) pts.push({ x: px + band * (ci + 0.5), y: yPos(yv), color: s.color, key: si + '-' + ci });
      });
      return pts;
    });
  }

  return (
    <g>
      <line x1={x + 4} y1={baselineY} x2={x + w - 4} y2={baselineY} stroke="#e9e4d7" strokeWidth={1} />
      {perSeries.map((pts, si) =>
        pts.length > 1 ? (
          <path
            key={'line-' + si}
            d={pts.map((p, i) => (i === 0 ? 'M ' : 'L ') + p.x.toFixed(1) + ' ' + p.y.toFixed(1)).join(' ')}
            fill="none"
            stroke={resolved[si].color}
            strokeWidth={2.1}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : null,
      )}
      {perSeries.map((pts) =>
        pts.map((p) => <circle key={'dot-' + p.key} cx={p.x} cy={p.y} r={2.1} fill="#fbfaf6" stroke={p.color} strokeWidth={1.9} />),
      )}
    </g>
  );
}

/** Lightweight mini chart used for asset-rail thumbnails. */
export function MiniChart({ config, palette }: { config: ChartConfig; palette?: string[] }) {
  const colors = resolvePaletteColors(palette ?? config.palette);
  const isMulti = config.chartType === 'multi' && (config.subplots?.length ?? 0) > 0;
  let content: ReactNode;

  if (isMulti) {
    const subs = (config.subplots ?? []).slice(0, 4);
    const pad = 5;
    const gap = 5;
    const innerW = MINI_W - pad * 2;
    const innerH = MINI_H - pad * 2;
    const count = subs.length;
    const cells: { x: number; y: number; w: number; h: number }[] = [];
    if (count === 2) {
      const cw = (innerW - gap) / 2;
      cells.push({ x: pad, y: pad, w: cw, h: innerH }, { x: pad + cw + gap, y: pad, w: cw, h: innerH });
    } else if (count === 3) {
      const cw = (innerW - gap) / 2;
      const ch = (innerH - gap) / 2;
      cells.push(
        { x: pad, y: pad, w: cw, h: ch },
        { x: pad + cw + gap, y: pad, w: cw, h: ch },
        { x: pad, y: pad + ch + gap, w: innerW, h: ch },
      );
    } else {
      const cw = (innerW - gap) / 2;
      const ch = (innerH - gap) / 2;
      for (let i = 0; i < count; i += 1) {
        cells.push({ x: pad + (i % 2) * (cw + gap), y: pad + Math.floor(i / 2) * (ch + gap), w: cw, h: ch });
      }
    }
    content = subs.map((subplot, index) => {
      const cell = cells[index];
      return (
        <MiniPlot
          key={subplot.id || index}
          chartType={subplot.chartType}
          series={subplot.series}
          palette={colors}
          x={cell.x}
          y={cell.y}
          w={cell.w}
          h={cell.h}
        />
      );
    });
  } else {
    const type: 'bar' | 'line' | 'scatter' = config.chartType === 'line' ? 'line' : config.chartType === 'scatter' ? 'scatter' : 'bar';
    content = <MiniPlot chartType={type} series={config.series} palette={colors} x={8} y={8} w={MINI_W - 16} h={MINI_H - 16} />;
  }

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={'0 0 ' + MINI_W + ' ' + MINI_H}
      width={MINI_W}
      height={MINI_H}
      aria-hidden="true"
      focusable="false"
      data-testid="figure-mini-chart"
      style={{ display: 'block', width: '100%', height: 'auto' }}
    >
      <rect x="0" y="0" width={MINI_W} height={MINI_H} fill="#fbfaf6" />
      {content}
    </svg>
  );
}
