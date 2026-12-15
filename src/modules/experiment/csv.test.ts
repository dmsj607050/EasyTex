import { describe, expect, it } from 'vitest';
import {
  CSV_SAMPLE,
  CSV_TEMPLATE,
  parseCsvNumber,
  parseCsvRecords,
  parseExperimentCsv,
} from './csv';

describe('parseCsvRecords', () => {
  it('handles BOM, CRLF, quoted commas, escaped quotes, newlines and trailing commas', () => {
    const input =
      '\uFEFFname,notes,score\r\n' +
      '"Run, one","line1\nline2",1.5\r\n' +
      '"He said ""hi""",ok,2,\r\n' +
      '\r\n' +
      ',,,\r\n' +
      'Last,,3';
    const records = parseCsvRecords(input);
    expect(records).toHaveLength(4);
    expect(records[0]).toEqual(['name', 'notes', 'score']);
    expect(records[1]).toEqual(['Run, one', 'line1\nline2', '1.5']);
    expect(records[2]).toEqual(['He said "hi"', 'ok', '2', '']);
    expect(records[3]).toEqual(['Last', '', '3']);
  });

  it('drops blank rows and handles leading spaces before quotes', () => {
    const records = parseCsvRecords('a,b\n  "x, y" ,z\n   \n');
    expect(records).toEqual([
      ['a', 'b'],
      ['x, y', 'z'],
    ]);
  });
});

describe('parseCsvNumber', () => {
  it('parses plain, signed, exponent, grouped and percent values', () => {
    expect(parseCsvNumber('48.6')).toBe(48.6);
    expect(parseCsvNumber('-3')).toBe(-3);
    expect(parseCsvNumber('1e-3')).toBe(0.001);
    expect(parseCsvNumber('1,234.5')).toBe(1234.5);
    expect(parseCsvNumber('52.3%')).toBe(52.3);
    expect(parseCsvNumber('')).toBeNull();
    expect(Number.isNaN(parseCsvNumber('abc'))).toBe(true);
    expect(Number.isNaN(parseCsvNumber('12abc'))).toBe(true);
  });
});

describe('parseExperimentCsv', () => {
  it('parses the bundled sample into five simulated runs', () => {
    const result = parseExperimentCsv(CSV_SAMPLE);
    expect(result.errors).toEqual([]);
    expect(result.rows).toHaveLength(5);
    expect(result.metricColumns.map((c) => [c.name, c.unit])).toEqual([
      ['mIoU', '%'],
      ['OA', '%'],
      ['Params', 'M'],
      ['FPS', undefined],
    ]);

    const first = result.rows[0];
    expect(first.name).toBe('GeoAnchor CSV · ViT-B/16');
    expect(first.runId).toBe('GA-CSV-1301');
    expect(first.status).toBe('completed');
    expect(first.dataset).toBe('LoveDA → DeepGlobe (zero-shot)');
    expect(first.backbone).toBe('ViT-B/16');
    expect(first.notes).toContain('simulated demo data');
    expect(first.metrics).toEqual([
      { name: 'mIoU', value: 48.9, unit: '%', direction: 'higher' },
      { name: 'OA', value: 81.5, unit: '%', direction: 'higher' },
      { name: 'Params', value: 92.4, unit: 'M', direction: 'lower' },
      { name: 'FPS', value: 21.6, unit: undefined, direction: 'higher' },
    ]);

    const queued = result.rows[4];
    expect(queued.status).toBe('queued');
    expect(queued.metrics).toEqual([]);
    expect(queued.notes).toContain('Queued CSV demo run');
  });

  it('parses the downloadable template cleanly', () => {
    const result = parseExperimentCsv(CSV_TEMPLATE);
    expect(result.errors).toEqual([]);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].name).toBe('My GeoAnchor run');
    expect(result.rows[0].notes).toContain('quoted fields may contain commas');
  });

  it('defaults status to completed and tolerates missing optional columns', () => {
    const result = parseExperimentCsv('name,mIoU (%)\nOnly name,48.6\n');
    expect(result.errors).toEqual([]);
    expect(result.rows[0]).toMatchObject({
      name: 'Only name',
      runId: '',
      status: 'completed',
      dataset: '',
      backbone: '',
      notes: '',
    });
    expect(result.rows[0].metrics).toEqual([{ name: 'mIoU', value: 48.6, unit: '%', direction: 'higher' }]);
  });

  it('accepts a header with only name (no metric columns)', () => {
    const result = parseExperimentCsv('name\nOnly Name\nSecond Run\n');
    expect(result.errors).toEqual([]);
    expect(result.rows.map((row) => row.name)).toEqual(['Only Name', 'Second Run']);
    expect(result.rows[0].metrics).toEqual([]);
    expect(result.rows[0].status).toBe('completed');
    expect(result.metricColumns).toEqual([]);
  });

  it('accepts header aliases such as Run ID, Note and Data Set', () => {
    const result = parseExperimentCsv(
      'Name,Run ID,Status,Data Set,Backbone,Note,mIoU (%)\nAlias Run,RUN-9,completed,Alias DS,ViT-S/16,hello,41.5\n',
    );
    expect(result.errors).toEqual([]);
    expect(result.rows[0]).toMatchObject({
      name: 'Alias Run',
      runId: 'RUN-9',
      status: 'completed',
      dataset: 'Alias DS',
      backbone: 'ViT-S/16',
      notes: 'hello',
    });
    expect(result.rows[0].metrics).toEqual([{ name: 'mIoU', value: 41.5, unit: '%', direction: 'higher' }]);
  });

  it('handles CRLF + BOM in full experiment CSV and accepts a percent sign in cells', () => {
    const result = parseExperimentCsv('\uFEFFname,OA (%),Params (M)\r\nCRLF Run,81.2,92.4%\r\n');
    expect(result.errors).toEqual([]);
    expect(result.rows[0].name).toBe('CRLF Run');
    expect(result.rows[0].metrics).toEqual([
      { name: 'OA', value: 81.2, unit: '%', direction: 'higher' },
      { name: 'Params', value: 92.4, unit: 'M', direction: 'lower' },
    ]);
  });

  it('tolerates trailing commas on header and data rows, and empty metric cells', () => {
    const result = parseExperimentCsv('name,Params (M),FPS,\nRun A,92.4,,\n');
    expect(result.errors).toEqual([]);
    expect(result.rows[0].metrics).toEqual([{ name: 'Params', value: 92.4, unit: 'M', direction: 'lower' }]);
  });

  it('infers direction for Params, Loss, Latency, Time and FLOPs', () => {
    const result = parseExperimentCsv(
      'name,Loss,Latency (ms),Time (s),FLOPs (G),Throughput (ips),mAP@50\nRun,0.4,12,3,80,140,31.2\n',
    );
    expect(result.errors).toEqual([]);
    expect(result.rows[0].metrics.map((m) => [m.name, m.direction])).toEqual([
      ['Loss', 'lower'],
      ['Latency', 'lower'],
      ['Time', 'lower'],
      ['FLOPs', 'lower'],
      ['Throughput', 'higher'],
      ['mAP@50', 'higher'],
    ]);
  });

  it('reports an empty input', () => {
    expect(parseExperimentCsv('   \n\n').errors).toEqual([{ code: 'empty' }]);
    expect(parseExperimentCsv('').errors.map((e) => e.code)).toEqual(['empty']);
  });

  it('requires a name column and at least one data row', () => {
    const noName = parseExperimentCsv('mIoU (%)\n48.6\n');
    expect(noName.errors.map((e) => e.code)).toContain('missing-name');

    const noRows = parseExperimentCsv('name,mIoU (%)\n');
    expect(noRows.errors).toEqual([{ code: 'no-rows' }]);
    expect(noRows.rows).toEqual([]);
  });

  it('reports invalid rows with row numbers and keeps them out of metrics', () => {
    const result = parseExperimentCsv(
      [
        'name,status,mIoU (%),Params (M)',
        'Good,completed,48.6,92.4',
        ',,not-a-number,',
        'Bad status,unknown,50,90',
      ].join('\n'),
    );
    const codes = result.errors.map((e) => [e.code, e.row]);
    expect(codes).toEqual([
      ['invalid-number', 3],
      ['name-required', 3],
      ['invalid-status', 4],
    ]);
    expect(result.rows).toHaveLength(3);
    expect(result.rows[0].metrics).toHaveLength(2);
    expect(result.rows[1].metrics).toEqual([]);
    expect(result.rows[2].metrics).toEqual([
      { name: 'mIoU', value: 50, unit: '%', direction: 'higher' },
      { name: 'Params', value: 90, unit: 'M', direction: 'lower' },
    ]);
  });

  it('maps columns by header name even when reordered', () => {
    const result = parseExperimentCsv('mIoU (%),status,name,Params (M),run_id\n44.4,running,Reordered,90.2,R-1\n');
    expect(result.errors).toEqual([]);
    expect(result.rows[0]).toMatchObject({ name: 'Reordered', status: 'running', runId: 'R-1' });
    expect(result.rows[0].metrics.map((m) => [m.name, m.value, m.unit, m.direction])).toEqual([
      ['mIoU', 44.4, '%', 'higher'],
      ['Params', 90.2, 'M', 'lower'],
    ]);
  });

  it('reports column-count mismatches, duplicate and empty headers', () => {
    const mismatch = parseExperimentCsv('name,mIoU (%)\nA,1,extra\n');
    expect(mismatch.errors).toContainEqual({ code: 'column-count', row: 2, expected: 2, got: 3 });

    const duplicates = parseExperimentCsv('name,mIoU (%),mIoU (%),status,status\nA,1,2,completed,completed\n');
    expect(duplicates.errors.filter((e) => e.code === 'duplicate-header')).toHaveLength(2);

    const emptyHeader = parseExperimentCsv('name,,mIoU (%)\nA,x,1\n');
    expect(emptyHeader.errors).toContainEqual({ code: 'empty-header', column: 2 });
  });

  it('handles quoted notes containing commas, quotes and newlines', () => {
    const csv =
      'name,notes,mIoU (%)\n' +
      '"Run, A","first line\nsecond line with ""quotes"" and, commas",48.6\n';
    const result = parseExperimentCsv(csv);
    expect(result.errors).toEqual([]);
    expect(result.rows[0].name).toBe('Run, A');
    expect(result.rows[0].notes).toBe('first line\nsecond line with "quotes" and, commas');
    expect(result.rows[0].metrics[0].value).toBe(48.6);
  });
});
