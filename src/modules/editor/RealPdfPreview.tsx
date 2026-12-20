import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Ban,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  FileCheck2,
  FileText,
  FlaskConical,
  GripVertical,
  Info,
  LayoutTemplate,
  LoaderCircle,
  Maximize2,
  Minus,
  MousePointerClick,
  MousePointer2,
  MoveHorizontal,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { Badge } from '@/components/ui';
import { useI18n } from '@/i18n';
import { pdfPreviewMessages } from '@/i18n/modules/pdfPreview';
import {
  LocalServiceError,
  errorMessage,
  fetchArtifactBlob,
  fetchArtifactBuffer,
  isServiceUnavailable,
} from '@/services/localServiceClient';
import { toastError, toastSuccess } from '@/store/useToastStore';
import { cn } from '@/lib/cn';
import { clamp } from '@/lib/format';
import type {
  Confidence,
  DocumentObjectMap,
  LayoutAnchorRef,
  MappedAnchor,
  MappedFloatGeometry,
  PdfRect,
  TemplateProfile,
} from '@shared/visualContracts';
import { pdfjsLib } from './pdfjsSetup';
import type {
  PageViewport,
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  PdfTextContent,
  PdfTextLayer,
  PdfTextItem,
  RenderTask,
} from './pdfjsSetup';
import './realPdf.css';
import './layoutOverlay.css';

/* ============================================================
 * Real PDF.js preview — replaces the demo preview once a real
 * LaTeX compile artifact exists.
 *
 * Design notes:
 *  - Bytes are always fetched through localServiceClient (auth header),
 *    never by letting PDF.js fetch the URL directly.
 *  - Pages are sized in CSS from real page dimensions (fit width / fit
 *    page * zoom), rendered to canvases at devicePixelRatio and overlaid
 *    with PDF.js TextLayer (selection) + absolute search highlight boxes.
 *  - Rendering is lazy/queued (visible pages first, small docs eagerly,
 *    large docs on demand) and serialized per page so zoom changes cancel
 *    in-flight RenderTasks safely.
 *  - Text layers scale purely through CSS variables, so zooming does not
 *    require rebuilding them; only canvases are re-rendered.
 * ============================================================ */

export interface PdfSyncTarget {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  nonce: number;
}

export type PdfInteractionMode = 'browse' | 'sync' | 'layout';

export interface PdfLayoutDropTarget {
  kind: 'page-top' | 'page-bottom' | 'paragraph' | 'section';
  page: number;
  anchor?: LayoutAnchorRef;
  column: 'auto' | 'single' | 'double';
}

/**
 * Emitted only for valid (non-blocked) drops. Coordinates are PDF points
 * (1/72 in) with the origin at the TOP-LEFT of the target page.
 */
export interface PdfLayoutDrop {
  objectId: string;
  page: number;
  x: number;
  y: number;
  column: 'single' | 'double';
  target: PdfLayoutDropTarget;
  zoneLabel: string;
  blockedReason?: string;
}

export interface PdfLayoutBlockedInfo {
  objectId: string;
  objectLabel?: string;
  page: number;
  zoneLabel: string;
  reason: string;
  drop: PdfLayoutDrop;
}

export interface PdfLayoutConfig {
  map: DocumentObjectMap | null;
  selectedObjectId: string | null;
  template?: TemplateProfile | null;
  busy?: boolean;
  onSelectObject: (id: string | null) => void;
  onExitEdit: () => void;
  onLayoutDrop: (drop: PdfLayoutDrop) => void;
  /** Optional extra notification for blocked drops (local hint is always shown). */
  onLayoutBlocked?: (info: PdfLayoutBlockedInfo) => void;
}

export type RealPdfLayoutConfig = PdfLayoutConfig;

export interface RealPdfPreviewProps {
  projectId: string;
  /** Last successful compile job id. */
  jobId: string;
  /** e.g. /api/compile/projects/<id>/jobs/<jobId>/pdf */
  pdfUrl: string;
  initialPages?: number;
  stale?: boolean;
  staleMessage?: string;
  syncTarget?: PdfSyncTarget | null;
  onReverseSync?: (page: number, x: number, y: number) => void;
  reverseBusy?: boolean;
  /** Controlled interaction mode; omitted = internal state starting in 'browse'. */
  interactionMode?: PdfInteractionMode;
  onInteractionModeChange?: (mode: PdfInteractionMode) => void;
  /** True when this PDF is a trial/candidate build (shows candidate badge, data-pdf-kind="candidate"). */
  candidate?: boolean;
  /** Layout edit configuration (object map, selection, drop callbacks). */
  layout?: PdfLayoutConfig | null;
  className?: string;
}

/* ----------------------------- constants ----------------------------- */

const ZOOM_MIN = 50;
const ZOOM_MAX = 200;
const ZOOM_STEP = 10;

const PAGE_PAD_X = 14;
const PAGE_PAD_TOP = 14;
const PAGE_PAD_BOTTOM = 26;
const MAX_DPR = 2;

/** Typical papers render every page eagerly; larger documents stay on demand. */
const EAGER_RENDER_PAGE_LIMIT = 24;
/** Above this page count, far-away canvases/text layers are released. */
const UNLOAD_PAGE_THRESHOLD = 30;
/** Page dimensions are read eagerly up to this count. */
const DIM_EAGER_LIMIT = 60;
/** Text content is prefetched up to this page count for instant search. */
const TEXT_PREFETCH_LIMIT = 40;
const MAX_CONCURRENT_RENDERS = 2;
const SYNC_HIGHLIGHT_MS = 4000;

const FALLBACK_PAGE_WIDTH = 595.28;
const FALLBACK_PAGE_HEIGHT = 841.89;

const PROBE_RATIO = 0.44; // page under the 44% viewport line is "current"

const DRAG_THRESHOLD_PX = 6;
const TOP_BAND_RATIO = 0.18;
const BOTTOM_BAND_RATIO = 0.18;
const ANCHOR_BAND_HIT_PT = 24;
const BLOCKED_NOTICE_MS = 4500;

/* ----------------------------- types ----------------------------- */

type ViewerStatus = 'loading' | 'ready' | 'error' | 'empty';
type FitBase = 'width' | 'page';
type LoadErrorKind = 'service' | 'empty' | 'parse' | 'fetch' | 'unknown';

interface LoadError {
  kind: LoadErrorKind;
  detail: string;
}

interface PageDim {
  /** CSS pixels at scale 1 (includes userUnit). */
  width: number;
  height: number;
  /** Raw PDF user-space size (excludes userUnit). */
  rawWidth: number;
  rawHeight: number;
  userUnit: number;
  viewBox: [number, number, number, number];
}

interface BaseScales {
  fitWidth: number;
  fitPage: number;
}

interface ViewAnchor {
  page: number;
  rel: number;
}

interface SyncHighlightState {
  page: number;
  rawLeft: number;
  rawTop: number;
  rawW: number;
  rawH: number;
}

interface SearchRect {
  /** Raw top-left PDF user-space units (multiply by effectiveScale * userUnit for CSS px). */
  x: number;
  y: number;
  w: number;
  h: number;
}

interface SearchMatch {
  index: number;
  page: number;
  start: number;
  end: number;
  rects: SearchRect[];
}

interface PageSearchItem {
  str: string;
  rawX: number;
  rawTop: number;
  rawW: number;
  rawH: number;
  fontHeight: number;
  fontFamily: string;
}

interface PageSearchSegment {
  start: number;
  end: number;
  itemIndex: number;
}

interface PageSearchData {
  page: number;
  lowerText: string;
  segments: PageSearchSegment[];
  items: PageSearchItem[];
}

interface PageRuntime {
  page: number;
  /** renderEpochRef value at which the canvas was last rendered (-1 = none). */
  canvasEpoch: number;
  /** renderEpochRef value at which rendering failed, if any. */
  failedEpoch: number | null;
  textReady: boolean;
  textFailed: boolean;
  textLayerRendering: boolean;
  textLayer: PdfTextLayer | null;
  renderTask: RenderTask | null;
  rendering: boolean;
  queued: boolean;
}

/* ----------------------------- pure helpers ----------------------------- */

class EmptyPdfError extends Error {
  constructor() {
    super('The PDF payload is empty.');
    this.name = 'EmptyPdfError';
  }
}

function classifyLoadError(error: unknown): LoadError {
  if (error instanceof EmptyPdfError) return { kind: 'empty', detail: '' };
  const name = (error as { name?: string } | null)?.name;
  const message = errorMessage(error);
  if (isServiceUnavailable(error)) return { kind: 'service', detail: message };
  if (name === 'InvalidPDFException' || name === 'PasswordException' || name === 'FormatError') {
    return { kind: 'parse', detail: message };
  }
  if (error instanceof LocalServiceError) return { kind: 'fetch', detail: message };
  return { kind: 'unknown', detail: message };
}

function dimFromViewport(viewport: PageViewport): PageDim {
  const raw = viewport.rawDims as { pageWidth: number; pageHeight: number; pageX: number; pageY: number };
  const vb = viewport.viewBox;
  return {
    width: Math.max(1, viewport.width || raw.pageWidth || FALLBACK_PAGE_WIDTH),
    height: Math.max(1, viewport.height || raw.pageHeight || FALLBACK_PAGE_HEIGHT),
    rawWidth: Math.max(1, raw.pageWidth || vb[2] - vb[0] || FALLBACK_PAGE_WIDTH),
    rawHeight: Math.max(1, raw.pageHeight || vb[3] - vb[1] || FALLBACK_PAGE_HEIGHT),
    userUnit: viewport.userUnit || 1,
    viewBox: [vb[0] ?? 0, vb[1] ?? 0, vb[2] ?? FALLBACK_PAGE_WIDTH, vb[3] ?? FALLBACK_PAGE_HEIGHT],
  };
}

function fallbackDim(): PageDim {
  return {
    width: FALLBACK_PAGE_WIDTH,
    height: FALLBACK_PAGE_HEIGHT,
    rawWidth: FALLBACK_PAGE_WIDTH,
    rawHeight: FALLBACK_PAGE_HEIGHT,
    userUnit: 1,
    viewBox: [0, 0, FALLBACK_PAGE_WIDTH, FALLBACK_PAGE_HEIGHT],
  };
}

function computeBaseScales(paneWidth: number, paneHeight: number, dims: PageDim[]): BaseScales {
  let maxW = 0;
  let maxH = 0;
  for (const dim of dims) {
    if (dim.width > maxW) maxW = dim.width;
    if (dim.height > maxH) maxH = dim.height;
  }
  if (!(maxW > 0) || !(maxH > 0)) {
    maxW = FALLBACK_PAGE_WIDTH;
    maxH = FALLBACK_PAGE_HEIGHT;
  }
  const paneW = paneWidth > 0 ? paneWidth : 600;
  const paneH = paneHeight > 0 ? paneHeight : 640;
  const availW = Math.max(120, paneW - PAGE_PAD_X * 2 - 2);
  const availH = Math.max(160, paneH - PAGE_PAD_TOP - PAGE_PAD_BOTTOM - 2);
  return {
    fitWidth: Math.max(0.02, availW / maxW),
    fitPage: Math.max(0.02, Math.min(availW / maxW, availH / maxH)),
  };
}

function computeEffectiveScale(base: BaseScales, fitBase: FitBase, zoomPct: number): number {
  const chosen = fitBase === 'page' ? base.fitPage : base.fitWidth;
  const scale = chosen * (zoomPct / 100);
  return clamp(Number.isFinite(scale) ? scale : 1, 0.04, 12);
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const count = Math.max(1, Math.min(limit, items.length));
  const runners: Array<Promise<void>> = [];
  for (let r = 0; r < count; r += 1) {
    runners.push(
      (async () => {
        while (true) {
          const index = cursor;
          cursor += 1;
          if (index >= items.length) return;
          results[index] = await worker(items[index], index);
        }
      })(),
    );
  }
  await Promise.all(runners);
  return results;
}

function pageAtProbe(
  scroller: HTMLElement,
  pageEls: Array<HTMLElement | null>,
  total: number,
  ratio: number,
): number {
  if (total <= 0) return 1;
  const maxScroll = scroller.scrollHeight - scroller.clientHeight;
  if (maxScroll > 0 && scroller.scrollTop >= maxScroll - 4) return total;
  const scrollerRect = scroller.getBoundingClientRect();
  const probeY = scrollerRect.top + clamp(scroller.clientHeight * ratio, 24, Math.max(24, scroller.clientHeight - 24));
  let active = 1;
  for (let p = 1; p <= total; p += 1) {
    const el = pageEls[p - 1];
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    if (rect.top <= probeY) active = p;
    else break;
  }
  return active;
}

/* ----- search geometry ----- */

let measureCanvas: HTMLCanvasElement | null = null;
let measureContext: CanvasRenderingContext2D | null = null;

function getMeasureContext(): CanvasRenderingContext2D | null {
  if (measureContext) return measureContext;
  if (typeof document === 'undefined') return null;
  try {
    measureCanvas = document.createElement('canvas');
    measureCanvas.width = 1;
    measureCanvas.height = 1;
    measureContext = measureCanvas.getContext('2d');
  } catch {
    measureContext = null;
  }
  return measureContext;
}

function measurePrefixRatio(item: PageSearchItem, count: number): number {
  const length = item.str.length;
  if (length <= 0 || count <= 0) return 0;
  if (count >= length) return 1;
  const ctx = getMeasureContext();
  if (ctx && item.rawW > 0) {
    try {
      ctx.font = item.fontHeight + 'px ' + (item.fontFamily || 'sans-serif');
      const fullWidth = ctx.measureText(item.str).width;
      if (fullWidth > 0) {
        const prefixWidth = ctx.measureText(item.str.slice(0, count)).width;
        if (Number.isFinite(prefixWidth)) return clamp(prefixWidth / fullWidth, 0, 1);
      }
    } catch {
      /* fall through to proportional estimate */
    }
  }
  return count / length;
}

function buildPageSearchData(page: number, textContent: PdfTextContent, dim: PageDim): PageSearchData {
  const xMin = dim.viewBox[0];
  const yMax = dim.viewBox[3];
  const items: PageSearchItem[] = [];
  const segments: PageSearchSegment[] = [];
  let text = '';
  let prev: { rawRight: number; baseline: number; fontHeight: number } | null = null;

  for (const raw of textContent.items) {
    const item = raw as Partial<PdfTextItem>;
    if (typeof item.str !== 'string' || item.str.length === 0) continue;
    const str = item.str;
    const style = textContent.styles?.[item.fontName ?? ''] as
      | { fontFamily?: string; ascent?: number; vertical?: boolean }
      | undefined;
    const fontFamily = style?.fontFamily || 'sans-serif';
    const tr = item.transform;
    const pdfX = Number.isFinite(tr?.[4]) ? (tr as number[])[4] : 0;
    const pdfY = Number.isFinite(tr?.[5]) ? (tr as number[])[5] : 0;
    const rawX = pdfX - xMin;
    const baselineY = yMax - pdfY;
    const rawFontHeight = Math.hypot((tr as number[])?.[2] ?? 0, (tr as number[])?.[3] ?? 0) || item.height || 10;
    const rawW = Math.max(0, Number.isFinite(item.width) ? (item.width as number) : 0);
    let ascent = 0.82;
    if (typeof style?.ascent === 'number' && Number.isFinite(style.ascent) && style.ascent > 0.45 && style.ascent <= 1.05) {
      ascent = style.ascent;
    }
    const rawTop = baselineY - rawFontHeight * ascent;
    const rawH = Math.max(rawFontHeight * 1.06, 2);

    if (prev) {
      const maxFont = Math.max(prev.fontHeight, rawFontHeight, 1);
      const newLine = Math.abs(baselineY - prev.baseline) > maxFont * 0.9 || rawX < prev.rawRight - maxFont * 1.2;
      const gap = rawX - prev.rawRight;
      if (newLine) {
        // Treat line/column breaks as whitespace so phrase searches can still
        // match across a wrapped line; separator chars are never mapped to rects.
        if (!/\s$/.test(text) && !/^\s/.test(str)) text += ' ';
      } else if (gap > maxFont * 0.16 && !/\s$/.test(text) && !/^\s/.test(str)) {
        text += ' ';
      }
    }
    const itemIndex = items.length;
    const start = text.length;
    text += str;
    segments.push({ start, end: text.length, itemIndex });
    items.push({ str, rawX, rawTop, rawW, rawH, fontHeight: rawFontHeight, fontFamily });
    prev = { rawRight: rawX + rawW, baseline: baselineY, fontHeight: rawFontHeight };
  }

  return { page, lowerText: text.toLowerCase(), segments, items };
}

function searchRectsForRange(data: PageSearchData, start: number, end: number): SearchRect[] {
  const rects: SearchRect[] = [];
  if (end <= start) return rects;
  for (const seg of data.segments) {
    if (seg.end <= start || seg.start >= end) continue;
    const from = Math.max(start, seg.start) - seg.start;
    const to = Math.min(end, seg.end) - seg.start;
    if (to <= from) continue;
    const item = data.items[seg.itemIndex];
    if (!item) continue;
    const r0 = measurePrefixRatio(item, from);
    const r1 = measurePrefixRatio(item, to);
    const x0 = item.rawX + item.rawW * r0;
    const x1 = item.rawX + item.rawW * r1;
    rects.push({ x: x0, y: item.rawTop, w: Math.max(x1 - x0, 0.6), h: item.rawH });
  }
  return rects;
}

function safeFileName(projectId: string): string {
  const cleaned = (projectId || 'document').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return 'eastex-' + (cleaned || 'document') + '.pdf';
}

/* ============================================================
 * V0.3 — layout edit mode helpers (object map / drop zones)
 * ============================================================ */

type Translate = (key: string, vars?: Record<string, string | number>) => string;

type BlockCode = 'star' | 'placement-top' | 'placement-bottom' | 'anchor-move';

interface LayoutGeometry {
  pageWidth: number;
  pageHeight: number;
  textLeft: number;
  textRight: number;
  textTop: number;
  textBottom: number;
  columns: 1 | 2;
  colLeft: { x: number; width: number };
  colRight: { x: number; width: number };
  centerX: number;
  doubleHalf: number;
  gutter: number;
  topBand: number;
  bottomBand: number;
  anchorBand: number;
}

interface LayoutObjectView {
  objectId: string;
  type: 'figure' | 'table';
  typeName: 'Figure' | 'Table';
  number: number;
  label?: string;
  chipTitle: string;
  confidence: Confidence;
  confidenceLabel: string;
  confidencePercent: number | null;
  low: boolean;
  ambiguous: boolean;
  page: number;
  rect: PdfRect;
  column: 'single' | 'double' | 'unknown';
  placement: string;
  method: string;
  envName: string;
  captionPreview: string;
  sourceFile: string;
  sourceLine: number;
}

interface LayoutUnmappedView {
  objectId: string;
  chipTitle: string;
  typeName: 'Figure' | 'Table';
  number: number;
  label?: string;
}

interface LayoutViews {
  renderable: LayoutObjectView[];
  unmapped: LayoutUnmappedView[];
  byPage: Map<number, LayoutObjectView[]>;
}

type DropZoneKind = 'page-top' | 'page-bottom' | 'column-left' | 'column-right' | 'column-single' | 'double' | 'anchor';

interface DropZoneSpec {
  id: string;
  key: string;
  testid: string;
  kind: DropZoneKind;
  column: 'single' | 'double' | 'any';
  columnSide?: 'left' | 'right';
  anchorId?: string;
  rect: PdfRect;
  label: string;
  blocked: boolean;
  blockedCode?: BlockCode;
}

interface DropResolution {
  page: number;
  xPt: number;
  yPt: number;
  column: 'single' | 'double';
  columnSide: 'left' | 'right' | null;
  columns: 1 | 2;
  targetKind: 'page-top' | 'page-bottom' | 'paragraph' | 'section';
  anchor?: LayoutAnchorRef;
  anchorId?: string;
  position?: 'before' | 'after';
  zoneLabel: string;
  zoneKey: string;
  blocked: boolean;
  blockedCode?: BlockCode;
  blockedReason?: string;
}

interface PointerSession {
  objectId: string;
  page: number;
  pointerId: number;
  startX: number;
  startY: number;
  moved: boolean;
  element: HTMLElement | null;
}

interface DragState {
  objectId: string;
  page: number;
  insidePage: boolean;
  clientX: number;
  clientY: number;
  drop: DropResolution | null;
}

interface HoverTipState {
  objectId: string;
  left: number;
  top: number;
  placement: 'right' | 'left' | 'above' | 'below';
}

interface BlockedNotice {
  objectId: string;
  objectLabel: string;
  page: number;
  zoneLabel: string;
  columnLabel: string;
  reason: string;
  code: string;
  message: string;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function resolveLayoutGeometry(map: DocumentObjectMap | null, pageDim: PageDim | null | undefined): LayoutGeometry {
  const pageWidth = Math.max(
    24,
    (pageDim && Number.isFinite(pageDim.rawWidth) && pageDim.rawWidth > 0 ? pageDim.rawWidth : 0) ||
      (map?.layout && Number.isFinite(map.layout.pageWidth) && map.layout.pageWidth > 0 ? map.layout.pageWidth : 0) ||
      (pageDim && Number.isFinite(pageDim.width) && pageDim.width > 0 ? pageDim.width : 0) ||
      FALLBACK_PAGE_WIDTH,
  );
  const pageHeight = Math.max(
    24,
    (pageDim && Number.isFinite(pageDim.rawHeight) && pageDim.rawHeight > 0 ? pageDim.rawHeight : 0) ||
      (map?.layout && Number.isFinite(map.layout.pageHeight) && map.layout.pageHeight > 0 ? map.layout.pageHeight : 0) ||
      (pageDim && Number.isFinite(pageDim.height) && pageDim.height > 0 ? pageDim.height : 0) ||
      FALLBACK_PAGE_HEIGHT,
  );
  const l = map?.layout ?? null;
  let textLeft = l && Number.isFinite(l.textLeft) ? l.textLeft : pageWidth * 0.12;
  let textRight = l && Number.isFinite(l.textRight) ? l.textRight : pageWidth * 0.88;
  let textTop = l && Number.isFinite(l.textTop) ? l.textTop : pageHeight * 0.09;
  let textBottom = l && Number.isFinite(l.textBottom) ? l.textBottom : pageHeight * 0.91;
  textLeft = clamp(textLeft, 0, Math.max(0, pageWidth - 24));
  textRight = clamp(textRight, textLeft + 24, pageWidth);
  textTop = clamp(textTop, 0, Math.max(0, pageHeight - 32));
  textBottom = clamp(textBottom, textTop + 32, pageHeight);
  const textW = Math.max(24, textRight - textLeft);
  const textH = Math.max(32, textBottom - textTop);
  const columns: 1 | 2 = l?.columns === 2 || l?.pageLayout === 'two-column' ? 2 : 1;
  const gutter = columns === 2 ? clamp(Number.isFinite(l?.gutter) ? (l?.gutter as number) : textW * 0.035, 4, textW * 0.14) : 0;
  let colLeft: { x: number; width: number };
  let colRight: { x: number; width: number };
  if (columns === 2) {
    const bounds = l?.columnBounds;
    const boundsValid =
      Array.isArray(bounds) &&
      bounds.length >= 2 &&
      bounds.every((b) => b && Number.isFinite(b.x) && Number.isFinite(b.width) && b.width > 8);
    if (boundsValid && bounds) {
      colLeft = {
        x: clamp(bounds[0].x, textLeft, textRight - 16),
        width: clamp(bounds[0].width, 8, textW),
      };
      colRight = {
        x: clamp(bounds[1].x, textLeft, textRight - 16),
        width: clamp(bounds[1].width, 8, textW),
      };
    } else {
      const cw = Math.max(8, (textW - gutter) / 2);
      colLeft = { x: textLeft, width: cw };
      colRight = { x: textLeft + cw + gutter, width: cw };
    }
    colLeft.width = Math.max(8, Math.min(colLeft.width, textRight - colLeft.x));
    colRight.width = Math.max(8, Math.min(colRight.width, textRight - colRight.x));
  } else {
    colLeft = { x: textLeft, width: textW };
    colRight = colLeft;
  }
  const centerX = (textLeft + textRight) / 2;
  const doubleHalf = columns === 2 ? Math.max(gutter / 2 + 12, textW * 0.085) : 0;
  return {
    pageWidth,
    pageHeight,
    textLeft,
    textRight,
    textTop,
    textBottom,
    columns,
    colLeft,
    colRight,
    centerX,
    doubleHalf,
    gutter,
    topBand: textH * TOP_BAND_RATIO,
    bottomBand: textH * BOTTOM_BAND_RATIO,
    anchorBand: Math.max(10, Math.min(20, textH * 0.028)),
  };
}

function anchorTargetKind(kind: MappedAnchor['kind']): 'section' | 'paragraph' {
  return kind === 'paragraph' ? 'paragraph' : 'section';
}

function anchorRefOf(anchor: MappedAnchor, position: 'before' | 'after'): LayoutAnchorRef {
  return {
    kind: anchorTargetKind(anchor.kind),
    id: anchor.id,
    file: anchor.file,
    line: anchor.line,
    position,
  };
}

function anchorBaseLabel(anchor: MappedAnchor, tr: Translate): string {
  if (anchor.kind === 'paragraph') {
    return anchor.title
      ? tr('pdfPreview.layout.zone.paragraphTitle', { title: anchor.title })
      : tr('pdfPreview.layout.zone.paragraph', { line: anchor.line });
  }
  return anchor.title
    ? tr('pdfPreview.layout.zone.section', { title: anchor.title })
    : tr('pdfPreview.layout.zone.sectionUntitled');
}

function anchorsOnPage(map: DocumentObjectMap | null, page: number): MappedAnchor[] {
  if (!map || !Array.isArray(map.anchors)) return [];
  return map.anchors
    .filter(
      (anchor) =>
        anchor &&
        anchor.page === page &&
        (anchor.kind === 'section' || anchor.kind === 'subsection' || anchor.kind === 'paragraph'),
    )
    .slice()
    .sort((a, b) => a.y - b.y || a.x - b.x || String(a.id).localeCompare(String(b.id)));
}

/**
 * Most maps carry a single document-level column layout, but papers often use
 * \onecolumn pages for appendices. When every anchor on a page sits in the
 * left text column (and the global layout is two-column), treat that page as
 * single-column for drop zones and "left/right column" labels. This avoids
 * showing a fake right-column target on full-width appendix pages.
 */
function mapForPageColumns(map: DocumentObjectMap | null, page: number): DocumentObjectMap | null {
  if (!map || !map.layout || map.layout.columns !== 2) return map;
  const anchors = anchorsOnPage(map, page);
  if (anchors.length < 2) return map;
  const center = map.layout.textLeft + (map.layout.textRight - map.layout.textLeft) / 2;
  const rightAnchors = anchors.filter((anchor) => anchor.x > center).length;
  if (rightAnchors !== 0) return map;
  const width = Math.max(24, map.layout.textRight - map.layout.textLeft);
  return {
    ...map,
    layout: {
      ...map.layout,
      columns: 1,
      pageLayout: 'one-column',
      columnWidth: width,
      gutter: 0,
      columnBounds: [{ x: map.layout.textLeft, width }],
    },
  };
}

function placementTokenAllowed(template: TemplateProfile | null | undefined, token: 't' | 'b'): boolean {
  if (!template) return true;
  if (template.allowPlacementChange === false) return false;
  const list = Array.isArray(template.allowedPlacements) ? template.allowedPlacements : [];
  if (list.length === 0) return false;
  return list.some((entry) => typeof entry === 'string' && entry.toLowerCase().includes(token));
}

function anchorMoveAllowed(template: TemplateProfile | null | undefined): boolean {
  return !template || template.allowAnchorMove !== false;
}

function doubleAllowed(template: TemplateProfile | null | undefined): boolean {
  return !template || template.allowStar !== false;
}

function evaluateDropBlock(
  template: TemplateProfile | null | undefined,
  targetKind: 'page-top' | 'page-bottom' | 'paragraph' | 'section',
  column: 'single' | 'double',
): BlockCode | null {
  if (column === 'double' && !doubleAllowed(template)) return 'star';
  if (targetKind === 'page-top' && !placementTokenAllowed(template, 't')) return 'placement-top';
  if (targetKind === 'page-bottom' && !placementTokenAllowed(template, 'b')) return 'placement-bottom';
  if ((targetKind === 'paragraph' || targetKind === 'section') && !anchorMoveAllowed(template)) return 'anchor-move';
  return null;
}

function blockCodeReason(code: BlockCode, tr: Translate): string {
  switch (code) {
    case 'star':
      return tr('pdfPreview.layout.blocked.star');
    case 'placement-top':
      return tr('pdfPreview.layout.blocked.placementTop');
    case 'placement-bottom':
      return tr('pdfPreview.layout.blocked.placementBottom');
    default:
      return tr('pdfPreview.layout.blocked.anchorMove');
  }
}

function columnTextFor(
  column: 'single' | 'double',
  side: 'left' | 'right' | null,
  columns: 1 | 2,
  tr: Translate,
): string {
  if (column === 'double') return tr('pdfPreview.layout.zone.columnDouble');
  if (columns === 2) return side === 'right' ? tr('pdfPreview.layout.zone.columnRight') : tr('pdfPreview.layout.zone.columnLeft');
  return tr('pdfPreview.layout.zone.columnSingle');
}

function buildLayoutViews(map: DocumentObjectMap | null, tr: Translate): LayoutViews {
  const renderable: LayoutObjectView[] = [];
  const unmapped: LayoutUnmappedView[] = [];
  const byPage = new Map<number, LayoutObjectView[]>();
  if (!map || !Array.isArray(map.objects)) return { renderable, unmapped, byPage };

  const ordinals = new Map<string, number>();
  const typeOrder: Record<'figure' | 'table', MappedFloatGeometry[]> = { figure: [], table: [] };
  for (const obj of map.objects) {
    if (!obj) continue;
    if (obj.type === 'figure') typeOrder.figure.push(obj);
    else if (obj.type === 'table') typeOrder.table.push(obj);
  }
  (['figure', 'table'] as const).forEach((type) => {
    typeOrder[type]
      .slice()
      .sort(
        (a, b) =>
          (a.sourceRange?.start ?? 0) - (b.sourceRange?.start ?? 0) ||
          String(a.sourceFile || '').localeCompare(String(b.sourceFile || '')) ||
          String(a.objectId).localeCompare(String(b.objectId)),
      )
      .forEach((obj, index) => {
        ordinals.set(obj.objectId, index + 1);
      });
  });

  map.objects.forEach((obj, index) => {
    if (!obj) return;
    const typeName: 'Figure' | 'Table' = obj.type === 'table' ? 'Table' : 'Figure';
    const number = ordinals.get(obj.objectId) ?? index + 1;
    const label = typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : undefined;
    const chipTitle = typeName + ' ' + number + (label ? ' · ' + label : '');
    const rect = obj.rect;
    const valid =
      obj.mapped === true &&
      Boolean(rect) &&
      Number.isFinite(rect?.x) &&
      Number.isFinite(rect?.y) &&
      Number.isFinite(rect?.width) &&
      Number.isFinite(rect?.height) &&
      rect.width >= 1 &&
      rect.height >= 1 &&
      Number.isFinite(obj.page) &&
      obj.page >= 1;
    if (!valid) {
      unmapped.push({ objectId: obj.objectId, chipTitle, typeName, number, label });
      return;
    }
    const ambiguous = obj.ambiguous === true;
    const confidence: Confidence =
      obj.confidence === 'high' || obj.confidence === 'medium' || obj.confidence === 'low' ? obj.confidence : 'low';
    const low = confidence === 'low' || ambiguous;
    const confidenceLabel =
      confidence === 'high'
        ? tr('pdfPreview.layout.conf.high')
        : confidence === 'medium'
          ? tr('pdfPreview.layout.conf.medium')
          : tr('pdfPreview.layout.conf.low');
    const scoreRaw =
      typeof obj.confidenceScore === 'number' && Number.isFinite(obj.confidenceScore) ? obj.confidenceScore : null;
    const confidencePercent =
      scoreRaw === null ? null : clamp(Math.round(scoreRaw <= 1 ? scoreRaw * 100 : scoreRaw), 0, 100);
    const view: LayoutObjectView = {
      objectId: obj.objectId,
      type: obj.type,
      typeName,
      number,
      label,
      chipTitle,
      confidence,
      confidenceLabel,
      confidencePercent,
      low,
      ambiguous,
      page: Math.round(obj.page),
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      column: obj.column === 'single' || obj.column === 'double' ? obj.column : 'unknown',
      placement: obj.placement ?? obj.placementRaw ?? '',
      method: obj.method || '',
      envName: obj.envName || '',
      captionPreview: (obj.captionText || '').replace(/s+/g, ' ').trim().slice(0, 140),
      sourceFile: obj.sourceFile || '',
      sourceLine: obj.sourceRange?.startLine ?? 0,
    };
    renderable.push(view);
    const list = byPage.get(view.page);
    if (list) list.push(view);
    else byPage.set(view.page, [view]);
  });

  return { renderable, unmapped, byPage };
}

function buildDropZones(
  map: DocumentObjectMap,
  template: TemplateProfile | null | undefined,
  page: number,
  dim: PageDim | null | undefined,
  tr: Translate,
): DropZoneSpec[] {
  const pageMap = mapForPageColumns(map, page);
  const geom = resolveLayoutGeometry(pageMap, dim);
  const anchors = anchorsOnPage(pageMap, page);
  const zones: DropZoneSpec[] = [];
  const textW = geom.textRight - geom.textLeft;
  const middleTop = geom.textTop + geom.topBand;
  const middleBottom = geom.textBottom - geom.bottomBand;
  const middleH = Math.max(8, middleBottom - middleTop);
  const topBlockedCode = placementTokenAllowed(template, 't') ? null : 'placement-top';
  const bottomBlockedCode = placementTokenAllowed(template, 'b') ? null : 'placement-bottom';
  const starBlockedCode = doubleAllowed(template) ? null : 'star';
  const anchorBlockedCode = anchorMoveAllowed(template) ? null : 'anchor-move';
  // Middle-area drops resolve to anchors when the page has anchors; otherwise they
  // fall back to the page-top/page-bottom placement. Mirror that in the column zones.
  const columnBlockedCode: BlockCode | null =
    anchors.length > 0
      ? anchorBlockedCode
      : topBlockedCode && bottomBlockedCode
        ? 'placement-top'
        : null;

  if (geom.columns === 2) {
    zones.push({
      id: 'column-left',
      key: 'column-left',
      testid: 'pdf-drop-zone-column',
      kind: 'column-left',
      column: 'single',
      columnSide: 'left',
      rect: { x: geom.colLeft.x, y: middleTop, width: geom.colLeft.width, height: middleH },
      label: tr('pdfPreview.layout.zone.columnLeft'),
      blocked: Boolean(columnBlockedCode),
      blockedCode: columnBlockedCode ?? undefined,
    });
    zones.push({
      id: 'column-right',
      key: 'column-right',
      testid: 'pdf-drop-zone-column',
      kind: 'column-right',
      column: 'single',
      columnSide: 'right',
      rect: { x: geom.colRight.x, y: middleTop, width: geom.colRight.width, height: middleH },
      label: tr('pdfPreview.layout.zone.columnRight'),
      blocked: Boolean(columnBlockedCode),
      blockedCode: columnBlockedCode ?? undefined,
    });
    const left = Math.max(geom.textLeft, geom.centerX - geom.doubleHalf);
    const right = Math.min(geom.textRight, geom.centerX + geom.doubleHalf);
    zones.push({
      id: 'double',
      key: 'double',
      testid: 'pdf-drop-zone-double',
      kind: 'double',
      column: 'double',
      rect: { x: left, y: geom.textTop, width: Math.max(8, right - left), height: geom.textBottom - geom.textTop },
      label: tr('pdfPreview.layout.zone.columnDouble'),
      blocked: Boolean(starBlockedCode),
      blockedCode: starBlockedCode ?? undefined,
    });
  } else {
    zones.push({
      id: 'column-single',
      key: 'column-single',
      testid: 'pdf-drop-zone-column',
      kind: 'column-single',
      column: 'single',
      rect: { x: geom.colLeft.x, y: middleTop, width: geom.colLeft.width, height: middleH },
      label: tr('pdfPreview.layout.zone.columnSingle'),
      blocked: Boolean(columnBlockedCode),
      blockedCode: columnBlockedCode ?? undefined,
    });
  }

  for (const anchor of anchors) {
    const y0 = clamp(anchor.y, geom.textTop, Math.max(geom.textTop, geom.textBottom - geom.anchorBand));
    zones.push({
      id: 'anchor-' + anchor.id,
      key: 'anchor-' + anchor.id,
      testid: 'pdf-drop-zone-anchor-' + anchor.id,
      kind: 'anchor',
      column: 'any',
      anchorId: anchor.id,
      rect: { x: geom.textLeft, y: y0, width: textW, height: geom.anchorBand },
      label: anchorBaseLabel(anchor, tr),
      blocked: Boolean(anchorBlockedCode),
      blockedCode: anchorBlockedCode ?? undefined,
    });
  }

  zones.push({
    id: 'page-top',
    key: 'page-top',
    testid: 'pdf-drop-zone-page-top',
    kind: 'page-top',
    column: 'any',
    rect: { x: geom.textLeft, y: geom.textTop, width: textW, height: geom.topBand },
    label: tr('pdfPreview.layout.zone.pageTop'),
    blocked: Boolean(topBlockedCode),
    blockedCode: topBlockedCode ?? undefined,
  });
  zones.push({
    id: 'page-bottom',
    key: 'page-bottom',
    testid: 'pdf-drop-zone-page-bottom',
    kind: 'page-bottom',
    column: 'any',
    rect: { x: geom.textLeft, y: geom.textBottom - geom.bottomBand, width: textW, height: geom.bottomBand },
    label: tr('pdfPreview.layout.zone.pageBottom'),
    blocked: Boolean(bottomBlockedCode),
    blockedCode: bottomBlockedCode ?? undefined,
  });

  return zones;
}

function resolveDropAt(
  map: DocumentObjectMap | null,
  template: TemplateProfile | null | undefined,
  page: number,
  xPt: number,
  yPt: number,
  dim: PageDim | null | undefined,
  tr: Translate,
): DropResolution {
  const pageMap = mapForPageColumns(map, page);
  const geom = resolveLayoutGeometry(pageMap, dim);
  const x = clamp(Number.isFinite(xPt) ? xPt : 0, 0, geom.pageWidth);
  const y = clamp(Number.isFinite(yPt) ? yPt : 0, 0, geom.pageHeight);
  const inDouble = geom.columns === 2 && Math.abs(x - geom.centerX) <= geom.doubleHalf;
  const column: 'single' | 'double' = inDouble ? 'double' : 'single';
  const columnSide: 'left' | 'right' | null =
    column === 'single' && geom.columns === 2 ? (x < geom.centerX ? 'left' : 'right') : null;
  const anchors = anchorsOnPage(pageMap, page);
  const textH = geom.textBottom - geom.textTop;
  const topEnd = geom.textTop + textH * TOP_BAND_RATIO;
  const bottomStart = geom.textBottom - textH * BOTTOM_BAND_RATIO;

  let targetKind: 'page-top' | 'page-bottom' | 'paragraph' | 'section';
  let anchorRef: LayoutAnchorRef | undefined;
  let anchorId: string | undefined;
  let position: 'before' | 'after' | undefined;
  let zoneLabel: string;
  let zoneKey: string;

  if (y <= topEnd + 0.001) {
    targetKind = 'page-top';
    zoneKey = 'page-top';
    zoneLabel = tr('pdfPreview.layout.zone.pageTop');
    const first = anchors[0];
    if (first) {
      anchorRef = anchorRefOf(first, 'before');
      anchorId = first.id;
      position = 'before';
    }
  } else if (y >= bottomStart - 0.001) {
    targetKind = 'page-bottom';
    zoneKey = 'page-bottom';
    zoneLabel = tr('pdfPreview.layout.zone.pageBottom');
    const last = anchors[anchors.length - 1];
    if (last) {
      anchorRef = anchorRefOf(last, 'after');
      anchorId = last.id;
      position = 'after';
    }
  } else if (anchors.length === 0) {
    if (y < (geom.textTop + geom.textBottom) / 2) {
      targetKind = 'page-top';
      zoneKey = 'page-top';
      zoneLabel = tr('pdfPreview.layout.zone.pageTop');
    } else {
      targetKind = 'page-bottom';
      zoneKey = 'page-bottom';
      zoneLabel = tr('pdfPreview.layout.zone.pageBottom');
    }
  } else {
    let chosen: MappedAnchor | null = null;
    let bestDistance = Infinity;
    for (const anchor of anchors) {
      const distance = Math.abs(y - anchor.y);
      if (distance <= ANCHOR_BAND_HIT_PT && distance < bestDistance) {
        chosen = anchor;
        bestDistance = distance;
      }
    }
    if (!chosen) {
      let above: MappedAnchor | null = null;
      for (const anchor of anchors) {
        if (anchor.y <= y) above = anchor;
        else break;
      }
      chosen = above ?? anchors[0];
    }
    const pos: 'before' | 'after' = y >= chosen.y ? 'after' : 'before';
    targetKind = anchorTargetKind(chosen.kind);
    anchorRef = anchorRefOf(chosen, pos);
    anchorId = chosen.id;
    position = pos;
    zoneKey = 'anchor-' + chosen.id;
    zoneLabel =
      anchorBaseLabel(chosen, tr) +
      ' · ' +
      tr(pos === 'before' ? 'pdfPreview.layout.zone.before' : 'pdfPreview.layout.zone.after');
  }

  const blockCode = evaluateDropBlock(template, targetKind, column);
  return {
    page,
    xPt: x,
    yPt: y,
    column,
    columnSide,
    columns: geom.columns,
    targetKind,
    anchor: anchorRef,
    anchorId,
    position,
    zoneLabel,
    zoneKey,
    blocked: Boolean(blockCode),
    blockedCode: blockCode ?? undefined,
    blockedReason: blockCode ? blockCodeReason(blockCode, tr) : undefined,
  };
}

function pdfRectToCss(
  rect: PdfRect,
  scaleFactor: number,
  pageWidth: number,
  pageHeight: number,
): { left: number; top: number; width: number; height: number } {
  const left = clamp(rect.x * scaleFactor, 0, Math.max(0, pageWidth - 2));
  const top = clamp(rect.y * scaleFactor, 0, Math.max(0, pageHeight - 2));
  const width = clamp(rect.width * scaleFactor, 2, Math.max(2, pageWidth - left));
  const height = clamp(rect.height * scaleFactor, 2, Math.max(2, pageHeight - top));
  return { left, top, width, height };
}

/* ============================================================
 * Component
 * ============================================================ */

export function RealPdfPreview({
  projectId,
  jobId,
  pdfUrl,
  initialPages,
  stale = false,
  staleMessage,
  syncTarget = null,
  onReverseSync,
  reverseBusy = false,
  interactionMode,
  onInteractionModeChange,
  candidate = false,
  layout = null,
  className,
}: RealPdfPreviewProps) {
  const { t, locale } = useI18n();

  /** Translate with the module's own messages as a fallback (safe before i18n registration). */
  const tr = useCallback(
    (key: string, vars?: Record<string, string | number>): string => {
      const translated = t(key, vars);
      if (translated !== key) return translated;
      const entry = pdfPreviewMessages[key];
      if (!entry) return key;
      let text = entry[locale] ?? entry.zh;
      if (vars) {
        for (const [name, value] of Object.entries(vars)) text = text.replaceAll('{' + name + '}', String(value));
      }
      return text;
    },
    [t, locale],
  );

  /* ----------------------------- state ----------------------------- */

  const [status, setStatus] = useState<ViewerStatus>(() => (pdfUrl ? 'loading' : 'empty'));
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [pageDims, setPageDims] = useState<PageDim[]>([]);
  const [layoutVersion, setLayoutVersion] = useState(0);
  const [docVersion, setDocVersion] = useState(0);
  const [loadError, setLoadError] = useState<LoadError | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const [renderedPages, setRenderedPages] = useState<Set<number>>(() => new Set<number>());
  const [failedPages, setFailedPages] = useState<Set<number>>(() => new Set<number>());

  const [currentPage, setCurrentPage] = useState(1);
  const [zoomPct, setZoomPct] = useState(100);
  const [fitBase, setFitBase] = useState<FitBase>('width');
  const [customZoom, setCustomZoom] = useState(false);
  const [paneSize, setPaneSize] = useState({ width: 0, height: 0 });

  // Search is collapsed by default to keep the compact toolbar tidy in a
  // narrow split pane; the toolbar search button opens & focuses the input.
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<SearchMatch[]>([]);
  const [activeMatchIndex, setActiveMatchIndex] = useState(-1);
  const [searching, setSearching] = useState(false);

  // V0.3 interaction modes: controlled via interactionMode, internal fallback otherwise.
  // Browse = Ctrl/Cmd+click reverse sync + text selection; Sync = plain-click reverse sync;
  // Layout = visual object map overlay + drag-to-intent (no reverse sync / no text selection).
  const [internalMode, setInternalMode] = useState<PdfInteractionMode>('browse');
  const [selectedId, setSelectedId] = useState<string | null>(layout?.selectedObjectId ?? null);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [hoverTip, setHoverTip] = useState<HoverTipState | null>(null);
  const [blockedNotice, setBlockedNotice] = useState<BlockedNotice | null>(null);
  const [syncHighlight, setSyncHighlight] = useState<SyncHighlightState | null>(null);
  const [downloadBusy, setDownloadBusy] = useState(false);

  /* ----------------------------- refs ----------------------------- */

  const disposedRef = useRef(false);
  const loadRequestRef = useRef(0);
  const docRef = useRef<PDFDocumentProxy | null>(null);
  const loadingTaskRef = useRef<PDFDocumentLoadingTask | null>(null);
  const loadedKeyRef = useRef('');
  const pdfDocRef = useRef<PDFDocumentProxy | null>(null);
  const numPagesRef = useRef(0);
  const dimsRef = useRef<PageDim[]>([]);
  const scaleRef = useRef(1);
  const currentPageRef = useRef(1);
  const fitBaseRef = useRef<FitBase>('width');
  const zoomPctRef = useRef(100);
  const paneSizeRef = useRef({ width: 0, height: 0 });
  const syncTargetRef = useRef<PdfSyncTarget | null>(syncTarget);
  const onReverseSyncRef = useRef<RealPdfPreviewProps['onReverseSync']>(onReverseSync);
  const statusRef = useRef<ViewerStatus>(status);
  const modeRef = useRef<PdfInteractionMode>('browse');
  const interactionModeRef = useRef<PdfInteractionMode | undefined>(interactionMode);
  const onModeChangeRef = useRef<RealPdfPreviewProps['onInteractionModeChange']>(onInteractionModeChange);
  const canUseLayoutRef = useRef(false);
  const layoutConfigRef = useRef<PdfLayoutConfig | null>(layout ?? null);
  const layoutMapRef = useRef<DocumentObjectMap | null>(layout?.map ?? null);
  const layoutTemplateRef = useRef<TemplateProfile | null | undefined>(layout?.template ?? null);
  const layoutBusyRef = useRef(false);
  const selectedIdRef = useRef<string | null>(layout?.selectedObjectId ?? null);
  const layoutViewsRef = useRef<LayoutViews>({ renderable: [], unmapped: [], byPage: new Map() });
  const sessionRef = useRef<PointerSession | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const blockedTimerRef = useRef(0);
  const suppressPageClickUntilRef = useRef(0);
  const prevPropSelectedRef = useRef<string | null>(layout?.selectedObjectId ?? null);
  const hideHoverRef = useRef<() => void>(() => undefined);
  const trRef = useRef<Translate>((key) => key);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLElement | null>(null);
  const pageElsRef = useRef<Array<HTMLElement | null>>([]);
  const canvasElsRef = useRef<Array<HTMLCanvasElement | null>>([]);
  const textLayerElsRef = useRef<Array<HTMLDivElement | null>>([]);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchToggleRef = useRef<HTMLButtonElement | null>(null);

  const runtimeRef = useRef<Map<number, PageRuntime>>(new Map());
  const highQueueRef = useRef<number[]>([]);
  const lowQueueRef = useRef<number[]>([]);
  const activeRendersRef = useRef(0);
  const queueGenRef = useRef(0);
  const renderEpochRef = useRef(0);
  const runPageRef = useRef<(page: number) => Promise<void>>(async () => undefined);

  const textContentPromisesRef = useRef<Map<number, Promise<PdfTextContent>>>(new Map());
  const searchDataCacheRef = useRef<Map<number, PageSearchData>>(new Map());
  const matchesRef = useRef<SearchMatch[]>([]);
  const activeMatchRef = useRef(-1);
  const lastSearchQueryRef = useRef('');
  const searchRunRef = useRef(0);

  const pendingReloadAnchorRef = useRef<ViewAnchor | null>(null);
  const pendingZoomAnchorRef = useRef<ViewAnchor | null>(null);
  const firstLayoutRef = useRef(true);
  const rafRef = useRef(0);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const downloadRevokeTimerRef = useRef(0);
  const downloadObjectUrlRef = useRef('');

  /* ----------------------------- derived values ----------------------------- */

  const baseScales = useMemo(() => computeBaseScales(paneSize.width, paneSize.height, pageDims), [paneSize, pageDims]);
  const effectiveScale = useMemo(
    () => computeEffectiveScale(baseScales, fitBase, zoomPct),
    [baseScales, fitBase, zoomPct],
  );

  const mode: PdfInteractionMode = interactionMode ?? internalMode;
  const layoutActive = mode === 'layout';
  const layoutConfig = layout ?? null;
  const layoutMap = layoutConfig?.map ?? null;
  const layoutTemplate = layoutConfig?.template ?? layoutMap?.template ?? null;
  const layoutBusy = Boolean(layoutConfig?.busy);
  const canUseLayout = Boolean(layoutConfig) || (interactionMode !== undefined && Boolean(onInteractionModeChange));
  const layoutViews = useMemo(() => buildLayoutViews(layoutMap, tr), [layoutMap, tr]);

  const hasSyncTarget = Boolean(syncTarget);
  const syncNonce = syncTarget ? syncTarget.nonce : 0;
  const syncPage = syncTarget ? syncTarget.page : 0;
  const syncX = syncTarget ? syncTarget.x : 0;
  const syncY = syncTarget ? syncTarget.y : 0;
  const syncW = syncTarget ? syncTarget.width : 0;
  const syncH = syncTarget ? syncTarget.height : 0;

  /* Keep render-time values available to imperative code. */
  pdfDocRef.current = pdfDoc;
  numPagesRef.current = numPages;
  dimsRef.current = pageDims;
  scaleRef.current = effectiveScale;
  fitBaseRef.current = fitBase;
  zoomPctRef.current = zoomPct;
  paneSizeRef.current = paneSize;
  syncTargetRef.current = syncTarget;
  statusRef.current = status;
  onReverseSyncRef.current = onReverseSync;
  modeRef.current = mode;
  interactionModeRef.current = interactionMode;
  onModeChangeRef.current = onInteractionModeChange;
  canUseLayoutRef.current = canUseLayout;
  layoutConfigRef.current = layoutConfig;
  layoutMapRef.current = layoutMap;
  layoutTemplateRef.current = layoutTemplate;
  layoutBusyRef.current = layoutBusy;
  selectedIdRef.current = selectedId;
  layoutViewsRef.current = layoutViews;
  trRef.current = tr;
  hideHoverRef.current = () => {
    setHoveredId(null);
    setHoverTip(null);
  };

  /* ----------------------------- small state helpers ----------------------------- */

  const applyCurrentPage = useCallback((page: number) => {
    const total = Math.max(1, numPagesRef.current || 1);
    const next = clamp(Math.round(Number.isFinite(page) ? page : 1), 1, total);
    if (currentPageRef.current === next) return;
    currentPageRef.current = next;
    setCurrentPage(next);
  }, []);

  const applyMatches = useCallback((list: SearchMatch[]) => {
    matchesRef.current = list;
    setMatches(list);
  }, []);

  const applyActiveMatch = useCallback((index: number) => {
    const next = Number.isFinite(index) ? Math.round(index) : -1;
    activeMatchRef.current = next;
    setActiveMatchIndex(next);
  }, []);

  const updateCurrentPageFromScroll = useCallback(() => {
    const scroller = scrollRef.current;
    const total = numPagesRef.current;
    if (!scroller || total <= 0) return;
    const page = pageAtProbe(scroller, pageElsRef.current, total, PROBE_RATIO);
    applyCurrentPage(page);
  }, [applyCurrentPage]);

  const scheduleCurrentPageUpdate = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = 0;
      updateCurrentPageFromScroll();
    });
  }, [updateCurrentPageFromScroll]);

  const captureAnchor = useCallback((): ViewAnchor | null => {
    const scroller = scrollRef.current;
    const total = numPagesRef.current;
    if (!scroller || total <= 0) return null;
    const page = pageAtProbe(scroller, pageElsRef.current, total, PROBE_RATIO);
    const el = pageElsRef.current[page - 1];
    if (!el) return null;
    const sRect = scroller.getBoundingClientRect();
    const pRect = el.getBoundingClientRect();
    const height = pRect.height || 1;
    const pageTop = pRect.top - sRect.top + scroller.scrollTop;
    return { page, rel: (scroller.scrollTop - pageTop) / height };
  }, []);

  const restoreAnchor = useCallback(
    (anchor: ViewAnchor) => {
      const total = Math.max(1, numPagesRef.current || 1);
      const page = clamp(Math.round(anchor.page), 1, total);
      applyCurrentPage(page);
      const scroller = scrollRef.current;
      if (!scroller) return;
      const el = pageElsRef.current[page - 1];
      if (!el) {
        scheduleCurrentPageUpdate();
        return;
      }
      const sRect = scroller.getBoundingClientRect();
      const pRect = el.getBoundingClientRect();
      const pageTop = pRect.top - sRect.top + scroller.scrollTop;
      const rel = anchor.page > total ? 0 : anchor.rel;
      const target = pageTop + rel * (pRect.height || 0);
      const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      scroller.scrollTop = clamp(target, 0, maxScroll);
      scheduleCurrentPageUpdate();
    },
    [applyCurrentPage, scheduleCurrentPageUpdate],
  );

  /* ----------------------------- render engine ----------------------------- */

  const ensureRuntime = useCallback((page: number): PageRuntime => {
    const map = runtimeRef.current;
    let runtime = map.get(page);
    if (!runtime) {
      runtime = {
        page,
        canvasEpoch: -1,
        failedEpoch: null,
        textReady: false,
        textFailed: false,
        textLayerRendering: false,
        textLayer: null,
        renderTask: null,
        rendering: false,
        queued: false,
      };
      map.set(page, runtime);
    }
    return runtime;
  }, []);

  const updateFailedPage = useCallback((page: number, failed: boolean) => {
    setFailedPages((prev) => {
      const has = prev.has(page);
      if (has === failed) return prev;
      const next = new Set(prev);
      if (failed) next.add(page);
      else next.delete(page);
      return next;
    });
  }, []);

  const markPageRendered = useCallback((page: number) => {
    setRenderedPages((prev) => {
      if (prev.has(page)) return prev;
      const next = new Set(prev);
      next.add(page);
      return next;
    });
  }, []);

  const markPageUnrendered = useCallback((page: number) => {
    setRenderedPages((prev) => {
      if (!prev.has(page)) return prev;
      const next = new Set(prev);
      next.delete(page);
      return next;
    });
  }, []);

  const getPageTextContent = useCallback((page: number): Promise<PdfTextContent> => {
    const cache = textContentPromisesRef.current;
    const cached = cache.get(page);
    if (cached) return cached;
    const doc = pdfDocRef.current;
    if (!doc) return Promise.reject(new Error('No PDF document loaded.'));
    const promise = doc.getPage(page).then((pageProxy) => pageProxy.getTextContent());
    cache.set(page, promise);
    promise.catch(() => {
      if (cache.get(page) === promise) cache.delete(page);
    });
    return promise;
  }, []);

  const getSearchData = useCallback(
    (page: number, textContent: PdfTextContent, dim: PageDim): PageSearchData => {
      const cache = searchDataCacheRef.current;
      const existing = cache.get(page);
      if (existing) return existing;
      const data = buildPageSearchData(page, textContent, dim);
      cache.set(page, data);
      return data;
    },
    [],
  );

  const pumpQueue = useCallback(() => {
    if (disposedRef.current) return;
    const generation = queueGenRef.current;
    while (activeRendersRef.current < MAX_CONCURRENT_RENDERS) {
      const queue = highQueueRef.current.length > 0 ? highQueueRef.current : lowQueueRef.current;
      if (queue.length === 0) return;
      const page = queue.shift() as number;
      const runtime = runtimeRef.current.get(page);
      if (!runtime) continue;
      if (!runtime.queued) continue;
      runtime.queued = false;
      if (runtime.rendering) continue;
      const epoch = renderEpochRef.current;
      if (runtime.failedEpoch === epoch) continue;
      if (runtime.canvasEpoch === epoch && (runtime.textReady || runtime.textFailed)) continue;
      activeRendersRef.current += 1;
      void runPageRef
        .current(page)
        .catch(() => undefined)
        .finally(() => {
          if (queueGenRef.current !== generation) return;
          activeRendersRef.current = Math.max(0, activeRendersRef.current - 1);
          pumpQueue();
        });
    }
  }, []);

  const enqueuePage = useCallback(
    (page: number, highPriority = false, force = false) => {
      if (disposedRef.current) return;
      if (!pdfDocRef.current) return;
      const total = numPagesRef.current;
      if (total > 0 && (page < 1 || page > total)) return;
      const runtime = ensureRuntime(page);
      if (runtime.rendering) return;
      if (runtime.queued) {
        if (highPriority) {
          const lowIndex = lowQueueRef.current.indexOf(page);
          if (lowIndex >= 0) {
            lowQueueRef.current.splice(lowIndex, 1);
            highQueueRef.current.push(page);
            pumpQueue();
          }
        }
        return;
      }
      const epoch = renderEpochRef.current;
      if (!force) {
        if (runtime.canvasEpoch === epoch && (runtime.textReady || runtime.textFailed)) return;
        if (runtime.failedEpoch === epoch) return;
      }
      runtime.queued = true;
      const queue = highPriority ? highQueueRef.current : lowQueueRef.current;
      if (!queue.includes(page)) queue.push(page);
      pumpQueue();
    },
    [ensureRuntime, pumpQueue],
  );

  const runPage = useCallback(
    async (page: number) => {
      if (disposedRef.current) return;
      const runtime = ensureRuntime(page);
      if (runtime.rendering) return;
      runtime.rendering = true;
      try {
        let guard = 0;
        while (guard < 32) {
          guard += 1;
          const doc = pdfDocRef.current;
          if (!doc || disposedRef.current) return;
          const epoch = renderEpochRef.current;
          const dim = dimsRef.current[page - 1];
          if (!dim) return;

          /* 1. Canvas at the current zoom epoch. */
          if (runtime.canvasEpoch !== epoch) {
            if (runtime.failedEpoch === epoch) break;
            const canvas = canvasElsRef.current[page - 1];
            if (!canvas) break;
            let pageProxy: PDFPageProxy;
            try {
              pageProxy = await doc.getPage(page);
            } catch {
              if (doc === pdfDocRef.current && !disposedRef.current) {
                runtime.failedEpoch = epoch;
                updateFailedPage(page, true);
              }
              break;
            }
            if (doc !== pdfDocRef.current || disposedRef.current) return;
            if (epoch !== renderEpochRef.current) continue;
            try {
              const scale = scaleRef.current;
              const cssW = Math.max(1, Math.floor(dim.width * scale + 1e-4));
              const dpr = clamp(window.devicePixelRatio || 1, 1, MAX_DPR);
              const renderScale = (cssW * dpr) / Math.max(1, dim.width);
              const viewport = pageProxy.getViewport({ scale: renderScale });
              canvas.width = Math.max(1, Math.round(viewport.width));
              canvas.height = Math.max(1, Math.round(viewport.height));
              const task = pageProxy.render({ canvas, viewport, background: '#ffffff' });
              runtime.renderTask = task;
              try {
                await task.promise;
              } catch (error) {
                const name = (error as { name?: string } | null)?.name;
                if (name !== 'RenderingCancelledException') throw error;
              } finally {
                if (runtime.renderTask === task) runtime.renderTask = null;
              }
              if (doc !== pdfDocRef.current || disposedRef.current) return;
              if (epoch !== renderEpochRef.current) continue;
              runtime.failedEpoch = null;
              runtime.canvasEpoch = epoch;
              updateFailedPage(page, false);
              markPageRendered(page);
            } catch {
              if (doc !== pdfDocRef.current || disposedRef.current) return;
              if (epoch === renderEpochRef.current) {
                runtime.failedEpoch = epoch;
                updateFailedPage(page, true);
                break;
              }
              continue;
            }
            continue;
          }

          /* 2. Text layer (built once per document; CSS variables handle zoom). */
          if (!runtime.textReady && !runtime.textFailed && !runtime.textLayerRendering) {
            runtime.textLayerRendering = true;
            try {
              const textEl = textLayerElsRef.current[page - 1];
              if (!textEl) {
                runtime.textFailed = true;
              } else {
                const pageProxy = await doc.getPage(page);
                const textContent = await getPageTextContent(page);
                if (doc !== pdfDocRef.current || disposedRef.current) return;
                if (epoch !== renderEpochRef.current) continue;
                if (!textEl.isConnected) {
                  runtime.textFailed = true;
                } else {
                  if (runtime.textLayer) {
                    try {
                      runtime.textLayer.cancel();
                    } catch {
                      /* ignore */
                    }
                    runtime.textLayer = null;
                  }
                  textEl.replaceChildren();
                  const viewport = pageProxy.getViewport({ scale: scaleRef.current });
                  const layer = new pdfjsLib.TextLayer({
                    textContentSource: textContent,
                    container: textEl,
                    viewport,
                  });
                  runtime.textLayer = layer;
                  try {
                    await layer.render();
                  } catch {
                    if (doc === pdfDocRef.current && !disposedRef.current && runtime.textLayer === layer) {
                      runtime.textFailed = true;
                    }
                  }
                  if (doc !== pdfDocRef.current || disposedRef.current) return;
                  if (runtime.textLayer === layer) {
                    const end = document.createElement('div');
                    end.className = 'endOfContent';
                    textEl.append(end);
                    runtime.textReady = true;
                  }
                }
              }
            } catch {
              if (doc === pdfDocRef.current && !disposedRef.current) runtime.textFailed = true;
            } finally {
              runtime.textLayerRendering = false;
            }
          }

          /* 3. Done, or own epoch changed while we were busy. */
          const currentEpoch = renderEpochRef.current;
          if (runtime.canvasEpoch !== currentEpoch) {
            if (runtime.failedEpoch === currentEpoch) break;
            continue;
          }
          if (runtime.textReady || runtime.textFailed) break;
        }
      } finally {
        runtime.rendering = false;
        if (
          !disposedRef.current &&
          pdfDocRef.current &&
          runtime.canvasEpoch !== -1 &&
          runtime.canvasEpoch !== renderEpochRef.current &&
          runtime.failedEpoch !== renderEpochRef.current
        ) {
          enqueuePage(page, true);
        }
      }
    },
    [ensureRuntime, enqueuePage, getPageTextContent, markPageRendered, updateFailedPage],
  );
  runPageRef.current = runPage;

  const unloadPage = useCallback(
    (page: number) => {
      const runtime = runtimeRef.current.get(page);
      if (!runtime || runtime.rendering || runtime.queued) return;
      if (runtime.renderTask) {
        try {
          runtime.renderTask.cancel();
        } catch {
          /* ignore */
        }
        runtime.renderTask = null;
      }
      if (runtime.textLayer) {
        try {
          runtime.textLayer.cancel();
        } catch {
          /* ignore */
        }
        runtime.textLayer = null;
      }
      runtime.textReady = false;
      runtime.textFailed = false;
      runtime.textLayerRendering = false;
      runtime.canvasEpoch = -1;
      runtime.failedEpoch = null;
      const canvas = canvasElsRef.current[page - 1];
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      const textEl = textLayerElsRef.current[page - 1];
      if (textEl) textEl.replaceChildren();
      markPageUnrendered(page);
      updateFailedPage(page, false);
    },
    [markPageUnrendered, updateFailedPage],
  );

  const disposeRenderers = useCallback(() => {
    renderEpochRef.current += 1;
    queueGenRef.current += 1;
    highQueueRef.current = [];
    lowQueueRef.current = [];
    activeRendersRef.current = 0;
    for (const runtime of runtimeRef.current.values()) {
      if (runtime.renderTask) {
        try {
          runtime.renderTask.cancel();
        } catch {
          /* ignore */
        }
        runtime.renderTask = null;
      }
      if (runtime.textLayer) {
        try {
          runtime.textLayer.cancel();
        } catch {
          /* ignore */
        }
        runtime.textLayer = null;
      }
      runtime.rendering = false;
      runtime.queued = false;
      runtime.textLayerRendering = false;
      runtime.textReady = false;
      runtime.textFailed = false;
      runtime.canvasEpoch = -1;
      runtime.failedEpoch = null;
    }
    runtimeRef.current.clear();
    for (const canvas of canvasElsRef.current) {
      if (!canvas) continue;
      try {
        canvas.width = 0;
        canvas.height = 0;
      } catch {
        /* ignore */
      }
    }
    for (const textEl of textLayerElsRef.current) {
      if (textEl) textEl.replaceChildren();
    }
  }, []);

  /* ----------------------------- page / scroll actions ----------------------------- */

  const goToPage = useCallback(
    (target: number) => {
      const total = numPagesRef.current;
      if (total <= 0) return;
      const page = clamp(Math.round(target), 1, total);
      applyCurrentPage(page);
      const scroller = scrollRef.current;
      const el = pageElsRef.current[page - 1];
      if (scroller && el) {
        const sRect = scroller.getBoundingClientRect();
        const pRect = el.getBoundingClientRect();
        const pageTop = pRect.top - sRect.top + scroller.scrollTop;
        const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        scroller.scrollTop = clamp(pageTop - 10, 0, maxScroll);
        scheduleCurrentPageUpdate();
      }
    },
    [applyCurrentPage, scheduleCurrentPageUpdate],
  );

  const scrollToMatch = useCallback(
    (match: SearchMatch) => {
      const scroller = scrollRef.current;
      if (!scroller) return;
      const el = pageElsRef.current[match.page - 1];
      if (!el) return;
      const dim = dimsRef.current[match.page - 1];
      const unit = scaleRef.current * (dim?.userUnit ?? 1);
      const first = match.rects[0];
      const rectY = first ? Math.max(0, first.y) * unit : 0;
      const sRect = scroller.getBoundingClientRect();
      const pRect = el.getBoundingClientRect();
      const pageTop = pRect.top - sRect.top + scroller.scrollTop;
      const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      scroller.scrollTop = clamp(pageTop + rectY - scroller.clientHeight * 0.3, 0, maxScroll);
      applyCurrentPage(match.page);
      scheduleCurrentPageUpdate();
    },
    [applyCurrentPage, scheduleCurrentPageUpdate],
  );

  const goToMatch = useCallback(
    (index: number) => {
      const list = matchesRef.current;
      if (list.length === 0) return;
      const next = ((index % list.length) + list.length) % list.length;
      applyActiveMatch(next);
      scrollToMatch(list[next]);
    },
    [applyActiveMatch, scrollToMatch],
  );

  const stepMatch = useCallback(
    (delta: number) => {
      const list = matchesRef.current;
      if (list.length === 0) return;
      const current = activeMatchRef.current;
      const base = current >= 0 ? current : delta > 0 ? -1 : 0;
      goToMatch(base + delta);
    },
    [goToMatch],
  );

  /* ----------------------------- V0.3 layout edit mode handlers ----------------------------- */

  const applyMode = useCallback((next: PdfInteractionMode) => {
    if (interactionModeRef.current === undefined) setInternalMode(next);
    onModeChangeRef.current?.(next);
  }, []);

  const clearDragSession = useCallback(() => {
    sessionRef.current = null;
    dragRef.current = null;
    setDragState(null);
    setHoveredId(null);
    setHoverTip(null);
  }, []);

  const exitLayoutMode = useCallback(() => {
    clearDragSession();
    setBlockedNotice(null);
    if (blockedTimerRef.current) {
      window.clearTimeout(blockedTimerRef.current);
      blockedTimerRef.current = 0;
    }
    if (interactionModeRef.current === undefined) {
      setInternalMode('browse');
      layoutConfigRef.current?.onExitEdit?.();
    } else if (layoutConfigRef.current?.onExitEdit) {
      layoutConfigRef.current.onExitEdit();
    } else {
      onModeChangeRef.current?.('browse');
    }
  }, [clearDragSession]);

  const handleModeClick = useCallback(
    (target: 'browse' | 'sync' | 'layout') => {
      const current = modeRef.current;
      if (target === 'layout') {
        if (current === 'layout') {
          exitLayoutMode();
          return;
        }
        if (!canUseLayoutRef.current) return;
        clearDragSession();
        applyMode('layout');
        return;
      }
      if (target === 'sync') {
        // Clicking the active locate button returns to browse (V0.2 toggle compatibility).
        applyMode(current === 'sync' ? 'browse' : 'sync');
        return;
      }
      if (current !== 'browse') applyMode('browse');
    },
    [applyMode, clearDragSession, exitLayoutMode],
  );

  const selectObjectById = useCallback((id: string | null) => {
    const config = layoutConfigRef.current;
    if (id === selectedIdRef.current) return;
    selectedIdRef.current = id;
    setSelectedId(id);
    config?.onSelectObject(id);
  }, []);

  const showBlockedNotice = useCallback((notice: BlockedNotice) => {
    setBlockedNotice(notice);
    if (blockedTimerRef.current) window.clearTimeout(blockedTimerRef.current);
    blockedTimerRef.current = window.setTimeout(() => {
      blockedTimerRef.current = 0;
      setBlockedNotice(null);
    }, BLOCKED_NOTICE_MS);
  }, []);

  const computeDropForClient = useCallback(
    (clientX: number, clientY: number): { page: number; drop: DropResolution } | null => {
      const total = numPagesRef.current || 0;
      if (total <= 0) return null;
      let page = 0;
      let rect: DOMRect | null = null;
      for (let p = 1; p <= total; p += 1) {
        const el = pageElsRef.current[p - 1];
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (clientX >= r.left - 2 && clientX <= r.right + 2 && clientY >= r.top - 2 && clientY <= r.bottom + 2) {
          page = p;
          rect = r;
          break;
        }
      }
      if (!page || !rect) return null;
      const dim = dimsRef.current[page - 1];
      if (!dim) return null;
      const k = scaleRef.current * (dim.userUnit || 1);
      const localX = clamp(clientX - rect.left, 0, Math.max(1, rect.width));
      const localY = clamp(clientY - rect.top, 0, Math.max(1, rect.height));
      const xPt = k > 0 ? localX / k : 0;
      const yPt = k > 0 ? localY / k : 0;
      const drop = resolveDropAt(layoutMapRef.current, layoutTemplateRef.current, page, xPt, yPt, dim, trRef.current);
      return { page, drop };
    },
    [],
  );

    const finishDrop = useCallback(
    (objectId: string, clientX: number, clientY: number) => {
      if (modeRef.current !== 'layout' || disposedRef.current) return;
      const config = layoutConfigRef.current;
      const view = layoutViewsRef.current.renderable.find((item) => item.objectId === objectId) ?? null;
      const objectLabel = view?.chipTitle ?? objectId;
      suppressPageClickUntilRef.current = Date.now() + 300;
      const translate = trRef.current;
      if (layoutBusyRef.current) {
        const reason = translate('pdfPreview.layout.blocked.busy');
        showBlockedNotice({
          objectId,
          objectLabel,
          page: 0,
          zoneLabel: '',
          columnLabel: '',
          reason,
          code: 'busy',
          message: translate('pdfPreview.layout.blockedBusy', { object: objectLabel }),
        });
        return;
      }
      const computed = computeDropForClient(clientX, clientY);
      if (!computed) {
        const reason = translate('pdfPreview.layout.blocked.outside');
        showBlockedNotice({
          objectId,
          objectLabel,
          page: 0,
          zoneLabel: '',
          columnLabel: '',
          reason,
          code: 'outside',
          message: translate('pdfPreview.layout.blockedOutside', { object: objectLabel }),
        });
        return;
      }
      const { page, drop } = computed;
      const columnLabel = columnTextFor(drop.column, drop.columnSide, drop.columns, translate);
      const target: PdfLayoutDropTarget = {
        kind: drop.targetKind,
        page,
        ...(drop.anchor ? { anchor: drop.anchor } : {}),
        column: drop.column,
      };
      const payload: PdfLayoutDrop = {
        objectId,
        page,
        x: round2(drop.xPt),
        y: round2(drop.yPt),
        column: drop.column,
        target,
        zoneLabel: drop.zoneLabel,
        ...(drop.blocked ? { blockedReason: drop.blockedReason ?? '' } : {}),
      };
      if (drop.blocked) {
        const reason = drop.blockedReason ?? translate('pdfPreview.layout.blocked.anchorMove');
        showBlockedNotice({
          objectId,
          objectLabel,
          page,
          zoneLabel: drop.zoneLabel,
          columnLabel,
          reason,
          code: drop.blockedCode ?? 'template',
          message: translate('pdfPreview.layout.blockedDrop', {
            object: objectLabel,
            target: drop.zoneLabel,
            column: columnLabel,
            reason,
          }),
        });
        config?.onLayoutBlocked?.({ objectId, objectLabel, page, zoneLabel: drop.zoneLabel, reason, drop: payload });
        return;
      }
      setBlockedNotice(null);
      if (blockedTimerRef.current) {
        window.clearTimeout(blockedTimerRef.current);
        blockedTimerRef.current = 0;
      }
      config?.onLayoutDrop(payload);
    },
    [computeDropForClient, showBlockedNotice],
  );

  const handleObjectPointerDown = useCallback(
    (objectId: string, page: number, event: ReactPointerEvent<HTMLElement>) => {
      if (modeRef.current !== 'layout' || event.button !== 0) return;
      event.stopPropagation();
      selectObjectById(objectId);
      setBlockedNotice(null);
      setHoverTip(null);
      if (layoutBusyRef.current) return;
      const element = event.currentTarget;
      sessionRef.current = {
        objectId,
        page,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        moved: false,
        element,
      };
      try {
        element.setPointerCapture(event.pointerId);
      } catch {
        /* pointer capture is best-effort */
      }
    },
    [selectObjectById],
  );

  const handleObjectPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const session = sessionRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      event.stopPropagation();
      if (!session.moved) {
        const distance = Math.hypot(event.clientX - session.startX, event.clientY - session.startY);
        if (distance <= DRAG_THRESHOLD_PX) return;
        session.moved = true;
        setHoveredId(null);
        setHoverTip(null);
        setBlockedNotice(null);
      }
      const computed = computeDropForClient(event.clientX, event.clientY);
      const previous = dragRef.current;
      const next: DragState = computed
        ? {
            objectId: session.objectId,
            page: computed.page,
            insidePage: true,
            clientX: event.clientX,
            clientY: event.clientY,
            drop: computed.drop,
          }
        : {
            objectId: session.objectId,
            page: previous?.page ?? session.page,
            insidePage: false,
            clientX: event.clientX,
            clientY: event.clientY,
            drop: null,
          };
      dragRef.current = next;
      setDragState(next);
    },
    [computeDropForClient],
  );

  const handleObjectPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const session = sessionRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      event.stopPropagation();
      sessionRef.current = null;
      try {
        if (session.element?.hasPointerCapture(event.pointerId)) session.element.releasePointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }
      const wasDrag = session.moved;
      dragRef.current = null;
      setDragState(null);
      setHoverTip(null);
      if (wasDrag) finishDrop(session.objectId, event.clientX, event.clientY);
    },
    [finishDrop],
  );

  const handleObjectPointerCancel = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const session = sessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    sessionRef.current = null;
    try {
      if (session.element?.hasPointerCapture(event.pointerId)) session.element.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    dragRef.current = null;
    setDragState(null);
    setHoveredId(null);
    setHoverTip(null);
  }, []);

  const handleObjectLostCapture = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const session = sessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    sessionRef.current = null;
    dragRef.current = null;
    setDragState(null);
    setHoveredId(null);
    setHoverTip(null);
  }, []);

  const handleObjectClick = useCallback(
    (objectId: string, event: ReactMouseEvent<HTMLElement>) => {
      if (modeRef.current !== 'layout') return;
      event.stopPropagation();
      selectObjectById(objectId);
    },
    [selectObjectById],
  );

  const handleObjectKeyDown = useCallback(
    (objectId: string, event: ReactKeyboardEvent<HTMLElement>) => {
      if (modeRef.current !== 'layout') return;
      if (event.key === 'Escape' && (sessionRef.current || dragRef.current)) {
        event.preventDefault();
        event.stopPropagation();
        clearDragSession();
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        event.stopPropagation();
        selectObjectById(objectId);
      }
    },
    [clearDragSession, selectObjectById],
  );

  const handleObjectPointerEnter = useCallback((objectId: string, event: ReactPointerEvent<HTMLElement>) => {
    if (modeRef.current !== 'layout') return;
    if (dragRef.current) return;
    setHoveredId(objectId);
    const rect = event.currentTarget.getBoundingClientRect();
    const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1440;
    const viewportH = typeof window !== 'undefined' ? window.innerHeight : 900;
    const margin = 8;
    const tooltipW = 264;
    const estimatedH = 250;
    const rootRect = rootRef.current?.getBoundingClientRect() ?? null;
    const rootLeft = rootRect ? rootRect.left + margin : margin;
    const rootRight = rootRect ? rootRect.right - margin : viewportW - margin;
    // Prefer keeping the tooltip inside the preview pane; fall back to the viewport in very narrow panes.
    const boundsLeft = rootRect && rootRight - rootLeft >= tooltipW + 16 ? rootLeft : margin;
    const boundsRight = rootRect && rootRight - rootLeft >= tooltipW + 16 ? rootRight : viewportW - margin;
    let placement: HoverTipState['placement'];
    let left: number;
    let top: number;
    if (rect.right + margin + tooltipW <= boundsRight) {
      placement = 'right';
      left = rect.right + margin;
      top = clamp(rect.top, margin, Math.max(margin, viewportH - 280));
    } else if (rect.left - margin - tooltipW >= boundsLeft) {
      placement = 'left';
      left = rect.left - margin - tooltipW;
      top = clamp(rect.top, margin, Math.max(margin, viewportH - 280));
    } else if (rect.bottom + margin + estimatedH <= viewportH - margin) {
      placement = 'below';
      left = clamp(rect.left, boundsLeft, Math.max(boundsLeft, boundsRight - tooltipW));
      top = rect.bottom + margin;
    } else {
      placement = 'above';
      left = clamp(rect.left, boundsLeft, Math.max(boundsLeft, boundsRight - tooltipW));
      top = Math.max(rect.top - margin, margin + 240);
    }
    setHoverTip({ objectId, left, top, placement });
  }, []);

  const handleObjectPointerLeave = useCallback((objectId: string) => {
    if (dragRef.current || sessionRef.current) return;
    setHoveredId((current) => (current === objectId ? null : current));
    setHoverTip((current) => (current?.objectId === objectId ? null : current));
  }, []);

  const handlePageMouseDown = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (modeRef.current === 'layout') {
      dragStartRef.current = null;
      return;
    }
    dragStartRef.current = { x: event.clientX, y: event.clientY };
    const target = event.target as Element | null;
    if (target && typeof target.closest === 'function') {
      const layer = target.closest('.rp-text-layer');
      if (layer) layer.classList.add('selecting');
    }
  }, []);

  const handlePageClick = useCallback((page: number, event: ReactMouseEvent<HTMLElement>) => {
    const drag = dragStartRef.current;
    dragStartRef.current = null;
    if (modeRef.current === 'layout') {
      // Object boxes stop propagation; clicking empty page space clears selection.
      if (Date.now() <= suppressPageClickUntilRef.current) return;
      if (layoutConfigRef.current) selectObjectById(null);
      return;
    }
    const explicit = event.ctrlKey || event.metaKey;
    const dragDistance = drag ? Math.hypot(event.clientX - drag.x, event.clientY - drag.y) : 0;
    if (!explicit) {
      if (modeRef.current !== 'sync') return;
      if (event.detail > 1) return;
      if (dragDistance > 5) return;
      const selection = typeof window.getSelection === 'function' ? window.getSelection() : null;
      if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) return;
    }
    const callback = onReverseSyncRef.current;
    if (!callback) return;
    const doc = pdfDocRef.current;
    const dom = event.currentTarget;
    if (!doc || !dom) return;
    const rect = dom.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const localX = clamp(event.clientX - rect.left, 0, rect.width);
    const localY = clamp(event.clientY - rect.top, 0, rect.height);
    const dim = dimsRef.current[page - 1];
    if (!dim) return;
    const scale = scaleRef.current;
    void (async () => {
      try {
        const pageProxy = await doc.getPage(page);
        if (docRef.current !== doc) return;
        const viewport = pageProxy.getViewport({ scale });
        const cssW = Math.max(1, Math.floor(dim.width * scale + 1e-4));
        const cssH = Math.max(1, Math.floor(dim.height * scale + 1e-4));
        const vx = (localX / cssW) * viewport.width;
        const vy = (localY / cssH) * viewport.height;
        const pdfPoint = viewport.convertToPdfPoint(vx, vy) as [number, number];
        const [xMin, yMin, xMax, yMax] = viewport.viewBox;
        const sx = clamp(pdfPoint[0] - xMin, 0, Math.max(0, xMax - xMin));
        const sy = clamp(yMax - pdfPoint[1], 0, Math.max(0, yMax - yMin));
        callback(page, Math.round(sx * 100) / 100, Math.round(sy * 100) / 100);
      } catch {
        /* ignore mapping failures (e.g. document swapped mid-click) */
      }
    })();
  }, [selectObjectById]);

  /* ----------------------------- zoom / fit ----------------------------- */

  const zoomBy = useCallback(
    (delta: number) => {
      const current = zoomPctRef.current;
      const next = clamp(current + delta, ZOOM_MIN, ZOOM_MAX);
      if (next === current) return;
      const isBaseReset = next === 100;
      const nextBase = computeBaseScales(paneSizeRef.current.width, paneSizeRef.current.height, dimsRef.current);
      const nextScale = computeEffectiveScale(nextBase, fitBaseRef.current, next);
      if (pdfDocRef.current && Math.abs(nextScale - scaleRef.current) > 1e-4) {
        const anchor = captureAnchor();
        if (anchor) pendingZoomAnchorRef.current = anchor;
      }
      setCustomZoom(!isBaseReset);
      setZoomPct(next);
    },
    [captureAnchor],
  );

  const resetZoomToFitWidth = useCallback(() => {
    const nextBase = computeBaseScales(paneSizeRef.current.width, paneSizeRef.current.height, dimsRef.current);
    const nextScale = computeEffectiveScale(nextBase, 'width', 100);
    if (pdfDocRef.current && Math.abs(nextScale - scaleRef.current) > 1e-4) {
      const anchor = captureAnchor();
      if (anchor) pendingZoomAnchorRef.current = anchor;
    }
    setFitBase('width');
    setCustomZoom(false);
    setZoomPct(100);
  }, [captureAnchor]);

  const applyFitMode = useCallback(
    (base: FitBase) => {
      const nextBase = computeBaseScales(paneSizeRef.current.width, paneSizeRef.current.height, dimsRef.current);
      const nextScale = computeEffectiveScale(nextBase, base, 100);
      if (pdfDocRef.current && Math.abs(nextScale - scaleRef.current) > 1e-4) {
        const anchor = captureAnchor();
        if (anchor) pendingZoomAnchorRef.current = anchor;
      }
      setFitBase(base);
      setCustomZoom(false);
      setZoomPct(100);
    },
    [captureAnchor],
  );

  /* ----------------------------- search handlers ----------------------------- */

  const closeSearch = useCallback(() => {
    searchRunRef.current += 1;
    setSearchOpen(false);
    setQuery('');
    setSearching(false);
    lastSearchQueryRef.current = '';
    applyMatches([]);
    applyActiveMatch(-1);
  }, [applyMatches, applyActiveMatch]);

  const openSearch = useCallback(() => {
    setSearchOpen(true);
    window.requestAnimationFrame(() => {
      const input = searchInputRef.current;
      if (input) {
        input.focus();
        input.select();
      }
    });
  }, []);

  const toggleSearch = useCallback(() => {
    if (searchOpen) closeSearch();
    else openSearch();
  }, [searchOpen, closeSearch, openSearch]);

  const handleCloseSearch = useCallback(() => {
    closeSearch();
    window.requestAnimationFrame(() => searchToggleRef.current?.focus());
  }, [closeSearch]);

  const handleSearchKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        stepMatch(event.shiftKey ? -1 : 1);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeSearch();
        window.requestAnimationFrame(() => searchToggleRef.current?.focus());
      }
    },
    [stepMatch, closeSearch],
  );

  /* ----------------------------- misc handlers ----------------------------- */

  const handleRetry = useCallback(() => {
    setLoadError(null);
    setRetryNonce((value) => value + 1);
  }, []);

  const handleRetryPage = useCallback(
    (page: number) => {
      const runtime = ensureRuntime(page);
      runtime.failedEpoch = null;
      runtime.canvasEpoch = -1;
      runtime.textFailed = false;
      updateFailedPage(page, false);
      enqueuePage(page, true, true);
    },
    [ensureRuntime, updateFailedPage, enqueuePage],
  );

  const handleDownload = useCallback(async () => {
    if (!pdfUrl || downloadBusy) return;
    setDownloadBusy(true);
    try {
      const blob = await fetchArtifactBlob(pdfUrl);
      if (!blob || blob.size === 0) throw new Error(tr('pdfPreview.errorEmptyDesc'));
      const filename = safeFileName(projectId);
      const objectUrl = URL.createObjectURL(blob);
      downloadObjectUrlRef.current = objectUrl;
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      anchor.rel = 'noopener';
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      if (downloadRevokeTimerRef.current) window.clearTimeout(downloadRevokeTimerRef.current);
      downloadRevokeTimerRef.current = window.setTimeout(() => {
        downloadRevokeTimerRef.current = 0;
        if (downloadObjectUrlRef.current === objectUrl) downloadObjectUrlRef.current = '';
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          /* ignore */
        }
      }, 4000);
      toastSuccess(tr('pdfPreview.downloadStarted', { filename }), tr('pdfPreview.downloadStartedDesc'));
    } catch (error) {
      toastError(tr('pdfPreview.downloadFailed'), errorMessage(error));
    } finally {
      if (!disposedRef.current) setDownloadBusy(false);
    }
  }, [pdfUrl, downloadBusy, projectId, tr]);

  /* ----------------------------- effects ----------------------------- */

  /* Release every document, render task, text layer and timer on unmount. */
  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      loadRequestRef.current += 1;
      renderEpochRef.current += 1;
      queueGenRef.current += 1;
      if (rafRef.current) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      if (downloadRevokeTimerRef.current) {
        window.clearTimeout(downloadRevokeTimerRef.current);
        downloadRevokeTimerRef.current = 0;
      }
      if (downloadObjectUrlRef.current) {
        try {
          URL.revokeObjectURL(downloadObjectUrlRef.current);
        } catch {
          /* ignore */
        }
        downloadObjectUrlRef.current = '';
      }
      if (blockedTimerRef.current) {
        window.clearTimeout(blockedTimerRef.current);
        blockedTimerRef.current = 0;
      }
      sessionRef.current = null;
      dragRef.current = null;
      for (const runtime of runtimeRef.current.values()) {
        if (runtime.renderTask) {
          try {
            runtime.renderTask.cancel();
          } catch {
            /* ignore */
          }
          runtime.renderTask = null;
        }
        if (runtime.textLayer) {
          try {
            runtime.textLayer.cancel();
          } catch {
            /* ignore */
          }
          runtime.textLayer = null;
        }
      }
      runtimeRef.current.clear();
      highQueueRef.current = [];
      lowQueueRef.current = [];
      activeRendersRef.current = 0;
      const task = loadingTaskRef.current;
      loadingTaskRef.current = null;
      const doc = docRef.current;
      docRef.current = null;
      if (task) void task.destroy().catch(() => undefined);
      else if (doc) void doc.loadingTask.destroy().catch(() => undefined);
    };
  }, []);

  /* Load (or refresh) the PDF whenever the artifact URL changes. */
  useEffect(() => {
    disposedRef.current = false;
    const key = projectId + '|' + jobId + '|' + pdfUrl;
    const requestId = ++loadRequestRef.current;
    let cancelled = false;

    const keyChanged = loadedKeyRef.current !== key;
    if (keyChanged && docRef.current) {
      pendingReloadAnchorRef.current = captureAnchor();
      firstLayoutRef.current = false;
    } else if (keyChanged) {
      pendingReloadAnchorRef.current = null;
      pendingZoomAnchorRef.current = null;
      firstLayoutRef.current = true;
    }

    const teardownCurrent = () => {
      disposeRenderers();
      const oldTask = loadingTaskRef.current;
      const oldDoc = docRef.current;
      loadingTaskRef.current = null;
      docRef.current = null;
      if (oldTask) void oldTask.destroy().catch(() => undefined);
      else if (oldDoc) void oldDoc.loadingTask.destroy().catch(() => undefined);
      pdfDocRef.current = null;
      numPagesRef.current = 0;
      dimsRef.current = [];
      textContentPromisesRef.current.clear();
      searchDataCacheRef.current.clear();
      pendingReloadAnchorRef.current = null;
      pendingZoomAnchorRef.current = null;
      lastSearchQueryRef.current = '';
      applyMatches([]);
      applyActiveMatch(-1);
      setSearching(false);
      setSyncHighlight(null);
    };

    if (!pdfUrl) {
      teardownCurrent();
      loadedKeyRef.current = key;
      currentPageRef.current = 1;
      setCurrentPage(1);
      setPdfDoc(null);
      setNumPages(0);
      setPageDims([]);
      setRenderedPages(new Set<number>());
      setFailedPages(new Set<number>());
      setLoadError(null);
      setStatus('empty');
      return () => {
        cancelled = true;
      };
    }

    setLoadError(null);
    setStatus('loading');

    void (async () => {
      let task: PDFDocumentLoadingTask | null = null;
      try {
        const buffer = await fetchArtifactBuffer(pdfUrl);
        if (cancelled || loadRequestRef.current !== requestId) return;
        if (!buffer || buffer.byteLength === 0) throw new EmptyPdfError();
        task = pdfjsLib.getDocument({ data: new Uint8Array(buffer), verbosity: 0 });
        const doc = await task.promise;
        if (cancelled || loadRequestRef.current !== requestId) {
          void task.destroy().catch(() => undefined);
          return;
        }

        const total = Math.max(1, doc.numPages || 1);
        const firstPage = await doc.getPage(1);
        const firstDim = dimFromViewport(firstPage.getViewport({ scale: 1 }));
        const dims: PageDim[] = new Array(total);
        for (let i = 0; i < total; i += 1) dims[i] = firstDim;
        if (total > 1) {
          const eagerCount = Math.min(total, DIM_EAGER_LIMIT);
          const pages: number[] = [];
          for (let p = 2; p <= eagerCount; p += 1) pages.push(p);
          await mapWithConcurrency(pages, 6, async (p) => {
            try {
              const pageProxy = await doc.getPage(p);
              dims[p - 1] = dimFromViewport(pageProxy.getViewport({ scale: 1 }));
            } catch {
              /* keep first-page fallback dimensions for this page */
            }
          });
        }
        if (cancelled || loadRequestRef.current !== requestId) {
          void task.destroy().catch(() => undefined);
          return;
        }

        /* Swap documents: keep the viewport anchor for a seamless refresh. */
        disposeRenderers();
        const oldTask = loadingTaskRef.current;
        const oldDoc = docRef.current;
        loadingTaskRef.current = task;
        docRef.current = doc;
        pdfDocRef.current = doc;
        numPagesRef.current = total;
        dimsRef.current = dims;
        loadedKeyRef.current = key;
        textContentPromisesRef.current.clear();
        searchDataCacheRef.current.clear();
        if (oldTask && oldTask !== task) void oldTask.destroy().catch(() => undefined);
        else if (oldDoc && oldDoc !== doc) void oldDoc.loadingTask.destroy().catch(() => undefined);

        applyMatches([]);
        applyActiveMatch(-1);
        setSearching(false);
        setSyncHighlight(null);
        setRenderedPages(new Set<number>());
        setFailedPages(new Set<number>());
        setPdfDoc(doc);
        setNumPages(total);
        setPageDims(dims);
        setStatus('ready');
        setLayoutVersion((value) => value + 1);
        setDocVersion((value) => value + 1);

        /* Large documents: refine remaining page dimensions in the background. */
        if (total > DIM_EAGER_LIMIT) {
          const remaining: number[] = [];
          for (let p = DIM_EAGER_LIMIT + 1; p <= total; p += 1) remaining.push(p);
          void (async () => {
            await mapWithConcurrency(remaining, 4, async (p) => {
              if (cancelled || docRef.current !== doc) return;
              try {
                const pageProxy = await doc.getPage(p);
                const dim = dimFromViewport(pageProxy.getViewport({ scale: 1 }));
                if (cancelled || docRef.current !== doc) return;
                setPageDims((prev) => {
                  if (prev.length !== total) return prev;
                  const next = prev.slice();
                  next[p - 1] = dim;
                  return next;
                });
              } catch {
                /* keep fallback dimension */
              }
            });
          })();
        }
      } catch (error) {
        if (task) void task.destroy().catch(() => undefined);
        if (cancelled || loadRequestRef.current !== requestId) return;
        teardownCurrent();
        loadedKeyRef.current = '';
        currentPageRef.current = 1;
        setCurrentPage(1);
        setPdfDoc(null);
        setNumPages(0);
        setPageDims([]);
        setRenderedPages(new Set<number>());
        setFailedPages(new Set<number>());
        setLoadError(classifyLoadError(error));
        setStatus('error');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [projectId, jobId, pdfUrl, retryNonce, captureAnchor, disposeRenderers, applyMatches, applyActiveMatch]);

  /* Track the scroll pane size for fit-width / fit-page (ResizeObserver). */
  const scrollerMounted = status !== 'error' && status !== 'empty';
  useLayoutEffect(() => {
    if (!scrollerMounted) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const apply = () => {
      const width = scroller.clientWidth;
      const height = scroller.clientHeight;
      if (width <= 0 || height <= 0) return;
      const prev = paneSizeRef.current;
      if (prev.width === width && prev.height === height) return;
      const nextBase = computeBaseScales(width, height, dimsRef.current);
      const nextScale = computeEffectiveScale(nextBase, fitBaseRef.current, zoomPctRef.current);
      if (pdfDocRef.current && Math.abs(nextScale - scaleRef.current) > 1e-4) {
        const anchor = captureAnchor();
        if (anchor) pendingZoomAnchorRef.current = anchor;
      }
      paneSizeRef.current = { width, height };
      setPaneSize({ width, height });
    };
    apply();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => apply());
      observer.observe(scroller);
    }
    window.addEventListener('resize', apply);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', apply);
    };
  }, [scrollerMounted, captureAnchor]);

  /* Restore scroll position after reload / zoom, and place the first page. */
  useLayoutEffect(() => {
    if (!pdfDoc || disposedRef.current) return;
    if (status === 'ready') {
      const reloadAnchor = pendingReloadAnchorRef.current;
      if (reloadAnchor) {
        pendingReloadAnchorRef.current = null;
        pendingZoomAnchorRef.current = null;
        restoreAnchor(reloadAnchor);
        return;
      }
    }
    const zoomAnchor = pendingZoomAnchorRef.current;
    if (zoomAnchor) {
      pendingZoomAnchorRef.current = null;
      restoreAnchor(zoomAnchor);
      return;
    }
    if (status === 'ready' && firstLayoutRef.current) {
      firstLayoutRef.current = false;
      const scroller = scrollRef.current;
      if (scroller) scroller.scrollTop = 0;
      const total = Math.max(1, numPagesRef.current || 1);
      const start = hasSyncTarget ? clamp(Math.round(syncPage), 1, total) : 1;
      applyCurrentPage(start);
      scheduleCurrentPageUpdate();
    }
  }, [
    status,
    pdfDoc,
    layoutVersion,
    effectiveScale,
    hasSyncTarget,
    syncPage,
    restoreAnchor,
    applyCurrentPage,
    scheduleCurrentPageUpdate,
  ]);

  /* Zoom changes invalidate canvases; cancel in-flight renders and re-queue. */
  useEffect(() => {
    renderEpochRef.current += 1;
    if (!pdfDocRef.current) return;
    for (const [page, runtime] of runtimeRef.current) {
      if (runtime.renderTask) {
        try {
          runtime.renderTask.cancel();
        } catch {
          /* ignore */
        }
        runtime.renderTask = null;
      }
      if (!runtime.rendering && !runtime.queued && runtime.canvasEpoch !== -1) {
        enqueuePage(page, true);
      }
    }
  }, [effectiveScale, enqueuePage]);

  /* Observe pages: lazy render (visible first), release far pages, track current page. */
  useEffect(() => {
    if (!pdfDoc || numPages <= 0) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const elements: HTMLElement[] = [];
    for (let p = 1; p <= numPages; p += 1) {
      const el = pageElsRef.current[p - 1];
      if (el) elements.push(el);
    }
    if (elements.length === 0) return;

    let renderObserver: IntersectionObserver | null = null;
    let pageObserver: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      renderObserver = new IntersectionObserver(
        (entries) => {
          const visible: number[] = [];
          for (const entry of entries) {
            const target = entry.target as HTMLElement;
            const page = Number(target.dataset.pageNumber);
            if (!Number.isFinite(page) || page <= 0) continue;
            if (entry.isIntersecting) {
              visible.push(page);
            } else if (numPagesRef.current > UNLOAD_PAGE_THRESHOLD && Math.abs(page - currentPageRef.current) > 2) {
              unloadPage(page);
            }
          }
          visible.sort((a, b) => a - b);
          for (const page of visible) enqueuePage(page, true);
        },
        { root: scroller, rootMargin: '700px 0px', threshold: 0 },
      );
      for (const el of elements) renderObserver.observe(el);

      pageObserver = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) updateCurrentPageFromScroll();
        },
        { root: scroller, rootMargin: '-42% 0px -53% 0px', threshold: 0 },
      );
      for (const el of elements) pageObserver.observe(el);
    }

    let scrollRaf = 0;
    const onScroll = () => {
      if (scrollRaf) return;
      scrollRaf = window.requestAnimationFrame(() => {
        scrollRaf = 0;
        hideHoverRef.current();
        updateCurrentPageFromScroll();
      });
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    updateCurrentPageFromScroll();

    return () => {
      renderObserver?.disconnect();
      pageObserver?.disconnect();
      scroller.removeEventListener('scroll', onScroll);
      if (scrollRaf) window.cancelAnimationFrame(scrollRaf);
    };
  }, [pdfDoc, numPages, layoutVersion, enqueuePage, unloadPage, updateCurrentPageFromScroll]);

  /* Kick off rendering for visible/near pages + eager small docs + text prefetch. */
  useEffect(() => {
    if (!pdfDoc || numPages <= 0) return;
    const scroller = scrollRef.current;
    const near: Array<{ page: number; distance: number }> = [];
    for (let p = 1; p <= numPages; p += 1) {
      const el = pageElsRef.current[p - 1];
      if (!el) continue;
      let isNear = p === 1;
      if (scroller) {
        const sRect = scroller.getBoundingClientRect();
        const pRect = el.getBoundingClientRect();
        isNear = pRect.bottom >= sRect.top - 700 && pRect.top <= sRect.bottom + 700;
      }
      if (isNear) near.push({ page: p, distance: Math.abs(p - currentPageRef.current) });
    }
    near.sort((a, b) => a.distance - b.distance || a.page - b.page);
    for (const item of near) enqueuePage(item.page, true);

    if (numPages <= EAGER_RENDER_PAGE_LIMIT) {
      const start = clamp(currentPageRef.current || 1, 1, numPages);
      const order: number[] = [];
      for (let p = 1; p <= numPages; p += 1) order.push(p);
      order.sort((a, b) => Math.abs(a - start) - Math.abs(b - start) || a - b);
      for (const p of order) enqueuePage(p, false);
    }

    const limit = Math.min(numPages, numPages <= TEXT_PREFETCH_LIMIT ? numPages : 6);
    const pages: number[] = [];
    for (let p = 1; p <= limit; p += 1) pages.push(p);
    const doc = pdfDoc;
    void mapWithConcurrency(pages, 4, async (p) => {
      if (disposedRef.current || docRef.current !== doc) return;
      try {
        await getPageTextContent(p);
      } catch {
        /* search will retry on demand */
      }
    });
  }, [pdfDoc, numPages, layoutVersion, enqueuePage, getPageTextContent]);

  /* Full-text search across every page of the document. */
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      searchRunRef.current += 1;
      lastSearchQueryRef.current = '';
      applyMatches([]);
      applyActiveMatch(-1);
      setSearching(false);
      return;
    }
    const doc = pdfDocRef.current;
    if (!doc) {
      applyMatches([]);
      applyActiveMatch(-1);
      setSearching(false);
      return;
    }
    if (status === 'loading') {
      /* Keep the old document's results while a refresh is in flight. */
      if (lastSearchQueryRef.current !== q) {
        lastSearchQueryRef.current = '';
        applyMatches([]);
        applyActiveMatch(-1);
      }
      setSearching(false);
      return;
    }
    if (lastSearchQueryRef.current !== q) {
      applyMatches([]);
      applyActiveMatch(-1);
    }
    const runId = ++searchRunRef.current;
    let cancelled = false;
    setSearching(true);
    void (async () => {
      try {
        const total = Math.max(1, numPagesRef.current || 1);
        const needle = q.toLowerCase();
        const pageNumbers: number[] = [];
        for (let p = 1; p <= total; p += 1) pageNumbers.push(p);
        const entries: Array<{ page: number; textContent: PdfTextContent; dim: PageDim }> = new Array(total);
        await mapWithConcurrency(pageNumbers, 4, async (p) => {
          const pageProxy = await doc.getPage(p);
          const textContent = await getPageTextContent(p);
          entries[p - 1] = { page: p, textContent, dim: dimFromViewport(pageProxy.getViewport({ scale: 1 })) };
        });
        if (cancelled || searchRunRef.current !== runId || doc !== pdfDocRef.current || disposedRef.current) return;
        const found: SearchMatch[] = [];
        for (const entry of entries) {
          if (!entry) continue;
          const data = getSearchData(entry.page, entry.textContent, entry.dim);
          let from = 0;
          while (from <= data.lowerText.length - needle.length) {
            const index = data.lowerText.indexOf(needle, from);
            if (index === -1) break;
            const end = index + needle.length;
            found.push({
              index: 0,
              page: entry.page,
              start: index,
              end,
              rects: searchRectsForRange(data, index, end),
            });
            from = index + Math.max(1, needle.length);
          }
        }
        found.forEach((match, index) => {
          match.index = index;
        });
        const sameQuery = lastSearchQueryRef.current === q;
        lastSearchQueryRef.current = q;
        const prevActive = activeMatchRef.current;
        let nextActive = -1;
        if (found.length > 0) {
          nextActive = sameQuery && prevActive >= 0 ? Math.min(prevActive, found.length - 1) : 0;
        }
        applyMatches(found);
        applyActiveMatch(nextActive);
        setSearching(false);
        if (nextActive >= 0 && !sameQuery) scrollToMatch(found[nextActive]);
      } catch {
        if (cancelled || searchRunRef.current !== runId || disposedRef.current) return;
        lastSearchQueryRef.current = q;
        applyMatches([]);
        applyActiveMatch(-1);
        setSearching(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [query, docVersion, status, pdfDoc, applyMatches, applyActiveMatch, getPageTextContent, getSearchData, scrollToMatch]);

  /* Forward SyncTeX target: scroll near top third + temporary highlight box. */
  useEffect(() => {
    if (!hasSyncTarget) {
      setSyncHighlight(null);
      return;
    }
    if (status !== 'ready' || !pdfDoc) {
      setSyncHighlight(null);
      return;
    }
    const doc = pdfDoc;
    const nonce = syncNonce;
    void nonce;
    let cancelled = false;
    let timer = 0;
    let raf = 0;
    void (async () => {
      try {
        const total = Math.max(1, numPagesRef.current || 1);
        const page = clamp(Math.round(syncPage), 1, total);
        const pageProxy = await doc.getPage(page);
        if (cancelled || doc !== pdfDocRef.current || disposedRef.current) return;
        const dim = dimsRef.current[page - 1];
        if (!dim) return;
        const scale = scaleRef.current;
        const cssW = Math.max(1, Math.floor(dim.width * scale + 1e-4));
        const cssH = Math.max(1, Math.floor(dim.height * scale + 1e-4));
        const viewport = pageProxy.getViewport({ scale });
        const [xMin, yMin, xMax, yMax] = viewport.viewBox;
        const pdfX = xMin + syncX;
        const pdfY = yMax - syncY;
        const point = viewport.convertToViewportPoint(pdfX, pdfY) as [number, number];
        const cssX = (point[0] / Math.max(1, viewport.width)) * cssW;
        const cssY = (point[1] / Math.max(1, viewport.height)) * cssH;
        const unit = scale * (viewport.userUnit || 1);
        const rawPageW = Math.max(1, dim.rawWidth || xMax - xMin);
        const rawPageH = Math.max(1, dim.rawHeight || yMax - yMin);
        const rawLeft = clamp(unit > 0 ? cssX / unit : 0, 0, rawPageW);
        const rawTop = clamp(unit > 0 ? cssY / unit : 0, 0, rawPageH);
        setSyncHighlight({
          page,
          rawLeft,
          rawTop,
          rawW: Math.max(0, syncW),
          rawH: Math.max(0, syncH),
        });
        const scroller = scrollRef.current;
        const pageEl = pageElsRef.current[page - 1];
        if (scroller && pageEl) {
          const sRect = scroller.getBoundingClientRect();
          const pRect = pageEl.getBoundingClientRect();
          const pageTop = pRect.top - sRect.top + scroller.scrollTop;
          const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
          scroller.scrollTop = clamp(pageTop + clamp(cssY, 0, cssH) - scroller.clientHeight * 0.32, 0, maxScroll);
          applyCurrentPage(page);
          raf = window.requestAnimationFrame(() => updateCurrentPageFromScroll());
        }
        enqueuePage(page, true);
        timer = window.setTimeout(() => {
          if (!cancelled) setSyncHighlight(null);
        }, SYNC_HIGHLIGHT_MS);
      } catch {
        /* invalid target or document swapped mid-flight */
      }
    })();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [
    hasSyncTarget,
    syncNonce,
    syncPage,
    syncX,
    syncY,
    syncW,
    syncH,
    status,
    pdfDoc,
    docVersion,
    applyCurrentPage,
    enqueuePage,
    updateCurrentPageFromScroll,
  ]);

  /* Remove text-layer drag selection state when the pointer is released. */
  useEffect(() => {
    const clearSelecting = () => {
      document.querySelectorAll<HTMLElement>('.rp-text-layer.selecting').forEach((el) => el.classList.remove('selecting'));
    };
    window.addEventListener('mouseup', clearSelecting);
    window.addEventListener('blur', clearSelecting);
    return () => {
      window.removeEventListener('mouseup', clearSelecting);
      window.removeEventListener('blur', clearSelecting);
    };
  }, []);

  /* V0.3 — keep the local layout selection in sync with the controlled selectedObjectId. */
  useEffect(() => {
    const propSelected = layout?.selectedObjectId ?? null;
    if (prevPropSelectedRef.current !== propSelected) {
      prevPropSelectedRef.current = propSelected;
      selectedIdRef.current = propSelected;
      setSelectedId(propSelected);
    }
  }, [layout?.selectedObjectId]);

  useEffect(() => {
    if (layoutActive) return;
    const propSelected = layout?.selectedObjectId ?? null;
    prevPropSelectedRef.current = propSelected;
    selectedIdRef.current = propSelected;
    setSelectedId(propSelected);
  }, [layoutActive, layout?.selectedObjectId]);

  /* Reset transient layout interaction state when the mode changes. */
  useEffect(() => {
    clearDragSession();
    setBlockedNotice(null);
    if (blockedTimerRef.current) {
      window.clearTimeout(blockedTimerRef.current);
      blockedTimerRef.current = 0;
    }
    if (mode === 'layout') {
      try {
        window.getSelection()?.removeAllRanges();
      } catch {
        /* ignore */
      }
    }
  }, [mode, clearDragSession]);

  /* Cancel an in-flight drag / stale notice when the document, map or busy state changes. */
  useEffect(() => {
    if (sessionRef.current || dragRef.current) clearDragSession();
    setBlockedNotice(null);
    if (blockedTimerRef.current) {
      window.clearTimeout(blockedTimerRef.current);
      blockedTimerRef.current = 0;
    }
  }, [pdfDoc, layoutMap, layoutBusy, clearDragSession]);

  /* Esc in layout mode: cancel drag -> clear selection -> exit layout.
   * Registered in the capture phase and stops immediate propagation so the
   * parent (EditorWorkspace also listens for Esc) does not double-handle it;
   * parent handlers bail out on event.defaultPrevented in any case. */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      if (modeRef.current !== 'layout') return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        typeof target.closest === 'function' &&
        target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], .monaco-editor')
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"]')) return;
      // Cancel an in-flight drag even if the parent's Esc handler already ran
      // (same-target listeners still fire after stopPropagation, not immediate).
      if (sessionRef.current || dragRef.current) {
        event.preventDefault();
        event.stopImmediatePropagation();
        clearDragSession();
        return;
      }
      if (event.defaultPrevented) return;
      if (selectedIdRef.current) {
        event.preventDefault();
        event.stopImmediatePropagation();
        selectObjectById(null);
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      exitLayoutMode();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [clearDragSession, exitLayoutMode, selectObjectById]);

  /* ----------------------------- render-time derived values ----------------------------- */

  const matchesByPage = useMemo(() => {
    const map = new Map<number, SearchMatch[]>();
    for (const match of matches) {
      const list = map.get(match.page);
      if (list) list.push(match);
      else map.set(match.page, [match]);
    }
    return map;
  }, [matches]);

  const hasDocument = Boolean(pdfDoc) && numPages > 0;
  const isInitialLoading = status === 'loading' && !pdfDoc;
  const isRefreshing = status === 'loading' && Boolean(pdfDoc);
  const displayTotal = numPages > 0 ? numPages : initialPages && initialPages > 0 ? Math.round(initialPages) : 0;
  const shownPage = displayTotal > 0 ? clamp(currentPage, 1, displayTotal) : 1;
  const indicatorText =
    displayTotal > 0
      ? tr('pdfPreview.pageOf', { page: shownPage, total: displayTotal })
      : tr('pdfPreview.pageOfUnknown');

  const fitWidthActive = !customZoom && fitBase === 'width';
  const fitPageActive = !customZoom && fitBase === 'page';

  const totalMatches = matches.length;
  const hasQuery = query.trim().length > 0;
  const activeDisplay = totalMatches > 0 && activeMatchIndex >= 0 ? Math.min(activeMatchIndex, totalMatches - 1) : 0;
  const searchCountText = totalMatches > 0 ? activeDisplay + 1 + ' / ' + totalMatches : '0 / 0';
  const searchNoMatch = hasQuery && !searching && totalMatches === 0;
  const searchCountTitle = searching
    ? tr('pdfPreview.searching')
    : searchNoMatch
      ? tr('pdfPreview.searchNoResults')
      : totalMatches > 0
        ? tr('pdfPreview.searchMatchTitle', { current: activeDisplay + 1, total: totalMatches })
        : tr('pdfPreview.searchCountAria');

  const errorDescription = (() => {
    switch (loadError?.kind) {
      case 'service':
        return tr('pdfPreview.errorServiceDesc');
      case 'empty':
        return tr('pdfPreview.errorEmptyDesc');
      case 'parse':
        return tr('pdfPreview.errorParseDesc');
      default:
        return tr('pdfPreview.errorDesc');
    }
  })();

  const staleText = staleMessage && staleMessage.trim() ? staleMessage : tr('pdfPreview.staleDefault');
  const skeletonCount = clamp(Math.round(initialPages && initialPages > 0 ? initialPages : 1), 1, 3);
  const downloadLabel = downloadBusy ? tr('pdfPreview.downloading') : tr('pdfPreview.download');

  const dimsForRender = pageDims.length > 0 ? pageDims : [];
  const fallback = fallbackDim();

  /* ----------------------------- V0.3 layout mode derived values ----------------------------- */

  const selectedView = selectedId ? layoutViews.renderable.find((item) => item.objectId === selectedId) ?? null : null;
  const selectedUnmapped = selectedId ? layoutViews.unmapped.find((item) => item.objectId === selectedId) ?? null : null;
  const hoveredView = hoverTip ? layoutViews.renderable.find((item) => item.objectId === hoverTip.objectId) ?? null : null;
  const draggedView = dragState ? layoutViews.renderable.find((item) => item.objectId === dragState.objectId) ?? null : null;
  const selectedLow = Boolean(selectedView?.low);
  const unmappedCount = layoutViews.unmapped.length;
  let unmappedText = '';
  if (layoutActive) {
    if (!layoutMap) {
      unmappedText = tr('pdfPreview.layout.unmapped.noMap');
    } else if (layoutViews.renderable.length === 0) {
      unmappedText = tr('pdfPreview.layout.unmapped.noGeometry');
    } else if (unmappedCount > 0) {
      const separator = locale === 'en' ? ', ' : '、';
      const names = layoutViews.unmapped.slice(0, 4).map((item) => item.chipTitle).join(separator);
      const items = names + (unmappedCount > 4 ? ' …' : '');
      unmappedText = tr('pdfPreview.layout.unmapped.some', { count: unmappedCount, items });
    }
    if (selectedUnmapped) {
      unmappedText = (unmappedText ? unmappedText + ' ' : '') + tr('pdfPreview.layout.unmapped.selected');
    }
  }

  const dragPage = dragState?.page ?? 0;
  const dragActive = Boolean(dragState);
  const targetZones = useMemo(() => {
    if (!layoutActive || !layoutMap || !dragActive) return [];
    const dim = pageDims[dragPage - 1];
    if (!dim) return [];
    return buildDropZones(layoutMap, layoutTemplate, dragPage, dim, tr);
  }, [layoutActive, layoutMap, layoutTemplate, dragActive, dragPage, pageDims, tr]);
  const blockedZonesCount = targetZones.reduce((count, zone) => count + (zone.blocked ? 1 : 0), 0);
  const activeDrop = dragState?.drop ?? null;
  const columnTargetActive = Boolean(
    activeDrop && activeDrop.targetKind !== 'page-top' && activeDrop.targetKind !== 'page-bottom',
  );
  const isZoneActive = (zone: DropZoneSpec): boolean => {
    if (!activeDrop) return false;
    if (zone.kind === 'page-top') return activeDrop.targetKind === 'page-top';
    if (zone.kind === 'page-bottom') return activeDrop.targetKind === 'page-bottom';
    if (zone.kind === 'double') return columnTargetActive && activeDrop.column === 'double';
    if (zone.kind === 'column-left') {
      return columnTargetActive && activeDrop.column === 'single' && activeDrop.columnSide === 'left';
    }
    if (zone.kind === 'column-right') {
      return columnTargetActive && activeDrop.column === 'single' && activeDrop.columnSide === 'right';
    }
    if (zone.kind === 'column-single') return columnTargetActive && activeDrop.column === 'single';
    if (zone.kind === 'anchor') return columnTargetActive && Boolean(zone.anchorId) && activeDrop.anchorId === zone.anchorId;
    return false;
  };
  const isColumnZoneActive = (zone: DropZoneSpec): boolean => {
    if (!activeDrop) return false;
    // Page-top/page-bottom drops target the page band only; don't also paint
    // whole-column/double column zones in that case.
    if (activeDrop.targetKind === 'page-top' || activeDrop.targetKind === 'page-bottom') return false;
    if (zone.kind === 'double') return activeDrop.column === 'double';
    if (zone.kind === 'column-left') return activeDrop.column === 'single' && activeDrop.columnSide === 'left';
    if (zone.kind === 'column-right') return activeDrop.column === 'single' && activeDrop.columnSide === 'right';
    if (zone.kind === 'column-single') return activeDrop.column === 'single';
    return false;
  };

  const dragColumnLabel = activeDrop
    ? columnTextFor(activeDrop.column, activeDrop.columnSide, activeDrop.columns, tr)
    : '';
  // Keep the in-flow hint bar text stable while dragging so the PDF never shifts
  // under the pointer; target/column details live in the ghost + overlay toast.
  const layoutBarText = layoutBusy ? tr('pdfPreview.layout.busy') : tr('pdfPreview.layout.hint');
  const allZonesBlocked = targetZones.length > 0 && blockedZonesCount === targetZones.length;
  let blockedBannerText = '';
  let blockedBannerCode = '';
  if (layoutActive) {
    if (blockedNotice) {
      blockedBannerText = blockedNotice.message;
      blockedBannerCode = blockedNotice.code;
    } else if (dragState && allZonesBlocked) {
      blockedBannerText = tr('pdfPreview.layout.blockedLegend', { count: blockedZonesCount });
      blockedBannerCode = 'legend';
    } else if (dragState && blockedZonesCount > 0) {
      blockedBannerText =
        dragState.drop && dragState.drop.blocked
          ? tr('pdfPreview.layout.blockedLive', { reason: dragState.drop.blockedReason ?? '' })
          : tr('pdfPreview.layout.blockedLegend', { count: blockedZonesCount });
      blockedBannerCode = dragState.drop && dragState.drop.blocked ? dragState.drop.blockedCode ?? 'template' : 'legend';
    }
  }
  const ghostLeft = dragState
    ? clamp(dragState.clientX + 14, 8, Math.max(8, (typeof window !== 'undefined' ? window.innerWidth : 1440) - 300))
    : 0;
  const ghostTop = dragState
    ? clamp(dragState.clientY + 14, 8, Math.max(8, (typeof window !== 'undefined' ? window.innerHeight : 900) - 150))
    : 0;
  const ghostTargetText = dragState
    ? dragState.insidePage && dragState.drop
      ? dragState.drop.blocked
        ? tr('pdfPreview.layout.blockedLive', { reason: dragState.drop.blockedReason ?? '' })
        : tr('pdfPreview.layout.ghostTarget', { target: dragState.drop.zoneLabel, column: dragColumnLabel })
      : tr('pdfPreview.layout.dragOutside')
    : '';
  const layoutButtonTitle = !canUseLayout
    ? tr('pdfPreview.mode.layoutDisabledTitle')
    : layoutActive
      ? tr('pdfPreview.mode.layoutActiveTitle')
      : tr('pdfPreview.mode.layoutTitle');
  const syncModeTitle = mode === 'sync' ? tr('pdfPreview.mode.syncActiveTitle') : tr('pdfPreview.mode.syncTitle');
  const footerBusy = reverseBusy || (layoutActive && layoutBusy);
  const footerText = reverseBusy
    ? tr('pdfPreview.syncBusy')
    : layoutActive
      ? layoutBusy
        ? tr('pdfPreview.layout.busyShort')
        : tr('pdfPreview.layout.footerHint')
      : mode === 'sync'
        ? tr('pdfPreview.syncHintOn')
        : tr('pdfPreview.syncHintOff');
  const pageDragPage = dragState?.page ?? 0;

  /* ----------------------------- render ----------------------------- */

  return (
    <section
      ref={rootRef}
      data-testid="pdf-preview"
      data-pdf-mode="real"
      data-pdf-kind={candidate ? 'candidate' : 'real'}
      data-interaction-mode={mode}
      data-layout-busy={layoutActive && layoutBusy ? 'true' : undefined}
      className={cn('rp-root', layoutActive && 'is-layout-mode', className)}
      aria-label={tr('pdfPreview.aria')}
    >
      <header className="rp-toolbar" role="toolbar" aria-label={tr('pdfPreview.toolbarAria')}>
        <div className="rp-toolbar-row">
          <div className="rp-brand">
            <Badge variant="accent" size="xs" className="rp-real-badge" data-testid="pdf-real-badge">
              <FileCheck2 aria-hidden="true" />
              <span>{tr('pdfPreview.realBadge')}</span>
            </Badge>
            {candidate ? (
              <Badge
                variant="violet"
                size="xs"
                className="rp-candidate-badge"
                data-testid="pdf-candidate-badge"
                title={tr('pdfPreview.candidateTitle')}
              >
                <FlaskConical aria-hidden="true" />
                <span>{tr('pdfPreview.candidateBadge')}</span>
              </Badge>
            ) : null}
            {jobId ? (
              <span className="rp-job" title={tr('pdfPreview.jobTitle', { jobId })}>
                {jobId}
              </span>
            ) : null}
          </div>
          <div className="rp-controls">
            <div className="rp-group rp-mode-group" role="group" aria-label={tr('pdfPreview.modeAria')}>
              <button
                type="button"
                className="rp-chip rp-mode-btn"
                aria-pressed={mode === 'browse'}
                aria-label={tr('pdfPreview.mode.browseTitle')}
                title={tr('pdfPreview.mode.browseTitle')}
                onClick={() => handleModeClick('browse')}
                data-testid="pdf-mode-browse"
              >
                <MousePointer2 aria-hidden="true" />
                <span className="rp-btn-label">{tr('pdfPreview.mode.browse')}</span>
              </button>
              <button
                type="button"
                className="rp-chip rp-mode-btn"
                aria-pressed={mode === 'sync'}
                aria-label={syncModeTitle}
                title={syncModeTitle}
                onClick={() => handleModeClick('sync')}
                data-testid="pdf-sync-toggle"
              >
                <MousePointerClick aria-hidden="true" />
                <span className="rp-btn-label">{tr('pdfPreview.mode.sync')}</span>
              </button>
              <button
                type="button"
                className="rp-chip rp-mode-btn"
                aria-pressed={layoutActive}
                aria-label={layoutButtonTitle}
                title={layoutButtonTitle}
                disabled={!canUseLayout}
                onClick={() => handleModeClick('layout')}
                data-testid="pdf-layout-toggle"
              >
                <LayoutTemplate aria-hidden="true" />
                <span className="rp-btn-label" data-testid="pdf-mode-edit" aria-pressed={layoutActive}>
                  {tr('pdfPreview.mode.layout')}
                </span>
              </button>
            </div>

            <div className="rp-group" role="group" aria-label={tr('pdfPreview.pageNavAria')}>
              <button
                type="button"
                className="rp-iconbtn"
                aria-label={tr('pdfPreview.prevPage')}
                title={tr('pdfPreview.prevPage')}
                disabled={!hasDocument || shownPage <= 1}
                onClick={() => goToPage(currentPageRef.current - 1)}
                data-testid="pdf-page-prev"
              >
                <ChevronLeft aria-hidden="true" />
              </button>
              <span
                className="rp-page-indicator"
                data-testid="pdf-page-indicator"
                aria-live="polite"
                aria-label={tr('pdfPreview.pageNavAria')}
              >
                {indicatorText}
              </span>
              <button
                type="button"
                className="rp-iconbtn"
                aria-label={tr('pdfPreview.nextPage')}
                title={tr('pdfPreview.nextPage')}
                disabled={!hasDocument || shownPage >= displayTotal}
                onClick={() => goToPage(currentPageRef.current + 1)}
                data-testid="pdf-page-next"
              >
                <ChevronRight aria-hidden="true" />
              </button>
            </div>

            <div className="rp-group" role="group" aria-label={tr('pdfPreview.zoomAria')}>
              <button
                type="button"
                className="rp-iconbtn"
                aria-label={tr('pdfPreview.zoomOut')}
                title={tr('pdfPreview.zoomOut')}
                disabled={!hasDocument || zoomPct <= ZOOM_MIN}
                onClick={() => zoomBy(-ZOOM_STEP)}
                data-testid="pdf-zoom-out"
              >
                <Minus aria-hidden="true" />
              </button>
              <button
                type="button"
                className="rp-zoom-value"
                title={tr('pdfPreview.zoomReset')}
                aria-label={tr('pdfPreview.zoomReset')}
                disabled={!hasDocument}
                onClick={resetZoomToFitWidth}
                data-testid="pdf-zoom-value"
              >
                {zoomPct}%
              </button>
              <button
                type="button"
                className="rp-iconbtn"
                aria-label={tr('pdfPreview.zoomIn')}
                title={tr('pdfPreview.zoomIn')}
                disabled={!hasDocument || zoomPct >= ZOOM_MAX}
                onClick={() => zoomBy(ZOOM_STEP)}
                data-testid="pdf-zoom-in"
              >
                <Plus aria-hidden="true" />
              </button>
            </div>

            <div className="rp-group" role="group" aria-label={tr('pdfPreview.fitAria')}>
              <button
                type="button"
                className="rp-chip"
                aria-pressed={fitWidthActive}
                aria-label={tr('pdfPreview.fitWidthTitle')}
                title={tr('pdfPreview.fitWidthTitle')}
                disabled={!hasDocument}
                onClick={() => applyFitMode('width')}
                data-testid="pdf-fit-width"
              >
                <MoveHorizontal aria-hidden="true" />
                <span className="rp-btn-label">{tr('pdfPreview.fitWidth')}</span>
              </button>
              <button
                type="button"
                className="rp-chip"
                aria-pressed={fitPageActive}
                aria-label={tr('pdfPreview.fitPageTitle')}
                title={tr('pdfPreview.fitPageTitle')}
                disabled={!hasDocument}
                onClick={() => applyFitMode('page')}
                data-testid="pdf-fit-page"
              >
                <Maximize2 aria-hidden="true" />
                <span className="rp-btn-label">{tr('pdfPreview.fitPage')}</span>
              </button>
            </div>

            <div className="rp-group rp-group-actions">
              <button
                ref={searchToggleRef}
                type="button"
                className={cn('rp-iconbtn', searchOpen && 'is-active')}
                aria-label={tr('pdfPreview.searchToggle')}
                title={tr('pdfPreview.searchToggleTitle')}
                aria-pressed={searchOpen}
                onClick={toggleSearch}
                data-testid="pdf-search-toggle"
              >
                <Search aria-hidden="true" />
              </button>
              <button
                type="button"
                className="rp-iconbtn"
                aria-label={downloadLabel}
                title={downloadLabel}
                disabled={!pdfUrl || downloadBusy || !hasDocument}
                onClick={() => void handleDownload()}
                data-testid="pdf-download"
              >
                {downloadBusy ? <LoaderCircle className="rp-spin" aria-hidden="true" /> : <Download aria-hidden="true" />}
              </button>
            </div>
          </div>
        </div>

        {searchOpen ? (
          <div className="rp-search-row" role="search" aria-label={tr('pdfPreview.searchAria')}>
            <div className="rp-search-box">
              <Search className="rp-search-icon" aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="text"
                className="rp-search-input"
                data-testid="pdf-search-input"
                value={query}
                placeholder={tr('pdfPreview.searchPlaceholder')}
                aria-label={tr('pdfPreview.searchInputLabel')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={handleSearchKeyDown}
              />
              <span
                className={cn('rp-search-count', searchNoMatch && 'is-no-match')}
                data-testid="pdf-search-count"
                aria-live="polite"
                aria-label={tr('pdfPreview.searchCountAria')}
                title={searchCountTitle}
              >
                {searchCountText}
              </span>
              <span className="rp-search-sep" aria-hidden="true" />
              <button
                type="button"
                className="rp-iconbtn rp-iconbtn-xs"
                aria-label={tr('pdfPreview.searchPrev')}
                title={tr('pdfPreview.searchPrev')}
                disabled={totalMatches === 0}
                onClick={() => stepMatch(-1)}
                data-testid="pdf-search-prev"
              >
                <ChevronUp aria-hidden="true" />
              </button>
              <button
                type="button"
                className="rp-iconbtn rp-iconbtn-xs"
                aria-label={tr('pdfPreview.searchNext')}
                title={tr('pdfPreview.searchNext')}
                disabled={totalMatches === 0}
                onClick={() => stepMatch(1)}
                data-testid="pdf-search-next"
              >
                <ChevronDown aria-hidden="true" />
              </button>
              <button
                type="button"
                className="rp-iconbtn rp-iconbtn-xs"
                aria-label={tr('pdfPreview.searchClose')}
                title={tr('pdfPreview.searchClose')}
                onClick={handleCloseSearch}
                data-testid="pdf-search-close"
              >
                <X aria-hidden="true" />
              </button>
            </div>
          </div>
        ) : null}
      </header>

      {stale ? (
        <div className="rp-stale" data-testid="pdf-stale-banner" role="status" aria-live="polite">
          <AlertTriangle aria-hidden="true" />
          <span>{staleText}</span>
        </div>
      ) : null}

      {layoutActive ? (
        <div
          className="rp-layout-bar"
          data-testid="pdf-layout-hint"
          role="note"
          data-busy={layoutBusy ? 'true' : undefined}
        >
          <Info className="rp-layout-bar-icon" aria-hidden="true" />
          <span className="rp-layout-bar-text">{layoutBarText}</span>
          <span className="rp-layout-bar-meta">
            {layoutBusy ? (
              <span className="rp-layout-busy" data-testid="pdf-layout-busy" role="status">
                <LoaderCircle className="rp-spin" aria-hidden="true" />
                <span>{tr('pdfPreview.layout.busyShort')}</span>
              </span>
            ) : null}
            {selectedView ? (
              <span
                className={cn('rp-layout-selected', selectedLow && 'is-low')}
                data-testid="pdf-layout-selected"
                data-object-id={selectedView.objectId}
              >
                <span>{tr('pdfPreview.layout.selected', { label: selectedView.chipTitle })}</span>
              </span>
            ) : null}
            <button
              type="button"
              className="rp-chip rp-layout-exit"
              onClick={exitLayoutMode}
              aria-label={tr('pdfPreview.layout.exitTitle')}
              title={tr('pdfPreview.layout.exitTitle')}
              data-testid="pdf-layout-exit"
            >
              <X aria-hidden="true" />
              <span className="rp-btn-label">{tr('pdfPreview.layout.exit')}</span>
            </button>
          </span>
        </div>
      ) : null}

      {layoutActive && unmappedText ? (
        <div
          className="rp-layout-banner is-warn"
          data-testid="pdf-layout-unmapped"
          role="status"
          aria-live="polite"
          data-unmapped-count={unmappedCount}
        >
          <AlertTriangle aria-hidden="true" />
          <span>{unmappedText}</span>
        </div>
      ) : null}

      <div className="rp-body" data-testid="real-pdf-viewer" data-state={status}>
        {layoutActive ? (
          <div className="rp-layout-toasts" aria-live="polite">
            {selectedLow && selectedView ? (
              <div
                className="rp-layout-toast is-warn"
                data-testid="pdf-layout-selected-warning"
                role="status"
              >
                <AlertTriangle aria-hidden="true" />
                <span>{tr('pdfPreview.layout.selectedLow')}</span>
              </div>
            ) : null}
            {blockedBannerText ? (
              <div
                className="rp-layout-toast is-danger"
                data-testid="pdf-layout-blocked"
                role="alert"
                data-blocked-code={blockedBannerCode || undefined}
              >
                <Ban aria-hidden="true" />
                <span>{blockedBannerText}</span>
              </div>
            ) : null}
          </div>
        ) : null}
        {status === 'error' ? (
          <div className="rp-state" data-testid="real-pdf-error" role="alert">
            <div className="rp-state-card">
              <div className="rp-state-icon is-danger">
                <AlertTriangle aria-hidden="true" />
              </div>
              <h3 className="rp-state-title">{tr('pdfPreview.errorTitle')}</h3>
              <p className="rp-state-desc">{errorDescription}</p>
              {loadError?.detail ? (
                <pre className="rp-error-detail" aria-label={tr('pdfPreview.errorDetail')}>
                  {loadError.detail}
                </pre>
              ) : null}
              <div className="rp-state-actions">
                <button
                  type="button"
                  className="rp-primary-btn"
                  onClick={handleRetry}
                  data-testid="real-pdf-retry"
                >
                  <RefreshCw aria-hidden="true" />
                  <span>{tr('pdfPreview.retry')}</span>
                </button>
              </div>
            </div>
          </div>
        ) : status === 'empty' ? (
          <div className="rp-state" data-testid="real-pdf-empty">
            <div className="rp-state-card">
              <div className="rp-state-icon">
                <FileText aria-hidden="true" />
              </div>
              <h3 className="rp-state-title">{tr('pdfPreview.emptyTitle')}</h3>
              <p className="rp-state-desc">{tr('pdfPreview.emptyDesc')}</p>
            </div>
          </div>
        ) : (
          <div
            ref={scrollRef}
            className="rp-scroll"
            role="document"
            tabIndex={0}
            aria-label={tr('pdfPreview.documentAria')}
          >
            {!pdfDoc ? (
              <div className="rp-loading" data-testid="real-pdf-loading" role="status" aria-live="polite">
                <div className="rp-loading-status">
                  <LoaderCircle className="rp-spin" aria-hidden="true" />
                  <span>{tr('pdfPreview.loading')}</span>
                </div>
                <div className="rp-loading-hint">{tr('pdfPreview.loadingHint')}</div>
                <div className="rp-skeleton-pages" aria-hidden="true">
                  {Array.from({ length: skeletonCount }, (_, index) => (
                    <div key={index} className="rp-skeleton-page" />
                  ))}
                </div>
              </div>
            ) : (
              <div className={cn('rp-pages', mode === 'sync' && 'is-sync-mode', layoutActive && 'is-layout-mode')}>
                {Array.from({ length: numPages }, (_, index) => {
                  const page = index + 1;
                  const dim = dimsForRender[index] ?? fallback;
                  const cssWidth = Math.max(1, Math.floor(dim.width * effectiveScale + 1e-4));
                  const cssHeight = Math.max(1, Math.floor(dim.height * effectiveScale + 1e-4));
                  const totalScaleFactor = effectiveScale * (dim.userUnit || 1);
                  const isRendered = renderedPages.has(page);
                  const isFailed = failedPages.has(page);
                  const pageMatches = matchesByPage.get(page);
                  const pageObjects = layoutActive ? layoutViews.byPage.get(page) ?? [] : [];
                  const pageIsDragTarget = Boolean(layoutActive && dragState && dragState.page === page);
                  const pageZones = pageIsDragTarget ? targetZones : [];
                  const pageStyle = {
                    width: cssWidth,
                    height: cssHeight,
                    '--total-scale-factor': totalScaleFactor,
                    '--scale-round-x': '1px',
                    '--scale-round-y': '1px',
                  } as CSSProperties;

                  let syncBox: CSSProperties | null = null;
                  if (syncHighlight && syncHighlight.page === page) {
                    const rawLeft = syncHighlight.rawLeft * totalScaleFactor;
                    const rawTop = syncHighlight.rawTop * totalScaleFactor;
                    const rawW = Math.max(syncHighlight.rawW * totalScaleFactor, 4);
                    const rawH = Math.max(syncHighlight.rawH * totalScaleFactor, 4);
                    const left = clamp(rawLeft, 0, Math.max(0, cssWidth - 4));
                    const top = clamp(rawTop, 0, Math.max(0, cssHeight - 4));
                    syncBox = {
                      left,
                      top,
                      width: Math.min(rawW, Math.max(4, cssWidth - left)),
                      height: Math.min(rawH, Math.max(4, cssHeight - top)),
                    };
                  }

                  return (
                    <article
                      key={page}
                      ref={(el) => {
                        pageElsRef.current[page - 1] = el;
                      }}
                      className="rp-page"
                      style={pageStyle}
                      data-testid={'pdf-page-' + page}
                      data-page-number={page}
                      aria-label={tr('pdfPreview.pageLabel', { page })}
                      onMouseDown={handlePageMouseDown}
                      onClick={(event) => {
                        handlePageClick(page, event);
                      }}
                    >
                      <canvas
                        ref={(el) => {
                          canvasElsRef.current[page - 1] = el;
                        }}
                        className="rp-canvas"
                        aria-hidden="true"
                      />
                      {!isRendered && !isFailed ? (
                        <div className="rp-page-placeholder" data-testid={'pdf-page-placeholder-' + page} aria-hidden="true">
                          <LoaderCircle className="rp-spin rp-placeholder-spin" aria-hidden="true" />
                          <span>{tr('pdfPreview.pageLoading', { page })}</span>
                        </div>
                      ) : null}
                      {isFailed ? (
                        <div className="rp-page-placeholder is-error" role="alert">
                          <AlertTriangle aria-hidden="true" />
                          <span>{tr('pdfPreview.pageError', { page })}</span>
                          <button
                            type="button"
                            className="rp-placeholder-retry"
                            onClick={(event) => {
                              event.stopPropagation();
                              handleRetryPage(page);
                            }}
                            data-testid={'pdf-page-retry-' + page}
                          >
                            {tr('pdfPreview.pageRetry')}
                          </button>
                        </div>
                      ) : null}
                      <div className="rp-highlights" aria-hidden="true">
                        {pageMatches
                          ? pageMatches.map((match) =>
                              match.rects.map((rect, rectIndex) => (
                                <span
                                  key={match.index + '-' + rectIndex}
                                  className={cn('rp-search-hl', match.index === activeMatchIndex && 'is-active')}
                                  data-search-index={match.index}
                                  style={{
                                    left: rect.x * totalScaleFactor,
                                    top: rect.y * totalScaleFactor,
                                    width: Math.max(rect.w * totalScaleFactor, 1),
                                    height: Math.max(rect.h * totalScaleFactor, 1),
                                  }}
                                />
                              )),
                            )
                          : null}
                      </div>
                      <div
                        ref={(el) => {
                          textLayerElsRef.current[page - 1] = el;
                        }}
                        className="rp-text-layer"
                      />
                      {syncBox ? (
                        <div
                          className="rp-sync-highlight"
                          data-testid="pdf-sync-highlight"
                          aria-hidden="true"
                          style={syncBox}
                        />
                      ) : null}
                      {layoutActive ? (
                        <div
                          className={cn('rp-layout-layer', dragState && 'is-dragging')}
                          data-testid="pdf-layout-layer"
                          data-page-number={page}
                        >
                          {pageObjects.map((view) => {
                            const box = pdfRectToCss(view.rect, totalScaleFactor, cssWidth, cssHeight);
                            const isSelected = selectedId === view.objectId;
                            const isHovered = hoveredId === view.objectId;
                            const isDragging = dragState?.objectId === view.objectId;
                            const objectAria = tr('pdfPreview.layout.objectAria', {
                              label: view.chipTitle,
                              confidence:
                                view.confidenceLabel +
                                (view.ambiguous ? tr('pdfPreview.layout.tooltip.ambiguousSuffix') : ''),
                              hint: tr('pdfPreview.layout.objectSelectHint'),
                            });
                            return (
                              <div
                                key={view.objectId}
                                className={cn(
                                  'rp-object',
                                  view.low && 'is-low',
                                  isSelected && 'is-selected',
                                  isHovered && 'is-hovered',
                                  isDragging && 'is-dragging',
                                )}
                                style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
                                data-testid="pdf-object"
                                data-object-id={view.objectId}
                                data-object-type={view.type}
                                data-object-number={view.number}
                                data-object-label={view.label ?? ''}
                                data-confidence={view.confidence}
                                data-ambiguous={view.ambiguous ? 'true' : 'false'}
                                data-low={view.low ? 'true' : 'false'}
                                data-selected={isSelected ? 'true' : 'false'}
                                data-hovered={isHovered ? 'true' : 'false'}
                                data-page-number={page}
                                role="button"
                                tabIndex={0}
                                aria-pressed={isSelected}
                                aria-label={objectAria}
                                onPointerDown={(event) => handleObjectPointerDown(view.objectId, page, event)}
                                onPointerMove={handleObjectPointerMove}
                                onPointerUp={handleObjectPointerUp}
                                onPointerCancel={handleObjectPointerCancel}
                                onLostPointerCapture={handleObjectLostCapture}
                                onPointerEnter={(event) => handleObjectPointerEnter(view.objectId, event)}
                                onPointerLeave={() => handleObjectPointerLeave(view.objectId)}
                                onClick={(event) => handleObjectClick(view.objectId, event)}
                                onKeyDown={(event) => handleObjectKeyDown(view.objectId, event)}
                              >
                                <span className="rp-object-chip" data-testid="pdf-object-label">
                                  <span className="rp-object-chip-text">{view.chipTitle}</span>
                                  <span
                                    className="rp-object-conf"
                                    data-confidence={view.confidence}
                                    data-ambiguous={view.ambiguous ? 'true' : 'false'}
                                  >
                                    {view.confidenceLabel}
                                  </span>
                                </span>
                              </div>
                            );
                          })}
                          {pageZones.map((zone) => {
                            const zbox = pdfRectToCss(zone.rect, totalScaleFactor, cssWidth, cssHeight);
                            const active = isZoneActive(zone);
                            const blockedNow = zone.blocked || (active && Boolean(activeDrop?.blocked));
                            return (
                              <div
                                key={zone.id}
                                className={cn(
                                  'rp-drop-zone',
                                  'is-' + zone.kind,
                                  blockedNow && 'is-blocked',
                                  active && 'is-target-active',
                                  isColumnZoneActive(zone) && 'is-column-active',
                                )}
                                style={{ left: zbox.left, top: zbox.top, width: zbox.width, height: zbox.height }}
                                data-testid={zone.testid}
                                data-zone-kind={zone.kind}
                                data-zone-key={zone.key}
                                data-column={zone.column}
                                data-anchor-id={zone.anchorId}
                                data-blocked={blockedNow ? 'true' : 'false'}
                                data-active={active ? 'true' : 'false'}
                              >
                                <span className="rp-drop-zone-label">
                                  {zone.label}
                                  {blockedNow ? ' · ' + tr('pdfPreview.layout.zone.blockedTag') : ''}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {isRefreshing ? (
          <div className="rp-refreshing" data-testid="real-pdf-refreshing" role="status" aria-live="polite">
            <LoaderCircle className="rp-spin" aria-hidden="true" />
            <span>{tr('pdfPreview.refreshing')}</span>
          </div>
        ) : null}
      </div>

      <footer className="rp-statusbar" aria-label={tr('pdfPreview.footerAria')}>
        <span
          className={cn('rp-sync-hint', (mode !== 'browse' || reverseBusy) && 'is-on', reverseBusy && 'is-busy')}
          data-testid="pdf-sync-hint"
          data-busy={reverseBusy ? 'true' : undefined}
          data-mode={mode}
          aria-live="polite"
        >
          {footerBusy ? (
            <LoaderCircle className="rp-spin" aria-hidden="true" />
          ) : layoutActive ? (
            <LayoutTemplate aria-hidden="true" />
          ) : (
            <MousePointerClick aria-hidden="true" />
          )}
          <span>{footerText}</span>
        </span>
        <span className="rp-status-meta">
          {tr('pdfPreview.rendererNote')}
          {hasDocument ? ' · ' + shownPage + ' / ' + numPages : ''}
        </span>
      </footer>

      {layoutActive && dragState && typeof document !== 'undefined'
        ? createPortal(
            <div
              className={cn('rp-drag-ghost', activeDrop?.blocked && 'is-blocked')}
              data-testid="pdf-drag-ghost"
              data-object-id={dragState.objectId}
              data-column={activeDrop?.column ?? ''}
              data-zone-kind={activeDrop?.targetKind ?? ''}
              data-zone-key={activeDrop?.zoneKey ?? ''}
              data-blocked={activeDrop?.blocked ? 'true' : 'false'}
              style={{ left: ghostLeft, top: ghostTop }}
              aria-hidden="true"
            >
              <div className={cn('rp-ghost-box', draggedView?.low && 'is-low', activeDrop?.blocked && 'is-blocked')}>
                <GripVertical aria-hidden="true" />
                <span>{draggedView?.chipTitle ?? dragState.objectId}</span>
              </div>
              <div className="rp-ghost-info">
                <div className="rp-ghost-target">{ghostTargetText}</div>
                <div className="rp-ghost-hint">{tr('pdfPreview.layout.dragGhostHint')}</div>
              </div>
            </div>,
            document.body,
          )
        : null}

      {layoutActive && !dragState && hoverTip && hoveredView && typeof document !== 'undefined'
        ? createPortal(
            <div
              className={cn('rp-object-tooltip', 'is-' + hoverTip.placement)}
              data-testid="pdf-object-tooltip"
              data-object-id={hoveredView.objectId}
              style={{ left: hoverTip.left, top: hoverTip.top }}
              role="tooltip"
            >
              <div className={cn('rp-tip-title', hoveredView.low && 'is-low')}>
                {hoveredView.low ? <AlertTriangle aria-hidden="true" /> : <LayoutTemplate aria-hidden="true" />}
                <span>{hoveredView.chipTitle}</span>
              </div>
              <div className="rp-tip-row">
                <span className="rp-tip-key">{tr('pdfPreview.layout.tooltip.type')}</span>
                <span className="rp-tip-val">
                  {hoveredView.typeName}
                  {hoveredView.label ? ' · ' + hoveredView.label : ''}
                </span>
              </div>
              <div className="rp-tip-row">
                <span className="rp-tip-key">{tr('pdfPreview.layout.tooltip.number')}</span>
                <span className="rp-tip-val">{hoveredView.typeName + ' ' + hoveredView.number}</span>
              </div>
              <div className="rp-tip-row">
                <span className="rp-tip-key">{tr('pdfPreview.layout.tooltip.label')}</span>
                <span className="rp-tip-val">{hoveredView.label ?? tr('pdfPreview.layout.tooltip.none')}</span>
              </div>
              <div className="rp-tip-row">
                <span className="rp-tip-key">{tr('pdfPreview.layout.tooltip.confidence')}</span>
                <span className="rp-tip-val">
                  <span
                    className="rp-tip-conf"
                    data-confidence={hoveredView.confidence}
                    data-ambiguous={hoveredView.ambiguous ? 'true' : 'false'}
                  >
                    {hoveredView.confidenceLabel}
                    {hoveredView.confidencePercent !== null
                      ? tr('pdfPreview.layout.tooltip.score', { score: hoveredView.confidencePercent })
                      : ''}
                    {hoveredView.ambiguous ? tr('pdfPreview.layout.tooltip.ambiguousSuffix') : ''}
                  </span>
                </span>
              </div>
              <div className="rp-tip-row">
                <span className="rp-tip-key">{tr('pdfPreview.layout.tooltip.page')}</span>
                <span className="rp-tip-val">
                  {tr('pdfPreview.layout.tooltip.pageValue', { page: hoveredView.page })}
                </span>
              </div>
              <div className="rp-tip-row">
                <span className="rp-tip-key">{tr('pdfPreview.layout.tooltip.column')}</span>
                <span className="rp-tip-val">
                  {hoveredView.column === 'double'
                    ? tr('pdfPreview.layout.zone.columnDouble')
                    : hoveredView.column === 'single'
                      ? tr('pdfPreview.layout.zone.columnSingle')
                      : tr('pdfPreview.layout.zone.columnUnknown')}
                </span>
              </div>
              <div className="rp-tip-row">
                <span className="rp-tip-key">{tr('pdfPreview.layout.tooltip.placement')}</span>
                <span className="rp-tip-val">{hoveredView.placement || tr('pdfPreview.layout.tooltip.none')}</span>
              </div>
              <div className="rp-tip-row">
                <span className="rp-tip-key">{tr('pdfPreview.layout.tooltip.method')}</span>
                <span className="rp-tip-val">{hoveredView.method || tr('pdfPreview.layout.tooltip.none')}</span>
              </div>
              {hoveredView.sourceFile ? (
                <div className="rp-tip-row">
                  <span className="rp-tip-key">{tr('pdfPreview.layout.tooltip.source')}</span>
                  <span className="rp-tip-val">
                    {hoveredView.sourceFile}
                    {hoveredView.sourceLine > 0 ? ':' + hoveredView.sourceLine : ''}
                  </span>
                </div>
              ) : null}
              <div className="rp-tip-hint">{tr('pdfPreview.layout.objectSelectHint')}</div>
            </div>,
            document.body,
          )
        : null}
    </section>
  );
}

export default RealPdfPreview;
