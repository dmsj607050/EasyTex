import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  ApiErrorBody,
  AuthResponse,
  CompileArtifact,
  CompileLogLine,
  CompileRequest,
  CompileResult,
  CompileStreamEvent,
  ImportFileInput,
  ImportFilesResult,
  LatexEngine,
  ProjectFileEntry,
  SyncForwardRequest,
  SyncForwardResult,
  SyncReverseRequest,
  SyncReverseResult,
  WriteFileResult,
} from '../../shared/contracts';
import { fileKindFromPath, isTextKind, mimeFromPath } from '../../shared/fileTypes';
import {
  closeLocalService,
  createLocalService,
  listenLocalService,
  type LocalService,
} from '../../server/app';

/** Origin allowlisted by the test service (matches the dev web app). */
export const TEST_ORIGIN = 'http://127.0.0.1:5173';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** Absolute path to tests/fixtures/latex. */
export const FIXTURES_DIR = path.resolve(HERE, '..', 'fixtures', 'latex');

export interface TestServiceOptions {
  allowedOrigins?: string[];
  account?: { required?: boolean; apiBase?: string };
}

export interface TestService {
  service: LocalService;
  dataDir: string;
  baseUrl: string;
  port: number;
  token: string;
  origin: string;
  allowedOrigins: string[];
  auth: AuthResponse;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Start an isolated local LaTeX service on an ephemeral port with a temporary
 * data directory. The real .eastex data dir and the dev service ports are never touched.
 */
export async function startTestService(options: TestServiceOptions = {}): Promise<TestService> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eastex-v02-'));
  const allowedOrigins = options.allowedOrigins ?? [TEST_ORIGIN];
  const service = createLocalService({ dataDir, allowedOrigins, ...(options.account ? { account: options.account } : {}) });
  const port = await listenLocalService(service, 0);
  const baseUrl = 'http://127.0.0.1:' + port;
  const authRes = await fetch(baseUrl + '/api/auth', { method: 'POST', headers: { Origin: TEST_ORIGIN } });
  if (authRes.status !== 200) {
    const detail = await authRes.text().catch(() => '');
    await closeLocalService(service);
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    throw new Error('Test service auth failed with HTTP ' + authRes.status + ': ' + detail);
  }
  const auth = (await authRes.json()) as AuthResponse;
  return {
    service,
    dataDir,
    baseUrl,
    port,
    token: auth.token,
    origin: TEST_ORIGIN,
    allowedOrigins,
    auth,
  };
}

/** Stop the test service (cancelling any active jobs) and remove its temp data dir. */
export async function closeTestService(ts: TestService): Promise<void> {
  try {
    await closeLocalService(ts.service);
  } finally {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        fs.rmSync(ts.dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
        if (!fs.existsSync(ts.dataDir)) break;
      } catch {
        /* retry below */
      }
      await sleep(200);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Raw API fetch helpers                                               */
/* ------------------------------------------------------------------ */

export interface ApiOptions {
  method?: string;
  /** JSON request body. */
  body?: unknown;
  headers?: Record<string, string>;
  /** Origin header: undefined = default TEST_ORIGIN, null = omit, string = override. */
  origin?: string | null;
  /** Token header: undefined = default service token, null = omit, string = override. */
  token?: string | null;
}

/** Low-level fetch against the test service with optional auth overrides (for security tests). */
export async function api(ts: TestService, pathname: string, options: ApiOptions = {}): Promise<Response> {
  const headers: Record<string, string> = {};
  const origin = options.origin === undefined ? ts.origin : options.origin;
  if (origin !== null) headers.Origin = origin;
  const token = options.token === undefined ? ts.token : options.token;
  if (token !== null) headers['X-EasyTex-Token'] = token;
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  if (options.headers) Object.assign(headers, options.headers);
  return fetch(ts.baseUrl + pathname, {
    method: options.method ?? (body !== undefined ? 'POST' : 'GET'),
    headers,
    body,
  });
}

export interface JsonResponse<T> {
  status: number;
  body: T;
}

export async function apiJson<T>(ts: TestService, pathname: string, options: ApiOptions = {}): Promise<JsonResponse<T>> {
  const res = await api(ts, pathname, options);
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    throw new Error('Expected JSON from ' + pathname + ' (HTTP ' + res.status + ') but got: ' + text.slice(0, 300));
  }
  return { status: res.status, body: parsed as T };
}

export function errorCode(body: unknown): string | undefined {
  const maybe = body as Partial<ApiErrorBody> | null;
  return maybe?.error?.code;
}

export function errorMessage(body: unknown): string | undefined {
  const maybe = body as Partial<ApiErrorBody> | null;
  return maybe?.error?.message;
}

/* ------------------------------------------------------------------ */
/* Fixture loading                                                     */
/* ------------------------------------------------------------------ */

export interface FixtureEntry {
  /** Path relative to tests/fixtures/latex. */
  source: string;
  /** Destination path inside the project. */
  path: string;
}

export function readFixture(source: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, source), 'utf8');
}

export function readFixtureBytes(source: string): Buffer {
  return fs.readFileSync(path.join(FIXTURES_DIR, source));
}

/** 1-based line number of the first line containing the exact needle. */
export function lineContaining(source: string, needle: string): number {
  const lines = readFixture(source).split(/\r?\n/);
  const index = lines.findIndex((line) => line.includes(needle));
  if (index < 0) throw new Error('Fixture ' + source + ' does not contain ' + JSON.stringify(needle));
  return index + 1;
}

/** Build import payloads from fixture files; text vs binary is decided by the destination extension. */
export function fixtureInputs(entries: FixtureEntry[]): ImportFileInput[] {
  return entries.map(({ source, path: projectPath }) => {
    const abs = path.join(FIXTURES_DIR, source);
    if (isTextKind(fileKindFromPath(projectPath))) {
      return { path: projectPath, text: fs.readFileSync(abs, 'utf8') };
    }
    return {
      path: projectPath,
      base64: fs.readFileSync(abs).toString('base64'),
      mime: mimeFromPath(projectPath),
    };
  });
}

/* ------------------------------------------------------------------ */
/* Project filesystem helpers                                          */
/* ------------------------------------------------------------------ */

export async function importFiles(
  ts: TestService,
  projectId: string,
  files: ImportFileInput[],
): Promise<ImportFilesResult> {
  const res = await apiJson<ImportFilesResult>(ts, '/api/fs/projects/' + encodeURIComponent(projectId) + '/import', {
    method: 'POST',
    body: { files },
  });
  if (res.status !== 200) {
    throw new Error('Import into ' + projectId + ' failed with HTTP ' + res.status + ': ' + JSON.stringify(res.body));
  }
  return res.body;
}

export async function importFixtureProject(
  ts: TestService,
  projectId: string,
  entries: FixtureEntry[],
): Promise<ImportFilesResult> {
  const result = await importFiles(ts, projectId, fixtureInputs(entries));
  if (result.skipped.length > 0) {
    throw new Error('Unexpected skipped files importing ' + projectId + ': ' + JSON.stringify(result.skipped));
  }
  // Importing through the real API marks a project untrusted. Fixture projects in
  // this suite are synthetic trusted inputs (passing trust:'trusted'), so record
  // the server-side trust metadata explicitly. Tests for the untrusted path use
  // importFiles directly or reset trust via setProjectTrust.
  await setProjectTrust(ts, projectId, 'trusted', 'created');
  return result;
}

/** Server-authoritative trust metadata helper (V0.3). */
export async function setProjectTrust(
  ts: TestService,
  projectId: string,
  trust: 'trusted' | 'untrusted',
  origin?: 'seed' | 'created' | 'template' | 'imported',
): Promise<void> {
  const res = await apiJson(ts, '/api/fs/projects/' + encodeURIComponent(projectId) + '/trust', {
    method: 'POST',
    body: { trust, ...(origin ? { origin } : {}) },
  });
  if (res.status !== 200) throw new Error('setProjectTrust failed: HTTP ' + res.status + ' ' + JSON.stringify(res.body));
}

export async function listProjectFiles(
  ts: TestService,
  projectId: string,
  options: { text?: boolean } = {},
): Promise<ProjectFileEntry[]> {
  const query = options.text ? '?text=1' : '';
  const res = await apiJson<{ projectId: string; files: ProjectFileEntry[] }>(
    ts,
    '/api/fs/projects/' + encodeURIComponent(projectId) + '/files' + query,
  );
  if (res.status !== 200) throw new Error('listFiles failed: HTTP ' + res.status + ' ' + JSON.stringify(res.body));
  return res.body.files;
}

export async function writeProjectText(
  ts: TestService,
  projectId: string,
  projectPath: string,
  text: string,
): Promise<ProjectFileEntry> {
  const res = await apiJson<WriteFileResult>(ts, '/api/fs/projects/' + encodeURIComponent(projectId) + '/file', {
    method: 'PUT',
    body: { path: projectPath, text },
  });
  if (res.status !== 200) throw new Error('writeProjectText failed: HTTP ' + res.status + ' ' + JSON.stringify(res.body));
  return res.body.file;
}

export async function readProjectText(ts: TestService, projectId: string, projectPath: string): Promise<string> {
  const query = '?text=1&path=' + encodeURIComponent(projectPath);
  const res = await apiJson<{ path: string; text: string }>(
    ts,
    '/api/fs/projects/' + encodeURIComponent(projectId) + '/file' + query,
  );
  if (res.status !== 200) throw new Error('readProjectText failed: HTTP ' + res.status + ' ' + JSON.stringify(res.body));
  return res.body.text;
}

export async function deleteProject(ts: TestService, projectId: string): Promise<void> {
  const res = await api(ts, '/api/fs/projects/' + encodeURIComponent(projectId), { method: 'DELETE' });
  if (res.status !== 200) throw new Error('deleteProject failed: HTTP ' + res.status + ' ' + (await res.text()));
}

export async function fetchProjectZip(ts: TestService, projectId: string, name?: string): Promise<Buffer> {
  const query = name ? '?name=' + encodeURIComponent(name) : '';
  const res = await api(ts, '/api/fs/projects/' + encodeURIComponent(projectId) + '/export' + query);
  if (res.status !== 200) throw new Error('export failed: HTTP ' + res.status + ' ' + (await res.text()));
  return Buffer.from(await res.arrayBuffer());
}

/* ------------------------------------------------------------------ */
/* Artifact downloads                                                  */
/* ------------------------------------------------------------------ */

export async function downloadArtifact(ts: TestService, artifact: CompileArtifact): Promise<Buffer> {
  const res = await api(ts, artifact.pdfUrl);
  if (res.status !== 200) throw new Error('PDF artifact download failed: HTTP ' + res.status);
  return Buffer.from(await res.arrayBuffer());
}

export async function downloadLog(ts: TestService, artifact: CompileArtifact): Promise<string> {
  const res = await api(ts, artifact.logUrl);
  if (res.status !== 200) throw new Error('Log artifact download failed: HTTP ' + res.status);
  return res.text();
}

export function isPdfBuffer(buffer: Buffer): boolean {
  return buffer.length > 8 && buffer.subarray(0, 5).toString('ascii') === '%PDF-';
}

/* ------------------------------------------------------------------ */
/* SyncTeX helpers                                                     */
/* ------------------------------------------------------------------ */

export async function synctexForward(
  ts: TestService,
  request: SyncForwardRequest,
): Promise<{ status: number; body: SyncForwardResult }> {
  return apiJson<SyncForwardResult>(ts, '/api/synctex/forward', { method: 'POST', body: request });
}

export async function synctexReverse(
  ts: TestService,
  request: SyncReverseRequest,
): Promise<{ status: number; body: SyncReverseResult }> {
  return apiJson<SyncReverseResult>(ts, '/api/synctex/reverse', { method: 'POST', body: request });
}

/* ------------------------------------------------------------------ */
/* SSE compile client                                                  */
/* ------------------------------------------------------------------ */

export interface CompileJobEvent {
  type: 'job';
  jobId: string;
  projectId: string;
  engine: LatexEngine;
  mainFile: string;
  startedAt: string;
  cached: boolean;
}

export interface CompileStreamResult {
  job: CompileJobEvent;
  result: CompileResult;
  logs: CompileLogLine[];
  events: CompileStreamEvent[];
}

export interface CompileHandle {
  /** Resolves when the server emits the \`job\` event. */
  job: Promise<CompileJobEvent>;
  /** Resolves with the final CompileResult when the \`done\` event arrives. */
  done: Promise<CompileResult>;
  /** Live array of streamed log lines. */
  logs: CompileLogLine[];
  /** Live array of decoded events. */
  events: CompileStreamEvent[];
  /** Wait until a streamed log line matches the predicate (rejects on timeout or early done). */
  waitForLog(predicate: (line: CompileLogLine, index: number) => boolean, timeoutMs?: number): Promise<CompileLogLine>;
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

interface LogWaiter {
  predicate: (line: CompileLogLine, index: number) => boolean;
  resolve: (line: CompileLogLine) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

function parseSseBlock(block: string): CompileStreamEvent | null {
  let eventName = '';
  const dataLines: string[] = [];
  for (const rawLine of block.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (line.startsWith('event:')) eventName = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
  }
  if (!eventName || dataLines.length === 0) return null;
  const data = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
  if (eventName === 'job') {
    return {
      type: 'job',
      jobId: String(data.jobId),
      projectId: String(data.projectId),
      engine: data.engine as LatexEngine,
      mainFile: String(data.mainFile),
      startedAt: String(data.startedAt),
      cached: Boolean(data.cached),
    };
  }
  if (eventName === 'log') {
    return { type: 'log', line: data.line as CompileLogLine };
  }
  if (eventName === 'done') {
    return { type: 'done', result: data.result as CompileResult };
  }
  return null;
}

/**
 * Start a streaming compile and return handles for the job event, log lines and
 * final result. The SSE body is consumed in the background; callers can cancel
 * via POST /api/compile/projects/:id/cancel once the job event arrived.
 */
export function startCompile(ts: TestService, request: CompileRequest): CompileHandle {
  const jobDeferred = deferred<CompileJobEvent>();
  const doneDeferred = deferred<CompileResult>();
  const logs: CompileLogLine[] = [];
  const events: CompileStreamEvent[] = [];
  const waiters: LogWaiter[] = [];
  let streamFinished = false;

  const rejectWaiters = (error: Error): void => {
    for (const waiter of waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  };

  const fail = (error: Error): void => {
    if (streamFinished) return;
    streamFinished = true;
    rejectWaiters(error);
    jobDeferred.reject(error);
    doneDeferred.reject(error);
  };

  const handleEvent = (event: CompileStreamEvent): void => {
    events.push(event);
    if (event.type === 'job') {
      jobDeferred.resolve(event);
      return;
    }
    if (event.type === 'log') {
      const index = logs.push(event.line) - 1;
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const waiter = waiters[i];
        let matches = false;
        try {
          matches = waiter.predicate(event.line, index);
        } catch {
          matches = false;
        }
        if (matches) {
          waiters.splice(i, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(event.line);
        }
      }
      return;
    }
    if (event.type === 'done') {
      streamFinished = true;
      const early = new Error('Compile finished before the awaited log line was streamed.');
      rejectWaiters(early);
      doneDeferred.resolve(event.result);
    }
  };

  void (async () => {
    let response: Response;
    try {
      response = await fetch(ts.baseUrl + '/api/compile', {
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
      fail(new Error('Compile request failed: ' + (error instanceof Error ? error.message : String(error))));
      return;
    }
    if (!response.ok || !response.body) {
      const detail = await response.text().catch(() => '');
      fail(new Error('Compile request rejected with HTTP ' + response.status + ': ' + detail.slice(0, 500)));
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
          const event = parseSseBlock(block);
          if (event) handleEvent(event);
        }
      }
      const tail = buffer.trim();
      if (tail) {
        const event = parseSseBlock(tail);
        if (event) handleEvent(event);
      }
      if (!streamFinished) {
        fail(new Error('Compile SSE stream ended without a done event.'));
      }
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
    }
  })();

  return {
    job: jobDeferred.promise,
    done: doneDeferred.promise,
    logs,
    events,
    waitForLog(predicate, timeoutMs = 30_000) {
      const existing = logs.findIndex((line, index) => {
        try {
          return predicate(line, index);
        } catch {
          return false;
        }
      });
      if (existing >= 0) return Promise.resolve(logs[existing]);
      if (streamFinished) return Promise.reject(new Error('Compile already finished; log line not found.'));
      return new Promise<CompileLogLine>((resolve, reject) => {
        const waiter: LogWaiter = {
          predicate,
          resolve,
          reject,
          timer: setTimeout(() => {
            const index = waiters.indexOf(waiter);
            if (index >= 0) waiters.splice(index, 1);
            reject(new Error('Timed out after ' + timeoutMs + 'ms waiting for a compile log line. Last log: ' + (logs[logs.length - 1]?.text ?? '<none>')));
          }, timeoutMs),
        };
        waiters.push(waiter);
      });
    },
  };
}

/** Run a compile to completion and return the job event, final result, logs and raw events. */
export async function compile(ts: TestService, request: CompileRequest): Promise<CompileStreamResult> {
  const handle = startCompile(ts, request);
  const [job, result] = await Promise.all([handle.job, handle.done]);
  return { job, result, logs: handle.logs, events: handle.events };
}

/* ------------------------------------------------------------------ */
/* Misc utilities                                                      */
/* ------------------------------------------------------------------ */

/** Recursively list regular files below root (returns absolute paths). */
export function listFilesRecursive(root: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(root)) return out;
  const stack = [root];
  while (stack.length) {
    const current = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(abs);
      else if (entry.isFile()) out.push(abs);
    }
  }
  return out;
}
