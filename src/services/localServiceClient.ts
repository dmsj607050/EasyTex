import type {
  AuthResponse,
  CompileCacheCleanResult,
  CompileLatestResponse,
  CompileLogLine,
  CompileRequest,
  CompileResult,
  CompileStreamEvent,
  LatexEnvironment,
  SyncForwardRequest,
  SyncForwardResult,
  SyncReverseRequest,
  SyncReverseResult,
} from '@shared/contracts';

/**
 * Browser-side client for the loopback-only EasyTex local LaTeX service.
 * All requests go to same-origin /api/* (proxied by Vite dev/preview to the
 * loopback service). Authentication uses a per-session bearer token obtained
 * from POST /api/auth; the service also validates the request Origin.
 */

export class LocalServiceError extends Error {
  code: string;
  status: number;
  unavailable: boolean;
  details?: unknown;
  constructor(message: string, code = 'service-error', status = 0, unavailable = false, details?: unknown) {
    super(message);
    this.name = 'LocalServiceError';
    this.code = code;
    this.status = status;
    this.unavailable = unavailable;
    this.details = details;
  }
}

let token: string | null = null;
let authPromise: Promise<string> | null = null;
let serviceInfo: AuthResponse['service'] | null = null;

async function fetchAuthToken(): Promise<string> {
  let res: Response;
  try {
    res = await fetch('/api/auth', { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' } });
  } catch {
    throw new LocalServiceError('EasyTex local LaTeX service is not reachable. Start it with npm run dev / npm run preview.', 'service-unreachable', 0, true);
  }
  if (!res.ok) {
    let message = 'Could not authenticate with the local LaTeX service.';
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body?.error?.message) message = body.error.message;
    } catch {
      /* ignore */
    }
    throw new LocalServiceError(message, res.status === 403 ? 'forbidden-origin' : 'auth-failed', res.status, res.status >= 500);
  }
  const data = (await res.json()) as AuthResponse;
  if (!data?.token) throw new LocalServiceError('Local service returned no session token.', 'auth-failed', 500, true);
  token = data.token;
  serviceInfo = data.service;
  return token;
}

export async function ensureServiceToken(force = false): Promise<string> {
  if (force) {
    token = null;
    authPromise = null;
  }
  if (token) return token;
  if (!authPromise) {
    authPromise = fetchAuthToken().finally(() => {
      authPromise = null;
    });
  }
  return authPromise;
}

export function getCachedServiceInfo(): AuthResponse['service'] | null {
  return serviceInfo;
}

export function isServiceUnavailable(error: unknown): boolean {
  return error instanceof LocalServiceError && error.unavailable;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error ?? 'Unknown error');
}

export async function serviceFetch(path: string, init: RequestInit = {}, options?: { retryAuth?: boolean; raw?: boolean }): Promise<Response> {
  if (!path.startsWith('/api/')) throw new LocalServiceError('Refusing to call a non-API URL.', 'invalid-url');
  let attempt = 0;
  while (true) {
    const currentToken = await ensureServiceToken(attempt > 0);
    let res: Response;
    try {
      res = await fetch(path, {
        ...init,
        credentials: 'same-origin',
        headers: {
          ...(init.headers ?? {}),
          'X-EasyTex-Token': currentToken,
        },
      });
    } catch (error) {
      if ((error as Error)?.name === 'AbortError') throw error;
      throw new LocalServiceError('EasyTex local LaTeX service is not reachable. Is it running on 127.0.0.1?', 'service-unreachable', 0, true);
    }
    if (res.status === 401 && attempt === 0 && options?.retryAuth !== false) {
      attempt += 1;
      await res.body?.cancel().catch(() => undefined);
      continue;
    }
    if (!res.ok && !options?.raw) {
      let message = 'Local service request failed (' + res.status + ').';
      let code = 'service-error';
      let details: unknown;
      try {
        const body = (await res.json()) as { error?: { code?: string; message?: string; details?: unknown } };
        if (body?.error?.message) message = body.error.message;
        if (body?.error?.code) code = body.error.code;
        details = body?.error?.details;
      } catch {
        /* ignore */
      }
      throw new LocalServiceError(message, code, res.status, res.status >= 500, details);
    }
    return res;
  }
}

export async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await serviceFetch(path, init);
  return (await res.json()) as T;
}

export async function postJson<T>(path: string, body: unknown, init?: RequestInit): Promise<T> {
  const res = await serviceFetch(path, {
    ...init,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    body: JSON.stringify(body),
  });
  return (await res.json()) as T;
}

/* ----------------------------- service / environment ----------------------------- */

export async function initializeLocalService(): Promise<{ available: boolean; environment?: LatexEnvironment; error?: string }> {
  try {
    await ensureServiceToken(true);
    const env = await getEnvironment();
    return { available: true, environment: env };
  } catch (error) {
    return { available: false, error: errorMessage(error) };
  }
}

export async function getEnvironment(force = false): Promise<LatexEnvironment> {
  return getJson<LatexEnvironment>('/api/environment' + (force ? '?force=1' : ''));
}

export async function cleanCompileCache(projectId: string): Promise<CompileCacheCleanResult> {
  return getJson<CompileCacheCleanResult>('/api/compile/projects/' + encodeURIComponent(projectId) + '/cache', { method: 'DELETE' });
}

/* ----------------------------- compile streaming ----------------------------- */

export interface CompileHandlers {
  onJob?: (event: Extract<CompileStreamEvent, { type: 'job' }>) => void;
  onLog?: (line: CompileLogLine) => void;
  onDone?: (result: CompileResult) => void;
}

export async function compileStream(input: CompileRequest, handlers: CompileHandlers, options?: { signal?: AbortSignal }): Promise<CompileResult> {
  const currentToken = await ensureServiceToken();
  let res: Response;
  try {
    res = await fetch('/api/compile', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-EasyTex-Token': currentToken, Accept: 'text/event-stream' },
      body: JSON.stringify(input),
      signal: options?.signal,
    });
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error;
    throw new LocalServiceError('EasyTex local LaTeX service is not reachable. Start it with npm run dev / npm run preview.', 'service-unreachable', 0, true);
  }
  const contentType = res.headers.get('content-type') ?? '';
  if (!res.ok || !contentType.includes('text/event-stream')) {
    let message = 'Compile request failed (' + res.status + ').';
    let code = 'compile-failed';
    try {
      const body = (await res.json()) as { error?: { code?: string; message?: string } };
      if (body?.error?.message) message = body.error.message;
      if (body?.error?.code) code = body.error.code;
    } catch {
      /* ignore */
    }
    throw new LocalServiceError(message, code, res.status, res.status >= 500 || res.status === 0);
  }
  if (!res.body) throw new LocalServiceError('Compile stream is empty.', 'empty-stream', 500, true);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: CompileResult | null = null;
  let streamJobId: string | null = null;

  const dispatch = (eventName: string, rawData: string): void => {
    let data: unknown;
    try {
      data = JSON.parse(rawData);
    } catch {
      return;
    }
    if (eventName === 'job') {
      const job = data as Extract<CompileStreamEvent, { type: 'job' }>;
      streamJobId = job.jobId;
      handlers.onJob?.(job);
    } else if (eventName === 'log') {
      const payload = data as { line?: CompileLogLine };
      if (payload.line) handlers.onLog?.(payload.line);
    } else if (eventName === 'done') {
      const payload = data as { result?: CompileResult };
      if (payload.result) {
        finalResult = payload.result;
        handlers.onDone?.(payload.result);
      }
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf('\n\n');
      while (boundary >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        let eventName = 'message';
        const dataLines: string[] = [];
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
        }
        if (dataLines.length) dispatch(eventName, dataLines.join('\n'));
        boundary = buffer.indexOf('\n\n');
      }
    }
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error;
    throw new LocalServiceError('Lost connection to the local compile stream.', 'stream-lost', 0, true);
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
  if (!finalResult) {
    throw new LocalServiceError('The compile stream ended without a result' + (streamJobId ? ' (job ' + streamJobId + ').' : '.'), 'stream-incomplete', 502, true);
  }
  return finalResult;
}

export async function cancelCompile(projectId: string, jobId: string): Promise<{ cancelled: boolean }> {
  return postJson<{ cancelled: boolean }>('/api/compile/projects/' + encodeURIComponent(projectId) + '/cancel', { jobId });
}

export async function getLatestCompile(projectId: string): Promise<CompileLatestResponse> {
  return getJson<CompileLatestResponse>('/api/compile/projects/' + encodeURIComponent(projectId) + '/latest');
}

export async function fetchArtifactBuffer(url: string): Promise<ArrayBuffer> {
  if (!url.startsWith('/api/')) throw new LocalServiceError('Refusing to fetch a non-API artifact URL.', 'invalid-url');
  const res = await serviceFetch(url);
  return res.arrayBuffer();
}

export async function fetchArtifactBlob(url: string): Promise<Blob> {
  if (!url.startsWith('/api/')) throw new LocalServiceError('Refusing to fetch a non-API artifact URL.', 'invalid-url');
  const res = await serviceFetch(url);
  return res.blob();
}

/* ----------------------------- SyncTeX ----------------------------- */

export async function synctexForwardRequest(input: SyncForwardRequest): Promise<SyncForwardResult> {
  return postJson<SyncForwardResult>('/api/synctex/forward', input);
}

export async function synctexReverseRequest(input: SyncReverseRequest): Promise<SyncReverseResult> {
  return postJson<SyncReverseResult>('/api/synctex/reverse', input);
}
