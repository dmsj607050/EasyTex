/**
 * Helpers for the V0.3 visual-layout real-LaTeX integration suite.
 *
 * Everything here talks to the isolated test service (tests/helpers/localService.ts);
 * no mocks or synthetic geometry are used. The helpers only add convenience around
 * the visual API (map/trial/apply/undo/redo), fixture loading, source-patch
 * application and PDF image-paint inspection.
 */
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { CompileLatestResponse, CompileLogLine, ImportFilesResult } from '../../shared/contracts';
import type {
  ApplyPatchesRequest,
  ApplyPatchesResponse,
  DocumentObjectMap,
  LayoutAnchorRef,
  LayoutIntent,
  MappedFloatGeometry,
  SourcePatch,
  TrialRequest,
  TrialResult,
  TrialStreamEvent,
  UndoRedoResponse,
} from '../../shared/visualContracts';
import { buildLayoutPatches, type BuildLayoutPatchesResult } from '../../shared/layoutPatches';
import { parseSourceTable, type SourceTableModel } from '../../shared/latexTables';
import * as svc from './localService';

/* ------------------------------------------------------------------ */
/* Fixture import                                                      */
/* ------------------------------------------------------------------ */

export interface VisualFixtureOptions {
  /** Import assets/figure.png as figures/figure.png (default true). */
  withFigure?: boolean;
  /** Import visual/<dir>/eastex-template.md as eastex-template.md. */
  withTemplate?: boolean;
  extra?: svc.FixtureEntry[];
}

/** Import a visual fixture directory into a fresh project; the project is marked trusted. */
export async function importVisualFixture(
  ts: svc.TestService,
  projectId: string,
  dir: string,
  options: VisualFixtureOptions = {},
): Promise<ImportFilesResult> {
  const entries: svc.FixtureEntry[] = [{ source: 'visual/' + dir + '/main.tex', path: 'main.tex' }];
  if (options.withFigure !== false) entries.push({ source: 'assets/figure.png', path: 'figures/figure.png' });
  if (options.withTemplate) entries.push({ source: 'visual/' + dir + '/eastex-template.md', path: 'eastex-template.md' });
  if (options.extra) entries.push(...options.extra);
  return svc.importFixtureProject(ts, projectId, entries);
}

/* ------------------------------------------------------------------ */
/* Map / object helpers                                                */
/* ------------------------------------------------------------------ */

export async function getVisualMap(
  ts: svc.TestService,
  projectId: string,
  jobId?: string,
): Promise<svc.JsonResponse<DocumentObjectMap>> {
  const query = jobId ? '?jobId=' + encodeURIComponent(jobId) : '';
  return svc.apiJson<DocumentObjectMap>(ts, '/api/visual/projects/' + encodeURIComponent(projectId) + '/map' + query);
}

export function findObject(map: DocumentObjectMap, labelOrId: string): MappedFloatGeometry {
  const found = map.objects.find((object) => object.label === labelOrId || object.objectId === labelOrId);
  if (!found) {
    throw new Error(
      'Object ' + JSON.stringify(labelOrId) + ' not found in map. Available: ' +
        map.objects.map((object) => (object.label ?? object.objectId) + ' (' + object.objectId + ')').join(', '),
    );
  }
  return found;
}

export function textWidth(map: DocumentObjectMap): number {
  return map.layout.textRight - map.layout.textLeft;
}

export function textHeight(map: DocumentObjectMap): number {
  return map.layout.textBottom - map.layout.textTop;
}

export async function loadProjectTextFiles(ts: svc.TestService, projectId: string): Promise<{ path: string; content: string }[]> {
  const files = await svc.listProjectFiles(ts, projectId, { text: true });
  return files.filter((file) => typeof file.text === 'string').map((file) => ({ path: file.path, content: file.text as string }));
}

/* ------------------------------------------------------------------ */
/* Intent + patch planning                                             */
/* ------------------------------------------------------------------ */

export function makeIntent(
  map: DocumentObjectMap,
  object: Pick<MappedFloatGeometry, 'objectId' | 'type'>,
  overrides: Partial<LayoutIntent> = {},
): LayoutIntent {
  return {
    projectId: map.projectId,
    objectId: object.objectId,
    objectType: object.type,
    baseJobId: map.jobId,
    baseFingerprint: map.fingerprint,
    target: { kind: 'keep' },
    layout: 'preserve',
    placement: null,
    widthExpression: null,
    caption: null,
    centering: null,
    reason: 'visual-layout integration test',
    ...overrides,
  };
}

export function anchorRef(anchor: { kind: string; id: string; file: string; line: number }, position: 'before' | 'after'): LayoutAnchorRef {
  return { kind: anchor.kind as LayoutAnchorRef['kind'], id: anchor.id, file: anchor.file, line: anchor.line, position };
}

export function planLayout(
  map: DocumentObjectMap,
  files: { path: string; content: string }[],
  intent: LayoutIntent,
): BuildLayoutPatchesResult {
  return buildLayoutPatches({ model: map.model, files, objectId: intent.objectId, intent });
}

/** Apply source patches to a base text locally (same semantics as the server). */
export function applyPatchesToText(base: string, patches: SourcePatch[]): string {
  const sorted = [...patches].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = base;
  for (const patch of sorted) {
    out = out.slice(0, patch.start) + patch.newText + out.slice(patch.end);
  }
  return out;
}

/** Verify patch invariants: file, exact originalText slice, ascending, non-overlapping. */
export function assertPatchInvariants(
  files: { path: string; content: string }[],
  patches: SourcePatch[],
): void {
  const byPath = new Map(files.map((file) => [file.path, file.content]));
  const lastEnd = new Map<string, number>();
  for (const patch of patches) {
    const source = byPath.get(patch.file);
    if (source === undefined) throw new Error('Patch targets unknown file ' + patch.file);
    if (patch.start < 0 || patch.end < patch.start || patch.end > source.length) {
      throw new Error('Patch range out of bounds for ' + patch.file + ' [' + patch.start + ',' + patch.end + ')');
    }
    if (source.slice(patch.start, patch.end) !== patch.originalText) {
      throw new Error('Patch originalText mismatch for ' + patch.file + ' @' + patch.start);
    }
    const previousEnd = lastEnd.get(patch.file) ?? 0;
    if (patch.start < previousEnd) throw new Error('Overlapping patches detected in ' + patch.file);
    lastEnd.set(patch.file, patch.end);
  }
}

/** Parse a source-backed table from the real map + current source content. */
export function tableModelFor(
  map: DocumentObjectMap,
  object: MappedFloatGeometry,
  content: string,
): SourceTableModel {
  const model = parseSourceTable({
    projectId: map.projectId,
    file: object.sourceFile,
    content,
    object,
  });
  if (!model) throw new Error('parseSourceTable returned null for ' + object.objectId);
  return model;
}

/* ------------------------------------------------------------------ */
/* Trial SSE client                                                    */
/* ------------------------------------------------------------------ */

export interface TrialCandidateEvent {
  candidateId: string;
  projectId: string;
}

export interface TrialStreamResult {
  candidateId: string;
  trial: TrialResult;
  events: TrialStreamEvent[];
  logs: CompileLogLine[];
}

export interface TrialHandle {
  /** Resolves when the server emits the candidate event (candidateId is available). */
  candidate: Promise<TrialCandidateEvent>;
  /** Resolves with the final TrialResult when the done event arrives. */
  done: Promise<TrialResult>;
  events: TrialStreamEvent[];
  logs: CompileLogLine[];
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function parseTrialBlock(block: string): TrialStreamEvent | null {
  let eventName = '';
  const dataLines: string[] = [];
  for (const rawLine of block.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (line.startsWith('event:')) eventName = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
  }
  if (!eventName || dataLines.length === 0) return null;
  const data = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
  if (eventName === 'candidate') {
    return { type: 'candidate', candidateId: String(data.candidateId), projectId: String(data.projectId) };
  }
  if (eventName === 'log') return { type: 'log', line: data.line as CompileLogLine };
  if (eventName === 'done') return { type: 'done', trial: data.trial as TrialResult };
  return null;
}

/**
 * Start a trial compile (SSE /api/visual/trial). Rejects with the HTTP status and
 * JSON error body when the trial is rejected before streaming (e.g. 409 stale-base,
 * 400 template-violation).
 */
export function startTrial(ts: svc.TestService, request: TrialRequest): TrialHandle {
  const candidateDeferred = deferred<TrialCandidateEvent>();
  const doneDeferred = deferred<TrialResult>();
  const events: TrialStreamEvent[] = [];
  const logs: CompileLogLine[] = [];
  let streamFinished = false;

  const fail = (error: Error): void => {
    if (streamFinished) return;
    streamFinished = true;
    candidateDeferred.reject(error);
    doneDeferred.reject(error);
  };

  const handleEvent = (event: TrialStreamEvent): void => {
    events.push(event);
    if (event.type === 'candidate') {
      candidateDeferred.resolve({ candidateId: event.candidateId, projectId: event.projectId });
    } else if (event.type === 'log') {
      logs.push(event.line);
    } else if (event.type === 'done') {
      streamFinished = true;
      doneDeferred.resolve(event.trial);
    }
  };

  void (async () => {
    let response: Response;
    try {
      response = await fetch(ts.baseUrl + '/api/visual/trial', {
        method: 'POST',
        headers: {
          Origin: ts.origin,
          'X-EasyTex-Token': ts.token,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify(request),
      });
    } catch (error) {
      fail(new Error('Trial request failed: ' + (error instanceof Error ? error.message : String(error))));
      return;
    }
    const contentType = response.headers.get('content-type') ?? '';
    if (!response.ok || !contentType.includes('text/event-stream') || !response.body) {
      const detail = await response.text().catch(() => '');
      const error = new Error('Trial rejected with HTTP ' + response.status + ': ' + detail.slice(0, 600)) as Error & {
        status?: number;
        detail?: string;
      };
      error.status = response.status;
      error.detail = detail;
      fail(error);
      return;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf('\n\n');
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf('\n\n');
          if (!block.trim()) continue;
          const event = parseTrialBlock(block);
          if (event) handleEvent(event);
        }
      }
      const tail = buffer.trim();
      if (tail) {
        const event = parseTrialBlock(tail);
        if (event) handleEvent(event);
      }
      if (!streamFinished) fail(new Error('Trial SSE stream ended without a done event.'));
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
    }
  })();

  return { candidate: candidateDeferred.promise, done: doneDeferred.promise, events, logs };
}

/** Run a trial compile to completion. */
export async function runTrial(ts: svc.TestService, request: TrialRequest): Promise<TrialStreamResult> {
  const handle = startTrial(ts, request);
  const [candidate, trial] = await Promise.all([handle.candidate, handle.done]);
  return { candidateId: candidate.candidateId, trial, events: handle.events, logs: handle.logs };
}

export async function cancelTrial(
  ts: svc.TestService,
  projectId: string,
  candidateId: string,
): Promise<svc.JsonResponse<{ cancelled: boolean }>> {
  return svc.apiJson<{ cancelled: boolean }>(ts, '/api/visual/cancel', {
    method: 'POST',
    body: { projectId, candidateId },
  });
}

/* ------------------------------------------------------------------ */
/* Apply / undo / redo / latest                                        */
/* ------------------------------------------------------------------ */

export async function applyPatches(
  ts: svc.TestService,
  request: ApplyPatchesRequest,
): Promise<svc.JsonResponse<ApplyPatchesResponse>> {
  return svc.apiJson<ApplyPatchesResponse>(ts, '/api/visual/apply', { method: 'POST', body: request });
}

export async function undoVisual(
  ts: svc.TestService,
  projectId: string,
  mainFile = 'main.tex',
): Promise<svc.JsonResponse<UndoRedoResponse>> {
  return svc.apiJson<UndoRedoResponse>(ts, '/api/visual/undo', { method: 'POST', body: { projectId, mainFile } });
}

export async function redoVisual(
  ts: svc.TestService,
  projectId: string,
  mainFile = 'main.tex',
): Promise<svc.JsonResponse<UndoRedoResponse>> {
  return svc.apiJson<UndoRedoResponse>(ts, '/api/visual/redo', { method: 'POST', body: { projectId, mainFile } });
}

export async function getLatest(ts: svc.TestService, projectId: string): Promise<CompileLatestResponse> {
  const res = await svc.apiJson<CompileLatestResponse>(ts, '/api/compile/projects/' + encodeURIComponent(projectId) + '/latest');
  if (res.status !== 200) throw new Error('latest failed: HTTP ' + res.status + ' ' + JSON.stringify(res.body));
  return res.body;
}

/* ------------------------------------------------------------------ */
/* Candidate / official PDF downloads                                  */
/* ------------------------------------------------------------------ */

export async function downloadUrl(ts: svc.TestService, url: string): Promise<Buffer> {
  const res = await svc.api(ts, url);
  if (res.status !== 200) throw new Error('Download failed for ' + url + ': HTTP ' + res.status);
  return Buffer.from(await res.arrayBuffer());
}

export async function fetchLatestPdf(ts: svc.TestService, projectId: string): Promise<Buffer> {
  const latest = await getLatest(ts, projectId);
  if (!latest.available || !latest.result?.pdf) throw new Error('No official PDF available for ' + projectId);
  return downloadUrl(ts, latest.result.pdf.pdfUrl);
}

/* ------------------------------------------------------------------ */
/* Real PDF image paints                                               */
/* ------------------------------------------------------------------ */

export interface PdfImagePaint {
  page: number;
  naturalWidth: number;
  naturalHeight: number;
}

/** Enumerate image XObject paints in a real PDF using PDF.js operator lists. */
export async function pdfImagePaints(input: Uint8Array | Buffer): Promise<PdfImagePaint[]> {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    disableFontFace: true,
    verbosity: 0,
  });
  const doc = await loadingTask.promise;
  try {
    const paints: PdfImagePaint[] = [];
    const imageOps = new Set<number>([pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject]);
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const ops = await page.getOperatorList();
      for (let i = 0; i < ops.fnArray.length; i += 1) {
        if (!imageOps.has(ops.fnArray[i])) continue;
        const args = (ops.argsArray[i] ?? []) as unknown[];
        paints.push({ page: pageNumber, naturalWidth: Number(args[1] ?? 0), naturalHeight: Number(args[2] ?? 0) });
      }
    }
    return paints;
  } finally {
    await loadingTask.destroy();
  }
}

/** Verify a PDF buffer has a real header and the expected byte length when given. */
export function isPdf(buffer: Buffer): boolean {
  return buffer.length > 1000 && buffer.subarray(0, 5).toString('ascii') === '%PDF-';
}