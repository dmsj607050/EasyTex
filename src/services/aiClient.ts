/**
 * EasyTex V0.4 — browser client for the local AI Research Copilot service.
 *
 * All model requests and all AI knowledge/term/writing data go through the
 * local Node service (same-origin /api/ai/*). The browser never stores API keys
 * and never calls a model provider directly.
 */
import type {
  AiChatApiRequest,
  AiChatSseEvent,
  AiConfigState,
  AiConfigUpdateRequest,
  AiEditPlan,
  AiKeyRequest,
  AiPlanApplyRequest,
  AiPlanApplyResponse,
  AiTestConnectionRequest,
  AiTestConnectionResponse,
  AiToolDefinition,
  AiToolExecutionRequest,
  AiToolExecutionResult,
  BilingualDraft,
  BilingualDraftUpsert,
  CompileAssistRequest,
  LiteratureDocument,
  LiteratureExtractTermsResponse,
  LiteratureSearchResponse,
  LiteratureUploadResponse,
  ResearchContextBundle,
  ResearchContextBundleSummary,
  ResearchContextScope,
  SelectionContext,
  ProjectSnapshot,
  TermConsistencyReport,
  TermExtractionResult,
  TermImportResult,
  TermRecord,
  TermReviewStatus,
  WritingRequest,
  WritingResult,
} from '@shared/aiContracts';
import type { DocumentChunk, DocumentPageText } from '@shared/aiContracts';
import { LocalServiceError, getJson, postJson, serviceFetch } from './localServiceClient';

const AI = '/api/ai';
const enc = encodeURIComponent;

async function sendJson<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await serviceFetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(signal ? { signal } : {}),
  });
  return (await res.json()) as T;
}

async function errorFromResponse(res: Response): Promise<LocalServiceError> {
  let message = 'AI 服务请求失败（' + res.status + '）。';
  let code = 'ai-service-error';
  let details: unknown;
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string; details?: unknown } };
    if (body?.error?.message) message = body.error.message;
    if (body?.error?.code) code = body.error.code;
    details = body?.error?.details;
  } catch {
    /* ignore */
  }
  return new LocalServiceError(message, code, res.status, res.status >= 500, details);
}

/* ============================== config & keys ============================== */

export function getAiConfig(): Promise<AiConfigState> {
  return getJson<AiConfigState>(AI + '/config');
}

export function updateAiConfig(req: AiConfigUpdateRequest): Promise<AiConfigState> {
  return sendJson<AiConfigState>('PUT', AI + '/config', req);
}

/** Sends a key to the local service session memory. Never persisted in the browser. */
export function setAiKey(req: AiKeyRequest): Promise<AiConfigState> {
  return sendJson<AiConfigState>('POST', AI + '/keys', req);
}

export function clearAiKey(configId: string): Promise<AiConfigState> {
  return sendJson<AiConfigState>('DELETE', AI + '/keys/' + enc(configId));
}

export function testAiConnection(req: AiTestConnectionRequest): Promise<AiTestConnectionResponse> {
  return sendJson<AiTestConnectionResponse>('POST', AI + '/config/test', req);
}

/* ============================== context preview ============================== */

export interface ContextPreviewRequest {
  projectId: string;
  scope?: Partial<ResearchContextScope>;
  snapshot?: ProjectSnapshot;
  selection?: SelectionContext | null;
  picks?: AiChatApiRequest['picks'];
  mode?: AiChatApiRequest['mode'];
  literatureIds?: string[];
  diagnostic?: AiChatApiRequest['diagnostic'];
}

export interface ContextPreviewResponse {
  summary: ResearchContextBundleSummary;
  scopeLabel: string;
  privacyNote: string;
  textPreview?: string;
}

export function previewAiContext(req: ContextPreviewRequest): Promise<ContextPreviewResponse> {
  return sendJson<ContextPreviewResponse>('POST', AI + '/context/preview', req);
}

/* ============================== streaming chat ============================== */

export interface RunAiChatOptions {
  signal?: AbortSignal;
  onEvent: (event: AiChatSseEvent) => void;
}

/**
 * Streams POST /api/ai/chat (SSE). Resolves after the terminal 'done'/'error'
 * event; rejects with LocalServiceError on HTTP/transport failures and
 * AbortError when the caller cancels via signal.
 */
export async function runAiChat(request: AiChatApiRequest, options: RunAiChatOptions): Promise<void> {
  const res = await serviceFetch(
    AI + '/chat',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(request),
      ...(options.signal ? { signal: options.signal } : {}),
    },
    { raw: true },
  );
  if (!res.ok) throw await errorFromResponse(res);
  if (!res.body) throw new LocalServiceError('AI 服务未返回流式响应体。', 'stream-incomplete', 502, true);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let terminal = false;
  const dispatch = (block: string): void => {
    let eventName = '';
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (!dataLines.length) return;
    const raw = dataLines.join('\n');
    if (raw === '[DONE]') return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!parsed.type && eventName) parsed.type = eventName;
    const event = parsed as unknown as AiChatSseEvent;
    if (event.type === 'done' || event.type === 'error') terminal = true;
    options.onEvent(event);
  };
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let boundary = buffer.indexOf('\n\n');
    while (boundary >= 0) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      if (block.trim()) dispatch(block);
      boundary = buffer.indexOf('\n\n');
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) dispatch(buffer);
  if (!terminal && !options.signal?.aborted) {
    throw new LocalServiceError('AI 流式响应在完成前中断。', 'stream-incomplete', 502, true);
  }
}

/* ============================== writing & compile assist ============================== */

export function runAiWriting(req: WritingRequest, signal?: AbortSignal): Promise<WritingResult> {
  return sendJson<WritingResult>('POST', AI + '/writing', req, signal);
}

export function runCompileAssist(req: CompileAssistRequest, signal?: AbortSignal): Promise<WritingResult> {
  return sendJson<WritingResult>('POST', AI + '/compile/assist', req, signal);
}

/* ============================== tools & plans ============================== */

export function listAiTools(): Promise<{ tools: AiToolDefinition[] }> {
  return getJson<{ tools: AiToolDefinition[] }>(AI + '/tools');
}

export function executeAiTool(req: AiToolExecutionRequest): Promise<AiToolExecutionResult> {
  return sendJson<AiToolExecutionResult>('POST', AI + '/tools/execute', req);
}

export function listAiPlans(projectId: string): Promise<{ plans: AiEditPlan[] }> {
  return getJson<{ plans: AiEditPlan[] }>(AI + '/projects/' + enc(projectId) + '/plans');
}

export function getAiPlan(planId: string, projectId: string): Promise<AiEditPlan> {
  return getJson<AiEditPlan>(AI + '/plans/' + enc(planId) + '?projectId=' + enc(projectId));
}

export function applyAiPlan(planId: string, req: AiPlanApplyRequest): Promise<AiPlanApplyResponse> {
  return sendJson<AiPlanApplyResponse>('POST', AI + '/plans/' + enc(planId) + '/apply', req);
}

export function discardAiPlan(planId: string, projectId: string): Promise<{ ok: boolean; plan: AiEditPlan; httpStatus?: number; error?: unknown }> {
  return sendJson('POST', AI + '/plans/' + enc(planId) + '/discard', { projectId, confirm: true });
}

/** Undo the most recent V0.3/V0.4 source transaction (including an applied AI plan). */
export async function undoVisualChange(projectId: string, mainFile = 'main.tex'): Promise<{ ok: boolean; files?: { path: string; content: string }[]; promotedJobId?: string; message?: string }> {
  const res = await serviceFetch('/api/visual/undo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ projectId, mainFile }),
  });
  if (!res.ok) throw await errorFromResponse(res);
  return (await res.json()) as { ok: boolean; files?: { path: string; content: string }[]; promotedJobId?: string; message?: string };
}

/** Redo the most recently undone source transaction. */
export async function redoVisualChange(projectId: string, mainFile = 'main.tex'): Promise<{ ok: boolean; files?: { path: string; content: string }[]; promotedJobId?: string; message?: string }> {
  const res = await serviceFetch('/api/visual/redo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ projectId, mainFile }),
  });
  if (!res.ok) throw await errorFromResponse(res);
  return (await res.json()) as { ok: boolean; files?: { path: string; content: string }[]; promotedJobId?: string; message?: string };
}

export interface ConfirmPlanDirectionsResponse {
  ok: boolean;
  plan: AiEditPlan | null;
  trial?: import('@shared/visualContracts').TrialResult | null;
  supersededPlanId?: string;
  warnings?: string[];
  httpStatus?: number;
  error?: { code: string; message: string; details?: unknown };
}

/** Re-run a table-formatting proposal after the user confirmed uncertain metric directions. */
export function confirmAiPlanDirections(
  planId: string,
  req: { projectId: string; confirmedDirections: Record<string, 'max' | 'min' | 'none'>; autoTrial?: boolean },
): Promise<ConfirmPlanDirectionsResponse> {
  return sendJson<ConfirmPlanDirectionsResponse>('POST', AI + '/plans/' + enc(planId) + '/confirm-directions', req);
}

/** Fetch a candidate PDF (token-authenticated) as bytes for preview/download. */
export async function fetchCandidatePdfBytes(candidatePdfUrl: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const res = await serviceFetch(candidatePdfUrl, { headers: { Accept: 'application/pdf' }, ...(signal ? { signal } : {}) }, { raw: true });
  if (!res.ok) throw await errorFromResponse(res);
  return res.arrayBuffer();
}

/* ============================== literature ============================== */

export function listLiterature(projectId: string): Promise<{ documents: LiteratureDocument[] }> {
  return getJson<{ documents: LiteratureDocument[] }>(AI + '/projects/' + enc(projectId) + '/literature');
}

export async function uploadLiteraturePdf(
  projectId: string,
  file: File | { name: string; bytes: Uint8Array | ArrayBuffer; type?: string },
  options?: { referenceId?: string; title?: string; authors?: string[]; year?: number; venue?: string; doi?: string },
): Promise<LiteratureUploadResponse> {
  let bytes: Uint8Array;
  let fileName = 'paper.pdf';
  if (file instanceof Blob) {
    bytes = new Uint8Array(await file.arrayBuffer());
    fileName = (file as File).name || fileName;
  } else {
    bytes = file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array(file.bytes);
    fileName = file.name || fileName;
  }
  const query = new URLSearchParams({ fileName });
  if (options?.referenceId) query.set('referenceId', options.referenceId);
  if (options?.title) query.set('title', options.title);
  if (options?.venue) query.set('venue', options.venue);
  if (options?.year !== undefined) query.set('year', String(options.year));
  if (options?.doi) query.set('doi', options.doi);
  if (options?.authors?.length) query.set('authors', options.authors.join('; '));
  const res = await serviceFetch(AI + '/projects/' + enc(projectId) + '/literature?' + query.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/pdf', Accept: 'application/json' },
    body: bytes as unknown as BodyInit,
  });
  return (await res.json()) as LiteratureUploadResponse;
}

export interface LiteratureDetailResponse {
  document: LiteratureDocument;
  pages?: DocumentPageText[];
  chunks?: DocumentChunk[];
}

export function getLiteratureDetail(
  projectId: string,
  docId: string,
  include?: { pages?: boolean; chunks?: boolean },
): Promise<LiteratureDetailResponse> {
  const query = new URLSearchParams();
  if (include?.pages) query.set('pages', '1');
  if (include?.chunks) query.set('chunks', '1');
  const qs = query.toString();
  return getJson<LiteratureDetailResponse>(AI + '/projects/' + enc(projectId) + '/literature/' + enc(docId) + (qs ? '?' + qs : ''));
}

export async function fetchLiteraturePdfBytes(projectId: string, docId: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const res = await serviceFetch(
    AI + '/projects/' + enc(projectId) + '/literature/' + enc(docId) + '/pdf',
    { headers: { Accept: 'application/pdf' }, ...(signal ? { signal } : {}) },
    { raw: true },
  );
  if (!res.ok) throw await errorFromResponse(res);
  const buffer = await res.arrayBuffer();
  const head = new Uint8Array(buffer.slice(0, 5));
  if (String.fromCharCode(...head) !== '%PDF-') {
    throw new LocalServiceError('文献 PDF 响应无效（不是 PDF 文件）。', 'invalid-pdf-response', res.status, false);
  }
  return buffer;
}

export function updateLiterature(
  projectId: string,
  docId: string,
  patch: { title?: string; authors?: string[]; year?: number; venue?: string; doi?: string; tags?: string[]; linkedReferenceId?: string | null },
): Promise<{ document: LiteratureDocument }> {
  return sendJson<{ document: LiteratureDocument }>('PATCH', AI + '/projects/' + enc(projectId) + '/literature/' + enc(docId), patch);
}

export function saveLiteratureReadingPosition(
  projectId: string,
  docId: string,
  position: { page: number; offset?: number },
): Promise<{ document: LiteratureDocument }> {
  return sendJson<{ document: LiteratureDocument }>('POST', AI + '/projects/' + enc(projectId) + '/literature/' + enc(docId) + '/reading-position', position);
}

export function deleteLiterature(projectId: string, docId: string): Promise<{ ok: boolean; documentId: string; removedChunks: number }> {
  return sendJson<{ ok: boolean; documentId: string; removedChunks: number }>('DELETE', AI + '/projects/' + enc(projectId) + '/literature/' + enc(docId));
}

export function searchLiterature(
  projectId: string,
  query: string,
  options?: { literatureIds?: string[]; topK?: number },
): Promise<LiteratureSearchResponse> {
  return sendJson<LiteratureSearchResponse>('POST', AI + '/projects/' + enc(projectId) + '/literature/search', {
    query,
    ...(options?.literatureIds?.length ? { literatureIds: options.literatureIds } : {}),
    ...(options?.topK ? { topK: options.topK } : {}),
  });
}

export function extractTermsFromLiterature(
  projectId: string,
  docId: string,
): Promise<LiteratureExtractTermsResponse> {
  return sendJson<LiteratureExtractTermsResponse>('POST', AI + '/projects/' + enc(projectId) + '/literature/' + enc(docId) + '/extract-terms', {});
}

/* ============================== terms ============================== */

export function listTerms(projectId: string): Promise<{ terms: TermRecord[]; conflicts: { kind: string; message: string; termIds: string[] }[] }> {
  return getJson(AI + '/projects/' + enc(projectId) + '/terms');
}

export interface TermInput {
  english?: string;
  chinese?: string;
  abbreviation?: string;
  aliases?: string[];
  definition?: string;
  preferredTranslation?: string;
  notes?: string;
  sourceReferences?: TermRecord['sourceReferences'];
  reviewStatus?: TermReviewStatus;
  origin?: TermRecord['origin'];
}

export function createTerm(projectId: string, input: TermInput): Promise<{ term: TermRecord; terms: TermRecord[] }> {
  return sendJson('POST', AI + '/projects/' + enc(projectId) + '/terms', input);
}

export function updateTerm(projectId: string, termId: string, patch: TermInput & { version?: number }): Promise<{ term: TermRecord; terms: TermRecord[] }> {
  return sendJson('PATCH', AI + '/projects/' + enc(projectId) + '/terms/' + enc(termId), patch);
}

export function reviewTerm(
  projectId: string,
  termId: string,
  action: { action: 'approve' | 'reject' | 'merge'; targetTermId?: string; chinese?: string; preferredTranslation?: string; aliases?: string[] },
): Promise<{ terms: TermRecord[]; conflicts: { kind: string; message: string; termIds: string[] }[] }> {
  return sendJson('POST', AI + '/projects/' + enc(projectId) + '/terms/' + enc(termId) + '/review', action);
}

export function extractTerms(projectId: string, literatureIds?: string[]): Promise<TermExtractionResult> {
  return sendJson<TermExtractionResult>('POST', AI + '/projects/' + enc(projectId) + '/terms/extract', literatureIds?.length ? { literatureIds } : {});
}

export function checkTermConsistency(projectId: string, files?: { path: string; content: string }[]): Promise<TermConsistencyReport> {
  return sendJson<TermConsistencyReport>('POST', AI + '/projects/' + enc(projectId) + '/terms/consistency', files ? { files } : {});
}

export function importTerms(projectId: string, format: 'csv' | 'json', content: string): Promise<TermImportResult> {
  return sendJson<TermImportResult>('POST', AI + '/projects/' + enc(projectId) + '/terms/import', { format, content });
}

export async function exportTerms(projectId: string, format: 'csv' | 'json'): Promise<{ format: 'csv' | 'json'; content: string; filename: string }> {
  const res = await serviceFetch(AI + '/projects/' + enc(projectId) + '/terms/export?format=' + format, { headers: { Accept: 'text/plain, application/json' } }, { raw: true });
  if (!res.ok) throw await errorFromResponse(res);
  const content = await res.text();
  const filename = res.headers.get('X-EasyTex-Filename') || ('eastex-terms-' + projectId + '.' + format);
  return { format, content, filename };
}

/* ============================== bilingual drafts ============================== */

export function listBilingualDrafts(projectId: string): Promise<{ drafts: BilingualDraft[] }> {
  return getJson<{ drafts: BilingualDraft[] }>(AI + '/projects/' + enc(projectId) + '/bilingual');
}

export function upsertBilingualDraft(projectId: string, draft: BilingualDraftUpsert): Promise<{ draft: BilingualDraft; drafts: BilingualDraft[] }> {
  return sendJson('POST', AI + '/projects/' + enc(projectId) + '/bilingual', draft);
}

export function deleteBilingualDraft(projectId: string, draftId: string): Promise<{ ok: boolean; drafts: BilingualDraft[] }> {
  return sendJson('DELETE', AI + '/projects/' + enc(projectId) + '/bilingual/' + enc(draftId));
}
