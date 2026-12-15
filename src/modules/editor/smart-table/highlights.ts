import type { OptimizationDirection, PaperTable, TableColumn } from '@/types';

/** Highlight mark computed for a numeric metric cell. */
export type HighlightMark = 'best' | 'second';

/** rowId -> colId -> mark (null when the cell is numeric but not ranked). */
export type TableHighlights = Record<string, Record<string, HighlightMark | null>>;

/** Values that mean "no data" and must never be ranked. */
const MISSING_EXACT = new Set([
  '',
  '-',
  '--',
  '---',
  '—',
  '–',
  '−',
  'n/a',
  'na',
  'n.a.',
  '/',
  'nan',
  'null',
  'none',
  'tbd',
  'nil',
]);

const LEADING_MISSING = /^(?:[—–]|n\/?a\b|na\b|nan\b|null\b|none\b|tbd\b)/i;

/** First numeric token: signed, thousands separators, decimals and exponent. */
const NUMBER_RE = /[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/;

/**
 * Parse the leading numeric value of a table cell.
 *
 * Supported inputs: plain numbers ('48.6'), comma separators ('1,234.5'),
 * leading/trailing units ('~48.6', '92.4M', '48.6%'), and uncertainty notation
 * where the leading value counts ('82.4 ± 0.3' -> 82.4). Missing tokens such as
 * '', '-', '—', 'N/A' and non-numeric text return null.
 */
export function parseCellNumeric(value: string | null | undefined): number | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (MISSING_EXACT.has(trimmed.toLowerCase())) return null;
  if (LEADING_MISSING.test(trimmed)) return null;
  const normalized = trimmed.replace(/−/g, '-').replace(/\u00a0/g, ' ');
  const match = NUMBER_RE.exec(normalized);
  if (!match || match.index === undefined) return null;
  if (match.index > 0 && /[A-Za-z_/]/.test(normalized[match.index - 1])) return null;
  const parsed = Number(match[0].replace(/,/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

/** Effective direction for a column: the first column is always the label column. */
export function effectiveDirection(
  direction: OptimizationDirection | undefined,
  columnIndex: number,
): OptimizationDirection {
  if (columnIndex === 0) return 'none';
  return direction === 'higher' || direction === 'lower' ? direction : 'none';
}

/** True when a label already carries an up/down arrow (raw glyph or LaTeX command). */
export function hasDirectionArrow(label: string | null | undefined): boolean {
  return /↑|↓|\\uparrow|\\downarrow/.test(label ?? '');
}

/** Convert common LaTeX escapes in labels/cells back to readable paper text for the preview. */
export function toDisplayText(text: string | null | undefined): string {
  if (!text) return '';
  return String(text)
    .replace(/\\textbackslash\{\}/g, '\\')
    .replace(/\\textasciitilde\{\}/g, '~')
    .replace(/\\textasciicircum\{\}/g, '^')
    .replace(/\$\s*\\uparrow\s*\$/g, '↑')
    .replace(/\$\s*\\downarrow\s*\$/g, '↓')
    .replace(/\\uparrow\b/g, '↑')
    .replace(/\\downarrow\b/g, '↓')
    .replace(/\$\\pm\$/g, '±')
    .replace(/\\pm\b/g, '±')
    .replace(/\\([#$%&_{}])/g, '$1');
}

/**
 * Compute best / second-best marks for every metric column.
 *
 * - autoHighlight off  -> empty map (no emphasis at all).
 * - higher is better   -> best = max, second-best = next distinct lower value.
 * - lower is better    -> best = min, second-best = next distinct higher value.
 * - Ties: every tied best is 'best'; every tied second value is 'second'.
 * - The first (method/label) column is never ranked, nor columns with direction 'none'.
 * - markSecondBest off -> best is still bold, nothing is marked 'second'.
 *
 * The returned map contains every row and every rankable metric column; a null
 * value means the cell was numeric but not ranked (or was not numeric at all).
 */
export function analyzeTableHighlights(table: PaperTable): TableHighlights {
  const result: TableHighlights = {};
  if (!table.autoHighlight) return result;
  const columns = Array.isArray(table.columns) ? table.columns : [];
  const rows = Array.isArray(table.rows) ? table.rows : [];
  const rankable = columns
    .map((column, index) => ({ column, index }))
    .filter(({ column, index }) => index > 0 && effectiveDirection(column.direction, index) !== 'none');
  if (rankable.length === 0 || rows.length === 0) return result;

  for (const row of rows) {
    const rowMarks: Record<string, HighlightMark | null> = {};
    for (const { column } of rankable) rowMarks[column.id] = null;
    result[row.id] = rowMarks;
  }

  for (const { column, index } of rankable) {
    const direction = effectiveDirection(column.direction, index);
    const entries: { rowId: string; value: number }[] = [];
    for (const row of rows) {
      const numeric = parseCellNumeric(row.cells?.[column.id]);
      if (numeric !== null) entries.push({ rowId: row.id, value: numeric });
    }
    if (entries.length === 0) continue;
    const distinct = Array.from(new Set(entries.map((entry) => entry.value))).sort((a, b) =>
      direction === 'lower' ? a - b : b - a,
    );
    const bestValue = distinct[0];
    const secondValue = table.markSecondBest ? distinct[1] : undefined;
    for (const entry of entries) {
      if (entry.value === bestValue) {
        result[entry.rowId][column.id] = 'best';
      } else if (secondValue !== undefined && entry.value === secondValue) {
        result[entry.rowId][column.id] = 'second';
      }
    }
  }

  return result;
}

/** Count best / second-best marks for legend display. */
export function countHighlights(highlights: TableHighlights): { best: number; second: number } {
  let best = 0;
  let second = 0;
  for (const rowMarks of Object.values(highlights)) {
    for (const mark of Object.values(rowMarks)) {
      if (mark === 'best') best += 1;
      else if (mark === 'second') second += 1;
    }
  }
  return { best, second };
}

/** Text alignment for preview/table cells: label column is left, metrics default to center. */
export function columnAlignClass(column: TableColumn, index: number): 'text-left' | 'text-center' | 'text-right' {
  if (index === 0 || column.align === 'left') return 'text-left';
  if (column.align === 'right') return 'text-right';
  return 'text-center';
}
