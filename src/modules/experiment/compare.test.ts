import { describe, expect, it } from 'vitest';
import type { Experiment, ExperimentMetric, PaperTable } from '@/types';
import {
  buildCompareInsights,
  buildCompareMatrix,
  buildComparisonTable,
  type CompareMatrix,
} from './compare';
import { formatMetricNumber, formatMetricValue, inferDirection, slugifyMetric } from './utils';

function exp(
  id: string,
  name: string,
  metrics: ExperimentMetric[],
  overrides: Partial<Experiment> = {},
): Experiment {
  return {
    id,
    projectId: 'proj-test',
    name,
    runId: `RUN-${id.toUpperCase()}`,
    status: 'completed',
    dataset: 'LoveDA → DeepGlobe (zero-shot)',
    backbone: 'ViT-B/16',
    createdAt: '2026-11-26T09:10:00+08:00',
    updatedAt: '2026-11-26T13:05:00+08:00',
    metrics,
    params: [],
    tags: [],
    ...overrides,
  };
}

function metric(name: string, value: number, unit?: string, direction?: 'higher' | 'lower'): ExperimentMetric {
  return { name, value, unit, direction };
}

describe('utils', () => {
  it('infers lower-is-better metrics from names', () => {
    for (const name of ['Params', 'Params (M)', 'Loss', 'Training Loss', 'Latency', 'Inference Time', 'FLOPs', 'Runtime']) {
      expect(inferDirection(name), name).toBe('lower');
    }
    for (const name of ['mIoU', 'OA', 'FPS', 'mAP@50', 'PSNR', 'Accuracy']) {
      expect(inferDirection(name), name).toBe('higher');
    }
  });

  it('formats numbers and units compactly', () => {
    expect(formatMetricNumber(48.6)).toBe('48.6');
    expect(formatMetricNumber(308.1)).toBe('308.1');
    expect(formatMetricNumber(100)).toBe('100');
    expect(formatMetricNumber(0.001234)).toBe('0.00123');
    expect(formatMetricValue(52.3, '%')).toBe('52.3%');
    expect(formatMetricValue(92.4, 'M')).toBe('92.4 M');
    expect(formatMetricValue(21.8, 'FPS')).toBe('21.8 FPS');
    expect(formatMetricValue(42)).toBe('42');
  });

  it('slugifies metric names deterministically', () => {
    expect(slugifyMetric('mIoU')).toBe('miou');
    expect(slugifyMetric('mAP@50')).toBe('map-50');
    expect(slugifyMetric('Params (M)')).toBe('params-m');
    expect(slugifyMetric('FPS')).toBe('fps');
    expect(slugifyMetric('准确率')).toBe('metric');
  });
});

describe('buildCompareMatrix', () => {
  const a = exp('a', 'Run A', [metric('mIoU', 48.6, '%', 'higher'), metric('Params', 92.4, 'M', 'lower')]);
  const b = exp('b', 'Run B', [metric('mIoU', 52.3, '%', 'higher'), metric('FPS', 21.8, 'FPS', 'higher')]);

  it('builds the union of metrics in order of first appearance with labels and units', () => {
    const matrix = buildCompareMatrix([a, b]);
    expect(matrix.columns.map((c) => [c.id, c.name, c.label, c.direction])).toEqual([
      ['miou', 'mIoU', 'mIoU (%)', 'higher'],
      ['params', 'Params', 'Params (M)', 'lower'],
      ['fps', 'FPS', 'FPS', 'higher'],
    ]);
    expect(matrix.rows.map((r) => r.experiment.id)).toEqual(['a', 'b']);
    expect(matrix.rows[0].cells.miou.text).toBe('48.6');
    expect(matrix.rows[0].cells.fps.text).toBe('—');
    expect(matrix.rows[1].cells.params.text).toBe('—');
  });

  it('marks best bold and second-best underlined per direction, ignoring missing values', () => {
    const c = exp('c', 'Run C', [metric('mIoU', 44.1, '%'), metric('Params', 62.1, 'M', 'lower'), metric('FPS', 28.4, 'FPS')]);
    const matrix = buildCompareMatrix([a, b, c]);
    const marked = (id: string, col: string) => {
      const cell = matrix.rows.find((row) => row.experiment.id === id)!.cells[col];
      return [cell.isBest, cell.isSecond];
    };
    // mIoU (higher): b 52.3 best, a 48.6 second, c 44.1 neither
    expect(marked('b', 'miou')).toEqual([true, false]);
    expect(marked('a', 'miou')).toEqual([false, true]);
    expect(marked('c', 'miou')).toEqual([false, false]);
    // Params (lower): c 62.1 best, a 92.4 second, b missing
    expect(marked('c', 'params')).toEqual([true, false]);
    expect(marked('a', 'params')).toEqual([false, true]);
    expect(marked('b', 'params')).toEqual([false, false]);
    // FPS (higher): c 28.4 best, b 21.8 second, a missing
    expect(marked('c', 'fps')).toEqual([true, false]);
    expect(marked('b', 'fps')).toEqual([false, true]);
    expect(marked('a', 'fps')).toEqual([false, false]);
  });

  it('handles ties, single values and missing rows', () => {
    const x = exp('x', 'X', [metric('mIoU', 50, '%')]);
    const y = exp('y', 'Y', [metric('mIoU', 50, '%')]);
    const z = exp('z', 'Z', [metric('mIoU', 40, '%')]);
    const w = exp('w', 'W', []);
    const matrix = buildCompareMatrix([x, y, z, w]);
    expect(matrix.rows.map((r) => [r.cells.miou.isBest, r.cells.miou.isSecond, r.cells.miou.text])).toEqual([
      [true, false, '50'],
      [true, false, '50'],
      [false, true, '40'],
      [false, false, '—'],
    ]);
  });

  it('honours explicit direction over name inference and infers otherwise', () => {
    const x = exp('x', 'X', [
      metric('Score', 10, undefined, 'lower'),
      metric('Latency', 5),
      metric('Custom', 3),
    ]);
    const y = exp('y', 'Y', [
      metric('Score', 20, undefined, 'lower'),
      metric('Latency', 2),
      metric('Custom', 9),
    ]);
    const matrix = buildCompareMatrix([x, y]);
    expect(matrix.columns.map((c) => c.direction)).toEqual(['lower', 'lower', 'higher']);
    expect(matrix.rows[0].cells.score.isBest).toBe(true); // lower wins
    expect(matrix.rows[1].cells.latency.isBest).toBe(true);
    expect(matrix.rows[1].cells.custom.isBest).toBe(true);
  });

  it('omits inconsistent units from the label and keeps per-cell units', () => {
    const x = exp('x', 'X', [metric('mIoU', 48.6, '%')]);
    const y = exp('y', 'Y', [metric('mIoU', 0.49, 'ratio')]);
    const matrix = buildCompareMatrix([x, y]);
    expect(matrix.columns[0].label).toBe('mIoU');
    expect(matrix.columns[0].unit).toBeUndefined();
    expect(matrix.rows[0].cells.miou.text).toBe('48.6%');
    expect(matrix.rows[1].cells.miou.text).toBe('0.49 ratio');
  });

  it('deduplicates slug ids for colliding metric names', () => {
    const x = exp('x', 'X', [metric('mAP@50', 31.2, '%'), metric('mAP 50', 30.1, '%'), metric('准确率', 90, '%')]);
    const matrix = buildCompareMatrix([x]);
    expect(matrix.columns.map((c) => c.id)).toEqual(['map-50', 'map-50-2', 'metric']);
  });
});

describe('buildCompareInsights', () => {
  const a = exp('a', 'GeoAnchor B', [
    metric('mIoU', 48.6, '%', 'higher'),
    metric('OA', 81.2, '%', 'higher'),
    metric('Params', 92.4, 'M', 'lower'),
    metric('FPS', 21.8, 'FPS', 'higher'),
  ]);
  const b = exp('b', 'GeoAnchor L', [
    metric('mIoU', 52.3, '%', 'higher'),
    metric('OA', 83.7, '%', 'higher'),
    metric('Params', 308.1, 'M', 'lower'),
    metric('FPS', 9.6, 'FPS', 'higher'),
  ]);
  const c = exp('c', 'CLIPSeg baseline', [
    metric('mIoU', 36.2, '%', 'higher'),
    metric('OA', 72.4, '%', 'higher'),
    metric('Params', 62.1, 'M', 'lower'),
    metric('FPS', 28.4, 'FPS', 'higher'),
  ]);

  it('reports best mIoU, a parameter trade-off and full coverage', () => {
    const insights = buildCompareInsights(buildCompareMatrix([a, b, c]));
    expect(insights).toEqual([
      { kind: 'best', metric: 'mIoU', value: '52.3%', name: 'GeoAnchor L', direction: 'higher' },
      {
        kind: 'tradeoff',
        primaryName: 'GeoAnchor L',
        primaryMetric: 'mIoU',
        primaryValue: '52.3%',
        costName: 'CLIPSeg baseline',
        costMetric: 'Params',
        costValue: '62.1 M',
        primaryCostValue: '308.1 M',
      },
      { kind: 'allReported', count: 3 },
    ]);
  });

  it('uses an FPS-like metric as the cost column when no lower-is-better metric exists', () => {
    const x = exp('x', 'Fast', [metric('mIoU', 40, '%'), metric('FPS', 60, 'FPS')]);
    const y = exp('y', 'Accurate', [metric('mIoU', 55, '%'), metric('FPS', 10, 'FPS')]);
    const insights = buildCompareInsights(buildCompareMatrix([x, y]));
    expect(insights[0]).toMatchObject({ kind: 'best', name: 'Accurate', value: '55%' });
    expect(insights[1]).toMatchObject({ kind: 'tradeoff', costMetric: 'FPS', costName: 'Fast', costValue: '60 FPS', primaryCostValue: '10 FPS' });
  });

  it('falls back to mAP@50 as the primary metric for detection projects', () => {
    const x = exp('x', 'Lumi A', [metric('mAP@50', 31.2, '%'), metric('PSNR', 14.8, 'dB')]);
    const y = exp('y', 'Lumi B', [metric('mAP@50', 35.4, '%'), metric('PSNR', 16.2, 'dB')]);
    const insights = buildCompareInsights(buildCompareMatrix([x, y]));
    expect(insights[0]).toEqual({ kind: 'best', metric: 'mAP@50', value: '35.4%', name: 'Lumi B', direction: 'higher' });
    expect(insights[1]).toEqual({ kind: 'noCost' });
    expect(insights[2]).toEqual({ kind: 'allReported', count: 2 });
  });

  it('reports coverage when a selected running run has no metrics yet', () => {
    const done = exp('done', 'Done', [metric('mIoU', 48, '%')]);
    const running = exp('run', 'Running', [], { status: 'running', progress: 62 });
    const insights = buildCompareInsights(buildCompareMatrix([done, running]));
    expect(insights.map((i) => i.kind)).toEqual(['best', 'noCost', 'coverage']);
    expect(insights[2]).toEqual({ kind: 'coverage', reported: 1, total: 2 });
  });

  it('detects when the primary leader also wins the cost metric', () => {
    const x = exp('x', 'Dominant', [metric('mIoU', 60, '%'), metric('Params', 10, 'M')]);
    const y = exp('y', 'Behind', [metric('mIoU', 40, '%'), metric('Params', 80, 'M')]);
    const insights = buildCompareInsights(buildCompareMatrix([x, y]));
    expect(insights[1]).toEqual({ kind: 'noTradeoff', name: 'Dominant', primaryMetric: 'mIoU', costMetric: 'Params' });
  });

  it('reports a missing cost value on the primary leader', () => {
    const x = exp('x', 'Leader', [metric('mIoU', 60, '%')]);
    const y = exp('y', 'Lighter', [metric('mIoU', 40, '%'), metric('Params', 80, 'M')]);
    const insights = buildCompareInsights(buildCompareMatrix([x, y]));
    expect(insights[1]).toEqual({
      kind: 'costMissing',
      costName: 'Lighter',
      costMetric: 'Params',
      costValue: '80 M',
      primaryName: 'Leader',
    });
    expect(insights[2]).toEqual({ kind: 'coverage', reported: 1, total: 2 });
  });
});

describe('buildComparisonTable', () => {
  const a = exp('a', 'GeoAnchor ViT-B/16', [
    metric('mIoU', 48.6, '%'),
    metric('OA', 81.2, '%'),
    metric('Params', 92.4, 'M', 'lower'),
    metric('FPS', 21.8, 'FPS'),
  ]);
  const b = exp('b', 'GeoAnchor ViT-L/14', [
    metric('mIoU', 52.3, '%'),
    metric('OA', 83.7, '%'),
    metric('Params', 308.1, 'M', 'lower'),
    metric('FPS', 9.6, 'FPS'),
  ]);
  const matrix = buildCompareMatrix([a, b]);
  const fixedNow = '2026-12-14T21:00:00.000Z';

  it('creates a PaperTable with the required schema, ids and metadata', () => {
    const table = buildComparisonTable({ projectId: 'proj-geoanchor', matrix, existingTables: [], now: fixedNow })!;
    expect(table).not.toBeNull();
    expect(table.id).toMatch(/^tab-/);
    expect(table.projectId).toBe('proj-geoanchor');
    expect(table.label).toBe('tab:exp-comparison');
    expect(table.caption).toBe(
      'Comparison of selected experiments on LoveDA → DeepGlobe (zero-shot). Best results are shown in bold and second-best are underlined. Simulated demo data.',
    );
    expect(table.columns).toEqual([
      { id: 'method', label: 'Method', direction: 'none', align: 'left' },
      { id: 'miou', label: 'mIoU (%)', direction: 'higher', align: 'center' },
      { id: 'oa', label: 'OA (%)', direction: 'higher', align: 'center' },
      { id: 'params', label: 'Params (M)', direction: 'lower', align: 'center' },
      { id: 'fps', label: 'FPS', direction: 'higher', align: 'center' },
    ]);
    expect(table.rows).toEqual([
      {
        id: 'row-1',
        cells: { method: 'GeoAnchor ViT-B/16', miou: '48.6', oa: '81.2', params: '92.4', fps: '21.8' },
      },
      {
        id: 'row-2',
        cells: { method: 'GeoAnchor ViT-L/14', miou: '52.3', oa: '83.7', params: '308.1', fps: '9.6' },
      },
    ]);
    expect(table.placement).toBe('table'); // 5 columns total
    expect(table.style).toBe('booktabs');
    expect(table.autoHighlight).toBe(true);
    expect(table.markSecondBest).toBe(true);
    expect(table.updatedAt).toBe(fixedNow);
    expect(table.sourceExperimentId).toBe('a');
    expect(table.note).toContain('Simulated demo data');
  });

  it('uses table* when the table has more than five columns', () => {
    const wide = exp('w', 'Wide', [
      metric('mIoU', 1, '%'),
      metric('OA', 2, '%'),
      metric('Params', 3, 'M'),
      metric('FPS', 4, 'FPS'),
      metric('Loss', 0.5),
    ]);
    const table = buildComparisonTable({ projectId: 'p', matrix: buildCompareMatrix([wide, a]), existingTables: [] })!;
    expect(table.columns).toHaveLength(6);
    expect(table.placement).toBe('table*');
  });

  it('keeps table ids and labels unique against existing tables', () => {
    const first = buildComparisonTable({ projectId: 'p', matrix, existingTables: [] })!;
    const existing: PaperTable[] = [first, { ...first, id: 'tab-main', label: 'tab:main-results' }];
    const second = buildComparisonTable({ projectId: 'p', matrix, existingTables: existing })!;
    expect(second.label).toBe('tab:exp-comparison-2');
    expect(second.id).not.toBe(first.id);
    expect(existing.some((t) => t.id === second.id)).toBe(false);
    const third = buildComparisonTable({ projectId: 'p', matrix, existingTables: [...existing, second] })!;
    expect(third.label).toBe('tab:exp-comparison-3');
  });

  it('writes — for missing values and disambiguates duplicate experiment names', () => {
    const noMetrics = exp('c', 'GeoAnchor ViT-B/16', [], { runId: 'GA-DUP', status: 'running', progress: 62 });
    const table = buildComparisonTable({ projectId: 'p', matrix: buildCompareMatrix([a, noMetrics]), existingTables: [] })!;
    expect(table.rows[0].cells.method).toBe('GeoAnchor ViT-B/16 (RUN-A)');
    expect(table.rows[1].cells.method).toBe('GeoAnchor ViT-B/16 (GA-DUP)');
    expect(table.rows[1].cells.miou).toBe('—');
  });

  it('handles mixed and missing datasets in the caption', () => {
    const mixed = buildComparisonTable({
      projectId: 'p',
      matrix: buildCompareMatrix([a, { ...b, dataset: 'Other dataset' }]),
      existingTables: [],
    })!;
    expect(mixed.caption).toContain('on multiple datasets.');
    const empty = buildComparisonTable({
      projectId: 'p',
      matrix: buildCompareMatrix([{ ...a, dataset: '' }, { ...b, dataset: '' }]),
      existingTables: [],
    })!;
    expect(empty.caption).toContain('on the selected benchmarks.');
  });

  it('returns null when there is nothing to compare', () => {
    const empty: CompareMatrix = { columns: [], rows: [] };
    expect(buildComparisonTable({ projectId: 'p', matrix: empty, existingTables: [] })).toBeNull();
    const noRows = buildCompareMatrix([]);
    expect(buildComparisonTable({ projectId: 'p', matrix: noRows, existingTables: [] })).toBeNull();
  });
});
