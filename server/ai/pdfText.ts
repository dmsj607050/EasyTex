/**
 * EasyTex V0.4 — PDF literature text extraction and chunking.
 *
 * Extracts positioned text from a literature PDF with pdfjs-dist (legacy Node
 * build, no worker / no rendering), recovers academic reading order and emits
 * page texts plus overlapping, section-aware document chunks for the local
 * full-text knowledge base.
 *
 * What is real and what is heuristic:
 * - Text, page numbers, page sizes, fonts and PDF metadata are measured from
 *   the PDF itself. Nothing is fabricated: a PDF without extractable text is
 *   reported as `needs-ocr` with zero chunks; an unparseable PDF as
 *   `unavailable`.
 * - Reading order is a heuristic for conventional one/two-column papers:
 *   lines are grouped by baseline, a baseline group is split at the column
 *   gutter, columns are ordered left-then-right, full-width title/span lines
 *   are emitted in vertical order. Three-column layouts, sidebars, rotated
 *   text and full-width mid-page floats are NOT modelled.
 * - Running headers/footers are removed conservatively: only marginal lines
 *   (top/bottom 6% of the page) that repeat on several pages or are pure page
 *   numbers are dropped. Unique marginal text is kept.
 * - Hyphenated line breaks are joined only when safe: a suffix that is a
 *   common standalone English word keeps its hyphen (`retrieval-augmented`);
 *   fragments (`represen-` + `tation`) are joined. The word lists are small
 *   heuristics, not a dictionary.
 * - Chunk text is always a contiguous slice of the extracted page text:
 *   `chunk.text === fullText.slice(chunk.charStart, chunk.charEnd)`.
 *
 * Security: PDF content is untrusted data. This module never executes,
 * evaluates or follows text found in the document; pdfjs only extracts text
 * metrics and page metadata; output strings are data only.
 */
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type {
  DocumentChunk,
  DocumentContentType,
  DocumentPageText,
  LiteratureExtractionStats,
  LiteratureTextStatus,
} from '../../shared/aiContracts';

/* ------------------------------------------------------------------ */
/* Public constants and types                                          */
/* ------------------------------------------------------------------ */

/** Version of the extraction + chunking algorithm; stored on every chunk. */
export const PDF_INDEX_VERSION = 1;
/** Below this many letters/digits of extracted text a PDF is treated as needing OCR. */
export const MIN_EXTRACTABLE_ALNUM = 40;
/** Target / hard limits for server-side paragraph chunks (characters). */
export const CHUNK_TARGET_MAX = 1100;
export const CHUNK_TARGET_MIN = 700;
export const CHUNK_OVERLAP_MAX = 220;

export interface PdfDocumentMetadata {
  title?: string;
  authors?: string[];
  year?: number;
  subject?: string;
  keywords?: string[];
  creator?: string;
  producer?: string;
  creationDate?: string;
}

export interface ExtractLiteraturePdfOptions {
  projectId: string;
  literatureId: string;
  pdfSha256: string;
  /** Defaults to PDF_INDEX_VERSION. */
  indexVersion?: number;
}

export interface PdfExtractionResult {
  pageCount: number;
  textStatus: LiteratureTextStatus;
  pages: DocumentPageText[];
  chunks: DocumentChunk[];
  stats: LiteratureExtractionStats;
  metadata: PdfDocumentMetadata;
  warnings: string[];
  textChars: number;
}

/* ------------------------------------------------------------------ */
/* Hyphenation heuristics (small word lists, conservative)            */
/* ------------------------------------------------------------------ */

/** Standalone English words that make a suffix look like a compound half. */
const COMMON_WORDS = new Set(
  (
    'a an the and or nor but for so yet of to in on at by from with without within into onto upon ' +
    'is are was were be been being am do does did done have has had having can could will would shall should may might must not no yes ' +
    'all any each every both few many much more most less least other another such same own so than too very just only also then now here there ' +
    'when where why how what which who whom whose this that these those it its they them their we us our you your he him his she her i me my ' +
    'edge work based guided aware level free specific driven oriented scale shot source tuning trained formed friendly effective quality rank ' +
    'term ended loop modal image images text speech net wise like wide type time rate line form mark port put set up down out over under side way ' +
    'end start hand made built ready rich poor heavy light deep long short high low new old first second third one two three four five six seven eight nine ten ' +
    'to of the and or for with from by as at is are was were be been has have had do does did can could should would may might will shall not no ' +
    'state art model models data task tasks domain domains language languages vision graph graphs learning training inference retrieval search generation writing ' +
    'paper papers document documents attention memory efficient robust general generalized supervised unsupervised prompt prompted augmented ' +
    'cross self human real world open close closed further furthermore however therefore moreover nevertheless nonetheless otherwise somehow anywhere everywhere nowhere somewhere ' +
    'toward towards against between among around about across along behind below beneath beside beyond during except inside outside since until while whereas whether although though because before after above under over off on up down out in by for from to of with at as ' +
    'large small multi high low full part free open source closed loop aware level column columns row rows table figure paper scene object objects'
  )
    .split(/\s+/)
    .filter(Boolean),
);

/** Prefixes that usually glue onto the following word when broken at a line end. */
const JOIN_PREFIXES = new Set(
  (
    'pre post non un re over under multi sub auto inter intra micro macro meta hyper ultra mis dis anti bi tri pro ' +
    'some any every with out through where there here how what when who may can could would should other no'
  )
    .split(/\s+/)
    .filter(Boolean),
);

/**
 * Decide whether a word broken at a line end (`prefix-` / `suffix`) should be
 * joined without the hyphen. Returns false when the hyphen is likely a real
 * compound hyphen and must be preserved.
 */
export function shouldJoinHyphenatedWord(prefixWord: string, suffix: string): boolean {
  const p = prefixWord.toLowerCase();
  const s = suffix.toLowerCase();
  if (p.length < 2 || s.length < 2 || !/^[a-z]+$/.test(p) || !/^[a-z]+$/.test(s)) return false;
  // A suffix that is not a standalone word is almost certainly a fragment.
  if (!COMMON_WORDS.has(s)) return true;
  // Known glue prefixes and two-letter prefixes form one word.
  if (JOIN_PREFIXES.has(p) || p.length <= 2) return true;
  // If the prefix itself is not a word, the hyphen came from hyphenation.
  if (!COMMON_WORDS.has(p)) return true;
  // Both sides are words: keep the hyphen (retrieval-augmented, two-column).
  return false;
}

/* ------------------------------------------------------------------ */
/* Internal geometry types                                             */
/* ------------------------------------------------------------------ */

interface RawItem {
  page: number;
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontName: string;
}

interface RawPage {
  page: number;
  width: number;
  height: number;
  items: RawItem[];
}

interface BaselineGroup {
  baseline: number;
  items: RawItem[];
  top: number;
  height: number;
  minX: number;
  maxX: number;
}

type LineKind = 'span' | 'left' | 'right' | 'single';
type LineType = 'title' | 'heading' | 'caption' | 'reference' | 'body';

interface Line {
  page: number;
  text: string;
  minX: number;
  maxX: number;
  top: number;
  baseline: number;
  height: number;
  kind: LineKind;
  blockId: string;
  seq: number;
  removed: boolean;
  section: string;
  lineType: LineType;
  start: number;
  end: number;
}

interface PageOrderResult {
  page: number;
  width: number;
  height: number;
  columns: 1 | 2;
  lines: Line[];
  removedHeaderFooterLines: number;
  bodyHeight: number;
}

/* ------------------------------------------------------------------ */
/* Small utilities                                                     */
/* ------------------------------------------------------------------ */

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function countAlnum(text: string): number {
  const m = text.match(/[\p{L}\p{N}]/gu);
  return m ? m.length : 0;
}

function median(values: number[]): number {
  if (!values.length) return 10;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function isSpaceItem(item: RawItem): boolean {
  return item.str.trim() === '';
}

/** Count alphanumeric characters; used for the OCR threshold and stats. */
export function countExtractableAlnum(text: string): number {
  return countAlnum(text);
}

/* ------------------------------------------------------------------ */
/* Line assembly                                                       */
/* ------------------------------------------------------------------ */

/**
 * Join positioned items on one line. Whitespace-only items are honoured as
 * separators; otherwise a horizontal gap larger than 1.6pt becomes a space.
 * Punctuation glues to the preceding token; contiguous math runs stay
 * contiguous (`f(t, d)`).
 */
export function joinLineItems(items: RawItem[]): string {
  const sorted = [...items].sort((a, b) => a.x - b.x || a.y - b.y);
  let out = '';
  let pendingSpace = false;
  let prev: RawItem | null = null;
  for (const item of sorted) {
    const raw = item.str;
    if (!raw) continue;
    if (raw.trim() === '') {
      if (out.length) pendingSpace = true;
      continue;
    }
    const leadingSpace = /^\s/.test(raw);
    const trailingSpace = /\s$/.test(raw);
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (out.length) {
      if (leadingSpace) pendingSpace = true;
      let space = pendingSpace;
      if (!space && prev) {
        const gap = item.x - (prev.x + prev.width);
        if (gap > 1.6) space = true;
      }
      if (/^[,.;:!?%)\]}»”’]/.test(text)) space = false;
      if (/[(\[{«“‘]$/.test(out)) space = false;
      if (space) out += ' ';
    }
    out += text;
    pendingSpace = trailingSpace;
    prev = item;
  }
  return out.replace(/[ \t]+/g, ' ').trim();
}

function groupByBaseline(items: RawItem[], tolerance = 2): BaselineGroup[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const groups: Array<{ baseline: number; items: RawItem[] }> = [];
  for (const item of sorted) {
    let group = groups.find((g) => Math.abs(g.baseline - item.y) <= tolerance);
    if (!group) {
      group = { baseline: item.y, items: [] };
      groups.push(group);
    }
    group.items.push(item);
  }
  const out: BaselineGroup[] = [];
  for (const group of groups) {
    group.items.sort((a, b) => a.x - b.x);
    const visible = group.items.filter((it) => !isSpaceItem(it));
    if (!visible.length) continue;
    const height = Math.max(...visible.map((it) => it.height || 0), 1);
    const maxY = Math.max(...visible.map((it) => it.y));
    const minX = Math.min(...visible.map((it) => it.x));
    const maxX = Math.max(...visible.map((it) => it.x + it.width));
    out.push({ baseline: group.baseline, items: group.items, top: round2(maxY + height), height, minX, maxX });
  }
  out.sort((a, b) => b.baseline - a.baseline || a.minX - b.minX);
  return out;
}

/** Top-left y of the top edge of a baseline group (page height - y - height). */
function lineTopFromBottom(pageHeight: number, maxBaselineY: number, height: number): number {
  return pageHeight - maxBaselineY - height;
}

/* ------------------------------------------------------------------ */
/* Marginal running headers / footers / page numbers                   */
/* ------------------------------------------------------------------ */

const PURE_PAGE_NUMBER_RE = /^(?:page\s+)?(?:\d{1,4}|[ivxlcdm]{1,7})(?:\s*(?:\/|of)\s*\d{1,4})?$/i;
const DASH_PAGE_NUMBER_RE = /^[-–—]\s*(?:\d{1,4}|[ivxlcdm]{1,7})\s*[-–—]$/i;
const PAGE_EDGE_PREFIX_RE = /^(?:page\s+)?(?:\d{1,4}|[ivxlcdm]{1,7})(?:\s*(?:\/|of)\s*\d{1,4})?\s+/i;
const PAGE_EDGE_SUFFIX_RE = /\s+(?:page\s+)?(?:\d{1,4}|[ivxlcdm]{1,7})(?:\s*(?:\/|of)\s*\d{1,4})?$/i;

function isPlausiblePageNumber(token: string): boolean {
  const t = token.trim();
  if (/^[ivxlcdm]{1,7}$/i.test(t)) return true;
  if (/^\d{1,4}$/.test(t)) {
    const n = Number(t);
    // Real page numbers are small; four-digit years in a footer are not page numbers.
    return n >= 1 && n <= 1999;
  }
  return false;
}

/**
 * Remove a pure page number or a leading/trailing page number from a marginal
 * line. Returns the remaining meaningful text (empty for pure page numbers).
 */
export function stripMarginalPageNumber(text: string): { meaningful: string; hadPageNumber: boolean } {
  const raw = text.replace(/\s+/g, ' ').trim();
  if (!raw) return { meaningful: '', hadPageNumber: false };
  if (PURE_PAGE_NUMBER_RE.test(raw) || DASH_PAGE_NUMBER_RE.test(raw)) {
    const inner = raw.replace(/^[-–—]\s*/, '').replace(/\s*[-–—]$/, '').replace(/^page\s+/i, '').trim();
    if (isPlausiblePageNumber(inner)) return { meaningful: '', hadPageNumber: true };
    const pair = /^(\d{1,4}|[ivxlcdm]{1,7})\s*(?:\/|of)\s*(\d{1,4}|[ivxlcdm]{1,7})$/i.exec(inner);
    if (pair && isPlausiblePageNumber(pair[1]) && isPlausiblePageNumber(pair[2])) return { meaningful: '', hadPageNumber: true };
  }
  let out = raw;
  let had = false;
  const prefix = PAGE_EDGE_PREFIX_RE.exec(out);
  if (prefix) {
    const tokens = prefix[0].trim().split(/\s+/);
    const numToken = tokens[tokens.length - 1];
    if (tokens.length === 1 || tokens[0].toLowerCase() === 'page') {
      if (isPlausiblePageNumber(numToken) || /^\d{1,4}\s*(?:\/|of)\s*\d{1,4}$/i.test(numToken)) {
        out = out.slice(prefix[0].length).trim();
        had = true;
      }
    }
  }
  const suffix = PAGE_EDGE_SUFFIX_RE.exec(out);
  if (suffix) {
    const tokens = suffix[0].trim().split(/\s+/);
    const numToken = tokens[tokens.length - 1];
    if (tokens.length === 1 || tokens[tokens.length - 2]?.toLowerCase() === 'page') {
      if (isPlausiblePageNumber(numToken) || /^\d{1,4}\s*(?:\/|of)\s*\d{1,4}$/i.test(numToken)) {
        out = out.slice(0, out.length - suffix[0].length).trim();
        had = true;
      }
    }
  }
  return { meaningful: out, hadPageNumber: had };
}

function normalizeForRepeat(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ------------------------------------------------------------------ */
/* Column detection and per-page reading order                         */
/* ------------------------------------------------------------------ */

function isCaptionText(text: string): boolean {
  return /^(?:figure|fig\.?|table|tab\.?|algorithm|listing|scheme)\s*\d+\s*[:.]/i.test(text.trim());
}

/** Detect a conventional two-column academic page from body line geometry. */
function detectTwoColumn(groups: BaselineGroup[], pageWidth: number): boolean {
  const mid = pageWidth / 2;
  const margin = 0.12 * pageWidth;
  let left = 0;
  let right = 0;
  for (const g of groups) {
    if (g.minX < mid - margin && g.maxX < mid + margin) left += 1;
    else if (g.minX > mid - margin && g.maxX > mid + margin) right += 1;
  }
  return left >= 2 && right >= 2;
}

interface Segment {
  items: RawItem[];
  minX: number;
  maxX: number;
  height: number;
  baseline: number;
  top: number;
}

function buildSegments(group: BaselineGroup, pageWidth: number, bodyHeight: number, pageHeight: number): Segment[] {
  const mid = pageWidth / 2;
  const visible = group.items.filter((it) => !isSpaceItem(it));
  const large = visible.every((it) => (it.height || 0) >= bodyHeight + 1.5);
  const splitAt: number[] = [];
  if (!large) {
    for (let i = 1; i < visible.length; i += 1) {
      const prev = visible[i - 1];
      const cur = visible[i];
      const prevEnd = prev.x + prev.width;
      const gap = cur.x - prevEnd;
      // The gutter runs through the page middle; left lines end before it and
      // right lines start after it. Requiring prevEnd <= mid+1 keeps wide
      // display equations (which extend past mid but have no gap there) in the
      // left column.
      if (gap > 4 && prevEnd <= mid + 1 && cur.x >= mid + 1) splitAt.push(i);
    }
  }
  const groups: RawItem[][] = [];
  if (!splitAt.length) groups.push(visible);
  else {
    let start = 0;
    for (const idx of splitAt) {
      groups.push(visible.slice(start, idx));
      start = idx;
    }
    groups.push(visible.slice(start));
  }
  const segments: Segment[] = groups.map((items) => {
    const minX = Math.min(...items.map((it) => it.x));
    const maxX = Math.max(...items.map((it) => it.x + it.width));
    const height = Math.max(...items.map((it) => it.height || 0), 1);
    const maxY = Math.max(...items.map((it) => it.y));
    return { items, minX, maxX, height, baseline: maxY, top: round2(lineTopFromBottom(pageHeight, maxY, height)) };
  });
  // Attach whitespace items to the nearest segment (by horizontal distance).
  const withSpace: Array<{ seg: number; items: RawItem[] }> = segments.map((_, i) => ({ seg: i, items: [] }));
  for (const item of group.items) {
    if (isSpaceItem(item)) {
      const center = item.x + item.width / 2;
      let best = 0;
      let bestDist = Infinity;
      for (let i = 0; i < segments.length; i += 1) {
        const s = segments[i];
        const dist = center < s.minX ? s.minX - center : center > s.maxX ? center - s.maxX : 0;
        if (dist < bestDist) {
          bestDist = dist;
          best = i;
        }
      }
      withSpace[best].items.push(item);
      continue;
    }
    const idx = segments.findIndex((s) => s.items.includes(item));
    if (idx >= 0) withSpace[idx].items.push(item);
  }
  return segments.map((seg, i) => ({ ...seg, items: withSpace[i].items.sort((a, b) => a.x - b.x) }));
}

function makeLine(page: number, text: string, minX: number, maxX: number, top: number, baseline: number, height: number, kind: LineKind, seq: number): Line {
  return {
    page,
    text,
    minX: round2(minX),
    maxX: round2(maxX),
    top: round2(top),
    baseline: round2(baseline),
    height: round2(height),
    kind,
    blockId: '',
    seq,
    removed: false,
    section: '',
    lineType: 'body',
    start: 0,
    end: 0,
  };
}

function orderLinesTwoColumn(lines: Line[], page: number): Line[] {
  const byTop = (a: Line, b: Line) => a.top - b.top || a.minX - b.minX || a.baseline - b.baseline;
  const sorted = [...lines].sort(byTop);
  const ordered: Line[] = [];
  let bandIndex = 0;
  let spanIndex = 0;
  let curLeft: Line[] = [];
  let curRight: Line[] = [];
  let pendingSpans: Line[] = [];
  const flushSpans = () => {
    if (!pendingSpans.length) return;
    const id = 'p' + page + '-span-' + spanIndex;
    spanIndex += 1;
    for (const line of pendingSpans.sort(byTop)) {
      line.blockId = id;
      ordered.push(line);
    }
    pendingSpans = [];
  };
  const flushBand = () => {
    if (!curLeft.length && !curRight.length) return;
    const b = bandIndex;
    bandIndex += 1;
    for (const line of curLeft.sort(byTop)) {
      line.blockId = 'p' + page + '-band-' + b + '-L';
      ordered.push(line);
    }
    for (const line of curRight.sort(byTop)) {
      line.blockId = 'p' + page + '-band-' + b + '-R';
      ordered.push(line);
    }
    curLeft = [];
    curRight = [];
  };
  for (const line of sorted) {
    if (line.kind === 'span') {
      flushBand();
      pendingSpans.push(line);
    } else {
      flushSpans();
      if (line.kind === 'left') curLeft.push(line);
      else curRight.push(line);
    }
  }
  flushBand();
  flushSpans();
  return ordered;
}

/* ------------------------------------------------------------------ */
/* Section headings                                                    */
/* ------------------------------------------------------------------ */

const SECTION_ALIASES = new Map<string, string>([
  ['abstract', 'Abstract'],
  ['introduction', 'Introduction'],
  ['related work', 'Related Work'],
  ['related works', 'Related Work'],
  ['background', 'Background'],
  ['method', 'Method'],
  ['methods', 'Method'],
  ['methodology', 'Method'],
  ['approach', 'Method'],
  ['proposed method', 'Method'],
  ['proposed approach', 'Method'],
  ['experiment', 'Experiments'],
  ['experiments', 'Experiments'],
  ['experimental setup', 'Experiments'],
  ['result', 'Results'],
  ['results', 'Results'],
  ['evaluation', 'Results'],
  ['discussion', 'Discussion'],
  ['conclusion', 'Conclusion'],
  ['conclusions', 'Conclusion'],
  ['references', 'References'],
  ['bibliography', 'References'],
  ['acknowledgment', 'Acknowledgments'],
  ['acknowledgments', 'Acknowledgments'],
  ['acknowledgement', 'Acknowledgments'],
  ['acknowledgements', 'Acknowledgments'],
  ['limitations', 'Limitations'],
  ['future work', 'Future Work'],
  ['appendix', 'Appendix'],
]);

function knownSectionName(name: string): string | null {
  const key = name.toLowerCase().replace(/[:.]$/, '').replace(/\s+/g, ' ').trim();
  return SECTION_ALIASES.get(key) ?? null;
}

/**
 * Detect a section heading line. Known academic section names are accepted
 * when short; numbered headings (`1 Introduction`, `2.1 Setup`) are accepted
 * when the font is larger than body text (or the name is a known section).
 * Returns the canonical section name or null.
 */
export function detectSectionHeading(rawText: string, height: number, bodyHeight: number): string | null {
  const text = rawText.replace(/\s+/g, ' ').trim();
  if (!text || text.length > 80) return null;
  if (/[.!?;]$/.test(text)) return null;
  const cleaned = text.replace(/[:.]$/, '').trim();
  if (!cleaned) return null;
  const large = height >= bodyHeight + 1.2;
  const numbered = /^((?:\d+(?:\.\d+)*)|(?:[IVXLC]+))[.)]?\s+(.+)$/.exec(cleaned);
  if (numbered) {
    const name = numbered[2].trim();
    if (!name || name.length > 70 || !/^[A-Z]/.test(name) || /[.!?;]$/.test(name)) return null;
    if (name.split(/\s+/).length > 9) return null;
    const known = knownSectionName(name);
    if (known) return known;
    if (large) return name;
    return null;
  }
  const known = knownSectionName(cleaned);
  if (known && cleaned.length <= 45 && cleaned.split(/\s+/).length <= 5 && /^[A-Za-z][A-Za-z ]+$/.test(cleaned)) {
    return known;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Per-page reading order (including header/footer removal)            */
/* ------------------------------------------------------------------ */

function buildPageOrder(rawPages: RawPage[]): PageOrderResult[] {
  const pageCount = rawPages.length;
  interface Stage {
    raw: RawPage;
    bodyHeight: number;
    groups: BaselineGroup[];
    candidates: Array<{ groupIndex: number; zone: 'top' | 'bottom' | 'body'; text: string; meaningful: string; normalized: string; purePageNumber: boolean }>;
  }
  const stages: Stage[] = rawPages.map((raw) => {
    const heights = raw.items.filter((it) => !isSpaceItem(it)).map((it) => it.height || 0);
    const bodyHeight = median(heights) || 10;
    const groups = groupByBaseline(raw.items);
    const candidates: Stage['candidates'] = [];
    groups.forEach((group, groupIndex) => {
      const topLeft = raw.height - group.top;
      const zone: 'top' | 'bottom' | 'body' = topLeft < raw.height * 0.06 ? 'top' : topLeft > raw.height * 0.94 ? 'bottom' : 'body';
      if (zone === 'body') return;
      const text = joinLineItems(group.items);
      if (!text) return;
      const stripped = stripMarginalPageNumber(text);
      const normalized = normalizeForRepeat(stripped.meaningful);
      candidates.push({ groupIndex, zone, text, meaningful: stripped.meaningful, normalized, purePageNumber: stripped.meaningful === '' });
    });
    return { raw, bodyHeight, groups, candidates };
  });

  // A marginal text repeated on at least two pages is a running header/footer.
  const pageSets = new Map<string, Set<number>>();
  for (const stage of stages) {
    for (const c of stage.candidates) {
      if (c.purePageNumber) continue;
      if (c.normalized.length < 2 || c.normalized.length > 120) continue;
      let set = pageSets.get(c.normalized);
      if (!set) {
        set = new Set();
        pageSets.set(c.normalized, set);
      }
      set.add(stage.raw.page);
    }
  }
  const repeated = new Set<string>();
  if (pageCount >= 2) {
    for (const [key, pages] of pageSets) if (pages.size >= 2) repeated.add(key);
  }

  const results: PageOrderResult[] = [];
  for (const stage of stages) {
    const { raw, bodyHeight, groups, candidates } = stage;
    const removedGroups = new Set<number>();
    let removedCount = 0;
    for (const c of candidates) {
      if (c.purePageNumber || (repeated.has(c.normalized) && c.normalized.length >= 2)) {
        removedGroups.add(c.groupIndex);
        removedCount += 1;
      }
    }
    const remaining = groups.filter((_, i) => !removedGroups.has(i));
    const twoColumn = detectTwoColumn(remaining, raw.width);
    let seq = 0;
    let lines: Line[];
    if (!twoColumn) {
      lines = remaining.map((group) => {
        const text = joinLineItems(group.items);
        const line = makeLine(raw.page, text, group.minX, group.maxX, raw.height - group.top, group.baseline, group.height, 'single', seq);
        seq += 1;
        return line;
      });
      lines.sort((a, b) => a.top - b.top || a.minX - b.minX);
      for (const line of lines) line.blockId = 'p' + raw.page + '-single';
    } else {
      const segments: Array<{ line: Line; kind: LineKind }> = [];
      for (const group of remaining) {
        const segs = buildSegments(group, raw.width, bodyHeight, raw.height);
        for (const seg of segs) {
          const text = joinLineItems(seg.items);
          if (!text) continue;
          const isSpan = seg.minX < raw.width / 2 - 0.1 * raw.width && seg.maxX > raw.width / 2 + 0.1 * raw.width;
          const kind: LineKind = isSpan ? 'span' : seg.minX >= raw.width / 2 - 0.02 * raw.width ? 'right' : 'left';
          const line = makeLine(raw.page, text, seg.minX, seg.maxX, seg.top, seg.baseline, seg.height, kind, seq);
          seq += 1;
          segments.push({ line, kind });
        }
      }
      lines = orderLinesTwoColumn(segments.map((s) => s.line), raw.page);
    }
    results.push({ page: raw.page, width: raw.width, height: raw.height, columns: twoColumn ? 2 : 1, lines, removedHeaderFooterLines: removedCount, bodyHeight });
  }
  return results;
}

/* ------------------------------------------------------------------ */
/* Section assignment + hyphenated line-break joining                 */
/* ------------------------------------------------------------------ */

function assignSections(pages: PageOrderResult[]): void {
  let currentSection = 'Title';
  let seenHeading = false;
  for (const page of pages) {
    for (const line of page.lines) {
      const heading = detectSectionHeading(line.text, line.height, page.bodyHeight);
      if (heading) {
        line.section = heading;
        line.lineType = 'heading';
        currentSection = heading;
        seenHeading = true;
        continue;
      }
      if (page.page === 1 && !seenHeading) {
        line.section = 'Title';
        line.lineType = 'title';
        continue;
      }
      line.section = currentSection;
      if (isCaptionText(line.text)) line.lineType = 'caption';
      else if (currentSection === 'References') line.lineType = 'reference';
      else line.lineType = 'body';
    }
  }
}

/** Join hyphenated line breaks across adjacent reading-order lines. */
function joinHyphenatedLines(allLines: Line[]): { hyphenJoins: number; keptHyphenMerges: number } {
  let hyphenJoins = 0;
  let keptHyphenMerges = 0;
  for (let i = 0; i < allLines.length; i += 1) {
    const cur = allLines[i];
    if (cur.removed || cur.lineType === 'heading') continue;
    let j = i + 1;
    while (j < allLines.length) {
      const next = allLines[j];
      if (next.removed) {
        j += 1;
        continue;
      }
      if (next.page !== cur.page && next.seq !== 0 && next.lineType === 'heading') break;
      if (next.lineType === 'heading' || next.section !== cur.section) break;
      const tokenMatch = /(\S+)$/.exec(cur.text);
      if (!tokenMatch) break;
      const token = tokenMatch[1];
      if (!token.endsWith('-') || token.length < 3) break;
      const body = token.slice(0, -1);
      const nextStart = /^([A-Za-z0-9][A-Za-z0-9'-]*)/.exec(next.text);
      if (!nextStart) break;
      let merged: string;
      let joined = false;
      const suffixMatch = /^([a-z]{2,})/.exec(next.text);
      const canJoinLogic = !body.includes('-') && /^[A-Za-z]{2,}$/.test(body) && suffixMatch !== null;
      if (canJoinLogic && shouldJoinHyphenatedWord(body, suffixMatch![1])) {
        merged = cur.text.slice(0, -1) + next.text;
        joined = true;
        hyphenJoins += 1;
      } else if (!body.includes('-') && /^[A-Za-z]{2,}$/.test(body) && (nextStart[1][0] === nextStart[1][0].toUpperCase() || /[0-9]/.test(nextStart[1][0]))) {
        // Real compound before a capitalised word or number: ResNet-50, English-Chinese.
        merged = cur.text + next.text;
        keptHyphenMerges += 1;
      } else if (body.includes('-')) {
        // Multi-part compound broken after an internal hyphen: keep the hyphen.
        merged = cur.text + next.text;
        keptHyphenMerges += 1;
      } else {
        // Both sides are words: keep the hyphenated compound intact.
        merged = cur.text + next.text;
        keptHyphenMerges += 1;
      }
      cur.text = merged;
      next.removed = true;
      if (joined || keptHyphenMerges >= 0) {
        // merged text may itself end with a hyphen; keep scanning.
      }
      j += 1;
    }
  }
  return { hyphenJoins, keptHyphenMerges };
}

/* ------------------------------------------------------------------ */
/* Block building and chunking                                         */
/* ------------------------------------------------------------------ */

type BlockType = 'title' | 'heading' | 'paragraph' | 'abstract' | 'caption' | 'reference' | 'other';

interface Block {
  type: BlockType;
  section: string;
  startLine: number;
  endLine: number;
  start: number;
  end: number;
  blockId: string;
  minX: number;
  top: number;
}

interface ChunkSpec {
  start: number;
  end: number;
  section: string;
  contentType: DocumentContentType;
}

function isSentenceEnd(text: string): boolean {
  return /[.!?]["'”’)\]]?$/.test(text.trim());
}

function buildBlocks(lines: Line[], baseByBlock: Map<string, number>, bodyHeight: number): Block[] {
  const blocks: Block[] = [];
  // Held in an object so TypeScript control-flow analysis sees mutations from push().
  const state: { cur: Block | null } = { cur: null };
  const push = (type: BlockType, section: string, line: Line, idx: number): Block => {
    const block: Block = {
      type,
      section,
      startLine: idx,
      endLine: idx,
      start: line.start,
      end: line.end,
      blockId: line.blockId,
      minX: line.minX,
      top: line.top,
    };
    blocks.push(block);
    state.cur = block;
    return block;
  };
  const append = (block: Block, line: Line, idx: number) => {
    block.endLine = idx;
    block.end = line.end;
  };
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const prevLine = idx > 0 ? lines[idx - 1] : null;
    const cur = state.cur;
    if (line.lineType === 'heading') {
      push('heading', line.section, line, idx);
      continue;
    }
    if (line.lineType === 'title') {
      if (cur && cur.type === 'title' && cur.section === 'Title' && cur.blockId === line.blockId) append(cur, line, idx);
      else push('title', 'Title', line, idx);
      continue;
    }
    if (line.lineType === 'reference') {
      const startsEntry = /^\[\d+\]/.test(line.text.trim());
      if (cur && cur.type === 'reference' && cur.section === line.section && !startsEntry) append(cur, line, idx);
      else push('reference', line.section, line, idx);
      continue;
    }
    if (line.lineType === 'caption' || isCaptionText(line.text)) {
      push('caption', line.section, line, idx);
      continue;
    }
    const baseX = baseByBlock.get(line.blockId) ?? line.minX;
    const colBase = baseX;
    const indented = line.minX - colBase >= 4.5;
    // Caption continuation: same indent as the caption, tight vertical gap.
    if (cur && cur.type === 'caption' && cur.section === line.section && cur.blockId === line.blockId && prevLine) {
      const gap = line.top - prevLine.top;
      if (Math.abs(line.minX - cur.minX) <= 3 && gap <= 16) {
        append(cur, line, idx);
        continue;
      }
    }
    // Table rows directly after a caption (or after another row) are not prose.
    const prevType = cur?.type;
    const rowLike =
      line.text.length <= 90 &&
      !isSentenceEnd(line.text) &&
      (line.minX - colBase) > 7 &&
      (prevType === 'caption' || prevType === 'other') &&
      cur !== null &&
      cur.blockId === line.blockId;
    if (rowLike && cur) {
      if (cur.type === 'other' && cur.section === line.section) append(cur, line, idx);
      else push('other', line.section, line, idx);
      continue;
    }
    const sameColumn = cur !== null && cur.blockId === line.blockId && cur.section === line.section;
    const gap = prevLine ? line.top - prevLine.top : 0;
    const bigGap = gap > bodyHeight * 2.2;
    const prevEndsSentence = prevLine ? isSentenceEnd(prevLine.text) : true;
    const startsNew =
      !cur ||
      !sameColumn ||
      (cur.type !== 'paragraph' && cur.type !== 'abstract') ||
      bigGap ||
      (indented && prevEndsSentence);
    if (startsNew) {
      const type: BlockType = line.section === 'Abstract' ? 'abstract' : 'paragraph';
      push(type, line.section, line, idx);
    } else if (cur) {
      append(cur, line, idx);
    }
  }
  return blocks;
}

function trimRange(text: string, start: number, end: number): { start: number; end: number } | null {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(text[s])) s += 1;
  while (e > s && /\s/.test(text[e - 1])) e -= 1;
  if (e <= s) return null;
  return { start: s, end: e };
}

function splitSpanAtWords(text: string, start: number, end: number, max: number): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  let cursor = start;
  while (cursor < end) {
    const limit = Math.min(end, cursor + max);
    if (limit >= end) {
      const t = trimRange(text, cursor, end);
      if (t) out.push(t);
      break;
    }
    let cut = -1;
    for (let i = limit; i > cursor + Math.floor(max * 0.5); i -= 1) {
      if (/\s/.test(text[i])) {
        cut = i;
        break;
      }
    }
    if (cut < 0) cut = limit;
    const t = trimRange(text, cursor, cut);
    if (t) out.push(t);
    cursor = cut;
  }
  return out;
}

function buildSentenceUnits(pageText: string, contentStart: number, contentEnd: number, max: number): Array<{ start: number; end: number }> {
  const slice = pageText.slice(contentStart, contentEnd);
  const raw: Array<{ start: number; end: number }> = [];
  const re = /[.!?]["'”’)\]]*(?=\s|$)/g;
  let start = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(slice)) !== null) {
    const end = match.index + match[0].length;
    const trimmed = trimRange(pageText, contentStart + start, contentStart + end);
    if (trimmed) raw.push(trimmed);
    start = end;
    while (start < slice.length && /\s/.test(slice[start])) start += 1;
    re.lastIndex = start;
  }
  if (start < slice.length) {
    const trimmed = trimRange(pageText, contentStart + start, contentEnd);
    if (trimmed) raw.push(trimmed);
  }
  const units: Array<{ start: number; end: number }> = [];
  for (const unit of raw) {
    if (unit.end - unit.start <= max) units.push(unit);
    else units.push(...splitSpanAtWords(pageText, unit.start, unit.end, max));
  }
  return units;
}

function packBlocks(pageText: string, prefixStart: number | null, prefixEnd: number, blocks: Block[], max: number): ChunkSpec[] {
  const specs: ChunkSpec[] = [];
  let curStart = prefixStart !== null ? prefixStart : blocks[0].start;
  let curEnd = -1;
  const pushSpec = (start: number, end: number) => {
    if (end > start) specs.push({ start, end, section: blocks[0].section, contentType: 'other' });
  };
  for (const block of blocks) {
    const pieces = block.end - block.start <= max ? [{ start: block.start, end: block.end }] : splitSpanAtWords(pageText, block.start, block.end, max);
    for (const piece of pieces) {
      if (curEnd < 0) {
        if (piece.end - curStart <= max) {
          curEnd = piece.end;
        } else {
          if (prefixStart !== null && prefixEnd > prefixStart) pushSpec(prefixStart, prefixEnd);
          curStart = piece.start;
          curEnd = piece.end;
        }
        continue;
      }
      if (piece.end - curStart <= max) {
        curEnd = piece.end;
      } else {
        pushSpec(curStart, curEnd);
        curStart = piece.start;
        curEnd = piece.end;
      }
    }
  }
  if (curEnd > curStart) pushSpec(curStart, curEnd);
  return specs;
}

function chunkRun(
  run: Block[],
  pageText: string,
  page: number,
  pageGlobalStart: number,
  options: { projectId: string; literatureId: string; pdfSha256: string; indexVersion: number },
  orderRef: { value: number },
): DocumentChunk[] {
  if (!run.length) return [];
  const section = run[0].section;
  const headingBlock = run[0].type === 'heading' ? run[0] : null;
  const contentBlocks = headingBlock ? run.slice(1) : run;
  const specs: ChunkSpec[] = [];
  const prefixStart = headingBlock ? headingBlock.start : null;
  const prefixEnd = headingBlock ? headingBlock.end : -1;

  if (!contentBlocks.length) {
    // Heading-only run (heading at page end or a section with no content).
    if (headingBlock) specs.push({ start: headingBlock.start, end: headingBlock.end, section, contentType: 'heading' });
  } else if (section === 'Title' || contentBlocks.every((b) => b.type === 'title')) {
    const p = packBlocks(pageText, prefixStart, prefixEnd, contentBlocks, CHUNK_TARGET_MAX);
    for (const spec of p) specs.push({ ...spec, section, contentType: 'title' });
  } else if (contentBlocks.every((b) => b.type === 'reference')) {
    const p = packBlocks(pageText, prefixStart, prefixEnd, contentBlocks, CHUNK_TARGET_MAX);
    for (const spec of p) specs.push({ ...spec, section, contentType: 'reference' });
  } else if (contentBlocks.every((b) => b.type === 'caption' || b.type === 'other')) {
    const p = packBlocks(pageText, prefixStart, prefixEnd, contentBlocks, CHUNK_TARGET_MAX);
    const contentType: DocumentContentType = contentBlocks.some((b) => b.type === 'caption') ? 'caption' : 'other';
    for (const spec of p) specs.push({ ...spec, section, contentType });
  } else {
    // Paragraph / abstract run: sentence-boundary chunking with overlap.
    let contentStart = contentBlocks[0].start;
    const contentEnd = contentBlocks[contentBlocks.length - 1].end;
    // Skip leading caption/other blocks into the prose range so nothing is lost.
    const units = buildSentenceUnits(pageText, contentStart, contentEnd, CHUNK_TARGET_MAX);
    const contentType: DocumentContentType = section === 'Abstract' ? 'abstract' : 'paragraph';
    let unitIdx = 0;
    let overlapStart: number | null = null;
    let prefix = prefixStart;
    const headingEnd = prefixEnd;
    if (!units.length) {
      if (prefix !== null) specs.push({ start: prefix, end: headingEnd, section, contentType: 'heading' });
    }
    while (unitIdx < units.length) {
      let start: number;
      if (overlapStart !== null) start = overlapStart;
      else if (prefix !== null) start = prefix;
      else start = units[unitIdx].start;
      if (prefix !== null && overlapStart === null && units[unitIdx].end - start > CHUNK_TARGET_MAX) {
        specs.push({ start: prefix, end: headingEnd, section, contentType: 'heading' });
        prefix = null;
        continue;
      }
      let end = -1;
      let j = unitIdx;
      while (j < units.length && units[j].end - start <= CHUNK_TARGET_MAX) {
        end = units[j].end;
        j += 1;
      }
      if (end < 0) {
        end = units[unitIdx].end;
        j = unitIdx + 1;
      }
      specs.push({ start, end, section, contentType });
      prefix = null;
      if (j >= units.length) break;
      const lastLen = units[j - 1].end - units[j - 1].start;
      if (lastLen >= 20 && lastLen <= CHUNK_OVERLAP_MAX && end - start >= 400) overlapStart = units[j - 1].start;
      else overlapStart = null;
      unitIdx = j;
    }
  }

  const chunks: DocumentChunk[] = [];
  for (const spec of specs) {
    const text = pageText.slice(spec.start, spec.end);
    if (!text.trim()) continue;
    const order = orderRef.value;
    orderRef.value += 1;
    chunks.push({
      id: 'ch-' + options.literatureId + '-' + String(order).padStart(4, '0'),
      literatureId: options.literatureId,
      projectId: options.projectId,
      pdfSha256: options.pdfSha256,
      page,
      section: spec.section,
      text,
      charStart: pageGlobalStart + spec.start,
      charEnd: pageGlobalStart + spec.end,
      contentType: spec.contentType,
      indexVersion: options.indexVersion,
      order,
    });
  }
  return chunks;
}

/* ------------------------------------------------------------------ */
/* Metadata parsing                                                    */
/* ------------------------------------------------------------------ */

/** Parse PDF info dictionary fields from pdfjs `getMetadata().info`. */
export function parsePdfDocumentMetadata(info: Record<string, unknown>): PdfDocumentMetadata {
  const str = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
  const title = str(info.Title);
  const authorRaw = str(info.Author);
  const authors = authorRaw
    ? authorRaw
        .split(/\s+and\s+|;\s*|\s*&\s*/i)
        .map((a) => a.trim())
        .filter(Boolean)
    : [];
  const creationDate = str(info.CreationDate);
  const modDate = str(info.ModDate);
  const yearMatch = /^D:(\d{4})/.exec(creationDate) ?? /^D:(\d{4})/.exec(modDate);
  const year = yearMatch ? Number(yearMatch[1]) : undefined;
  const keywords = str(info.Keywords)
    ? str(info.Keywords)
        .split(/[,;]/)
        .map((k) => k.trim())
        .filter(Boolean)
    : [];
  const out: PdfDocumentMetadata = {};
  if (title && title.toLowerCase() !== 'untitled') out.title = title;
  if (authors.length) out.authors = authors;
  if (year && year >= 1900 && year <= 2200) out.year = year;
  if (str(info.Subject)) out.subject = str(info.Subject);
  if (keywords.length) out.keywords = keywords;
  if (str(info.Creator)) out.creator = str(info.Creator);
  if (str(info.Producer)) out.producer = str(info.Producer);
  if (creationDate) out.creationDate = creationDate;
  return out;
}

/* ------------------------------------------------------------------ */
/* Extraction pipeline (pure over raw pages)                           */
/* ------------------------------------------------------------------ */

function buildExtraction(
  rawPages: RawPage[],
  metadata: PdfDocumentMetadata,
  options: ExtractLiteraturePdfOptions,
  indexVersion: number,
  warnings: string[],
): PdfExtractionResult {
  const pageCount = rawPages.length;
  const pageOrders = buildPageOrder(rawPages);
  assignSections(pageOrders);
  const allLines: Line[] = [];
  for (const page of pageOrders) for (const line of page.lines) allLines.push(line);
  const hyphen = joinHyphenatedLines(allLines);
  if (hyphen.keptHyphenMerges > 0) {
    // Informational only; kept hyphen merges are normal compounds, not warnings.
  }

  // Rebuild page texts from merged lines and compute full-document offsets.
  const pageTexts: string[] = [];
  const pageLines: Line[][] = [];
  for (const page of pageOrders) {
    const lines = allLines.filter((l) => l.page === page.page && !l.removed);
    let offset = 0;
    for (const line of lines) {
      line.start = offset;
      line.end = offset + line.text.length;
      offset = line.end + 1;
    }
    pageLines.push(lines);
    pageTexts.push(lines.map((l) => l.text).join('\n'));
  }

  const totalAlnum = pageTexts.reduce((sum, t) => sum + countAlnum(t), 0);
  const removedTotal = pageOrders.reduce((sum, p) => sum + p.removedHeaderFooterLines, 0);
  const pageCols = pageOrders.map((p) => p.columns);
  const count2 = pageCols.filter((c) => c === 2).length;
  const count1 = pageCols.filter((c) => c === 1).length;
  const docColumns: 1 | 2 | 0 = count2 > 0 && count2 >= count1 ? 2 : count1 > 0 ? 1 : 0;

  if (totalAlnum < MIN_EXTRACTABLE_ALNUM) {
    const status: LiteratureTextStatus = pageCount > 0 ? 'needs-ocr' : 'unavailable';
    if (status === 'needs-ocr') {
      warnings.push('needs-ocr: only ' + totalAlnum + ' extractable alphanumeric characters were found (threshold ' + MIN_EXTRACTABLE_ALNUM + '); no text was indexed.');
    }
    const emptyPages: DocumentPageText[] = pageOrders.map((p) => ({
      page: p.page,
      text: '',
      charStart: 0,
      charEnd: 0,
      columns: p.columns,
      charCount: 0,
    }));
    const stats: LiteratureExtractionStats = {
      pages: pageCount,
      pagesWithText: 0,
      pagesWithoutText: pageCount,
      columns: 0,
      removedHeaderFooterLines: removedTotal,
      hyphenJoins: hyphen.hyphenJoins,
      chars: 0,
      warnings: [...warnings],
    };
    return { pageCount, textStatus: status, pages: emptyPages, chunks: [], stats, metadata, warnings, textChars: 0 };
  }

  // Build full text: non-empty page texts separated by a blank line.
  const pageCharStart: number[] = new Array(pageTexts.length).fill(0);
  let fullText = '';
  for (let i = 0; i < pageTexts.length; i += 1) {
    if (!pageTexts[i]) {
      pageCharStart[i] = fullText.length;
      continue;
    }
    if (fullText.length > 0) fullText += '\n\n';
    pageCharStart[i] = fullText.length;
    fullText += pageTexts[i];
  }

  const pages: DocumentPageText[] = pageOrders.map((p, i) => ({
    page: p.page,
    text: pageTexts[i],
    charStart: pageCharStart[i],
    charEnd: pageCharStart[i] + pageTexts[i].length,
    columns: p.columns,
    charCount: pageTexts[i].length,
  }));

  // Build chunks page by page so page/char traceability remains exact.
  const extractOptions = {
    projectId: options.projectId,
    literatureId: options.literatureId,
    pdfSha256: options.pdfSha256,
    indexVersion,
  };
  const orderRef = { value: 0 };
  const chunks: DocumentChunk[] = [];
  for (let i = 0; i < pageOrders.length; i += 1) {
    const page = pageOrders[i];
    const lines = pageLines[i];
    if (!lines.length) continue;
    const baseByBlock = new Map<string, number>();
    for (const line of lines) {
      if (line.lineType === 'heading' || line.lineType === 'title' || line.lineType === 'caption' || line.lineType === 'reference') continue;
      if (line.height > page.bodyHeight + 1.5) continue;
      const prev = baseByBlock.get(line.blockId);
      baseByBlock.set(line.blockId, prev === undefined ? line.minX : Math.min(prev, line.minX));
    }
    const blocks = buildBlocks(lines, baseByBlock, page.bodyHeight);
    const runs: Block[][] = [];
    for (const block of blocks) {
      const last = runs[runs.length - 1];
      if (!last || block.section !== last[0].section || block.type === 'heading') runs.push([block]);
      else last.push(block);
    }
    for (const run of runs) {
      const runChunks = chunkRun(run, pageTexts[i], page.page, pageCharStart[i], extractOptions, orderRef);
      chunks.push(...runChunks);
    }
  }

  const pagesWithText = pages.filter((p) => countAlnum(p.text) > 0).length;
  const pagesWithoutText = pageCount - pagesWithText;
  if (pagesWithoutText > 0) warnings.push('pages-without-text: ' + pagesWithoutText + ' page(s) contained no extractable text.');
  const textChars = fullText.length;
  const stats: LiteratureExtractionStats = {
    pages: pageCount,
    pagesWithText,
    pagesWithoutText,
    columns: docColumns,
    removedHeaderFooterLines: removedTotal,
    hyphenJoins: hyphen.hyphenJoins,
    chars: textChars,
    warnings: [...warnings],
  };
  return { pageCount, textStatus: 'ok', pages, chunks, stats, metadata, warnings, textChars };
}

/* ------------------------------------------------------------------ */
/* Public extraction entry point                                       */
/* ------------------------------------------------------------------ */

/**
 * Extract reading-order text and chunks from a PDF. Never throws for bad PDF
 * input: malformed or encrypted PDFs return `textStatus: 'unavailable'`;
 * scanned/image-only PDFs return `textStatus: 'needs-ocr'` with zero chunks.
 */
export async function extractLiteraturePdf(
  input: Uint8Array | Buffer,
  options: ExtractLiteraturePdfOptions,
): Promise<PdfExtractionResult> {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const indexVersion = options.indexVersion ?? PDF_INDEX_VERSION;
  const warnings: string[] = [];
  const emptyResult = (status: LiteratureTextStatus, pageCount: number, warning: string): PdfExtractionResult => {
    warnings.push(warning);
    const stats: LiteratureExtractionStats = {
      pages: pageCount,
      pagesWithText: 0,
      pagesWithoutText: pageCount,
      columns: 0,
      removedHeaderFooterLines: 0,
      hyphenJoins: 0,
      chars: 0,
      warnings: [...warnings],
    };
    return { pageCount, textStatus: status, pages: [], chunks: [], stats, metadata: {}, warnings, textChars: 0 };
  };
  if (bytes.length < 8 || bytes.subarray(0, 5).toString('ascii') !== '%PDF-') {
    return emptyResult('unavailable', 0, 'not-a-pdf: input does not start with %PDF-.');
  }
  let loadingTask: ReturnType<typeof pdfjs.getDocument> | null = null;
  try {
    loadingTask = pdfjs.getDocument({
      data: new Uint8Array(bytes),
      useWorkerFetch: false,
      disableFontFace: true,
      verbosity: 0,
    });
    const doc = await loadingTask.promise;
    try {
      const pageCount = doc.numPages;
      let metadata: PdfDocumentMetadata = {};
      try {
        const rawMeta = await doc.getMetadata();
        metadata = parsePdfDocumentMetadata(((rawMeta.info ?? {}) as unknown) as Record<string, unknown>);
      } catch {
        warnings.push('metadata-unavailable: PDF metadata could not be read.');
      }
      const rawPages: RawPage[] = [];
      for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
        const page = await doc.getPage(pageNumber);
        const viewport = page.getViewport({ scale: 1 });
        const content = await page.getTextContent();
        const items: RawItem[] = [];
        for (const raw of content.items) {
          if (!raw || typeof raw !== 'object' || !('str' in raw)) continue;
          const item = raw as { str?: unknown; transform?: number[]; width?: number; height?: number; fontName?: string };
          const str = typeof item.str === 'string' ? item.str : '';
          if (!str) continue;
          const transform = item.transform ?? [1, 0, 0, 1, 0, 0];
          const x = Number(transform[4] ?? 0);
          const y = Number(transform[5] ?? 0);
          const width = Number(item.width ?? 0);
          const height = Number(item.height ?? 0);
          if (str.trim() === '' && width <= 0.1) continue;
          items.push({
            page: pageNumber,
            str,
            x: round2(Number.isFinite(x) ? x : 0),
            y: round2(Number.isFinite(y) ? y : 0),
            width: round2(Number.isFinite(width) ? width : 0),
            height: round2(Number.isFinite(height) ? height : 0),
            fontName: String(item.fontName ?? ''),
          });
        }
        rawPages.push({ page: pageNumber, width: round2(viewport.width), height: round2(viewport.height), items });
      }
      return buildExtraction(rawPages, metadata, options, indexVersion, warnings);
    } finally {
      await loadingTask.destroy().catch(() => undefined);
    }
  } catch (error) {
    await loadingTask?.destroy().catch(() => undefined);
    const message = error instanceof Error ? error.message : String(error);
    return emptyResult('unavailable', 0, 'pdf-parse-failed: ' + message);
  }
}

