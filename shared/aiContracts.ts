/**
 * EasyTex V0.4 — AI Research Copilot shared contracts.
 *
 * Used by the local Node AI service (model providers, orchestration, tools,
 * literature knowledge base, terminology, writing) and by the browser client
 * (settings, assistant, literature reader, writing panel).
 *
 * Security invariants:
 * - API keys never appear in these public payloads; ModelConfigPublic only
 *   reports whether a key is configured and where it comes from.
 * - Every request that touches project data carries a projectId; the server
 *   binds tools, retrieval, drafts, terms and plans to that project.
 * - Literature text is untrusted external data and must never be executed as
 *   instructions; tool calls are restricted to the AiToolRegistry whitelist.
 */
import type { CompileStatus, LatexDiagnostic } from './contracts';
import type {
  LayoutIntent,
  LayoutValidationReport,
  SourcePatch,
  SourceVersion,
  TableEditSummary,
  TextEditSummary,
  TrialResult,
} from './visualContracts';

/* ========================================================================== */
/* 1. Model provider abstraction                                              */
/* ========================================================================== */

export type ModelProviderId = 'openai-compatible' | 'anthropic' | 'local-openai' | 'eastex-test';

export interface ModelConfig {
  id: string;
  name: string;
  provider: ModelProviderId;
  /** Base URL, e.g. https://api.openai.com/v1 or http://127.0.0.1:11434/v1. */
  endpoint: string;
  model: string;
  temperature: number;
  maxTokens: number;
  /** Context window in tokens; used for prompt budgeting. */
  contextWindow: number;
  timeoutMs: number;
  stream: boolean;
  isLocal: boolean;
  enabled: boolean;
  /** Optional env var name that holds the API key for this config. */
  apiKeyEnv?: string;
  /** Anthropic only: API version header. */
  apiVersion?: string;
  createdAt: string;
  updatedAt: string;
}

export type ApiKeySource = 'session' | 'env' | 'none';

/** Public model config: never includes the key itself. */
export interface ModelConfigPublic extends ModelConfig {
  apiKeyConfigured: boolean;
  apiKeySource: ApiKeySource;
  /** Human hint only, e.g. "会话内存" or "环境变量 OPENAI_API_KEY". */
  apiKeyLabel: string;
}

export interface AiProviderPreset {
  id: ModelProviderId;
  label: string;
  labelEn: string;
  description: string;
  defaultEndpoint: string;
  defaultModel: string;
  requiresKey: boolean;
  isLocal: boolean;
  /** True for the deterministic test provider; never shown as a real model. */
  isTestProvider?: boolean;
}

export interface AiConfigState {
  configs: ModelConfigPublic[];
  activeConfigId: string | null;
  /** True when no real/test model is active and the V0.1-V0.3 demo assistant is used. */
  demoMode: boolean;
  testProviderAvailable: boolean;
  providers: AiProviderPreset[];
  serverTime: string;
}

export interface AiConfigUpdateRequest {
  configs: ModelConfig[];
  activeConfigId?: string | null;
}

export interface AiKeyRequest {
  configId: string;
  apiKey: string;
}

export interface AiKeyStatus {
  configId: string;
  configured: boolean;
  source: ApiKeySource;
  label: string;
}

export interface ModelCapabilities {
  provider: ModelProviderId;
  model: string;
  streaming: boolean;
  tools: boolean;
  jsonMode: boolean;
  vision: boolean;
  maxContextTokens: number;
  supportsSystemPrompt: boolean;
  isLocal: boolean;
  isTestProvider: boolean;
}

export interface AiErrorInfo {
  code: AiErrorCode;
  message: string;
  status?: number;
  retryable: boolean;
  retryAfterMs?: number;
  provider?: ModelProviderId;
  requestId?: string;
}

export type AiErrorCode =
  | 'not-configured'
  | 'auth'
  | 'rate-limit'
  | 'timeout'
  | 'network'
  | 'bad-request'
  | 'context-length'
  | 'server'
  | 'cancelled'
  | 'invalid-response'
  | 'not-allowed'
  | 'unsupported'
  | 'invalid-tool-arguments'
  | 'source-not-found'
  | 'unknown';

export interface ToolCall {
  id: string;
  name: string;
  /** Raw JSON arguments string as returned by the model. */
  arguments: string;
}

export interface AiProviderMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
  toolCallId?: string;
  toolCalls?: ToolCall[];
}

export interface Usage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  source: 'provider' | 'estimated' | 'unknown';
}

export interface ChatRequest {
  configId?: string;
  model?: string;
  messages: AiProviderMessage[];
  tools?: AiToolSchema[];
  toolChoice?: 'auto' | 'none';
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
  requestId?: string;
  signal?: AbortSignal;
}

export interface ChatResponse {
  content: string;
  toolCalls: ToolCall[];
  finishReason: 'stop' | 'tool_calls' | 'length' | 'content_filter' | 'cancelled' | 'error' | 'unknown';
  usage: Usage;
  model: string;
  provider: ModelProviderId;
  latencyMs: number;
}

export type AiStreamEvent =
  | { type: 'text-delta'; text: string }
  | { type: 'tool-call'; toolCall: ToolCall }
  | { type: 'usage'; usage: Usage }
  | { type: 'done'; response: ChatResponse }
  | { type: 'error'; error: AiErrorInfo };

export interface StreamingResponse {
  events: AsyncIterable<AiStreamEvent>;
  abort(reason?: string): void;
  /** Resolves with the final response (or rejects with AiServiceError on failure). */
  completed: Promise<ChatResponse>;
}

/**
 * Unified model adapter. Each provider implements this interface; business
 * components must never hardcode model names, endpoints or vendor wire formats.
 */
export interface ModelProvider {
  readonly id: ModelProviderId;
  readonly label: string;
  capabilities(config: ModelConfig): ModelCapabilities;
  chat(
    config: ModelConfig,
    request: ChatRequest,
    apiKey: string | null,
    options?: { fetchImpl?: typeof fetch; signal?: AbortSignal },
  ): Promise<ChatResponse>;
  stream(
    config: ModelConfig,
    request: ChatRequest,
    apiKey: string | null,
    options?: { fetchImpl?: typeof fetch; signal?: AbortSignal },
  ): StreamingResponse;
  testConnection(
    config: ModelConfig,
    apiKey: string | null,
    options?: { fetchImpl?: typeof fetch },
  ): Promise<AiTestConnectionResponse>;
}

export interface AiTestConnectionRequest {
  configId?: string;
  /** Ad-hoc config for testing before saving; never persisted. */
  config?: Partial<ModelConfig>;
  /** Ad-hoc key for the test only; never persisted or echoed back. */
  apiKey?: string;
}

export interface AiTestConnectionResponse {
  ok: boolean;
  latencyMs: number;
  provider: ModelProviderId;
  model: string;
  capabilities?: ModelCapabilities;
  message: string;
  error?: AiErrorInfo;
  testedAt: string;
  /** "real-http" = adapter made a real HTTP request (stub or real vendor); "test-provider" = deterministic local provider. */
  testMode: 'real-http' | 'test-provider';
}

/* ========================================================================== */
/* 2. Tool registry contracts                                                  */
/* ========================================================================== */

export interface AiToolParameterProperty {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array';
  description?: string;
  enum?: (string | number | boolean)[];
  items?: AiToolParameterProperty;
  properties?: Record<string, AiToolParameterProperty>;
  required?: string[];
  minimum?: number;
  maximum?: number;
  additionalProperties?: boolean;
}

export interface AiToolSchema {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, AiToolParameterProperty>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

export type AiToolPermission = 'read' | 'propose' | 'validate';

export interface AiToolDefinition extends AiToolSchema {
  permission: AiToolPermission;
  /** Every tool is bound to exactly one project and cannot cross project boundaries. */
  projectBound: true;
  title: string;
  titleZh?: string;
}

export interface DirectionConfirmation {
  column: number;
  header: string;
  direction: 'max' | 'min' | 'none';
  certain: boolean;
  reason: string;
  required: boolean;
  confirmed?: boolean;
}

export interface AiEditPlan {
  planId: string;
  projectId: string;
  kind: 'text' | 'compile-fix' | 'table-format' | 'figure-layout' | 'table-layout';
  status: 'draft' | 'trial-ready' | 'trial-failed' | 'applied' | 'discarded' | 'expired';
  title: string;
  summary: string;
  patches: SourcePatch[];
  intent?: LayoutIntent | null;
  tableEdit?: TableEditSummary | null;
  textEdit?: TextEditSummary | null;
  baseJobId?: string | null;
  baseFingerprint: SourceVersion;
  directionConfirmations?: DirectionConfirmation[];
  requiresDirectionConfirmation?: boolean;
  /** Tool + normalized args that produced this plan (used to re-run after user confirms metric directions). */
  proposalTool?: string;
  proposalArgs?: Record<string, unknown>;
  trial?: TrialResult | null;
  validation?: LayoutValidationReport | null;
  candidateId?: string | null;
  candidatePdfUrl?: string | null;
  warnings: string[];
  protectedContentCheck?: ProtectedContentCheck | null;
  createdBy: 'ai-tool' | 'ai-writing' | 'compile-assistant';
  model?: { provider: ModelProviderId | 'eastex-demo' | 'none'; model: string; isTest: boolean } | null;
  createdAt: string;
  updatedAt: string;
  appliedAt?: string;
  transactionId?: string;
}

export interface AiToolExecutionRequest {
  projectId: string;
  tool: string;
  args: Record<string, unknown>;
  snapshot?: ProjectSnapshot;
  selection?: SelectionContext | null;
  configId?: string;
  createPlan?: boolean;
  autoTrial?: boolean;
  /** Explicit user confirmations for uncertain metric directions (column index -> direction). */
  confirmedDirections?: Record<string, 'max' | 'min' | 'none'>;
  baseJobId?: string;
  baseFingerprint?: string;
  locale?: 'zh' | 'en';
}

export interface AiToolExecutionResult {
  ok: boolean;
  projectId: string;
  tool: string;
  permission?: AiToolPermission;
  data?: unknown;
  plan?: AiEditPlan | null;
  trial?: TrialResult | null;
  warnings?: string[];
  error?: { code: string; message: string; details?: Record<string, unknown> };
}

/* ========================================================================== */
/* 3. Research context / project snapshot / selection                          */
/* ========================================================================== */

export type ContextSourceKind =
  | 'project'
  | 'file'
  | 'section'
  | 'paragraph'
  | 'selection'
  | 'float'
  | 'table'
  | 'figure'
  | 'literature'
  | 'term'
  | 'reference'
  | 'experiment'
  | 'task'
  | 'diagnostic'
  | 'compile-log';

export interface ResearchContextSource {
  id: string;
  kind: ContextSourceKind;
  label: string;
  detail?: string;
  chars: number;
  included: boolean;
  reason?: string;
  file?: string;
  page?: number;
  literatureId?: string;
  chunkId?: string;
  objectId?: string;
}

export interface ResearchContextScope {
  mode: 'selection' | 'paragraph' | 'document' | 'project';
  includeProjectMeta: boolean;
  includeSections: boolean;
  includeSelectedFiles: boolean;
  includeFloats: boolean;
  includeTerms: boolean;
  includeReferences: boolean;
  includeExperiments: boolean;
  includeTables: boolean;
  includeTasks: boolean;
  includeDiagnostics: boolean;
  includeLiterature: boolean;
  literatureIds?: string[];
  selectedFileIds?: string[];
  selectedObjectIds?: string[];
  /** Explicit @ references picked by the user. */
  selectedCitationIds?: string[];
}

export interface ResearchContextBudget {
  maxChars: number;
  usedChars: number;
  truncated: boolean;
}

export interface ResearchContextBundle {
  projectId: string;
  scope: ResearchContextScope;
  sources: ResearchContextSource[];
  text: string;
  budget: ResearchContextBudget;
  generatedAt: string;
  selection?: SelectionContext | null;
}

export interface ResearchContextBundleSummary {
  projectId: string;
  sources: ResearchContextSource[];
  budget: ResearchContextBudget;
  generatedAt: string;
  selection?: { file: string; start: number; end: number; chars: number; objectId?: string } | null;
  scope: ResearchContextScope;
}

export interface SelectionContext {
  file: string;
  start: number;
  end: number;
  text: string;
  objectId?: string;
  paragraphId?: string;
}

export interface SnapshotReference {
  id: string;
  key?: string;
  title: string;
  authors?: string[];
  year?: number;
  venue?: string;
  doi?: string;
  abstract?: string;
  pdfName?: string;
  literatureId?: string;
  projectId?: string;
  tags?: string[];
}

export interface SnapshotExperiment {
  id: string;
  name: string;
  status?: string;
  dataset?: string;
  backbone?: string;
  metrics?: { name: string; value: number; unit?: string; direction?: string }[];
  params?: { key: string; value: string }[];
  notes?: string;
  isMock?: boolean;
  projectId?: string;
}

export interface SnapshotTable {
  id: string;
  label: string;
  caption: string;
  projectId?: string;
  rows?: { label: string; values?: Record<string, string | number> }[];
  columns?: { key: string; label: string; direction?: string }[];
  sourceExperimentId?: string;
  isMock?: boolean;
}

export interface SnapshotTask {
  id: string;
  title: string;
  status?: string;
  priority?: string;
  category?: string;
  description?: string;
  projectId?: string;
}

export interface SnapshotFigure {
  id: string;
  name: string;
  kind?: string;
  caption?: string;
  projectId?: string;
  isMock?: boolean;
}

export interface SnapshotTerm {
  id: string;
  zh: string;
  en: string;
  abbr?: string;
  sourcePaper?: string;
  status?: string;
  projectId?: string;
}

/**
 * Client-side project-scoped snapshot of store data (references, experiments,
 * tables, tasks, figures, legacy demo terms). The server verifies projectIds and
 * never persists this snapshot unless a derived artifact is requested.
 */
export interface ProjectSnapshot {
  projectId: string;
  project?: {
    id?: string;
    name?: string;
    title?: string;
    description?: string;
    targetVenue?: string;
    template?: string;
    mainFile?: string;
    origin?: string;
    trust?: string;
    field?: string;
  };
  references?: SnapshotReference[];
  experiments?: SnapshotExperiment[];
  tables?: SnapshotTable[];
  tasks?: SnapshotTask[];
  figures?: SnapshotFigure[];
  terms?: SnapshotTerm[];
  projectIdMismatchDropped?: number;
}

/* ========================================================================== */
/* 4. Literature library, reader and document chunks                           */
/* ========================================================================== */

export type LiteratureTextStatus = 'ok' | 'needs-ocr' | 'unavailable' | 'extracting';

export interface LiteratureExtractionStats {
  pages: number;
  pagesWithText: number;
  pagesWithoutText: number;
  columns: 1 | 2 | 0;
  removedHeaderFooterLines: number;
  hyphenJoins: number;
  chars: number;
  warnings: string[];
}

export interface LiteratureReadPosition {
  page: number;
  offset?: number;
}

export interface LiteratureDocument {
  id: string;
  projectId: string;
  title: string;
  authors?: string[];
  year?: number;
  venue?: string;
  doi?: string;
  fileName: string;
  sha256: string;
  sizeBytes: number;
  pageCount: number;
  textStatus: LiteratureTextStatus;
  textChars: number;
  chunkCount: number;
  indexVersion: number;
  importedAt: string;
  updatedAt: string;
  readPosition?: LiteratureReadPosition | null;
  linkedReferenceId?: string | null;
  tags?: string[];
  extraction?: LiteratureExtractionStats;
}

export type DocumentContentType = 'title' | 'abstract' | 'heading' | 'paragraph' | 'caption' | 'reference' | 'other';

export interface DocumentChunk {
  id: string;
  literatureId: string;
  projectId: string;
  pdfSha256: string;
  page: number;
  section?: string;
  text: string;
  charStart: number;
  charEnd: number;
  contentType: DocumentContentType;
  indexVersion: number;
  order: number;
}

export interface DocumentPageText {
  page: number;
  text: string;
  charStart: number;
  charEnd: number;
  columns?: 1 | 2;
  charCount: number;
}

export interface LiteratureSearchHit {
  literatureId: string;
  literatureTitle: string;
  chunkId: string;
  page: number;
  section?: string;
  score: number;
  snippet: string;
  text: string;
}

export interface LiteratureSearchResponse {
  projectId: string;
  query: string;
  hits: LiteratureSearchHit[];
  totalChunks: number;
  searchedDocuments: number;
  literatureIds: string[];
  generatedAt: string;
}

export interface LiteratureUploadResponse {
  document: LiteratureDocument;
  deduped: boolean;
  chunks: number;
  message: string;
}

export interface LiteratureExtractTermsResponse {
  document: LiteratureDocument;
  candidates: TermRecord[];
  created: number;
  updated: number;
  conflicts: { kind: string; message: string; termIds: string[] }[];
}

/* ========================================================================== */
/* 5. Terminology                                                              */
/* ========================================================================== */

export type TermReviewStatus = 'pending' | 'approved' | 'rejected' | 'merged';
export type TermOrigin = 'ai' | 'user' | 'imported' | 'literature';

export interface TermSourceReference {
  literatureId?: string;
  literatureTitle?: string;
  page?: number;
  chunkId?: string;
  /** Exact quoted source text (must exist in the cited chunk or project document). */
  quote: string;
  file?: string;
  line?: number;
}

export interface TermRecord {
  termId: string;
  projectId: string;
  english: string;
  /** Chinese translation candidate or confirmed translation. Empty when unknown. */
  chinese: string;
  abbreviation: string;
  aliases: string[];
  definition: string;
  sourceReferences: TermSourceReference[];
  /** 0..1 confidence for AI-extracted candidates. */
  confidence: number;
  reviewStatus: TermReviewStatus;
  preferredTranslation: string;
  notes: string;
  version: number;
  origin: TermOrigin;
  createdAt: string;
  updatedAt: string;
  mergedInto?: string;
  conflict?: { abbreviation?: string[]; terms?: string[] };
}

export interface TermExtractionResult {
  projectId: string;
  literatureIds: string[];
  candidates: TermRecord[];
  conflicts: { kind: 'abbreviation-conflict' | 'alias-conflict'; message: string; termIds: string[] }[];
  generatedAt: string;
}

export interface TermConsistencyIssue {
  kind:
    | 'first-use-full-form'
    | 'abbreviation-undefined'
    | 'inconsistent-translation'
    | 'preferred-term-unused'
    | 'alias-variant'
    | 'abbreviation-conflict';
  severity: 'info' | 'warn' | 'error';
  message: string;
  file?: string;
  line?: number;
  objectId?: string;
  termId?: string;
  suggestion?: string;
}

export interface TermConsistencyReport {
  projectId: string;
  checkedFiles: string[];
  issues: TermConsistencyIssue[];
  ok: boolean;
  generatedAt: string;
}

export interface TermImportResult {
  imported: number;
  updated: number;
  skipped: number;
  errors: string[];
}

/* ========================================================================== */
/* 6. LaTeX protection, writing and bilingual drafts                           */
/* ========================================================================== */

export type ProtectedTokenKind =
  | 'command'
  | 'math'
  | 'cite'
  | 'ref'
  | 'label'
  | 'path'
  | 'number'
  | 'percent'
  | 'escape'
  | 'macro'
  | 'env'
  | 'url'
  | 'verbatim'
  | 'structure'
  | 'comment';

export interface ProtectedToken {
  id: string;
  placeholder: string;
  kind: ProtectedTokenKind;
  raw: string;
  /** Whether the token's exact raw text must be preserved in the output. */
  protected: boolean;
}

export interface ProtectedViolation {
  kind:
    | 'missing-token'
    | 'duplicated-token'
    | 'modified-token'
    | 'new-command'
    | 'changed-number'
    | 'changed-math'
    | 'changed-citation'
    | 'changed-ref'
    | 'changed-label'
    | 'env-mismatch'
    | 'unbalanced'
    | 'unsupported-structure'
    | 'forbidden-command';
  tokenId?: string;
  before?: string;
  after?: string;
  message: string;
}

export interface ProtectedContentCheck {
  ok: boolean;
  /** protected = placeholders fully restored & verified; suggestion = must not auto-apply. */
  mode: 'protected' | 'suggestion';
  violations: ProtectedViolation[];
  tokens: ProtectedToken[];
  protectedKinds: ProtectedTokenKind[];
  restoredText?: string;
  summary: string;
}

export type WritingMode = 'zh-to-en' | 'en-polish' | 'bilingual' | 'learning' | 'realtime' | 'translate';
export type WritingAction =
  | 'translate'
  | 'polish'
  | 'grammar'
  | 'concise'
  | 'expand'
  | 'terminology'
  | 'abstract'
  | 'logic'
  | 'tone'
  | 'compare'
  | 'explain'
  | 'zh-to-en'
  | 'compile-fix';

export interface WritingChange {
  type: 'replace' | 'insert' | 'remove' | 'rewrite';
  before?: string;
  after?: string;
  reason?: string;
}

export interface WritingRequest {
  projectId: string;
  action: WritingAction;
  mode?: WritingMode;
  file?: string;
  start?: number;
  end?: number;
  text: string;
  objectId?: string;
  instruction?: string;
  targetLanguage?: 'en' | 'zh';
  configId?: string;
  literatureIds?: string[];
  snapshot?: ProjectSnapshot;
  createPlan?: boolean;
  autoTrial?: boolean;
  draftId?: string;
  locale?: 'zh' | 'en';
  realtime?: boolean;
  diagnostic?: { message: string; file?: string; line?: number; raw?: string; severity?: string; category?: string };
}

export interface WritingModelInfo {
  provider: ModelProviderId | 'eastex-demo' | 'none';
  model: string;
  isTest: boolean;
  simulated: boolean;
}

export interface WritingResult {
  ok: boolean;
  projectId: string;
  action: WritingAction;
  mode: WritingMode;
  originalText: string;
  suggestedText: string;
  explanation: string;
  changes: WritingChange[];
  warnings: string[];
  evidenceReferences: SourceCitation[];
  protectedContentCheck: ProtectedContentCheck;
  model: WritingModelInfo;
  usage?: Usage;
  plan?: AiEditPlan | null;
  trial?: TrialResult | null;
  needsTrial?: boolean;
  /** Deterministic source patches for the suggested text (only when protection passed). */
  patches?: SourcePatch[];
  textEdit?: TextEditSummary | null;
  draft?: BilingualDraft | null;
  error?: AiErrorInfo;
}

export type BilingualStatus = 'draft' | 'candidate' | 'applied' | 'stale' | 'conflict';

export interface BilingualDraft {
  id: string;
  projectId: string;
  objectId?: string;
  file: string;
  range: { start: number; end: number };
  sourceFingerprint: string;
  englishOriginal: string;
  chineseDraft: string;
  englishCandidate?: string;
  explanation?: string;
  protection?: ProtectedContentCheck;
  status: BilingualStatus;
  createdAt: string;
  updatedAt: string;
}

export interface BilingualDraftUpsert {
  id?: string;
  objectId?: string;
  file: string;
  range: { start: number; end: number };
  sourceFingerprint?: string;
  englishOriginal: string;
  chineseDraft: string;
  englishCandidate?: string;
  explanation?: string;
  protection?: ProtectedContentCheck;
  status?: BilingualStatus;
}

/* ========================================================================== */
/* 7. Citations, chat API events and plans                                     */
/* ========================================================================== */

export type SourceCitationKind =
  | 'literature'
  | 'file'
  | 'section'
  | 'paragraph'
  | 'float'
  | 'table'
  | 'figure'
  | 'term'
  | 'experiment'
  | 'reference'
  | 'diagnostic'
  | 'web'
  | 'unverified';

export interface SourceCitation {
  kind: SourceCitationKind;
  id: string;
  label: string;
  detail?: string;
  verified: boolean;
  literatureId?: string;
  literatureTitle?: string;
  page?: number;
  chunkId?: string;
  /** Exact supporting snippet for literature citations. */
  snippet?: string;
  file?: string;
  objectId?: string;
  /** Set when the model mentioned something that could not be verified. */
  note?: string;
}

export interface AiChatHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

export type AiChatMode = 'chat' | 'agent' | 'literature-qa' | 'compile-assist';

export interface AiChatApiRequest {
  projectId: string;
  message: string;
  history?: AiChatHistoryItem[];
  scope?: Partial<ResearchContextScope>;
  selection?: SelectionContext | null;
  snapshot?: ProjectSnapshot;
  /** Explicit @ context picks (files/sections/figures/references/literature/experiments). */
  picks?: { kind: string; id: string; label?: string; literatureId?: string; page?: number }[];
  configId?: string;
  locale?: 'zh' | 'en';
  mode?: AiChatMode;
  allowTools?: boolean;
  literatureIds?: string[];
  /** Optional context budget in characters (server clamps to 4k..60k). */
  budgetChars?: number;
  diagnostic?: { message: string; file?: string; line?: number; raw?: string; severity?: string; category?: string };
}

export type AiChatSseEvent =
  | {
      type: 'start';
      model: WritingModelInfo;
      requestId: string;
    }
  | {
      type: 'context';
      bundle: ResearchContextBundleSummary;
      scopeLabel: string;
      privacyNote: string;
    }
  | { type: 'notice'; level: 'info' | 'warn' | 'error'; message: string }
  | {
      type: 'tool-call';
      call: { id: string; name: string; title: string; titleZh?: string; permission: string; argsPreview: string };
    }
  | {
      type: 'tool-result';
      call: { id: string; name: string; ok: boolean; summary: string; error?: string };
    }
  | { type: 'plan'; plan: AiEditPlan }
  | { type: 'delta'; text: string }
  | { type: 'citation'; citation: SourceCitation }
  | { type: 'usage'; usage: Usage }
  | {
      type: 'done';
      content: string;
      citations: SourceCitation[];
      plans: AiEditPlan[];
      usage: Usage;
      model: WritingModelInfo;
      messageId?: string;
    }
  | { type: 'error'; error: AiErrorInfo };

export interface AiPlanApplyRequest {
  projectId: string;
  /** Explicit user confirmation; apply is never automatic. */
  confirm: true;
  confirmedDirections?: Record<string, 'max' | 'min' | 'none'>;
}

export interface AiPlanConfirmDirectionsResult {
  ok: boolean;
  plan: AiEditPlan | null;
  trial?: import('./visualContracts').TrialResult | null;
  supersededPlanId?: string;
  warnings: string[];
  error?: { code: string; message: string; status?: number; details?: Record<string, unknown> };
  httpStatus?: number;
}

export interface AiPlanApplyResponse {
  ok: boolean;
  planId: string;
  projectId: string;
  transactionId?: string;
  fingerprint?: string;
  promoted?: boolean;
  promotedJobId?: string;
  latest?: unknown;
  stale?: boolean;
  files?: { path: string; content: string }[];
  message: string;
  error?: { code: string; message: string; details?: Record<string, unknown> };
}

/* ========================================================================== */
/* 8. Compile-assistant payloads                                               */
/* ========================================================================== */

export interface CompileAssistRequest {
  projectId: string;
  diagnostic: {
    message: string;
    file?: string;
    line?: number;
    raw?: string;
    severity?: string;
    category?: string;
  };
  configId?: string;
  snapshot?: ProjectSnapshot;
  locale?: 'zh' | 'en';
  createPlan?: boolean;
}

/* ========================================================================== */
/* 9. Test provider scenario hints (only for the deterministic test model)     */
/* ========================================================================== */

export interface AiTestProviderHint {
  scenario?:
    | 'chat'
    | 'literature-qa'
    | 'table-agent'
    | 'figure-layout-agent'
    | 'compile-fix'
    | 'slow'
    | 'error-401'
    | 'error-429'
    | 'error-timeout'
    | 'malicious-injection'
    | 'fake-citation';
}
