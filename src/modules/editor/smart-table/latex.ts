import type { PaperTable, TableColumn, TableRow } from '@/types';
import {
  analyzeTableHighlights,
  effectiveDirection,
  hasDirectionArrow,
  type TableHighlights,
} from './highlights';

export {
  analyzeTableHighlights,
  countHighlights,
  effectiveDirection,
  hasDirectionArrow,
  parseCellNumeric,
  toDisplayText,
  type HighlightMark,
  type TableHighlights,
} from './highlights';

/** Characters that are special to LaTeX and must be escaped in text/caption/label content. */
const LATEX_ESCAPES: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  '$': '\\$',
  '&': '\\&',
  '#': '\\#',
  '%': '\\%',
  '_': '\\_',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
  '±': '$\\pm$',
};

/** Direction arrows already embedded in user labels: '$\\uparrow$', '\\uparrow', '↑', etc. */
const ARROW_TOKEN_RE = /\$\s*\\(up|down)arrow\s*\$|\\(up|down)arrow\b|↑|↓/g;
const UP_ARROW_PLACEHOLDER = '\uE000';
const DOWN_ARROW_PLACEHOLDER = '\uE001';

/**
 * Escape free text for LaTeX (cells, caption, label).
 *
 * - Specials # $ % & _ { } ~ ^ \ are escaped.
 * - '±' becomes '$\\pm$'.
 * - Existing direction arrows are preserved as canonical math arrows ('↑' becomes
 *   '$\\uparrow$'); this keeps user-typed arrows working and avoids duplicate arrows.
 * - Tabs and newlines collapse to single spaces so table rows stay on one line.
 * - Typographic dashes ('—', '–') are kept as UTF-8; the project builds with XeLaTeX
 *   and main.tex already contains Unicode punctuation.
 */
export function escapeLatex(text: string | null | undefined): string {
  if (text === null || text === undefined) return '';
  const normalized = String(text).replace(/\r\n?/g, '\n').replace(/[\t\n]+/g, ' ');
  const withArrowTokens = normalized.replace(ARROW_TOKEN_RE, (token) => {
    const isUp = token.includes('up') || token === '↑';
    return isUp ? UP_ARROW_PLACEHOLDER : DOWN_ARROW_PLACEHOLDER;
  });
  let out = '';
  for (const char of withArrowTokens) {
    if (char === UP_ARROW_PLACEHOLDER) out += '$\\uparrow$';
    else if (char === DOWN_ARROW_PLACEHOLDER) out += '$\\downarrow$';
    else out += LATEX_ESCAPES[char] ?? char;
  }
  return out;
}

/** Map a column to its LaTeX alignment letter: first column is always 'l', metrics default to 'c'. */
export function alignmentLetter(column: Pick<TableColumn, 'align'>, index: number): 'l' | 'c' | 'r' {
  if (index === 0) return 'l';
  if (column.align === 'left') return 'l';
  if (column.align === 'right') return 'r';
  return 'c';
}

/**
 * Build the tabular preamble. Booktabs style has no vertical rules; grid style adds
 * vertical bars around the columns and uses \hline rules.
 */
export function buildColumnSpec(columns: TableColumn[], style: PaperTable['style']): string {
  const letters = columns.length > 0 ? columns.map((column, index) => alignmentLetter(column, index)).join('') : 'l';
  return style === 'grid' ? `|${letters.split('').join('|')}|` : letters;
}

/** Format one header cell: escaped label plus a direction arrow when applicable. */
export function formatHeaderCell(column: TableColumn, index: number): string {
  const raw = (column.label ?? '').trim();
  const escaped = escapeLatex(raw);
  const direction = effectiveDirection(column.direction, index);
  if (direction === 'none' || hasDirectionArrow(raw)) return escaped;
  const arrow = direction === 'higher' ? '$\\uparrow$' : '$\\downarrow$';
  return escaped ? `${escaped} ${arrow}` : arrow;
}

/** Format one body cell, wrapping highlighted values in \textbf / \underline. */
export function formatBodyCell(
  value: string | undefined,
  mark: 'best' | 'second' | null,
): string {
  const escaped = escapeLatex((value ?? '').trim());
  if (mark === 'best') return `\\textbf{${escaped}}`;
  if (mark === 'second') return `\\underline{${escaped}}`;
  return escaped;
}

function formatBodyRow(row: TableRow, columns: TableColumn[], highlights: TableHighlights): string {
  const cells = columns.map((column, index) => {
    const mark = index === 0 ? null : highlights[row.id]?.[column.id] ?? null;
    return formatBodyCell(row.cells?.[column.id], mark);
  });
  return `${cells.join(' & ')} \\\\`;
}

/**
 * Generate publication-ready LaTeX for a PaperTable.
 *
 * Structure (matches the reference block in main.tex):
 *   \begin{table*}[t]            (or \begin{table} for single-column placement)
 *   \centering
 *   \caption{...}                (escaped)
 *   \label{...}                  (omitted when label is empty)
 *   \begin{tabular}{lcccc}        (booktabs) or {|l|c|c|c|c|} + \hline rules (grid)
 *   header row with direction arrows
 *   body rows with best (bold) / second-best (underline) cells
 *   \end{tabular}
 *   \end{table*}
 *
 * The result is deterministic, has no trailing newline, and can be pasted directly
 * between the EasyTex markers in main.tex.
 */
export function generateTableLatex(table: PaperTable): string {
  const columns = Array.isArray(table.columns) ? table.columns : [];
  const rows = Array.isArray(table.rows) ? table.rows : [];
  const style: PaperTable['style'] = table.style === 'grid' ? 'grid' : 'booktabs';
  const isDoubleColumn = table.placement !== 'table';
  const environment = isDoubleColumn ? 'table*' : 'table';
  const highlights = analyzeTableHighlights(table);

  const lines: string[] = [];
  lines.push(isDoubleColumn ? '\\begin{table*}[t]' : '\\begin{table}');
  lines.push('\\centering');
  lines.push(`\\caption{${escapeLatex((table.caption ?? '').trim())}}`);
  const label = (table.label ?? '').trim();
  if (label) lines.push(`\\label{${escapeLatex(label)}}`);
  lines.push(`\\begin{tabular}{${buildColumnSpec(columns, style)}}`);

  if (style === 'grid') {
    lines.push('\\hline');
    if (columns.length > 0) {
      lines.push(`${columns.map((column, index) => formatHeaderCell(column, index)).join(' & ')} \\\\`);
      lines.push('\\hline');
      for (const row of rows) {
        lines.push(formatBodyRow(row, columns, highlights));
        lines.push('\\hline');
      }
    }
  } else {
    lines.push('\\toprule');
    if (columns.length > 0) {
      lines.push(`${columns.map((column, index) => formatHeaderCell(column, index)).join(' & ')} \\\\`);
      lines.push('\\midrule');
      for (const row of rows) {
        lines.push(formatBodyRow(row, columns, highlights));
      }
    }
    lines.push('\\bottomrule');
  }

  lines.push('\\end{tabular}');
  lines.push(isDoubleColumn ? '\\end{table*}' : '\\end{table}');
  return lines.join('\n');
}
