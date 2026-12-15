/**
 * EasyTex V0.4 — AI edit plan store and transactional apply/discard.
 *
 * Plans live under <dataDir>/ai/projects/<projectId>/plans/<planId>.json (atomic
 * writes, newest 30 kept). Every plan is project-scoped and carries the source
 * patches, optional layout intent / table edit / text edit and the isolated trial
 * evidence produced by visualService (V0.3 pipeline — never bypassed).
 *
 * Security / safety invariants:
 * - applyPlan() NEVER applies without an explicit `confirm: true`.
 * - applyPlan() requires a trial candidate with a validation report that did not
 *   fail to compile, plus a passing protected-content check when one is present.
 * - Required metric-direction confirmations must be resolved (from the plan or
 *   from `confirmedDirections`) before a table plan can be applied.
 * - A stale base fingerprint is reported as a 409-style stale error; nothing is
 *   written and the plan is kept intact so the user can re-plan.
 * - AI never starts a compile (official or trial) on an untrusted project.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CompileResult } from '../../shared/contracts';
import type {
  AiEditPlan,
  AiPlanApplyResponse,
  DirectionConfirmation,
  ProtectedContentCheck,
} from '../../shared/aiContracts';
import type {
  LayoutIntent,
  SourcePatch,
  SourceVersion,
  TableEditSummary,
  TextEditSummary,
  TrialRequest,
  TrialResult,
} from '../../shared/visualContracts';
import { ApiError, assertProjectId } from '../paths';
import type { CompilerService } from '../compiler';
import { readLatestResult } from '../jobStore';
import { computeProjectFingerprint } from '../projectFiles';
import { resolveEffectiveTrust } from '../projectMeta';
import { applyVisualPatches, beginTrial, failedTrialResult, finishTrial, prepareTrial } from '../visualService';
import { removeCandidate } from '../visualStore';

/* ========================================================================== */
/* Constants and storage paths                                                 */
/* ========================================================================== */

export const MAX_PLANS_PER_PROJECT = 30;
export const PLAN_KINDS: readonly AiEditPlan['kind'][] = ['text', 'compile-fix', 'table-format', 'figure-layout', 'table-layout'];
const PLAN_ID_RE = /^plan-[a-z0-9][a-z0-9-]{5,79}$/;
const CANDIDATE_ID_RE = /^cand-[a-zA-Z0-9-]{6,80}$/;
export type DirectionValue = 'max' | 'min' | 'none';
const DIRECTION_VALUES: readonly DirectionValue[] = ['max', 'min', 'none'];
export type AiPlanStatus = AiEditPlan['status'];

function nowIso(): string {
  return new Date().toISOString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Root for all per-project AI runtime data (plans, literature, terms, drafts...). */
export function aiProjectsRoot(dataDir: string): string {
  return path.join(path.resolve(dataDir), 'ai', 'projects');
}

export function aiProjectDir(dataDir: string, projectIdInput: string): string {
  const projectId = assertProjectId(projectIdInput);
  const root = aiProjectsRoot(dataDir);
  const dir = path.resolve(root, projectId);
  if (dir !== root && !dir.startsWith(root + path.sep)) {
    throw new ApiError(400, 'invalid-project-id', 'AI project directory escapes its root.');
  }
  return dir;
}

export function plansDir(dataDir: string, projectIdInput: string): string {
  return path.join(aiProjectDir(dataDir, projectIdInput), 'plans');
}

export function assertPlanId(planId: unknown): string {
  if (typeof planId !== 'string' || !PLAN_ID_RE.test(planId)) {
    throw new ApiError(400, 'invalid-plan-id', 'Plan id must look like "plan-<timestamp>-<random>" and be at most 84 characters.');
  }
  return planId;
}

export function planFilePath(dataDir: string, projectIdInput: string, planIdInput: string): string {
  const projectId = assertProjectId(projectIdInput);
  const planId = assertPlanId(planIdInput);
  const dir = plansDir(dataDir, projectId);
  const file = path.resolve(dir, planId + '.json');
  if (!file.startsWith(dir + path.sep)) throw new ApiError(400, 'invalid-plan-id', 'Plan path escapes the plans directory.');
  return file;
}

export function newPlanId(): string {
  return 'plan-' + Date.now().toString(36) + '-' + crypto.randomBytes(5).toString('hex');
}

function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function readPlanFile(file: string): AiEditPlan | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<AiEditPlan> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.planId !== 'string' || !PLAN_ID_RE.test(parsed.planId)) return null;
    if (typeof parsed.projectId !== 'string' || !parsed.projectId) return null;
    if (!PLAN_KINDS.includes(parsed.kind as AiEditPlan['kind'])) return null;
    const plan: AiEditPlan = {
      planId: parsed.planId,
      projectId: parsed.projectId,
      kind: parsed.kind as AiEditPlan['kind'],
      status: (parsed.status ?? 'draft') as AiEditPlan['status'],
      title: typeof parsed.title === 'string' ? parsed.title : 'Untitled AI plan',
      summary: typeof parsed.summary === 'string' ? parsed.summary : '',
      patches: Array.isArray(parsed.patches) ? (parsed.patches as SourcePatch[]) : [],
      baseFingerprint: typeof parsed.baseFingerprint === 'string' ? parsed.baseFingerprint : '',
      warnings: Array.isArray(parsed.warnings) ? parsed.warnings.filter((item): item is string => typeof item === 'string') : [],
      createdBy: parsed.createdBy === 'ai-writing' || parsed.createdBy === 'compile-assistant' ? parsed.createdBy : 'ai-tool',
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : nowIso(),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : nowIso(),
    };
    if (parsed.intent !== undefined) plan.intent = parsed.intent;
    if (parsed.tableEdit !== undefined) plan.tableEdit = parsed.tableEdit;
    if (parsed.textEdit !== undefined) plan.textEdit = parsed.textEdit;
    if (parsed.baseJobId !== undefined) plan.baseJobId = parsed.baseJobId;
    if (Array.isArray(parsed.directionConfirmations)) plan.directionConfirmations = parsed.directionConfirmations as DirectionConfirmation[];
    if (typeof parsed.requiresDirectionConfirmation === 'boolean') plan.requiresDirectionConfirmation = parsed.requiresDirectionConfirmation;
    if (typeof parsed.proposalTool === 'string') plan.proposalTool = parsed.proposalTool;
    if (parsed.proposalArgs && typeof parsed.proposalArgs === 'object' && !Array.isArray(parsed.proposalArgs)) {
      plan.proposalArgs = parsed.proposalArgs as Record<string, unknown>;
    }
    if (parsed.trial !== undefined) plan.trial = parsed.trial;
    if (parsed.validation !== undefined) plan.validation = parsed.validation;
    if (parsed.candidateId !== undefined) plan.candidateId = parsed.candidateId;
    if (parsed.candidatePdfUrl !== undefined) plan.candidatePdfUrl = parsed.candidatePdfUrl;
    if (parsed.protectedContentCheck !== undefined) plan.protectedContentCheck = parsed.protectedContentCheck;
    if (parsed.model !== undefined) plan.model = parsed.model;
    if (typeof parsed.appliedAt === 'string') plan.appliedAt = parsed.appliedAt;
    if (typeof parsed.transactionId === 'string') plan.transactionId = parsed.transactionId;
    return plan;
  } catch {
    return null;
  }
}

/* ========================================================================== */
/* Plan CRUD                                                                   */
/* ========================================================================== */

export interface NewPlanInput {
  projectId: string;
  kind: AiEditPlan['kind'];
  title: string;
  summary: string;
  patches: SourcePatch[];
  baseFingerprint: SourceVersion;
  baseJobId?: string | null;
  intent?: LayoutIntent | null;
  tableEdit?: TableEditSummary | null;
  textEdit?: TextEditSummary | null;
  directionConfirmations?: DirectionConfirmation[];
  requiresDirectionConfirmation?: boolean;
  /** Proposal tool + validated args, stored so the proposal can be re-run after direction confirmation. */
  proposalTool?: string;
  proposalArgs?: Record<string, unknown>;
  warnings?: string[];
  protectedContentCheck?: ProtectedContentCheck | null;
  createdBy?: AiEditPlan['createdBy'];
  model?: AiEditPlan['model'];
  status?: AiEditPlan['status'];
  /** Test seam; normally generated. */
  planId?: string;
}

/** Persist a plan atomically and prune old plans (newest 30 kept). */
export function savePlan(dataDir: string, plan: AiEditPlan): AiEditPlan {
  const projectId = assertProjectId(plan.projectId);
  assertPlanId(plan.planId);
  if (!PLAN_KINDS.includes(plan.kind)) throw new ApiError(400, 'invalid-plan-kind', 'Unsupported plan kind: ' + String(plan.kind));
  const clean: AiEditPlan = {
    ...plan,
    projectId,
    warnings: Array.isArray(plan.warnings) ? plan.warnings : [],
    patches: Array.isArray(plan.patches) ? plan.patches : [],
    updatedAt: plan.updatedAt || nowIso(),
  };
  writeJsonAtomic(planFilePath(dataDir, projectId, clean.planId), clean);
  try {
    prunePlans(dataDir, projectId, MAX_PLANS_PER_PROJECT, [clean.planId]);
  } catch {
    /* pruning is best-effort */
  }
  return clean;
}

export function createPlan(dataDir: string, input: NewPlanInput): AiEditPlan {
  if (!input || typeof input !== 'object') throw new ApiError(400, 'invalid-plan', 'Plan input is required.');
  const projectId = assertProjectId(input.projectId);
  if (!PLAN_KINDS.includes(input.kind)) throw new ApiError(400, 'invalid-plan-kind', 'Unsupported plan kind: ' + String(input.kind));
  if (!Array.isArray(input.patches)) throw new ApiError(400, 'invalid-plan', 'A plan needs a patches array.');
  if (typeof input.baseFingerprint !== 'string' || !input.baseFingerprint) {
    throw new ApiError(400, 'invalid-plan', 'A plan needs a baseFingerprint.');
  }
  const now = nowIso();
  const planId = input.planId ? assertPlanId(input.planId) : newPlanId();
  const plan: AiEditPlan = {
    planId,
    projectId,
    kind: input.kind,
    status: input.status ?? 'draft',
    title: String(input.title ?? 'AI edit plan').slice(0, 240),
    summary: String(input.summary ?? '').slice(0, 2000),
    patches: input.patches,
    intent: input.intent ?? null,
    tableEdit: input.tableEdit ?? null,
    textEdit: input.textEdit ?? null,
    baseJobId: input.baseJobId ?? null,
    baseFingerprint: input.baseFingerprint,
    directionConfirmations: input.directionConfirmations,
    requiresDirectionConfirmation: input.requiresDirectionConfirmation ?? false,
    ...(input.proposalTool ? { proposalTool: input.proposalTool } : {}),
    ...(input.proposalArgs ? { proposalArgs: input.proposalArgs } : {}),
    trial: null,
    validation: null,
    candidateId: null,
    candidatePdfUrl: null,
    warnings: [...(input.warnings ?? [])],
    protectedContentCheck: input.protectedContentCheck ?? null,
    createdBy: input.createdBy ?? 'ai-tool',
    model: input.model ?? null,
    createdAt: now,
    updatedAt: now,
  };
  return savePlan(dataDir, plan);
}

export function getPlan(dataDir: string, projectIdInput: string, planIdInput: string): AiEditPlan | null {
  let file: string;
  try {
    file = planFilePath(dataDir, projectIdInput, planIdInput);
  } catch {
    return null;
  }
  const plan = readPlanFile(file);
  if (!plan || plan.projectId !== projectIdInput) return null;
  return plan;
}

/** Find a plan under any project (used to distinguish not-found from cross-project access). */
export function findPlanAcrossProjects(dataDir: string, planIdInput: string): AiEditPlan | null {
  let planId: string;
  try {
    planId = assertPlanId(planIdInput);
  } catch {
    return null;
  }
  const root = aiProjectsRoot(dataDir);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const plan = readPlanFile(path.join(root, entry.name, 'plans', planId + '.json'));
    if (plan) return plan;
  }
  return null;
}

export interface ListPlansOptions {
  status?: AiPlanStatus | AiPlanStatus[];
  kind?: AiEditPlan['kind'];
  limit?: number;
}

export function listPlans(dataDir: string, projectIdInput: string, options: ListPlansOptions = {}): AiEditPlan[] {
  const projectId = assertProjectId(projectIdInput);
  const dir = plansDir(dataDir, projectId);
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith('.json') && !name.includes('.tmp-'));
  } catch {
    return [];
  }
  const statuses = options.status ? (Array.isArray(options.status) ? options.status : [options.status]) : null;
  const plans: AiEditPlan[] = [];
  for (const name of names) {
    const plan = readPlanFile(path.join(dir, name));
    if (!plan || plan.projectId !== projectId) continue;
    if (statuses && !statuses.includes(plan.status)) continue;
    if (options.kind && plan.kind !== options.kind) continue;
    plans.push(plan);
  }
  plans.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.planId.localeCompare(b.planId)));
  const limit = typeof options.limit === 'number' && options.limit > 0 ? Math.min(200, Math.floor(options.limit)) : 50;
  return plans.slice(0, limit);
}

export type PlanPatch = Partial<Omit<AiEditPlan, 'planId' | 'projectId' | 'createdAt'>>;

/** Update mutable plan fields (never planId/projectId/createdAt) and persist. */
export function updatePlan(dataDir: string, projectIdInput: string, planIdInput: string, patch: PlanPatch): AiEditPlan {
  const projectId = assertProjectId(projectIdInput);
  const planId = assertPlanId(planIdInput);
  const existing = getPlan(dataDir, projectId, planId);
  if (!existing) throw new ApiError(404, 'plan-not-found', 'AI edit plan was not found: ' + planId, { planId });
  const next: AiEditPlan = {
    ...existing,
    ...patch,
    planId: existing.planId,
    projectId: existing.projectId,
    createdAt: existing.createdAt,
    updatedAt: nowIso(),
  };
  if (patch.warnings && !Array.isArray(patch.warnings)) next.warnings = existing.warnings;
  return savePlan(dataDir, next);
}

/** Keep the newest `keep` plans; entries in `protect` are always kept. Returns removed count. */
export function prunePlans(dataDir: string, projectIdInput: string, keep = MAX_PLANS_PER_PROJECT, protect: string[] = []): number {
  const projectId = assertProjectId(projectIdInput);
  const dir = plansDir(dataDir, projectId);
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith('.json') && !name.includes('.tmp-'));
  } catch {
    return 0;
  }
  const protectSet = new Set(protect);
  const entries = names
    .map((name) => {
      const file = path.join(dir, name);
      const plan = readPlanFile(file);
      let mtime = 0;
      try {
        mtime = fs.statSync(file).mtimeMs;
      } catch {
        /* ignore */
      }
      return { name, file, planId: plan?.planId ?? name.slice(0, -'.json'.length), updatedAt: plan?.updatedAt ?? '', mtime };
    })
    .sort((a, b) => {
      if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
      return b.mtime - a.mtime;
    });
  let removed = 0;
  const kept: string[] = [];
  for (const entry of entries) {
    if (protectSet.has(entry.planId) || kept.length < keep) {
      kept.push(entry.planId);
      continue;
    }
    try {
      fs.rmSync(entry.file, { force: true });
      removed += 1;
    } catch {
      /* ignore */
    }
  }
  return removed;
}

/** Remove every persisted plan for a project (used when a project is deleted). */
export function deleteProjectPlans(dataDir: string, projectIdInput: string): void {
  try {
    const projectId = assertProjectId(projectIdInput);
    fs.rmSync(plansDir(dataDir, projectId), { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

/* ========================================================================== */
/* Baseline / trust helpers                                                    */
/* ========================================================================== */

export interface AiBaselineState {
  projectId: string;
  mainFile: string;
  latest: CompileResult | null;
  latestJobId: string | null;
  /** Official job that matches the current source fingerprint (null when stale or missing). */
  freshJobId: string | null;
  currentFingerprint: string;
  fresh: boolean;
  stale: boolean;
  hasSynctex: boolean;
}

/** Inspect the official build state for AI planning (read-only, never throws for stale data). */
export function readBaselineState(dataDir: string, projectIdInput: string): AiBaselineState {
  const projectId = assertProjectId(projectIdInput);
  let latest: CompileResult | null = null;
  try {
    latest = readLatestResult(dataDir, projectId);
  } catch {
    latest = null;
  }
  const mainFile = latest?.mainFile || 'main.tex';
  let currentFingerprint = '';
  try {
    currentFingerprint = computeProjectFingerprint(dataDir, projectId, { mainFile });
  } catch {
    currentFingerprint = '';
  }
  const fresh = Boolean(latest && currentFingerprint && latest.fingerprint === currentFingerprint);
  const stale = Boolean(latest && !fresh);
  const hasSynctex = Boolean(latest?.pdf?.hasSynctex);
  return {
    projectId,
    mainFile,
    latest,
    latestJobId: latest?.jobId ?? null,
    freshJobId: fresh && latest ? latest.jobId : null,
    currentFingerprint,
    fresh,
    stale,
    hasSynctex,
  };
}

/** True when the server-authoritative effective trust is untrusted. AI must not compile. */
export function isUntrustedProject(dataDir: string, projectIdInput: string): boolean {
  const projectId = assertProjectId(projectIdInput);
  try {
    return resolveEffectiveTrust(dataDir, projectId, 'trusted') === 'untrusted';
  } catch {
    return true;
  }
}

/* ========================================================================== */
/* Metric direction confirmations                                              */
/* ========================================================================== */

export function isDirectionValue(value: unknown): value is DirectionValue {
  return value === 'max' || value === 'min' || value === 'none';
}

export interface ParsedDirections {
  ok: boolean;
  directions: Record<number, DirectionValue>;
  errors: string[];
}

/** Parse a user/model supplied direction map (`{ "2": "min" }`); keys must be column indices. */
export function parseDirectionOverrides(input: unknown, label = 'confirmedDirections'): ParsedDirections {
  const errors: string[] = [];
  const directions: Record<number, DirectionValue> = {};
  if (input === undefined || input === null) return { ok: true, directions, errors };
  if (!isRecord(input)) return { ok: false, directions, errors: [label + ' must be an object keyed by column index.'] };
  for (const key of Object.keys(input)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      errors.push(label + ' contains a forbidden key.');
      continue;
    }
    if (!/^\d+$/.test(key)) {
      errors.push(label + ' key "' + key + '" is not a column index.');
      continue;
    }
    const column = Number(key);
    const value = (input as Record<string, unknown>)[key];
    if (!isDirectionValue(value)) {
      errors.push(label + '["' + key + '"] must be "max", "min" or "none".');
      continue;
    }
    directions[column] = value;
  }
  return { ok: errors.length === 0, directions, errors };
}

export interface ResolvedPlanDirections {
  entries: DirectionConfirmation[];
  directions: Record<number, DirectionValue>;
  unresolved: DirectionConfirmation[];
  changed: boolean;
}

/**
 * Merge explicit `confirmedDirections` (column -> direction) with a plan's
 * stored direction confirmations. Required confirmations that are still
 * unresolved are returned in `unresolved`.
 */
export function resolvePlanDirections(
  plan: Pick<AiEditPlan, 'directionConfirmations' | 'requiresDirectionConfirmation'>,
  confirmedDirections?: Record<string, unknown>,
): ResolvedPlanDirections {
  const parsed = parseDirectionOverrides(confirmedDirections, 'confirmedDirections');
  if (!parsed.ok) throw new ApiError(400, 'invalid-direction', parsed.errors.join(' '), { errors: parsed.errors });
  const overrides = parsed.directions;
  const entries: DirectionConfirmation[] = (plan.directionConfirmations ?? []).map((entry) => ({ ...entry }));
  const seen = new Set<number>();
  let changed = false;
  const directions: Record<number, DirectionValue> = {};
  for (const entry of entries) {
    seen.add(entry.column);
    const override = overrides[entry.column];
    if (override !== undefined) {
      if (entry.direction !== override || entry.confirmed !== true) {
        entry.direction = override;
        entry.confirmed = true;
        changed = true;
      }
      directions[entry.column] = override;
    } else if (entry.confirmed === true) {
      directions[entry.column] = entry.direction;
    }
  }
  for (const [column, direction] of Object.entries(overrides)) {
    const index = Number(column);
    if (!seen.has(index)) directions[index] = direction;
  }
  const unresolved = entries.filter((entry) => entry.required && entry.confirmed !== true);
  return { entries, directions, unresolved, changed };
}

/* ========================================================================== */
/* Isolated trial runner (reuses visualService V0.3 transactions)              */
/* ========================================================================== */

/**
 * Run one isolated trial compile through prepareTrial -> beginTrial -> finishTrial.
 * Never touches official builds or project source files. Failed candidates are
 * cleaned up; pre-flight failures (stale base, no SyncTeX, busy...) throw ApiError.
 */
export async function runIsolatedTrial(dataDir: string, compiler: CompilerService, request: TrialRequest): Promise<TrialResult> {
  const prepared = await prepareTrial(dataDir, compiler, request);
  const started = beginTrial(dataDir, compiler, prepared, () => {});
  let compileResult: CompileResult;
  try {
    compileResult = await started.done;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      removeCandidate(dataDir, request.projectId, started.candidateId);
    } catch {
      /* ignore */
    }
    return failedTrialResult(prepared, started.candidateId, message);
  }
  try {
    const trial = await finishTrial(dataDir, prepared, started.candidateId, compileResult);
    if (!trial.ok) {
      try {
        removeCandidate(dataDir, request.projectId, started.candidateId);
      } catch {
        /* ignore */
      }
    }
    return trial;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      removeCandidate(dataDir, request.projectId, started.candidateId);
    } catch {
      /* ignore */
    }
    return failedTrialResult(prepared, started.candidateId, message);
  }
}

/* ========================================================================== */
/* Build plan from a proposal (+ optional isolated trial)                      */
/* ========================================================================== */

export interface AiErrorShape {
  code: string;
  message: string;
  status?: number;
  details?: Record<string, unknown>;
}

export interface BuildPlanFromProposalInput {
  dataDir: string;
  compiler: CompilerService;
  projectId: string;
  kind: AiEditPlan['kind'];
  title: string;
  summary: string;
  patches: SourcePatch[];
  baseFingerprint: SourceVersion;
  baseJobId?: string | null;
  intent?: LayoutIntent | null;
  tableEdit?: TableEditSummary | null;
  textEdit?: TextEditSummary | null;
  directionConfirmations?: DirectionConfirmation[];
  requiresDirectionConfirmation?: boolean;
  proposalTool?: string;
  proposalArgs?: Record<string, unknown>;
  protectedContentCheck?: ProtectedContentCheck | null;
  warnings?: string[];
  createdBy?: AiEditPlan['createdBy'];
  model?: AiEditPlan['model'];
  /** Run an isolated trial compile when a fresh baseline with SyncTeX exists. Default false. */
  autoTrial?: boolean;
  trialOptions?: { engine?: TrialRequest['engine']; bibliography?: TrialRequest['bibliography']; timeoutMs?: number; label?: string };
}

export interface BuildPlanFromProposalResult {
  ok: boolean;
  plan: AiEditPlan;
  trial: TrialResult | null;
  needsTrial: boolean;
  untrusted: boolean;
  warnings: string[];
  /** Set when autoTrial was requested but could not run (e.g. untrusted-project). */
  trialSkippedReason?: string;
  error?: AiErrorShape;
}

/**
 * Create and persist an AI edit plan; when `autoTrial` is true and the project
 * has a fresh official build with SyncTeX, run the isolated trial pipeline and
 * attach trial/validation/candidateId. Baseline, SyncTeX, trust and busy
 * limitations leave the plan in `draft` with explicit warnings (never throw
 * for those); compile failures move the plan to `trial-failed`.
 */
export async function buildPlanFromProposal(input: BuildPlanFromProposalInput): Promise<BuildPlanFromProposalResult> {
  const projectId = assertProjectId(input.projectId);
  const warnings = [...(input.warnings ?? [])];
  const baseline = readBaselineState(input.dataDir, projectId);
  const untrusted = isUntrustedProject(input.dataDir, projectId);
  const fingerprintFresh = Boolean(baseline.currentFingerprint) && input.baseFingerprint === baseline.currentFingerprint;
  const baseJobId = input.baseJobId !== undefined ? input.baseJobId : baseline.freshJobId;
  if (!fingerprintFresh && baseline.currentFingerprint) {
    warnings.push('base-fingerprint-mismatch: the source files changed after this plan was prepared; the plan stays draft and must be re-planned.');
  }
  let plan = createPlan(input.dataDir, {
    projectId,
    kind: input.kind,
    title: input.title,
    summary: input.summary,
    patches: input.patches,
    baseFingerprint: input.baseFingerprint,
    baseJobId,
    intent: input.intent ?? null,
    tableEdit: input.tableEdit ?? null,
    textEdit: input.textEdit ?? null,
    directionConfirmations: input.directionConfirmations,
    requiresDirectionConfirmation: input.requiresDirectionConfirmation ?? false,
    ...(input.proposalTool ? { proposalTool: input.proposalTool } : {}),
    ...(input.proposalArgs ? { proposalArgs: input.proposalArgs } : {}),
    warnings,
    protectedContentCheck: input.protectedContentCheck ?? null,
    createdBy: input.createdBy ?? 'ai-tool',
    model: input.model ?? null,
    status: 'draft',
  });
  let trial: TrialResult | null = null;
  let needsTrial = true;
  let trialSkippedReason: string | undefined;
  const wantsTrial = Boolean(input.autoTrial);
  // Compile-fix trials must run even when the project currently has no fresh
  // successful build (that is the situation the fix is for).
  const compileFix = input.kind === 'compile-fix' || input.textEdit?.kind === 'compile-fix';

  if (input.requiresDirectionConfirmation) {
    trialSkippedReason = 'direction-confirmation-required';
    if (wantsTrial) warnings.push('direction-confirmation-required: metric directions must be confirmed by the user before a trial compile can run.');
  } else if (wantsTrial) {
    if (untrusted) {
      trialSkippedReason = 'untrusted-project';
      warnings.push('untrusted-project: AI auto-trial compile is disabled for untrusted projects; the plan stays draft until the project is trusted and explicitly trial-compiled.');
    } else if (input.patches.length === 0) {
      trialSkippedReason = 'empty-patches';
      warnings.push('empty-patches: the plan contains no source patches, so no trial compile was started.');
    } else if (compileFix || (baseline.latest && fingerprintFresh && !baseline.stale && baseline.hasSynctex)) {
      needsTrial = false;
      const trialRequest: TrialRequest = {
        projectId,
        baseFingerprint: baseline.currentFingerprint || input.baseFingerprint,
        baseJobId: baseline.latest?.jobId ?? input.baseJobId ?? 'no-baseline',
        patches: input.patches,
        intent: input.intent ?? null,
        tableEdit: input.tableEdit ?? null,
        textEdit: input.textEdit ?? null,
        label: input.trialOptions?.label ?? input.title,
        ...(input.trialOptions?.engine ? { engine: input.trialOptions.engine } : {}),
        ...(input.trialOptions?.bibliography ? { bibliography: input.trialOptions.bibliography } : {}),
        ...(input.trialOptions?.timeoutMs !== undefined ? { timeoutMs: input.trialOptions.timeoutMs } : {}),
      };
      try {
        trial = await runIsolatedTrial(input.dataDir, input.compiler, trialRequest);
      } catch (error) {
        trial = null;
        if (error instanceof ApiError) {
          trialSkippedReason = error.code;
          warnings.push(error.code + ': ' + error.message + ' (the plan stays draft; run trialCompile once the baseline is ready.)');
        } else {
          trialSkippedReason = 'trial-unavailable';
          warnings.push('trial-unavailable: ' + (error instanceof Error ? error.message : String(error)) + ' (the plan stays draft.)');
        }
      }
      if (trial) {
        const compiledOk = trial.ok && (trial.status === 'success' || trial.status === 'warning');
        const validationFailed = trial.validation?.status === 'compile-failed';
        if (input.textEdit && trial.textEdit === undefined) {
          trial = { ...trial, textEdit: input.textEdit };
        }
        const validation = trial.validation;
        if (!compiledOk || validationFailed) {
          warnings.push('trial-failed: the isolated trial compile failed; fix the source and re-run the trial.');
          if (trial.message) warnings.push(trial.message);
          needsTrial = true;
          plan = updatePlan(input.dataDir, projectId, plan.planId, {
            status: 'trial-failed',
            trial,
            validation,
            candidateId: trial.candidateId,
            candidatePdfUrl: trial.candidatePdfUrl,
            baseJobId: trial.baseJobId,
            baseFingerprint: trial.baseFingerprint,
            warnings,
          });
        } else {
          if (validation && validation.status !== 'satisfied') {
            warnings.push('validation-' + validation.status + ': ' + validation.summary);
          }
          needsTrial = validation?.status === 'unsatisfied' || validation?.status === 'unverifiable';
          plan = updatePlan(input.dataDir, projectId, plan.planId, {
            status: 'trial-ready',
            trial,
            validation,
            candidateId: trial.candidateId,
            candidatePdfUrl: trial.candidatePdfUrl,
            baseJobId: trial.baseJobId,
            baseFingerprint: trial.baseFingerprint,
            warnings,
          });
        }
      }
    } else if (!baseline.latest) {
      trialSkippedReason = 'no-baseline-build';
      warnings.push('no-baseline-build: no successful official build exists yet; autotrial was skipped and the plan stays draft. Compile the project first, then run trialCompile.');
    } else if (!fingerprintFresh || baseline.stale) {
      trialSkippedReason = 'stale-base';
      warnings.push('stale-base: the official PDF is stale relative to the current sources; autotrial was skipped and the plan stays draft. Recompile, then run trialCompile.');
    } else if (!baseline.hasSynctex) {
      trialSkippedReason = 'synctex-required';
      warnings.push('synctex-required: the official build has no SyncTeX data; autotrial was skipped and the plan stays draft. Recompile with SyncTeX enabled, then run trialCompile.');
    }
  }

  if (plan.status === 'draft' && warnings.length !== (input.warnings?.length ?? 0)) {
    plan = savePlan(input.dataDir, { ...plan, warnings, updatedAt: nowIso() });
  }
  return {
    ok: true,
    plan,
    trial,
    needsTrial,
    untrusted,
    warnings,
    ...(trialSkippedReason ? { trialSkippedReason } : {}),
  };
}

/* ========================================================================== */
/* Apply / discard                                                             */
/* ========================================================================== */

export interface ApplyPlanInput {
  projectId: string;
  confirm: boolean;
  confirmedDirections?: Record<string, 'max' | 'min' | 'none'>;
}

export interface ApplyPlanResult extends AiPlanApplyResponse {
  /** Suggested HTTP status for the route adapter (200 on success). */
  httpStatus?: number;
  plan?: AiEditPlan;
}

function applyError(
  httpStatus: number,
  code: string,
  projectId: string,
  planId: string,
  message: string,
  extra: { details?: Record<string, unknown>; stale?: boolean; plan?: AiEditPlan | null } = {},
): ApplyPlanResult {
  return {
    ok: false,
    planId,
    projectId,
    message,
    httpStatus,
    ...(extra.stale ? { stale: true } : {}),
    ...(extra.plan ? { plan: extra.plan } : {}),
    error: { code, message, ...(extra.details ? { details: extra.details } : {}) },
  };
}

function loadPlanForProject(dataDir: string, projectId: string, planId: string): AiEditPlan {
  const plan = getPlan(dataDir, projectId, planId);
  if (plan) {
    if (plan.projectId !== projectId) {
      throw new ApiError(403, 'cross-project-denied', 'The plan belongs to a different project.', { planId, planProjectId: plan.projectId, requestProjectId: projectId });
    }
    return plan;
  }
  const elsewhere = findPlanAcrossProjects(dataDir, planId);
  if (elsewhere && elsewhere.projectId !== projectId) {
    throw new ApiError(403, 'cross-project-denied', 'The plan belongs to project "' + elsewhere.projectId + '", not "' + projectId + '".', {
      planId,
      planProjectId: elsewhere.projectId,
      requestProjectId: projectId,
    });
  }
  throw new ApiError(404, 'plan-not-found', 'AI edit plan was not found: ' + planId, { planId });
}

/**
 * Apply an AI edit plan through the V0.3 source-patch transaction pipeline.
 * Requires explicit `confirm: true`; never auto-applies.
 */
export async function applyPlan(
  dataDir: string,
  compiler: CompilerService,
  planIdInput: string,
  input: ApplyPlanInput,
): Promise<ApplyPlanResult> {
  const planIdForError = typeof planIdInput === 'string' ? planIdInput : String(planIdInput ?? '');
  let projectId = '';
  try {
    if (!input || typeof input !== 'object') throw new ApiError(400, 'invalid-apply-request', 'An apply request body is required.');
    projectId = assertProjectId(input.projectId);
    const planId = assertPlanId(planIdInput);
    const plan = loadPlanForProject(dataDir, projectId, planId);

    if (input.confirm !== true) {
      return applyError(400, 'confirmation-required', projectId, planId, 'Applying an AI edit plan requires explicit confirmation (confirm: true). Nothing was applied.', { plan });
    }
    if (plan.status === 'applied') {
      return applyError(409, 'plan-already-applied', projectId, planId, 'This plan has already been applied.', {
        details: { transactionId: plan.transactionId, appliedAt: plan.appliedAt },
        plan,
      });
    }
    if (plan.status === 'discarded') {
      return applyError(409, 'plan-discarded', projectId, planId, 'This plan was discarded and can no longer be applied.', { plan });
    }
    if (plan.status === 'expired') {
      return applyError(409, 'plan-expired', projectId, planId, 'This plan has expired; create a new plan from the current sources.', { plan });
    }
    if (plan.status === 'trial-failed') {
      return applyError(409, 'trial-failed', projectId, planId, 'The trial compile for this plan failed; fix the source and run trialCompile again before applying.', { plan });
    }
    if (plan.protectedContentCheck && plan.protectedContentCheck.ok !== true) {
      return applyError(422, 'protected-content-violation', projectId, planId, 'The protected-content check did not pass; this suggestion must not be applied automatically.', {
        details: { protectedContentCheck: plan.protectedContentCheck },
        plan,
      });
    }

    // Merge explicit direction confirmations with the plan's stored state.
    let resolvedDirections: ResolvedPlanDirections;
    try {
      resolvedDirections = resolvePlanDirections(plan, input.confirmedDirections);
    } catch (error) {
      if (error instanceof ApiError) {
        return applyError(error.status, error.code, projectId, planId, error.message, { details: asDetails(error.details), plan });
      }
      throw error;
    }
    if (resolvedDirections.unresolved.length > 0) {
      return applyError(409, 'direction-confirmation-required', projectId, planId, 'Metric directions for uncertain columns must be confirmed before this table plan can be applied.', {
        details: {
          directionConfirmations: resolvedDirections.entries,
          unresolvedColumns: resolvedDirections.unresolved.map((entry) => entry.column),
        },
        plan,
      });
    }
    if (plan.requiresDirectionConfirmation && plan.patches.length === 0) {
      return applyError(409, 'trial-required', projectId, planId, 'This plan only records pending direction confirmations. Re-run proposeTableFormatting with confirmedDirections to build patches and a trial candidate, then apply that plan.', {
        details: { needsReproposal: true, confirmedDirections: resolvedDirections.directions, directionConfirmations: resolvedDirections.entries },
        plan,
      });
    }

    // Trial candidate + validation evidence are mandatory.
    const trial = plan.trial ?? null;
    const validation = plan.validation ?? trial?.validation ?? null;
    if (!plan.candidateId) {
      return applyError(409, 'trial-required', projectId, planId, 'This plan has no trial candidate. Run trialCompile and review the validation report before applying.', { plan });
    }
    if (!validation) {
      return applyError(409, 'trial-required', projectId, planId, 'This plan has no layout validation report. Run trialCompile before applying.', { plan });
    }
    if (validation.status === 'compile-failed') {
      return applyError(409, 'trial-failed', projectId, planId, 'The trial candidate did not compile; nothing was applied.', { details: { validation }, plan });
    }
    if (trial && trial.ok !== true) {
      return applyError(409, 'trial-failed', projectId, planId, 'The trial compile failed; nothing was applied.', { details: { trialStatus: trial.status }, plan });
    }
    if (Array.isArray(plan.patches) === false || plan.patches.length === 0) {
      return applyError(400, 'empty-plan', projectId, planId, 'This plan contains no source patches to apply.', { plan });
    }
    const candidateId = plan.candidateId;
    if (!CANDIDATE_ID_RE.test(candidateId)) {
      return applyError(400, 'invalid-candidate-id', projectId, planId, 'The plan records an invalid trial candidate id.', { plan });
    }

    // Stale base fingerprint: report 409 without touching the plan.
    const baseline = readBaselineState(dataDir, projectId);
    if (!baseline.currentFingerprint || plan.baseFingerprint !== baseline.currentFingerprint) {
      return applyError(409, 'base-fingerprint-mismatch', projectId, planId, 'The source files changed after this plan was prepared. Nothing was applied; re-plan from the current sources.', {
        stale: true,
        details: { planFingerprint: plan.baseFingerprint, currentFingerprint: baseline.currentFingerprint },
        plan,
      });
    }

    let applied;
    try {
      applied = await applyVisualPatches(dataDir, compiler, {
        projectId,
        baseFingerprint: plan.baseFingerprint,
        patches: plan.patches,
        candidateId,
        intent: plan.intent ?? null,
        tableEdit: plan.tableEdit ?? null,
        textEdit: plan.textEdit ?? null,
        reason: plan.title || 'AI edit plan',
        objectId: plan.intent?.objectId ?? plan.tableEdit?.tableObjectId ?? plan.textEdit?.objectId,
      });
    } catch (error) {
      if (error instanceof ApiError) {
        const stale = error.status === 409 && ['base-fingerprint-mismatch', 'stale-base', 'stale-build', 'base-text-mismatch'].includes(error.code);
        return applyError(error.status, error.code, projectId, planId, error.message, {
          ...(stale ? { stale: true } : {}),
          details: asDetails(error.details),
          plan,
        });
      }
      const message = error instanceof Error ? error.message : String(error);
      return applyError(500, 'apply-failed', projectId, planId, 'Applying the plan failed: ' + message, { plan });
    }

    const now = nowIso();
    const nextPlan = savePlan(dataDir, {
      ...plan,
      status: 'applied',
      appliedAt: now,
      updatedAt: now,
      transactionId: applied.transactionId,
      directionConfirmations: resolvedDirections.entries,
      requiresDirectionConfirmation: false,
      warnings: plan.warnings,
    });
    return {
      ok: true,
      planId,
      projectId,
      transactionId: applied.transactionId,
      fingerprint: applied.fingerprint,
      promoted: applied.promoted,
      ...(applied.promotedJobId ? { promotedJobId: applied.promotedJobId } : {}),
      latest: applied.latest,
      stale: applied.stale,
      files: applied.files.map((file) => ({ path: file.path, content: file.content })),
      message: applied.message ?? 'Plan applied.',
      httpStatus: 200,
      plan: nextPlan,
    };
  } catch (error) {
    if (error instanceof ApiError) {
      return applyError(error.status, error.code, projectId, planIdForError, error.message, { details: asDetails(error.details) });
    }
    const message = error instanceof Error ? error.message : String(error);
    return applyError(500, 'apply-failed', projectId, planIdForError, 'Applying the plan failed: ' + message);
  }
}

function asDetails(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  if (value === undefined || value === null) return undefined;
  return { detail: value };
}

export interface DiscardPlanInput {
  projectId: string;
  /** Remove the trial candidate directory too (default true). */
  removeCandidate?: boolean;
}

export interface DiscardPlanResult {
  ok: boolean;
  planId: string;
  projectId: string;
  status?: AiEditPlan['status'];
  candidateRemoved?: boolean;
  plan?: AiEditPlan;
  message: string;
  error?: AiErrorShape;
  httpStatus?: number;
}

/** Discard a plan (and its unpromoted candidate build); never discards an applied plan. */
export async function discardPlan(
  dataDir: string,
  planIdInput: string,
  input: DiscardPlanInput,
): Promise<DiscardPlanResult> {
  const planIdForError = typeof planIdInput === 'string' ? planIdInput : String(planIdInput ?? '');
  let projectId = '';
  try {
    if (!input || typeof input !== 'object') throw new ApiError(400, 'invalid-discard-request', 'A discard request body is required.');
    projectId = assertProjectId(input.projectId);
    const planId = assertPlanId(planIdInput);
    const plan = loadPlanForProject(dataDir, projectId, planId);
    if (plan.status === 'applied') {
      return {
        ok: false,
        planId,
        projectId,
        status: plan.status,
        plan,
        message: 'This plan has already been applied; its candidate was promoted or consumed and cannot be discarded.',
        httpStatus: 409,
        error: { code: 'plan-already-applied', message: 'Applied plans cannot be discarded.', status: 409, details: { transactionId: plan.transactionId } },
      };
    }
    let candidateRemoved = false;
    const remove = input.removeCandidate !== false;
    if (remove && plan.candidateId && CANDIDATE_ID_RE.test(plan.candidateId)) {
      try {
        removeCandidate(dataDir, projectId, plan.candidateId);
        candidateRemoved = true;
      } catch {
        candidateRemoved = false;
      }
    }
    const now = nowIso();
    const next = savePlan(dataDir, {
      ...plan,
      status: 'discarded',
      updatedAt: now,
      warnings: [...plan.warnings, 'Plan discarded by the user; no source files were changed.'],
    });
    return {
      ok: true,
      planId,
      projectId,
      status: 'discarded',
      candidateRemoved,
      plan: next,
      message: 'Plan discarded; no source files were changed.',
      httpStatus: 200,
    };
  } catch (error) {
    if (error instanceof ApiError) {
      return {
        ok: false,
        planId: planIdForError,
        projectId,
        message: error.message,
        httpStatus: error.status,
        error: { code: error.code, message: error.message, status: error.status, details: asDetails(error.details) },
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      planId: planIdForError,
      projectId,
      message: 'Discarding the plan failed: ' + message,
      httpStatus: 500,
      error: { code: 'discard-failed', message: 'Discarding the plan failed: ' + message, status: 500 },
    };
  }
}

/* ========================================================================== */
/* Small accessors for route adapters                                          */
/* ========================================================================== */

export { DIRECTION_VALUES, CANDIDATE_ID_RE };
