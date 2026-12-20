import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import type {
  ApiErrorBody,
  AuthResponse,
  CompileRequest,
  ImportFilesRequest,
  RenameFileRequest,
  SyncForwardRequest,
  SyncReverseRequest,
  WriteFileRequest,
} from '../shared/contracts';
import { applyCors, checkAllowedOrigin, checkAuthorizedRequest, createAuthContext, type AuthContext } from './auth';
import { CompilerService } from './compiler';
import {
  DEFAULT_ALLOWED_ORIGINS,
  MAX_REQUEST_BODY_BYTES,
  SERVICE_NAME,
  SERVICE_PROTOCOL,
  SERVICE_VERSION,
  resolveAllowedOrigins,
  resolveDataDir,
} from './config';
import { detectLatexEnvironment } from './environment';
import {
  artifactUrls,
  getArtifactAbsolutePath,
  readJobMeta,
} from './jobStore';
import {
  ApiError,
  assertProjectId,
  resolveProjectFilePath,
} from './paths';
import {
  deleteProjectDir,
  deleteProjectFile,
  ensureProjectDir,
  exportProjectZip,
  importProjectFiles,
  listProjectFiles,
  readProjectFileBuffer,
  renameProjectFile,
  writeProjectFile,
} from './projectFiles';
import { synctexForward, synctexReverse } from './synctex';
import type { ApplyPatchesRequest, TrialRequest, TrialStreamEvent } from '../shared/visualContracts';
import {
  applyVisualPatches,
  beginTrial,
  failedTrialResult,
  finishTrial,
  getVisualObjectMap,
  prepareTrial,
  redoVisualTransaction,
  undoVisualTransaction,
} from './visualService';
import { candidateDir, cleanProjectVisualData } from './visualStore';
import {
  deleteProjectMeta,
  getProjectMetaOrDefault,
  markProjectImported,
  normalizeOrigin,
  normalizeTrust,
  setProjectMeta,
} from './projectMeta';
import { createAiRouteServices, cleanAiProjectData } from './ai/wiring';
import type { AiRouteServices } from './ai/facade';
import { handleAiRoute } from './ai/routes';
import { createAccountProxy } from './account/localRoutes';
import { ACCOUNT_DEFAULT_API_BASE } from '../shared/accountContracts';
import { COLLAB_DEFAULT_API_BASE, handleCollabLocalCompile } from './collabLocal';
import { AcademicDataService } from './academic/service';
import { normalizeConferenceDetail } from './academic/ccfddlProvider';

export interface RuntimeInfo {
  port: number;
  allowedOrigins: string[];
}

export interface LocalServiceOptions {
  dataDir?: string;
  allowedOrigins?: string[];
  port?: number;
  /**
   * Account system (V0.5): the packaged desktop app requires a signed-in
   * account; local browser/dev runs keep it disabled by default. Env fallbacks:
   * EASYTEX_REQUIRE_LOGIN=1 and EASYTEX_ACCOUNT_API_BASE override these values.
   */
  account?: {
    required?: boolean;
    apiBase?: string;
  };
  /** Collaboration service base URL (default https://nucrobot.online/eastex-collab). */
  collab?: {
    apiBase?: string;
  };
}

function envFlagEnabled(name: string): boolean {
  return ['1', 'true', 'yes', 'on'].includes(String(process.env[name] || '').trim().toLowerCase());
}

export interface LocalService {
  server: http.Server;
  auth: AuthContext;
  compiler: CompilerService;
  runtime: RuntimeInfo;
  dataDir: string;
  getPort: () => number;
  close: () => Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(payload));
  res.end(payload);
}

function sendError(res: ServerResponse, error: unknown): void {
  if (res.headersSent) {
    try {
      res.end();
    } catch {
      /* ignore */
    }
    return;
  }
  if (error instanceof ApiError) {
    const body: ApiErrorBody = { error: { code: error.code, message: error.message, ...(error.details !== undefined ? { details: error.details } : {}) } };
    sendJson(res, error.status, body);
    return;
  }
  console.error('[EasyTex local service] unexpected error:', error);
  const message = error instanceof Error ? error.message : 'Unexpected error';
  sendJson(res, 500, { error: { code: 'internal-error', message } } satisfies ApiErrorBody);
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let failed = false;
    req.on('data', (chunk: Buffer) => {
      if (failed) return;
      total += chunk.length;
      if (total > maxBytes) {
        failed = true;
        reject(new ApiError(413, 'payload-too-large', 'Request body exceeds the ' + Math.round(maxBytes / (1024 * 1024)) + ' MiB limit.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!failed) resolve(Buffer.concat(chunks));
    });
    req.on('error', (error) => {
      if (!failed) reject(error);
    });
  });
}

async function readJson<T>(req: IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<T> {
  const buffer = await readBody(req, maxBytes);
  if (!buffer.length) throw new ApiError(400, 'empty-body', 'Request body is required.');
  try {
    return JSON.parse(buffer.toString('utf8')) as T;
  } catch {
    throw new ApiError(400, 'invalid-json', 'Request body is not valid JSON.');
  }
}

function sendBytes(
  req: IncomingMessage,
  res: ServerResponse,
  buffer: Buffer,
  contentType: string,
  options?: { filename?: string; disposition?: 'inline' | 'attachment'; cache?: boolean },
): void {
  const total = buffer.length;
  const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Disposition', (options?.disposition ?? 'inline') + '; filename="' + (options?.filename ?? 'file.bin').replace(/["\r\n]/g, '_') + '"');
  res.setHeader('Cache-Control', options?.cache ? 'private, max-age=0, must-revalidate' : 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (match) {
      let start = match[1] ? Number(match[1]) : 0;
      let end = match[2] ? Number(match[2]) : total - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start < 0 || start >= total) {
        res.statusCode = 416;
        res.setHeader('Content-Range', 'bytes */' + total);
        res.end();
        return;
      }
      start = Math.max(0, start);
      end = Math.min(total - 1, end);
      const chunk = buffer.subarray(start, end + 1);
      res.statusCode = 206;
      res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + total);
      res.setHeader('Content-Length', chunk.length);
      res.end(chunk);
      return;
    }
  }
  res.statusCode = 200;
  res.setHeader('Content-Length', total);
  res.end(buffer);
}

function normalizeRoutePath(rawUrl: string): { pathname: string; url: URL } {
  const url = new URL(rawUrl, 'http://127.0.0.1');
  return { pathname: url.pathname, url };
}

export function createLocalService(options: LocalServiceOptions = {}): LocalService {
  const dataDir = resolveDataDir(options.dataDir);
  const allowedOrigins = resolveAllowedOrigins(options.allowedOrigins ?? (options.dataDir ? DEFAULT_ALLOWED_ORIGINS : undefined));
  fs.mkdirSync(path.join(dataDir, 'projects'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'builds'), { recursive: true });
  const runtime: RuntimeInfo = { port: options.port ?? 4317, allowedOrigins };
  const auth = createAuthContext(allowedOrigins);
  const compiler = new CompilerService({ dataDir, serviceMeta: runtime });
  const academic = new AcademicDataService(dataDir);
  const accountRequired = options.account?.required ?? envFlagEnabled('EASYTEX_REQUIRE_LOGIN');
  const accountApiBase = String(options.account?.apiBase || process.env.EASYTEX_ACCOUNT_API_BASE || ACCOUNT_DEFAULT_API_BASE).trim();
  const accountProxy = createAccountProxy({ dataDir, required: accountRequired, apiBase: accountApiBase });
  const collabApiBase = String(options.collab?.apiBase || process.env.EASYTEX_COLLAB_API_BASE || COLLAB_DEFAULT_API_BASE).trim().replace(/\/+$/, '');
  let aiServices: AiRouteServices | null = null;
  const getAiServices = (): AiRouteServices => {
    if (!aiServices) aiServices = createAiRouteServices(dataDir, compiler);
    return aiServices;
  };
  const service: LocalService = {
    server: null as unknown as http.Server,
    auth,
    compiler,
    runtime,
    dataDir,
    getPort: () => runtime.port,
    close: async () => {
      await compiler.cancelAll();
    },
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = (req.method || 'GET').toUpperCase();
    const { pathname, url } = normalizeRoutePath(req.url || '/');
    applyCors(req, res, auth);
    if (method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }
    if (!pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: { code: 'not-found', message: 'Not found' } });
      return;
    }

    // Public auth endpoint (still requires an allowlisted local web origin).
    if (pathname === '/api/auth' && method === 'POST') {
      const check = checkAllowedOrigin(req, auth);
      if (!check.ok) {
        sendJson(res, check.status ?? 403, { error: { code: check.code ?? 'forbidden', message: check.message ?? 'Forbidden' } });
        return;
      }
      const body: AuthResponse = {
        token: auth.token,
        expiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
        service: { name: SERVICE_NAME, version: SERVICE_VERSION, protocol: SERVICE_PROTOCOL, port: runtime.port },
      };
      sendJson(res, 200, body);
      return;
    }

    // Everything else requires the per-session bearer token.
    const authorized = checkAuthorizedRequest(req, auth);
    if (!authorized.ok) {
      sendJson(res, authorized.status ?? 401, { error: { code: authorized.code ?? 'unauthorized', message: authorized.message ?? 'Unauthorized' } });
      return;
    }

    try {
      // ---- account system (V0.5): register/login/session via remote service ----
      if (pathname.startsWith('/api/account/')) {
        const handled = await accountProxy.handle(req, res, pathname, method);
        if (handled) return;
      }

      // ---- collaboration bridge (V0.6): token handoff + trusted local snapshot compile ----
      if (pathname === '/api/collab/session' && method === 'GET') {
        const token = accountRequired ? accountProxy.sessionToken : null;
        if (!token) {
          sendJson(res, 200, { available: false, apiBase: collabApiBase, reason: accountRequired ? 'account-required' : 'login-gate-disabled' });
        } else {
          sendJson(res, 200, { available: true, apiBase: collabApiBase, token });
        }
        return;
      }
      if (pathname === '/api/collab/local-compile' && method === 'POST') {
        await handleCollabLocalCompile(req, res);
        return;
      }

      // ---- academic data (V0.5) ----
      if (pathname === '/api/academic/status' && method === 'GET') {
        sendJson(res, 200, { providers: [academic.status()] });
        return;
      }
      if (pathname === '/api/academic/conferences' && method === 'GET') {
        const limit = Number(url.searchParams.get('limit'));
        const offset = Number(url.searchParams.get('offset'));
        const year = Number(url.searchParams.get('year'));
        const page = await academic.searchConferences({
          query: url.searchParams.get('query') ?? undefined,
          category: url.searchParams.get('category') ?? undefined,
          ccfRank: (url.searchParams.get('ccfRank') as 'A' | 'B' | 'C' | 'N' | null) ?? undefined,
          year: Number.isInteger(year) && year >= 1900 && year <= 2200 ? year : undefined,
          offset: Number.isInteger(offset) && offset >= 0 ? offset : undefined,
          limit: Number.isInteger(limit) && limit > 0 ? limit : undefined,
          displayTimezone: url.searchParams.get('timezone') ?? 'UTC',
        }, { refresh: url.searchParams.get('refresh') === '1' });
        sendJson(res, 200, page);
        return;
      }
      if (pathname === '/api/academic/conference' && method === 'GET') {
        const id = url.searchParams.get('id');
        if (!id) throw new ApiError(400, 'missing-conference-id', 'Conference name, key or edition id is required.');
        const detail = await academic.getConference(id, url.searchParams.get('timezone') ?? 'UTC');
        const editions = normalizeConferenceDetail(detail.conference, detail.fetchedAt, detail.source.sourceUrl, url.searchParams.get('timezone') ?? 'UTC');
        sendJson(res, 200, { ...detail, editions, ambiguous: detail.conference.ambiguous === true, matches: detail.conference.matches ?? [] });
        return;
      }
      if (pathname === '/api/academic/conference-filters' && method === 'GET') {
        sendJson(res, 200, await academic.getFilterOptions());
        return;
      }
      if (pathname === '/api/academic/upcoming' && method === 'GET') {
        const days = Number(url.searchParams.get('days') ?? 90);
        sendJson(res, 200, await academic.getUpcoming(Number.isInteger(days) ? days : 90, url.searchParams.get('timezone') ?? 'UTC'));
        return;
      }

      // ---- AI Research Copilot (V0.4) ----
      if (pathname.startsWith('/api/ai/')) {
        const handled = await handleAiRoute(getAiServices(), req, res, pathname, url, method);
        if (handled) return;
      }

      // ---- health / environment ----
      if (pathname === '/api/health' && method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          service: { name: SERVICE_NAME, version: SERVICE_VERSION, protocol: SERVICE_PROTOCOL, port: runtime.port },
          time: new Date().toISOString(),
        });
        return;
      }
      if (pathname === '/api/environment' && method === 'GET') {
        const force = url.searchParams.get('force') === '1';
        const env = await detectLatexEnvironment({ port: runtime.port, allowedOrigins }, { force });
        sendJson(res, 200, env);
        return;
      }

      // ---- compile ----
      if (pathname === '/api/compile' && method === 'POST') {
        const input = await readJson<CompileRequest>(req, 256 * 1024);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
        let finished = false;
        const emit = (event: { type: string } & Record<string, unknown>): void => {
          if (finished || res.writableEnded) return;
          try {
            const payload = { ...event };
            delete (payload as { type?: string }).type;
            res.write('event: ' + event.type + '\n');
            res.write('data: ' + JSON.stringify(payload) + '\n\n');
            if (event.type === 'done') {
              finished = true;
              res.end();
            }
          } catch {
            /* client went away; let the build finish and persist latest */
          }
        };
        try {
          const started = compiler.start(input, emit);
          if (!finished) {
            // If start() returned without emitting done synchronously, the SSE
            // connection stays open until runJob emits done.
            void started.done.catch(() => undefined);
          }
        } catch (error) {
          if (!res.headersSent) {
            sendError(res, error);
          } else {
            // Headers were already sent (unlikely for validation errors), emit a
            // terminal error event so the client stream closes cleanly.
            if (!finished) {
              const message = error instanceof Error ? error.message : 'Failed to start compile';
              finished = true;
              res.write('event: done\n');
              res.write('data: ' + JSON.stringify({ result: { ok: false, status: 'error', message, logs: [], diagnostics: [] } }) + '\n\n');
              res.end();
            }
          }
        }
        return;
      }
      const compileMatch = pathname.match(/^\/api\/compile\/projects\/([^/]+)(?:\/(.*))?$/);
      if (compileMatch) {
        const projectId = assertProjectId(decodeURIComponent(compileMatch[1]));
        const rest = compileMatch[2] ?? '';
        if (rest === 'latest' && method === 'GET') {
          sendJson(res, 200, compiler.latest(projectId));
          return;
        }
        if (rest === 'cancel' && method === 'POST') {
          const body = await readJson<{ jobId?: string }>(req, 64 * 1024);
          if (!body.jobId) throw new ApiError(400, 'job-id-required', 'jobId is required.');
          sendJson(res, 200, await compiler.cancel(projectId, body.jobId));
          return;
        }
        if (rest === 'cache' && method === 'DELETE') {
          sendJson(res, 200, await compiler.clean(projectId));
          return;
        }
        const jobMatch = rest.match(/^jobs\/([^/]+)\/(pdf|log|synctex)$/);
        if (jobMatch && method === 'GET') {
          const jobId = decodeURIComponent(jobMatch[1]);
          const kind = jobMatch[2] as 'pdf' | 'log' | 'synctex';
          const meta = readJobMeta(dataDir, projectId, jobId);
          if (!meta) throw new ApiError(404, 'job-not-found', 'Compile job not found.');
          const abs = getArtifactAbsolutePath(dataDir, projectId, jobId, kind);
          if (!abs || !fs.existsSync(abs)) throw new ApiError(404, 'artifact-not-found', 'Compile artifact is not available.');
          const buffer = fs.readFileSync(abs);
          if (kind === 'pdf') {
            sendBytes(req, res, buffer, 'application/pdf', { filename: path.basename(abs), disposition: 'inline', cache: true });
          } else if (kind === 'log') {
            sendBytes(req, res, buffer, 'text/plain; charset=utf-8', { filename: path.basename(abs), disposition: 'inline' });
          } else {
            sendBytes(req, res, buffer, 'application/gzip', { filename: path.basename(abs), disposition: 'attachment' });
          }
          return;
        }
        throw new ApiError(404, 'not-found', 'Unknown compile endpoint.');
      }

      // ---- SyncTeX ----
      if (pathname === '/api/synctex/forward' && method === 'POST') {
        const input = await readJson<SyncForwardRequest>(req, 64 * 1024);
        sendJson(res, 200, synctexForward(dataDir, input));
        return;
      }
      if (pathname === '/api/synctex/reverse' && method === 'POST') {
        const input = await readJson<SyncReverseRequest>(req, 64 * 1024);
        sendJson(res, 200, synctexReverse(dataDir, input));
        return;
      }

      // ---- visual layout engine (V0.3) ----
      const visualMapMatch = pathname.match(/^\/api\/visual\/projects\/([^/]+)\/map$/);
      if (visualMapMatch && method === 'GET') {
        const projectId = assertProjectId(decodeURIComponent(visualMapMatch[1]));
        const jobId = url.searchParams.get('jobId') ?? undefined;
        sendJson(res, 200, await getVisualObjectMap(dataDir, projectId, jobId));
        return;
      }
      if (pathname === '/api/visual/trial' && method === 'POST') {
        const input = await readJson<TrialRequest>(req, 512 * 1024);
        const prepared = await prepareTrial(dataDir, compiler, input);
        const queued: TrialStreamEvent[] = [];
        let streaming = false;
        let finished = false;
        let candidateId = '';
        const emit = (event: TrialStreamEvent): void => {
          if (finished) return;
          if (!streaming) {
            queued.push(event);
            return;
          }
          if (res.writableEnded) return;
          try {
            const payload = { ...event } as Record<string, unknown>;
            delete payload.type;
            res.write('event: ' + event.type + '\n');
            res.write('data: ' + JSON.stringify(payload) + '\n\n');
            if (event.type === 'done') {
              finished = true;
              res.end();
            }
          } catch {
            /* client disconnected; candidate still finishes and is kept for apply */
          }
        };
        let started: { candidateId: string; done: Promise<unknown> };
        try {
          started = beginTrial(dataDir, compiler, prepared, emit) as unknown as { candidateId: string; done: Promise<unknown> };
          candidateId = started.candidateId;
        } catch (error) {
          sendError(res, error);
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
        streaming = true;
        for (const event of queued.splice(0)) emit(event);
        try {
          const compileResult = await (started.done as Promise<import('../shared/contracts').CompileResult>);
          const trial = await finishTrial(dataDir, prepared, started.candidateId, compileResult);
          emit({ type: 'done', trial });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          emit({ type: 'done', trial: failedTrialResult(prepared, candidateId, message) });
        }
        return;
      }
      if (pathname === '/api/visual/cancel' && method === 'POST') {
        const body = await readJson<{ projectId?: string; candidateId?: string }>(req, 32 * 1024);
        if (!body.projectId || !body.candidateId) throw new ApiError(400, 'candidate-required', 'projectId and candidateId are required.');
        sendJson(res, 200, await compiler.cancelCandidate(body.projectId, body.candidateId));
        return;
      }
      if (pathname === '/api/visual/apply' && method === 'POST') {
        const input = await readJson<ApplyPatchesRequest>(req, 512 * 1024);
        sendJson(res, 200, await applyVisualPatches(dataDir, compiler, input));
        return;
      }
      if ((pathname === '/api/visual/undo' || pathname === '/api/visual/redo') && method === 'POST') {
        const body = await readJson<{ projectId?: string; mainFile?: string }>(req, 32 * 1024);
        if (!body.projectId) throw new ApiError(400, 'project-required', 'projectId is required.');
        const handler = pathname.endsWith('/undo') ? undoVisualTransaction : redoVisualTransaction;
        sendJson(res, 200, handler(dataDir, compiler, body.projectId, body.mainFile));
        return;
      }
      const candidateArtifactMatch = pathname.match(/^\/api\/visual\/candidates\/([^/]+)\/(cand-[a-zA-Z0-9-]+)\/(pdf|log|synctex)$/);
      if (candidateArtifactMatch && method === 'GET') {
        const projectId = assertProjectId(decodeURIComponent(candidateArtifactMatch[1]));
        const candidateId = decodeURIComponent(candidateArtifactMatch[2]);
        const kind = candidateArtifactMatch[3] as 'pdf' | 'log' | 'synctex';
        let dir: string;
        try {
          dir = candidateDir(dataDir, projectId, candidateId);
        } catch {
          throw new ApiError(400, 'invalid-candidate-id', 'Invalid candidate id.');
        }
        if (!fs.existsSync(dir)) throw new ApiError(404, 'candidate-not-found', 'Trial build not found (it may have been promoted, cancelled or pruned).');
        let meta: { pdfRel?: string; logRel?: string; synctexRel?: string; jobname?: string; entryName?: string; compileRel?: string } = {};
        try {
          meta = JSON.parse(fs.readFileSync(path.join(dir, 'job.json'), 'utf8')) as typeof meta;
        } catch {
          /* fall back to conventional paths */
        }
        const compileDir = path.join(dir, ...((meta.compileRel ?? 'work').split('/')));
        let abs = '';
        if (kind === 'pdf') {
          const rel = meta.pdfRel ?? (meta.jobname ?? (meta.entryName ?? 'main.tex').replace(/\.tex$/i, '')) + '.pdf';
          abs = path.resolve(dir, ...rel.split('/'));
          if (!fs.existsSync(abs)) abs = path.join(compileDir, (meta.jobname ?? (meta.entryName ?? 'main.tex').replace(/\.tex$/i, '')) + '.pdf');
        } else if (kind === 'log') {
          const rel = meta.logRel ?? 'build.log';
          abs = path.resolve(dir, ...rel.split('/'));
          if (!fs.existsSync(abs)) abs = path.join(dir, 'build.log');
        } else {
          const rel = meta.synctexRel ?? '';
          if (rel) abs = path.resolve(dir, ...rel.split('/'));
        }
        const within = abs && path.resolve(abs).startsWith(path.resolve(dir) + path.sep);
        if (!within || !fs.existsSync(abs)) throw new ApiError(404, 'artifact-not-found', 'Candidate artifact is not available.');
        const buffer = fs.readFileSync(abs);
        if (kind === 'pdf') sendBytes(req, res, buffer, 'application/pdf', { filename: path.basename(abs), disposition: 'inline', cache: true });
        else if (kind === 'log') sendBytes(req, res, buffer, 'text/plain; charset=utf-8', { filename: path.basename(abs), disposition: 'inline' });
        else sendBytes(req, res, buffer, 'application/gzip', { filename: path.basename(abs), disposition: 'attachment' });
        return;
      }

      // ---- project filesystem ----
      const fsMatch = pathname.match(/^\/api\/fs\/projects\/([^/]+)(?:\/(.*))?$/);
      if (fsMatch) {
        const projectId = assertProjectId(decodeURIComponent(fsMatch[1]));
        const rest = fsMatch[2] ?? '';
        if ((rest === '' || rest === 'files') && method === 'GET') {
          const includeText = url.searchParams.get('text') === '1';
          sendJson(res, 200, { projectId, files: listProjectFiles(dataDir, projectId, includeText) });
          return;
        }
        if (rest === 'file' && method === 'GET') {
          const filePath = url.searchParams.get('path') ?? '';
          if (url.searchParams.get('text') === '1') {
            const { buffer, entry } = readProjectFileBuffer(dataDir, projectId, filePath);
            if (entry.encoding !== 'utf8') throw new ApiError(400, 'not-text', 'File is not a text file: ' + entry.path);
            sendJson(res, 200, { path: entry.path, text: buffer.toString('utf8') });
            return;
          }
          const { buffer, entry } = readProjectFileBuffer(dataDir, projectId, filePath);
          sendBytes(req, res, buffer, entry.mime || 'application/octet-stream', { filename: path.posix.basename(entry.path), disposition: 'inline' });
          return;
        }
        if (rest === 'file' && method === 'PUT') {
          const input = await readJson<WriteFileRequest>(req, 24 * 1024 * 1024);
          const file = writeProjectFile(dataDir, projectId, input);
          sendJson(res, 200, { file });
          return;
        }
        if (rest === 'file' && method === 'DELETE') {
          const filePath = url.searchParams.get('path') ?? '';
          sendJson(res, 200, { ok: true, ...deleteProjectFile(dataDir, projectId, filePath) });
          return;
        }
        if (rest === 'rename' && method === 'POST') {
          const input = await readJson<RenameFileRequest>(req, 64 * 1024);
          if (!input.from || !input.to) throw new ApiError(400, 'path-required', 'from and to paths are required.');
          sendJson(res, 200, { file: renameProjectFile(dataDir, projectId, input.from, input.to) });
          return;
        }
        if (rest === 'meta' && method === 'GET') {
          sendJson(res, 200, getProjectMetaOrDefault(dataDir, projectId));
          return;
        }
        if (rest === 'trust' && method === 'POST') {
          const body = await readJson<{ trust?: unknown; origin?: unknown }>(req, 16 * 1024);
          const trust = normalizeTrust(body.trust);
          const origin = normalizeOrigin(body.origin);
          sendJson(res, 200, setProjectMeta(dataDir, projectId, { trust, ...(origin ? { origin } : {}) }));
          return;
        }
        if (rest === 'import' && method === 'POST') {
          const input = await readJson<ImportFilesRequest>(req, MAX_REQUEST_BODY_BYTES);
          ensureProjectDir(dataDir, projectId);
          const imported = importProjectFiles(dataDir, projectId, input.files ?? []);
          // Importing files is a trust boundary: the project becomes untrusted
          // (even if it was previously trusted) so the next compile requires an
          // explicit confirmation and runs with restricted limits until trusted.
          markProjectImported(dataDir, projectId);
          sendJson(res, 200, imported);
          return;
        }
        if (rest === 'export' && method === 'GET') {
          const projectName = (url.searchParams.get('name') || projectId).replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 80) || 'eastex-project';
          const { buffer } = exportProjectZip(dataDir, projectId);
          sendBytes(req, res, buffer, 'application/zip', { filename: projectName + '.zip', disposition: 'attachment' });
          return;
        }
        if (rest === '' && method === 'DELETE') {
          await compiler.clean(projectId);
          deleteProjectDir(dataDir, projectId);
          deleteProjectMeta(dataDir, projectId);
          cleanProjectVisualData(dataDir, projectId);
          cleanAiProjectData(dataDir, projectId);
          sendJson(res, 200, { ok: true, projectId });
          return;
        }
        throw new ApiError(404, 'not-found', 'Unknown project filesystem endpoint.');
      }

      throw new ApiError(404, 'not-found', 'Unknown API endpoint.');
    } catch (error) {
      sendError(res, error);
    }
  };

  const server = http.createServer((req, res) => {
    void handle(req, res).catch((error) => sendError(res, error));
  });
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  server.keepAliveTimeout = 65_000;
  service.server = server;
  return service;
}

export function listenLocalService(service: LocalService, port: number = 0): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    service.server.once('error', onError);
    service.server.listen(port, '127.0.0.1', () => {
      service.server.off('error', onError);
      const address = service.server.address();
      const actual = typeof address === 'object' && address ? address.port : port;
      service.runtime.port = actual;
      resolve(actual);
    });
  });
}

export async function closeLocalService(service: LocalService): Promise<void> {
  await service.close();
  await new Promise<void>((resolve) => {
    service.server.close(() => resolve());
    setTimeout(() => resolve(), 1500);
  });
}
