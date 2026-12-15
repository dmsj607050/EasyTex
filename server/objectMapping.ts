/**
 * EasyTex V0.3 — Object-to-PDF mapping service.
 *
 * Maps every float in the paper object model (POM) to real geometry measured
 * from the compiled PDF:
 *   - SyncTeX raw `view` calls (batched, concurrent, NO reverse verification)
 *     provide page hints, anchor positions (top-left x/y) and table row
 *     baselines; SyncTeX float boxes are never used as final rectangles.
 *   - Caption text is located in the real PDF text runs (pdfGeometry).
 *   - Figures: raster image paint rects + embedded PDF/vector Form XObject
 *     BBoxes are matched to the caption / SyncTeX anchor.
 *   - Tables: rows are clustered at SyncTeX baselines, bounded by booktabs /
 *     \\hline rules when present; caption width is used for the full box.
 *   - Everything heuristic is confidence scored; objects that cannot be
 *     located with real geometry are marked mapped:false (never guessed).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { LatexEngine } from '../shared/contracts';
import type {
  Confidence,
  DocumentObjectMap,
  MappedAnchor,
  MappedFloatGeometry,
  ObjectMappingMethod,
  ParsedFloatObject,
  PdfColumnLayout,
  PdfRect,
  SourceRange,
} from '../shared/visualContracts';
import { parsePaperDocument } from '../shared/paperObjects';
import { isSupportedProjectPath } from '../shared/fileTypes';
import { resolveExecutable } from './environment';
import { getArtifactAbsolutePath, getJobDir, readJobMeta } from './jobStore';
import { computeProjectFingerprint, fingerprintSourceFiles, listProjectFiles } from './projectFiles';
import { ApiError, walkFiles } from './paths';
import {
  classifyRectColumn,
  clusterTextRows,
  emptyRect,
  extractPdfGeometry,
  findCaptionMatches,
  rectBottom,
  rectContains,
  rectFromEdges,
  rectGapX,
  rectGapY,
  rectOverlapRatioX,
  rectOverlapRatioY,
  rectRight,
  rectsIntersect,
  rectUnion,
  round2,
  roundRect,
  type CaptionMatch,
  type PdfGeometry,
  type PdfGraphicRect,
  type PdfPageGeometry,
  type PdfRuleRect,
  type PdfTextItem,
  type PdfTextRow,
} from './pdfGeometry';

/* ================================================================== */
/* Public error contract                                               */
/* ================================================================== */

/** The source files changed after this job was compiled (or the job is inconsistent). */
export class StaleBuildError extends Error {
  readonly code = 'stale-build';
  readonly jobFingerprint: string;
  readonly currentFingerprint: string;
  readonly jobId: string;
  readonly projectId: string;
  readonly status = 409;
  constructor(
    message: string,
    details: { jobFingerprint?: string; currentFingerprint?: string; jobId?: string; projectId?: string } = {},
  ) {
    super(message);
    this.name = 'StaleBuildError';
    this.jobFingerprint = details.jobFingerprint ?? '';
    this.currentFingerprint = details.currentFingerprint ?? '';
    this.jobId = details.jobId ?? '';
    this.projectId = details.projectId ?? '';
  }
}

/** SyncTeX data / executable is unavailable; mapping cannot be trusted without it. */
export class SynctexUnavailableError extends Error {
  readonly code = 'synctex-required';
  readonly status = 409;
  constructor(message = 'SyncTeX data is unavailable for this build; compile with SyncTeX enabled before mapping.') {
    super(message);
    this.name = 'SynctexUnavailableError';
  }
}

/* ================================================================== */
/* Raw SyncTeX view (batch, concurrent, no reverse verification)       */
/* ================================================================== */

export interface SyncViewRecord {
  page: number;
  /** Top-left PDF points, as reported by SyncTeX (baseline / box origin). */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SyncViewRequest {
  key: string;
  line: number;
  column?: number;
  fileArg: string;
  /** Second file spelling to try if TeX recorded the path differently. */
  fallbackFileArg?: string;
}

export interface SyncViewBatchOptions {
  synctexExe: string;
  compileDir: string;
  /** Output PDF name/path passed to `synctex view -o`. */
  pdfName: string;
  concurrency?: number;
  timeoutMs?: number;
}

/** Parse raw `synctex view` output into page/x/y/width/height records. */
export function parseSyncViewOutput(stdout: string): SyncViewRecord[] {
  const records: SyncViewRecord[] = [];
  const chunks = String(stdout ?? '').split(/^Output:/m);
  for (const chunk of chunks.slice(1)) {
    const page = Number(chunk.match(/^Page:\s*(\d+)/m)?.[1] ?? NaN);
    const x = Number(chunk.match(/^x:\s*(-?[\d.]+)/m)?.[1] ?? NaN);
    const y = Number(chunk.match(/^y:\s*(-?[\d.]+)/m)?.[1] ?? NaN);
    const width = Number(chunk.match(/^W:\s*(-?[\d.]+)/m)?.[1] ?? NaN);
    const height = Number(chunk.match(/^H:\s*(-?[\d.]+)/m)?.[1] ?? NaN);
    if (Number.isFinite(page) && page > 0 && Number.isFinite(x) && Number.isFinite(y)) {
      records.push({
        page,
        x: Math.round(x * 100) / 100,
        y: Math.round(y * 100) / 100,
        width: Number.isFinite(width) ? Math.round(width * 100) / 100 : 0,
        height: Number.isFinite(height) ? Math.round(height * 100) / 100 : 0,
      });
    }
  }
  return records;
}

function runSyncViewOnce(request: SyncViewRequest, fileArg: string, options: SyncViewBatchOptions): Promise<SyncViewRecord[]> {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    const finish = (records: SyncViewRecord[]): void => {
      if (settled) return;
      settled = true;
      resolve(records);
    };
    let child;
    try {
      child = spawn(options.synctexExe, ['view', '-i', request.line + ':' + (request.column ?? 0) + ':' + fileArg, '-o', options.pdfName], {
        cwd: options.compileDir,
        windowsHide: true,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      resolve([]);
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      finish([]);
    }, options.timeoutMs ?? 8000);
    timer.unref?.();
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += String(chunk);
    });
    child.on('error', () => {
      clearTimeout(timer);
      finish([]);
    });
    child.on('close', () => {
      clearTimeout(timer);
      finish(parseSyncViewOutput(stdout + '\n' + stderr));
    });
  });
}

/**
 * Run raw `synctex view` queries for many source lines concurrently.
 * No reverse (`synctex edit`) confirmation is performed here: SyncTeX is used
 * only for page hints, row baselines and anchor positions, never as the final
 * float rectangle. Empty/failed queries resolve to an empty record list.
 */
export async function runSyncViewBatch(requests: SyncViewRequest[], options: SyncViewBatchOptions): Promise<Map<string, SyncViewRecord[]>> {
  const results = new Map<string, SyncViewRecord[]>();
  const queue = [...requests];
  let cursor = 0;
  const concurrency = Math.max(1, Math.min(8, options.concurrency ?? 6));
  const workerCount = Math.min(concurrency, queue.length);
  const workers: Promise<void>[] = [];
  for (let w = 0; w < workerCount; w += 1) {
    workers.push(
      (async () => {
        while (true) {
          const index = cursor;
          cursor += 1;
          if (index >= queue.length) return;
          const request = queue[index];
          let records = await runSyncViewOnce(request, request.fileArg, options);
          if (!records.length && request.fallbackFileArg && request.fallbackFileArg !== request.fileArg) {
            records = await runSyncViewOnce(request, request.fallbackFileArg, options);
          }
          results.set(request.key, records);
        }
      })(),
    );
  }
  await Promise.all(workers);
  return results;
}

/* ================================================================== */
/* Fingerprints, artifact resolution and cache                         */
/* ================================================================== */

function lineKey(file: string, line: number): string {
  return file + '\u0000' + line;
}

function readJobJson(jobDir: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(jobDir, 'job.json'), 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function isFile(file: string | null | undefined): file is string {
  if (!file) return false;
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function toPosixPath(value: string): string {
  return value.replace(/\\/g, '/');
}

/**
 * Source fingerprint of a job's work copy, computed with the exact same
 * algorithm as projectFiles.computeProjectFingerprint. Used as a fallback when
 * a job meta does not carry `fingerprint` (or to validate it).
 */
export function computeWorkFingerprint(workRoot: string, mainFile: string, onlyRels?: Iterable<string>): string {
  if (!workRoot || !fs.existsSync(workRoot)) return '';
  let files: { rel: string; abs: string }[];
  if (onlyRels) {
    // The work copy also contains build outputs (main.aux, main.pdf, ...);
    // bind the fingerprint to the project's source paths only, in the same
    // sorted order as projectFiles.computeProjectFingerprint.
    files = [...new Set(onlyRels)]
      .filter((rel) => isSupportedProjectPath(rel))
      .sort((a, b) => a.localeCompare(b))
      .map((rel) => ({ rel, abs: path.resolve(workRoot, ...rel.split('/')) }))
      .filter((file) => isFile(file.abs));
  } else {
    files = walkFiles(workRoot)
      .filter((file) => isSupportedProjectPath(file.rel))
      .map((file) => ({ rel: file.rel, abs: file.abs }));
  }
  const buffers: { path: string; bytes: Buffer }[] = [];
  for (const file of files) {
    try {
      buffers.push({ path: file.rel, bytes: fs.readFileSync(file.abs) });
    } catch {
      buffers.push({ path: file.rel, bytes: Buffer.from('unreadable') });
    }
  }
  return fingerprintSourceFiles(mainFile, buffers);
}

interface ResolvedArtifacts {
  pdfAbs: string;
  synctexAbs: string;
  pdfArg: string;
  jobMeta: Record<string, unknown> | null;
}

function resolveArtifacts(input: { jobDir: string; compileDir: string; mainFile: string; synctexPdfName?: string }): ResolvedArtifacts {
  const jobMeta = readJobJson(input.jobDir);
  const pdfCandidates: string[] = [];
  const addCandidate = (value: unknown): void => {
    if (typeof value !== 'string' || !value.trim()) return;
    const raw = value.trim();
    if (path.isAbsolute(raw)) pdfCandidates.push(path.resolve(raw));
    else pdfCandidates.push(path.resolve(input.compileDir, ...raw.split('/')));
  };
  addCandidate(input.synctexPdfName);
  addCandidate(jobMeta?.pdfRel ? path.resolve(input.jobDir, ...String(jobMeta.pdfRel).split('/')) : undefined);
  if (typeof jobMeta?.jobname === 'string' && jobMeta.jobname) addCandidate(path.join(input.compileDir, jobMeta.jobname + '.pdf'));
  addCandidate(path.join(input.compileDir, path.posix.basename(input.mainFile).replace(/\.tex$/i, '') + '.pdf'));
  if (fs.existsSync(input.compileDir)) {
    try {
      const rootPdfs = fs
        .readdirSync(input.compileDir)
        .filter((name) => name.toLowerCase().endsWith('.pdf'))
        .sort((a, b) => a.localeCompare(b));
      for (const name of rootPdfs) pdfCandidates.push(path.join(input.compileDir, name));
    } catch {
      /* ignore */
    }
  }
  const pdfAbs = pdfCandidates.find((candidate) => isFile(candidate));
  if (!pdfAbs) {
    throw new ApiError(404, 'pdf-not-found', 'PDF artifact not found for mapping (compile the project first).');
  }
  const synctexCandidates: string[] = [];
  const pdfBase = path.basename(pdfAbs).replace(/\.pdf$/i, '');
  const pdfDir = path.dirname(pdfAbs);
  for (const ext of ['.synctex.gz', '.synctex']) {
    synctexCandidates.push(path.join(pdfDir, pdfBase + ext));
    synctexCandidates.push(path.join(input.compileDir, pdfBase + ext));
  }
  if (typeof jobMeta?.synctexRel === 'string' && jobMeta.synctexRel) {
    synctexCandidates.push(path.resolve(input.jobDir, ...jobMeta.synctexRel.split('/')));
  }
  if (typeof jobMeta?.jobname === 'string' && jobMeta.jobname) {
    for (const ext of ['.synctex.gz', '.synctex']) synctexCandidates.push(path.join(input.compileDir, jobMeta.jobname + ext));
  }
  const synctexAbs = synctexCandidates.find((candidate) => isFile(candidate));
  if (!synctexAbs) {
    throw new SynctexUnavailableError('SyncTeX data is unavailable for this build; compile with SyncTeX enabled before mapping.');
  }
  const relativePdf = toPosixPath(path.relative(input.compileDir, pdfAbs));
  const pdfArg = relativePdf && !relativePdf.startsWith('..') ? relativePdf : pdfAbs;
  return { pdfAbs, synctexAbs, pdfArg, jobMeta };
}

/* ------------------------------------------------------------------ */
/* map.json cache (plain DocumentObjectMap keyed by jobId + fingerprint) */
/* ------------------------------------------------------------------ */

export function mapCachePath(jobDir: string): string {
  return path.join(jobDir, 'map.json');
}

function writeMapCache(jobDir: string, map: DocumentObjectMap): void {
  try {
    if (!jobDir || !fs.existsSync(jobDir)) return;
    const file = mapCachePath(jobDir);
    const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    /* cache is best-effort; mapping already succeeded */
  }
}

function readMapCache(
  jobDir: string,
  expected: { projectId: string; jobId: string; fingerprint: string; pdfAbs: string; synctexAbs: string },
): DocumentObjectMap | null {
  try {
    const file = mapCachePath(jobDir);
    if (!isFile(file)) return null;
    const map = JSON.parse(fs.readFileSync(file, 'utf8')) as DocumentObjectMap;
    if (!map || typeof map !== 'object') return null;
    if (map.projectId !== expected.projectId || map.jobId !== expected.jobId || map.fingerprint !== expected.fingerprint) return null;
    if (!map.model || map.model.fingerprint !== expected.fingerprint) return null;
    if (!map.template || !map.layout || !Array.isArray(map.objects) || !Array.isArray(map.anchors)) return null;
    if (!Number.isFinite(map.pageCount) || map.pageCount <= 0 || !Array.isArray(map.pages) || map.pages.length !== map.pageCount) return null;
    // If the PDF or SyncTeX artifact was replaced after the map was written, rebuild.
    const mapMtime = fs.statSync(file).mtimeMs;
    for (const artifact of [expected.pdfAbs, expected.synctexAbs]) {
      if (fs.statSync(artifact).mtimeMs > mapMtime + 2000) return null;
    }
    return map;
  } catch {
    return null;
  }
}

/* ================================================================== */
/* Mapping helpers: source metadata, scopes, captions, graphics, rows  */
/* ================================================================== */

interface BaseFloatFields {
  objectId: string;
  type: 'figure' | 'table';
  label?: string;
  captionText?: string;
  captionRaw?: string;
  captionRange?: SourceRange;
  envName: string;
  placementRaw: string | null;
  centering: boolean;
  widthExpression?: string;
  imagePath?: string;
  tabular?: MappedFloatGeometry['tabular'];
  sourceFile: string;
  sourceRange: SourceRange;
  sourceColumns: 'single' | 'double';
  placement: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function confidenceFromScore(score: number): Confidence {
  return score >= 0.85 ? 'high' : score >= 0.55 ? 'medium' : 'low';
}

function baseFloatFields(obj: ParsedFloatObject): BaseFloatFields {
  const tabular = obj.tabular
    ? {
        complex: Boolean(obj.tabular.complex),
        complexReasons: Array.isArray(obj.tabular.complexReasons) ? [...obj.tabular.complexReasons] : [],
        rowCount: Number(obj.tabular.rowCount) || 0,
        cellCount: Number(obj.tabular.cellCount) || 0,
        colSpec: String(obj.tabular.colSpec ?? ''),
        range: obj.tabular.range ?? obj.tabular.envRange,
      }
    : undefined;
  const widthExpression = obj.widthExpression?.value || obj.widthExpression?.raw;
  const fields: BaseFloatFields = {
    objectId: obj.id,
    type: obj.type,
    envName: obj.envName,
    placementRaw: obj.placementRaw ?? null,
    centering: Boolean(obj.centering),
    sourceFile: obj.file,
    sourceRange: obj.range,
    sourceColumns: obj.columns === 'double' ? 'double' : 'single',
    placement: obj.placement ?? '',
  };
  if (obj.label?.name) fields.label = obj.label.name;
  if (obj.caption) {
    fields.captionText = obj.caption.plain ?? '';
    fields.captionRaw = obj.caption.raw ?? '';
    fields.captionRange = obj.caption.range;
  }
  if (widthExpression) fields.widthExpression = widthExpression;
  if (obj.image?.path) fields.imagePath = obj.image.path;
  if (tabular) fields.tabular = tabular;
  return fields;
}

function sourceWarnings(obj: ParsedFloatObject): string[] {
  const list: string[] = [];
  for (const warning of obj.warnings ?? []) list.push('POM: ' + warning);
  if (!obj.label) list.push('Float has no \\label; cross-reference and label-based lookup cannot identify it.');
  return list;
}

function sourceLines(sourceFiles: { path: string; content: string }[], file: string): string[] {
  const found = sourceFiles.find((entry) => entry.path === file);
  return found ? found.content.split(/\r?\n/) : [];
}

const ROW_SKIP_RE = /^\\(?:begin|end|centering|caption|label|toprule|midrule|bottomrule|hline|cline|cmidrule|addlinespace|morecmidrules|specialrule|rowcolor)\b/;

/** Source lines inside the tabular environment that are likely to hold table rows. */
function detectRowLines(sourceFiles: { path: string; content: string }[], file: string, envRange: SourceRange): number[] {
  const lines = sourceLines(sourceFiles, file);
  if (!lines.length) return [];
  const out: number[] = [];
  const start = Math.max(1, envRange.startLine);
  const end = Math.min(lines.length, envRange.endLine);
  for (let ln = start; ln <= end && out.length < 16; ln += 1) {
    const trimmed = (lines[ln - 1] ?? '').trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('%')) continue;
    if (ROW_SKIP_RE.test(trimmed) && !trimmed.includes('&')) continue;
    if (/^\\(?:toprule|midrule|bottomrule|hline|cline|cmidrule|addlinespace|morecmidrules|specialrule)\b/.test(trimmed)) continue;
    out.push(ln);
  }
  if (out.length) return out;
  // Fallback: all non-empty lines strictly inside the tabular environment.
  for (let ln = start + 1; ln < end && out.length < 12; ln += 1) {
    const trimmed = (lines[ln - 1] ?? '').trim();
    if (!trimmed || trimmed.startsWith('%') || ROW_SKIP_RE.test(trimmed)) continue;
    out.push(ln);
  }
  return out;
}

function clusterNumbers(values: number[], tolerance: number): number[] {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  const out: number[] = [];
  let current: number[] = [];
  for (const value of sorted) {
    if (!current.length || Math.abs(value - current[current.length - 1]) <= tolerance) {
      current.push(value);
    } else {
      out.push(current.reduce((sum, v) => sum + v, 0) / current.length);
      current = [value];
    }
  }
  if (current.length) out.push(current.reduce((sum, v) => sum + v, 0) / current.length);
  return out.map((v) => Math.round(v * 100) / 100);
}

interface Scope {
  left: number;
  right: number;
  column: 'single' | 'double' | 'unknown';
  columnIndex?: number;
}

function fullScope(layout: PdfColumnLayout): Scope {
  return { left: layout.textLeft - 8, right: layout.textRight + 8, column: layout.columns === 1 ? 'single' : 'double' };
}

function columnScope(layout: PdfColumnLayout, index: number): Scope {
  const bounds = layout.columnBounds[index];
  if (!bounds) return fullScope(layout);
  return { left: bounds.x - 8, right: bounds.x + bounds.width + 8, column: 'single', columnIndex: index };
}

function scopeForRect(rect: PdfRect, layout: PdfColumnLayout): Scope {
  if (layout.columns === 1) return fullScope(layout);
  const textWidth = Math.max(1, layout.textRight - layout.textLeft);
  const col0 = layout.columnBounds[0];
  const col1 = layout.columnBounds[1] ?? { x: layout.textLeft + layout.columnWidth + layout.gutter, width: layout.columnWidth };
  const spansGutter = rect.x < col0.x + col0.width - 4 && rect.x + rect.width > col1.x + 4;
  if (spansGutter || rect.width >= 0.72 * textWidth) return fullScope(layout);
  const center = rect.x + rect.width / 2;
  const inCol0 = rect.x >= col0.x - 10 && rect.x + rect.width <= col0.x + col0.width + 10;
  const inCol1 = rect.x >= col1.x - 10 && rect.x + rect.width <= col1.x + col1.width + 10;
  if (inCol0 || center < col1.x - 2) return columnScope(layout, 0);
  if (inCol1 || center >= col1.x - 2) return columnScope(layout, 1);
  return fullScope(layout);
}

function scopeForAnchorX(x: number | undefined, layout: PdfColumnLayout): Scope {
  if (layout.columns === 1 || x === undefined || !Number.isFinite(x)) return fullScope(layout);
  const col1 = layout.columnBounds[1] ?? { x: layout.textLeft + layout.columnWidth + layout.gutter, width: layout.columnWidth };
  return x < col1.x - 4 ? columnScope(layout, 0) : columnScope(layout, 1);
}

function itemsInScope(items: PdfTextItem[], scope: Scope, options: { minHeight?: number; maxHeight?: number } = {}): PdfTextItem[] {
  const minHeight = options.minHeight ?? 4.5;
  const maxHeight = options.maxHeight ?? 22;
  return items.filter((item) => {
    if (!item.str || !item.str.trim()) return false;
    if (item.height < minHeight || item.height > maxHeight) return false;
    const center = item.xTop + item.width / 2;
    const right = item.xTop + item.width;
    return (center >= scope.left && center <= scope.right) || (item.xTop >= scope.left && right <= scope.right);
  });
}

function graphicKey(graphic: PdfGraphicRect): string {
  return [graphic.page, graphic.kind, round2(graphic.rect.x), round2(graphic.rect.y), round2(graphic.rect.width), round2(graphic.rect.height)].join('|');
}

interface GraphicCandidate {
  graphic: PdfGraphicRect;
  rect: PdfRect;
  kind: 'image' | 'form';
  key: string;
}

function graphicHorizontallyInScope(rect: PdfRect, scope: Scope): boolean {
  const center = rect.x + rect.width / 2;
  if (center >= scope.left && center <= scope.right) return true;
  const overlap = Math.min(rect.x + rect.width, scope.right) - Math.max(rect.x, scope.left);
  return overlap > 0 && overlap >= 0.55 * Math.min(rect.width, scope.right - scope.left);
}

/**
 * Collect outer graphic rectangles on a page: embedded PDF/vector forms and
 * raster images painted directly on the page. Images painted inside a form
 * (e.g., qualititative raster panels inside an embedded vector PDF) are
 * excluded so the figure body is the outer form, not its inner rasters.
 */
function collectGraphicCandidates(page: PdfPageGeometry, scope: Scope): GraphicCandidate[] {
  const seen = new Set<string>();
  const out: GraphicCandidate[] = [];
  const push = (graphic: PdfGraphicRect): void => {
    const key = graphicKey(graphic);
    if (seen.has(key)) return;
    seen.add(key);
    if (graphic.rect.width < 10 || graphic.rect.height < 10) return;
    if (!graphicHorizontallyInScope(graphic.rect, scope)) return;
    out.push({ graphic, rect: graphic.rect, kind: graphic.kind, key });
  };
  const forms = page.forms.filter(
    (form) => !page.forms.some((outer) => outer !== form && outer.rect.width * outer.rect.height > form.rect.width * form.rect.height + 1 && rectContains(outer.rect, form.rect, 1.5)),
  );
  for (const form of forms) push(form);
  for (const image of page.images) {
    if (image.insideForm) continue;
    if (page.forms.some((form) => rectContains(form.rect, image.rect, 1.5))) continue;
    if (page.images.some((other) => other !== image && other.rect.width * other.rect.height > image.rect.width * image.rect.height + 1 && rectContains(other.rect, image.rect, 0.5))) continue;
    push(image);
  }
  return out.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
}

function graphicsAdjacent(a: PdfRect, b: PdfRect): boolean {
  const overlapX = rectOverlapRatioX(a, b);
  const overlapY = rectOverlapRatioY(a, b);
  const gapX = rectGapX(a, b);
  const gapY = rectGapY(a, b);
  const horizontal = overlapX >= 0.25 || gapX <= 18;
  const vertical = overlapY >= 0.25 || gapY <= 14;
  if (!horizontal || !vertical) return false;
  return overlapX > 0 || overlapY > 0 || (gapX <= 18 && gapY <= 14);
}

interface GraphicCluster {
  rect: PdfRect;
  members: GraphicCandidate[];
  hasImage: boolean;
  hasForm: boolean;
  key: string;
}

function buildGraphicClusters(candidates: GraphicCandidate[]): GraphicCluster[] {
  const parent = candidates.map((_, index) => index);
  const find = (index: number): number => {
    let current = index;
    while (parent[current] !== current) {
      parent[current] = parent[parent[current]];
      current = parent[current];
    }
    return current;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = i + 1; j < candidates.length; j += 1) {
      if (graphicsAdjacent(candidates[i].rect, candidates[j].rect)) union(i, j);
    }
  }
  const groups = new Map<number, GraphicCandidate[]>();
  candidates.forEach((candidate, index) => {
    const root = find(index);
    const list = groups.get(root) ?? [];
    list.push(candidate);
    groups.set(root, list);
  });
  const clusters: GraphicCluster[] = [];
  for (const members of groups.values()) {
    const rect = rectUnion(members.map((m) => m.rect));
    clusters.push({
      rect,
      members,
      hasImage: members.some((m) => m.kind === 'image'),
      hasForm: members.some((m) => m.kind === 'form'),
      key: members.map((m) => m.key).sort().join(','),
    });
  }
  return clusters.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
}

function anchorDistanceFor(rect: PdfRect, anchorRecords: SyncViewRecord[]): number {
  let best = Infinity;
  for (const record of anchorRecords) {
    const distance = Math.abs(rectBottom(rect) - record.y) + 0.35 * Math.abs(rect.x - record.x);
    if (distance < best) best = distance;
  }
  return best;
}

interface ClusterScore {
  score: number;
  relation: 'above' | 'below' | 'overlap';
  anchorMatch: boolean;
  anchorDistance: number;
  gap: number;
}

function scoreClusterForCaption(cluster: GraphicCluster, match: CaptionMatch, anchorRecords: SyncViewRecord[]): ClusterScore {
  const rect = cluster.rect;
  const caption = match.rect;
  let relation: 'above' | 'below' | 'overlap';
  let distance: number;
  if (rectBottom(rect) <= caption.y + 4) {
    relation = 'above';
    distance = Math.max(0, caption.y - rectBottom(rect));
  } else if (rect.y >= rectBottom(caption) - 4) {
    relation = 'below';
    distance = Math.max(0, rect.y - rectBottom(caption)) + 70;
  } else {
    relation = 'overlap';
    distance = 120;
  }
  const anchorDistance = anchorDistanceFor(rect, anchorRecords);
  const anchorMatch = anchorRecords.length > 0 && anchorDistance <= 16;
  const overlapX = rectOverlapRatioX(rect, caption);
  let score = distance;
  if (relation === 'above' && distance > 240) score += 220;
  if (relation === 'below' && distance > 160) score += 160;
  if (relation === 'overlap') score += 140;
  if (overlapX < 0.15) score += 40;
  if (anchorMatch) score -= 10;
  else if (anchorRecords.length > 0) score += 6;
  return { score, relation, anchorMatch, anchorDistance, gap: distance };
}

function captionQuality(match: CaptionMatch): number {
  const base = clamp(match.score, 0, 1);
  const exact = match.exactText ? 1 : 0.88;
  const length = match.totalTokens >= 3 ? 1 : 0.8;
  return base * exact * length;
}

function rankSyncPages(pageVotes: Map<number, number>, pageCount: number): number[] {
  return [...pageVotes.entries()]
    .filter(([page]) => page >= 1 && page <= pageCount)
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .map(([page]) => page);
}

interface CaptionPagePick {
  page: number;
  ambiguous: boolean;
  warnings: string[];
  usedSync: boolean;
}

function pickCaptionPage(matches: CaptionMatch[], syncPages: number[]): CaptionPagePick | null {
  if (!matches.length) return null;
  const pages = [...new Set(matches.map((m) => m.page))].sort((a, b) => a - b);
  if (pages.length === 1) {
    const page = pages[0];
    return { page, ambiguous: false, warnings: [], usedSync: syncPages.includes(page) };
  }
  const scored = pages.map((page) => {
    const index = syncPages.indexOf(page);
    return { page, vote: index >= 0 ? syncPages.length - index : 0 };
  });
  scored.sort((a, b) => b.vote - a.vote || a.page - b.page);
  const top = scored[0];
  const ambiguous = top.vote === 0 || scored[1].vote === top.vote;
  const resolvedBySync = top.vote > 0 && scored[1].vote !== top.vote;
  const warnings: string[] = [
    'Caption text matches ' + matches.length + ' PDF occurrence(s) on ' + pages.length + ' page(s); ' +
      (resolvedBySync ? 'page ' + top.page + ' selected by SyncTeX anchor pages.' : 'page ' + top.page + ' selected by page order (SyncTeX did not disambiguate).'),
  ];
  return { page: top.page, ambiguous, warnings, usedSync: top.vote > 0 };
}

interface CaptionSelection {
  match: CaptionMatch | null;
  ambiguous: boolean;
  warnings: string[];
  duplicateCount: number;
}

/** Pick one caption occurrence for a table-like float on a page (used when a caption is the only anchor). */
function selectCaptionOnPage(onPage: CaptionMatch[], rowBaselines: number[], anchorRecords: SyncViewRecord[]): CaptionSelection {
  if (!onPage.length) return { match: null, ambiguous: false, warnings: [], duplicateCount: 0 };
  if (onPage.length === 1) return { match: onPage[0], ambiguous: false, warnings: [], duplicateCount: 1 };
  const referenceY = rowBaselines.length ? Math.min(...rowBaselines) : anchorRecords.length ? anchorRecords[0].y : undefined;
  const scored = onPage.map((match) => {
    let distance = 0;
    if (referenceY !== undefined) {
      if (referenceY >= match.rect.y) distance = Math.abs(referenceY - rectBottom(match.rect));
      else distance = Math.abs(match.rect.y - referenceY);
    }
    return { match, distance };
  });
  scored.sort((a, b) => a.distance - b.distance);
  const ambiguous = scored.length > 1 && Math.abs(scored[1].distance - scored[0].distance) <= 10;
  return {
    match: scored[0].match,
    ambiguous: true,
    warnings: ['Caption text matches ' + onPage.length + ' occurrences on page ' + onPage[0].page + '; selected the one closest to the SyncTeX row baselines (ambiguous).'],
    duplicateCount: onPage.length,
  };
}

/* ------------------------------------------------------------------ */
/* Tables: rows, rules, body bounds                                    */
/* ------------------------------------------------------------------ */

function rowFromItems(items: PdfTextItem[]): PdfTextRow | null {
  if (!items.length) return null;
  const rows = clusterTextRows(items, { baselineTolerance: 3.2, cellGap: 10 });
  return rows.length ? rows[0] : null;
}

function buildRowsAtBaselines(
  items: PdfTextItem[],
  baselines: number[],
  captionItems: Set<PdfTextItem>,
): PdfTextRow[] {
  const rows: PdfTextRow[] = [];
  const used = new Set<PdfTextItem>();
  for (const baseline of baselines) {
    const rowItems = items.filter((item) => !captionItems.has(item) && !used.has(item) && Math.abs(item.baselineTop - baseline) <= 2.8);
    if (!rowItems.length) continue;
    const row = rowFromItems(rowItems);
    if (!row) continue;
    if (Math.abs(row.baselineTop - baseline) > 3.4) continue;
    for (const item of rowItems) used.add(item);
    rows.push(row);
  }
  rows.sort((a, b) => a.baselineTop - b.baselineTop);
  return rows;
}

function acceptedRulesForRows(pageRules: PdfRuleRect[], scope: Scope, rows: PdfTextRow[]): PdfRuleRect[] {
  if (!rows.length) return [];
  const rowTop = Math.min(...rows.map((row) => row.top));
  const rowBottom = Math.max(...rows.map((row) => row.bottom));
  const rowLeft = Math.min(...rows.map((row) => row.left));
  const rowRight = Math.max(...rows.map((row) => row.right));
  const rowRect = rectFromEdges(rowLeft, rowTop, rowRight, rowBottom);
  const rowWidth = Math.max(1, rowRect.width);
  return pageRules.filter((rule) => {
    if (!rule.horizontal) return false;
    if (rule.rect.width < 20) return false;
    if (rule.rect.x < scope.left - 10 || rule.rect.x + rule.rect.width > scope.right + 10) return false;
    if (rule.rect.width < 0.55 * rowWidth) return false;
    const overlap = Math.min(rule.rect.x + rule.rect.width, rowRight) - Math.max(rule.rect.x, rowLeft);
    if (overlap < 0.55 * rowWidth) return false;
    if (rule.rect.y < rowTop - 24 || rule.rect.y > rowBottom + 24) return false;
    return true;
  });
}

function groupRules(rules: PdfRuleRect[], maxGap = 80): PdfRuleRect[][] {
  const sorted = [...rules].sort((a, b) => a.rect.y - b.rect.y);
  const groups: PdfRuleRect[][] = [];
  for (const rule of sorted) {
    const group = groups.find((candidate) => {
      const first = candidate[0];
      const last = candidate[candidate.length - 1];
      return (
        Math.abs(first.rect.x - rule.rect.x) <= 2.5 &&
        Math.abs(first.rect.x + first.rect.width - (rule.rect.x + rule.rect.width)) <= 2.5 &&
        rule.rect.y - last.rect.y <= maxGap
      );
    });
    if (group) group.push(rule);
    else groups.push([rule]);
  }
  return groups;
}

/** Rules-only body estimate (used when row text cannot be matched): booktabs/\hline groups near the caption. */
function selectRulesOnly(pageRules: PdfRuleRect[], scope: Scope, captionMatch: CaptionMatch | null): PdfRuleRect[] {
  const candidates = pageRules.filter((rule) => {
    if (!rule.horizontal || rule.rect.width < 40) return false;
    if (rule.rect.x < scope.left - 10 || rule.rect.x + rule.rect.width > scope.right + 10) return false;
    if (captionMatch) {
      if (rule.rect.width < 0.4 * captionMatch.rect.width) return false;
      if (rule.rect.y >= captionMatch.rect.y - 150 && rule.rect.y <= rectBottom(captionMatch.rect) + 150) return true;
      return false;
    }
    return true;
  });
  const groups = groupRules(candidates).filter((group) => group.length >= 2);
  if (!groups.length) return [];
  if (!captionMatch) {
    groups.sort((a, b) => b[0].rect.width - a[0].rect.width || a[0].rect.y - b[0].rect.y);
    return groups[0];
  }
  const caption = captionMatch.rect;
  const scored = groups.map((group) => {
    const top = group[0].rect.y;
    const bottom = group[group.length - 1].rect.y + group[group.length - 1].rect.height;
    const belowGap = top >= rectBottom(caption) - 2 ? top - rectBottom(caption) : Infinity;
    const aboveGap = bottom <= caption.y + 2 ? caption.y - bottom : Infinity;
    const below = belowGap <= 150;
    const above = aboveGap <= 150;
    const gap = below ? belowGap : above ? aboveGap + 20 : Infinity;
    return { group, gap };
  });
  scored.sort((a, b) => a.gap - b.gap);
  return Number.isFinite(scored[0].gap) ? scored[0].group : [];
}

interface FallbackRowsResult {
  rows: PdfTextRow[];
  orientation: 'below' | 'above';
}

/** PDF-only row clustering fallback when SyncTeX row baselines are missing. */
function rowsFromPdfFallback(scopeItems: PdfTextItem[], captionMatch: CaptionMatch | null, pageRules: PdfRuleRect[]): FallbackRowsResult {
  interface Attempt {
    from: number;
    to: number;
    direction: 'below' | 'above';
  }
  const attempts: Attempt[] = [];
  if (captionMatch) {
    attempts.push({ from: rectBottom(captionMatch.rect) + 1, to: rectBottom(captionMatch.rect) + 320, direction: 'below' });
    attempts.push({ from: Math.max(0, captionMatch.rect.y - 320), to: captionMatch.rect.y - 1, direction: 'above' });
  } else {
    attempts.push({ from: 0, to: 100000, direction: 'below' });
  }
  for (const attempt of attempts) {
    const windowItems = scopeItems.filter((item) => item.baselineTop >= attempt.from - 2 && item.baselineTop <= attempt.to);
    if (windowItems.length < 2) continue;
    const allRows = clusterTextRows(windowItems, { baselineTolerance: 2.5, cellGap: 10 });
    let candidates = allRows.filter((row) => row.cells.length >= 2);
    if (!candidates.length) continue;
    // If rules bracket a subset, prefer rows inside the rule group nearest the caption.
    if (captionMatch) {
      const rules = selectRulesOnly(pageRules, { left: 0, right: 100000, column: 'unknown' }, captionMatch);
      if (rules.length >= 2) {
        const top = Math.min(...rules.map((rule) => rule.rect.y));
        const bottom = Math.max(...rules.map((rule) => rule.rect.y + rule.rect.height));
        const bracketed = candidates.filter((row) => row.baselineTop >= top - 4 && row.baselineTop <= bottom + 4);
        if (bracketed.length) candidates = bracketed;
      }
    }
    const ordered = [...candidates].sort((a, b) => (attempt.direction === 'below' ? a.baselineTop - b.baselineTop : b.baselineTop - a.baselineTop));
    const selected: PdfTextRow[] = [];
    let previousBaseline: number | null = null;
    for (const row of ordered) {
      if (selected.length === 0) {
        if (captionMatch) {
          const edge = attempt.direction === 'below' ? rectBottom(captionMatch.rect) : captionMatch.rect.y;
          const gap = attempt.direction === 'below' ? row.top - edge : edge - row.bottom;
          if (gap > 90) break;
        }
        selected.push(row);
        previousBaseline = row.baselineTop;
        continue;
      }
      const gap = Math.abs(row.baselineTop - (previousBaseline as number));
      if (gap > 36) break;
      selected.push(row);
      previousBaseline = row.baselineTop;
      if (selected.length >= 32) break;
    }
    if (selected.length) {
      selected.sort((a, b) => a.baselineTop - b.baselineTop);
      return { rows: selected, orientation: attempt.direction };
    }
  }
  return { rows: [], orientation: 'below' };
}

/* ------------------------------------------------------------------ */
/* Entry finalisation: columns, measured geometry, confidence          */
/* ------------------------------------------------------------------ */

interface MappedGeometryInput {
  mapped: boolean;
  page: number;
  pages: number[];
  rect: PdfRect;
  bodyRect?: PdfRect;
  captionRect?: PdfRect;
  fragments: MappedFloatGeometry['fragments'];
  method: ObjectMappingMethod;
  score: number;
  ambiguous: boolean;
  warnings: string[];
}

function finalizeEntry(base: BaseFloatFields, geo: MappedGeometryInput, layout: PdfColumnLayout): MappedFloatGeometry {
  const warnings = [...geo.warnings];
  if (!geo.mapped) {
    warnings.push('No reliable PDF geometry could be derived from captions, image/form rects, table rows or rules; marked unmapped instead of guessing.');
    return {
      ...base,
      mapped: false,
      page: 0,
      pages: [],
      rect: { x: 0, y: 0, width: 0, height: 0 },
      fragments: [],
      column: 'unknown',
      measured: { fullWidth: 0, fullHeight: 0 },
      confidence: 'low',
      confidenceScore: 0.05,
      ambiguous: geo.ambiguous,
      method: 'sync-only',
      warnings: [...new Set(warnings)],
    };
  }
  const rect = roundRect(geo.rect);
  const cls = classifyRectColumn(rect, layout);
  let score = geo.score;
  if (layout.columns === 2) {
    if (base.sourceColumns === 'single' && cls.column === 'double') {
      warnings.push('Source float is single-column (' + base.envName + ') but measured geometry spans both columns (' + round2(rect.width) + 'pt, ' + Math.round(cls.widthRatio * 100) + '% of text width).');
      score -= 0.08;
    } else if (base.sourceColumns === 'double' && cls.column === 'single') {
      warnings.push('Source float is starred (' + base.envName + ') but measured geometry fits a single column (' + round2(rect.width) + 'pt).');
      score -= 0.08;
    } else if (cls.column === 'unknown') {
      warnings.push('Measured geometry could not be classified as single- or double-column.');
      score -= 0.05;
    }
  }
  score = clamp(score, 0, 0.99);
  if (geo.ambiguous) score = Math.min(score, 0.82);
  const confidence = confidenceFromScore(score);
  const measured: MappedFloatGeometry['measured'] = {
    fullWidth: round2(rect.width),
    fullHeight: round2(rect.height),
    ...(geo.bodyRect ? { bodyWidth: round2(geo.bodyRect.width), bodyHeight: round2(geo.bodyRect.height) } : {}),
    ...(geo.captionRect ? { captionWidth: round2(geo.captionRect.width) } : {}),
    widthRatio: Math.round(cls.widthRatio * 1000) / 1000,
    columnSpanRatio: Math.round(cls.columnSpanRatio * 1000) / 1000,
  };
  return {
    ...base,
    mapped: true,
    page: geo.page,
    pages: geo.pages.length ? geo.pages : [geo.page],
    rect,
    ...(geo.bodyRect ? { bodyRect: roundRect(geo.bodyRect) } : {}),
    ...(geo.captionRect ? { captionRect: roundRect(geo.captionRect) } : {}),
    fragments: geo.fragments.map((fragment) => ({ ...fragment, rect: roundRect(fragment.rect) })),
    column: cls.column,
    measured,
    confidence,
    confidenceScore: Math.round(score * 100) / 100,
    ambiguous: geo.ambiguous,
    method: geo.method,
    warnings: [...new Set(warnings)],
  };
}

/* ------------------------------------------------------------------ */
/* Figures: caption <-> image/form pairing                             */
/* ------------------------------------------------------------------ */

interface CaptionClusterPair {
  match: CaptionMatch;
  cluster: GraphicCluster | null;
  info?: ClusterScore;
}

function selectClustersForCaptions(
  matches: CaptionMatch[],
  clusters: GraphicCluster[],
  anchorRecords: SyncViewRecord[],
): { pairs: CaptionClusterPair[]; ambiguous: boolean; warnings: string[] } {
  interface CandidatePair {
    mi: number;
    ci: number;
    info: ClusterScore;
  }
  const pairs: CandidatePair[] = [];
  matches.forEach((match, mi) => {
    clusters.forEach((cluster, ci) => {
      const info = scoreClusterForCaption(cluster, match, anchorRecords);
      if (info.relation !== 'overlap' && info.score < 300) pairs.push({ mi, ci, info });
    });
  });
  pairs.sort((a, b) => a.info.score - b.info.score || a.mi - b.mi || a.ci - b.ci);
  const matchToCluster = new Map<number, { ci: number; info: ClusterScore }>();
  const usedClusters = new Set<number>();
  for (const pair of pairs) {
    if (matchToCluster.has(pair.mi) || usedClusters.has(pair.ci)) continue;
    matchToCluster.set(pair.mi, { ci: pair.ci, info: pair.info });
    usedClusters.add(pair.ci);
  }
  let ambiguous = matches.length > 1;
  const warnings: string[] = [];
  if (matches.length > 1 && clusters.length > 0) {
    warnings.push('Caption text matches ' + matches.length + ' occurrences on page ' + matches[0].page + '; figures were paired with graphic rectangles by vertical proximity (ambiguous).');
  }
  for (let mi = 0; mi < matches.length; mi += 1) {
    const chosen = matchToCluster.get(mi);
    if (!chosen) continue;
    const alternative = pairs.find((pair) => pair.mi === mi && pair.ci !== chosen.ci && !usedClusters.has(pair.ci) && pair.info.score <= chosen.info.score + 10);
    if (alternative) {
      ambiguous = true;
      warnings.push('Multiple graphic candidates are similarly close to the caption on page ' + matches[mi].page + '; selected the nearest rectangle.');
      break;
    }
  }
  return {
    pairs: matches.map((match, mi) => {
      const chosen = matchToCluster.get(mi);
      return { match, cluster: chosen ? clusters[chosen.ci] : null, ...(chosen ? { info: chosen.info } : {}) };
    }),
    ambiguous,
    warnings,
  };
}

function selectClusterForAnchor(
  clusters: GraphicCluster[],
  anchorRecords: SyncViewRecord[],
): { cluster: GraphicCluster | null; ambiguous: boolean; anchorMatch: boolean; anchorDistance: number; warnings: string[] } {
  if (!clusters.length) return { cluster: null, ambiguous: false, anchorMatch: false, anchorDistance: Infinity, warnings: [] };
  const scored = clusters
    .map((cluster) => ({ cluster, distance: anchorDistanceFor(cluster.rect, anchorRecords) }))
    .sort((a, b) => a.distance - b.distance || a.cluster.rect.y - b.cluster.rect.y);
  const best = scored[0];
  const anchorMatch = anchorRecords.length > 0 && best.distance <= 18;
  if (anchorMatch) {
    const alternative = scored[1];
    const ambiguous = Boolean(alternative && alternative.distance <= best.distance + 8);
    return {
      cluster: best.cluster,
      ambiguous,
      anchorMatch: true,
      anchorDistance: best.distance,
      warnings: ambiguous ? ['Multiple graphic candidates align with the SyncTeX anchor; selected the nearest rectangle.'] : [],
    };
  }
  if (!anchorRecords.length) {
    if (scored.length === 1) {
      return { cluster: best.cluster, ambiguous: false, anchorMatch: false, anchorDistance: Infinity, warnings: ['No SyncTeX anchor records for this float; the single graphic candidate on the page was used.'] };
    }
    return { cluster: null, ambiguous: true, anchorMatch: false, anchorDistance: Infinity, warnings: ['No caption and no SyncTeX image anchor; multiple graphic candidates on the page, so the figure is left unmapped instead of guessed.'] };
  }
  if (scored.length === 1) {
    return { cluster: best.cluster, ambiguous: false, anchorMatch: false, anchorDistance: best.distance, warnings: ['SyncTeX anchor does not align closely with the detected graphic; the single graphic candidate on the page was used.'] };
  }
  return { cluster: null, ambiguous: true, anchorMatch: false, anchorDistance: best.distance, warnings: ['No caption and the SyncTeX anchor does not align with a unique graphic; figure left unmapped instead of guessed.'] };
}

interface FloatMapContext {
  geometry: PdfGeometry;
  layout: PdfColumnLayout;
  hints: FloatHints;
  captionMatches: CaptionMatch[];
  pageCount: number;
}

function unmappedEntry(base: BaseFloatFields, warnings: string[], ambiguous: boolean, layout: PdfColumnLayout): MappedFloatGeometry {
  return finalizeEntry(
    base,
    { mapped: false, page: 0, pages: [], rect: emptyRect(), fragments: [], method: 'sync-only', score: 0.05, ambiguous, warnings },
    layout,
  );
}

function mapFigure(obj: ParsedFloatObject, ctx: FloatMapContext & { claimedGraphics: Set<string> }): MappedFloatGeometry {
  const { geometry, layout, hints, captionMatches, pageCount, claimedGraphics } = ctx;
  const base = baseFloatFields(obj);
  const warnings = sourceWarnings(obj);
  const syncPages = rankSyncPages(hints.pageVotes, pageCount);
  const syncPageSet = new Set(syncPages);
  const captionPlain = obj.caption?.plain?.trim() ?? '';
  const matches = captionPlain ? captionMatches : [];
  const duplicateCount = matches.length;
  const pagePick = pickCaptionPage(matches, syncPages);
  let ambiguous = false;
  let page = 0;
  let chosenMatch: CaptionMatch | null = null;
  let chosenCluster: GraphicCluster | null = null;
  let chosenInfo: ClusterScore | undefined;
  let samePageCaptionCount = 0;
  let matchedCaptionOrder = 0;
  const pageObjFor = (pageNumber: number): PdfPageGeometry => geometry.pages[pageNumber - 1];
  const unclaimedClusters = (pageNumber: number, scope: Scope): GraphicCluster[] => {
    const candidates = collectGraphicCandidates(pageObjFor(pageNumber), scope).filter((candidate) => !claimedGraphics.has(candidate.key));
    return buildGraphicClusters(candidates);
  };
  const claimCluster = (cluster: GraphicCluster): void => {
    for (const member of cluster.members) claimedGraphics.add(member.key);
  };

  if (pagePick) {
    page = pagePick.page;
    ambiguous = pagePick.ambiguous;
    warnings.push(...pagePick.warnings);
    if (syncPages.length > 0 && !syncPageSet.has(page)) {
      warnings.push('Caption matched on page ' + page + ' but SyncTeX anchor lines report page(s) ' + syncPages.join(', ') + '; the caption page is used.');
    }
    if (!syncPages.length) warnings.push('SyncTeX returned no page hints for this float; page derived from the PDF caption match.');
    const onPageMatches = matches.filter((match) => match.page === page);
    samePageCaptionCount = onPageMatches.length;
    const anchorRecords = [...hints.imageRecords, ...hints.envRecords, ...hints.labelRecords].filter((record) => record.page === page);
    const scope = onPageMatches.length === 1 ? scopeForRect(onPageMatches[0].rect, layout) : fullScope(layout);
    const clusters = unclaimedClusters(page, scope);
    let selection: { pairs: CaptionClusterPair[]; ambiguous: boolean; warnings: string[] } | null = null;
    if (clusters.length) {
      selection = selectClustersForCaptions(onPageMatches, clusters, anchorRecords);
      ambiguous = ambiguous || selection.ambiguous;
      warnings.push(...selection.warnings);
    }
    if (selection && selection.pairs.length) {
      // With duplicate caption text on the same page, pairs are listed per
      // caption occurrence; pick the best assigned caption<->graphic pair that
      // actually has a graphic (unclaimed) so each figure claims its own block.
      const withCluster = selection.pairs.filter((pair) => pair.cluster);
      const pool = withCluster.length ? withCluster : selection.pairs;
      const bestPair = [...pool].sort((a, b) => (a.info?.score ?? Number.POSITIVE_INFINITY) - (b.info?.score ?? Number.POSITIVE_INFINITY))[0];
      chosenMatch = bestPair.match;
      chosenCluster = bestPair.cluster;
      chosenInfo = bestPair.info;
    } else {
      chosenMatch = onPageMatches[0] ?? null;
      if (onPageMatches.length > 1) ambiguous = true;
    }
    if (chosenCluster) claimCluster(chosenCluster);
    if (chosenMatch) matchedCaptionOrder = Math.max(0, onPageMatches.indexOf(chosenMatch));
  } else {
    // No caption match: anchor image/form geometry to the SyncTeX page + anchor point.
    if (obj.caption && captionPlain) {
      warnings.push('Caption text was not found in the PDF text runs; figure geometry relies on the SyncTeX anchor and image/form rectangles.');
    } else {
      warnings.push('Float has no non-empty \\caption text; mapping relies on image/form geometry and SyncTeX page hints only.');
    }
    const candidatePages = syncPages.length ? syncPages : Array.from({ length: pageCount }, (_, index) => index + 1);
    for (const candidatePage of candidatePages) {
      if (!pageObjFor(candidatePage)) continue;
      const pageImageRecords = hints.imageRecords.filter((record) => record.page === candidatePage);
      const pageAnchorRecords = [...pageImageRecords, ...hints.envRecords, ...hints.labelRecords].filter((record) => record.page === candidatePage);
      const anchorX = pageImageRecords.length ? Math.max(...pageImageRecords.map((record) => record.x)) : pageAnchorRecords.length ? Math.max(...pageAnchorRecords.map((record) => record.x)) : undefined;
      const scope = base.sourceColumns === 'double' ? fullScope(layout) : scopeForAnchorX(anchorX, layout);
      const clusters = unclaimedClusters(candidatePage, scope);
      if (!clusters.length) continue;
      const selection = selectClusterForAnchor(clusters, pageImageRecords.length ? pageImageRecords : pageAnchorRecords);
      if (selection.warnings.length) warnings.push(...selection.warnings);
      if (!selection.cluster) {
        ambiguous = ambiguous || selection.ambiguous;
        continue;
      }
      page = candidatePage;
      chosenCluster = selection.cluster;
      chosenInfo = { score: 0, relation: 'above', anchorMatch: selection.anchorMatch, anchorDistance: selection.anchorDistance, gap: 0 };
      ambiguous = ambiguous || selection.ambiguous;
      claimCluster(selection.cluster);
      break;
    }
  }

  const syncAgrees = syncPages.length > 0 && syncPageSet.has(page);
  if (pagePick && syncPages.length > 0 && !syncAgrees) {
    warnings.push('Caption page ' + page + ' is not among the SyncTeX anchor pages (' + syncPages.join(', ') + ').');
  }

  // Unmapped: no caption match AND no graphic geometry.
  if (!chosenMatch && !chosenCluster) {
    if (!warnings.some((warning) => warning.includes('unmapped') || warning.includes('no caption') || warning.includes('No caption'))) {
      warnings.push('No caption text, image/form rectangle or SyncTeX anchor could be matched for this figure; marked unmapped instead of guessing.');
    }
    return unmappedEntry(base, warnings, ambiguous || duplicateCount > 1, layout);
  }

  const captionRect = chosenMatch ? chosenMatch.rect : undefined;
  const bodyRect = chosenCluster ? chosenCluster.rect : undefined;
  const fullRect = rectUnion([bodyRect, captionRect].filter((rect): rect is PdfRect => Boolean(rect)));
  const fragments: MappedFloatGeometry['fragments'] = [{ page, rect: fullRect, kind: 'full' }];

  let method: ObjectMappingMethod;
  let score: number;
  if (chosenMatch && chosenCluster) {
    method = chosenCluster.hasImage ? 'image+caption+sync' : 'form+caption+sync';
    const quality = captionQuality(chosenMatch);
    score = 0.45 + 0.27 * quality + 0.12;
    if (syncAgrees) score += 0.07;
    else if (syncPages.length > 0) score = Math.min(score - 0.15, 0.84);
    score += chosenInfo?.relation === 'above' ? 0.05 : 0.02;
    if (chosenInfo?.anchorMatch) score += 0.04;
    if (rectOverlapRatioX(chosenCluster.rect, chosenMatch.rect) >= 0.3) score += 0.03;
    if (duplicateCount > 1) score -= 0.16;
    if (ambiguous) score -= 0.08;
    if (duplicateCount > 1 || ambiguous) score = Math.min(score, 0.82);
    if (!syncAgrees && syncPages.length > 0) score = Math.min(score, 0.84);
  } else if (chosenMatch) {
    method = 'caption+sync';
    score = 0.45 + 0.27 * captionQuality(chosenMatch) - 0.12 + (syncAgrees ? 0.05 : 0);
    warnings.push('No image/form rectangle near the caption was matched on page ' + page + '; geometry covers the caption only.');
    if (duplicateCount > 1) score -= 0.16;
    if (ambiguous) score -= 0.08;
    score = Math.min(score, 0.66);
    if (!syncAgrees && syncPages.length > 0) score = Math.min(score, 0.6);
  } else {
    method = 'sync-only';
    score = 0.38 + (chosenInfo?.anchorMatch ? 0.12 : 0) + (chosenInfo ? 0.06 : 0) + (syncAgrees ? 0.04 : 0);
    warnings.push('Figure geometry was derived from the image/form rectangle and SyncTeX anchor without a caption match; confidence is limited.');
    if (ambiguous) score -= 0.12;
    score = Math.min(score, ambiguous ? 0.46 : 0.58);
  }
  if (duplicateCount > 1 && pagePick) {
    warnings.push('Caption text appears ' + duplicateCount + ' times in the PDF; this float was paired using SyncTeX page hints and vertical proximity.');
  }
  if (samePageCaptionCount > 1 && matchedCaptionOrder > 0) {
    // Identical captions on the same page can only be told apart by order /
    // elimination; later occurrences get low confidence even though their
    // own image/form rect was still paired by proximity.
    score = Math.min(score, 0.5);
    warnings.push('Multiple identical caption occurrences share page ' + page + '; this later occurrence was paired by vertical order/elimination, so confidence is low.');
  }
  if (obj.tabular?.complex) {
    warnings.push('Tabular uses constructs outside the lossless edit subset (' + obj.tabular.complexReasons.join('; ') + '); bounds are approximate.');
  }
  return finalizeEntry(
    base,
    {
      mapped: true,
      page,
      pages: [page],
      rect: fullRect,
      ...(bodyRect ? { bodyRect } : {}),
      ...(captionRect ? { captionRect } : {}),
      fragments,
      method,
      score,
      ambiguous,
      warnings,
    },
    layout,
  );
}

/* ------------------------------------------------------------------ */
/* Tables: SyncTeX row baselines + text cluster + rules                */
/* ------------------------------------------------------------------ */

function mapTable(obj: ParsedFloatObject, ctx: FloatMapContext): MappedFloatGeometry {
  const { geometry, layout, hints, captionMatches, pageCount } = ctx;
  const base = baseFloatFields(obj);
  const warnings = sourceWarnings(obj);
  const syncPages = rankSyncPages(hints.pageVotes, pageCount);
  const syncPageSet = new Set(syncPages);
  const captionPlain = obj.caption?.plain?.trim() ?? '';
  const matches = captionPlain ? captionMatches : [];
  const duplicateCount = matches.length;
  const pagePick = pickCaptionPage(matches, syncPages);
  let ambiguous = false;
  let page = 0;
  const rowBaselinesByPage = new Map<number, number[]>();
  for (const rowLine of hints.rowLines) {
    for (const record of rowLine.records) {
      if (record.page < 1 || record.page > pageCount) continue;
      const list = rowBaselinesByPage.get(record.page) ?? [];
      list.push(record.y);
      rowBaselinesByPage.set(record.page, list);
    }
  }
  const rowPages = rankSyncPages(hints.rowPageVotes, pageCount);
  if (pagePick) {
    page = pagePick.page;
    ambiguous = pagePick.ambiguous;
    warnings.push(...pagePick.warnings);
  } else {
    page = rowPages[0] ?? syncPages[0] ?? 0;
  }
  if (page < 1 || page > pageCount) {
    warnings.push('No caption match, SyncTeX row/float page hint or table rule could anchor this table to a PDF page; marked unmapped instead of guessing.');
    return unmappedEntry(base, warnings, ambiguous || duplicateCount > 1, layout);
  }
  const pageObj = geometry.pages[page - 1];
  const syncBaselinesAll = clusterNumbers(rowBaselinesByPage.get(page) ?? [], 2.2);
  const pageAnchorRecords = [...hints.envRecords, ...hints.captionRecords, ...hints.labelRecords, ...hints.tabularRecords].filter((record) => record.page === page);
  const onPageMatches = matches.filter((match) => match.page === page);
  let caption: CaptionMatch | null = null;
  if (onPageMatches.length === 1) {
    caption = onPageMatches[0];
  } else if (onPageMatches.length > 1) {
    const selection = selectCaptionOnPage(onPageMatches, syncBaselinesAll, pageAnchorRecords);
    caption = selection.match;
    ambiguous = ambiguous || selection.ambiguous;
    warnings.push(...selection.warnings);
  }
  if (caption && syncPages.length > 0 && !syncPageSet.has(page)) {
    warnings.push('Caption matched on page ' + page + ' but SyncTeX anchor lines report page(s) ' + syncPages.join(', ') + '; the caption page is used.');
  }
  if (caption && !syncPages.length) warnings.push('SyncTeX returned no page hints for this table; page derived from the PDF caption match.');

  const scope = caption ? scopeForRect(caption.rect, layout) : fullScope(layout);
  const captionItems = new Set<PdfTextItem>(caption?.items ?? []);
  const scopeItems = itemsInScope(pageObj.textItems, scope, { minHeight: 4.5, maxHeight: 22 }).filter((item) => !captionItems.has(item));

  let syncBaselines = syncBaselinesAll;
  if (caption) {
    const minY = caption.rect.y - 260;
    const maxY = rectBottom(caption.rect) + 260;
    syncBaselines = syncBaselines.filter((baseline) => baseline >= minY && baseline <= maxY);
  }
  let rows: PdfTextRow[] = buildRowsAtBaselines(scopeItems, syncBaselines, captionItems);
  let rowsSource: 'sync' | 'pdf-fallback' | 'none' = rows.length ? 'sync' : 'none';
  let rowCountMismatch = false;
  if (!rows.length && caption) {
    // PDF-only clustering is only safe when a caption anchors the table region;
    // captionless tables without SyncTeX row baselines are never guessed from
    // arbitrary page text (e.g., a section heading must not become a table).
    const fallback = rowsFromPdfFallback(scopeItems, caption, pageObj.rules);
    rows = fallback.rows;
    if (rows.length) {
      rowsSource = 'pdf-fallback';
      warnings.push('SyncTeX row baselines did not match table text runs; rows were approximated from PDF text clustering near the caption (' + rows.length + ' row(s)).');
    }
  }
  const expectedRows = obj.tabular?.rowCount ?? 0;
  if (rows.length && expectedRows > 0 && rows.length !== expectedRows && rows.length !== expectedRows + 1 && rows.length !== expectedRows - 1) {
    rowCountMismatch = true;
    warnings.push('Detected ' + rows.length + ' table row(s) but the POM tabular summary reports ' + expectedRows + '; row count verification is inconclusive.');
  }
  if (rows.length && expectedRows === 0) {
    rowCountMismatch = true;
    warnings.push('POM tabular summary reports 0 rows (complex or macro-generated table); detected ' + rows.length + ' row(s) without row-count cross-checking.');
  }
  if (!rows.length && expectedRows > 0) {
    warnings.push('No table row text could be matched (POM reports ' + expectedRows + ' row(s)); body bounds rely on rules or caption only.');
  }

  // Rules: bound the body when booktabs / \hline rules are present.
  let acceptedRules: PdfRuleRect[] = [];
  let bodyRect: PdfRect | undefined;
  let bodySource: 'rows+rules' | 'rows' | 'rules' | 'none' = 'none';
  if (rows.length) {
    let ruleScope = scope;
    if (!caption && layout.columns === 2) {
      const rowLeft = Math.min(...rows.map((row) => row.left));
      const rowRight = Math.max(...rows.map((row) => row.right));
      const col0 = layout.columnBounds[0];
      const col1 = layout.columnBounds[1] ?? { x: layout.textLeft + layout.columnWidth + layout.gutter, width: layout.columnWidth };
      if (rowRight <= col0.x + col0.width + 10) ruleScope = columnScope(layout, 0);
      else if (rowLeft >= col1.x - 10) ruleScope = columnScope(layout, 1);
    }
    acceptedRules = acceptedRulesForRows(pageObj.rules, ruleScope, rows);
    const rowRect = rectUnion(rows.map((row) => rectFromEdges(row.left, row.top, row.right, row.bottom)));
    if (acceptedRules.length) {
      bodyRect = rectUnion([rowRect, ...acceptedRules.map((rule) => rule.rect)]);
      bodySource = 'rows+rules';
    } else {
      bodyRect = rowRect;
      bodySource = 'rows';
    }
  } else if (caption) {
    const rulesOnly = selectRulesOnly(pageObj.rules, scope, caption);
    if (rulesOnly.length >= 2) {
      bodyRect = rectUnion(rulesOnly.map((rule) => rule.rect));
      bodySource = 'rules';
      acceptedRules = rulesOnly;
      warnings.push('Table rows could not be matched to PDF text runs; body bounds were derived from ' + rulesOnly.length + ' horizontal rule(s) near the caption.');
    }
  }

  if (!caption && !bodyRect) {
    warnings.push('Table has no caption text and no row text/rules could be matched in the PDF; marked unmapped instead of guessing.');
    return unmappedEntry(base, warnings, ambiguous || duplicateCount > 1, layout);
  }
  if (!caption && bodyRect) {
    warnings.push('Table has no non-empty \\caption text; geometry relies on SyncTeX row baselines, row text and rules only.');
  }
  if (caption && !bodyRect) {
    warnings.push('No table row text or horizontal rules were matched on page ' + page + '; geometry covers the caption only.');
  }
  if (obj.tabular?.complex) {
    warnings.push('Tabular uses constructs outside the lossless edit subset (' + obj.tabular.complexReasons.join('; ') + '); bounds are approximate.');
  }

  const captionRect = caption ? caption.rect : undefined;
  const fullRect = rectUnion([bodyRect, captionRect].filter((rect): rect is PdfRect => Boolean(rect)));
  const fragments: MappedFloatGeometry['fragments'] = [{ page, rect: fullRect, kind: 'full' }];
  const syncAgrees = syncPages.length > 0 && syncPageSet.has(page);
  let method: ObjectMappingMethod;
  let score: number;
  if (caption && bodyRect) {
    method = 'table+sync';
    const quality = captionQuality(caption);
    if (rowsSource === 'sync') {
      const ruleBonus = acceptedRules.length >= 2 ? 0.11 : acceptedRules.length ? 0.06 : 0;
      score = 0.44 + 0.24 * quality + (rows.length >= 2 ? 0.15 : 0.08) + ruleBonus + (syncAgrees ? 0.06 : syncPages.length > 0 ? -0.12 : 0) + (rowCountMismatch ? -0.05 : 0.03);
    } else if (rowsSource === 'pdf-fallback') {
      score = 0.44 + 0.24 * quality + 0.08 + (acceptedRules.length >= 2 ? 0.11 : 0) + (syncAgrees ? 0.06 : -0.06);
      score = Math.min(score, 0.74);
    } else {
      score = 0.44 + 0.24 * quality + 0.11 + 0.04 + (syncAgrees ? 0.05 : 0);
      score = Math.min(score, 0.74);
    }
    if (duplicateCount > 1) score -= 0.16;
    if (ambiguous) score -= 0.08;
    if (duplicateCount > 1 || ambiguous) score = Math.min(score, 0.82);
    if (!syncAgrees && syncPages.length > 0) score = Math.min(score, 0.84);
  } else if (caption) {
    method = 'caption+sync';
    score = 0.44 + 0.24 * captionQuality(caption) + (syncAgrees ? 0.05 : 0);
    if (duplicateCount > 1) score -= 0.16;
    if (ambiguous) score -= 0.08;
    score = Math.min(score, duplicateCount > 1 || ambiguous ? 0.6 : 0.64);
  } else {
    method = 'table+sync';
    if (rowsSource === 'sync') {
      score = 0.36 + 0.15 + (acceptedRules.length >= 2 ? 0.11 : 0) + (syncAgrees ? 0.04 : 0);
      score = Math.min(score, 0.6);
    } else if (rowsSource === 'pdf-fallback') {
      score = Math.min(0.48, 0.36 + 0.08 + (acceptedRules.length ? 0.08 : 0));
    } else {
      score = Math.min(0.5, 0.36 + 0.11 + 0.04);
    }
    if (ambiguous) score -= 0.1;
  }
  if (duplicateCount > 1 && pagePick) {
    warnings.push('Caption text appears ' + duplicateCount + ' times in the PDF; this table was paired using SyncTeX row/page hints.');
  }
  void bodySource;
  return finalizeEntry(
    base,
    {
      mapped: true,
      page,
      pages: [page],
      rect: fullRect,
      ...(bodyRect ? { bodyRect } : {}),
      ...(captionRect ? { captionRect } : {}),
      fragments,
      method,
      score,
      ambiguous,
      warnings,
    },
    layout,
  );
}

/* ================================================================== */
/* SyncTeX hint planning                                               */
/* ================================================================== */

interface FloatSourceEntry {
  file: string;
  line: number;
  role: 'begin' | 'end' | 'caption' | 'label' | 'image' | 'tabular' | 'row';
  weight: number;
  isRow: boolean;
}

function floatSourceEntries(obj: ParsedFloatObject, sourceFiles: { path: string; content: string }[]): FloatSourceEntry[] {
  const entries: FloatSourceEntry[] = [];
  const seen = new Set<string>();
  const add = (line: number, role: FloatSourceEntry['role'], weight: number, isRow = false): void => {
    const ln = Math.floor(Number(line));
    if (!Number.isFinite(ln) || ln < 1) return;
    const key = obj.file + '|' + ln + '|' + role;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({ file: obj.file, line: ln, role, weight, isRow });
  };
  add(obj.range.startLine, 'begin', 1);
  add(obj.range.endLine, 'end', 1);
  if (obj.caption) {
    add(obj.caption.range.startLine, 'caption', 3);
    add(obj.caption.range.endLine, 'caption', 2);
  }
  if (obj.label) add(obj.label.range.startLine, 'label', 2);
  if (obj.image) {
    add(obj.image.range.startLine, 'image', 3);
    add(obj.image.range.endLine, 'image', 2);
  }
  if (obj.tabular) {
    add(obj.tabular.envRange.startLine, 'tabular', 2);
    add(obj.tabular.envRange.endLine, 'tabular', 1);
    for (const line of detectRowLines(sourceFiles, obj.file, obj.tabular.envRange)) add(line, 'row', 2, true);
  }
  return entries;
}

interface FloatHints {
  pageVotes: Map<number, number>;
  rowPageVotes: Map<number, number>;
  rowLines: { line: number; records: SyncViewRecord[] }[];
  imageRecords: SyncViewRecord[];
  envRecords: SyncViewRecord[];
  captionRecords: SyncViewRecord[];
  tabularRecords: SyncViewRecord[];
  labelRecords: SyncViewRecord[];
}

function buildFloatHints(
  entries: FloatSourceEntry[],
  batch: Map<string, SyncViewRecord[]>,
  pageCount: number,
): FloatHints {
  const pageVotes = new Map<number, number>();
  const rowPageVotes = new Map<number, number>();
  const rowLines: { line: number; records: SyncViewRecord[] }[] = [];
  const imageRecords: SyncViewRecord[] = [];
  const envRecords: SyncViewRecord[] = [];
  const captionRecords: SyncViewRecord[] = [];
  const tabularRecords: SyncViewRecord[] = [];
  const labelRecords: SyncViewRecord[] = [];
  for (const entry of entries) {
    const records = (batch.get(lineKey(entry.file, entry.line)) ?? []).filter((record) => record.page >= 1 && record.page <= pageCount);
    for (const record of records) {
      pageVotes.set(record.page, (pageVotes.get(record.page) ?? 0) + entry.weight);
      if (entry.isRow) rowPageVotes.set(record.page, (rowPageVotes.get(record.page) ?? 0) + 1);
    }
    if (entry.role === 'row') {
      if (!rowLines.some((rowLine) => rowLine.line === entry.line)) rowLines.push({ line: entry.line, records });
    } else if (entry.role === 'image') imageRecords.push(...records);
    else if (entry.role === 'caption') captionRecords.push(...records);
    else if (entry.role === 'tabular') tabularRecords.push(...records);
    else if (entry.role === 'label') labelRecords.push(...records);
    else envRecords.push(...records);
  }
  return { pageVotes, rowPageVotes, rowLines, imageRecords, envRecords, captionRecords, tabularRecords, labelRecords };
}

/* ================================================================== */
/* Anchors                                                             */
/* ================================================================== */

interface AnchorDesc {
  id: string;
  kind: 'section' | 'subsection' | 'paragraph';
  file: string;
  line: number;
  title?: string;
  sectionId?: string;
}

const MAX_ANCHORS = 80;

function planAnchors(model: ReturnType<typeof parsePaperDocument>): AnchorDesc[] {
  const floatRanges = model.objects.map((obj) => ({ file: obj.file, start: obj.range.startLine, end: obj.range.endLine }));
  const descs: AnchorDesc[] = [];
  for (const section of model.sections) {
    descs.push({
      id: section.id,
      kind: section.level === 1 ? 'section' : 'subsection',
      file: section.file,
      line: section.range.startLine,
      title: section.title,
      sectionId: section.id,
    });
  }
  for (const paragraph of model.paragraphs) {
    // Paragraphs inside float environments are not document-flow anchors.
    if (floatRanges.some((range) => range.file === paragraph.file && paragraph.range.startLine >= range.start && paragraph.range.startLine <= range.end)) continue;
    descs.push({
      id: paragraph.id,
      kind: 'paragraph',
      file: paragraph.file,
      line: paragraph.startLine,
      ...(paragraph.sectionId ? { sectionId: paragraph.sectionId } : {}),
    });
  }
  return descs.slice(0, MAX_ANCHORS);
}

/* ================================================================== */
/* Public build + official lookup                                      */
/* ================================================================== */

export interface BuildDocumentObjectMapInput {
  projectId: string;
  jobId?: string;
  jobDir: string;
  workRoot: string;
  compileDir: string;
  mainFile: string;
  fingerprint: string;
  engine?: LatexEngine;
  sourceFiles: { path: string; content: string }[];
  dataDir?: string;
  synctexPdfName?: string;
}

/**
 * Build the real object-to-PDF map for a compiled PDF.
 *
 * Works for both official jobs and isolated trial candidates: the POM is
 * parsed from sourceFiles (the job's source snapshot), PDF geometry is
 * measured from the compiled PDF in compileDir/workRoot, and page/row/
 * anchor hints come from raw SyncTeX view calls on that build.
 * The map is cached as map.json in jobDir keyed by jobId + fingerprint.
 */
export async function buildDocumentObjectMap(input: BuildDocumentObjectMapInput): Promise<DocumentObjectMap> {
  const warnings: string[] = [];
  if (!input || typeof input.projectId !== 'string' || !input.projectId) throw new ApiError(400, 'invalid-project-id', 'projectId is required to build an object map.');
  const sourceFiles = Array.isArray(input.sourceFiles) ? input.sourceFiles : [];
  const model = parsePaperDocument({ projectId: input.projectId, mainFile: input.mainFile, fingerprint: input.fingerprint, files: sourceFiles });
  if (model.fingerprint !== input.fingerprint) model.fingerprint = input.fingerprint;
  const artifacts = resolveArtifacts({ jobDir: input.jobDir, compileDir: input.compileDir, mainFile: input.mainFile, synctexPdfName: input.synctexPdfName });
  const synctexExe = resolveExecutable('synctex');
  if (!synctexExe) {
    throw new SynctexUnavailableError('SyncTeX executable was not found on PATH; object mapping needs SyncTeX data.');
  }
  let pdfBytes: Buffer;
  try {
    pdfBytes = fs.readFileSync(artifacts.pdfAbs);
  } catch {
    throw new ApiError(404, 'pdf-not-found', 'PDF artifact could not be read for mapping.');
  }
  let geometry: PdfGeometry;
  try {
    geometry = await extractPdfGeometry(pdfBytes);
  } catch (error) {
    throw new ApiError(422, 'pdf-parse-failed', 'Could not extract PDF geometry for mapping: ' + (error instanceof Error ? error.message : String(error)));
  }
  const layout = geometry.layout;
  const pageCount = geometry.pageCount;

  // ---- Plan and run one batched SyncTeX pass for floats + anchors ----
  const requests = new Map<string, SyncViewRequest>();
  const fileArgFor = (file: string): { fileArg: string; fallbackFileArg: string } => {
    const abs = path.resolve(input.workRoot, ...file.split('/'));
    let relative = toPosixPath(path.relative(input.compileDir, abs));
    if (!relative) relative = path.basename(abs);
    return { fileArg: relative, fallbackFileArg: file };
  };
  const register = (file: string, line: number): void => {
    const ln = Math.floor(Number(line));
    if (!Number.isFinite(ln) || ln < 1) return;
    const key = lineKey(file, ln);
    if (requests.has(key)) return;
    const { fileArg, fallbackFileArg } = fileArgFor(file);
    requests.set(key, { key, line: ln, fileArg, fallbackFileArg });
  };
  const floatPlans = model.objects.map((obj) => ({ obj, entries: floatSourceEntries(obj, sourceFiles) }));
  for (const plan of floatPlans) for (const entry of plan.entries) register(entry.file, entry.line);
  const anchorDescs = planAnchors(model);
  for (const anchor of anchorDescs) register(anchor.file, anchor.line);
  let batch: Map<string, SyncViewRecord[]> = new Map();
  if (requests.size) {
    try {
      batch = await runSyncViewBatch([...requests.values()], {
        synctexExe,
        compileDir: input.compileDir,
        pdfName: artifacts.pdfArg,
        concurrency: 6,
        timeoutMs: 8000,
      });
    } catch {
      batch = new Map();
    }
  }
  let emptyLines = 0;
  for (const request of requests.values()) {
    if (!(batch.get(request.key)?.length)) emptyLines += 1;
  }
  if (requests.size > 0 && emptyLines === requests.size) {
    warnings.push('SyncTeX returned no layout records for any of the ' + requests.size + ' queried source lines; page hints and anchors are unavailable (PDF geometry was still measured).');
  } else if (emptyLines > 0) {
    warnings.push('SyncTeX returned no layout record for ' + emptyLines + ' of ' + requests.size + ' queried source lines; those anchors/page hints were skipped.');
  }

  // ---- Anchors: sections first, then paragraphs (float paragraphs skipped) ----
  const anchors: MappedAnchor[] = [];
  let skippedAnchors = 0;
  for (const desc of anchorDescs) {
    const records = (batch.get(lineKey(desc.file, desc.line)) ?? [])
      .filter((record) => record.page >= 1 && record.page <= pageCount)
      .sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
    if (!records.length) {
      skippedAnchors += 1;
      continue;
    }
    const chosen = records[0];
    anchors.push({
      id: desc.id,
      kind: desc.kind,
      file: desc.file,
      line: desc.line,
      ...(desc.title ? { title: desc.title } : {}),
      page: chosen.page,
      x: round2(chosen.x),
      y: round2(chosen.y),
      ...(desc.sectionId ? { sectionId: desc.sectionId } : {}),
    });
  }
  if (skippedAnchors > 0) warnings.push(skippedAnchors + ' of ' + anchorDescs.length + ' section/paragraph anchor line(s) had no SyncTeX match and were skipped.');

  // ---- Floats ----
  const claimedGraphics = new Set<string>();
  const objects: MappedFloatGeometry[] = [];
  for (const plan of floatPlans) {
    const hints = buildFloatHints(plan.entries, batch, pageCount);
    const captionPlain = plan.obj.caption?.plain?.trim() ?? '';
    const captionMatches = captionPlain ? findCaptionMatches(geometry, captionPlain) : [];
    const context: FloatMapContext = { geometry, layout, hints, captionMatches, pageCount };
    objects.push(
      plan.obj.type === 'table'
        ? mapTable(plan.obj, context)
        : mapFigure(plan.obj, { ...context, claimedGraphics }),
    );
  }

  const pomsWarnings = model.warnings.map((warning) => 'POM: ' + warning);
  if (pomsWarnings.length) warnings.push('Paper object model reported ' + pomsWarnings.length + ' warning(s); see model.warnings for source-level details.');
  const map: DocumentObjectMap = {
    projectId: input.projectId,
    jobId: input.jobId || path.basename(input.jobDir || '') || 'unknown',
    fingerprint: input.fingerprint,
    mainFile: input.mainFile,
    ...(input.engine ? { engine: input.engine } : {}),
    model,
    pageCount,
    pages: geometry.pageSizes,
    layout,
    objects,
    anchors,
    template: model.template,
    modelSummary: {
      objects: model.objects.length,
      sections: model.sections.length,
      paragraphs: model.paragraphs.length,
      template: model.template.name,
    },
    generatedAt: new Date().toISOString(),
    warnings: [...new Set([...warnings, ...pomsWarnings])],
  };
  if (input.jobDir && input.jobId) writeMapCache(input.jobDir, map);
  return map;
}

/**
 * Official map lookup for a compiled job.
 * - throws StaleBuildError when the job fingerprint no longer matches the
 *   current project source fingerprint (HTTP 409 stale-build);
 * - throws SynctexUnavailableError when the job has no usable SyncTeX data;
 * - reuses map.json in the job directory keyed by jobId + fingerprint (and
 *   invalidated when PDF/SyncTeX artifacts are newer than the cache).
 */
export async function getOfficialObjectMap(dataDir: string, projectId: string, jobId: string): Promise<DocumentObjectMap> {
  const meta = readJobMeta(dataDir, projectId, jobId);
  if (!meta) throw new ApiError(404, 'job-not-found', 'Compile job not found.');
  let jobDir: string;
  try {
    jobDir = getJobDir(dataDir, projectId, jobId);
  } catch {
    throw new ApiError(404, 'job-not-found', 'Compile job not found.');
  }
  if (meta.kind === 'candidate') {
    throw new ApiError(400, 'candidate-not-official', 'This job id belongs to a trial candidate, not an official build.');
  }
  const workRoot = path.resolve(jobDir, ...String(meta.workRel || 'work').split('/'));
  const compileDir = path.resolve(jobDir, ...String(meta.compileRel || 'work').split('/'));
  const projectFiles = listProjectFiles(dataDir, projectId, true);
  const currentFingerprint = computeProjectFingerprint(dataDir, projectId, { mainFile: meta.mainFile });
  // Jobs compiled by the V0.3 compiler record their source fingerprint in
  // job.json. Legacy jobs fall back to hashing the job's work copy restricted
  // to the project source paths (build outputs are ignored).
  const jobFingerprint = meta.fingerprint || computeWorkFingerprint(workRoot, meta.mainFile, projectFiles.map((file) => file.path));
  if (!jobFingerprint || jobFingerprint !== currentFingerprint) {
    throw new StaleBuildError(
      'The PDF build (' + jobId + ') is stale: source files changed after it was compiled. Recompile the project and request the object map again.',
      { jobFingerprint, currentFingerprint, jobId, projectId },
    );
  }
  const pdfAbs = getArtifactAbsolutePath(dataDir, projectId, jobId, 'pdf');
  if (!pdfAbs || !isFile(pdfAbs)) {
    throw new ApiError(404, 'pdf-not-found', 'PDF artifact not found for compile job ' + jobId + '.');
  }
  const synctexAbs = getArtifactAbsolutePath(dataDir, projectId, jobId, 'synctex');
  if (!meta.synctexRel || !synctexAbs || !isFile(synctexAbs)) {
    throw new SynctexUnavailableError('SyncTeX data is unavailable for job ' + jobId + '; compile with SyncTeX enabled before mapping.');
  }
  const cached = readMapCache(jobDir, { projectId, jobId, fingerprint: currentFingerprint, pdfAbs, synctexAbs });
  if (cached) return cached;
  const sourceFiles = projectFiles
    .filter((file) => typeof file.text === 'string')
    .map((file) => ({ path: file.path, content: file.text as string }));
  return buildDocumentObjectMap({
    projectId,
    jobId,
    jobDir,
    workRoot,
    compileDir,
    mainFile: meta.mainFile,
    fingerprint: currentFingerprint,
    engine: meta.engine,
    sourceFiles,
    dataDir,
    synctexPdfName: path.basename(pdfAbs),
  });
}
