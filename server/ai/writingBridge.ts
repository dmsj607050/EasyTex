/**
 * EasyTex V0.4 — writing bridge.
 *
 * Adapts the writing service to the AI runtime: model adapter + terminology
 * prompt + verified literature excerpts + project file reads, and exposes the
 * bilingual draft CRUD endpoints. Kept separate so wiring.ts stays stable.
 */
import fs from 'node:fs';
import type { CompilerService } from '../compiler';
import type { ModelService } from './modelService';
import type {
  AiEditPlan,
  BilingualDraft,
  BilingualDraftUpsert,
  ChatRequest,
  ChatResponse,
  ModelProviderId,
  SourceCitation,
  WritingModelInfo,
  WritingRequest,
  WritingResult,
} from '../../shared/aiContracts';
import {
  deleteBilingualDraft,
  listBilingualDrafts,
  runWriting,
  saveBilingualDraft,
  type WritingDeps,
} from './writingService';
import { promptTerms } from './terminology';
import { retrieveForContext } from './knowledgeBase';
import { readProjectTextFile } from '../projectFiles';

function resolveModelInfo(modelService: ModelService, configId?: string): WritingModelInfo {
  try {
    const info = modelService.getModelInfo(configId ?? modelService.resolveActiveConfig()?.id ?? null);
    if (info) return info;
  } catch {
    /* fall through */
  }
  return { provider: 'none' as ModelProviderId, model: '', isTest: false, simulated: false };
}

export function buildWritingDeps(dataDir: string, _compiler: CompilerService, modelService: ModelService, projectId: string): WritingDeps {
  return {
    dataDir,
    model: {
      chat(request: ChatRequest, configId?: string): Promise<ChatResponse> {
        return modelService.chatWithConfig({ ...request, ...(configId ? { configId } : {}) });
      },
      resolveModelInfo(configId?: string): WritingModelInfo {
        return resolveModelInfo(modelService, configId);
      },
    },
    readFile(file: string): string | null {
      try {
        return readProjectTextFile(dataDir, projectId, file);
      } catch {
        return null;
      }
    },
    terms(input) {
      try {
        const result = promptTerms(input.dataDir, input.projectId, {
          focusText: input.focusText,
          locale: input.locale,
          maxTerms: 24,
          includePending: true,
          pendingLimit: 8,
        });
        if (!result || !result.text) return null;
        return { text: result.text, confirmedCount: result.stats.confirmed, pendingCount: result.stats.pending };
      } catch {
        return null;
      }
    },
    literature(input) {
      try {
        if (!input.literatureIds.length) return null;
        const result = retrieveForContext(input.dataDir, input.projectId, input.query, {
          literatureIds: input.literatureIds,
          topK: 4,
          maxChars: 2800,
        });
        if (!result || !result.text) return null;
        const citations: SourceCitation[] = (result.citations ?? []).map((citation) => ({
          kind: 'literature' as const,
          id: citation.chunkId,
          label: citation.literatureTitle,
          detail: 'p.' + citation.page + (citation.section ? ' · ' + citation.section : ''),
          verified: citation.verified,
          literatureId: citation.literatureId,
          literatureTitle: citation.literatureTitle,
          page: citation.page,
          chunkId: citation.chunkId,
          snippet: citation.quote,
          ...(citation.verified ? {} : { note: citation.reason ?? '文献片段未通过校验。' }),
        }));
        return { text: result.text, citations };
      } catch {
        return null;
      }
    },
  };
}

export async function runWritingBridge(
  dataDir: string,
  compiler: CompilerService,
  modelService: ModelService,
  req: WritingRequest,
): Promise<WritingResult> {
  const deps = buildWritingDeps(dataDir, compiler, modelService, String(req.projectId ?? ''));
  return runWriting(req, deps);
}

export function listBilingualDraftsSync(dataDir: string, projectId: string): BilingualDraft[] {
  return listBilingualDrafts(dataDir, projectId);
}

export function saveBilingualDraftSync(dataDir: string, projectId: string, draft: BilingualDraftUpsert): { draft: BilingualDraft; drafts: BilingualDraft[] } {
  const saved = saveBilingualDraft(dataDir, projectId, draft);
  const drafts = listBilingualDrafts(dataDir, projectId);
  // saveBilingualDraft returns the saved draft (or {draft, drafts}); normalize.
  const savedDraft = (saved as unknown as { draft?: BilingualDraft }).draft ?? (saved as unknown as BilingualDraft);
  return { draft: savedDraft, drafts };
}

export function removeBilingualDraftSync(dataDir: string, projectId: string, draftId: string): { ok: boolean; drafts: BilingualDraft[] } {
  const result = deleteBilingualDraft(dataDir, projectId, draftId);
  const drafts = listBilingualDrafts(dataDir, projectId);
  return { ok: Boolean((result as unknown as { deleted?: boolean; ok?: boolean }).deleted ?? (result as unknown as { ok?: boolean }).ok ?? true), drafts };
}

export type { AiEditPlan, ChatRequest, ChatResponse, ModelProviderId, WritingModelInfo };
// Keep fs referenced for tree-shaking/type compatibility when adapters change.
void fs;
