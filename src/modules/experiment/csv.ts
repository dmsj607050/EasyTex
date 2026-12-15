import type { ExperimentMetric, ExperimentStatus } from '@/types';
import { inferDirection } from './utils';

/* ============================================================
 * CSV import for experiments.
 * A small, dependency-free RFC-4180-style parser plus schema
 * validation. Everything runs locally in the browser.
 * ============================================================ */

export type CsvErrorCode =
  | 'empty'
  | 'missing-name'
  | 'no-rows'
  | 'empty-header'
  | 'duplicate-header'
  | 'column-count'
  | 'name-required'
  | 'invalid-status'
  | 'invalid-number';

export interface CsvParseError {
  code: CsvErrorCode;
  /** 1-based spreadsheet row number (header = row 1). */
  row?: number;
  /** Column header (for metric errors) or 1-based column number (for header errors). */
  column?: string | number;
  value?: string;
  expected?: number;
  got?: number;
}

export interface CsvMetricColumn {
  name: string;
  unit?: string;
  /** Raw header cell, e.g. "mIoU (%)". */
  raw: string;
}

export interface ParsedCsvRow {
  rowNumber: number;
  name: string;
  runId: string;
  status: ExperimentStatus;
  dataset: string;
  backbone: string;
  notes: string;
  metrics: ExperimentMetric[];
}

export interface CsvParseResult {
  rows: ParsedCsvRow[];
  errors: CsvParseError[];
  metricColumns: CsvMetricColumn[];
  header: string[];
}

export type ReservedKey = 'name' | 'run_id' | 'status' | 'dataset' | 'backbone' | 'notes';

const RESERVED_ALIASES: Record<string, ReservedKey> = {
  name: 'name',
  run_id: 'run_id',
  runid: 'run_id',
  run: 'run_id',
  status: 'status',
  dataset: 'dataset',
  data_set: 'dataset',
  backbone: 'backbone',
  notes: 'notes',
  note: 'notes',
};

const ALLOWED_STATUSES: ExperimentStatus[] = ['completed', 'running', 'queued', 'failed'];

/* ----------------------------- Tokenizer ----------------------------- */

/**
 * Parse CSV text into records. Handles UTF-8 BOM, CRLF/LF/CR newlines,
 * quoted fields with escaped quotes, commas and newlines inside quotes,
 * trailing commas and empty rows.
 */
export function parseCsvRecords(input: string): string[][] {
  const text = (input ?? '').replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;

  const pushRecord = () => {
    row.push(field);
    field = '';
    const cells = row.map((cell) => cell.trim());
    if (cells.some((cell) => cell !== '')) records.push(cells);
    row = [];
  };

  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field.trim() === '') {
      // Opening quote: discard any leading spaces before it.
      inQuotes = true;
      field = '';
      i += 1;
      continue;
    }
    if (ch === ',') {
      row.push(field);
      field = '';
      i += 1;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      pushRecord();
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (field.length > 0 || row.length > 0) pushRecord();
  return records;
}

/* ----------------------------- Header helpers ----------------------------- */

function normalizeReserved(raw: string): ReservedKey | null {
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return RESERVED_ALIASES[key] ?? null;
}

/** Split "mIoU (%)" / "Params（M）" into base name + optional unit. */
export function parseMetricHeader(raw: string): { name: string; unit?: string } {
  const trimmed = raw.trim();
  const match = trimmed.match(/^(.+?)\s*[（(]\s*([^()（）]*?)\s*[)）]\s*$/);
  if (match) {
    const name = match[1].trim();
    const unit = match[2].trim();
    return unit ? { name, unit } : { name };
  }
  return { name: trimmed };
}

/* ----------------------------- Cell parsing ----------------------------- */

const CSV_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * Parse a CSV metric cell. Returns null for an empty cell, NaN for a
 * non-numeric value, and a finite number otherwise. Accepts grouping
 * commas and a trailing percent sign for convenience.
 */
export function parseCsvNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const cleaned = trimmed.replace(/,/g, '').replace(/%$/, '').trim();
  if (!CSV_NUMBER_RE.test(cleaned)) return Number.NaN;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : Number.NaN;
}

/* ----------------------------- Schema parsing ----------------------------- */

type ColumnSpec =
  | { kind: 'reserved'; key: ReservedKey; raw: string }
  | { kind: 'metric'; name: string; unit?: string; raw: string }
  | { kind: 'ignore'; raw: string };

export function parseExperimentCsv(input: string): CsvParseResult {
  const records = parseCsvRecords(input);
  if (records.length === 0) {
    return { rows: [], errors: [{ code: 'empty' }], metricColumns: [], header: [] };
  }

  const errors: CsvParseError[] = [];

  // Trim trailing empty cells from the header (tolerate a trailing comma).
  const rawHeader = records[0];
  let hEnd = rawHeader.length;
  while (hEnd > 0 && rawHeader[hEnd - 1].trim() === '') hEnd -= 1;
  const header = rawHeader.slice(0, hEnd);

  const specs: ColumnSpec[] = [];
  const metricColumns: CsvMetricColumn[] = [];
  const seenKeys = new Set<string>();
  let hasName = false;

  header.forEach((raw, index) => {
    const cell = raw.trim();
    if (cell === '') {
      errors.push({ code: 'empty-header', column: index + 1 });
      specs.push({ kind: 'ignore', raw: cell });
      return;
    }
    const reserved = normalizeReserved(cell);
    if (reserved) {
      const key = `reserved:${reserved}`;
      if (seenKeys.has(key)) errors.push({ code: 'duplicate-header', column: cell });
      seenKeys.add(key);
      if (reserved === 'name') hasName = true;
      specs.push({ kind: 'reserved', key: reserved, raw: cell });
      return;
    }
    const metric = parseMetricHeader(cell);
    const key = `metric:${metric.name.toLowerCase()}`;
    if (seenKeys.has(key)) errors.push({ code: 'duplicate-header', column: cell });
    seenKeys.add(key);
    metricColumns.push({ name: metric.name, unit: metric.unit, raw: cell });
    specs.push({ kind: 'metric', name: metric.name, unit: metric.unit, raw: cell });
  });

  if (!hasName) errors.push({ code: 'missing-name' });

  const dataRecords = records.slice(1);
  if (dataRecords.length === 0) errors.push({ code: 'no-rows' });

  const rows: ParsedCsvRow[] = [];

  dataRecords.forEach((rawFields, rowIndex) => {
    const rowNumber = rowIndex + 2; // header is row 1
    let end = rawFields.length;
    while (end > 0 && rawFields[end - 1].trim() === '') end -= 1;
    const fields = rawFields.slice(0, end);
    if (fields.length > header.length) {
      errors.push({ code: 'column-count', row: rowNumber, expected: header.length, got: fields.length });
    }
    const cellAt = (index: number): string => (index < fields.length ? fields[index].trim() : '');

    const reservedValues: Partial<Record<ReservedKey, string>> = {};
    const metrics: ExperimentMetric[] = [];

    specs.forEach((spec, columnIndex) => {
      const rawValue = cellAt(columnIndex);
      if (spec.kind === 'reserved') {
        reservedValues[spec.key] = rawValue;
        return;
      }
      if (spec.kind !== 'metric') return;
      if (rawValue === '') return; // missing metric cells are allowed
      const parsed = parseCsvNumber(rawValue);
      if (parsed === null) return;
      if (Number.isNaN(parsed)) {
        errors.push({ code: 'invalid-number', row: rowNumber, column: spec.name, value: rawValue });
        return;
      }
      metrics.push({
        name: spec.name,
        value: parsed,
        unit: spec.unit,
        direction: inferDirection(spec.name),
      });
    });

    const name = (reservedValues.name ?? '').trim();
    if (!name) errors.push({ code: 'name-required', row: rowNumber });

    const rawStatus = (reservedValues.status ?? '').trim().toLowerCase();
    let status: ExperimentStatus = 'completed';
    if (rawStatus) {
      if ((ALLOWED_STATUSES as string[]).includes(rawStatus)) {
        status = rawStatus as ExperimentStatus;
      } else {
        errors.push({ code: 'invalid-status', row: rowNumber, value: (reservedValues.status ?? '').trim() });
      }
    }

    rows.push({
      rowNumber,
      name,
      runId: (reservedValues.run_id ?? '').trim(),
      status,
      dataset: (reservedValues.dataset ?? '').trim(),
      backbone: (reservedValues.backbone ?? '').trim(),
      notes: (reservedValues.notes ?? '').trim(),
      metrics,
    });
  });

  return { rows, errors, metricColumns, header };
}

/* ----------------------------- Sample + template ----------------------------- */

/** Valid GeoAnchor-like sample CSV; all values are simulated demo data. */
export const CSV_SAMPLE = [
  'name,run_id,status,dataset,backbone,mIoU (%),OA (%),Params (M),FPS,notes',
  'GeoAnchor CSV · ViT-B/16,GA-CSV-1301,completed,LoveDA → DeepGlobe (zero-shot),ViT-B/16,48.9,81.5,92.4,21.6,"CSV demo run for the ViT-B/16 reference (simulated demo data)"',
  'GeoAnchor CSV · ViT-L/14,GA-CSV-1302,completed,LoveDA → DeepGlobe (zero-shot),ViT-L/14,52.6,83.9,308.1,9.5,"CSV demo run for the ViT-L/14 reference (simulated demo data)"',
  'MaskCLIP CSV baseline,MC-CSV-1303,completed,LoveDA → DeepGlobe (zero-shot),ViT-B/16,39.2,74.9,86.2,24.1,"CSV demo baseline (simulated demo data)"',
  'SCLIP CSV baseline,SC-CSV-1304,completed,LoveDA → DeepGlobe (zero-shot),ViT-B/16,42.6,77.4,86.2,23.7,"CSV demo baseline (simulated demo data)"',
  'GeoAnchor CSV · queued run,GA-CSV-1305,queued,LoveDA → DeepGlobe (zero-shot),ViT-B/16,,,,,"Queued CSV demo run without metrics (simulated demo data)"',
].join('\n');

/** Downloadable template with one example row. */
export const CSV_TEMPLATE = [
  'name,run_id,status,dataset,backbone,mIoU (%),OA (%),Params (M),FPS,notes',
  'My GeoAnchor run,RUN-001,completed,LoveDA → DeepGlobe (zero-shot),ViT-B/16,48.6,81.2,92.4,21.8,"Optional notes; quoted fields may contain commas, and empty cells are allowed"',
].join('\n');

export const CSV_TEMPLATE_FILENAME = 'eastex-experiment-template.csv';
