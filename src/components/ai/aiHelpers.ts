/**
 * EasyTex V0.4 — pure helpers for the AI assistant UI.
 *
 * Kept free of React so the snapshot builder, @-pick mapping, citation mapping,
 * scope selection and plan-card state logic can be unit tested in Node.
 */
import { diffLines } from 'diff';
import type {
  Document,
  Experiment,
  Figure,
  PaperTable,
  Project,
  Reference,
  Task,
  Term,
  AiCitation,
} from '@/types';
import type {
  AiChatApiRequest,
  AiChatHistoryItem,
  AiEditPlan,
  AiErrorCode,
  AiErrorInfo,
  AiConfigState,
  ModelConfigPublic,
  ProjectSnapshot,
  ResearchContextScope,
  SelectionContext,
  SnapshotExperiment,
  SnapshotFigure,
  SnapshotReference,
  SnapshotTable,
  SnapshotTask,
  SnapshotTerm,
  SourceCitation,
  Usage,
} from '@shared/aiContracts';
import type { AiUiMessage } from '@/store/useAiStore';

/* ========================================================================== */
/* Project snapshot (project-scoped; never leaks other projects' data)         */
/* ========================================================================== */

export interface SnapshotBuildInput {
  projectId: string;
  project?: Project | null;
  references?: Reference[];
  experiments?: Experiment[];
  tables?: PaperTable[];
  tasks?: Task[];
  figures?: Figure[];
  terms?: Term[];
}

function keepForProject<T extends { projectId?: string }>(items: T[] | undefined, projectId: string): { kept: T[]; dropped: number } {
  const kept: T[] = [];
  let dropped = 0;
  for (const item of items ?? []) {
    if (item && item.projectId === projectId) kept.push(item);
    else dropped += 1;
  }
  return { kept, dropped };
}

/**
 * Build the client-side ProjectSnapshot sent with chat/tool requests.
 * Strictly filtered by projectId so another project's rows can never leak into
 * the context; dropped rows are counted for transparency.
 */
export function buildProjectSnapshot(input: SnapshotBuildInput): ProjectSnapshot {
  const { projectId } = input;
  let dropped = 0;

  let project: ProjectSnapshot['project'];
  if (input.project) {
    if (input.project.id === projectId) {
      project = {
        id: input.project.id,
        name: input.project.name,
        title: input.project.title,
        description: input.project.description,
        targetVenue: input.project.targetVenue,
        template: input.project.template,
        mainFile: input.project.mainFile,
        origin: input.project.origin,
        trust: input.project.trust,
        field: input.project.field,
      };
    } else {
      dropped += 1;
    }
  }

  const refs = keepForProject(input.references, projectId);
  const exps = keepForProject(input.experiments, projectId);
  const tables = keepForProject(input.tables, projectId);
  const tasks = keepForProject(input.tasks, projectId);
  const figures = keepForProject(input.figures, projectId);
  const terms = keepForProject(input.terms, projectId);
  dropped += refs.dropped + exps.dropped + tables.dropped + tasks.dropped + figures.dropped + terms.dropped;

  const snapshotReferences: SnapshotReference[] = refs.kept.map((ref) => ({
    id: ref.id,
    key: ref.key,
    title: ref.title,
    authors: ref.authors,
    year: ref.year,
    venue: ref.venue,
    doi: ref.doi,
    abstract: ref.abstract,
    pdfName: ref.pdfName,
    literatureId: ref.literatureId,
    projectId: ref.projectId,
    tags: ref.tags,
  }));

  const snapshotExperiments: SnapshotExperiment[] = exps.kept.map((exp) => ({
    id: exp.id,
    name: exp.name,
    status: exp.status,
    dataset: exp.dataset,
    backbone: exp.backbone,
    metrics: exp.metrics.map((metric) => ({
      name: metric.name,
      value: metric.value,
      ...(metric.unit ? { unit: metric.unit } : {}),
      ...(metric.direction ? { direction: metric.direction } : {}),
    })),
    params: exp.params.map((param) => ({ key: param.key, value: param.value })),
    notes: exp.notes,
    isMock: exp.isMock,
    projectId: exp.projectId,
  }));

  const snapshotTables: SnapshotTable[] = tables.kept.map((table) => {
    const columns = table.columns.map((column) => ({
      key: column.id,
      label: column.label,
      direction: column.direction === 'higher' ? 'max' : column.direction === 'lower' ? 'min' : 'none',
    }));
    const firstColumnId = table.columns[0]?.id;
    const rows = table.rows.map((row) => ({
      label: (firstColumnId ? row.cells[firstColumnId] : undefined) ?? row.id,
      values: Object.fromEntries(table.columns.map((column) => [column.id, row.cells[column.id] ?? ''])),
    }));
    return {
      id: table.id,
      label: table.label,
      caption: table.caption,
      projectId: table.projectId,
      rows,
      columns,
      sourceExperimentId: table.sourceExperimentId,
      isMock: false,
    };
  });

  const snapshotTasks: SnapshotTask[] = tasks.kept.map((task) => ({
    id: task.id,
    title: task.title,
    status: task.status,
    priority: task.priority,
    category: task.category,
    description: task.description,
    projectId: task.projectId,
  }));

  const snapshotFigures: SnapshotFigure[] = figures.kept.map((figure) => ({
    id: figure.id,
    name: figure.name,
    kind: figure.kind,
    caption: figure.caption,
    projectId: figure.projectId,
    isMock: false,
  }));

  const snapshotTerms: SnapshotTerm[] = terms.kept.map((term) => ({
    id: term.id,
    zh: term.zh,
    en: term.en,
    abbr: term.abbr,
    sourcePaper: term.sourcePaper,
    status: term.status,
    projectId: term.projectId,
  }));

  return {
    projectId,
    ...(project ? { project } : {}),
    references: snapshotReferences,
    experiments: snapshotExperiments,
    tables: snapshotTables,
    tasks: snapshotTasks,
    figures: snapshotFigures,
    terms: snapshotTerms,
    ...(dropped > 0 ? { projectIdMismatchDropped: dropped } : {}),
  };
}

/* ========================================================================== */
/* Model status                                                               */
/* ========================================================================== */

export type ModelStatus = 'demo' | 'real' | 'local' | 'test';

export function deriveModelStatus(
  demoMode: boolean,
  activeConfig: Pick<ModelConfigPublic, 'provider' | 'isLocal' | 'enabled'> | null | undefined,
): ModelStatus {
  if (demoMode || !activeConfig || activeConfig.enabled === false) return 'demo';
  if (activeConfig.provider === 'eastex-test') return 'test';
  if (activeConfig.provider === 'local-openai' || activeConfig.isLocal) return 'local';
  return 'real';
}

export function modelStatusLabelKey(status: ModelStatus): string {
  switch (status) {
    case 'real':
      return 'ai.modelStatus.real';
    case 'local':
      return 'ai.modelStatus.local';
    case 'test':
      return 'ai.modelStatus.test';
    default:
      return 'ai.demoBadge';
  }
}

export function activeModelInfo(config: AiConfigState | null): { activeConfig: ModelConfigPublic | null; demoMode: boolean; status: ModelStatus } {
  const activeConfig = config?.activeConfigId ? config.configs.find((item) => item.id === config.activeConfigId) ?? null : null;
  const demoMode = !config || config.demoMode || !activeConfig || activeConfig.enabled === false;
  return { activeConfig, demoMode, status: deriveModelStatus(demoMode, activeConfig) };
}

/* ========================================================================== */
/* Scope selection                                                            */
/* ========================================================================== */

export type ChatScopeMode = 'selection' | 'paragraph' | 'document' | 'project';

export const CHAT_SCOPE_MODES: ChatScopeMode[] = ['selection', 'paragraph', 'document', 'project'];

export function normalizeScopeMode(value: unknown): ChatScopeMode | null {
  return value === 'selection' || value === 'paragraph' || value === 'document' || value === 'project' ? value : null;
}

/** When selection/paragraph scope is chosen without an editor selection, fall back to the current document. */
export function effectiveScopeMode(scopeMode: ChatScopeMode, selection: SelectionContext | null | undefined): ChatScopeMode {
  if (scopeMode === 'selection' || scopeMode === 'paragraph') return selection && selection.text?.trim() ? scopeMode : 'document';
  return scopeMode;
}

export interface ScopeBuildOptions {
  /** Main document path used for the "current document" scope. */
  mainFilePath?: string | null;
  /** True when a compile diagnostic is attached (include diagnostics in narrow scopes). */
  diagnostic?: boolean;
}

/**
 * Build the partial ResearchContextScope for a user-selected scope.
 * "Current document" sends only selectedFileIds (main.tex) + POM sections/floats +
 * terms; literature is only searched when explicitly requested (literature QA or
 * @-picked literature).
 */
export function buildScopeForMode(scopeMode: ChatScopeMode, options: ScopeBuildOptions = {}): Partial<ResearchContextScope> {
  if (scopeMode === 'selection') {
    return { mode: 'selection', includeTerms: true, includeLiterature: false };
  }
  if (scopeMode === 'paragraph') {
    return { mode: 'paragraph', includeTerms: true, includeLiterature: false };
  }
  if (scopeMode === 'document') {
    const files = options.mainFilePath ? [options.mainFilePath] : [];
    return {
      // Server treats mode 'document' as literature QA wording; use project mode
      // with selectedFileIds when a main file is known so the privacy note stays accurate.
      mode: files.length ? 'project' : 'document',
      includeProjectMeta: false,
      includeSections: true,
      includeSelectedFiles: true,
      includeFloats: true,
      includeTerms: true,
      includeReferences: false,
      includeExperiments: false,
      includeTables: false,
      includeTasks: false,
      includeDiagnostics: Boolean(options.diagnostic),
      includeLiterature: false,
      ...(files.length ? { selectedFileIds: files } : {}),
    };
  }
  return {
    mode: 'project',
    includeProjectMeta: true,
    includeSections: true,
    includeSelectedFiles: true,
    includeFloats: true,
    includeTerms: true,
    includeReferences: true,
    includeExperiments: true,
    includeTables: true,
    includeTasks: true,
    includeDiagnostics: true,
    includeLiterature: true,
  };
}

/** Literature QA: only literature chunks (+ project terms), never the full manuscript. */
export function buildLiteratureQaScope(literatureIds: string[]): Partial<ResearchContextScope> {
  return {
    mode: 'document',
    includeProjectMeta: false,
    includeSections: false,
    includeSelectedFiles: false,
    includeFloats: false,
    includeTerms: true,
    includeReferences: false,
    includeExperiments: false,
    includeTables: false,
    includeTasks: false,
    includeDiagnostics: false,
    includeLiterature: true,
    ...(literatureIds.length ? { literatureIds } : {}),
  };
}

/* ========================================================================== */
/* @ picks + citations                                                        */
/* ========================================================================== */

export type AiPick = NonNullable<AiChatApiRequest['picks']>[number];

function isPomFloatId(id: string): boolean {
  return /^(fig|tab):/.test(id);
}

function isPomParagraphId(id: string): boolean {
  return /^para:/.test(id);
}

/**
 * Convert attached @ context citations into server-resolvable picks.
 * - file citations are document ids in the store; the server resolves picks by path.
 * - literature/experiment/reference picks resolve against the server project store/snapshot.
 * - POM sections/floats/paragraphs use their POM ids (from the picker).
 */
export function buildPicks(citations: AiCitation[], documents: Pick<Document, 'id' | 'path'>[]): AiPick[] {
  const picks: AiPick[] = [];
  const seen = new Set<string>();
  const push = (pick: AiPick): void => {
    const key = pick.kind + ':' + pick.id;
    if (seen.has(key)) return;
    seen.add(key);
    picks.push(pick);
  };
  for (const citation of citations) {
    const label = citation.label;
    switch (citation.kind) {
      case 'file': {
        const doc = documents.find((item) => item.id === citation.id);
        if (doc) push({ kind: 'file', id: doc.path, label });
        break;
      }
      case 'literature': {
        const literatureId = citation.literatureId ?? (citation.id.startsWith('doc-') ? citation.id.split(':')[0] : citation.id);
        push({ kind: 'literature', id: literatureId, label, literatureId, ...(citation.page !== undefined ? { page: citation.page } : {}) });
        break;
      }
      case 'section': {
        push({ kind: 'section', id: citation.id, label });
        break;
      }
      case 'paragraph': {
        if (isPomParagraphId(citation.id)) push({ kind: 'paragraph', id: citation.id, label });
        break;
      }
      case 'figure':
      case 'table': {
        const floatId = citation.objectId ?? (isPomFloatId(citation.id) ? citation.id : null);
        if (floatId) push({ kind: 'float', id: floatId, label });
        break;
      }
      case 'experiment': {
        push({ kind: 'experiment', id: citation.id, label });
        break;
      }
      case 'reference': {
        push({ kind: 'reference', id: citation.id, label });
        break;
      }
      default:
        // terms/diagnostics/venues are delivered through scope flags, not @ picks.
        break;
    }
  }
  return picks;
}

export function citedLiteratureIds(citations: AiCitation[], extraIds: string[] = []): string[] {
  const ids = new Set<string>();
  for (const id of extraIds) if (id) ids.add(id);
  for (const citation of citations) {
    if (citation.kind !== 'literature') continue;
    if (citation.literatureId) ids.add(citation.literatureId);
    else if (citation.id.startsWith('doc-')) ids.add(citation.id.split(':')[0]);
  }
  return Array.from(ids);
}

function mapCitationKind(source: SourceCitation): { kind: AiCitation['kind']; note?: string } {
  switch (source.kind) {
    case 'literature':
      return { kind: 'literature' };
    case 'file':
      return { kind: 'file' };
    case 'section':
      return { kind: 'section' };
    case 'paragraph':
      return { kind: 'paragraph' };
    case 'float':
      return source.literatureId ? { kind: 'literature' } : { kind: source.id.startsWith('tab:') ? 'table' : 'figure' };
    case 'table':
      return { kind: 'table' };
    case 'figure':
      return { kind: 'figure' };
    case 'term':
      return { kind: 'term' };
    case 'experiment':
      return { kind: 'experiment' };
    case 'reference':
      return { kind: 'reference' };
    case 'diagnostic':
      return { kind: 'diagnostic' };
    case 'web':
      return { kind: 'reference', note: '外部网页来源（未纳入本地文献库）' };
    case 'unverified': {
      if (source.literatureId) return { kind: 'literature' };
      if (source.file) return { kind: 'file' };
      return { kind: 'reference', note: '模型自造引用，无法在项目资料中核实' };
    }
    default:
      return { kind: 'reference' };
  }
}

/** Convert a server SourceCitation into the persisted AiCitation shape. */
export function mapSourceCitation(source: SourceCitation): AiCitation {
  const mapped = mapCitationKind(source);
  const note = source.verified === false ? source.note ?? mapped.note : source.note;
  return {
    kind: mapped.kind,
    id: source.id,
    label: source.label,
    ...(source.detail ? { detail: source.detail } : {}),
    verified: source.verified === true,
    ...(source.literatureId ? { literatureId: source.literatureId } : {}),
    ...(source.literatureTitle ? { literatureTitle: source.literatureTitle } : {}),
    ...(source.page !== undefined ? { page: source.page } : {}),
    ...(source.chunkId ? { chunkId: source.chunkId } : {}),
    ...(source.snippet ? { snippet: source.snippet } : {}),
    ...(source.file ? { file: source.file } : {}),
    ...(source.objectId ? { objectId: source.objectId } : {}),
    ...(note ? { note } : {}),
  };
}

export function mapSourceCitations(sources: SourceCitation[]): AiCitation[] {
  return dedupeCitations(sources.map(mapSourceCitation));
}

export function dedupeCitations(citations: AiCitation[]): AiCitation[] {
  const out: AiCitation[] = [];
  const seen = new Set<string>();
  for (const citation of citations) {
    const key = citation.kind + '|' + citation.id + '|' + (citation.page ?? '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(citation);
  }
  return out;
}

export function citationIsUnverified(citation: AiCitation): boolean {
  return citation.verified === false;
}

export function citationIsRich(citation: AiCitation): boolean {
  return citation.kind === 'literature' || citation.verified !== undefined || Boolean(citation.snippet) || Boolean(citation.literatureId);
}

/* ========================================================================== */
/* Chat request history                                                       */
/* ========================================================================== */

export function buildChatHistory(messages: AiUiMessage[], limit = 10): AiChatHistoryItem[] {
  const items: AiChatHistoryItem[] = [];
  for (const message of messages) {
    if (message.pending || message.error) continue;
    if (message.role !== 'user' && message.role !== 'assistant') continue;
    const content = (message.content ?? '').trim();
    if (!content) continue;
    if (message.role === 'assistant' && (message.stopped || message.streaming)) {
      // Partial stopped answers are still useful context; keep them trimmed.
      items.push({ role: 'assistant', content: content.slice(0, 2000) });
      continue;
    }
    items.push({ role: message.role, content: content.slice(0, 4000) });
  }
  return items.slice(-limit);
}

/* ========================================================================== */
/* Error classification                                                       */
/* ========================================================================== */

export function aiErrorKey(code: string | undefined | null): string {
  switch (code) {
    case 'auth':
    case 'auth-failed':
    case 'unauthorized':
    case 'forbidden-origin':
      return 'ai.error.auth';
    case 'rate-limit':
      return 'ai.error.rateLimit';
    case 'timeout':
      return 'ai.error.timeout';
    case 'network':
    case 'service-unreachable':
    case 'network-error':
      return 'ai.error.network';
    case 'not-configured':
    case 'ai-not-configured':
    case 'no-config':
      return 'ai.error.notConfigured';
    case 'context-length':
      return 'ai.error.contextLength';
    case 'bad-request':
    case 'invalid-response':
    case 'invalid-model-config':
    case 'invalid-api-key':
      return 'ai.error.badRequest';
    case 'server':
    case 'ai-service-error':
    case 'config-write-failed':
      return 'ai.error.server';
    case 'cancelled':
      return 'ai.error.cancelled';
    case 'not-allowed':
    case 'unsupported':
      return 'ai.error.unsupported';
    case 'cross-project-denied':
    case 'tool-not-allowed':
      return 'ai.error.policy';
    default:
      return 'ai.error.unknown';
  }
}

export function isStalePlanErrorCode(code: string | undefined | null): boolean {
  return (
    code === 'base-fingerprint-mismatch' ||
    code === 'stale-base' ||
    code === 'stale-build' ||
    code === 'base-text-mismatch' ||
    code === 'plan-expired' ||
    code === 'stale'
  );
}

export interface NormalizedUiError {
  code: AiErrorCode | string;
  message: string;
  retryable: boolean;
  status?: number;
}

/** Classify an arbitrary thrown error (LocalServiceError, AbortError, Error) for the UI. */
export function classifyAiError(error: unknown): NormalizedUiError {
  if (error && typeof error === 'object') {
    const record = error as { name?: string; code?: string; message?: string; status?: number; unavailable?: boolean; info?: Partial<AiErrorInfo> };
    if (record.name === 'AbortError') {
      return { code: 'cancelled', message: record.message || 'Request cancelled.', retryable: true };
    }
    if (record.info && typeof record.info === 'object') {
      return {
        code: record.info.code ?? 'unknown',
        message: record.info.message ?? record.message ?? 'AI request failed.',
        retryable: record.info.retryable ?? false,
        ...(record.info.status !== undefined ? { status: record.info.status } : {}),
      };
    }
    const code = record.code || (record.unavailable ? 'network' : 'unknown');
    return {
      code,
      message: record.message || 'AI request failed.',
      retryable: code === 'rate-limit' || code === 'timeout' || code === 'network' || code === 'server' || code === 'service-unreachable' || code === 'stream-incomplete',
      ...(typeof record.status === 'number' ? { status: record.status } : {}),
    };
  }
  return { code: 'unknown', message: String(error ?? 'AI request failed.'), retryable: false };
}

/* ========================================================================== */
/* Usage formatting                                                           */
/* ========================================================================== */

export function usageParts(usage: Usage | undefined | null): { prompt?: number; completion?: number; total?: number; source: Usage['source'] } | null {
  if (!usage) return null;
  const prompt = typeof usage.promptTokens === 'number' ? usage.promptTokens : undefined;
  const completion = typeof usage.completionTokens === 'number' ? usage.completionTokens : undefined;
  const total = typeof usage.totalTokens === 'number' ? usage.totalTokens : undefined;
  if (prompt === undefined && completion === undefined && total === undefined) return null;
  return { prompt, completion, total, source: usage.source ?? 'unknown' };
}

/* ========================================================================== */
/* Plan card helpers                                                          */
/* ========================================================================== */

export interface PlanDiffLine {
  kind: 'add' | 'del' | 'context';
  text: string;
}

/** Line-level diff between a patch's originalText and newText. */
export function diffPatchLines(originalText: string, newText: string): PlanDiffLine[] {
  const before = originalText ?? '';
  const after = newText ?? '';
  if (before === after) {
    return before ? [{ kind: 'context', text: before }] : [];
  }
  const lines: PlanDiffLine[] = [];
  for (const part of diffLines(before, after)) {
    const rawLines = part.value.replace(/\n$/, '').split('\n');
    for (const line of rawLines) {
      if (line === '' && rawLines.length === 1 && part.value === '') continue;
      if (part.added) lines.push({ kind: 'add', text: line });
      else if (part.removed) lines.push({ kind: 'del', text: line });
      else lines.push({ kind: 'context', text: line });
    }
  }
  return lines;
}

export function planValidation(plan: AiEditPlan) {
  return plan.validation ?? plan.trial?.validation ?? null;
}

export function planDirectionsNeedingConfirmation(plan: AiEditPlan) {
  return (plan.directionConfirmations ?? []).filter((entry) => entry.required && !entry.confirmed);
}

/** Full confirmation state: required entries must all be selected before confirm/apply. */
export function planNeedsDirectionConfirmation(plan: AiEditPlan): boolean {
  if (plan.status === 'applied' || plan.status === 'discarded' || plan.status === 'expired') return false;
  if (planDirectionsNeedingConfirmation(plan).length > 0) return true;
  return Boolean(plan.requiresDirectionConfirmation);
}

export interface PlanApplyGate {
  canApply: boolean;
  reason: 'applied' | 'discarded' | 'expired' | 'directions' | 'trial-required' | 'trial-failed' | 'protected' | 'ready';
}

/**
 * Whether the user may click Apply. Mirrors the server's own preconditions
 * (candidate + validation + directions + protection) so the button is disabled
 * for the right reason; the server remains the authority.
 */
export function planApplyGate(plan: AiEditPlan): PlanApplyGate {
  if (plan.status === 'applied') return { canApply: false, reason: 'applied' };
  if (plan.status === 'discarded') return { canApply: false, reason: 'discarded' };
  if (plan.status === 'expired') return { canApply: false, reason: 'expired' };
  if (plan.protectedContentCheck && plan.protectedContentCheck.ok !== true) return { canApply: false, reason: 'protected' };
  if (planNeedsDirectionConfirmation(plan)) return { canApply: false, reason: 'directions' };
  const validation = planValidation(plan);
  if (plan.status === 'trial-failed' || validation?.status === 'compile-failed' || (plan.trial && plan.trial.ok !== true)) {
    return { canApply: false, reason: 'trial-failed' };
  }
  if (!plan.candidateId || !validation || plan.status !== 'trial-ready') return { canApply: false, reason: 'trial-required' };
  return { canApply: true, reason: 'ready' };
}

/**
 * Replace/insert a plan inside a message's plan list.
 * When the server supersedes a plan after direction confirmation, the old entry
 * is replaced by the returned plan (which may carry a new planId).
 */
export function replacePlanInList(plans: AiEditPlan[] | undefined, nextPlan: AiEditPlan, options: { previousPlanId?: string; supersededPlanId?: string } = {}): AiEditPlan[] {
  const list = [...(plans ?? [])];
  const matchIds = new Set<string>([nextPlan.planId]);
  if (options.previousPlanId) matchIds.add(options.previousPlanId);
  if (options.supersededPlanId) matchIds.add(options.supersededPlanId);
  const index = list.findIndex((plan) => matchIds.has(plan.planId));
  if (index >= 0) {
    list[index] = nextPlan;
    // Drop duplicates that may result from a superseded id mapping onto an existing new plan.
    return list.filter((plan, i) => list.findIndex((other) => other.planId === plan.planId) === i);
  }
  return [...list, nextPlan];
}

export function candidatePdfUrlForPlan(plan: AiEditPlan, projectId: string): string | null {
  const direct = plan.candidatePdfUrl ?? plan.trial?.candidatePdfUrl ?? null;
  if (direct) return direct;
  if (plan.candidateId && /^cand-[a-zA-Z0-9-]+$/.test(plan.candidateId) && projectId) {
    return '/api/visual/candidates/' + encodeURIComponent(projectId) + '/' + encodeURIComponent(plan.candidateId) + '/pdf';
  }
  return null;
}

/* ========================================================================== */
/* Insert-into-document text preparation                                      */
/* ========================================================================== */

const FENCE_RE = /\`\`\`[a-zA-Z0-9_-]*\n([\s\S]*?)\`\`\`/;

function latexEscape(text: string): string {
  const table: Record<string, string> = {
    '\\': '\\textbackslash{}',
    '%': '\\%',
    '&': '\\&',
    '#': '\\#',
    '_': '\\_',
    '{': '\\{',
    '}': '\\}',
    '~': '\\textasciitilde{}',
    '^': '\\textasciicircum{}',
  };
  return text.replace(/[\\%&#_{}~^]/g, (ch) => table[ch] ?? ch);
}

/** Escape plain prose while keeping inline math ($...$) untouched. */
export function escapeLatexProse(text: string): string {
  return text
    .split(/(\$[^$]*\$)/g)
    .map((part) => (part.length >= 2 && part.startsWith('$') && part.endsWith('$') ? part : latexEscape(part)))
    .join('');
}

/**
 * Prepare AI answer text for insertion into main.tex.
 * - If the answer contains a fenced code block, insert the first block verbatim
 *   (treated as selected LaTeX code).
 * - Otherwise strip Markdown formatting and escape plain prose for LaTeX.
 * Nothing is inserted automatically: the caller only runs this on an explicit
 * "Insert" click and never applies edit plans through this path.
 */
export function prepareInsertText(content: string): { text: string; kind: 'code' | 'prose' } {
  const raw = content ?? '';
  const fenced = raw.match(FENCE_RE);
  if (fenced && fenced[1] !== undefined) {
    const code = fenced[1].replace(/\s+$/, '');
    if (code.trim()) return { text: code, kind: 'code' };
  }
  const lines: string[] = [];
  for (const rawLine of raw.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    // Markdown headings are structural labels, not answer prose.
    if (/^#{1,6}\s+/.test(line)) continue;
    const cleaned = line
      .replace(/^[-*]\s+/, '')
      .replace(/^>\s?/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*(?!\s)([^*]+)\*/g, '$1')
      .trim();
    if (cleaned) lines.push(cleaned);
  }
  const prose = lines.join(' ').replace(/\s+/g, ' ').trim();
  return { text: escapeLatexProse(prose), kind: 'prose' };
}
