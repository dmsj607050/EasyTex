/**
 * EasyTex V0.4 — integration wiring between the AI HTTP router/orchestrator and
 * the concrete peer modules (model service, tools/plans, literature store,
 * knowledge base, terminology, writing service). Keeping this binding in one
 * place keeps routes and orchestrator testable and project-isolated.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ApiError, assertProjectId } from '../paths';
import type { CompilerService } from '../compiler';
import { createModelService } from './modelService';
import {
  confirmPlanDirections,
  executeTool,
  listToolDefinitions,
  toolSchemasForModel,
} from './tools';
import {
  applyPlan,
  discardPlan,
  getPlan,
  listPlans,
} from './plans';
import {
  deleteLiterature,
  getLiterature,
  getLiteratureChunks,
  getLiteraturePages,
  getLiteraturePdfPath,
  listLiterature,
  saveLiteraturePdf,
  updateLiterature,
  updateReadingPosition,
} from './literatureStore';
import { searchLiterature } from './knowledgeBase';
import {
  checkTermConsistency,
  detectProjectTermConflicts,
  exportTerms,
  extractTermCandidates,
  getTerm,
  importTerms,
  listTerms,
  mergeTerms,
  reviewTerm,
  saveTerm,
} from './terminology';
import type {
  AiConfigState,
  AiConfigUpdateRequest,
  AiTestConnectionRequest,
  AiTestConnectionResponse,
  BilingualDraft,
  BilingualDraftUpsert,
  CompileAssistRequest,
  LiteratureDocument,
  TermRecord,
  WritingRequest,
  WritingResult,
} from '../../shared/aiContracts';
import type { AiRouteServices, LiteratureUploadMeta } from './facade';
import { handleCompileAssist, runWritingWithPlan, type AiOrchestratorRuntime } from './orchestrator';

const AI_DIR = 'ai';
const PROJECTS_DIR = 'projects';

function aiProjectRoot(dataDir: string, projectIdInput: string): string {
  const projectId = assertProjectId(projectIdInput);
  return path.resolve(dataDir, AI_DIR, PROJECTS_DIR, projectId);
}

export function cleanAiProjectData(dataDir: string, projectIdInput: string): void {
  const projectId = assertProjectId(projectIdInput);
  const root = aiProjectRoot(dataDir, projectId);
  // Guard: never remove anything outside <dataDir>/ai/projects/<projectId>.
  const base = path.resolve(dataDir, AI_DIR, PROJECTS_DIR);
  if (!root.startsWith(base + path.sep)) return;
  try {
    if (fs.existsSync(root)) fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* best-effort cleanup; project deletion must still succeed */
  }
}

function termsWithConflicts(dataDir: string, projectId: string): { terms: TermRecord[]; conflicts: { kind: string; message: string; termIds: string[] }[] } {
  const terms = listTerms(dataDir, projectId, { includeMerged: false, includeRejected: true });
  const conflicts = detectProjectTermConflicts(dataDir, projectId).map((conflict) => ({ kind: conflict.kind, message: conflict.message, termIds: conflict.termIds }));
  return { terms, conflicts };
}

export function createAiRouteServices(dataDir: string, compiler: CompilerService): AiRouteServices {
  // Fresh data dirs start in explicit demo mode (empty config list); the user
  // adds a real/test model in Settings, or tests seed eastex-test explicitly.
  const modelService = createModelService({ dataDir });

  const modelGateway: AiOrchestratorRuntime['model'] = {
    async active() {
      const config = modelService.resolveActiveConfig();
      if (!config) return null;
      return { config, isTest: config.provider === 'eastex-test' };
    },
    capabilities(config) {
      return modelService.getProvider(config.provider).capabilities(config);
    },
    chat(req) {
      return modelService.chatWithConfig(req);
    },
    stream(req) {
      return modelService.streamWithConfig(req);
    },
    getConfigState() {
      return modelService.getConfigState();
    },
    updateConfigs(req: AiConfigUpdateRequest): AiConfigState {
      return modelService.updateConfigs(req);
    },
    setSessionKey(req): AiConfigState {
      return modelService.setSessionKeyState(req.configId, req.apiKey);
    },
    clearSessionKey(configId: string): AiConfigState {
      return modelService.clearSessionKeyState(configId);
    },
    testConnection(req: AiTestConnectionRequest): Promise<AiTestConnectionResponse> {
      return modelService.testConnection(req);
    },
  };

  const toolGateway: AiOrchestratorRuntime['tools'] = {
    definitions() {
      return listToolDefinitions();
    },
    schemas(names) {
      return toolSchemasForModel(names && names.length ? names : undefined);
    },
    execute(req) {
      return executeTool(dataDir, compiler, req);
    },
  };

  // Writing gateway is bound to writingService once it lands; routes that need
  // it fail with a clear 503 rather than crashing the whole AI service.
  const writingGateway: AiOrchestratorRuntime['writing'] = {
    async run(req: WritingRequest): Promise<WritingResult> {
      const mod = await import('./writingBridge');
      return mod.runWritingBridge(dataDir, compiler, modelService, req);
    },
  };

  const runtime: AiOrchestratorRuntime = {
    dataDir,
    compiler,
    model: modelGateway,
    tools: toolGateway,
    writing: writingGateway,
  };

  return {
    runtime,
    config: {
      getState: () => modelService.getConfigState(),
      updateConfigs: (req) => modelService.updateConfigs(req),
      setSessionKey: (req) => modelService.setSessionKeyState(req.configId, req.apiKey),
      clearSessionKey: (configId) => modelService.clearSessionKeyState(configId),
      testConnection: (req) => modelService.testConnection(req),
    },
    plans: {
      list: (dir, projectId) => listPlans(dir, projectId, { limit: 20 }),
      get: (dir, projectId, planId) => getPlan(dir, projectId, planId),
      apply: async (dir, _compiler, planId, req) => {
        const result = await applyPlan(dir, compiler, planId, {
          projectId: req.projectId,
          confirm: req.confirm === true,
          ...(req.confirmedDirections ? { confirmedDirections: req.confirmedDirections } : {}),
        });
        return result;
      },
      discard: async (dir, _compiler, planId, projectId) => {
        const result = await discardPlan(dir, planId, { projectId, removeCandidate: true });
        return { ...result, plan: result.plan ?? null };
      },
      confirmDirections: async (dir, _compiler, input) => {
        const result = await confirmPlanDirections(dir, compiler, {
          projectId: input.projectId,
          planId: input.planId,
          confirmedDirections: input.confirmedDirections,
          autoTrial: input.autoTrial !== false,
        });
        return {
          ok: result.ok,
          plan: result.plan ?? null,
          ...(result.trial !== undefined ? { trial: result.trial } : {}),
          ...(result.supersededPlanId ? { supersededPlanId: result.supersededPlanId } : {}),
          warnings: result.warnings ?? [],
          ...(result.error ? { error: result.error } : {}),
        } as never;
      },
    },
    writing: {
      run: (req) => runWritingWithPlan(req, runtime),
      compileAssist: (req: CompileAssistRequest) => handleCompileAssist(req, runtime),
    },
    literature: {
      list: (dir, projectId) => listLiterature(dir, projectId),
      upload: async (dir, projectId, meta: LiteratureUploadMeta) =>
        saveLiteraturePdf(dir, projectId, {
          fileName: meta.fileName,
          bytes: meta.bytes,
          ...(meta.title ? { title: meta.title } : {}),
          ...(meta.authors ? { authors: meta.authors } : {}),
          ...(meta.year ? { year: meta.year } : {}),
          ...(meta.venue ? { venue: meta.venue } : {}),
          ...(meta.doi ? { doi: meta.doi } : {}),
          ...(meta.tags ? { tags: meta.tags } : {}),
          ...(meta.referenceId ? { linkedReferenceId: meta.referenceId } : {}),
        }),
      detail: (dir, projectId, docId, include) => {
        const document = getLiterature(dir, projectId, docId);
        if (!document) return null;
        return {
          document,
          ...(include.pages ? { pages: getLiteraturePages(dir, projectId, docId) } : {}),
          ...(include.chunks ? { chunks: getLiteratureChunks(dir, projectId, docId) } : {}),
        };
      },
      readPdf: (dir, projectId, docId) => {
        const document = getLiterature(dir, projectId, docId);
        if (!document) return null;
        const abs = getLiteraturePdfPath(dir, projectId, docId);
        if (!fs.existsSync(abs)) return null;
        return { bytes: fs.readFileSync(abs), fileName: document.fileName || document.title + '.pdf' };
      },
      update: (dir, projectId, docId, patch) => {
        const document = updateLiterature(dir, projectId, docId, patch as never);
        return { document };
      },
      readingPosition: (dir, projectId, docId, position) => {
        const document = updateReadingPosition(dir, projectId, docId, { page: position.page, ...(position.offset !== undefined ? { offset: position.offset } : {}) } as never);
        return { document };
      },
      remove: (dir, projectId, docId) => {
        const document = getLiterature(dir, projectId, docId);
        if (!document) return null;
        const result = deleteLiterature(dir, projectId, docId);
        return { ok: result.deleted, documentId: docId, removedChunks: document.chunkCount };
      },
      search: (dir, projectId, query, options) => searchLiterature(dir, projectId, query, options ?? {}),
      extractTerms: async (dir, projectId, docId) => {
        const document = getLiterature(dir, projectId, docId);
        if (!document) throw new ApiError(404, 'literature-not-found', 'Literature document not found for this project.');
        if (document.textStatus !== 'ok') {
          throw new ApiError(409, 'literature-not-extractable', document.textStatus === 'needs-ocr' ? 'This PDF appears to be scanned (no extractable text); OCR is required before term extraction.' : 'Text extraction is unavailable for this document.');
        }
        const result = await extractTermCandidates(dir, projectId, { literatureIds: [docId], persist: true });
        const conflicts = detectProjectTermConflicts(dir, projectId).map((conflict) => ({ kind: conflict.kind, message: conflict.message, termIds: conflict.termIds }));
        return { ...result, document, candidates: result.candidates, conflicts } as never;
      },
    },
    terms: {
      list: (dir, projectId) => termsWithConflicts(dir, projectId),
      create: (dir, projectId, input) => {
        const term = saveTerm(dir, projectId, {
          ...(input as Record<string, unknown>),
          origin: (input.origin as never) ?? 'user',
          reviewStatus: (input.reviewStatus as never) ?? 'approved',
        } as never);
        return { term, terms: listTerms(dir, projectId, { includeMerged: false, includeRejected: true }) };
      },
      update: (dir, projectId, termId, patch) => {
        const existing = getTerm(dir, projectId, termId);
        if (!existing) throw new ApiError(404, 'term-not-found', 'Term not found: ' + termId);
        const term = saveTerm(dir, projectId, { ...(patch as Record<string, unknown>), termId, origin: (patch.origin as never) ?? existing.origin } as never);
        return { term, terms: listTerms(dir, projectId, { includeMerged: false, includeRejected: true }) };
      },
      review: (dir, projectId, termId, input) => {
        const result = reviewTerm(dir, projectId, termId, {
          action: input.action,
          ...(input.targetTermId ? { targetTermId: input.targetTermId } : {}),
          ...(input.chinese !== undefined ? { chinese: input.chinese } : {}),
          ...(input.preferredTranslation !== undefined ? { preferredTranslation: input.preferredTranslation } : {}),
          ...(input.aliases ? { addAliases: input.aliases } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
        });
        const terms = listTerms(dir, projectId, { includeMerged: false, includeRejected: true });
        const conflicts = detectProjectTermConflicts(dir, projectId).map((conflict) => ({ kind: conflict.kind, message: conflict.message, termIds: conflict.termIds }));
        return { terms, conflicts, ...(result.term ? { term: result.term } : {}), ...(result.target ? { target: result.target } : {}) } as never;
      },
      merge: (dir, projectId, sourceTermId, targetTermId) => {
        mergeTerms(dir, projectId, sourceTermId, targetTermId);
        const terms = listTerms(dir, projectId, { includeMerged: false, includeRejected: true });
        const conflicts = detectProjectTermConflicts(dir, projectId).map((conflict) => ({ kind: conflict.kind, message: conflict.message, termIds: conflict.termIds }));
        return { terms, conflicts };
      },
      extract: (dir, projectId, literatureIds) =>
        extractTermCandidates(dir, projectId, {
          ...(literatureIds && literatureIds.length ? { literatureIds } : {}),
          persist: true,
        }),
      consistency: (dir, projectId, files) =>
        checkTermConsistency(dir, projectId, {
          ...(files ? { files: files.map((f) => ({ path: f.path, content: f.content })) } : {}),
        }),
      importTerms: (dir, projectId, format, content) => importTerms(dir, projectId, format, content) as never,
      exportTerms: (dir, projectId, format) => {
        const result = exportTerms(dir, projectId, format);
        return { format: result.format, content: result.content, filename: result.filename };
      },
    },
    bilingual: {
      list: (dir, projectId) => {
        // Bound through the writing bridge when available.
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        return listBilingualDraftsSync(dir, projectId);
      },
      save: (dir, projectId, draft) => saveBilingualDraftSync(dir, projectId, draft),
      remove: (dir, projectId, draftId) => removeBilingualDraftSync(dir, projectId, draftId),
    },
    cleanupProject: (dir, projectId) => cleanAiProjectData(dir, projectId),
  };
}

/* Bilingual draft endpoints are implemented by writingService (server/ai/writingBridge.ts
 * exposes thin sync wrappers once the module lands). Declared here as local
 * placeholders so the router compiles before that module is present. */
import { listBilingualDraftsSync, removeBilingualDraftSync, saveBilingualDraftSync } from './writingBridge';
