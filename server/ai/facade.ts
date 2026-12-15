/**
 * EasyTex V0.4 — route facade types. Routes talk only to this interface; wiring
 * binds concrete peer modules (modelService, tools, writingService, literature
 * store, terminology, plans) so integration details stay in one place.
 */
import type {
  AiConfigState,
  AiConfigUpdateRequest,
  AiKeyRequest,
  AiTestConnectionRequest,
  AiTestConnectionResponse,
  BilingualDraft,
  BilingualDraftUpsert,
  CompileAssistRequest,
  DocumentChunk,
  DocumentPageText,
  LiteratureDocument,
  LiteratureSearchResponse,
  LiteratureUploadResponse,
  TermConsistencyReport,
  TermExtractionResult,
  TermImportResult,
  TermRecord,
  TermReviewStatus,
  WritingRequest,
  WritingResult,
  AiPlanApplyRequest,
  AiPlanApplyResponse,
  AiEditPlan,
} from '../../shared/aiContracts';
import type { AiOrchestratorRuntime } from './orchestrator';

export interface LiteratureUploadMeta {
  fileName: string;
  bytes: Buffer;
  title?: string;
  authors?: string[];
  year?: number;
  venue?: string;
  doi?: string;
  referenceId?: string;
  tags?: string[];
}

export interface AiPlanConfirmDirectionsInput {
  projectId: string;
  planId: string;
  confirmedDirections: Record<string, 'max' | 'min' | 'none'>;
  autoTrial?: boolean;
}

export type { AiPlanConfirmDirectionsResult } from '../../shared/aiContracts';
import type { AiPlanConfirmDirectionsResult } from '../../shared/aiContracts';

export interface AiRouteServices {
  runtime: AiOrchestratorRuntime;
  config: {
    getState(): Promise<AiConfigState> | AiConfigState;
    updateConfigs(req: AiConfigUpdateRequest): Promise<AiConfigState> | AiConfigState;
    setSessionKey(req: AiKeyRequest): Promise<AiConfigState> | AiConfigState;
    clearSessionKey(configId: string): Promise<AiConfigState> | AiConfigState;
    testConnection(req: AiTestConnectionRequest): Promise<AiTestConnectionResponse>;
  };
  plans: {
    list(dataDir: string, projectId: string): Promise<AiEditPlan[]> | AiEditPlan[];
    get(dataDir: string, projectId: string, planId: string): Promise<AiEditPlan | null> | AiEditPlan | null;
    apply(dataDir: string, compiler: unknown, planId: string, req: AiPlanApplyRequest): Promise<AiPlanApplyResponse>;
    discard(dataDir: string, compiler: unknown, planId: string, projectId: string): Promise<{ ok: boolean; plan: AiEditPlan | null; error?: unknown }>;
    confirmDirections(dataDir: string, compiler: unknown, input: AiPlanConfirmDirectionsInput): Promise<AiPlanConfirmDirectionsResult>;
  };
  writing: {
    run(req: WritingRequest): Promise<WritingResult>;
    compileAssist(req: CompileAssistRequest): Promise<WritingResult>;
  };
  literature: {
    list(dataDir: string, projectId: string): LiteratureDocument[];
    upload(dataDir: string, projectId: string, meta: LiteratureUploadMeta): Promise<LiteratureUploadResponse> | LiteratureUploadResponse;
    detail(dataDir: string, projectId: string, docId: string, include: { pages?: boolean; chunks?: boolean }): { document: LiteratureDocument; pages?: DocumentPageText[]; chunks?: DocumentChunk[] } | null;
    readPdf(dataDir: string, projectId: string, docId: string): { bytes: Buffer; fileName: string } | null;
    update(dataDir: string, projectId: string, docId: string, patch: Record<string, unknown>): { document: LiteratureDocument } | null;
    readingPosition(dataDir: string, projectId: string, docId: string, position: { page: number; offset?: number }): { document: LiteratureDocument } | null;
    remove(dataDir: string, projectId: string, docId: string): { ok: boolean; documentId: string; removedChunks: number } | null;
    search(dataDir: string, projectId: string, query: string, options?: { literatureIds?: string[]; topK?: number }): LiteratureSearchResponse;
    extractTerms(dataDir: string, projectId: string, docId: string): Promise<TermExtractionResult & { document?: LiteratureDocument; candidates?: TermRecord[]; created?: number; updated?: number }> | (TermExtractionResult & { document?: LiteratureDocument; candidates?: TermRecord[]; created?: number; updated?: number });
  };
  terms: {
    list(dataDir: string, projectId: string): { terms: TermRecord[]; conflicts: { kind: string; message: string; termIds: string[] }[] };
    create(dataDir: string, projectId: string, input: Record<string, unknown>): { term: TermRecord; terms?: TermRecord[] };
    update(dataDir: string, projectId: string, termId: string, patch: Record<string, unknown>): { term: TermRecord; terms?: TermRecord[] };
    review(dataDir: string, projectId: string, termId: string, input: { action: 'approve' | 'reject' | 'pending' | 'merge'; targetTermId?: string; chinese?: string; preferredTranslation?: string; aliases?: string[]; notes?: string; expectedVersion?: number }): { terms: TermRecord[]; conflicts?: { kind: string; message: string; termIds: string[] }[] };
    merge(dataDir: string, projectId: string, sourceTermId: string, targetTermId: string): { terms: TermRecord[]; conflicts?: { kind: string; message: string; termIds: string[] }[] };
    extract(dataDir: string, projectId: string, literatureIds?: string[]): Promise<TermExtractionResult> | TermExtractionResult;
    consistency(dataDir: string, projectId: string, files?: { path: string; content: string }[]): TermConsistencyReport;
    importTerms(dataDir: string, projectId: string, format: 'csv' | 'json', content: string): TermImportResult;
    exportTerms(dataDir: string, projectId: string, format: 'csv' | 'json'): { format: 'csv' | 'json'; content: string; filename: string };
  };
  bilingual: {
    list(dataDir: string, projectId: string): BilingualDraft[];
    save(dataDir: string, projectId: string, draft: BilingualDraftUpsert): { draft: BilingualDraft; drafts: BilingualDraft[] };
    remove(dataDir: string, projectId: string, draftId: string): { ok: boolean; drafts: BilingualDraft[] };
  };
  cleanupProject(dataDir: string, projectId: string): void;
}
