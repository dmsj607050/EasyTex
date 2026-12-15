import { uid } from '@/lib/format';
import type { Experiment, ExperimentMetric, ExperimentStatus } from '@/types';

/* ============================================================
 * Shared, pure helpers for the Experiment workbench.
 * Kept free of React and store imports so they can be unit-tested.
 * ============================================================ */

export type MetricDirection = 'higher' | 'lower';

export const EXPERIMENT_STATUSES: ExperimentStatus[] = ['completed', 'running', 'queued', 'failed'];

/**
 * Metrics where a smaller value is better. Mirrors the CSV / compare spec:
 * Params, Loss, Latency, Time and FLOPs default to lower-is-better; the rest
 * default to higher-is-better. Explicit `metric.direction` always wins.
 */
const LOWER_IS_BETTER_RE = /\b(params?|parameters?|loss|latency|time|flops?|runtime|memory|size|seconds?|ms)\b/i;

export function inferDirection(name: string): MetricDirection {
  return LOWER_IS_BETTER_RE.test(name) ? 'lower' : 'higher';
}

/** Numeric grammar accepted in inline metric value inputs (no grouping commas). */
const NUMERIC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

export interface ParsedMetricInput {
  value: number | null;
  /** True when the raw text is non-empty but not a valid finite number. */
  invalid: boolean;
}

export function parseMetricInput(raw: string): ParsedMetricInput {
  const trimmed = raw.trim();
  if (trimmed === '') return { value: null, invalid: false };
  if (!NUMERIC_RE.test(trimmed)) return { value: null, invalid: true };
  const value = Number(trimmed);
  return Number.isFinite(value) ? { value, invalid: false } : { value: null, invalid: true };
}

/** Format a metric value for compact display and for Smart Table cells (no units). */
export function formatMetricNumber(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs !== 0 && abs < 0.01) return String(Number(value.toPrecision(3)));
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2, useGrouping: false }).format(value);
}

/** Format a metric value with its unit: 52.3% / 308.1 M / 21.8 FPS. */
export function formatMetricValue(value: number, unit?: string): string {
  const num = formatMetricNumber(value);
  const u = unit?.trim();
  if (!u) return num;
  return u === '%' ? `${num}%` : `${num} ${u}`;
}

/** The metric shown on list cards: mIoU, then mAP@50 / mAP, then the first metric. */
export function keyMetricOf(experiment: Experiment): ExperimentMetric | undefined {
  const metrics = experiment.metrics;
  return (
    metrics.find((m) => /^miou$/i.test(m.name.trim())) ??
    metrics.find((m) => /^map@?50$/i.test(m.name.trim())) ??
    metrics.find((m) => /^map\b/i.test(m.name.trim())) ??
    metrics[0]
  );
}

/** Deterministic slug for metric columns, e.g. mAP@50 -> map-50. */
export function slugifyMetric(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'metric';
}

/** Return a unique id/label derived from base, appending -2, -3 … when taken. */
export function makeUniqueId(base: string, used: Set<string>): string {
  const clean = base || 'item';
  if (!used.has(clean)) return clean;
  let n = 2;
  while (used.has(`${clean}-${n}`)) n += 1;
  return `${clean}-${n}`;
}

/** Generate an experiment id that does not collide with existing ones. */
export function makeExperimentId(used: Set<string>): string {
  let id = uid('exp');
  let n = 2;
  while (used.has(id)) {
    id = `${uid('exp')}-${n}`;
    n += 1;
  }
  used.add(id);
  return id;
}

/**
 * Generate a run id such as EXP-2612-A7F3 (manual) or CSV-2612-01 (import).
 * Registers the new run id in `used`.
 */
export function makeRunId(used: Set<string>, prefix = 'EXP', index?: number): string {
  const stamp = new Date().toISOString().slice(2, 7).replace('-', '');
  const seed =
    index !== undefined
      ? String(index + 1).padStart(2, '0')
      : Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, '0');
  let candidate = `${prefix}-${stamp}-${seed}`;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${prefix}-${stamp}-${seed}-${n}`;
    n += 1;
  }
  used.add(candidate);
  return candidate;
}

export function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}
