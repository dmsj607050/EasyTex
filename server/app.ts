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

export interface RuntimeInfo {
  port: number;
  allowedOrigins: string[];
}

export interface LocalServiceOptions {
  dataDir?: string;
  allowedOrigins?: string[];
  port?: number;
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
    const body: ApiErrorBody = { error: { code: error.code, message: error.message } };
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
        if (rest === 'import' && method === 'POST') {
          const input = await readJson<ImportFilesRequest>(req, MAX_REQUEST_BODY_BYTES);
          ensureProjectDir(dataDir, projectId);
          sendJson(res, 200, importProjectFiles(dataDir, projectId, input.files ?? []));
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
