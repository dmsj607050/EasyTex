/**
 * EasyTex V0.3 — Real PDF geometry extraction.
 *
 * Parses a compiled PDF with pdfjs-dist (legacy Node build, no worker) and
 * extracts real page geometry:
 *   - text runs with PDF bottom-left AND top-left coordinates;
 *   - raster image paint rectangles (CTM × unit square);
 *   - embedded PDF / vector Form XObject rectangles (CTM × form BBox);
 *   - page-level vector rules (booktabs / \\hline / \\underline), used as
 *     high-precision hints for table body bounds;
 *   - column layout (one vs two column) from the real text x-distribution;
 *   - caption search: token-based alignment of the POM caption plain text
 *     against the real PDF text runs, tolerant of wrapped lines, inline font
 *     changes, math symbols and "Figure 1:" / "Table 1:" prefixes.
 *
 * Everything here is measured from the compiled PDF. Heuristic results
 * (caption matches, column layout, table fallback bounds) are scored for
 * confidence by objectMapping; this module never fabricates geometry.
 */
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PdfColumnLayout, PdfPageSize, PdfRect } from '../shared/visualContracts';

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

/** One positioned text run extracted from a real PDF. */
export interface PdfTextItem {
  page: number;
  str: string;
  /** X coordinate in PDF points (origin bottom-left). */
  x: number;
  /** Baseline Y in PDF points (origin bottom-left). */
  y: number;
  width: number;
  height: number;
  fontName: string;
  /** Left X in top-left coordinates (same as x for unrotated text). */
  xTop: number;
  /** Top edge in top-left coordinates (pageHeight - y - height). */
  yTop: number;
  /** Baseline Y in top-left coordinates (pageHeight - y). SyncTeX y matches this. */
  baselineTop: number;
}

/** A raster image or Form XObject painted on a page, in top-left PDF points. */
export interface PdfGraphicRect {
  page: number;
  kind: 'image' | 'form';
  rect: PdfRect;
  /** Same rectangle in PDF bottom-left coordinates. */
  pdfRect: { x: number; y: number; width: number; height: number };
  /** Natural size for images (pixels) or form BBox (PDF units). */
  naturalWidth?: number;
  naturalHeight?: number;
  /** Form nesting depth at paint time (0 = painted directly on the page). */
  depth: number;
  /** True when painted inside a Form XObject (e.g., a raster inside a vector figure). */
  insideForm: boolean;
}

/** A thin filled/stroked page-level path (horizontal or vertical rule). */
export interface PdfRuleRect {
  page: number;
  rect: PdfRect;
  horizontal: boolean;
  thickness: number;
}

export interface PdfPageGeometry extends PdfPageSize {
  /** Text items in content-stream order. */
  textItems: PdfTextItem[];
  images: PdfGraphicRect[];
  forms: PdfGraphicRect[];
  /** Images and forms in paint order. */
  graphics: PdfGraphicRect[];
  rules: PdfRuleRect[];
  /** Items joined with single spaces (content order), for substring checks. */
  text: string;
}

export interface PdfGeometry {
  pageCount: number;
  /** Per-page geometry; each page entry starts with { page, width, height }. */
  pages: PdfPageGeometry[];
  pageSizes: PdfPageSize[];
  /** Flattened text items in page/content order. */
  textItems: PdfTextItem[];
  images: PdfGraphicRect[];
  forms: PdfGraphicRect[];
  graphics: PdfGraphicRect[];
  rules: PdfRuleRect[];
  layout: PdfColumnLayout;
  extractedAt: string;
  durationMs: number;
}

export interface CaptionMatch {
  page: number;
  rect: PdfRect;
  lines: {
    baselineTop: number;
    top: number;
    bottom: number;
    left: number;
    right: number;
    text: string;
  }[];
  items: PdfTextItem[];
  /** Fraction of caption tokens matched in order (0..1). */
  score: number;
  matchedTokens: number;
  totalTokens: number;
  /** True when the whole caption matched contiguously with no skips. */
  exactText: boolean;
  /** Detected "Figure 1:" / "Table 1:" style prefix, if any. */
  prefix?: string;
  startTokenIndex: number;
}

export interface CaptionMatchOptions {
  /** Restrict search to these 1-based page numbers. */
  pages?: number[];
  /** Minimum token match ratio (default 0.72 for captions of 3+ tokens, 1 for shorter). */
  minScore?: number;
  /** Maximum matches returned per page (default 8). */
  maxMatchesPerPage?: number;
}

export interface PdfRowCell {
  x: number;
  top: number;
  width: number;
  height: number;
  text: string;
  items: PdfTextItem[];
}

export interface PdfTextRow {
  page: number;
  /** Shared baseline in top-left coordinates (mean of item baselines). */
  baselineTop: number;
  top: number;
  bottom: number;
  left: number;
  right: number;
  items: PdfTextItem[];
  text: string;
  /** Horizontal clusters (table cells / words) split on gaps > cellGap. */
  cells: PdfRowCell[];
}

export interface ColumnClassification {
  column: 'single' | 'double' | 'unknown';
  /** rect.width / full text width. */
  widthRatio: number;
  /** rect.width / single column width. */
  columnSpanRatio: number;
  crossesGutter: boolean;
}

/* ------------------------------------------------------------------ */
/* Rect + text helpers                                                 */
/* ------------------------------------------------------------------ */

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function roundRect(rect: PdfRect): PdfRect {
  return { x: round2(rect.x), y: round2(rect.y), width: round2(rect.width), height: round2(rect.height) };
}

export function emptyRect(): PdfRect {
  return { x: 0, y: 0, width: 0, height: 0 };
}

export function rectFromEdges(left: number, top: number, right: number, bottom: number): PdfRect {
  return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

export function rectRight(rect: PdfRect): number {
  return rect.x + rect.width;
}

export function rectBottom(rect: PdfRect): number {
  return rect.y + rect.height;
}

export function rectCenter(rect: PdfRect): { x: number; y: number } {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

export function rectUnion(rects: PdfRect[]): PdfRect {
  const valid = rects.filter((r) => r.width > 0 && r.height > 0);
  if (!valid.length) return emptyRect();
  const left = Math.min(...valid.map((r) => r.x));
  const top = Math.min(...valid.map((r) => r.y));
  const right = Math.max(...valid.map((r) => r.x + r.width));
  const bottom = Math.max(...valid.map((r) => r.y + r.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function rectsIntersect(a: PdfRect, b: PdfRect, tolerance = 0): boolean {
  return a.x < b.x + b.width + tolerance && a.x + a.width > b.x - tolerance && a.y < b.y + b.height + tolerance && a.y + a.height > b.y - tolerance;
}

export function rectIntersection(a: PdfRect, b: PdfRect): PdfRect | null {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** True when `inner` lies (almost) inside `outer` with the given tolerance. */
export function rectContains(outer: PdfRect, inner: PdfRect, tolerance = 1): boolean {
  return (
    inner.x >= outer.x - tolerance &&
    inner.y >= outer.y - tolerance &&
    inner.x + inner.width <= outer.x + outer.width + tolerance &&
    inner.y + inner.height <= outer.y + outer.height + tolerance
  );
}

export function rectOverlapRatioX(a: PdfRect, b: PdfRect): number {
  const left = Math.max(a.x, b.x);
  const right = Math.min(a.x + a.width, b.x + b.width);
  if (right <= left) return 0;
  const minWidth = Math.min(a.width, b.width);
  return minWidth > 0 ? (right - left) / minWidth : 0;
}

export function rectOverlapRatioY(a: PdfRect, b: PdfRect): number {
  const top = Math.max(a.y, b.y);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (bottom <= top) return 0;
  const minHeight = Math.min(a.height, b.height);
  return minHeight > 0 ? (bottom - top) / minHeight : 0;
}

export function rectGapX(a: PdfRect, b: PdfRect): number {
  if (a.x + a.width < b.x) return b.x - (a.x + a.width);
  if (b.x + b.width < a.x) return a.x - (b.x + b.width);
  return 0;
}

export function rectGapY(a: PdfRect, b: PdfRect): number {
  if (a.y + a.height < b.y) return b.y - (a.y + a.height);
  if (b.y + b.height < a.y) return a.y - (b.y + b.height);
  return 0;
}

/** Expand a rect by padding on each side. */
export function expandRect(rect: PdfRect, padX: number, padY = padX): PdfRect {
  return { x: rect.x - padX, y: rect.y - padY, width: Math.max(0, rect.width + padX * 2), height: Math.max(0, rect.height + padY * 2) };
}

/** Normalize text for caption matching: NFKC, quote/dash unify, lowercase, collapse spaces. */
export function normalizeMatchText(input: string): string {
  return String(input ?? '')
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\u00AD/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Tokenize text for fuzzy caption matching. Letters/digits only (Unicode
 * aware), so punctuation, dashes and inline math symbols (↑, ±, %) do not
 * break alignment between POM plain text and real PDF text runs.
 */
export function tokenizeMatchText(input: string): string[] {
  const normalized = normalizeMatchText(input);
  if (!normalized) return [];
  return normalized.split(/[^\p{L}\p{N}]+/u).filter((token) => token.length > 0);
}

/* ------------------------------------------------------------------ */
/* PDF matrix helpers                                                  */
/* ------------------------------------------------------------------ */

export type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function toMatrix(value: unknown): Matrix | null {
  if (!value) return null;
  const arr = Array.from(value as ArrayLike<number>);
  if (arr.length < 6) return null;
  const m = arr.slice(0, 6).map((n) => Number(n));
  if (m.some((n) => !Number.isFinite(n))) return null;
  return m as Matrix;
}

/** Multiply two PDF matrices: point -> n -> m (row-vector convention). */
export function multiplyMatrix(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

function applyMatrix(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

interface PdfBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function transformBox(m: Matrix, box: PdfBox): PdfBox {
  const corners: [number, number][] = [
    [box.x0, box.y0],
    [box.x1, box.y0],
    [box.x0, box.y1],
    [box.x1, box.y1],
  ];
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [x, y] of corners) {
    const [tx, ty] = applyMatrix(m, x, y);
    xs.push(tx);
    ys.push(ty);
  }
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** Convert a PDF bottom-left box to a top-left PdfRect on a page of pageHeight. */
function boxToTopLeftRect(box: PdfBox, pageHeight: number): PdfRect {
  return {
    x: round2(box.x0),
    y: round2(pageHeight - box.y1),
    width: round2(Math.max(0, box.x1 - box.x0)),
    height: round2(Math.max(0, box.y1 - box.y0)),
  };
}

function boxToPdfRect(box: PdfBox): { x: number; y: number; width: number; height: number } {
  return {
    x: round2(box.x0),
    y: round2(box.y0),
    width: round2(Math.max(0, box.x1 - box.x0)),
    height: round2(Math.max(0, box.y1 - box.y0)),
  };
}

/* ------------------------------------------------------------------ */
/* Text line + row clustering                                          */
/* ------------------------------------------------------------------ */

function itemsText(items: PdfTextItem[]): string {
  return items
    .map((item) => item.str)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Cluster text items into rows by shared baseline (top-left coordinates).
 * Items on the same page whose baselineTop differs by <= tolerance belong to
 * the same row. Within a row, items are split into cells wherever the
 * horizontal gap exceeds cellGap (default 10pt, suitable for table cells).
 */
export function clusterTextRows(
  items: PdfTextItem[],
  options: { baselineTolerance?: number; cellGap?: number; minTextLength?: number } = {},
): PdfTextRow[] {
  const tolerance = options.baselineTolerance ?? 2.5;
  const cellGap = options.cellGap ?? 10;
  const minTextLength = options.minTextLength ?? 1;
  const byPage = new Map<number, PdfTextItem[]>();
  for (const item of items) {
    if (!item.str || !item.str.trim()) continue;
    const list = byPage.get(item.page) ?? [];
    list.push(item);
    byPage.set(item.page, list);
  }
  const rows: PdfTextRow[] = [];
  for (const [page, pageItems] of [...byPage.entries()].sort((a, b) => a[0] - b[0])) {
    const sorted = [...pageItems].sort((a, b) => a.baselineTop - b.baselineTop || a.xTop - b.xTop);
    const groups: PdfTextItem[][] = [];
    for (const item of sorted) {
      const group = groups[groups.length - 1];
      if (group) {
        const meanBaseline = group.reduce((sum, it) => sum + it.baselineTop, 0) / group.length;
        if (Math.abs(item.baselineTop - meanBaseline) <= tolerance) {
          group.push(item);
          continue;
        }
      }
      groups.push([item]);
    }
    for (const group of groups) {
      if (!group.length) continue;
      const ordered = [...group].sort((a, b) => a.xTop - b.xTop);
      const rowItems = ordered;
      const text = itemsText(rowItems);
      if (text.length < minTextLength) continue;
      const baselineTop = rowItems.reduce((sum, it) => sum + it.baselineTop, 0) / rowItems.length;
      const top = Math.min(...rowItems.map((it) => it.yTop));
      const bottom = Math.max(...rowItems.map((it) => it.yTop + it.height));
      const left = Math.min(...rowItems.map((it) => it.xTop));
      const right = Math.max(...rowItems.map((it) => it.xTop + it.width));
      const cells: PdfRowCell[] = [];
      let current: PdfTextItem[] = [];
      let currentRight = Number.NEGATIVE_INFINITY;
      for (const item of rowItems) {
        if (current.length && item.xTop - currentRight > cellGap) {
          cells.push(makeRowCell(current, baselineTop));
          current = [];
        }
        current.push(item);
        currentRight = Math.max(currentRight, item.xTop + item.width);
      }
      if (current.length) cells.push(makeRowCell(current, baselineTop));
      rows.push({
        page,
        baselineTop: round2(baselineTop),
        top: round2(top),
        bottom: round2(bottom),
        left: round2(left),
        right: round2(right),
        items: rowItems,
        text,
        cells,
      });
    }
  }
  rows.sort((a, b) => a.page - b.page || a.baselineTop - b.baselineTop || a.left - b.left);
  return rows;
}

function makeRowCell(items: PdfTextItem[], baselineTop: number): PdfRowCell {
  const x = Math.min(...items.map((it) => it.xTop));
  const right = Math.max(...items.map((it) => it.xTop + it.width));
  const top = Math.min(...items.map((it) => it.yTop));
  const bottom = Math.max(...items.map((it) => it.yTop + it.height));
  return {
    x: round2(x),
    top: round2(top),
    width: round2(right - x),
    height: round2(bottom - top),
    text: itemsText(items),
    items,
  };
}

/* ------------------------------------------------------------------ */
/* Column layout detection                                             */
/* ------------------------------------------------------------------ */

const PAGE_NUMBER_RE = /^[0-9ivxlcdm]{1,5}$/i;
const BODY_MIN_HEIGHT = 5.5;
const BODY_MAX_HEIGHT = 22;

function isPageNumberItem(item: PdfTextItem, pageHeight: number): boolean {
  const trimmed = item.str.trim();
  if (!PAGE_NUMBER_RE.test(trimmed)) return false;
  // Page numbers sit in the top/bottom margin; body text can reach ~40pt from
  // the page edge, so only short numeric runs inside the margin band count.
  return item.baselineTop < 60 || item.baselineTop > pageHeight - 70;
}

function isBodyItem(item: PdfTextItem, pageHeight: number): boolean {
  if (!item.str || !item.str.trim()) return false;
  if (item.height < BODY_MIN_HEIGHT || item.height > BODY_MAX_HEIGHT) return false;
  if (isPageNumberItem(item, pageHeight)) return false;
  return true;
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)));
  return sorted[index];
}

/**
 * Detect one vs two column layout from the real text x-distribution.
 * Two-column evidence: many left-only and right-only text lines with
 * consistent column edges; single-column documents have lines that span the
 * page centre, so left/right-only line counts stay low.
 */
export function detectColumnLayout(geometry: { pages: Array<{ page: number; width: number; height: number; textItems: PdfTextItem[] }> }): PdfColumnLayout {
  const pages = geometry.pages;
  const first = pages[0] ?? { page: 1, width: 612, height: 792 };
  const pageWidth = first.width;
  const pageHeight = first.height;
  const fallback = (): PdfColumnLayout => {
    const left = 72;
    const right = Math.max(left + 100, pageWidth - 72);
    const width = right - left;
    return {
      pageWidth,
      pageHeight,
      textLeft: round2(left),
      textRight: round2(right),
      textTop: 72,
      textBottom: round2(pageHeight - 72),
      columns: 1,
      columnWidth: round2(width),
      gutter: 0,
      columnBounds: [{ x: round2(left), width: round2(width) }],
      pageLayout: 'one-column',
    };
  };
  if (!pages.length) return fallback();

  interface LineInfo {
    page: number;
    left: number;
    right: number;
    top: number;
    bottom: number;
    width: number;
    bottomLimit: number;
  }
  const lines: LineInfo[] = [];
  for (const page of pages) {
    const body = page.textItems.filter((item) => isBodyItem(item, page.height));
    const rows = clusterTextRows(body, { baselineTolerance: 2.5, cellGap: 1e9 });
    for (const row of rows) {
      if (row.text.replace(/\s+/g, '').length < 2) continue;
      lines.push({ page: row.page, left: row.left, right: row.right, top: row.top, bottom: row.bottom, width: row.right - row.left, bottomLimit: page.height });
    }
  }
  if (!lines.length) return fallback();

  const left = Math.max(0, percentile(lines.map((l) => l.left), 0.02));
  let right = Math.min(pageWidth, Math.max(...lines.map((l) => l.right)));
  const rawTextWidth = right - left;
  if (!Number.isFinite(rawTextWidth) || rawTextWidth < 80) return fallback();
  // Estimate the right text edge from centred elements (titles, author lines,
  // captions): LaTeX centres them inside the text area, so when several lines
  // share a centre C away from the left edge, textRight = 2*C - textLeft. This
  // recovers the true text width for documents whose body lines are short
  // (no line reaches the right margin).
  {
    const centres: number[] = [];
    for (const line of lines) {
      if (line.left > left + 15 && line.right < right - 15 && line.width >= 40) {
        centres.push((line.left + line.right) / 2);
      }
    }
    if (centres.length) {
      let bestCentre = 0;
      let bestCount = 0;
      for (const centre of centres) {
        let count = 0;
        let sum = 0;
        for (const other of centres) {
          if (Math.abs(other - centre) <= 4) {
            count += 1;
            sum += other;
          }
        }
        if (count > bestCount) {
          bestCount = count;
          bestCentre = sum / count;
        }
      }
      const pageCentre = pageWidth / 2;
      if (bestCount >= 2 && Math.abs(bestCentre - pageCentre) <= 0.08 * pageWidth) {
        const symmetricRight = 2 * bestCentre - left;
        if (symmetricRight > right && symmetricRight - right <= 0.12 * pageWidth) right = Math.min(pageWidth, symmetricRight);
      }
    }
  }
  const textWidth = right - left;
  const insideLines = lines.filter((l) => l.left >= left - 2);
  const top = Math.min(...insideLines.map((l) => l.top));
  const textBottom = Math.max(...insideLines.map((l) => l.bottom));

  // Per-page left-only / right-only line tally.
  let best: { page: number; leftCount: number; rightCount: number; leftRights: number[]; rightLefts: number[]; leftCounts: number[]; rightCounts: number[] } | null = null;
  for (const page of pages) {
    const pageLines = lines.filter((l) => l.page === page.page);
    if (pageLines.length < 4) continue;
    const leftRights: number[] = [];
    const rightLefts: number[] = [];
    for (const line of pageLines) {
      if (line.width > 0.64 * textWidth) continue;
      const leftish = line.right <= left + 0.58 * textWidth;
      const rightish = line.left >= left + 0.42 * textWidth;
      if (leftish && !rightish) leftRights.push(line.right);
      else if (rightish && !leftish) rightLefts.push(line.left);
    }
    if (leftRights.length < 2 || rightLefts.length < 2) continue;
    // Cluster check: the column edges must be consistent (mode ± tolerance).
    const leftMode = percentile(leftRights, 0.95);
    const rightMode = percentile(rightLefts, 0.05);
    const leftCluster = leftRights.filter((v) => Math.abs(v - leftMode) <= 12).length;
    const rightCluster = rightLefts.filter((v) => Math.abs(v - rightMode) <= 12).length;
    const offset = rightMode - left;
    const plausible = offset >= 0.34 * textWidth && offset <= 0.66 * textWidth && Math.abs(leftMode - left - offset) <= 0.16 * textWidth;
    if (!plausible || leftCluster < 3 || rightCluster < 3) continue;
    const score = Math.min(leftCluster, rightCluster);
    if (!best || score > Math.min(best.leftCount, best.rightCount)) {
      best = {
        page: page.page,
        leftCount: leftCluster,
        rightCount: rightCluster,
        leftRights,
        rightLefts,
        leftCounts: [leftCluster],
        rightCounts: [rightCluster],
      };
    }
  }

  if (best) {
    // Aggregate edges across the whole document once two-column layout is confirmed.
    const leftRights: number[] = [];
    const rightLefts: number[] = [];
    for (const line of lines) {
      if (line.width > 0.64 * textWidth) continue;
      const leftish = line.right <= left + 0.58 * textWidth;
      const rightish = line.left >= left + 0.42 * textWidth;
      if (leftish && !rightish) leftRights.push(line.right);
      else if (rightish && !leftish) rightLefts.push(line.left);
    }
    const leftRight = Math.min(right, Math.max(left + 0.35 * textWidth, percentile(leftRights, 0.95)));
    const rightLeft = Math.max(left, Math.min(right - 0.35 * textWidth, percentile(rightLefts, 0.05)));
    const gutter = Math.max(0, round2(rightLeft - leftRight));
    const col0Width = round2(leftRight - left);
    const col1Width = round2(right - rightLeft);
    const columnWidth = round2((col0Width + col1Width) / 2);
    return {
      pageWidth,
      pageHeight,
      textLeft: round2(left),
      textRight: round2(right),
      textTop: round2(top),
      textBottom: round2(textBottom),
      columns: 2,
      columnWidth,
      gutter,
      columnBounds: [
        { x: round2(left), width: col0Width },
        { x: round2(rightLeft), width: col1Width },
      ],
      pageLayout: 'two-column',
    };
  }

  return {
    pageWidth,
    pageHeight,
    textLeft: round2(left),
    textRight: round2(right),
    textTop: round2(top),
    textBottom: round2(textBottom),
    columns: 1,
    columnWidth: round2(textWidth),
    gutter: 0,
    columnBounds: [{ x: round2(left), width: round2(textWidth) }],
    pageLayout: 'one-column',
  };
}

/**
 * Classify a measured float rectangle against the detected column layout.
 * - one-column documents: the only column is the full text area; every float
 *   occupies that single column (sourceColumns double is not a mismatch
 *   because starred and unstarred floats render identically in one column);
 * - two-column documents: crossing the gutter / widthRatio >= 0.8 means the
 *   float spans both columns; fitting one column means single.
 */
export function classifyRectColumn(rect: PdfRect, layout: PdfColumnLayout): ColumnClassification {
  const textWidth = Math.max(1, layout.textRight - layout.textLeft);
  const columnWidth = Math.max(1, layout.columnWidth);
  const widthRatio = rect.width / textWidth;
  const columnSpanRatio = rect.width / columnWidth;
  if (layout.columns === 1) {
    const inside = rect.x >= layout.textLeft - 10 && rect.x + rect.width <= layout.textRight + 10;
    return { column: inside ? 'single' : 'unknown', widthRatio, columnSpanRatio, crossesGutter: false };
  }
  const col0 = layout.columnBounds[0];
  const col1 = layout.columnBounds[1] ?? { x: layout.textLeft + layout.columnWidth + layout.gutter, width: layout.columnWidth };
  const gutterLeft = col0.x + col0.width;
  const gutterRight = col1.x;
  const left = rect.x;
  const right = rect.x + rect.width;
  const crossesGutter = left < gutterLeft - 4 && right > gutterRight + 4;
  const fitsCol0 = left >= col0.x - 8 && right <= col0.x + col0.width + 8;
  const fitsCol1 = left >= col1.x - 8 && right <= col1.x + col1.width + 8;
  let column: 'single' | 'double' | 'unknown';
  if (crossesGutter || widthRatio >= 0.8 || columnSpanRatio >= 1.55) column = 'double';
  else if (fitsCol0 || fitsCol1 || columnSpanRatio <= 1.15) column = 'single';
  else column = 'unknown';
  return { column, widthRatio, columnSpanRatio, crossesGutter };
}

/* ------------------------------------------------------------------ */
/* Caption matching                                                    */
/* ------------------------------------------------------------------ */

interface PageToken {
  text: string;
  itemIndex: number;
}

/** Build a token stream for a page in content-stream order. */
export function buildPageTokens(items: PdfTextItem[]): PageToken[] {
  const tokens: PageToken[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item.str || !item.str.trim()) continue;
    for (const token of tokenizeMatchText(item.str)) tokens.push({ text: token, itemIndex: i });
  }
  return tokens;
}

interface TokenAlignment {
  start: number;
  end: number;
  matchedPage: number[];
  matchedCaption: number[];
  score: number;
  exact: boolean;
  firstTokenIndex: number;
}

function alignAt(pageTokens: PageToken[], captionTokens: string[], start: number): TokenAlignment {
  const total = captionTokens.length;
  const maxMissing = Math.max(2, Math.floor(total * 0.3));
  const maxPageSkips = Math.max(8, Math.min(20, total));
  let pi = start;
  let ci = 0;
  let pageSkips = 0;
  let missing = 0;
  const matchedPage: number[] = [];
  const matchedCaption: number[] = [];
  while (ci < total && pi < pageTokens.length) {
    if (pageTokens[pi].text === captionTokens[ci]) {
      matchedPage.push(pi);
      matchedCaption.push(ci);
      ci += 1;
      pi += 1;
      continue;
    }
    // Word hyphenated across a line break: "segmen-" + "tation" tokenizes to
    // two page tokens; match the concatenation against one caption token.
    if (pi + 1 < pageTokens.length && pageTokens[pi].text + pageTokens[pi + 1].text === captionTokens[ci]) {
      matchedPage.push(pi, pi + 1);
      matchedCaption.push(ci);
      ci += 1;
      pi += 2;
      continue;
    }
    // Page noise between caption tokens (inline symbols / split runs): look ahead.
    let pageLook = -1;
    for (let k = 1; k <= 4 && pi + k < pageTokens.length; k += 1) {
      if (pageTokens[pi + k].text === captionTokens[ci]) {
        pageLook = k;
        break;
      }
    }
    if (pageLook > 0 && pageSkips + pageLook <= maxPageSkips) {
      pageSkips += pageLook;
      pi += pageLook;
      continue;
    }
    // Caption token missing from the PDF text: look ahead in the caption.
    let captionLook = -1;
    for (let k = 1; k <= 2 && ci + k < total; k += 1) {
      if (pageTokens[pi].text === captionTokens[ci + k]) {
        captionLook = k;
        break;
      }
    }
    if (captionLook > 0 && missing + captionLook <= maxMissing) {
      missing += captionLook;
      ci += captionLook;
      continue;
    }
    break;
  }
  const matched = matchedPage.length;
  const score = total > 0 ? matched / total : 0;
  const exact = matched === total && pageSkips === 0 && missing === 0;
  return {
    start,
    end: matchedPage.length ? matchedPage[matchedPage.length - 1] : start,
    matchedPage,
    matchedCaption,
    score,
    exact,
    firstTokenIndex: matchedCaption.length ? matchedCaption[0] : 0,
  };
}

interface PageAlignment {
  page: number;
  pageItems: PdfTextItem[];
  pageTokens: PageToken[];
  alignments: TokenAlignment[];
}

function alignPage(page: number, pageItems: PdfTextItem[], captionTokens: string[], minScore: number): PageAlignment {
  const pageTokens = buildPageTokens(pageItems);
  const total = captionTokens.length;
  const first = captionTokens[0];
  // A distinctive anchor token constrains candidate start positions.
  let anchorIdx = 0;
  for (let i = 0; i < Math.min(total, 6); i += 1) {
    if (captionTokens[i].length >= 4) {
      anchorIdx = i;
      break;
    }
  }
  const anchor = captionTokens[anchorIdx];
  const candidates: number[] = [];
  for (let p = 0; p < pageTokens.length; p += 1) {
    if (pageTokens[p].text !== first) continue;
    if (anchorIdx === 0) {
      candidates.push(p);
      continue;
    }
    let found = false;
    for (let q = p + 1; q < Math.min(pageTokens.length, p + anchorIdx + 6); q += 1) {
      if (pageTokens[q].text === anchor) {
        found = true;
        break;
      }
    }
    if (found) candidates.push(p);
  }
  const raw: TokenAlignment[] = [];
  for (const start of candidates) {
    const alignment = alignAt(pageTokens, captionTokens, start);
    if (alignment.score >= minScore && alignment.matchedPage.length >= Math.min(total, 2)) {
      if (alignment.firstTokenIndex <= 1) raw.push(alignment);
    }
  }
  raw.sort((a, b) => b.score - a.score || b.matchedPage.length - a.matchedPage.length || a.start - b.start);
  const kept: TokenAlignment[] = [];
  for (const alignment of raw) {
    if (kept.some((other) => !(alignment.end + 1 < other.start || alignment.start > other.end + 1))) continue;
    kept.push(alignment);
  }
  kept.sort((a, b) => a.start - b.start);
  return { page, pageItems, pageTokens, alignments: kept };
}

const CAPTION_PREFIX_RE = /^((?:figure|fig\.?|table|tab\.?)\s*\d+\s*[:.])/i;

function buildCaptionMatch(alignment: PageAlignment, tokenAlignment: TokenAlignment, captionTokens: string[]): CaptionMatch {
  const { pageItems, pageTokens } = alignment;
  const matchedItemIndices = new Set<number>();
  for (const pi of tokenAlignment.matchedPage) {
    const itemIndex = pageTokens[pi]?.itemIndex;
    if (typeof itemIndex === 'number' && itemIndex >= 0 && itemIndex < pageItems.length) matchedItemIndices.add(itemIndex);
  }
  const firstPageToken = tokenAlignment.matchedPage[0];
  const firstItemIndex = pageTokens[firstPageToken]?.itemIndex ?? 0;
  const firstItem = pageItems[firstItemIndex];

  // Prefix expansion: tokens immediately left of the first matched token on the
  // same baseline that read like "Figure 1:" / "Table 1:".
  let prefixTokens: number[] = [];
  {
    const backwards: number[] = [];
    for (let p = firstPageToken - 1; p >= 0 && backwards.length < 4; p -= 1) {
      const token = pageTokens[p];
      const item = pageItems[token.itemIndex];
      if (!item) break;
      if (Math.abs(item.baselineTop - firstItem.baselineTop) > 3) break;
      if (firstItem.xTop - (item.xTop + item.width) > 90) break;
      backwards.unshift(p);
      const texts = backwards.map((idx) => pageTokens[idx].text);
      if (/^(figure|fig|table|tab)$/.test(texts[0]) && texts.length >= 2 && /^\d+$/.test(texts[1])) {
        prefixTokens = backwards;
        break;
      }
    }
    // Do not claim the previous caption's tail as a prefix.
    if (prefixTokens.length) {
      for (const p of prefixTokens) {
        const item = pageItems[pageTokens[p].itemIndex];
        if (item && firstItem.xTop - (item.xTop + item.width) > 90) prefixTokens = [];
      }
    }
  }
  for (const p of prefixTokens) {
    const itemIndex = pageTokens[p]?.itemIndex;
    if (typeof itemIndex === 'number') matchedItemIndices.add(itemIndex);
  }

  const baseMatched = [...matchedItemIndices].sort((a, b) => a - b).map((idx) => pageItems[idx]);
  // Baseline groups touched by the matched items.
  const baselineGroups: { baseline: number; items: PdfTextItem[] }[] = [];
  for (const item of baseMatched) {
    let group = baselineGroups.find((g) => Math.abs(g.baseline - item.baselineTop) <= 3);
    if (!group) {
      group = { baseline: item.baselineTop, items: [] };
      baselineGroups.push(group);
    }
    group.items.push(item);
  }
  // Include same-line items that sit between the leftmost and rightmost matched
  // items (e.g., an inline math run or a bold run split into its own item).
  for (const group of baselineGroups) {
    const lineLeft = Math.min(...group.items.map((it) => it.xTop));
    const lineRight = Math.max(...group.items.map((it) => it.xTop + it.width));
    for (const item of pageItems) {
      if (Math.abs(item.baselineTop - group.baseline) > 3) continue;
      const right = item.xTop + item.width;
      // Only items overlapping the matched span; keep prefix items already included.
      if (item.xTop >= lineLeft - 1 && right <= lineRight + 2) {
        matchedItemIndices.add(pageItems.indexOf(item));
      }
    }
  }
  const finalItems = [...matchedItemIndices]
    .filter((idx) => idx >= 0)
    .sort((a, b) => a - b)
    .map((idx) => pageItems[idx])
    .filter((item, index, arr) => arr.indexOf(item) === index);

  // Text lines from final items (by baseline).
  const lineGroups: { baseline: number; items: PdfTextItem[] }[] = [];
  for (const item of finalItems) {
    if (!item.str || !item.str.trim()) continue;
    let group = lineGroups.find((g) => Math.abs(g.baseline - item.baselineTop) <= 3);
    if (!group) {
      group = { baseline: item.baselineTop, items: [] };
      lineGroups.push(group);
    }
    group.items.push(item);
  }
  lineGroups.sort((a, b) => a.baseline - b.baseline);
  const lines = lineGroups.map((group) => {
    const ordered = [...group.items].sort((a, b) => a.xTop - b.xTop);
    return {
      baselineTop: round2(ordered.reduce((sum, it) => sum + it.baselineTop, 0) / ordered.length),
      top: round2(Math.min(...ordered.map((it) => it.yTop))),
      bottom: round2(Math.max(...ordered.map((it) => it.yTop + it.height))),
      left: round2(Math.min(...ordered.map((it) => it.xTop))),
      right: round2(Math.max(...ordered.map((it) => it.xTop + it.width))),
      text: itemsText(ordered),
    };
  });
  const rect = rectUnion(lines.map((line) => ({ x: line.left, y: line.top, width: line.right - line.left, height: line.bottom - line.top })));
  const firstLineText = lines[0]?.text ?? '';
  const prefixMatch = CAPTION_PREFIX_RE.exec(firstLineText)?.[1];
  return {
    page: alignment.page,
    rect: roundRect(rect),
    lines,
    items: finalItems,
    score: Math.round(tokenAlignment.score * 1000) / 1000,
    matchedTokens: tokenAlignment.matchedPage.length,
    totalTokens: captionTokens.length,
    exactText: tokenAlignment.exact,
    ...(prefixMatch ? { prefix: prefixMatch.trim() } : {}),
    startTokenIndex: tokenAlignment.start,
  };
}

/**
 * Find one or more occurrences of caption/text in the real PDF text.
 * Captions may wrap across lines and contain inline bold/italic runs; the
 * matcher aligns normalized tokens in content order and returns the measured
 * bounding rectangle of the matched runs (including the "Figure N:" prefix).
 */
export function findCaptionMatches(geometry: PdfGeometry, text: string, options: CaptionMatchOptions = {}): CaptionMatch[] {
  const captionTokens = tokenizeMatchText(text);
  if (!captionTokens.length) return [];
  const minScore = options.minScore ?? (captionTokens.length <= 2 ? 1 : captionTokens.length <= 4 ? 0.85 : 0.72);
  const pageFilter = options.pages && options.pages.length ? new Set(options.pages) : null;
  const maxPerPage = options.maxMatchesPerPage ?? 8;
  const matches: CaptionMatch[] = [];
  for (const page of geometry.pages) {
    if (pageFilter && !pageFilter.has(page.page)) continue;
    const alignment = alignPage(page.page, page.textItems, captionTokens, minScore);
    let count = 0;
    for (const tokenAlignment of alignment.alignments) {
      if (count >= maxPerPage) break;
      const match = buildCaptionMatch(alignment, tokenAlignment, captionTokens);
      if (match.rect.width <= 0 || match.rect.height <= 0) continue;
      matches.push(match);
      count += 1;
    }
  }
  matches.sort((a, b) => a.page - b.page || a.rect.y - b.rect.y || b.score - a.score);
  return matches;
}

/** Generic text search over the real PDF text (same token alignment as captions). */
export function searchTextInGeometry(geometry: PdfGeometry, text: string, options: CaptionMatchOptions = {}): CaptionMatch[] {
  return findCaptionMatches(geometry, text, options);
}

/* ------------------------------------------------------------------ */
/* PDF extraction                                                      */
/* ------------------------------------------------------------------ */

const IMAGE_OPS = new Set<number>();
let opsTable: Record<string, number> | null = null;

function ops(): Record<string, number> {
  if (!opsTable) {
    opsTable = pdfjs.OPS as unknown as Record<string, number>;
  }
  return opsTable;
}

function imageOpSet(): Set<number> {
  if (IMAGE_OPS.size === 0) {
    const table = ops();
    for (const name of [
      'paintImageXObject',
      'paintInlineImageXObject',
      'paintImageMaskXObject',
      'paintImageXObjectRepeat',
      'paintImageMaskXObjectRepeat',
      'paintInlineImageXObjectGroup',
      'paintImageMaskXObjectGroup',
      'paintSolidColorImageMask',
    ]) {
      const value = table[name];
      if (typeof value === 'number') IMAGE_OPS.add(value);
    }
  }
  return IMAGE_OPS;
}

interface RawPageOps {
  images: PdfGraphicRect[];
  forms: PdfGraphicRect[];
  rules: PdfRuleRect[];
}

function extractPageGraphics(
  fnArray: ArrayLike<number>,
  argsArray: ArrayLike<unknown>,
  pageNumber: number,
  pageHeight: number,
): RawPageOps {
  const table = ops();
  const opSave = table.save;
  const opRestore = table.restore;
  const opTransform = table.transform;
  const opFormBegin = table.paintFormXObjectBegin;
  const opFormEnd = table.paintFormXObjectEnd;
  const opConstructPath = table.constructPath;
  const opSetLineWidth = table.setLineWidth;
  const imageOps = imageOpSet();

  let ctm: Matrix = [...IDENTITY] as Matrix;
  const saveStack: Matrix[] = [];
  const formStack: Matrix[] = [];
  let formDepth = 0;
  let lineWidth = 1;
  const images: PdfGraphicRect[] = [];
  const forms: PdfGraphicRect[] = [];
  const rules: PdfRuleRect[] = [];

  const unitBox: PdfBox = { x0: 0, y0: 0, x1: 1, y1: 1 };
  const pushImage = (boxPdf: PdfBox, naturalWidth?: number, naturalHeight?: number): void => {
    const rect = boxToTopLeftRect(boxPdf, pageHeight);
    if (rect.width <= 0.05 || rect.height <= 0.05) return;
    images.push({
      page: pageNumber,
      kind: 'image',
      rect,
      pdfRect: boxToPdfRect(boxPdf),
      ...(naturalWidth !== undefined ? { naturalWidth } : {}),
      ...(naturalHeight !== undefined ? { naturalHeight } : {}),
      depth: formDepth,
      insideForm: formDepth > 0,
    });
  };

  for (let i = 0; i < fnArray.length; i += 1) {
    const fn = fnArray[i];
    const args = argsArray[i] as unknown;
    if (fn === opSave) {
      saveStack.push([...ctm] as Matrix);
      continue;
    }
    if (fn === opRestore) {
      ctm = saveStack.pop() ?? ([...IDENTITY] as Matrix);
      continue;
    }
    if (fn === opTransform) {
      const matrix = toMatrix(args);
      if (matrix) ctm = multiplyMatrix(ctm, matrix);
      continue;
    }
    if (fn === opSetLineWidth && Array.isArray(args) && Number.isFinite(Number(args[0]))) {
      lineWidth = Math.max(0.05, Number(args[0]));
      continue;
    }
    if (fn === opFormBegin) {
      const list = Array.isArray(args) ? args : [];
      const matrix = toMatrix(list[0]);
      const bboxRaw = list[1];
      formStack.push([...ctm] as Matrix);
      formDepth += 1;
      if (matrix) ctm = multiplyMatrix(ctm, matrix);
      if (bboxRaw) {
        const bboxArr = Array.from(bboxRaw as ArrayLike<number>);
        if (bboxArr.length >= 4) {
          const bbox: PdfBox = {
            x0: Math.min(bboxArr[0], bboxArr[2]),
            y0: Math.min(bboxArr[1], bboxArr[3]),
            x1: Math.max(bboxArr[0], bboxArr[2]),
            y1: Math.max(bboxArr[1], bboxArr[3]),
          };
          const pdfBox = transformBox(ctm, bbox);
          const rect = boxToTopLeftRect(pdfBox, pageHeight);
          if (rect.width > 2 && rect.height > 2) {
            forms.push({
              page: pageNumber,
              kind: 'form',
              rect,
              pdfRect: boxToPdfRect(pdfBox),
              naturalWidth: round2(bbox.x1 - bbox.x0),
              naturalHeight: round2(bbox.y1 - bbox.y0),
              depth: formDepth,
              insideForm: formDepth > 1,
            });
          }
        }
      }
      continue;
    }
    if (fn === opFormEnd) {
      formDepth = Math.max(0, formDepth - 1);
      ctm = formStack.pop() ?? ctm;
      continue;
    }
    if (imageOps.has(fn)) {
      if (fn === table.paintImageXObjectRepeat || fn === table.paintImageMaskXObjectRepeat) {
        const list = Array.isArray(args) ? args : [];
        const scaleX = Number(list[1]) || 1;
        const scaleY = Number(list[2]) || 1;
        const positions = Array.from((list[3] ?? []) as ArrayLike<number>);
        for (let k = 0; k + 1 < positions.length; k += 2) {
          const px = Number(positions[k]);
          const py = Number(positions[k + 1]);
          const box = transformBox(ctm, { x0: px, y0: py, x1: px + scaleX, y1: py + scaleY });
          pushImage(box);
        }
        continue;
      }
      if (fn === table.paintInlineImageXObjectGroup) {
        const list = Array.isArray(args) ? args : [];
        const map = Array.isArray(list[1]) ? (list[1] as Array<{ transform?: number[] }>) : [];
        if (map.length) {
          for (const entry of map) {
            if (entry && Array.isArray(entry.transform)) {
              const m = toMatrix(entry.transform);
              if (m) {
                const box = transformBox(multiplyMatrix(ctm, m), unitBox);
                pushImage(box);
              }
            }
          }
        } else {
          pushImage(transformBox(ctm, unitBox));
        }
        continue;
      }
      // paintImageXObject / paintInlineImageXObject / paintImageMaskXObject / groups
      const list = Array.isArray(args) ? args : [];
      const naturalWidth = Number(list[1]);
      const naturalHeight = Number(list[2]);
      pushImage(
        transformBox(ctm, unitBox),
        Number.isFinite(naturalWidth) && naturalWidth > 0 ? naturalWidth : undefined,
        Number.isFinite(naturalHeight) && naturalHeight > 0 ? naturalHeight : undefined,
      );
      continue;
    }
    if (fn === opConstructPath && formDepth === 0) {
      const list = Array.isArray(args) ? args : [];
      const minMaxRaw = list[2];
      if (!minMaxRaw) continue;
      const mm = Array.from(minMaxRaw as ArrayLike<number>);
      if (mm.length < 4 || mm.some((n) => !Number.isFinite(Number(n)))) continue;
      const localBox: PdfBox = {
        x0: Math.min(mm[0], mm[2]),
        y0: Math.min(mm[1], mm[3]),
        x1: Math.max(mm[0], mm[2]),
        y1: Math.max(mm[1], mm[3]),
      };
      const pdfBox = transformBox(ctm, localBox);
      const width = pdfBox.x1 - pdfBox.x0;
      const height = pdfBox.y1 - pdfBox.y0;
      const scaleY = Math.hypot(ctm[2], ctm[3]);
      const stroke = Math.max(0.2, lineWidth * (Number.isFinite(scaleY) && scaleY > 0 ? scaleY : 1));
      const horizontal = width >= 12 && height <= 3 + stroke;
      const vertical = height >= 12 && width <= 3 + stroke;
      if (horizontal || vertical) {
        const thickness = horizontal ? Math.max(height, stroke) : Math.max(width, stroke);
        const padded: PdfBox = horizontal
          ? { x0: pdfBox.x0, x1: pdfBox.x1, y0: pdfBox.y0 - thickness / 2, y1: pdfBox.y1 + thickness / 2 }
          : { x0: pdfBox.x0 - thickness / 2, x1: pdfBox.x1 + thickness / 2, y0: pdfBox.y0, y1: pdfBox.y1 };
        const rect = boxToTopLeftRect(padded, pageHeight);
        if (rect.width > 0 && rect.height > 0) rules.push({ page: pageNumber, rect, horizontal, thickness: round2(thickness) });
      }
    }
  }
  return { images, forms, rules };
}

/**
 * Extract real page geometry from a compiled PDF using pdfjs-dist in Node
 * (no worker, no rendering). Fast enough for interactive mapping: text and
 * operator lists are fetched concurrently per page.
 */
export async function extractPdfGeometry(input: Uint8Array | Buffer): Promise<PdfGeometry> {
  const startedAt = Date.now();
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (bytes.length < 8 || bytes.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error('Input is not a valid PDF document.');
  }
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    disableFontFace: true,
    verbosity: 0,
  });
  const doc = await loadingTask.promise;
  try {
    const pages: PdfPageGeometry[] = [];
    const pageSizes: PdfPageSize[] = [];
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const width = round2(viewport.width);
      const height = round2(viewport.height);
      const [content, operatorList] = await Promise.all([page.getTextContent(), page.getOperatorList()]);
      const textItems: PdfTextItem[] = [];
      for (const rawItem of content.items) {
        if (!('str' in rawItem)) continue;
        const item = rawItem as { str: string; transform?: number[]; width?: number; height?: number; fontName?: string };
        const str = String(item.str ?? '');
        if (!str.trim()) continue;
        const transform = item.transform ?? [1, 0, 0, 1, 0, 0];
        const x = Number(transform[4] ?? 0);
        const y = Number(transform[5] ?? 0);
        const itemHeight = Number(item.height ?? 0);
        const itemWidth = Number(item.width ?? 0);
        const baselineTop = height - y;
        textItems.push({
          page: pageNumber,
          str,
          x: round2(x),
          y: round2(y),
          width: round2(itemWidth),
          height: round2(itemHeight),
          fontName: String(item.fontName ?? ''),
          xTop: round2(x),
          yTop: round2(baselineTop - itemHeight),
          baselineTop: round2(baselineTop),
        });
      }
      const graphics = extractPageGraphics(operatorList.fnArray, operatorList.argsArray, pageNumber, height);
      const images = graphics.images.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
      const forms = graphics.forms.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
      const rules = graphics.rules.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
      const allGraphics = [...images, ...forms].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
      const pageText = textItems
        .map((item) => item.str)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      pages.push({
        page: pageNumber,
        width,
        height,
        textItems,
        images,
        forms,
        graphics: allGraphics,
        rules,
        text: pageText,
      });
      pageSizes.push({ page: pageNumber, width, height });
    }
    const geometry: PdfGeometry = {
      pageCount: pages.length,
      pages,
      pageSizes,
      textItems: pages.flatMap((page) => page.textItems),
      images: pages.flatMap((page) => page.images),
      forms: pages.flatMap((page) => page.forms),
      graphics: pages.flatMap((page) => page.graphics),
      rules: pages.flatMap((page) => page.rules),
      layout: detectColumnLayout({ pages }),
      extractedAt: new Date().toISOString(),
      durationMs: 0,
    };
    geometry.durationMs = Date.now() - startedAt;
    return geometry;
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}
