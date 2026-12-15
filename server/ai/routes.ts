/**
 * EasyTex V0.4 — HTTP router for /api/ai/*.
 *
 * Every endpoint is authenticated by the local service (token + origin checked
 * in app.ts before this router runs). All requests are project-bound except
 * global model configuration endpoints.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ApiError, assertProjectId } from '../paths';
import type {
  AiChatApiRequest,
  AiConfigUpdateRequest,
  AiKeyRequest,
  AiPlanApplyRequest,
  AiPlanApplyResponse,
  AiTestConnectionRequest,
  AiToolExecutionRequest,
  BilingualDraftUpsert,
  CompileAssistRequest,
  WritingRequest,
} from '../../shared/aiContracts';
import type { AiRouteServices } from './facade';
import { handleAiChatSse, handleCompileAssist, runWritingWithPlan } from './orchestrator';
import {
  buildResearchContext,
  describeScope,
  privacyNoteFor,
  summarizeContext,
} from './context';

const MAX_JSON_BYTES = 8 * 1024 * 1024;
const MAX_PDF_BYTES = 35 * 1024 * 1024;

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

async function readJson<T>(req: IncomingMessage, maxBytes = MAX_JSON_BYTES): Promise<T> {
  const buffer = await readBody(req, maxBytes);
  if (!buffer.length) throw new ApiError(400, 'empty-body', 'Request body is required.');
  try {
    return JSON.parse(buffer.toString('utf8')) as T;
  } catch {
    throw new ApiError(400, 'invalid-json', 'Request body is not valid JSON.');
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(payload));
  res.end(payload);
}

function sendText(res: ServerResponse, body: string, contentType: string, extraHeaders?: Record<string, string>): void {
  if (res.writableEnded) return;
  res.statusCode = 200;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', Buffer.byteLength(body));
  for (const [key, value] of Object.entries(extraHeaders ?? {})) res.setHeader(key, value);
  res.end(body);
}

function sendBuffer(res: ServerResponse, buffer: Buffer, contentType: string, filename: string): void {
  if (res.writableEnded) return;
  res.statusCode = 200;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', 'inline; filename="' + filename.replace(/["\r\n]/g, '_') + '"');
  res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Length', buffer.length);
  res.end(buffer);
}

function notFound(): never {
  throw new ApiError(404, 'not-found', 'Unknown AI API endpoint.');
}

function boolQuery(url: URL, key: string): boolean {
  return url.searchParams.get(key) === '1' || url.searchParams.get(key) === 'true';
}

/**
 * Returns true when the request was handled by the AI router. Throws ApiError
 * for request errors (app.ts catch converts to JSON); SSE errors after headers
 * are handled inside the streaming handler.
 */
export async function handleAiRoute(
  services: AiRouteServices,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  url: URL,
  method: string,
): Promise<boolean> {
  if (!pathname.startsWith('/api/ai/')) return false;
  const { dataDir, compiler } = services.runtime;

  /* ----------------------------- config / keys ----------------------------- */
  if (pathname === '/api/ai/config') {
    if (method === 'GET') {
      sendJson(res, 200, await services.config.getState());
      return true;
    }
    if (method === 'PUT') {
      const body = await readJson<AiConfigUpdateRequest>(req, 512 * 1024);
      sendJson(res, 200, await services.config.updateConfigs(body));
      return true;
    }
    throw new ApiError(405, 'method-not-allowed', 'Use GET or PUT for AI configuration.');
  }
  if (pathname === '/api/ai/config/test' && method === 'POST') {
    const body = await readJson<AiTestConnectionRequest>(req, 512 * 1024);
    sendJson(res, 200, await services.config.testConnection(body));
    return true;
  }
  if (pathname === '/api/ai/keys' && method === 'POST') {
    const body = await readJson<AiKeyRequest>(req, 64 * 1024);
    if (!body || typeof body.configId !== 'string' || !body.configId || typeof body.apiKey !== 'string' || !body.apiKey.trim()) {
      throw new ApiError(400, 'invalid-key', 'configId and a non-empty apiKey are required.');
    }
    if (body.apiKey.length > 4096) throw new ApiError(400, 'invalid-key', 'API key is too long.');
    // Never log or echo the key; the response only reports configured state.
    sendJson(res, 200, await services.config.setSessionKey({ configId: body.configId, apiKey: body.apiKey.trim() }));
    return true;
  }
  const keyMatch = pathname.match(/^\/api\/ai\/keys\/([^/]+)$/);
  if (keyMatch && method === 'DELETE') {
    sendJson(res, 200, await services.config.clearSessionKey(decodeURIComponent(keyMatch[1])));
    return true;
  }

  /* ----------------------------- context preview ----------------------------- */
  if (pathname === '/api/ai/context/preview' && method === 'POST') {
    const body = await readJson<{
      projectId?: string;
      scope?: Record<string, unknown>;
      snapshot?: unknown;
      selection?: unknown;
      picks?: unknown;
      mode?: string;
      literatureIds?: string[];
      diagnostic?: unknown;
      budgetChars?: number;
      locale?: 'zh' | 'en';
    }>(req, MAX_JSON_BYTES);
    const projectId = assertProjectId(String(body.projectId ?? ''));
    const active = await services.runtime.model.active();
    const locale = body.locale === 'en' ? 'en' : 'zh';
    const mode = body.mode === 'literature-qa' || body.mode === 'compile-assist' || body.mode === 'chat' ? (body.mode as 'literature-qa' | 'compile-assist' | 'chat') : 'agent';
    const bundle = await buildResearchContext({
      dataDir,
      projectId,
      query: '',
      compiler,
      scope: (body.scope ?? {}) as never,
      snapshot: (body.snapshot ?? null) as never,
      selection: (body.selection ?? null) as never,
      picks: (body.picks ?? null) as never,
      mode,
      literatureIds: Array.isArray(body.literatureIds) ? body.literatureIds : null,
      diagnostic: (body.diagnostic ?? null) as never,
      budgetChars: typeof body.budgetChars === 'number' ? body.budgetChars : null,
      locale,
    });
    sendJson(res, 200, {
      summary: summarizeContext(bundle),
      scopeLabel: describeScope(bundle.scope, locale),
      privacyNote: privacyNoteFor(bundle.scope, Boolean(active && !active.isTest), locale),
      textPreview: bundle.text.slice(0, 1400),
    });
    return true;
  }

  /* ----------------------------- chat (SSE) ----------------------------- */
  if (pathname === '/api/ai/chat' && method === 'POST') {
    const body = await readJson<AiChatApiRequest>(req, MAX_JSON_BYTES);
    await handleAiChatSse(body, res, services.runtime);
    return true;
  }

  /* ----------------------------- writing / compile assist ----------------------------- */
  if (pathname === '/api/ai/writing' && method === 'POST') {
    const body = await readJson<WritingRequest>(req, MAX_JSON_BYTES);
    const projectId = assertProjectId(String(body.projectId ?? ''));
    const result = await runWritingWithPlan({ ...body, projectId }, services.runtime, { defaultAutoTrial: body.createPlan !== false });
    sendJson(res, 200, result);
    return true;
  }
  if (pathname === '/api/ai/compile/assist' && method === 'POST') {
    const body = await readJson<CompileAssistRequest>(req, MAX_JSON_BYTES);
    const projectId = assertProjectId(String(body.projectId ?? ''));
    const result = await handleCompileAssist({ ...body, projectId }, services.runtime);
    sendJson(res, 200, result);
    return true;
  }

  /* ----------------------------- tools ----------------------------- */
  if (pathname === '/api/ai/tools' && method === 'GET') {
    sendJson(res, 200, { tools: services.runtime.tools.definitions() });
    return true;
  }
  if (pathname === '/api/ai/tools/execute' && method === 'POST') {
    const body = await readJson<AiToolExecutionRequest>(req, MAX_JSON_BYTES);
    const projectId = assertProjectId(String(body.projectId ?? ''));
    if (body.args && typeof body.args === 'object' && (body.args as Record<string, unknown>).projectId !== undefined && (body.args as Record<string, unknown>).projectId !== projectId) {
      throw new ApiError(403, 'cross-project-denied', 'Tool arguments cannot target another project.');
    }
    const result = await services.runtime.tools.execute({ ...body, projectId, args: { ...(body.args ?? {}), projectId } });
    sendJson(res, 200, result);
    return true;
  }

  /* ----------------------------- plans ----------------------------- */
  const plansListMatch = pathname.match(/^\/api\/ai\/projects\/([^/]+)\/plans$/);
  if (plansListMatch && method === 'GET') {
    const projectId = assertProjectId(decodeURIComponent(plansListMatch[1]));
    sendJson(res, 200, { plans: await services.plans.list(dataDir, projectId) });
    return true;
  }
  const planMatch = pathname.match(/^\/api\/ai\/plans\/(plan-[a-zA-Z0-9-]+)$/);
  if (planMatch && method === 'GET') {
    const projectId = assertProjectId(String(url.searchParams.get('projectId') ?? ''));
    const plan = await services.plans.get(dataDir, projectId, decodeURIComponent(planMatch[1]));
    if (!plan) throw new ApiError(404, 'plan-not-found', 'AI plan not found for this project.');
    sendJson(res, 200, plan);
    return true;
  }
  const planActionMatch = pathname.match(/^\/api\/ai\/plans\/(plan-[a-zA-Z0-9-]+)\/(apply|discard|confirm-directions)$/);
  if (planActionMatch && method === 'POST') {
    const planId = decodeURIComponent(planActionMatch[1]);
    const action = planActionMatch[2];
    const body = await readJson<Record<string, unknown>>(req, 256 * 1024);
    const projectId = assertProjectId(String(body.projectId ?? ''));
    if (action === 'apply') {
      const result = (await services.plans.apply(dataDir, compiler, planId, { ...(body as unknown as AiPlanApplyRequest), projectId, confirm: body.confirm === true } as AiPlanApplyRequest)) as AiPlanApplyResponse & { httpStatus?: number; error?: { code: string; message: string; details?: unknown } };
      const status = result.httpStatus && result.httpStatus >= 400 ? result.httpStatus : 200;
      sendJson(res, status, result);
      return true;
    }
    if (action === 'discard') {
      const result = (await services.plans.discard(dataDir, compiler, planId, projectId)) as { httpStatus?: number };
      sendJson(res, result.httpStatus && result.httpStatus >= 400 ? result.httpStatus : 200, result);
      return true;
    }
    const confirmedDirections = (body.confirmedDirections ?? {}) as Record<string, 'max' | 'min' | 'none'>;
    const result = (await services.plans.confirmDirections(dataDir, compiler, { projectId, planId, confirmedDirections, autoTrial: body.autoTrial !== false })) as { httpStatus?: number; error?: { code: string; message: string; details?: unknown } };
    sendJson(res, result.httpStatus && result.httpStatus >= 400 ? result.httpStatus : 200, result);
    return true;
  }

  /* ----------------------------- literature ----------------------------- */
  const litRootMatch = pathname.match(/^\/api\/ai\/projects\/([^/]+)\/literature$/);
  if (litRootMatch) {
    const projectId = assertProjectId(decodeURIComponent(litRootMatch[1]));
    if (method === 'GET') {
      sendJson(res, 200, { documents: services.literature.list(dataDir, projectId) });
      return true;
    }
    if (method === 'POST') {
      const bytes = await readBody(req, MAX_PDF_BYTES);
      if (!bytes.length) throw new ApiError(400, 'empty-pdf', 'PDF body is required.');
      if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new ApiError(400, 'invalid-pdf', 'Uploaded file is not a PDF (missing %PDF- header).');
      const fileName = String(url.searchParams.get('fileName') ?? 'paper.pdf').slice(0, 180) || 'paper.pdf';
      const authorsRaw = url.searchParams.get('authors');
      const yearRaw = url.searchParams.get('year');
      const result = await services.literature.upload(dataDir, projectId, {
        fileName,
        bytes,
        ...(url.searchParams.get('title') ? { title: String(url.searchParams.get('title')) } : {}),
        ...(authorsRaw ? { authors: authorsRaw.split(';').map((x) => x.trim()).filter(Boolean) } : {}),
        ...(yearRaw && Number.isFinite(Number(yearRaw)) ? { year: Number(yearRaw) } : {}),
        ...(url.searchParams.get('venue') ? { venue: String(url.searchParams.get('venue')) } : {}),
        ...(url.searchParams.get('doi') ? { doi: String(url.searchParams.get('doi')) } : {}),
        ...(url.searchParams.get('referenceId') ? { referenceId: String(url.searchParams.get('referenceId')) } : {}),
      });
      sendJson(res, 200, result);
      return true;
    }
    throw new ApiError(405, 'method-not-allowed', 'Use GET or POST for literature.');
  }
  const litSearchMatch = pathname.match(/^\/api\/ai\/projects\/([^/]+)\/literature\/search$/);
  if (litSearchMatch && method === 'POST') {
    const projectId = assertProjectId(decodeURIComponent(litSearchMatch[1]));
    const body = await readJson<{ query?: string; literatureIds?: string[]; topK?: number }>(req, 128 * 1024);
    const query = String(body.query ?? '').trim();
    if (!query) throw new ApiError(400, 'empty-query', 'Search query is required.');
    const result = services.literature.search(dataDir, projectId, query, {
      ...(Array.isArray(body.literatureIds) ? { literatureIds: body.literatureIds.map(String).filter(Boolean) } : {}),
      ...(Number.isFinite(Number(body.topK)) ? { topK: Math.max(1, Math.min(20, Number(body.topK))) } : {}),
    });
    sendJson(res, 200, result);
    return true;
  }
  const litDocMatch = pathname.match(/^\/api\/ai\/projects\/([^/]+)\/literature\/(lit-[a-zA-Z0-9_-]+)(?:\/(pdf|reading-position|extract-terms))?$/);
  if (litDocMatch) {
    const projectId = assertProjectId(decodeURIComponent(litDocMatch[1]));
    const docId = decodeURIComponent(litDocMatch[2]);
    const sub = litDocMatch[3] ?? '';
    if (sub === 'pdf' && method === 'GET') {
      const file = services.literature.readPdf(dataDir, projectId, docId);
      if (!file) throw new ApiError(404, 'literature-not-found', 'Literature document not found for this project.');
      sendBuffer(res, file.bytes, 'application/pdf', file.fileName || 'paper.pdf');
      return true;
    }
    if (sub === 'reading-position' && method === 'POST') {
      const body = await readJson<{ page?: number; offset?: number }>(req, 16 * 1024);
      const page = Math.max(1, Math.floor(Number(body.page) || 1));
      const result = services.literature.readingPosition(dataDir, projectId, docId, { page, ...(Number.isFinite(Number(body.offset)) ? { offset: Number(body.offset) } : {}) });
      if (!result) throw new ApiError(404, 'literature-not-found', 'Literature document not found for this project.');
      sendJson(res, 200, result);
      return true;
    }
    if (sub === 'extract-terms' && method === 'POST') {
      const result = await services.literature.extractTerms(dataDir, projectId, docId);
      sendJson(res, 200, result);
      return true;
    }
    if (!sub) {
      if (method === 'GET') {
        const detail = services.literature.detail(dataDir, projectId, docId, { pages: boolQuery(url, 'pages'), chunks: boolQuery(url, 'chunks') });
        if (!detail) throw new ApiError(404, 'literature-not-found', 'Literature document not found for this project.');
        sendJson(res, 200, detail);
        return true;
      }
      if (method === 'PATCH') {
        const patch = await readJson<Record<string, unknown>>(req, 128 * 1024);
        const result = services.literature.update(dataDir, projectId, docId, patch);
        if (!result) throw new ApiError(404, 'literature-not-found', 'Literature document not found for this project.');
        sendJson(res, 200, result);
        return true;
      }
      if (method === 'DELETE') {
        const result = services.literature.remove(dataDir, projectId, docId);
        if (!result) throw new ApiError(404, 'literature-not-found', 'Literature document not found for this project.');
        sendJson(res, 200, result);
        return true;
      }
    }
  }

  /* ----------------------------- terms ----------------------------- */
  const termsRootMatch = pathname.match(/^\/api\/ai\/projects\/([^/]+)\/terms$/);
  if (termsRootMatch) {
    const projectId = assertProjectId(decodeURIComponent(termsRootMatch[1]));
    if (method === 'GET') {
      sendJson(res, 200, services.terms.list(dataDir, projectId));
      return true;
    }
    if (method === 'POST') {
      const body = await readJson<Record<string, unknown>>(req, 256 * 1024);
      sendJson(res, 200, services.terms.create(dataDir, projectId, body));
      return true;
    }
    throw new ApiError(405, 'method-not-allowed', 'Use GET or POST for terms.');
  }
  const termsActionMatch = pathname.match(/^\/api\/ai\/projects\/([^/]+)\/terms\/(extract|consistency|import|export|merge)$/);
  if (termsActionMatch) {
    const projectId = assertProjectId(decodeURIComponent(termsActionMatch[1]));
    const action = termsActionMatch[2];
    if (action === 'extract' && method === 'POST') {
      const body = await readJson<{ literatureIds?: string[] }>(req, 64 * 1024);
      const result = await services.terms.extract(dataDir, projectId, Array.isArray(body.literatureIds) ? body.literatureIds.map(String) : undefined);
      sendJson(res, 200, result);
      return true;
    }
    if (action === 'consistency' && method === 'POST') {
      const body = await readJson<{ files?: { path: string; content: string }[] }>(req, MAX_JSON_BYTES);
      const files = Array.isArray(body.files) ? body.files.filter((f) => f && typeof f.path === 'string' && typeof f.content === 'string').slice(0, 40) : undefined;
      sendJson(res, 200, services.terms.consistency(dataDir, projectId, files));
      return true;
    }
    if (action === 'import' && method === 'POST') {
      const body = await readJson<{ format?: string; content?: string }>(req, MAX_JSON_BYTES);
      const format = body.format === 'json' ? 'json' : body.format === 'csv' ? 'csv' : null;
      if (!format || typeof body.content !== 'string') throw new ApiError(400, 'invalid-import', 'format (csv|json) and content are required.');
      sendJson(res, 200, services.terms.importTerms(dataDir, projectId, format, body.content));
      return true;
    }
    if (action === 'export' && method === 'GET') {
      const format = url.searchParams.get('format') === 'json' ? 'json' : 'csv';
      const result = services.terms.exportTerms(dataDir, projectId, format);
      sendText(res, result.content, format === 'json' ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8', { 'X-EasyTex-Filename': result.filename });
      return true;
    }
    if (action === 'merge' && method === 'POST') {
      const body = await readJson<{ sourceTermId?: string; targetTermId?: string }>(req, 32 * 1024);
      if (!body.sourceTermId || !body.targetTermId) throw new ApiError(400, 'merge-ids-required', 'sourceTermId and targetTermId are required.');
      sendJson(res, 200, services.terms.merge(dataDir, projectId, String(body.sourceTermId), String(body.targetTermId)));
      return true;
    }
  }
  const termReviewMatch = pathname.match(/^\/api\/ai\/projects\/([^/]+)\/terms\/([^/]+)\/review$/);
  if (termReviewMatch && method === 'POST') {
    const projectId = assertProjectId(decodeURIComponent(termReviewMatch[1]));
    const termId = decodeURIComponent(termReviewMatch[2]);
    const body = await readJson<Record<string, unknown>>(req, 64 * 1024);
    const action = body.action === 'approve' || body.action === 'reject' || body.action === 'merge' || body.action === 'pending' ? body.action : null;
    if (!action) throw new ApiError(400, 'invalid-review-action', 'action must be approve, reject, pending or merge.');
    sendJson(res, 200, services.terms.review(dataDir, projectId, termId, {
      action,
      ...(typeof body.targetTermId === 'string' ? { targetTermId: body.targetTermId } : {}),
      ...(typeof body.chinese === 'string' ? { chinese: body.chinese } : {}),
      ...(typeof body.preferredTranslation === 'string' ? { preferredTranslation: body.preferredTranslation } : {}),
      ...(Array.isArray(body.aliases) ? { aliases: body.aliases.map(String) } : {}),
      ...(typeof body.notes === 'string' ? { notes: body.notes } : {}),
      ...(Number.isFinite(Number(body.expectedVersion)) ? { expectedVersion: Number(body.expectedVersion) } : {}),
    }));
    return true;
  }
  const termMatch = pathname.match(/^\/api\/ai\/projects\/([^/]+)\/terms\/([^/]+)$/);
  if (termMatch && method === 'PATCH') {
    const projectId = assertProjectId(decodeURIComponent(termMatch[1]));
    const termId = decodeURIComponent(termMatch[2]);
    const patch = await readJson<Record<string, unknown>>(req, 256 * 1024);
    sendJson(res, 200, services.terms.update(dataDir, projectId, termId, patch));
    return true;
  }

  /* ----------------------------- bilingual drafts ----------------------------- */
  const biRootMatch = pathname.match(/^\/api\/ai\/projects\/([^/]+)\/bilingual$/);
  if (biRootMatch) {
    const projectId = assertProjectId(decodeURIComponent(biRootMatch[1]));
    if (method === 'GET') {
      sendJson(res, 200, { drafts: services.bilingual.list(dataDir, projectId) });
      return true;
    }
    if (method === 'POST') {
      const body = await readJson<BilingualDraftUpsert>(req, 2 * 1024 * 1024);
      sendJson(res, 200, services.bilingual.save(dataDir, projectId, body));
      return true;
    }
    throw new ApiError(405, 'method-not-allowed', 'Use GET or POST for bilingual drafts.');
  }
  const biMatch = pathname.match(/^\/api\/ai\/projects\/([^/]+)\/bilingual\/([^/]+)$/);
  if (biMatch && method === 'DELETE') {
    const projectId = assertProjectId(decodeURIComponent(biMatch[1]));
    sendJson(res, 200, services.bilingual.remove(dataDir, projectId, decodeURIComponent(biMatch[2])));
    return true;
  }

  notFound();
}
