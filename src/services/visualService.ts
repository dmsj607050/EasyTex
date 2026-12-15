import {
  ensureServiceToken,
  getJson,
  postJson,
  LocalServiceError,
  serviceFetch,
} from './localServiceClient';
import type {
  ApplyPatchesRequest,
  ApplyPatchesResponse,
  DocumentObjectMap,
  ProjectMeta,
  ProjectOrigin,
  ProjectTrustRequest,
  SourcePatch,
  TrialRequest,
  TrialResult,
  TrialStreamEvent,
  UndoRedoResponse,
} from '@shared/visualContracts';
import type { CompileLogLine, ProjectTrust } from '@shared/contracts';

/**
 * Browser client for the V0.3 visual layout engine endpoints:
 *  - server-authoritative project trust metadata
 *  - object mapping for a specific compile job + source fingerprint
 *  - trial (candidate) compile stream
 *  - optimistic source patch apply / undo / redo
 */

export function candidatePdfUrl(projectId: string, candidateId: string): string {
  return '/api/visual/candidates/' + encodeURIComponent(projectId) + '/' + encodeURIComponent(candidateId) + '/pdf';
}

export function candidateLogUrl(projectId: string, candidateId: string): string {
  return '/api/visual/candidates/' + encodeURIComponent(projectId) + '/' + encodeURIComponent(candidateId) + '/log';
}

export async function getProjectMeta(projectId: string): Promise<ProjectMeta> {
  return getJson<ProjectMeta>('/api/fs/projects/' + encodeURIComponent(projectId) + '/meta');
}

export async function setProjectTrustMeta(projectId: string, trust: ProjectTrust, origin?: ProjectOrigin): Promise<ProjectMeta> {
  return postJson<ProjectMeta>('/api/fs/projects/' + encodeURIComponent(projectId) + '/trust', { trust, origin } satisfies ProjectTrustRequest);
}

/** Fetch the semantic object map for a built job; fails with stale-build when sources moved on. */
export async function getObjectMap(projectId: string, jobId: string): Promise<DocumentObjectMap> {
  return getJson<DocumentObjectMap>(
    '/api/visual/projects/' + encodeURIComponent(projectId) + '/map?jobId=' + encodeURIComponent(jobId),
  );
}

export interface TrialHandlers {
  onCandidate?: (candidateId: string, projectId: string) => void;
  onLog?: (line: CompileLogLine) => void;
}

/** Run a trial compile over candidate source patches without touching project files. */
export async function runTrial(
  input: TrialRequest,
  handlers: TrialHandlers = {},
  options: { signal?: AbortSignal } = {},
): Promise<TrialResult> {
  const currentToken = await ensureServiceToken();
  let res: Response;
  try {
    res = await fetch('/api/visual/trial', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-EasyTex-Token': currentToken, Accept: 'text/event-stream' },
      body: JSON.stringify(input),
      signal: options.signal,
    });
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error;
    throw new LocalServiceError('EasyTex local LaTeX service is not reachable. Start it with npm run dev / npm run preview.', 'service-unreachable', 0, true);
  }
  const contentType = res.headers.get('content-type') ?? '';
  if (!res.ok || !contentType.includes('text/event-stream')) {
    let message = 'Trial compile request failed (' + res.status + ').';
    let code = 'trial-failed';
    let details: unknown;
    try {
      const body = (await res.json()) as { error?: { code?: string; message?: string; details?: unknown } };
      if (body?.error?.message) message = body.error.message;
      if (body?.error?.code) code = body.error.code;
      details = body?.error?.details;
    } catch {
      /* ignore */
    }
    throw new LocalServiceError(message, code, res.status, res.status >= 500 || res.status === 0, details);
  }
  if (!res.body) throw new LocalServiceError('Trial stream is empty.', 'empty-stream', 500, true);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: TrialResult | null = null;

  const dispatch = (eventName: string, rawData: string): void => {
    let data: unknown;
    try {
      data = JSON.parse(rawData);
    } catch {
      return;
    }
    if (eventName === 'candidate') {
      const payload = data as Extract<TrialStreamEvent, { type: 'candidate' }>;
      if (payload.candidateId) handlers.onCandidate?.(payload.candidateId, payload.projectId);
    } else if (eventName === 'log') {
      const payload = data as { line?: CompileLogLine };
      if (payload.line) handlers.onLog?.(payload.line);
    } else if (eventName === 'done') {
      const payload = data as { trial?: TrialResult };
      if (payload.trial) finalResult = payload.trial;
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
    throw new LocalServiceError('Lost connection to the trial compile stream.', 'stream-lost', 0, true);
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
  if (!finalResult) throw new LocalServiceError('The trial stream ended without a result.', 'stream-incomplete', 502, true);
  return finalResult;
}

export async function cancelTrial(projectId: string, candidateId: string): Promise<{ cancelled: boolean }> {
  return postJson<{ cancelled: boolean }>('/api/visual/cancel', { projectId, candidateId });
}

export async function applyVisualPatches(input: ApplyPatchesRequest): Promise<ApplyPatchesResponse> {
  return postJson<ApplyPatchesResponse>('/api/visual/apply', input);
}

export async function undoVisualPatch(projectId: string): Promise<UndoRedoResponse> {
  return postJson<UndoRedoResponse>('/api/visual/undo', { projectId });
}

export async function redoVisualPatch(projectId: string): Promise<UndoRedoResponse> {
  return postJson<UndoRedoResponse>('/api/visual/redo', { projectId });
}

export function isPatchConflict(error: unknown): boolean {
  return error instanceof LocalServiceError && (error.code === 'patch-conflict' || error.code === 'source-conflict' || error.code === 'base-fingerprint-mismatch');
}

export interface VisualDiffPreview {
  files: { file: string; before: string; after: string }[];
}

/**
 * Apply patches to in-memory source text for diff preview. Mirrors the
 * server-side range rules (non-overlapping patches sorted per descending
 * offset). Throws when a patch base text does not match.
 */
export function previewPatchedFiles(
  baseFiles: { path: string; content: string }[],
  patches: SourcePatch[],
): { file: string; before: string; after: string }[] {
  const byFile = new Map<string, SourcePatch[]>();
  for (const patch of patches) {
    const list = byFile.get(patch.file) ?? [];
    list.push(patch);
    byFile.set(patch.file, list);
  }
  const result: { file: string; before: string; after: string }[] = [];
  for (const [file, list] of byFile) {
    const base = baseFiles.find((item) => item.path === file);
    if (!base) throw new Error('Patch references an unknown file: ' + file);
    const sorted = [...list].sort((a, b) => b.start - a.start || b.end - a.end);
    let text = base.content;
    let lastStart = Number.POSITIVE_INFINITY;
    for (const patch of sorted) {
      if (patch.start < 0 || patch.end < patch.start || patch.end > text.length) throw new Error('Patch range is outside ' + file);
      if (patch.end > lastStart) throw new Error('Overlapping patches in ' + file);
      const current = text.slice(patch.start, patch.end);
      if (current !== patch.originalText) throw new Error('Patch base text mismatch in ' + file + ' at offset ' + patch.start);
      text = text.slice(0, patch.start) + patch.newText + text.slice(patch.end);
      lastStart = patch.start;
    }
    result.push({ file, before: base.content, after: text });
  }
  return result;
}
