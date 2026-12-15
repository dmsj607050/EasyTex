import type { ChartSeries } from '@/types';

/* ============================================================
 * Safe numeric helpers, scales and text measurement for SVG charts.
 * Everything here is pure and tolerant of empty / flat / negative data.
 * ============================================================ */

export function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Parse a chart value into a finite number, returning null for blanks / junk. */
export function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export interface NiceScale {
  min: number;
  max: number;
  step: number;
  decimals: number;
  ticks: number[];
}

/** Round a raw step up to a human-friendly 1 / 2 / 2.5 / 5 / 10 multiple. */
export function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const exponent = Math.floor(Math.log10(raw));
  const fraction = raw / Math.pow(10, exponent);
  let nice: number;
  if (fraction <= 1.5) nice = 1;
  else if (fraction <= 2.25) nice = 2;
  else if (fraction <= 3.5) nice = 2.5;
  else if (fraction <= 7) nice = 5;
  else nice = 10;
  return nice * Math.pow(10, exponent);
}

export function decimalsForStep(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 0;
  for (let d = 0; d <= 4; d += 1) {
    const scaled = step * Math.pow(10, d);
    if (Math.abs(scaled - Math.round(scaled)) < 1e-6) return d;
  }
  return 4;
}

export interface BuildScaleOptions {
  /** Force the domain to include zero (bar charts). */
  includeZero?: boolean;
  /** Relative padding added on each side for non-zero domains. */
  padRatio?: number;
  /** Desired number of intervals. */
  targetTicks?: number;
}

/**
 * Build a nice, finite scale for any list of values.
 * Handles: empty (returns null), single value, all-equal values, negatives, zeros.
 */
export function buildScale(values: number[], options: BuildScaleOptions = {}): NiceScale | null {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return null;

  let lo = Math.min(...finite);
  let hi = Math.max(...finite);
  const includeZero = options.includeZero ?? false;
  if (includeZero) {
    lo = Math.min(0, lo);
    hi = Math.max(0, hi);
  }

  if (Math.abs(hi - lo) < 1e-9) {
    const v = lo;
    if (includeZero && v === 0) {
      lo = 0;
      hi = 1;
    } else if (includeZero && v > 0) {
      lo = 0;
      hi = v + Math.max(Math.abs(v) * 0.15, 1);
    } else if (includeZero && v < 0) {
      lo = v - Math.max(Math.abs(v) * 0.15, 1);
      hi = 0;
    } else {
      const pad = Math.max(Math.abs(v) * 0.12, 0.5);
      lo = v - pad;
      hi = v + pad;
    }
  } else if (includeZero) {
    const span = hi - lo;
    if (hi > 0) hi += span * 0.1;
    if (lo < 0) lo -= span * 0.06;
  } else {
    const pad = (hi - lo) * (options.padRatio ?? 0.1);
    lo -= pad;
    hi += pad;
  }

  const targetTicks = Math.max(2, options.targetTicks ?? 5);
  const step = niceStep((hi - lo) / targetTicks);
  let niceMin = Math.floor(lo / step + 1e-9) * step;
  let niceMax = Math.ceil(hi / step - 1e-9) * step;
  if (niceMax - niceMin < step * 1.5) niceMax = niceMin + step * 2;
  if (!Number.isFinite(niceMin) || !Number.isFinite(niceMax) || niceMax <= niceMin) {
    niceMin = lo;
    niceMax = hi > lo ? hi : lo + 1;
  }

  const decimals = decimalsForStep(step);
  const intervals = clampNumber(Math.round((niceMax - niceMin) / step), 1, 20);
  const ticks: number[] = [];
  for (let i = 0; i <= intervals; i += 1) {
    ticks.push(roundTo(niceMin + i * step, decimals));
  }
  return { min: niceMin, max: niceMax, step, decimals, ticks };
}

function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function formatTick(value: number, decimals: number): string {
  if (!Number.isFinite(value)) return '';
  const abs = Math.abs(value);
  if (abs >= 10000) {
    const scaled = value / 1000;
    return scaled.toFixed(abs >= 100000 ? 0 : 1).replace(/\.0$/, '') + 'k';
  }
  const fixed = value.toFixed(decimals);
  return fixed === '-0' || /^-0\.0+$/.test(fixed) ? fixed.slice(1) : fixed;
}

/** Compact human-friendly value for labels and tooltips. */
export function formatNumberShort(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 10000) {
    return (value / 1000).toFixed(abs >= 100000 ? 0 : 1).replace(/\.0$/, '') + 'k';
  }
  const rounded = Math.round(value * 100) / 100;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

/* ----------------------------- Series helpers ----------------------------- */

export interface ResolvedSeries extends ChartSeries {
  color: string;
}

export function resolveSeriesColors(series: ChartSeries[], palette: string[]): ResolvedSeries[] {
  const safePalette = palette.length > 0 ? palette : ['#4f84f2'];
  return series.map((s, i) => ({
    ...s,
    color: s.color && s.color.trim() ? s.color : safePalette[i % safePalette.length],
  }));
}

export function seriesColor(series: ChartSeries, index: number, palette: string[]): string {
  if (series.color && series.color.trim()) return series.color;
  if (palette.length === 0) return '#4f84f2';
  return palette[index % palette.length];
}

export function displayCategory(raw: string): string {
  return raw.trim() === '' ? '—' : raw;
}

/** Ordered unique category labels across all series (bar / categorical line). */
export function collectCategories(series: ChartSeries[]): string[] {
  const seen = new Set<string>();
  const categories: string[] = [];
  for (const s of series) {
    for (const point of s.data) {
      const key = String(point.x ?? '');
      if (!seen.has(key)) {
        seen.add(key);
        categories.push(key);
      }
    }
  }
  return categories;
}

/** Numeric X detection: every point must have a finite numeric X, and at least one point must exist. */
export function hasNumericX(series: ChartSeries[]): boolean {
  let any = false;
  for (const s of series) {
    for (const point of s.data) {
      if (toFiniteNumber(point.x) === null) return false;
      any = true;
    }
  }
  return any;
}

export function collectFiniteY(series: ChartSeries[]): number[] {
  const values: number[] = [];
  for (const s of series) {
    for (const point of s.data) {
      const y = toFiniteNumber(point.y);
      if (y !== null) values.push(y);
    }
  }
  return values;
}

export function collectFiniteX(series: ChartSeries[]): number[] {
  const values: number[] = [];
  for (const s of series) {
    for (const point of s.data) {
      const x = toFiniteNumber(point.x);
      if (x !== null) values.push(x);
    }
  }
  return values;
}

/* ----------------------------- Text measurement ----------------------------- */

const CJK_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;
const NARROW_CHARS = "ilI.,:;|!'";

/** Approximate rendered text width in SVG user units for a system font stack. */
export function approxTextWidth(text: string, fontSize: number, serif = false): number {
  let units = 0;
  for (const ch of text) {
    if (CJK_RE.test(ch)) units += 1;
    else if (ch === ' ') units += 0.28;
    else if (NARROW_CHARS.includes(ch)) units += 0.28;
    else if ('mwMW@'.includes(ch)) units += 0.82;
    else units += serif ? 0.55 : 0.56;
  }
  return units * fontSize;
}

export function truncateText(text: string, maxWidth: number, fontSize: number, serif = false): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean === '') return '';
  if (maxWidth <= 0) return '';
  if (approxTextWidth(clean, fontSize, serif) <= maxWidth) return clean;
  let out = '';
  for (const ch of clean) {
    if (approxTextWidth(out + ch + '…', fontSize, serif) > maxWidth) break;
    out += ch;
  }
  return out.length > 0 ? out + '…' : '…';
}

/** Wrap text into at most maxLines lines, truncating the final line with an ellipsis. */
export function wrapSvgText(text: string, maxWidth: number, fontSize: number, maxLines = 2, serif = false): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean === '') return [];
  if (maxWidth <= 20) return [];
  if (approxTextWidth(clean, fontSize, serif) <= maxWidth) return [clean];

  const hasSpaces = clean.includes(' ');
  const tokens = hasSpaces ? clean.split(' ') : Array.from(clean);
  const joiner = hasSpaces ? ' ' : '';
  const lines: string[] = [];
  let current = '';

  for (const token of tokens) {
    const candidate = current ? current + joiner + token : token;
    if (approxTextWidth(candidate, fontSize, serif) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current) {
      lines.push(current);
      current = '';
    }
    if (approxTextWidth(token, fontSize, serif) <= maxWidth) {
      current = token;
    } else {
      let chunk = '';
      for (const ch of token) {
        if (chunk && approxTextWidth(chunk + ch, fontSize, serif) > maxWidth) {
          lines.push(chunk);
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      current = chunk;
    }
  }
  if (current) lines.push(current);

  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    const rest = lines.slice(maxLines).join(joiner);
    kept[maxLines - 1] = truncateText(kept[maxLines - 1] + ' ' + rest, maxWidth, fontSize, serif);
    return kept;
  }
  return lines;
}

/** Format a timestamp as HH:mm:ss for the auto-save indicator. */
export function formatClockTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
}
