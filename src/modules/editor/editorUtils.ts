import type { Document, Figure, FigureLayout, PaperTable } from '@/types';
import { IS_MAC, prettyCombo } from '@/lib/shortcuts';
import { clamp } from '@/lib/format';

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

/** Intrinsic width of the demo preview paper page (scaled to fit the pane). */
export const PREVIEW_PAGE_WIDTH = 600;
/** A4-ish intrinsic height of a demo preview page; pages may grow if content is long. */
export const PREVIEW_PAGE_MIN_HEIGHT = 906;
export const SPLIT_DEFAULT_RATIO = 47;
export const SPLIT_MIN_RATIO = 28;
export const SPLIT_MAX_RATIO = 72;
export const ZOOM_MIN = 80;
export const ZOOM_MAX = 125;
export const ZOOM_STEP = 5;
export const COMPILE_PANEL_HEIGHT = 196;

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

export function sanitizeTestId(value: string): string {
  return value
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

export function truncateText(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, Math.max(0, max - 1)).trimEnd() + '…';
}

/** Compact shortcut label for Kbd chips, e.g. Ctrl+Enter / ⌘Enter. */
export function compactCombo(combo: string | undefined): string {
  if (!combo) return '';
  return combo
    .split('+')
    .map((part) => {
      const p = part.trim();
      if (p === 'Ctrl' && IS_MAC) return '⌘';
      if (p === 'Shift' && IS_MAC) return '⇧';
      if (p === 'Alt' && IS_MAC) return '⌥';
      return p;
    })
    .join(IS_MAC ? '' : '+');
}

/** Friendly shortcut label for tooltips, e.g. 'Ctrl + Enter'. */
export function tooltipCombo(combo: string | undefined): string | undefined {
  return combo ? prettyCombo(combo) : undefined;
}

export function monacoLanguageFor(language: Document['language']): string {
  switch (language) {
    case 'latex':
      return 'eastex-latex';
    case 'bibtex':
      return 'bibtex';
    case 'markdown':
      return 'markdown';
    default:
      return 'plaintext';
  }
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to legacy path */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'true');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    area.style.top = '0';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* LaTeX escaping                                                      */
/* ------------------------------------------------------------------ */

const LATEX_ESCAPES: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '%': '\\%',
  '&': '\\&',
  '#': '\\#',
  '_': '\\_',
  '{': '\\{',
  '}': '\\}',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
};

/** Escape plain text for use inside a LaTeX caption / label context. */
export function escapeLatexText(text: string): string {
  return text.replace(/[\\%&#_{}~^]/g, (ch) => LATEX_ESCAPES[ch] ?? ch);
}

/**
 * Escape edited prose for insertion into a LaTeX document. Inline math
 * segments ($...$) are preserved untouched so users can keep equations.
 */
export function escapeProseForLatex(text: string): string {
  const parts = text.split(/(\$[^$]*\$)/g);
  return parts
    .map((part) => {
      if (part.length >= 2 && part.startsWith('$') && part.endsWith('$')) return part;
      return part.replace(/[\\%&#_{}~^]/g, (ch) => LATEX_ESCAPES[ch] ?? ch);
    })
    .join('');
}

/* ------------------------------------------------------------------ */
/* Figure & table helpers                                              */
/* ------------------------------------------------------------------ */

export function effectiveFigureLayout(figure: Figure): FigureLayout {
  const fallbackSlot: FigureLayout['slot'] =
    figure.placement === 't' ? 'top' : figure.placement === 'b' ? 'bottom' : 'middle';
  const fallbackSpan: FigureLayout['span'] = figure.columns === 'double' ? 'double' : 'single';
  const layout = figure.layout;
  return {
    slot: layout?.slot ?? fallbackSlot,
    span: layout?.span ?? fallbackSpan,
    column: layout?.column ?? 'left',
    widthPct: Math.round(clamp(layout?.widthPct ?? figure.widthPct ?? 90, 35, 100)),
  };
}

export function placementForSlot(slot: FigureLayout['slot']): Figure['placement'] {
  if (slot === 'top') return 't';
  if (slot === 'bottom') return 'b';
  return 'htbp';
}

export const FIGURE_PLACEMENTS: Array<Figure['placement']> = ['t', 'htbp', 'b', 'h', 'H'];

/** Turn a LaTeX label like `tab:main-results` into a readable short name. */
export function humanizeLabel(label: string | undefined): string {
  if (!label) return '';
  const raw = label.includes(':') ? label.slice(label.indexOf(':') + 1) : label;
  const words = raw.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!words) return '';
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Find a readable short name for a table: label first, caption fallback. */
export function tableShortName(table: PaperTable): string {
  const fromLabel = humanizeLabel(table.label);
  if (fromLabel) return fromLabel;
  return truncateText(table.caption, 28);
}

/** Convert a figure asset URL (e.g. /figures/architecture.svg) to a TeX path. */
export function figureAssetToTexPath(assetUrl: string | undefined): string {
  if (!assetUrl) return 'figures/figure.pdf';
  const cleaned = assetUrl.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/+/, '').split('?')[0];
  if (/\.svg$/i.test(cleaned)) return cleaned.replace(/\.svg$/i, '.pdf');
  return cleaned || 'figures/figure.pdf';
}

/**
 * Build the LaTeX figure environment that reflects the current layout intent.
 * This snippet is copied by the user; it is not applied to main.tex automatically.
 */
export function buildFigureLatex(figure: Figure, layout: FigureLayout): string {
  const doubleSpan = layout.span === 'double';
  const env = doubleSpan ? 'figure*' : 'figure';
  const placement = figure.placement ?? placementForSlot(layout.slot);
  const widthUnit = doubleSpan ? '\\linewidth' : '\\columnwidth';
  const width = (Math.round(clamp(layout.widthPct, 35, 100)) / 100).toFixed(2);
  const asset = figureAssetToTexPath(figure.assetUrl);
  const caption = escapeLatexText((figure.caption || figure.name || 'Figure').trim());
  const label = (figure.label || 'fig:label').trim();
  return [
    '\\begin{' + env + '}[' + placement + ']',
    '  \\centering',
    '  \\includegraphics[width=' + width + widthUnit + ']{' + asset + '}',
    '  \\caption{' + caption + '}',
    '  \\label{' + label + '}',
    '\\end{' + env + '}',
  ].join('\n');
}

/** Human readable name of a placement spec. */
export function placementLabelKey(placement: Figure['placement']): string {
  switch (placement) {
    case 't':
      return 'editor.layout.placement.t';
    case 'b':
      return 'editor.layout.placement.b';
    case 'h':
      return 'editor.layout.placement.h';
    case 'H':
      return 'editor.layout.placement.H';
    default:
      return 'editor.layout.placement.htbp';
  }
}

/* ------------------------------------------------------------------ */
/* Source insertion helpers (used by the workspace insertion bridge)    */
/* ------------------------------------------------------------------ */

export function offsetFromLineColumn(content: string, line: number, column: number): number {
  const safeLine = Math.max(1, Math.floor(line || 1));
  const safeColumn = Math.max(1, Math.floor(column || 1));
  let offset = 0;
  let currentLine = 1;
  while (currentLine < safeLine && offset < content.length) {
    const next = content.indexOf('\n', offset);
    if (next === -1) {
      offset = content.length;
      break;
    }
    offset = next + 1;
    currentLine += 1;
  }
  const lineEnd = content.indexOf('\n', offset);
  const limit = lineEnd === -1 ? content.length : lineEnd;
  return Math.min(limit, offset + safeColumn - 1);
}

export function positionFromOffset(content: string, offset: number): { line: number; column: number } {
  const safe = clamp(offset, 0, content.length);
  let line = 1;
  let lastBreak = -1;
  for (let i = 0; i < safe; i++) {
    if (content[i] === '\n') {
      line += 1;
      lastBreak = i;
    }
  }
  return { line, column: safe - lastBreak };
}

/** Find the insertion point before \\end{document} (or at the end of the file). */
export function endDocumentInsertionOffset(content: string): number {
  const match = /\\end\{document\}/.exec(content);
  if (match && match.index >= 0) return match.index;
  return content.length;
}

function isInlineSnippet(code: string): boolean {
  const trimmed = code.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('$') && !trimmed.startsWith('$$')) return true;
  if (/^\\begin\{/.test(trimmed) || trimmed.includes('\n')) return false;
  return /^\\[A-Za-z]+/.test(trimmed) ? false : true;
}

/**
 * Insert a code snippet at an offset with sensible blank-line separation for
 * block content (equations, sections) while keeping inline math inline.
 */
export function insertSnippetAtOffset(
  content: string,
  offset: number,
  code: string,
  options?: { inline?: boolean },
): { content: string; start: number; end: number } {
  const safeOffset = clamp(offset, 0, content.length);
  const snippet = code.replace(/\r\n/g, '\n');
  const inline = options?.inline ?? isInlineSnippet(snippet);
  if (inline) {
    const next = content.slice(0, safeOffset) + snippet + content.slice(safeOffset);
    return { content: next, start: safeOffset, end: safeOffset + snippet.length };
  }
  const trimmedCode = snippet.replace(/^\n+/, '').replace(/\n+$/, '');
  const before = content.slice(0, safeOffset);
  const after = content.slice(safeOffset);
  let prefix = '';
  if (before.length > 0) {
    if (before.endsWith('\n\n')) prefix = '';
    else if (before.endsWith('\n')) prefix = '\n';
    else prefix = '\n\n';
  }
  let suffix = '';
  if (after.length === 0) suffix = '\n';
  else if (after.startsWith('\n\n')) suffix = '';
  else if (after.startsWith('\n')) suffix = '\n';
  else suffix = '\n\n';
  const next = before + prefix + trimmedCode + suffix + after;
  const start = before.length + prefix.length;
  return { content: next, start, end: start + trimmedCode.length };
}

/**
 * Replace the EasyTex table marker block (or fall back to before \\end{document}).
 * Markers are preserved so the operation is repeatable.
 */
export function replaceTableMarkerBlock(
  content: string,
  code: string,
  preferredKey?: string,
): { content: string; start: number; end: number; mode: 'markers' | 'end-document' | 'append' } {
  const normalized = code.replace(/\r\n/g, '\n').replace(/^\n+/, '').replace(/\n+$/, '');
  const markerRe = /% >>> EasyTex table:([^\n]+)\n([\s\S]*?)% <<< EasyTex table:\1/g;
  const matches: Array<{ start: number; end: number; key: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = markerRe.exec(content)) !== null) {
    matches.push({ start: m.index, end: m.index + m[0].length, key: m[1].trim() });
  }
  if (matches.length > 0) {
    const chosen =
      (preferredKey && matches.find((item) => item.key === preferredKey)) || matches[0];
    const block =
      '% >>> EasyTex table:' + chosen.key + '\n' + normalized + '\n% <<< EasyTex table:' + chosen.key;
    const next = content.slice(0, chosen.start) + block + content.slice(chosen.end);
    return { content: next, start: chosen.start, end: chosen.start + block.length, mode: 'markers' };
  }
  // No marker block yet: wrap the table in markers so subsequent inserts replace
  // it instead of appending duplicate tables.
  const key = (preferredKey && preferredKey.trim()) || tableMarkerKeyFromLatex(normalized) || 'table';
  const marked = '% >>> EasyTex table:' + key + '\n' + normalized + '\n% <<< EasyTex table:' + key;
  const endOffset = endDocumentInsertionOffset(content);
  if (endOffset < content.length) {
    const before = content.slice(0, endOffset);
    const after = content.slice(endOffset);
    const prefix = before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    const block = marked + '\n\n';
    const next = before + prefix + block + after;
    const start = before.length + prefix.length;
    return { content: next, start, end: start + marked.length, mode: 'end-document' };
  }
  const prefix = content.length === 0 ? '' : content.endsWith('\n\n') ? '' : content.endsWith('\n') ? '\n' : '\n\n';
  const next = content + prefix + marked + '\n';
  const start = content.length + prefix.length;
  return { content: next, start, end: start + marked.length, mode: 'append' }; 
}

/** Extract the table key from generated LaTeX (\\label{tab:main-results} → main-results). */
export function tableMarkerKeyFromLatex(code: string): string | undefined {
  const match = /\\label\{(tab:)?([^}]+)\}/.exec(code);
  if (!match) return undefined;
  const key = match[2].trim();
  return key || undefined;
}

/** Wrap a formula expression as inline math ($...$) or a display equation env. */
export function buildFormulaSnippet(latex: string, mode: 'inline' | 'display'): string {
  const trimmed = latex.trim();
  if (!trimmed) return '';
  if (mode === 'inline') return '$' + trimmed + '$';
  return '\\begin{equation}\n  ' + trimmed + '\n\\end{equation}';
}

/* ------------------------------------------------------------------ */
/* Find & replace helpers (pure, unit-tested)                          */
/* ------------------------------------------------------------------ */

export interface TextMatch {
  start: number;
  end: number;
}

export function findMatches(content: string, query: string, caseSensitive: boolean): TextMatch[] {
  if (!query) return [];
  const haystack = caseSensitive ? content : content.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  if (!needle) return [];
  const matches: TextMatch[] = [];
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const index = haystack.indexOf(needle, from);
    if (index === -1) break;
    matches.push({ start: index, end: index + needle.length });
    from = index + Math.max(1, needle.length);
  }
  return matches;
}

export function applyReplacements(content: string, matches: TextMatch[], replacement: string): string {
  let out = '';
  let cursor = 0;
  for (const match of matches) {
    out += content.slice(cursor, match.start) + replacement;
    cursor = match.end;
  }
  return out + content.slice(cursor);
}

/* ------------------------------------------------------------------ */
/* Table highlight rules (shared by demo preview & visual table block) */
/* ------------------------------------------------------------------ */

export interface TableHighlights {
  best: Set<string>;
  second: Set<string>;
}

function tableCellKey(rowId: string, columnId: string): string {
  return rowId + '::' + columnId;
}

function tableNumericValue(raw: string | undefined): number | null {
  if (!raw) return null;
  const match = raw.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
}

/**
 * Best (bold) and second-best (underline) cells per column, following the
 * column direction and the table's autoHighlight / markSecondBest flags.
 */
export function computeTableHighlights(table: PaperTable): TableHighlights {
  const best = new Set<string>();
  const second = new Set<string>();
  if (!table.autoHighlight) return { best, second };
  for (const column of table.columns) {
    if (column.direction !== 'higher' && column.direction !== 'lower') continue;
    const entries: Array<{ key: string; value: number }> = [];
    for (const row of table.rows) {
      const value = tableNumericValue(row.cells[column.id]);
      if (value !== null) entries.push({ key: tableCellKey(row.id, column.id), value });
    }
    if (entries.length === 0) continue;
    const distinct = Array.from(new Set(entries.map((entry) => entry.value))).sort((a, b) =>
      column.direction === 'higher' ? b - a : a - b,
    );
    const bestValue = distinct[0];
    const secondValue = distinct.length > 1 ? distinct[1] : undefined;
    for (const entry of entries) {
      if (entry.value === bestValue) best.add(entry.key);
      else if (secondValue !== undefined && table.markSecondBest && entry.value === secondValue) second.add(entry.key);
    }
  }
  return { best, second };
}

export const EDITOR_TEST_IDS = {
  workspace: 'editor-workspace',
  tabs: 'editor-tabs',
  toolbar: 'editor-toolbar',
  save: 'editor-save',
  find: 'editor-find',
  formula: 'editor-formula',
  bilingual: 'editor-bilingual',
  table: 'editor-table',
  layout: 'editor-layout',
  compile: 'compile-button',
  preview: 'pdf-preview',
  demoBadge: 'pdf-demo-badge',
  source: 'source-editor',
  visual: 'visual-editor',
  findInput: 'find-input',
  replaceInput: 'find-replace-input',
  findNext: 'find-next',
  findPrev: 'find-prev',
  findReplace: 'find-replace',
  findReplaceAll: 'find-replace-all',
  findCase: 'find-case',
  findClose: 'find-close',
  formulaInput: 'formula-input',
  formulaInsert: 'formula-insert',
  bilingualInsert: 'bilingual-insert',
  layoutCanvas: 'layout-canvas',
  layoutFigureBlock: 'layout-figure-block',
  layoutCopyLatex: 'layout-copy-latex',
  compilePanel: 'compile-log-panel',
  compileLog: 'compile-log-content',
} as const;
