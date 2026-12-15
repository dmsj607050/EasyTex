import { uid } from '@/lib/format';
import type { Experiment, ExperimentMetric, PaperTable, TableColumn, TableRow } from '@/types';
import {
  formatMetricNumber,
  formatMetricValue,
  inferDirection,
  makeUniqueId,
  slugifyMetric,
  type MetricDirection,
} from './utils';

/* ============================================================
 * Comparison matrix, automatic insights and Smart Table export.
 * Pure functions: no React, no store, easy to unit-test.
 * ============================================================ */

export interface CompareColumn {
  /** Stable slug id, unique within the matrix. */
  id: string;
  name: string;
  /** Display label with unit when consistent, e.g. "mIoU (%)". */
  label: string;
  /** Unit shown in the label (only when consistent across runs). */
  unit?: string;
  direction: MetricDirection;
}

export interface CompareCell {
  value?: number;
  /** Display text; "—" when the run did not report this metric. */
  text: string;
  isBest: boolean;
  isSecond: boolean;
}

export interface CompareRow {
  experiment: Experiment;
  cells: Record<string, CompareCell>;
}

export interface CompareMatrix {
  columns: CompareColumn[];
  rows: CompareRow[];
}

function findMetric(experiment: Experiment, name: string): ExperimentMetric | undefined {
  return experiment.metrics.find((metric) => metric.name.trim() === name);
}

/**
 * Build the comparison matrix for the selected experiments.
 * Columns are the union of metric names in order of first appearance;
 * rows follow the given experiment order (the project's run order).
 * Best cells are marked bold, second-best underlined, respecting direction
 * and ignoring missing values.
 */
export function buildCompareMatrix(experiments: Experiment[]): CompareMatrix {
  const names: string[] = [];
  const seenNames = new Set<string>();
  for (const experiment of experiments) {
    for (const metric of experiment.metrics) {
      const name = metric.name.trim();
      if (!name || seenNames.has(name)) continue;
      seenNames.add(name);
      names.push(name);
    }
  }

  const usedIds = new Set<string>();
  const columns: CompareColumn[] = names.map((name) => {
    const entries = experiments
      .map((experiment) => findMetric(experiment, name))
      .filter((metric): metric is ExperimentMetric => Boolean(metric));

    // Direction: the first explicit direction wins, otherwise infer from the name.
    let direction: MetricDirection | undefined;
    for (const metric of entries) {
      if (metric.direction === 'higher' || metric.direction === 'lower') {
        direction = metric.direction;
        break;
      }
    }
    const resolvedDirection = direction ?? inferDirection(name);

    // Unit: include it in the label only when every reported unit agrees.
    const units = Array.from(
      new Set(entries.map((metric) => (metric.unit ?? '').trim()).filter((unit) => unit !== '')),
    );
    const unit = units.length === 1 ? units[0] : undefined;

    const id = makeUniqueId(slugifyMetric(name), usedIds);
    usedIds.add(id);
    // Avoid redundant labels such as "FPS (FPS)" when the unit repeats the name.
    const showUnit = unit !== undefined && unit.toLowerCase() !== name.toLowerCase();
    return {
      id,
      name,
      label: showUnit ? `${name} (${unit})` : name,
      unit,
      direction: resolvedDirection,
    };
  });

  const rows: CompareRow[] = experiments.map((experiment) => {
    const cells: Record<string, CompareCell> = {};
    for (const column of columns) {
      const metric = findMetric(experiment, column.name);
      const value = metric && Number.isFinite(metric.value) ? metric.value : undefined;
      let text = '—';
      if (value !== undefined) {
        const ownUnit = (metric?.unit ?? '').trim();
        const suffix =
          column.unit === undefined && ownUnit
            ? ownUnit === '%'
              ? '%'
              : ` ${ownUnit}`
            : '';
        text = `${formatMetricNumber(value)}${suffix}`;
      }
      cells[column.id] = { value, text, isBest: false, isSecond: false };
    }
    return { experiment, cells };
  });

  for (const column of columns) {
    const values: number[] = [];
    for (const row of rows) {
      const value = row.cells[column.id]?.value;
      if (value !== undefined) values.push(value);
    }
    const distinct = Array.from(new Set(values));
    distinct.sort((a, b) => (column.direction === 'lower' ? a - b : b - a));
    const best = distinct[0];
    const second = distinct[1];
    for (const row of rows) {
      const cell = row.cells[column.id];
      if (!cell || cell.value === undefined) continue;
      if (best !== undefined && cell.value === best) cell.isBest = true;
      else if (second !== undefined && cell.value === second) cell.isSecond = true;
    }
  }

  return { columns, rows };
}

/* ----------------------------- Insights ----------------------------- */

export type CompareInsight =
  | { kind: 'best'; metric: string; value: string; name: string; direction: MetricDirection }
  | {
      kind: 'tradeoff';
      primaryName: string;
      primaryMetric: string;
      primaryValue: string;
      costName: string;
      costMetric: string;
      costValue: string;
      primaryCostValue: string;
    }
  | { kind: 'noTradeoff'; name: string; primaryMetric: string; costMetric: string }
  | { kind: 'costMissing'; costName: string; costMetric: string; costValue: string; primaryName: string }
  | { kind: 'coverage'; reported: number; total: number }
  | { kind: 'allReported'; count: number }
  | { kind: 'noCost' };

function unitForCell(row: CompareRow, column: CompareColumn): string | undefined {
  if (column.unit !== undefined) return column.unit;
  return findMetric(row.experiment, column.name)?.unit?.trim() || undefined;
}

function isSpeedMetric(name: string): boolean {
  return /fps|throughput|speed|hz/i.test(name);
}

/**
 * Derive a compact set of deterministic insights from the matrix:
 * best primary metric (mIoU / mAP / OA / first metric), a trade-off against
 * the cheapest (lower-is-better) or fastest (FPS-like) metric, and coverage.
 */
export function buildCompareInsights(matrix: CompareMatrix): CompareInsight[] {
  const { columns, rows } = matrix;
  if (columns.length === 0 || rows.length === 0) return [];

  const primary =
    columns.find((column) => /^miou$/i.test(column.name)) ??
    columns.find((column) => /^map@?50$/i.test(column.name)) ??
    columns.find((column) => /^map\b/i.test(column.name)) ??
    columns.find((column) => /^(oa|accuracy)$/i.test(column.name)) ??
    columns[0];

  const valueOf = (row: CompareRow, column: CompareColumn): number | undefined => row.cells[column.id]?.value;
  const isBetter = (candidate: number, incumbent: number, direction: MetricDirection): boolean =>
    direction === 'lower' ? candidate < incumbent : candidate > incumbent;

  const bestFor = (column: CompareColumn): { row: CompareRow; value: number } | null => {
    let best: { row: CompareRow; value: number } | null = null;
    for (const row of rows) {
      const value = valueOf(row, column);
      if (value === undefined) continue;
      if (!best || isBetter(value, best.value, column.direction)) best = { row, value };
    }
    return best;
  };

  const insights: CompareInsight[] = [];
  const primaryBest = bestFor(primary);
  if (primaryBest) {
    insights.push({
      kind: 'best',
      metric: primary.name,
      value: formatMetricValue(primaryBest.value, unitForCell(primaryBest.row, primary)),
      name: primaryBest.row.experiment.name,
      direction: primary.direction,
    });
  }

  // Cost column: first lower-is-better metric, otherwise a speed-like metric.
  const costColumn =
    columns.find((column) => column.id !== primary.id && column.direction === 'lower') ??
    columns.find((column) => column.id !== primary.id && isSpeedMetric(column.name));

  if (!costColumn) {
    insights.push({ kind: 'noCost' });
  } else {
    const costBest = bestFor(costColumn);
    if (costBest && primaryBest) {
      const primaryCost = valueOf(primaryBest.row, costColumn);
      if (costBest.row.experiment.id === primaryBest.row.experiment.id) {
        insights.push({
          kind: 'noTradeoff',
          name: primaryBest.row.experiment.name,
          primaryMetric: primary.name,
          costMetric: costColumn.name,
        });
      } else if (primaryCost === undefined) {
        insights.push({
          kind: 'costMissing',
          costName: costBest.row.experiment.name,
          costMetric: costColumn.name,
          costValue: formatMetricValue(costBest.value, unitForCell(costBest.row, costColumn)),
          primaryName: primaryBest.row.experiment.name,
        });
      } else {
        insights.push({
          kind: 'tradeoff',
          primaryName: primaryBest.row.experiment.name,
          primaryMetric: primary.name,
          primaryValue: formatMetricValue(primaryBest.value, unitForCell(primaryBest.row, primary)),
          costName: costBest.row.experiment.name,
          costMetric: costColumn.name,
          costValue: formatMetricValue(costBest.value, unitForCell(costBest.row, costColumn)),
          primaryCostValue: formatMetricValue(primaryCost, unitForCell(primaryBest.row, costColumn)),
        });
      }
    }
  }

  const completeCount = rows.filter((row) =>
    columns.every((column) => row.cells[column.id]?.value !== undefined),
  ).length;
  if (completeCount < rows.length) {
    insights.push({ kind: 'coverage', reported: completeCount, total: rows.length });
  } else {
    insights.push({ kind: 'allReported', count: rows.length });
  }

  return insights;
}

/* ----------------------------- Smart Table conversion ----------------------------- */

export const COMPARISON_TABLE_LABEL = 'tab:exp-comparison';

export interface ComparisonTableInput {
  projectId: string;
  matrix: CompareMatrix;
  existingTables: PaperTable[];
  /** Injectable timestamp for deterministic tests. */
  now?: string;
}

/**
 * Convert a comparison matrix into a PaperTable:
 * - method column (none, left) + metric columns (label with unit, direction, center)
 * - stable slug ids for metric columns
 * - formatted numeric cells; "—" for missing values
 * - label tab:exp-comparison made unique against existing tables
 * - placement table* when more than 5 columns, otherwise table
 * - booktabs, autoHighlight, markSecondBest
 */
export function buildComparisonTable(input: ComparisonTableInput): PaperTable | null {
  const { projectId, matrix, existingTables, now } = input;
  if (matrix.columns.length === 0 || matrix.rows.length === 0) return null;
  const experiments = matrix.rows.map((row) => row.experiment);

  const usedIds = new Set<string>(['method']);
  const columns: TableColumn[] = [{ id: 'method', label: 'Method', direction: 'none', align: 'left' }];
  const metricColumnIds: string[] = [];
  for (const column of matrix.columns) {
    const id = makeUniqueId(slugifyMetric(column.name), usedIds);
    usedIds.add(id);
    metricColumnIds.push(id);
    columns.push({ id, label: column.label, direction: column.direction, align: 'center' });
  }

  // Disambiguate duplicate experiment names with their run id.
  const nameCounts = new Map<string, number>();
  for (const experiment of experiments) {
    const base = experiment.name.trim() || experiment.runId;
    nameCounts.set(base, (nameCounts.get(base) ?? 0) + 1);
  }

  const rows: TableRow[] = matrix.rows.map((row, rowIndex) => {
    const experiment = row.experiment;
    const base = experiment.name.trim() || experiment.runId;
    const methodLabel = (nameCounts.get(base) ?? 0) > 1 ? `${base} (${experiment.runId})` : base;
    const cells: Record<string, string> = { method: methodLabel };
    matrix.columns.forEach((column, columnIndex) => {
      const cell = row.cells[column.id];
      cells[metricColumnIds[columnIndex]] = cell?.value !== undefined ? formatMetricNumber(cell.value) : '—';
    });
    return { id: `row-${rowIndex + 1}`, cells };
  });

  const existingIds = new Set(existingTables.map((table) => table.id));
  const id = makeUniqueId(uid('tab'), existingIds);
  const existingLabels = new Set(existingTables.map((table) => table.label));
  const label = makeUniqueId(COMPARISON_TABLE_LABEL, existingLabels);

  const datasets = Array.from(new Set(experiments.map((experiment) => experiment.dataset.trim()).filter(Boolean)));
  const datasetPhrase =
    datasets.length === 1 ? datasets[0] : datasets.length > 1 ? 'multiple datasets' : 'the selected benchmarks';
  const caption = `Comparison of selected experiments on ${datasetPhrase}. Best results are shown in bold and second-best are underlined. Simulated demo data.`;

  return {
    id,
    projectId,
    label,
    caption,
    columns,
    rows,
    placement: columns.length > 5 ? 'table*' : 'table',
    style: 'booktabs',
    autoHighlight: true,
    markSecondBest: true,
    updatedAt: now ?? new Date().toISOString(),
    sourceExperimentId: experiments[0].id,
    note: 'Simulated demo data generated from the Experiment workbench comparison.',
  };
}
