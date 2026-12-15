/**
 * EasyTex V0.3 — Source LaTeX table parsing, highlighting and minimal patching.
 *
 * Pure, synchronous, dependency-free module shared by the browser (SourceTableEditor),
 * the server and tests. It understands the lossless editable subset of standard
 * LaTeX `table`/`table*` floats containing a `tabular` environment, parses the
 * tabular body structurally with a balanced scanner (comments, braces, nested
 * environments and escaped characters are respected), and produces minimal
 * per-cell source patches that never touch untouched raw text.
 *
 * Supported editable subset (summary):
 *   - table / table* float with a single top-level `tabular` env (other tabular
 *     variants such as tabularx, tabulary or longtable are parsed read-only with a reason)
 *   - simple column specs made of l/c/r plus optional `|` vertical rules
 *   - booktabs rules (\toprule, \midrule, \bottomrule), \hline, or no rules;
 *     mixed booktabs+hline is allowed, any other rule command is read-only
 *   - cells split on top-level `&`, rows on top-level `\\` (optional * and [..] spacing
 *     preserved); rows may be formatted across multiple source lines as long as no
 *     individual cell spans a newline
 *   - data cells: plain text, decimals/negatives/percent/commas/±-suffix numbers,
 *     escaped \%, \&, \_, \#, \$, \{, \}, \textbackslash{}, \textasciitilde{},
 *     \textasciicircum{}, optionally wrapped in managed \textbf{...} and/or
 *     \underline{...} (either nesting order)
 *   - header cells: read-only, may contain math, arrows, \%, formatting commands
 *   - comments are skipped structurally; a comment inside a cell or between rows keeps
 *     editing read-only (never lost).
 *
 * Complex constructs (\multicolumn, \multirow, \cline, \cmidrule, \addlinespace,
 * \rowcolor/\cellcolor/colors, nested environments, paragraph/@{}/>{}/<{}/*{}/X
 * column specs, multi-line cells, ragged rows, unsupported commands) produce a
 * `readonly` model with human-readable `readonlyReasons` and never any patches.
 */
import type {
  MappedFloatGeometry,
  ParsedCaption,
  ParsedFloatObject,
  ParsedLabel,
  ParsedTabularSummary,
  SourcePatch,
  SourceRange,
  TableCellEdit,
  TableEditSummary,
  TableHighlightChange,
} from './visualContracts';

/* ============================================================
 * Public types
 * ============================================================ */

export type SourceTableAlign = 'l' | 'c' | 'r';
export type SourceTableDirection = 'max' | 'min' | 'none';
/** Kept backward compatible: both header arrows and metric-name heuristics report 'inferred'. */
export type SourceTableDirectionSource = 'inferred' | 'explicit' | 'default';
/** How a column direction was determined (V0.4). */
export type SourceTableDirectionBasis = 'arrow' | 'metric' | 'default' | 'explicit';
export type SourceTableHighlight = 'none' | 'best' | 'second';
export type SourceTableCellKind = 'text' | 'number' | 'empty' | 'unsupported';
export type SourceTableRowKind = 'header' | 'data';
export type SourceTableRules = 'booktabs' | 'hline' | 'none' | 'mixed';
export type SourceTableEditability = 'full' | 'readonly';

export interface SourceTableCell {
  /** Absolute row index within `model.rows` (0-based, header rows included). */
  row: number;
  /** Absolute column index within `model.columns` (0-based). */
  col: number;
  /** Exact source slice owned by this cell (padding included; never shared). */
  raw: string;
  /** Range of `raw` in the file (`start`/`end` are 0-based, end exclusive). */
  range: SourceRange;
  /** Semantic value: decoded text (escapes removed, managed wrappers stripped, trimmed). */
  value: string;
  kind: SourceTableCellKind;
  /** Managed \textbf{...} wrapper present around the whole cell. */
  bold: boolean;
  /** Managed \underline{...} wrapper present around the whole cell. */
  underline: boolean;
  /** True only for data cells in an editable table whose content is in the simple subset. */
  editable: boolean;
  /** Why the cell cannot be edited/rendered (unsupported cells and complex header cells). */
  renderError?: string;
}

export interface SourceTableRow {
  index: number;
  range: SourceRange;
  cells: SourceTableCell[];
  kind: SourceTableRowKind;
}

export interface SourceTableColumn {
  index: number;
  align: SourceTableAlign;
  /** Display text derived from the header row(s) of this column (arrows/escapes decoded). */
  headerText: string;
  direction: SourceTableDirection;
  directionSource: SourceTableDirectionSource;
  /**
   * Whether `direction` can be trusted without asking the user (V0.4).
   * True for explicit overrides, single header arrows, recognized metric names and
   * non-numeric columns; false for numeric columns whose header has no reliable
   * higher/lower signal (defaulted to max) or carries conflicting arrows.
   */
  directionCertain: boolean;
  /** How `direction` was determined. */
  directionBasis: SourceTableDirectionBasis;
  /** Short technical reason (English) for the direction decision. */
  directionReason: string;
}

export interface SourceTableModel {
  tableObjectId: string;
  projectId: string;
  tableLabel?: string;
  /** Display caption (plain text; LaTeX formatting decoded when parsed from source). */
  caption?: string;
  envName: string;
  file: string;
  /** Range of the full float environment (\begin{table...} ... \end{table...}). */
  tableRange: SourceRange;
  /** Range of the full tabular environment (\begin{tabular} ... \end{tabular}). */
  tabularRange: SourceRange;
  /** Column specification text (trimmed, exact). */
  colSpec: string;
  /** Range of the trimmed column specification inside the braces. */
  colSpecRange: SourceRange;
  rows: SourceTableRow[];
  columns: SourceTableColumn[];
  rules: SourceTableRules;
  editability: SourceTableEditability;
  readonlyReasons: string[];
  sourceVersion: string;
  /** Exact raw slice of the float environment. */
  raw: string;
}

/** row -> col -> highlight mark (key: `${row},${col}`). */
export type SourceTableHighlightMap = Record<string, SourceTableHighlight>;
/** Explicit per-column direction overrides keyed by column index. */
export type SourceTableDirections = Record<number, SourceTableDirection>;

/** Result of classifying a metric header name without looking at cell values (V0.4). */
export interface MetricDirectionClassification {
  /** Suggested direction from the metric name alone; null when unrecognized or conflicting. */
  direction: 'max' | 'min' | null;
  /** Canonical matched keyword/phrase when recognized. */
  matched?: string;
  /** Short technical reason (English). */
  reason: string;
}

/**
 * One numeric column whose direction cannot be inferred reliably and therefore needs an
 * explicit user/tool decision before highlights, trial compilation or apply are trusted.
 * Structurally compatible with `DirectionConfirmation` in shared/aiContracts.ts.
 */
export interface SourceTableDirectionConfirmation {
  column: number;
  header: string;
  /** Proposed/effective direction (alias of `proposed`, matching aiContracts.DirectionConfirmation). */
  direction: SourceTableDirection;
  /** Proposed direction for the uncertain column (same value as `direction`). */
  proposed: SourceTableDirection;
  /** Always false: entries describe columns whose direction is not certain. */
  certain: boolean;
  reason: string;
  /** True when the table is editable and a decision is required before trial/apply. */
  required: boolean;
  /** Always false for returned entries: unresolved columns have not been confirmed yet. */
  confirmed: boolean;
}

/**
 * Source object reference accepted by parseSourceTable. `ParsedFloatObject`,
 * `MappedFloatGeometry` and the lightweight `{ start, end, label }` fallback are all
 * structurally assignable.
 */
export interface SourceTableObjectRef {
  id?: string;
  objectId?: string;
  start?: number;
  end?: number;
  range?: SourceRange;
  sourceRange?: SourceRange;
  raw?: string;
  label?: ParsedLabel | string | null;
  caption?: ParsedCaption | string | null;
  captionText?: string;
  captionRaw?: string;
  envName?: string;
  file?: string;
  sourceFile?: string;
  sourceVersion?: string;
  tabular?: ParsedTabularSummary | { range?: SourceRange; envRange?: SourceRange; complex?: boolean; complexReasons?: string[]; rowCount?: number; cellCount?: number; colSpec?: string } | null;
}

export type SourceTableObjectInput = ParsedFloatObject | MappedFloatGeometry | SourceTableObjectRef;

export interface SourceTableParseInput {
  projectId: string;
  file: string;
  content: string;
  object: SourceTableObjectInput;
}

export interface SourceTableEdits {
  /** Cell value overrides keyed by `${row},${col}` (row/col are absolute model indices). */
  values?: Record<string, string>;
  /** Per-column direction overrides keyed by column index. */
  directions?: SourceTableDirections;
  /** When false, managed numeric cells are rendered without bold/underline emphasis. Default true. */
  highlightEnabled?: boolean;
}

export interface SourceTablePatchInput {
  model: SourceTableModel;
  edits?: SourceTableEdits;
}

/** Plan shape emitted to the parent (trial compile / apply / validation). */
export interface SourceTablePlan {
  table: SourceTableModel;
  patches: SourcePatch[];
  tableEdit: TableEditSummary;
  summary: string;
}

export interface SourceTablePatchResult extends SourceTablePlan {
  noChanges: boolean;
  /** Non-fatal notes (ignored edits, failed verification fallback, etc.). */
  warnings: string[];
}

/* ============================================================
 * Small public helpers
 * ============================================================ */

export function highlightKey(row: number, col: number): string {
  return `${row},${col}`;
}

export function parseHighlightKey(key: string): { row: number; col: number } | null {
  const match = /^(\d+),(\d+)$/.exec(key);
  if (!match) return null;
  return { row: Number(match[1]), col: Number(match[2]) };
}

const NUMERIC_VALUE_RE = /^([+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+))\s*(?:%|％)?(?:\s*(?:±|\+\/-)\s*[+-]?\d+(?:\.\d+)?)?$/;

/**
 * Parse a semantic cell value as a number usable for ranking.
 * Supports decimals, negatives/plus sign, thousands separators, a trailing percent
 * sign and an optional `± uncertainty` suffix (the leading value is ranked).
 * Missing markers, units, annotations and non-numeric text return null.
 */
export function parseSourceTableNumber(value: string | null | undefined): number | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = NUMERIC_VALUE_RE.exec(trimmed);
  if (!match) return null;
  const parsed = Number(match[1].replace(/,/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

const TABLE_TEXT_ESCAPES: Record<string, string> = {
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
};

/** Escape semantic text so it round-trips through the editable cell subset. */
export function escapeSourceTableText(value: string | null | undefined): string {
  if (value === null || value === undefined) return '';
  const normalized = String(value).replace(/\r\n?/g, '\n').replace(/[\t\n]+/g, ' ');
  let out = '';
  for (const char of normalized) out += TABLE_TEXT_ESCAPES[char] ?? char;
  return out;
}

/** Render a semantic value + highlight mark into the cell's core LaTeX expression. */
export function renderSourceTableCell(value: string, highlight: SourceTableHighlight): string {
  const core = escapeSourceTableText(value);
  if (highlight === 'best') return `\\textbf{${core}}`;
  if (highlight === 'second') return `\\underline{${core}}`;
  return core;
}

/** Render a value preserving explicit bold/underline flags (used for non-managed columns). */
export function renderSourceTableCellWithFlags(value: string, bold: boolean, underline: boolean): string {
  let core = escapeSourceTableText(value);
  if (underline) core = `\\underline{${core}}`;
  if (bold) core = `\\textbf{${core}}`;
  return core;
}

/** Map existing managed wrappers to a highlight mark (bold wins when both are present). */
export function existingHighlightMark(cell: Pick<SourceTableCell, 'bold' | 'underline'>): SourceTableHighlight {
  if (cell.bold) return 'best';
  if (cell.underline) return 'second';
  return 'none';
}

/* ============================================================
 * Low-level balanced scanner utilities
 * ============================================================ */

function isWhitespaceChar(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v';
}

function skipInlineSpaces(text: string, i: number, limit: number): number {
  let j = i;
  while (j < limit && (text[j] === ' ' || text[j] === '\t')) j++;
  return j;
}

/** Skip a `%` comment starting at `i` (up to and including the newline, if any). */
function skipComment(text: string, i: number, limit: number): number {
  let j = i + 1;
  while (j < limit && text[j] !== '\n') j++;
  return j < limit ? j + 1 : limit;
}

function skipSpacesAndComments(text: string, i: number, limit: number): number {
  let j = i;
  while (j < limit) {
    if (isWhitespaceChar(text[j])) { j++; continue; }
    if (text[j] === '%') { j = skipComment(text, j, limit); continue; }
    break;
  }
  return j;
}

interface CommandToken {
  name: string;
  end: number;
  single: boolean;
}

/** Read a control sequence at `i` (text[i] must be a backslash). */
function readCommand(text: string, i: number): CommandToken {
  const next = text[i + 1];
  if (next === undefined) return { name: '', end: i + 1, single: true };
  if (/[A-Za-z]/.test(next)) {
    let j = i + 1;
    while (j < text.length && /[A-Za-z]/.test(text[j])) j++;
    return { name: text.slice(i + 1, j), end: j, single: false };
  }
  if (next === '\r' && text[i + 2] === '\n') return { name: next, end: i + 3, single: true };
  return { name: next, end: i + 2, single: true };
}

interface GroupToken {
  start: number;
  end: number;
  innerStart: number;
  innerEnd: number;
}

/**
 * Read a balanced delimited group starting at `openIndex` ({...}, [...] or (...)).
 * Escapes and comments are respected; for non-brace groups nested braces are tracked
 * so that `]` inside `{...}` does not close the group. Returns null when unbalanced.
 */
function readDelimitedGroup(
  text: string,
  openIndex: number,
  limit: number,
  open: '{' | '[' | '(',
  close: '}' | ']' | ')',
): GroupToken | null {
  if (openIndex < 0 || openIndex >= limit || text[openIndex] !== open) return null;
  let depth = 1;
  let braceDepth = 0;
  let i = openIndex + 1;
  while (i < limit) {
    const ch = text[i];
    if (ch === '\\') {
      const cmd = readCommand(text, i);
      i = cmd.end;
      continue;
    }
    if (ch === '%') {
      i = skipComment(text, i, limit);
      continue;
    }
    if (open !== '{') {
      if (ch === '{') { braceDepth++; i++; continue; }
      if (ch === '}') { if (braceDepth > 0) braceDepth--; i++; continue; }
    }
    if (ch === open) { depth++; i++; continue; }
    if (ch === close) {
      if (open !== '{' && braceDepth > 0) { i++; continue; }
      depth--;
      if (depth === 0) return { start: openIndex, end: i + 1, innerStart: openIndex + 1, innerEnd: i };
      i++;
      continue;
    }
    i++;
  }
  return null;
}

function readGroupAfterCommand(text: string, cmdEnd: number, limit: number): GroupToken | null {
  const at = skipSpacesAndComments(text, cmdEnd, limit);
  return readDelimitedGroup(text, at, limit, '{', '}');
}

function trimSpan(text: string, start: number, end: number): { start: number; end: number } {
  let s = start;
  let e = end;
  while (s < e && isWhitespaceChar(text[s])) s++;
  while (e > s && isWhitespaceChar(text[e - 1])) e--;
  return { start: s, end: e };
}

interface EnvEndInfo {
  /** Start offset of the matching \end command. */
  start: number;
  /** End offset after the `{env}` group of the matching \end command. */
  end: number;
}

/** Find the matching \end{envName} for an environment starting at `from`. */
function findEnvEnd(text: string, from: number, envName: string, limit: number): EnvEndInfo | null {
  const stack: string[] = [envName];
  let i = from;
  while (i < limit) {
    const ch = text[i];
    if (ch === '%') { i = skipComment(text, i, limit); continue; }
    if (ch === '\\') {
      const cmd = readCommand(text, i);
      if (cmd.name === 'begin' || cmd.name === 'end') {
        const group = readGroupAfterCommand(text, cmd.end, limit);
        if (group) {
          const name = text.slice(group.innerStart, group.innerEnd).trim();
          if (cmd.name === 'begin') {
            stack.push(name);
          } else {
            if (stack[stack.length - 1] === name) {
              stack.pop();
            } else {
              const at = stack.lastIndexOf(name);
              if (at >= 0) stack.length = at;
              else stack.pop();
            }
            if (stack.length === 0) return { start: i, end: group.end };
          }
          i = group.end;
          continue;
        }
      }
      i = cmd.end;
      continue;
    }
    i++;
  }
  return null;
}

interface FloatEnvInfo {
  envName: 'table' | 'table*';
  envStart: number;
  /** End offset after the closing `\end{table...}`. */
  envEnd: number;
  /** Body start: right after `\begin{table...}`. */
  bodyStart: number;
  /** Body end: start of the closing `\end{table...}`. */
  bodyEnd: number;
}

function findFloatEnvInRange(content: string, start: number, end: number): FloatEnvInfo | null {
  const limit = content.length;
  let i = Math.max(0, Math.min(start, limit));
  const searchEnd = Math.max(i, Math.min(end, limit));
  while (i < searchEnd) {
    const ch = content[i];
    if (ch === '%') { i = skipComment(content, i, limit); continue; }
    if (ch === '\\') {
      const cmd = readCommand(content, i);
      if (cmd.name === 'begin') {
        const group = readGroupAfterCommand(content, cmd.end, limit);
        if (group) {
          const name = content.slice(group.innerStart, group.innerEnd).trim();
          if (name === 'table' || name === 'table*') {
            const endInfo = findEnvEnd(content, group.end, name, limit);
            if (endInfo) {
              return { envName: name, envStart: i, envEnd: endInfo.end, bodyStart: group.end, bodyEnd: endInfo.start };
            }
          }
          i = group.end;
          continue;
        }
      }
      i = cmd.end;
      continue;
    }
    i++;
  }
  return null;
}

/** Fallback for object ranges that are imprecise: locate the table float by overlap/label. */
function findFloatEnvByOverlapOrLabel(content: string, start: number, end: number, targetLabel?: string): FloatEnvInfo | null {
  const limit = content.length;
  let i = 0;
  let best: FloatEnvInfo | null = null;
  let bestScore = 0;
  while (i < limit) {
    const ch = content[i];
    if (ch === '%') { i = skipComment(content, i, limit); continue; }
    if (ch === '\\') {
      const cmd = readCommand(content, i);
      if (cmd.name === 'begin') {
        const group = readGroupAfterCommand(content, cmd.end, limit);
        if (group) {
          const name = content.slice(group.innerStart, group.innerEnd).trim();
          if (name === 'table' || name === 'table*') {
            const endInfo = findEnvEnd(content, group.end, name, limit);
            if (endInfo) {
              let score = 0;
              if (i >= start && i <= end) score += 2;
              if (endInfo.start >= start && endInfo.start <= end) score += 2;
              if (start >= i && end <= endInfo.end) score += 2;
              if (targetLabel) {
                const label = extractLabelRaw(content, group.end, endInfo.start);
                if (label === targetLabel) score += 5;
              }
              if (score > bestScore) {
                bestScore = score;
                best = { envName: name, envStart: i, envEnd: endInfo.end, bodyStart: group.end, bodyEnd: endInfo.start };
              }
            }
          }
          i = Math.max(group.end, i + 2);
          continue;
        }
      }
      i = cmd.end;
      continue;
    }
    i++;
  }
  return best;
}

const TABULAR_ENV_NAMES = new Set(['tabular', 'tabular*', 'tabularx', 'tabulary', 'longtable']);

interface TabularEnvInfo {
  name: string;
  envStart: number;
  /** End offset after the closing `\end{env}`. */
  envEnd: number;
  /** Start offset of the closing `\end{env}` command. */
  endCommandStart: number;
  /** End offset after the `\begin{env}` group (before optional args). */
  afterBegin: number;
}

function findFirstTabular(content: string, from: number, to: number): TabularEnvInfo | null {
  let i = from;
  while (i < to) {
    const ch = content[i];
    if (ch === '%') { i = skipComment(content, i, to); continue; }
    if (ch === '\\') {
      const cmd = readCommand(content, i);
      if (cmd.name === 'begin') {
        const group = readGroupAfterCommand(content, cmd.end, to);
        if (group) {
          const name = content.slice(group.innerStart, group.innerEnd).trim();
          if (TABULAR_ENV_NAMES.has(name)) {
            const endInfo = findEnvEnd(content, group.end, name, to);
            if (!endInfo) return null;
            return { name, envStart: i, envEnd: endInfo.end, endCommandStart: endInfo.start, afterBegin: group.end };
          }
          i = group.end;
          continue;
        }
      }
      i = cmd.end;
      continue;
    }
    i++;
  }
  return null;
}

/** True when `[from, to)` leaves no brace or environment open (used to detect wrapped tabulars). */
function isTopLevelRange(content: string, from: number, to: number): boolean {
  let braceDepth = 0;
  const envStack: string[] = [];
  let i = from;
  while (i < to) {
    const ch = content[i];
    if (ch === '%') { i = skipComment(content, i, to); continue; }
    if (ch === '\\') {
      const cmd = readCommand(content, i);
      if (cmd.name === 'begin' || cmd.name === 'end') {
        const group = readGroupAfterCommand(content, cmd.end, to);
        if (group) {
          if (cmd.name === 'begin') envStack.push(content.slice(group.innerStart, group.innerEnd).trim());
          else envStack.pop();
          i = group.end;
          continue;
        }
      }
      i = cmd.end;
      continue;
    }
    if (ch === '{') { braceDepth++; i++; continue; }
    if (ch === '}') { if (braceDepth > 0) braceDepth--; i++; continue; }
    i++;
  }
  return braceDepth === 0 && envStack.length === 0;
}

/* ============================================================
 * Column specification parsing
 * ============================================================ */

interface ParsedColSpec {
  columns: { align: SourceTableAlign }[];
  reasons: string[];
}

function parseColSpec(spec: string): ParsedColSpec {
  const columns: { align: SourceTableAlign }[] = [];
  const reasons: string[] = [];
  let i = 0;
  const limit = spec.length;
  while (i < limit) {
    const ch = spec[i];
    if (isWhitespaceChar(ch)) { i++; continue; }
    if (ch === '|') { i++; continue; }
    if (ch === 'l' || ch === 'c' || ch === 'r') { columns.push({ align: ch }); i++; continue; }
    if (ch === 'p' || ch === 'm' || ch === 'b') {
      const group = readDelimitedGroup(spec, skipInlineSpaces(spec, i + 1, limit), limit, '{', '}');
      reasons.push(`colspec: paragraph column ${ch}{...}`);
      columns.push({ align: 'l' });
      i = group ? group.end : i + 1;
      continue;
    }
    if (ch === '@' || ch === '!') {
      const group = readDelimitedGroup(spec, skipInlineSpaces(spec, i + 1, limit), limit, '{', '}');
      reasons.push(`colspec: ${ch}{...} expression`);
      i = group ? group.end : i + 1;
      continue;
    }
    if (ch === '>' || ch === '<') {
      const group = readDelimitedGroup(spec, skipInlineSpaces(spec, i + 1, limit), limit, '{', '}');
      reasons.push(`colspec: ${ch}{...} modifier`);
      i = group ? group.end : i + 1;
      continue;
    }
    if (ch === '*') {
      const countGroup = readDelimitedGroup(spec, skipInlineSpaces(spec, i + 1, limit), limit, '{', '}');
      const innerGroup = countGroup ? readDelimitedGroup(spec, skipInlineSpaces(spec, countGroup.end, limit), limit, '{', '}') : null;
      reasons.push('colspec: *{n}{...} repetition');
      if (countGroup && innerGroup) {
        const count = Number(spec.slice(countGroup.innerStart, countGroup.innerEnd).trim());
        const inner = parseColSpec(spec.slice(innerGroup.innerStart, innerGroup.innerEnd));
        const times = Number.isFinite(count) && count > 0 ? Math.min(Math.floor(count), 64) : 1;
        for (let k = 0; k < times; k++) columns.push(...inner.columns);
        for (const reason of inner.reasons) reasons.push(reason);
        i = innerGroup.end;
      } else {
        i++;
      }
      continue;
    }
    if (ch === 'X') {
      reasons.push('colspec: X (tabularx) column');
      columns.push({ align: 'l' });
      i++;
      continue;
    }
    if (ch === 'S' || ch === 'd' || ch === 'D') {
      reasons.push(`colspec: ${ch} (siunitx/dcolumn) column`);
      columns.push({ align: 'c' });
      let j = skipInlineSpaces(spec, i + 1, limit);
      if (ch === 'S') {
        if (spec[j] === '[') { const opt = readDelimitedGroup(spec, j, limit, '[', ']'); if (opt) j = skipInlineSpaces(spec, opt.end, limit); }
      } else {
        for (let k = 0; k < 3; k++) {
          const g = readDelimitedGroup(spec, j, limit, '{', '}');
          if (!g) break;
          j = skipInlineSpaces(spec, g.end, limit);
        }
      }
      i = j > i ? j : i + 1;
      continue;
    }
    if (ch === '\\') {
      const cmd = readCommand(spec, i);
      reasons.push(`colspec: unsupported command \\${cmd.name || '?'}`);
      i = Math.max(cmd.end, i + 1);
      continue;
    }
    reasons.push(`colspec: unsupported token '${ch}'`);
    i++;
  }
  return { columns, reasons };
}

/* ============================================================
 * Header/caption display decoding
 * ============================================================ */

const HEADER_FORMAT_COMMANDS = new Set([
  'textbf', 'underline', 'emph', 'textit', 'texttt', 'textrm', 'mathrm', 'mathbf',
  'mathit', 'mathsf', 'mathtt', 'text', 'textsc', 'textsf', 'textnormal', 'operatorname',
  'mbox', 'textup', 'textsl', 'textmd', 'textnormal', 'ensuremath',
]);

const HEADER_SYMBOLS: Record<string, string> = {
  uparrow: '↑',
  downarrow: '↓',
  Uparrow: '⇑',
  Downarrow: '⇓',
  pm: '±',
  mp: '∓',
  times: '×',
  cdot: '·',
  leq: '≤',
  le: '≤',
  geq: '≥',
  ge: '≥',
  neq: '≠',
  approx: '≈',
  sim: '∼',
  to: '→',
  rightarrow: '→',
  leftarrow: '←',
  Rightarrow: '⇒',
  mu: 'μ',
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  lambda: 'λ',
  xi: 'ξ',
  pi: 'π',
  rho: 'ρ',
  sigma: 'σ',
  tau: 'τ',
  phi: 'φ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  Gamma: 'Γ',
  Delta: 'Δ',
  Theta: 'Θ',
  Lambda: 'Λ',
  Sigma: 'Σ',
  Phi: 'Φ',
  Psi: 'Ψ',
  Omega: 'Ω',
  quad: ' ',
  qquad: '  ',
  ldots: '…',
  dots: '…',
  cdots: '⋯',
  percent: '%',
};

/** Best-effort display decoding for read-only header/caption text (math, arrows, formatting). */
function decodeHeaderDisplay(raw: string): string {
  let out = '';
  let i = 0;
  const len = raw.length;
  let guard = 0;
  while (i < len && guard < 20000) {
    guard++;
    const ch = raw[i];
    if (ch === '\\') {
      const cmd = readCommand(raw, i);
      if (cmd.single) {
        const c = cmd.name;
        if (c === '%' || c === '&' || c === '_' || c === '#' || c === '$' || c === '{' || c === '}') out += c;
        else if (c === ' ' || c === ',' || c === ';' || c === ':' || c === '\\') out += ' ';
        else if (c === '~') out += '~';
        else if (c === '^') out += '^';
        i = cmd.end;
        continue;
      }
      const name = cmd.name;
      if (name === 'textbackslash') {
        const group = readDelimitedGroup(raw, skipInlineSpaces(raw, cmd.end, len), len, '{', '}');
        out += '\\';
        i = group ? group.end : cmd.end;
        continue;
      }
      if (name === 'textasciitilde') {
        const group = readDelimitedGroup(raw, skipInlineSpaces(raw, cmd.end, len), len, '{', '}');
        out += '~';
        i = group ? group.end : cmd.end;
        continue;
      }
      if (name === 'textasciicircum') {
        const group = readDelimitedGroup(raw, skipInlineSpaces(raw, cmd.end, len), len, '{', '}');
        out += '^';
        i = group ? group.end : cmd.end;
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(HEADER_SYMBOLS, name)) {
        out += HEADER_SYMBOLS[name];
        i = cmd.end;
        continue;
      }
      let j = skipInlineSpaces(raw, cmd.end, len);
      if (HEADER_FORMAT_COMMANDS.has(name)) {
        if (raw[j] === '[') {
          const opt = readDelimitedGroup(raw, j, len, '[', ']');
          if (opt) j = skipInlineSpaces(raw, opt.end, len);
        }
        const group = readDelimitedGroup(raw, j, len, '{', '}');
        if (group) {
          out += decodeHeaderDisplay(raw.slice(group.innerStart, group.innerEnd));
          i = group.end;
          continue;
        }
        i = cmd.end;
        continue;
      }
      // Tolerant fallback for other commands: skip optional args and decode brace groups.
      let k = j;
      if (raw[k] === '[') {
        const opt = readDelimitedGroup(raw, k, len, '[', ']');
        if (opt) k = skipInlineSpaces(raw, opt.end, len);
      }
      let consumed = false;
      while (raw[k] === '{') {
        const group = readDelimitedGroup(raw, k, len, '{', '}');
        if (!group) break;
        out += decodeHeaderDisplay(raw.slice(group.innerStart, group.innerEnd));
        k = skipInlineSpaces(raw, group.end, len);
        consumed = true;
      }
      i = consumed ? k : cmd.end;
      continue;
    }
    if (ch === '$') { i++; continue; }
    if (ch === '{' || ch === '}') { i++; continue; }
    if (ch === '~') { out += ' '; i++; continue; }
    out += ch;
    i++;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/* ============================================================
 * Float metadata (caption / label) fallback extraction
 * ============================================================ */

function extractLabelRaw(content: string, from: number, to: number): string | undefined {
  let i = from;
  while (i < to) {
    const ch = content[i];
    if (ch === '%') { i = skipComment(content, i, to); continue; }
    if (ch === '\\') {
      const cmd = readCommand(content, i);
      if (cmd.name === 'label') {
        const group = readGroupAfterCommand(content, cmd.end, to);
        if (group) return content.slice(group.innerStart, group.innerEnd).trim();
      }
      i = cmd.end;
      continue;
    }
    i++;
  }
  return undefined;
}

function extractCaptionRaw(content: string, from: number, to: number): string | undefined {
  let i = from;
  while (i < to) {
    const ch = content[i];
    if (ch === '%') { i = skipComment(content, i, to); continue; }
    if (ch === '\\') {
      const cmd = readCommand(content, i);
      if (cmd.name === 'caption') {
        let j = skipSpacesAndComments(content, cmd.end, to);
        if (content[j] === '[') {
          const opt = readDelimitedGroup(content, j, to, '[', ']');
          if (opt) j = skipSpacesAndComments(content, opt.end, to);
        }
        const group = readDelimitedGroup(content, j, to, '{', '}');
        if (group) return content.slice(group.innerStart, group.innerEnd);
      }
      i = cmd.end;
      continue;
    }
    i++;
  }
  return undefined;
}

function normalizeLabelRef(label: SourceTableObjectRef['label']): string | undefined {
  if (!label) return undefined;
  if (typeof label === 'string') {
    const trimmed = label.trim();
    return trimmed || undefined;
  }
  const name = typeof label.name === 'string' ? label.name.trim() : '';
  return name || undefined;
}

function normalizeCaptionRef(object: SourceTableObjectRef): string | undefined {
  const fromParsed = (caption: ParsedCaption): string | undefined => {
    const plain = typeof caption.plain === 'string' ? caption.plain.trim() : '';
    if (plain) return plain;
    const text = typeof caption.text === 'string' ? caption.text : '';
    return text.trim() ? decodeHeaderDisplay(text) : undefined;
  };
  if (object.caption && typeof object.caption === 'object') {
    const value = fromParsed(object.caption);
    if (value) return value;
  } else if (typeof object.caption === 'string' && object.caption.trim()) {
    return decodeHeaderDisplay(object.caption);
  }
  const captionText = typeof object.captionText === 'string' ? object.captionText.trim() : '';
  if (captionText) return captionText;
  const captionRaw = typeof object.captionRaw === 'string' ? object.captionRaw.trim() : '';
  if (captionRaw) return decodeHeaderDisplay(captionRaw);
  return undefined;
}

/* ============================================================
 * Source range builder
 * ============================================================ */

function buildLineStarts(content: string): number[] {
  const starts = [0];
  for (let i = 0; i < content.length; i++) {
    if (content[i] === '\n') starts.push(i + 1);
  }
  return starts;
}

function lineIndexAt(lineStarts: number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function makeRange(file: string, lineStarts: number[], start: number, end: number): SourceRange {
  const safeStart = Math.max(0, Math.min(start, end));
  const safeEnd = Math.max(safeStart, end);
  const startLineIdx = lineIndexAt(lineStarts, safeStart);
  const endLineIdx = lineIndexAt(lineStarts, safeEnd);
  return {
    file,
    start: safeStart,
    end: safeEnd,
    startLine: startLineIdx + 1,
    startColumn: safeStart - lineStarts[startLineIdx] + 1,
    endLine: endLineIdx + 1,
    endColumn: safeEnd - lineStarts[endLineIdx] + 1,
  };
}

/* ============================================================
 * Cell content analysis
 * ============================================================ */

interface ManagedWrapperInfo {
  inner: string;
  bold: boolean;
  underline: boolean;
  error?: string;
}

/** Unwrap whole-cell managed \textbf / \underline chains (either nesting order). */
function unwrapManagedWrappers(rawTrimmed: string): ManagedWrapperInfo {
  let current = rawTrimmed;
  let bold = false;
  let underline = false;
  for (let guard = 0; guard < 12; guard++) {
    if (!current.startsWith('\\')) break;
    const cmd = readCommand(current, 0);
    if (cmd.single) break;
    if (cmd.name !== 'textbf' && cmd.name !== 'underline') break;
    const group = readDelimitedGroup(current, skipInlineSpaces(current, cmd.end, current.length), current.length, '{', '}');
    if (!group) return { inner: current, bold, underline, error: `unbalanced \\${cmd.name} wrapper` };
    if (group.end !== current.length) {
      return { inner: current, bold, underline, error: `partial \\${cmd.name} wrapper` };
    }
    if (cmd.name === 'textbf') bold = true;
    else underline = true;
    current = current.slice(group.innerStart, group.innerEnd).trim();
  }
  return { inner: current, bold, underline };
}

const DATA_STRUCTURAL_COMMANDS: Record<string, string> = {
  multicolumn: 'multicolumn (multi-column cell)',
  multirow: 'multirow (multi-row cell)',
  makecell: 'cell macro \\makecell (multi-line)',
  shortstack: 'cell macro \\shortstack (multi-line)',
  cellcolor: 'cell color (\\cellcolor)',
  rowcolor: 'row color (\\rowcolor)',
  color: 'cell color (\\color)',
  textcolor: 'cell color (\\textcolor)',
  rotatebox: 'rotated cell (\\rotatebox)',
  resizebox: 'resized cell (\\resizebox)',
  scalebox: 'scaled cell (\\scalebox)',
  parbox: 'paragraph box cell (\\parbox)',
  substack: 'multi-line cell macro \\substack)',
  begin: 'nested environment in cell',
  end: 'nested environment in cell',
  cline: 'rule command \\cline inside cell',
  cmidrule: 'rule command \\cmidrule inside cell',
  addlinespace: 'rule command \\addlinespace inside cell',
  specialrule: 'rule command \\specialrule inside cell',
  noalign: 'rule command \\noalign inside cell',
  hhline: 'rule command \\hhline inside cell',
};

interface AnalyzedDataCell {
  value: string;
  kind: SourceTableCellKind;
  bold: boolean;
  underline: boolean;
  renderError?: string;
  reasons: string[];
}

function analyzeDataCellRaw(raw: string, hasComment: boolean): AnalyzedDataCell {
  const rawTrimmed = raw.trim();
  if (rawTrimmed === '') return { value: '', kind: 'empty', bold: false, underline: false, reasons: [] };
  const early: string[] = [];
  if (/\r|\n/.test(raw)) early.push('multi-line cell');
  if (hasComment) early.push('comment inside cell');
  if (early.length > 0) {
    return { value: rawTrimmed, kind: 'unsupported', bold: false, underline: false, renderError: early.join('; '), reasons: early };
  }
  const wrapped = unwrapManagedWrappers(rawTrimmed);
  if (wrapped.error) {
    return { value: wrapped.inner, kind: 'unsupported', bold: wrapped.bold, underline: wrapped.underline, renderError: wrapped.error, reasons: [wrapped.error] };
  }
  const current = wrapped.inner;
  if (current === '') return { value: '', kind: 'empty', bold: wrapped.bold, underline: wrapped.underline, reasons: [] };
  let out = '';
  let i = 0;
  let error: string | undefined;
  let reason: string | undefined;
  while (i < current.length) {
    const ch = current[i];
    if (ch === '\\') {
      const cmd = readCommand(current, i);
      if (cmd.single) {
        const c = cmd.name;
        if (c === '%' || c === '&' || c === '_' || c === '#' || c === '$' || c === '{' || c === '}') {
          out += c;
          i = cmd.end;
          continue;
        }
        if (c === ' ') { out += ' '; i = cmd.end; continue; }
        if (c === '~' || c === '^') { out += c; i = cmd.end; continue; }
        error = `unsupported command \\${c}`;
        reason = error;
        break;
      }
      const name = cmd.name;
      if (name === 'textbackslash' || name === 'textasciitilde' || name === 'textasciicircum') {
        const group = readDelimitedGroup(current, skipInlineSpaces(current, cmd.end, current.length), current.length, '{', '}');
        if (group && current.slice(group.innerStart, group.innerEnd).trim() === '') {
          out += name === 'textbackslash' ? '\\' : name === 'textasciitilde' ? '~' : '^';
          i = group.end;
          continue;
        }
        error = `malformed \\${name}{} escape`;
        reason = error;
        break;
      }
      if (Object.prototype.hasOwnProperty.call(DATA_STRUCTURAL_COMMANDS, name)) {
        reason = DATA_STRUCTURAL_COMMANDS[name];
        error = `unsupported command \\${name}`;
        break;
      }
      error = `unsupported command \\${name}`;
      reason = error;
      break;
    }
    if (ch === '{' || ch === '}' || ch === '$' || ch === '#' || ch === '%' || ch === '~' || ch === '^' || ch === '&') {
      error = `unescaped special character '${ch}'`;
      reason = error;
      break;
    }
    out += ch;
    i++;
  }
  if (error) {
    const detail = reason ?? error;
    return { value: current.trim(), kind: 'unsupported', bold: wrapped.bold, underline: wrapped.underline, renderError: error, reasons: detail === error ? [error] : [detail, error] };
  }
  const value = out.trim();
  if (value === '') return { value: '', kind: 'empty', bold: wrapped.bold, underline: wrapped.underline, reasons: [] };
  const kind: SourceTableCellKind = parseSourceTableNumber(value) !== null ? 'number' : 'text';
  return { value, kind, bold: wrapped.bold, underline: wrapped.underline, reasons: [] };
}

const STRUCTURAL_HEADER_COMMANDS: Record<string, string> = {
  multicolumn: 'multicolumn (multi-column cell)',
  multirow: 'multirow (multi-row cell)',
  makecell: 'cell macro \\makecell (multi-line)',
  shortstack: 'cell macro \\shortstack (multi-line)',
  cellcolor: 'cell color (\\cellcolor)',
  rowcolor: 'row color (\\rowcolor)',
  color: 'header color (\\color)',
  textcolor: 'header color (\\textcolor)',
  rotatebox: 'rotated header cell (\\rotatebox)',
  resizebox: 'resized header cell (\\resizebox)',
  scalebox: 'scaled header cell (\\scalebox)',
  parbox: 'paragraph box header cell (\\parbox)',
  substack: 'multi-line header macro \\substack',
  begin: 'nested environment in header cell',
  end: 'nested environment in header cell',
  cline: 'rule command \\cline inside header cell',
  cmidrule: 'rule command \\cmidrule inside header cell',
  hhline: 'rule command \\hhline inside header cell',
  addlinespace: 'rule command \\addlinespace inside header cell',
  specialrule: 'rule command \\specialrule inside header cell',
  noalign: 'rule command \\noalign inside header cell',
};

function findStructuralHeaderCommand(raw: string): string | null {
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '\\') {
      const cmd = readCommand(raw, i);
      if (cmd.single) {
        if (cmd.name === '\\') return 'line break in header cell';
        i = cmd.end;
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(STRUCTURAL_HEADER_COMMANDS, cmd.name)) {
        return STRUCTURAL_HEADER_COMMANDS[cmd.name];
      }
      i = cmd.end;
      continue;
    }
    i++;
  }
  return null;
}

interface AnalyzedHeaderCell {
  value: string;
  kind: SourceTableCellKind;
  bold: boolean;
  underline: boolean;
  renderError?: string;
  reasons: string[];
}

function analyzeHeaderCellRaw(raw: string, hasComment: boolean): AnalyzedHeaderCell {
  const rawTrimmed = raw.trim();
  if (rawTrimmed === '') return { value: '', kind: 'empty', bold: false, underline: false, reasons: [] };
  const reasons: string[] = [];
  if (/\r|\n/.test(raw)) reasons.push('multi-line header cell');
  if (hasComment) reasons.push('comment inside header cell');
  const structural = findStructuralHeaderCommand(rawTrimmed);
  if (structural) reasons.push(structural);
  const wrapped = unwrapManagedWrappers(rawTrimmed);
  if (wrapped.error) reasons.push(wrapped.error);
  const complex = reasons.length > 0 || !!wrapped.error;
  if (complex) {
    return {
      value: rawTrimmed,
      kind: 'unsupported',
      bold: wrapped.error ? false : wrapped.bold,
      underline: wrapped.error ? false : wrapped.underline,
      renderError: reasons[0] ?? 'complex header cell',
      reasons,
    };
  }
  const inner = wrapped.bold || wrapped.underline ? wrapped.inner : rawTrimmed;
  const decoded = decodeHeaderDisplay(inner);
  return {
    value: decoded,
    kind: 'text',
    bold: wrapped.bold,
    underline: wrapped.underline,
    reasons: [],
  };
}

interface TabularHeaderInfo {
  colSpec: string;
  colSpecStart: number;
  colSpecEnd: number;
  bodyStart: number;
  reasons: string[];
}

/**
 * Read optional arguments and the mandatory column specification of a tabular env.
 * `tabular*`, `tabularx` and `tabulary` take a width argument before the column spec.
 */
function readTabularHeader(content: string, tab: TabularEnvInfo): TabularHeaderInfo {
  const reasons: string[] = [];
  const limit = tab.endCommandStart;
  let j = skipSpacesAndComments(content, tab.afterBegin, limit);
  while (j < limit && content[j] === '[') {
    const group = readDelimitedGroup(content, j, limit, '[', ']');
    if (!group) break;
    j = skipSpacesAndComments(content, group.end, limit);
  }
  const wide = tab.name === 'tabular*' || tab.name === 'tabularx' || tab.name === 'tabulary';
  let specGroup: GroupToken | null = null;
  if (wide) {
    const widthGroup = readDelimitedGroup(content, j, limit, '{', '}');
    if (widthGroup) {
      j = skipSpacesAndComments(content, widthGroup.end, limit);
      specGroup = readDelimitedGroup(content, j, limit, '{', '}');
    }
  } else {
    specGroup = readDelimitedGroup(content, j, limit, '{', '}');
  }
  if (!specGroup) {
    reasons.push('missing column specification');
    return {
      colSpec: '',
      colSpecStart: tab.afterBegin,
      colSpecEnd: tab.afterBegin,
      bodyStart: tab.afterBegin,
      reasons,
    };
  }
  const trimmed = trimSpan(content, specGroup.innerStart, specGroup.innerEnd);
  const bodyStart = skipSpacesAndComments(content, specGroup.end, limit);
  return {
    colSpec: content.slice(trimmed.start, trimmed.end),
    colSpecStart: trimmed.start,
    colSpecEnd: trimmed.end,
    bodyStart,
    reasons,
  };
}

/* ============================================================
 * Tabular body scanning
 * ============================================================ */

interface RawCell {
  start: number;
  end: number;
  raw: string;
  hasComment: boolean;
}

interface RawRow {
  rangeStart: number;
  rangeEnd: number;
  cells: RawCell[];
  terminated: boolean;
}

type RuleKind = 'toprule' | 'midrule' | 'bottomrule' | 'hline' | 'other';

interface RuleToken {
  name: string;
  kind: RuleKind;
  start: number;
  end: number;
  rowsBefore: number;
}

interface TabularBodyScan {
  rows: RawRow[];
  rules: RuleToken[];
  problems: string[];
}

interface RuleRead {
  token: { name: string; kind: RuleKind; start: number; end: number };
  end: number;
  problems: string[];
}

function readRuleCommand(content: string, i: number, limit: number): RuleRead | null {
  const cmd = readCommand(content, i);
  if (cmd.single) return null;
  const name = cmd.name;
  const problems: string[] = [];
  if (name === 'toprule' || name === 'midrule' || name === 'bottomrule') {
    let j = skipInlineSpaces(content, cmd.end, limit);
    if (content[j] === '[') {
      const group = readDelimitedGroup(content, j, limit, '[', ']');
      if (group) j = group.end;
      else problems.push(`unbalanced optional argument after \\${name}`);
    }
    return { token: { name, kind: name, start: i, end: j }, end: j, problems };
  }
  if (name === 'hline') {
    return { token: { name, kind: 'hline', start: i, end: cmd.end }, end: cmd.end, problems };
  }
  const other = new Set(['cline', 'cmidrule', 'addlinespace', 'specialrule', 'morecmidrules', 'noalign']);
  if (!other.has(name)) return null;
  let j = cmd.end;
  const consume = (open: '{' | '[' | '(', close: '}' | ']' | ')', required: boolean): boolean => {
    const k = skipInlineSpaces(content, j, limit);
    if (k < limit && content[k] === open) {
      const group = readDelimitedGroup(content, k, limit, open, close);
      if (group) { j = group.end; return true; }
      problems.push(`unbalanced argument after \\${name}`);
      j = k + 1;
      return false;
    }
    if (required) problems.push(`missing argument after \\${name}`);
    return false;
  };
  if (name === 'cline') consume('{', '}', true);
  else if (name === 'cmidrule') {
    consume('[', ']', false);
    consume('(', ')', false);
    consume('{', '}', true);
  } else if (name === 'addlinespace') consume('[', ']', false);
  else if (name === 'specialrule') { consume('{', '}', true); consume('{', '}', true); consume('{', '}', true); }
  else if (name === 'noalign') consume('{', '}', true);
  return { token: { name, kind: 'other', start: i, end: j }, end: j, problems };
}

function readRowTerminator(content: string, i: number, limit: number): { end: number; problems: string[] } {
  let j = i + 2;
  if (content[j] === '*') j++;
  let k = j;
  while (k < limit && (content[k] === ' ' || content[k] === '\t')) k++;
  if (k < limit && content[k] === '[') {
    const group = readDelimitedGroup(content, k, limit, '[', ']');
    if (group) return { end: group.end, problems: [] };
    return { end: j, problems: ['unbalanced optional spacing after row terminator'] };
  }
  return { end: j, problems: [] };
}

function trimRightWhitespace(content: string, start: number, end: number): number {
  let e = end;
  while (e > start && isWhitespaceChar(content[e - 1])) e--;
  return e;
}

function scanTabularBody(content: string, bodyStart: number, bodyEnd: number): TabularBodyScan {
  const rows: RawRow[] = [];
  const rules: RuleToken[] = [];
  const problems: string[] = [];
  let i = bodyStart;
  while (i < bodyEnd) {
    // Between rows: skip whitespace and comments.
    i = skipSpacesAndComments(content, i, bodyEnd);
    if (i >= bodyEnd) break;
    if (content[i] === '\\') {
      const cmd = readCommand(content, i);
      if (cmd.name === '\\') {
        const term = readRowTerminator(content, i, bodyEnd);
        problems.push(...term.problems);
        problems.push('empty row (stray row terminator)');
        i = term.end;
        continue;
      }
      const rule = readRuleCommand(content, i, bodyEnd);
      if (rule) {
        problems.push(...rule.problems);
        rules.push({ ...rule.token, rowsBefore: rows.length });
        i = rule.end;
        continue;
      }
    }
    // Start of a row (any non-whitespace content, including commands like \multicolumn).
    let cellStart = i;
    let cellHasComment = false;
    const rawCells: RawCell[] = [];
    let rowTerminated = false;
    let rowEnd = -1;
    let pendingRule: { name: string; kind: RuleKind; start: number; end: number; problems: string[] } | null = null;
    let braceDepth = 0;
    const envStack: string[] = [];
    while (i < bodyEnd) {
      const ch = content[i];
      if (ch === '%') {
        cellHasComment = true;
        i = skipComment(content, i, bodyEnd);
        continue;
      }
      if (ch === '\\') {
        const cmd = readCommand(content, i);
        if (cmd.name === '\\' && braceDepth === 0 && envStack.length === 0) {
          rawCells.push({ start: cellStart, end: i, raw: content.slice(cellStart, i), hasComment: cellHasComment });
          const term = readRowTerminator(content, i, bodyEnd);
          problems.push(...term.problems);
          rowTerminated = true;
          rowEnd = term.end;
          i = term.end;
          break;
        }
        if (cmd.name === 'begin' || cmd.name === 'end') {
          const group = readGroupAfterCommand(content, cmd.end, bodyEnd);
          if (group) {
            const name = content.slice(group.innerStart, group.innerEnd).trim();
            if (cmd.name === 'begin') {
              envStack.push(name);
            } else if (envStack.length > 0) {
              if (envStack[envStack.length - 1] === name) envStack.pop();
              else {
                const at = envStack.lastIndexOf(name);
                if (at >= 0) envStack.length = at;
                else envStack.pop();
              }
            } else {
              problems.push(`unbalanced \\end{${name}} inside table body`);
            }
            i = group.end;
            continue;
          }
          i = cmd.end;
          continue;
        }
        if (cmd.name === '\\') { i = cmd.end; continue; }
        if (braceDepth === 0 && envStack.length === 0) {
          const rule = readRuleCommand(content, i, bodyEnd);
          if (rule) {
            const trimmedEnd = trimRightWhitespace(content, cellStart, i);
            rawCells.push({ start: cellStart, end: trimmedEnd, raw: content.slice(cellStart, trimmedEnd), hasComment: cellHasComment });
            rowEnd = trimmedEnd;
            rowTerminated = false;
            pendingRule = { ...rule.token, problems: rule.problems };
            i = rule.end;
            break;
          }
        }
        i = cmd.end;
        continue;
      }
      if (ch === '{') { braceDepth++; i++; continue; }
      if (ch === '}') {
        if (braceDepth > 0) braceDepth--;
        else problems.push('unbalanced closing brace in table body');
        i++;
        continue;
      }
      if (ch === '&' && braceDepth === 0 && envStack.length === 0) {
        rawCells.push({ start: cellStart, end: i, raw: content.slice(cellStart, i), hasComment: cellHasComment });
        cellHasComment = false;
        cellStart = i + 1;
        i++;
        continue;
      }
      i++;
    }
    if (envStack.length > 0) problems.push('unclosed environment inside a table row');
    if (braceDepth > 0) problems.push('unbalanced braces inside a table row');
    if (!rowTerminated && !pendingRule) {
      // Row ended at the end of the tabular body without a \\ terminator.
      if (rawCells.length === 0 && cellStart >= bodyEnd) {
        break;
      }
      const trimmedEnd = trimRightWhitespace(content, cellStart, bodyEnd);
      rawCells.push({ start: cellStart, end: trimmedEnd, raw: content.slice(cellStart, trimmedEnd), hasComment: cellHasComment });
      rowEnd = trimmedEnd;
      // Keep this conservative (aligned with the paper-object parser): rows must be
      // explicitly terminated by \\ to stay in the lossless editable subset.
      problems.push('row without \\\\ terminator');
    }
    if (rawCells.length > 0) {
      rows.push({ rangeStart: rawCells[0].start, rangeEnd: rowEnd, cells: rawCells, terminated: rowTerminated });
    }
    if (pendingRule) {
      problems.push(...pendingRule.problems);
      problems.push(`row is not terminated by \\\\ before \\${pendingRule.name}`);
      rules.push({ name: pendingRule.name, kind: pendingRule.kind, start: pendingRule.start, end: pendingRule.end, rowsBefore: rows.length });
    }
  }
  return { rows, rules, problems };
}

/* ============================================================
 * Direction helpers
 * ============================================================ */

function headerArrowHints(rawHeaderTexts: string[]): { up: boolean; down: boolean } {
  let up = false;
  let down = false;
  for (const text of rawHeaderTexts) {
    if (/\\uparrow|↑/.test(text)) up = true;
    if (/\\downarrow|↓/.test(text)) down = true;
  }
  return { up, down };
}

export function columnHasNumericValues(model: SourceTableModel, columnIndex: number): boolean {
  return model.rows.some(
    (row) =>
      row.kind === 'data' &&
      row.cells.some((cell) => cell.col === columnIndex && parseSourceTableNumber(cell.value) !== null),
  );
}

export function getEffectiveColumnDirection(
  column: SourceTableColumn,
  directions?: SourceTableDirections,
): SourceTableDirection {
  const override = directions?.[column.index];
  if (override === 'max' || override === 'min' || override === 'none') return override;
  return column.direction;
}

/* ----------------------------- Metric-name heuristics (V0.4) ----------------------------- */

/** Whole-token keywords that reliably mean higher-is-better (matched after normalization). */
const HIGHER_IS_BETTER_TOKENS = new Set([
  'accuracy', 'acc', 'miou', 'iou', 'oa', 'aa', 'f1', 'precision', 'recall',
  'auc', 'auroc', 'map', 'ap', 'bleu', 'rouge', 'meteor', 'cider', 'psnr', 'ssim', 'dice',
  'throughput', 'fps', 'hz', 'ghz', 'speedup', 'score', 'scores', 'reward', 'success',
  'coverage', 'ndcg', 'mrr', 'r2', 'hit', 'hits',
]);

/** Whole-token keywords that reliably mean lower-is-better. */
const LOWER_IS_BETTER_TOKENS = new Set([
  'params', 'param', 'parameter', 'parameters', 'size',
  'flops', 'gflops', 'tflops', 'mflops', 'macs', 'gmacs', 'tmacs',
  'memory', 'mem', 'vram', 'latency', 'time', 'runtime', 'timing', 'hours',
  'cost', 'error', 'errors', 'loss', 'losses', 'rmse', 'mae', 'mse', 'perplexity',
  'wer', 'cer', 'fid', 'lpips', 'bandwidth', 'energy', 'overhead', 'mbps', 'gbps', 'kbps',
]);

/**
 * Multi-word metric names (already normalized to lowercase space-separated tokens).
 * The longest matching phrase wins; shorter phrases such as 'top 1' are only used when no
 * more specific phrase (e.g. 'top 1 error') matches.
 */
const METRIC_DIRECTION_PHRASES: { phrase: string; direction: 'max' | 'min' }[] = [
  { phrase: 'top 1 error', direction: 'min' },
  { phrase: 'top 5 error', direction: 'min' },
  { phrase: 'number of parameters', direction: 'min' },
  { phrase: 'frames per second', direction: 'max' },
  { phrase: 'power consumption', direction: 'min' },
  { phrase: 'wall clock time', direction: 'min' },
  { phrase: 'parameter count', direction: 'min' },
  { phrase: 'parameters count', direction: 'min' },
  { phrase: 'param count', direction: 'min' },
  { phrase: 'params count', direction: 'min' },
  { phrase: 'inference latency', direction: 'min' },
  { phrase: 'inference time', direction: 'min' },
  { phrase: 'training time', direction: 'min' },
  { phrase: 'test time', direction: 'min' },
  { phrase: 'compute time', direction: 'min' },
  { phrase: 'wall time', direction: 'min' },
  { phrase: 'model size', direction: 'min' },
  { phrase: 'model parameters', direction: 'min' },
  { phrase: 'parameter size', direction: 'min' },
  { phrase: 'memory usage', direction: 'min' },
  { phrase: 'memory footprint', direction: 'min' },
  { phrase: 'gpu memory', direction: 'min' },
  { phrase: 'peak memory', direction: 'min' },
  { phrase: 'error rate', direction: 'min' },
  { phrase: 'gpu hours', direction: 'min' },
  { phrase: 'training hours', direction: 'min' },
  { phrase: 'inference cost', direction: 'min' },
  { phrase: 'energy consumption', direction: 'min' },
  { phrase: 'top 1 accuracy', direction: 'max' },
  { phrase: 'top 5 accuracy', direction: 'max' },
  { phrase: 'top 1 acc', direction: 'max' },
  { phrase: 'top 5 acc', direction: 'max' },
  { phrase: 'success rate', direction: 'max' },
  { phrase: 'frame rate', direction: 'max' },
  { phrase: 'frames second', direction: 'max' },
  { phrase: 'hit rate', direction: 'max' },
  { phrase: 'top 1', direction: 'max' },
  { phrase: 'top 5', direction: 'max' },
];

/**
 * Normalize a metric header for keyword matching: strip LaTeX/markup, arrows, percent/units
 * punctuation, split compounds (Top-1/Top1, BLEU-4, mAP@50) and lowercase.
 */
function normalizeMetricHeader(header: string): { text: string; tokens: string[] } {
  let s = String(header ?? '');
  // Drop LaTeX formatting wrappers but keep their content: \textbf{Params} -> {Params}.
  s = s.replace(/\\(?:text|mathrm|mathbf|mathit|textbf|textit|emph|operatorname|mathsf|mathtt|textsf|textrm|mbox|ensuremath|textnormal|textup|textsc|textsl|textmd)\s*/g, ' ');
  // Drop remaining commands (\uparrow, \mu, ...) and escaped specials (\%, \#, ...).
  s = s.replace(/\\[a-zA-Z]+\*?/g, ' ');
  s = s.replace(/\\[%&#_${}]/g, ' ');
  s = s.replace(/\\/g, ' ');
  s = s.replace(/[{}$^_~|]/g, ' ');
  s = s.replace(/[↑↓⇑⇓→←↔↗↘]/g, ' ');
  s = s.replace(/²/g, '2').replace(/³/g, '3');
  s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  s = s.toLowerCase();
  s = s.replace(/\btop\s*[-_]?\s*([1-9])\b/g, 'top $1');
  s = s.replace(/\b(map|ap|bleu|ndcg|acc|hit)(\d+)\b/g, '$1 $2');
  s = s.replace(/\brouge\s*[-_]?\s*([a-z0-9])\b/g, 'rouge $1');
  s = s.replace(/[^a-z0-9]+/g, ' ').trim();
  return { text: s, tokens: s ? s.split(/\s+/) : [] };
}

function containsTokenPhrase(tokens: string[], phraseTokens: string[]): boolean {
  if (phraseTokens.length === 0 || phraseTokens.length > tokens.length) return false;
  for (let i = 0; i + phraseTokens.length <= tokens.length; i += 1) {
    let matched = true;
    for (let j = 0; j < phraseTokens.length; j += 1) {
      if (tokens[i + j] !== phraseTokens[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

/**
 * Classify a metric header name alone into a higher/lower-is-better suggestion.
 * Whole tokens/phrases are matched, so 'hyperparameters' / 'timestamp' stay unknown while
 * 'params', 'parameter', 'Parameters (M)', 'Training Time (s)' and 'Parameters ↑' classify
 * (arrow symbols are ignored here; arrow precedence is applied by the table parser).
 */
export function classifyMetricHeader(header: string): MetricDirectionClassification {
  const { tokens } = normalizeMetricHeader(header);
  if (tokens.length === 0) return { direction: null, reason: 'empty metric header' };
  let longestPhrases: { phrase: string; direction: 'max' | 'min' }[] = [];
  let longestLength = 0;
  for (const entry of METRIC_DIRECTION_PHRASES) {
    const phraseTokens = entry.phrase.split(' ');
    if (!containsTokenPhrase(tokens, phraseTokens)) continue;
    if (phraseTokens.length > longestLength) {
      longestLength = phraseTokens.length;
      longestPhrases = [entry];
    } else if (phraseTokens.length === longestLength) {
      longestPhrases.push(entry);
    }
  }
  const signals: { direction: 'max' | 'min'; term: string }[] = longestPhrases.map((entry) => ({
    direction: entry.direction,
    term: entry.phrase,
  }));
  const seen = new Set<string>();
  for (const token of tokens) {
    if (seen.has(token)) continue;
    seen.add(token);
    if (HIGHER_IS_BETTER_TOKENS.has(token)) signals.push({ direction: 'max', term: token });
    else if (LOWER_IS_BETTER_TOKENS.has(token)) signals.push({ direction: 'min', term: token });
  }
  const higher = signals.find((signal) => signal.direction === 'max');
  const lower = signals.find((signal) => signal.direction === 'min');
  if (higher && lower) {
    // A generic 'score' suffix must not override a specific lower-is-better metric
    // (e.g. 'FID Score', 'LPIPS Score', 'Loss Score' => lower-is-better).
    const higherTerms = signals.filter((signal) => signal.direction === 'max').map((signal) => signal.term);
    const onlyGenericHigher = higherTerms.every((term) => term === 'score' || term === 'scores');
    if (onlyGenericHigher) {
      return {
        direction: 'min',
        matched: lower.term,
        reason: 'metric "' + lower.term + '" indicates lower-is-better',
      };
    }
    return {
      direction: null,
      matched: higher.term + ' / ' + lower.term,
      reason:
        'conflicting metric keywords (' +
        higher.term +
        ': higher-is-better vs ' +
        lower.term +
        ': lower-is-better)',
    };
  }
  const chosen = higher ?? lower;
  if (!chosen) return { direction: null, reason: 'unrecognized metric name' };
  return {
    direction: chosen.direction,
    matched: chosen.term,
    reason: 'metric "' + chosen.term + '" indicates ' + (chosen.direction === 'max' ? 'higher' : 'lower') + '-is-better',
  };
}

/** Convenience wrapper around classifyMetricHeader; null means unknown/conflicting. */
export function inferMetricDirection(header: string): 'max' | 'min' | null {
  return classifyMetricHeader(header).direction;
}

interface InferredColumnDirection {
  direction: SourceTableDirection;
  source: SourceTableDirectionSource;
  certain: boolean;
  basis: SourceTableDirectionBasis;
  reason: string;
}

function inferColumnDirection(numeric: boolean, rawHeaderTexts: string[], displayHeaderText?: string): InferredColumnDirection {
  const { up, down } = headerArrowHints(rawHeaderTexts);
  if (up && down) {
    if (numeric) {
      return {
        direction: 'max',
        source: 'default',
        certain: false,
        basis: 'default',
        reason: 'conflicting header arrows (↑ and ↓); defaulted to higher-is-better',
      };
    }
    return {
      direction: 'none',
      source: 'default',
      certain: true,
      basis: 'default',
      reason: 'conflicting header arrows; non-numeric column',
    };
  }
  if (up) {
    return { direction: 'max', source: 'inferred', certain: true, basis: 'arrow', reason: 'header arrow indicates higher-is-better' };
  }
  if (down) {
    return { direction: 'min', source: 'inferred', certain: true, basis: 'arrow', reason: 'header arrow indicates lower-is-better' };
  }
  if (!numeric) {
    return { direction: 'none', source: 'default', certain: true, basis: 'default', reason: 'non-numeric column; no direction needed' };
  }
  const header =
    displayHeaderText !== undefined && displayHeaderText !== ''
      ? displayHeaderText
      : rawHeaderTexts.map((raw) => decodeHeaderDisplay(raw)).join(' ').trim();
  const classified = classifyMetricHeader(header);
  if (classified.direction === 'max' || classified.direction === 'min') {
    return { direction: classified.direction, source: 'inferred', certain: true, basis: 'metric', reason: classified.reason };
  }
  const conflict = /conflicting/i.test(classified.reason);
  return {
    direction: 'max',
    source: 'default',
    certain: false,
    basis: 'default',
    reason: conflict ? classified.reason + '; defaulted to higher-is-better' : 'unrecognized metric header; defaulted to higher-is-better',
  };
}

/**
 * Return the unresolved uncertain numeric columns of a model (V0.4).
 * A column is reported when it contains numeric data, its direction is not certain
 * (`directionCertain === false`) and no valid explicit override is supplied in `directions`.
 * `required` is true for editable tables (a decision is needed before trial/apply) and false
 * for read-only tables (reported for tooling/audit only).
 */
export function getDirectionConfirmations(
  model: SourceTableModel,
  directions?: SourceTableDirections,
): SourceTableDirectionConfirmation[] {
  const required = model.editability === 'full';
  const out: SourceTableDirectionConfirmation[] = [];
  for (const column of model.columns) {
    if (column.directionCertain) continue;
    const override = directions?.[column.index];
    if (override === 'max' || override === 'min' || override === 'none') continue;
    if (!columnHasNumericValues(model, column.index)) continue;
    const proposed: SourceTableDirection = column.direction === 'min' ? 'min' : column.direction === 'none' ? 'none' : 'max';
    out.push({
      column: column.index,
      header: column.headerText,
      direction: proposed,
      proposed,
      certain: false,
      reason: column.directionReason,
      required,
      confirmed: false,
    });
  }
  return out;
}

/** Alias of getDirectionConfirmations (V0.4 AI tools consume this shape). */
export function uncertainDirectionColumns(
  model: SourceTableModel,
  directions?: SourceTableDirections,
): SourceTableDirectionConfirmation[] {
  return getDirectionConfirmations(model, directions);
}

/* ============================================================
 * parseSourceTable
 * ============================================================ */

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/**
 * Parse the table float described by `object` inside `content` into a SourceTableModel.
 * Returns null only when no table float / tabular environment can be located safely.
 * Complex tables still return a model with `editability: 'readonly'` and reasons.
 */
export function parseSourceTable(input: SourceTableParseInput): SourceTableModel | null {
  const { projectId, file, content } = input;
  const object = input.object as SourceTableObjectRef;
  if (!content || typeof content !== 'string') return null;
  const objRange = object.range ?? object.sourceRange;
  const objStart = objRange ? objRange.start : object.start;
  const objEnd = objRange ? objRange.end : object.end;
  const fallbackLabel = normalizeLabelRef(object.label);
  let float: FloatEnvInfo | null = null;
  if (typeof objStart === 'number' && typeof objEnd === 'number' && objEnd > objStart) {
    float = findFloatEnvInRange(content, objStart, objEnd);
    if (!float) float = findFloatEnvByOverlapOrLabel(content, objStart, objEnd, fallbackLabel);
  } else if (typeof objStart === 'number') {
    float = findFloatEnvByOverlapOrLabel(content, objStart, objStart, fallbackLabel);
  }
  if (!float) float = findFloatEnvByOverlapOrLabel(content, 0, 0, fallbackLabel);
  if (!float) return null;
  const { envName, envStart, envEnd, bodyStart: floatBodyStart, bodyEnd: floatBodyEnd } = float;

  const tab = findFirstTabular(content, floatBodyStart, floatBodyEnd);
  if (!tab) return null;
  if (tab.name !== 'tabular') {
    // Still parse body for a read-only preview; report the unsupported environment.
  }
  const header = readTabularHeader(content, tab);
  const bodyScan = scanTabularBody(content, header.bodyStart, tab.endCommandStart);

  const lineStarts = buildLineStarts(content);
  const range = (start: number, end: number): SourceRange => makeRange(file, lineStarts, start, end);

  const reasons: string[] = [];
  if (tab.name !== 'tabular') reasons.push(`unsupported table environment: ${tab.name}`);
  if (!isTopLevelRange(content, floatBodyStart, tab.envStart)) reasons.push('tabular is nested inside another construct');
  const secondTabular = findFirstTabular(content, tab.envEnd, floatBodyEnd);
  if (secondTabular) reasons.push('multiple tabular environments in one float');
  for (const problem of header.reasons) reasons.push(problem);

  // Rules classification and unsupported rule reasons.
  const ruleNames = new Set(bodyScan.rules.map((rule) => rule.name));
  const hasBooktabs = ruleNames.has('toprule') || ruleNames.has('midrule') || ruleNames.has('bottomrule');
  const hasHline = ruleNames.has('hline');
  const otherRules = [...ruleNames].filter((name) => !['toprule', 'midrule', 'bottomrule', 'hline'].includes(name));
  for (const name of otherRules) reasons.push(`unsupported rule command: \\${name}`);
  const rules: SourceTableRules =
    otherRules.length > 0 || (hasBooktabs && hasHline)
      ? 'mixed'
      : hasBooktabs
        ? 'booktabs'
        : hasHline
          ? 'hline'
          : 'none';
  for (const problem of bodyScan.problems) reasons.push(problem);

  // Header rows: rows before the first midrule (or first hline that has rows on both sides);
  // otherwise the first row.
  const rowsTotal = bodyScan.rows.length;
  const validRuleRowCount = (rule: RuleToken): boolean => rule.rowsBefore >= 1 && rule.rowsBefore < rowsTotal;
  const midrule = bodyScan.rules.find((rule) => rule.kind === 'midrule' && validRuleRowCount(rule));
  const hline = bodyScan.rules.find((rule) => rule.kind === 'hline' && validRuleRowCount(rule));
  const headerCount = midrule ? midrule.rowsBefore : hline ? hline.rowsBefore : rowsTotal > 0 ? 1 : 0;

  // Column specification.
  const parsedSpec = parseColSpec(header.colSpec);
  for (const reason of parsedSpec.reasons) reasons.push(reason);
  const maxCells = bodyScan.rows.reduce((max, row) => Math.max(max, row.cells.length), 0);
  let columnDefs: { align: SourceTableAlign }[] = parsedSpec.columns;
  if (columnDefs.length === 0) {
    if (maxCells > 0) {
      columnDefs = Array.from({ length: maxCells }, (_, index) => ({ align: (index === 0 ? 'l' : 'c') as SourceTableAlign }));
      if (!header.colSpec.trim()) reasons.push('missing column specification');
    } else if (!header.colSpec.trim()) {
      reasons.push('missing column specification');
    }
  }
  const columnCount = columnDefs.length;

  // Build rows/cells.
  interface DraftCell {
    row: number;
    col: number;
    start: number;
    end: number;
    raw: string;
    value: string;
    kind: SourceTableCellKind;
    bold: boolean;
    underline: boolean;
    renderError?: string;
    reasons: string[];
  }
  interface DraftRow {
    index: number;
    kind: SourceTableRowKind;
    start: number;
    end: number;
    cells: DraftCell[];
  }
  const draftRows: DraftRow[] = [];
  const rowReasons: string[] = [];
  const cellReasons: string[] = [];
  bodyScan.rows.forEach((rawRow, rowIndex) => {
    const kind: SourceTableRowKind = rowIndex < headerCount ? 'header' : 'data';
    const cells: DraftCell[] = rawRow.cells.map((rawCell, cellIndex) => {
      if (kind === 'header') {
        const analyzed = analyzeHeaderCellRaw(rawCell.raw, rawCell.hasComment);
        for (const reason of analyzed.reasons) cellReasons.push(reason);
        return {
          row: rowIndex,
          col: cellIndex,
          start: rawCell.start,
          end: rawCell.end,
          raw: rawCell.raw,
          value: analyzed.value,
          kind: analyzed.kind,
          bold: analyzed.bold,
          underline: analyzed.underline,
          renderError: analyzed.renderError,
          reasons: analyzed.reasons,
        };
      }
      const analyzed = analyzeDataCellRaw(rawCell.raw, rawCell.hasComment);
      for (const reason of analyzed.reasons) cellReasons.push(reason);
      return {
        row: rowIndex,
        col: cellIndex,
        start: rawCell.start,
        end: rawCell.end,
        raw: rawCell.raw,
        value: analyzed.value,
        kind: analyzed.kind,
        bold: analyzed.bold,
        underline: analyzed.underline,
        renderError: analyzed.renderError,
        reasons: analyzed.reasons,
      };
    });
    if (columnCount > 0 && cells.length !== columnCount) {
      rowReasons.push(`ragged row (${rowIndex}): ${cells.length} cell(s), expected ${columnCount}`);
    }
    draftRows.push({ index: rowIndex, kind, start: rawRow.rangeStart, end: rawRow.rangeEnd, cells });
  });
  for (const reason of cellReasons) reasons.push(reason);
  for (const reason of rowReasons) reasons.push(reason);
  const readonlyReasons = dedupeStrings(reasons);
  const editability: SourceTableEditability = readonlyReasons.length > 0 ? 'readonly' : 'full';

  // Columns with header text and direction inference.
  const columns: SourceTableColumn[] = columnDefs.map((def, columnIndex) => {
    const rawHeaderTexts: string[] = [];
    const displayParts: string[] = [];
    for (const row of draftRows) {
      if (row.kind !== 'header') continue;
      const cell = row.cells[columnIndex];
      if (!cell) continue;
      rawHeaderTexts.push(cell.raw);
      if (cell.value.trim()) displayParts.push(cell.value.trim());
    }
    const numeric = draftRows.some(
      (row) =>
        row.kind === 'data' &&
        row.cells.some((cell) => cell.col === columnIndex && parseSourceTableNumber(cell.value) !== null),
    );
    const headerText = displayParts.join(' ').trim();
    const inferred = inferColumnDirection(numeric, rawHeaderTexts, headerText);
    return {
      index: columnIndex,
      align: def.align,
      headerText,
      direction: inferred.direction,
      directionSource: inferred.source,
      directionCertain: inferred.certain,
      directionBasis: inferred.basis,
      directionReason: inferred.reason,
    };
  });

  const rows: SourceTableRow[] = draftRows.map((draft) => ({
    index: draft.index,
    range: range(draft.start, draft.end),
    kind: draft.kind,
    cells: draft.cells.map((cell): SourceTableCell => {
      const editable = editability === 'full' && draft.kind === 'data' && cell.kind !== 'unsupported';
      const result: SourceTableCell = {
        row: cell.row,
        col: cell.col,
        raw: cell.raw,
        range: range(cell.start, cell.end),
        value: cell.value,
        kind: cell.kind,
        bold: cell.bold,
        underline: cell.underline,
        editable,
      };
      if (cell.renderError) result.renderError = cell.renderError;
      return result;
    }),
  }));

  // Float metadata: label / caption (object hints first, source fallback).
  const tableLabel = fallbackLabel ?? extractLabelRaw(content, floatBodyStart, floatBodyEnd);
  let caption = normalizeCaptionRef(object);
  if (!caption) {
    const captionRaw = extractCaptionRaw(content, floatBodyStart, floatBodyEnd);
    if (captionRaw !== undefined) {
      const decoded = decodeHeaderDisplay(captionRaw);
      caption = decoded || captionRaw.trim();
    }
  }
  const objectId =
    (typeof object.id === 'string' && object.id.trim()) ||
    (typeof object.objectId === 'string' && object.objectId.trim()) ||
    (tableLabel ? `table:${tableLabel.replace(/^tab:/, '')}` : `source-table-${envStart}`);

  const model: SourceTableModel = {
    tableObjectId: objectId,
    projectId,
    envName,
    file,
    tableRange: range(envStart, envEnd),
    tabularRange: range(tab.envStart, tab.envEnd),
    colSpec: header.colSpec,
    colSpecRange: range(header.colSpecStart, header.colSpecEnd),
    rows,
    columns,
    rules,
    editability,
    readonlyReasons,
    sourceVersion: typeof object.sourceVersion === 'string' ? object.sourceVersion : '',
    raw: content.slice(envStart, envEnd),
  };
  if (tableLabel) model.tableLabel = tableLabel;
  if (caption) model.caption = caption;
  return model;
}

/* ============================================================
 * computeHighlights
 * ============================================================ */

/**
 * Compute best / second-best marks for every cell, keyed by `${row},${col}`.
 *
 * - Only data rows are ranked; header rows are always 'none'.
 * - Effective direction: `directions[col]` override, else `column.direction`.
 * - 'max': highest value best, next distinct lower value second.
 * - 'min': lowest value best, next distinct higher value second.
 * - Ties: every tied best is 'best'; every tied second is 'second'.
 * - Non-numeric / empty / unsupported cells are ignored; 'none' columns are not ranked.
 */
export function computeHighlights(model: SourceTableModel, directions?: SourceTableDirections): SourceTableHighlightMap {
  const result: SourceTableHighlightMap = {};
  const rows = Array.isArray(model.rows) ? model.rows : [];
  const columns = Array.isArray(model.columns) ? model.columns : [];
  for (const row of rows) {
    for (const cell of row.cells) result[highlightKey(row.index, cell.col)] = 'none';
  }
  const dataRows = rows.filter((row) => row.kind === 'data');
  for (const column of columns) {
    const direction = getEffectiveColumnDirection(column, directions);
    if (direction !== 'max' && direction !== 'min') continue;
    const entries: { row: number; col: number; value: number }[] = [];
    for (const row of dataRows) {
      for (const cell of row.cells) {
        if (cell.col !== column.index) continue;
        const numeric = parseSourceTableNumber(cell.value);
        if (numeric !== null) entries.push({ row: row.index, col: cell.col, value: numeric });
      }
    }
    if (entries.length === 0) continue;
    const distinct = Array.from(new Set(entries.map((entry) => entry.value))).sort((a, b) =>
      direction === 'min' ? a - b : b - a,
    );
    const best = distinct[0];
    const second = distinct[1];
    for (const entry of entries) {
      if (entry.value === best) result[highlightKey(entry.row, entry.col)] = 'best';
      else if (second !== undefined && entry.value === second) result[highlightKey(entry.row, entry.col)] = 'second';
    }
  }
  return result;
}

/* ============================================================
 * Patch generation
 * ============================================================ */

/** Signature used to compare two patch lists (e.g. trial result vs current plan). */
export function sourcePatchesSignature(patches: SourcePatch[]): string {
  return patches
    .map((patch) => [patch.file, patch.start, patch.end, patch.originalText, patch.newText].join('\u0001'))
    .join('\u0002');
}

function normalizeEditedValue(raw: string): string {
  return String(raw ?? '')
    .replace(/\r\n?/g, ' ')
    .replace(/[\t\n]+/g, ' ')
    .trim();
}

function splitCellPadding(raw: string): { lead: string; trail: string } {
  if (raw === '') return { lead: '', trail: '' };
  if (raw.trim() === '') return { lead: raw.slice(0, 1), trail: raw.slice(1) };
  const leadLen = raw.length - raw.trimStart().length;
  const trailLen = raw.length - raw.trimEnd().length;
  return {
    lead: raw.slice(0, leadLen),
    trail: trailLen > 0 ? raw.slice(raw.length - trailLen) : '',
  };
}

function rawHeaderTextsForColumn(model: SourceTableModel, columnIndex: number): string[] {
  const texts: string[] = [];
  for (const row of model.rows) {
    if (row.kind !== 'header') continue;
    for (const cell of row.cells) {
      if (cell.col === columnIndex) texts.push(cell.raw);
    }
  }
  return texts;
}

interface ValueEditChange {
  before: string;
  after: string;
}

interface ValueEditResult {
  working: SourceTableModel;
  changes: Map<string, ValueEditChange>;
}

function applyValueEdits(model: SourceTableModel, values: Record<string, string> | undefined, warnings: string[]): ValueEditResult {
  const changes = new Map<string, ValueEditChange>();
  if (!values) return { working: model, changes };
  const entries = Object.entries(values);
  if (entries.length === 0) return { working: model, changes };
  if (model.editability === 'readonly') {
    warnings.push('table is read-only; value edits were ignored');
    return { working: model, changes };
  }
  const rowsByIndex = new Map<number, SourceTableRow>();
  for (const row of model.rows) rowsByIndex.set(row.index, row);
  const nextRows = model.rows.map((row) => ({ ...row, cells: row.cells.map((cell) => ({ ...cell })) }));
  const nextRowsByIndex = new Map<number, SourceTableRow>();
  for (const row of nextRows) nextRowsByIndex.set(row.index, row);
  for (const [key, rawValue] of entries) {
    const parsedKey = parseHighlightKey(key);
    if (!parsedKey) {
      warnings.push(`ignored invalid cell key '${key}'`);
      continue;
    }
    const { row: rowIndex, col: colIndex } = parsedKey;
    const baseRow = rowsByIndex.get(rowIndex);
    if (!baseRow) {
      warnings.push(`ignored edit for unknown cell (${rowIndex},${colIndex})`);
      continue;
    }
    if (baseRow.kind !== 'data') {
      warnings.push(`cannot edit header cell (${rowIndex},${colIndex})`);
      continue;
    }
    const baseCell = baseRow.cells.find((cell) => cell.col === colIndex);
    if (!baseCell) {
      warnings.push(`ignored edit for unknown cell (${rowIndex},${colIndex})`);
      continue;
    }
    if (!baseCell.editable) {
      warnings.push(`cell (${rowIndex},${colIndex}) is not editable${baseCell.renderError ? ': ' + baseCell.renderError : ''}`);
      continue;
    }
    const newValue = normalizeEditedValue(rawValue);
    if (newValue === baseCell.value) continue;
    const row = nextRowsByIndex.get(rowIndex);
    const cell = row?.cells.find((item) => item.col === colIndex);
    if (!row || !cell) continue;
    cell.value = newValue;
    cell.kind = newValue === '' ? 'empty' : parseSourceTableNumber(newValue) !== null ? 'number' : 'text';
    changes.set(highlightKey(rowIndex, colIndex), { before: baseCell.value, after: newValue });
  }
  if (changes.size === 0) return { working: model, changes };
  return { working: { ...model, rows: nextRows }, changes };
}

interface DirectionState {
  direction: SourceTableDirection;
  source: SourceTableDirectionSource;
  certain: boolean;
  basis: SourceTableDirectionBasis;
  reason: string;
}

interface ResolvedDirections {
  model: SourceTableModel;
  directions: SourceTableDirections;
  states: Record<number, DirectionState>;
}

function resolveWorkingDirections(
  baseModel: SourceTableModel,
  working: SourceTableModel,
  overrides: SourceTableDirections | undefined,
  warnings: string[],
): ResolvedDirections {
  const explicit: SourceTableDirections = {};
  if (overrides) {
    for (const [key, value] of Object.entries(overrides)) {
      const columnIndex = Number(key);
      if (!Number.isInteger(columnIndex) || columnIndex < 0 || columnIndex >= working.columns.length) {
        warnings.push(`ignored direction for unknown column ${key}`);
        continue;
      }
      if (value !== 'max' && value !== 'min' && value !== 'none') {
        warnings.push(`ignored invalid direction '${String(value)}' for column ${columnIndex}`);
        continue;
      }
      explicit[columnIndex] = value;
    }
  }
  const states: Record<number, DirectionState> = {};
  const directions: SourceTableDirections = {};
  const baseByIndex = new Map<number, SourceTableColumn>();
  for (const column of baseModel.columns) baseByIndex.set(column.index, column);
  const columns = working.columns.map((column) => {
    let state: DirectionState;
    const override = explicit[column.index];
    const baseColumn = baseByIndex.get(column.index);
    if (override !== undefined) {
      state = {
        direction: override,
        source: 'explicit',
        certain: true,
        basis: 'explicit',
        reason: 'explicit direction override',
      };
    } else if (baseColumn?.directionSource === 'explicit') {
      state = {
        direction: baseColumn.direction,
        source: 'explicit',
        certain: true,
        basis: 'explicit',
        reason: baseColumn.directionReason || 'explicit direction override',
      };
    } else {
      const inferred = inferColumnDirection(
        columnHasNumericValues(working, column.index),
        rawHeaderTextsForColumn(working, column.index),
        column.headerText,
      );
      state = {
        direction: inferred.direction,
        source: inferred.source,
        certain: inferred.certain,
        basis: inferred.basis,
        reason: inferred.reason,
      };
    }
    states[column.index] = state;
    directions[column.index] = state.direction;
    return {
      ...column,
      direction: state.direction,
      directionSource: state.source,
      directionCertain: state.certain,
      directionBasis: state.basis,
      directionReason: state.reason,
    };
  });
  return { model: { ...working, columns }, directions, states };
}

interface LocalPatch {
  start: number;
  end: number;
  originalText: string;
  newText: string;
}

function applyLocalPatches(raw: string, patches: LocalPatch[]): { ok: boolean; text: string; error?: string } {
  let text = raw;
  const sorted = [...patches].sort((a, b) => b.start - a.start || b.end - a.end);
  let lastStart = Number.POSITIVE_INFINITY;
  for (const patch of sorted) {
    if (patch.start < 0 || patch.end < patch.start || patch.end > text.length) {
      return { ok: false, text: raw, error: `patch range [${patch.start},${patch.end}) is outside the table raw` };
    }
    if (patch.end > lastStart) return { ok: false, text: raw, error: 'overlapping cell patches' };
    const current = text.slice(patch.start, patch.end);
    if (current !== patch.originalText) {
      return { ok: false, text: raw, error: `patch base text mismatch at offset ${patch.start}` };
    }
    text = text.slice(0, patch.start) + patch.newText + text.slice(patch.end);
    lastStart = patch.start;
  }
  return { ok: true, text };
}

function shiftRange(range: SourceRange, delta: number): SourceRange {
  return { ...range, start: range.start + delta, end: range.end + delta };
}

function shiftModelOffsets(model: SourceTableModel, delta: number): SourceTableModel {
  if (delta === 0) return model;
  return {
    ...model,
    tableRange: shiftRange(model.tableRange, delta),
    tabularRange: shiftRange(model.tabularRange, delta),
    colSpecRange: shiftRange(model.colSpecRange, delta),
    rows: model.rows.map((row) => ({
      ...row,
      range: shiftRange(row.range, delta),
      cells: row.cells.map((cell) => ({ ...cell, range: shiftRange(cell.range, delta) })),
    })),
  };
}

function ensureRangeWithinTable(model: SourceTableModel, range: SourceRange): boolean {
  return range.start >= model.tableRange.start && range.end <= model.tableRange.end;
}

function formatTableSummary(cellEditCount: number, highlightChangeCount: number): string {
  const parts: string[] = [];
  if (cellEditCount > 0) parts.push(`${cellEditCount} cell edit${cellEditCount === 1 ? '' : 's'}`);
  if (highlightChangeCount > 0) parts.push(`${highlightChangeCount} highlight change${highlightChangeCount === 1 ? '' : 's'}`);
  return parts.length > 0 ? parts.join(', ') : 'No changes';
}

function verifyPatchedModel(
  reparsed: SourceTableModel,
  working: SourceTableModel,
  original: SourceTableModel,
  managedColumns: Set<number>,
  highlightsOnWorking: SourceTableHighlightMap,
  highlightEnabled: boolean,
): string | null {
  if (reparsed.rows.length !== working.rows.length) {
    return `row count changed (${working.rows.length} -> ${reparsed.rows.length})`;
  }
  if (reparsed.columns.length !== working.columns.length) {
    return `column count changed (${working.columns.length} -> ${reparsed.columns.length})`;
  }
  const reparsedRows = new Map<number, SourceTableRow>();
  for (const row of reparsed.rows) reparsedRows.set(row.index, row);
  const originalRows = new Map<number, SourceTableRow>();
  for (const row of original.rows) originalRows.set(row.index, row);
  const ranking = computeHighlights(reparsed);
  for (const row of working.rows) {
    if (row.kind !== 'data') continue;
    const repRow = reparsedRows.get(row.index);
    if (!repRow || repRow.kind !== 'data') return `data row ${row.index} missing after re-parse`;
    const origRow = originalRows.get(row.index);
    for (const cell of row.cells) {
      const repCell = repRow.cells.find((item) => item.col === cell.col);
      if (!repCell) return `cell (${row.index},${cell.col}) missing after re-parse`;
      if (repCell.value !== cell.value) {
        return `value mismatch at (${row.index},${cell.col}): expected '${cell.value}', got '${repCell.value}'`;
      }
      const managed = managedColumns.has(cell.col);
      const key = highlightKey(row.index, cell.col);
      const column = working.columns.find((item) => item.index === cell.col);
      let expectedMark: SourceTableHighlight = 'none';
      if (managed && column && column.direction !== 'none') {
        expectedMark = highlightEnabled ? highlightsOnWorking[key] ?? 'none' : 'none';
      }
      let expectedBold: boolean;
      let expectedUnderline: boolean;
      if (managed) {
        expectedBold = expectedMark === 'best';
        expectedUnderline = expectedMark === 'second';
      } else {
        const origCell = origRow?.cells.find((item) => item.col === cell.col);
        expectedBold = origCell?.bold ?? false;
        expectedUnderline = origCell?.underline ?? false;
      }
      if (repCell.bold !== expectedBold || repCell.underline !== expectedUnderline) {
        return `highlight mismatch at (${row.index},${cell.col}): expected bold=${expectedBold} underline=${expectedUnderline}, got bold=${repCell.bold} underline=${repCell.underline}`;
      }
      if (managed && column && column.direction !== 'none') {
        const expectedRank = highlightEnabled ? highlightsOnWorking[key] ?? 'none' : 'none';
        if (highlightEnabled) {
          const actualRank = ranking[key] ?? 'none';
          if (actualRank !== expectedRank) {
            return `ranking mismatch at (${row.index},${cell.col}): expected ${expectedRank}, got ${actualRank}`;
          }
        }
      }
    }
  }
  return null;
}

/**
 * Build minimal, sorted, non-overlapping source patches for a table edit.
 *
 * Inputs:
 *   - `edits.values`: semantic cell values keyed `${row},${col}` (absolute indices).
 *     Only editable data cells are accepted; header/unsupported cells are ignored.
 *   - `edits.directions`: per-column direction overrides (max/min/none).
 *   - `edits.highlightEnabled`: default true. When false, numeric columns that are
 *     managed by auto-highlight are rendered without bold/underline (existing marks
 *     in non-managed/text columns are preserved).
 *
 * Semantics:
 *   - A column is 'managed' when it contains at least one numeric data value (after
 *     edits). Managed cells are re-rendered from their value + computed highlight
 *     (or unformatted when highlighting is off / direction is none).
 *   - Non-managed columns (text columns such as Method, text-only/None columns) keep
 *     their existing \\textbf / \\underline wrappers; edited cells preserve them.
 *   - Only cells whose value changed OR whose managed highlight flags changed are
 *     patched; untouched cells, rules, colSpec, spacing, comments and headers are
 *     never touched. Cell padding around the value is preserved.
 *   - Every patch replaces exactly one cell's raw range with its re-rendered raw.
 *   - The patched table is re-parsed and verified before patches are returned; on any
 *     verification failure no patches are emitted (warnings explain why).
 */
export function buildSourceTablePatches(input: SourceTablePatchInput): SourceTablePatchResult {
  const { model } = input;
  const edits = input.edits ?? {};
  const warnings: string[] = [];
  const highlightEnabled = edits.highlightEnabled !== false;
  const emptyTableEdit = (): TableEditSummary => ({
    tableObjectId: model.tableObjectId,
    sourceFile: model.file,
    ...(model.tableLabel !== undefined ? { tableLabel: model.tableLabel } : {}),
    changedCells: [],
    highlightChanges: [],
  });
  const finishNoChanges = (table: SourceTableModel, summary = 'No changes'): SourceTablePatchResult => ({
    table,
    patches: [],
    tableEdit: emptyTableEdit(),
    summary,
    noChanges: true,
    warnings,
  });

  const valueResult = applyValueEdits(model, edits.values, warnings);
  const resolved = resolveWorkingDirections(model, valueResult.working, edits.directions, warnings);
  const workingModel = resolved.model;

  if (model.editability === 'readonly') {
    return finishNoChanges(workingModel);
  }

  const highlights = computeHighlights(workingModel);
  const managedColumns = new Set<number>();
  for (const column of workingModel.columns) {
    if (columnHasNumericValues(workingModel, column.index)) managedColumns.add(column.index);
  }

  const patches: SourcePatch[] = [];
  const changedCells: TableCellEdit[] = [];
  const highlightChanges: TableHighlightChange[] = [];
  const originalRows = new Map<number, SourceTableRow>();
  for (const row of model.rows) originalRows.set(row.index, row);

  for (const row of model.rows) {
    if (row.kind !== 'data') continue;
    for (const cell of row.cells) {
      const key = highlightKey(row.index, cell.col);
      const valueEdit = valueResult.changes.get(key);
      const column = workingModel.columns.find((item) => item.index === cell.col);
      if (!column) continue;
      const managed = managedColumns.has(cell.col);
      const computed: SourceTableHighlight =
        managed && highlightEnabled && column.direction !== 'none' ? highlights[key] ?? 'none' : 'none';
      const currentMark = existingHighlightMark(cell);
      const desiredMark: SourceTableHighlight = managed ? computed : currentMark;
      const desiredBold = managed ? desiredMark === 'best' : cell.bold;
      const desiredUnderline = managed ? desiredMark === 'second' : cell.underline;
      const flagsChanged = managed && (desiredBold !== cell.bold || desiredUnderline !== cell.underline);
      const valueChanged = valueEdit !== undefined;
      if (!valueChanged && !flagsChanged) continue;
      const nextValue = valueEdit ? valueEdit.after : cell.value;
      const core = managed
        ? renderSourceTableCell(nextValue, desiredMark)
        : renderSourceTableCellWithFlags(nextValue, cell.bold, cell.underline);
      const padding = splitCellPadding(cell.raw);
      const newRaw = padding.lead + core + padding.trail;
      if (newRaw === cell.raw) continue;
      if (!ensureRangeWithinTable(model, cell.range)) {
        warnings.push(`verification failed: cell (${row.index},${cell.col}) range lies outside the table raw; no changes emitted`);
        return finishNoChanges(workingModel);
      }
      const reasonParts: string[] = [];
      if (valueChanged) reasonParts.push('value');
      if (flagsChanged) reasonParts.push('highlight');
      patches.push({
        file: model.file,
        start: cell.range.start,
        end: cell.range.end,
        originalText: cell.raw,
        newText: newRaw,
        reason: `table cell (${row.index},${cell.col}): ${reasonParts.join(' + ')}`,
        objectId: model.tableObjectId,
      });
      if (valueEdit) {
        changedCells.push({
          row: row.index,
          column: cell.col,
          before: valueEdit.before,
          after: valueEdit.after,
          rendered: newRaw,
          // Auto-highlight marks only apply to managed numeric columns; preserved manual
          // formatting in non-managed columns is not reported as a ranking highlight.
          highlight: managed ? desiredMark : 'none',
        });
      }
      if (flagsChanged) {
        highlightChanges.push({
          row: row.index,
          column: cell.col,
          before: currentMark,
          after: desiredMark,
          rendered: newRaw,
        });
      }
    }
  }

  patches.sort((a, b) => a.start - b.start || a.end - b.end);
  changedCells.sort((a, b) => a.row - b.row || a.column - b.column);
  highlightChanges.sort((a, b) => a.row - b.row || a.column - b.column);
  const tableEdit: TableEditSummary = {
    tableObjectId: model.tableObjectId,
    sourceFile: model.file,
    ...(model.tableLabel !== undefined ? { tableLabel: model.tableLabel } : {}),
    changedCells,
    highlightChanges,
  };
  if (patches.length === 0) {
    return { table: workingModel, patches: [], tableEdit, summary: 'No changes', noChanges: true, warnings };
  }

  // Verify and apply patches against the table's own raw slice.
  const tableStart = model.tableRange.start;
  const localPatches: LocalPatch[] = [];
  for (const patch of patches) {
    const start = patch.start - tableStart;
    const end = patch.end - tableStart;
    if (start < 0 || end > model.raw.length || end < start) {
      warnings.push(`verification failed: patch range [${patch.start},${patch.end}) is outside the table raw; no changes emitted`);
      return finishNoChanges(workingModel);
    }
    localPatches.push({ start, end, originalText: patch.originalText, newText: patch.newText });
  }
  const applied = applyLocalPatches(model.raw, localPatches);
  if (!applied.ok) {
    warnings.push(`verification failed: ${applied.error ?? 'could not apply patches'}; no changes emitted`);
    return finishNoChanges(workingModel);
  }

  // Re-parse the patched float raw with a synthetic prefix that reproduces the
  // original absolute line/column positions, then shift offsets back to file
  // coordinates (the float starts at the same offset in the patched file).
  const startLine = Math.max(1, model.tableRange.startLine);
  const startColumn = Math.max(1, model.tableRange.startColumn);
  const prefix = '\n'.repeat(startLine - 1) + ' '.repeat(startColumn - 1);
  const synthetic = prefix + applied.text;
  const parsedLocal = parseSourceTable({
    projectId: model.projectId,
    file: model.file,
    content: synthetic,
    object: {
      id: model.tableObjectId,
      start: prefix.length,
      end: synthetic.length,
      ...(model.tableLabel !== undefined ? { label: model.tableLabel } : {}),
      sourceVersion: model.sourceVersion,
      envName: model.envName,
    },
  });
  if (!parsedLocal || parsedLocal.raw !== applied.text) {
    warnings.push('verification failed: patched table could not be re-parsed; no changes emitted');
    return finishNoChanges(workingModel);
  }
  const offsetDelta = tableStart - prefix.length;
  let reparsed = shiftModelOffsets(parsedLocal, offsetDelta);
  reparsed = {
    ...reparsed,
    columns: reparsed.columns.map((column) => {
      const state = resolved.states[column.index];
      return state
        ? {
            ...column,
            direction: state.direction,
            directionSource: state.source,
            directionCertain: state.certain,
            directionBasis: state.basis,
            directionReason: state.reason,
          }
        : column;
    }),
  };
  if (reparsed.editability !== 'full') {
    warnings.push(
      `verification failed: patched table is no longer editable (${reparsed.readonlyReasons.join('; ')}); no changes emitted`,
    );
    return finishNoChanges(workingModel);
  }
  const consistencyError = verifyPatchedModel(
    reparsed,
    workingModel,
    model,
    managedColumns,
    highlights,
    highlightEnabled,
  );
  if (consistencyError) {
    warnings.push(`verification failed: ${consistencyError}; no changes emitted`);
    return finishNoChanges(workingModel);
  }

  return {
    table: reparsed,
    patches,
    tableEdit,
    summary: formatTableSummary(changedCells.length, highlightChanges.length),
    noChanges: false,
    warnings,
  };
}


