/**
 * EasyTex V0.4 — AI tool registry, deterministic tools and edit-plan integration tests.
 *
 * Runs against a real isolated local service + real TeX Live installation (temp data dir).
 * No mock LaTeX/PDF is used for the trial flows; PDF geometry comes from real builds.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AiEditPlan, AiToolExecutionRequest, AiToolExecutionResult, ProjectSnapshot, ProtectedContentCheck } from '../shared/aiContracts';
import * as svc from './helpers/localService';
import {
  AI_AUTO_TRIAL_TOOLS,
  AI_PROPOSAL_TOOLS,
  AI_READ_ONLY_TOOLS,
  AI_TOOL_NAMES,
  AI_TOOL_REGISTRY,
  AI_VALIDATION_TOOLS,
  aiToolErrorStatus,
  applyPlan,
  confirmPlanDirections,
  createPlan,
  discardPlan,
  executeTool,
  getPlan,
  getToolDefinition,
  listPlans,
  listToolDefinitions,
  prunePlans,
  toolSchemasForModel,
  toolSupportsAutoTrial,
  updatePlan,
  type AiToolDeps,
  type AiToolResult,
} from '../server/ai/tools';
import { readLatestResult } from '../server/jobStore';
import { readProjectTextFile } from '../server/projectFiles';
import { undoVisualTransaction } from '../server/visualService';
import { getLiteratureChunks, saveLiteratureExtraction } from '../server/ai/literatureStore';
import { saveTerm } from '../server/ai/terminology';
import {
  compileProject,
  CONFIRM_TABLE_TEX,
  currentFingerprint,
  findRange,
  makeSnapshot,
  paperFor,
  METRICS_TABLE_TEX,
  patchInvariants,
  STALE_FIX_BASELINE_TEX,
  STALE_FIX_BROKEN_TEX,
  UNTRUSTED_BUILT_TEX,
  UNTRUSTED_TEX,
  WARNING_FIX_TEX,
} from './helpers/aiToolsHelper';

let ts: svc.TestService;
const importedProjects: string[] = [];

beforeAll(async () => {
  ts = await svc.startTestService();
}, 180_000);

afterAll(async () => {
  if (ts) await svc.closeTestService(ts);
}, 120_000);

async function importFixture(projectId: string, entries: svc.FixtureEntry[], options: { trusted?: boolean } = {}): Promise<void> {
  importedProjects.push(projectId);
  if (options.trusted === false) {
    await svc.importFiles(ts, projectId, svc.fixtureInputs(entries));
    return;
  }
  await svc.importFixtureProject(ts, projectId, entries);
}

function callTool(
  projectId: string,
  name: string,
  args: Record<string, unknown> = {},
  extra: Partial<Omit<AiToolExecutionRequest, 'projectId' | 'tool' | 'args'>> = {},
  deps?: AiToolDeps,
): Promise<AiToolResult> {
  return executeTool(ts.dataDir, ts.service.compiler, { projectId, tool: name, args, ...extra }, deps);
}

function expectError(result: AiToolExecutionResult | AiToolResult, code: string): void {
  expect(result.ok, 'expected error ' + code + ' but tool succeeded: ' + JSON.stringify(result.warnings)).toBe(false);
  expect(result.error?.code, JSON.stringify(result.error)).toBe(code);
  expect(result.plan ?? null).toBeNull();
}

function sourceOf(projectId: string, file = 'main.tex'): string {
  return readProjectTextFile(ts.dataDir, projectId, file);
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const index = haystack.indexOf(needle, from);
    if (index < 0) return count;
    count += 1;
    from = index + needle.length;
  }
}

function writeSource(projectId: string, text: string, file = 'main.tex'): void {
  fs.writeFileSync(path.join(ts.dataDir, 'projects', projectId, ...file.split('/')), text, 'utf8');
}

function candidateDir(projectId: string, candidateId: string): string {
  return path.join(ts.dataDir, 'visual', 'candidates', projectId, candidateId);
}

/* ========================================================================== */
/* 1. Registry completeness, permissions and schemas                           */
/* ========================================================================== */

describe('AI tool registry', () => {
  const EXPECTED_READ = ['getProjectContext', 'searchLiterature', 'getPaperSection', 'listPaperObjects', 'getFigureProperties', 'getTableData', 'getCompileDiagnostics', 'checkTerminology', 'getExperimentSummary'];
  const EXPECTED_PROPOSE = ['proposeTextPatch', 'proposeTableFormatting', 'proposeFigureLayout', 'proposeTableLayout', 'proposeCompileFix', 'createLayoutIntent'];
  const EXPECTED_VALIDATE = ['validateSourcePatch', 'validateTableFormatting', 'trialCompile', 'getLayoutValidation', 'comparePdfGeometry'];

  it('registers exactly the 20 named tools with the right permission classes', () => {
    expect(AI_TOOL_NAMES).toHaveLength(20);
    expect(new Set(AI_TOOL_NAMES).size).toBe(20);
    expect([...AI_READ_ONLY_TOOLS]).toEqual(EXPECTED_READ);
    expect([...AI_PROPOSAL_TOOLS]).toEqual(EXPECTED_PROPOSE);
    expect([...AI_VALIDATION_TOOLS]).toEqual(EXPECTED_VALIDATE);
    expect(Object.keys(AI_TOOL_REGISTRY).sort()).toEqual([...EXPECTED_READ, ...EXPECTED_PROPOSE, ...EXPECTED_VALIDATE].sort());
    for (const name of EXPECTED_READ) expect(AI_TOOL_REGISTRY[name as keyof typeof AI_TOOL_REGISTRY].permission).toBe('read');
    for (const name of EXPECTED_PROPOSE) expect(AI_TOOL_REGISTRY[name as keyof typeof AI_TOOL_REGISTRY].permission).toBe('propose');
    for (const name of EXPECTED_VALIDATE) expect(AI_TOOL_REGISTRY[name as keyof typeof AI_TOOL_REGISTRY].permission).toBe('validate');
    expect(listToolDefinitions()).toHaveLength(20);
  });

  it('every definition is project-bound with bilingual titles, descriptions and a strict JSON schema', () => {
    for (const def of listToolDefinitions()) {
      expect(def.projectBound).toBe(true);
      expect(def.title.length).toBeGreaterThan(3);
      expect(def.titleZh && def.titleZh.length).toBeGreaterThan(1);
      expect(def.description.length).toBeGreaterThan(25);
      expect(def.parameters.type).toBe('object');
      expect(def.parameters.additionalProperties).toBe(false);
      expect(Object.keys(def.parameters.properties).length).toBeGreaterThan(0);
      for (const required of def.parameters.required ?? []) {
        expect(Object.prototype.hasOwnProperty.call(def.parameters.properties, required), def.name + ' required ' + required).toBe(true);
      }
    }
    expect(getToolDefinition('getTableData')?.titleZh).toBe('读取表格数据');
    expect(getToolDefinition('doesNotExist')).toBeNull();
  });

  it('exposes schemas for the model, filtered by tool name or permission class', () => {
    const all = toolSchemasForModel();
    expect(all).toHaveLength(20);
    expect(all.map((schema) => schema.name)).toEqual([...AI_TOOL_NAMES]);
    for (const schema of all) {
      expect(schema.parameters.type).toBe('object');
      expect(schema.name).toBeTruthy();
      expect(schema.description).toBeTruthy();
    }
    expect(toolSchemasForModel(['read']).map((schema) => schema.name)).toEqual(EXPECTED_READ);
    expect(toolSchemasForModel(['validate']).map((schema) => schema.name)).toEqual(EXPECTED_VALIDATE);
    expect(toolSchemasForModel(['propose']).map((schema) => schema.name)).toEqual(EXPECTED_PROPOSE);
    expect(toolSchemasForModel(['searchLiterature', 'proposeTextPatch', 'read']).map((schema) => schema.name)).toEqual(['getProjectContext', 'searchLiterature', 'getPaperSection', 'listPaperObjects', 'getFigureProperties', 'getTableData', 'getCompileDiagnostics', 'checkTerminology', 'getExperimentSummary', 'proposeTextPatch']);
    expect(toolSchemasForModel(['not-a-tool'])).toEqual([]);
    // Experimental flags for the orchestrator.
    expect([...AI_AUTO_TRIAL_TOOLS]).toEqual(EXPECTED_PROPOSE);
    expect(toolSupportsAutoTrial('proposeTableFormatting')).toBe(true);
    expect(toolSupportsAutoTrial('proposeTextPatch')).toBe(true);
    expect(toolSupportsAutoTrial('createLayoutIntent')).toBe(true);
    expect(toolSupportsAutoTrial('trialCompile')).toBe(false);
    expect(toolSupportsAutoTrial('getProjectContext')).toBe(false);
    expect(aiToolErrorStatus('untrusted-project')).toBe(403);
    expect(aiToolErrorStatus('cross-project-denied')).toBe(403);
    expect(aiToolErrorStatus('base-fingerprint-mismatch')).toBe(409);
    expect(aiToolErrorStatus('protected-content-violation')).toBe(422);
  });

  it('advertises the key argument shapes the orchestrator/test provider rely on', () => {
    const props = (name: string) => AI_TOOL_REGISTRY[name as keyof typeof AI_TOOL_REGISTRY].parameters.properties;
    expect(Object.keys(props('searchLiterature'))).toEqual(expect.arrayContaining(['query', 'literatureIds', 'topK']));
    expect(AI_TOOL_REGISTRY.searchLiterature.parameters.required).toEqual(['query']);
    expect(Object.keys(props('getTableData'))).toEqual(expect.arrayContaining(['tableObjectId', 'label', 'includeSource']));
    expect(Object.keys(props('proposeTableFormatting')).sort()).toEqual(['autoTrial', 'confirmedDirections', 'edits', 'label', 'reason', 'tableObjectId', 'title']);
    expect(props('proposeTableFormatting').edits.properties && Object.keys(props('proposeTableFormatting').edits.properties!)).toEqual(expect.arrayContaining(['values', 'directions', 'highlightEnabled']));
    expect(Object.keys(props('proposeFigureLayout'))).toEqual(expect.arrayContaining(['objectId', 'label', 'target', 'layout', 'placement', 'widthExpression', 'caption', 'centering', 'reason', 'autoTrial']));
    expect(Object.keys(props('proposeTextPatch'))).toEqual(expect.arrayContaining(['file', 'start', 'end', 'originalText', 'suggestedText', 'paragraphId', 'action', 'objectId', 'autoTrial']));
    expect(Object.keys(props('proposeCompileFix'))).toEqual(expect.arrayContaining(['diagnostic', 'file', 'line', 'suggestedText', 'start', 'end', 'originalText', 'action', 'autoTrial']));
    expect(Object.keys(props('createLayoutIntent'))).toEqual(expect.arrayContaining(['objectId', 'label', 'target', 'layout', 'placement', 'widthExpression', 'caption', 'centering', 'intent']));
    expect(Object.keys(props('trialCompile'))).toEqual(expect.arrayContaining(['planId', 'patches', 'intent', 'tableEdit', 'textEdit', 'baseFingerprint', 'baseJobId']));
    expect(Object.keys(props('comparePdfGeometry'))).toEqual(expect.arrayContaining(['planId', 'candidateId', 'objectId', 'label', 'baseJobId']));
    expect(Object.keys(props('getProjectContext'))).toEqual(expect.arrayContaining(['maxChars', 'includeFiles', 'includeSections', 'includeTerms']));
  });
});

/* ========================================================================== */
/* 2. Plan store invariants (isolated temp data dir)                           */
/* ========================================================================== */

describe('AI plan store', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eastex-ai-plans-'));
  const projectA = 'plan-store-a';
  const projectB = 'plan-store-b';
  afterAll(() => {
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  function basePlanInput(projectId: string, index = 0) {
    return {
      projectId,
      kind: 'text' as const,
      title: 'Plan ' + index,
      summary: 'Summary ' + index,
      patches: [{ file: 'main.tex', start: 0, end: 0, originalText: '', newText: 'x' + index, reason: 'test' }],
      baseFingerprint: 'fingerprint-' + index,
      warnings: [],
      proposalTool: 'proposeTextPatch',
      proposalArgs: { file: 'main.tex', start: 0, end: 0, originalText: '', suggestedText: 'x' + index },
    };
  }

  it('creates, reads, lists and updates plans with project isolation and atomic JSON files', () => {
    const plan = createPlan(tempDir, basePlanInput(projectA, 1));
    expect(plan.planId).toMatch(/^plan-[a-z0-9-]+$/);
    expect(plan.projectId).toBe(projectA);
    expect(plan.status).toBe('draft');
    expect(plan.proposalTool).toBe('proposeTextPatch');
    expect(plan.proposalArgs).toEqual(basePlanInput(projectA, 1).proposalArgs);
    expect(plan.warnings).toEqual([]);
    const file = path.join(tempDir, 'ai', 'projects', projectA, 'plans', plan.planId + '.json');
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.readdirSync(path.dirname(file)).filter((name) => name.includes('.tmp-'))).toEqual([]);
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as AiEditPlan;
    expect(parsed.planId).toBe(plan.planId);
    expect(parsed.proposalTool).toBe('proposeTextPatch');
    expect(getPlan(tempDir, projectA, plan.planId)?.planId).toBe(plan.planId);
    expect(getPlan(tempDir, projectB, plan.planId)).toBeNull();
    expect(getPlan(tempDir, projectA, '../escape')).toBeNull();
    const other = createPlan(tempDir, basePlanInput(projectB, 2));
    expect(listPlans(tempDir, projectA).map((item) => item.planId)).toEqual([plan.planId]);
    expect(listPlans(tempDir, projectB).map((item) => item.planId)).toEqual([other.planId]);
    const updated = updatePlan(tempDir, projectA, plan.planId, { status: 'trial-ready', warnings: ['hello'], candidateId: 'cand-abcdef12' });
    expect(updated.status).toBe('trial-ready');
    expect(updated.warnings).toEqual(['hello']);
    expect(getPlan(tempDir, projectA, plan.planId)?.status).toBe('trial-ready');
    expect(() => updatePlan(tempDir, projectA, 'plan-missing-000000', { status: 'draft' })).toThrow(/not found/i);
    expect(() => createPlan(tempDir, { ...basePlanInput(projectA), projectId: '../bad' })).toThrow(/Project id/i);
  });

  it('prunes to the newest 30 plans while protecting the plan just written', () => {
    const projectId = 'plan-store-prune';
    const ids: string[] = [];
    for (let i = 0; i < 33; i += 1) {
      const plan = createPlan(tempDir, basePlanInput(projectId, i));
      ids.push(plan.planId);
      // Ensure deterministic ordering by updatedAt even within one millisecond.
      updatePlan(tempDir, projectId, plan.planId, { warnings: ['tick-' + String(i).padStart(2, '0')] });
    }
    const listed = listPlans(tempDir, projectId, { limit: 200 });
    expect(listed).toHaveLength(30);
    expect(listed.map((plan) => plan.planId)).toContain(ids[ids.length - 1]);
    expect(listed.map((plan) => plan.planId)).not.toContain(ids[0]);
    const files = fs.readdirSync(path.join(tempDir, 'ai', 'projects', projectId, 'plans')).filter((name) => name.endsWith('.json'));
    expect(files).toHaveLength(30);
    expect(prunePlans(tempDir, projectId, 30, [])).toBe(0);
  });

  it('discards a plan idempotently, removes its candidate when present and rejects applied plans', async () => {
    const projectId = 'plan-store-discard';
    const created = createPlan(tempDir, { ...basePlanInput(projectId, 9), status: 'trial-ready' });
    const plan = updatePlan(tempDir, projectId, created.planId, { candidateId: 'cand-test0001' });
    const candidatePath = path.join(tempDir, 'visual', 'candidates', projectId, 'cand-test0001');
    fs.mkdirSync(candidatePath, { recursive: true });
    fs.writeFileSync(path.join(candidatePath, 'candidate.json'), '{}');
    const discarded = await discardPlan(tempDir, plan.planId, { projectId, removeCandidate: true });
    expect(discarded.ok).toBe(true);
    expect(discarded.status).toBe('discarded');
    expect(discarded.candidateRemoved).toBe(true);
    expect(fs.existsSync(candidatePath)).toBe(false);
    expect(getPlan(tempDir, projectId, plan.planId)?.status).toBe('discarded');
    const again = await discardPlan(tempDir, plan.planId, { projectId });
    expect(again.ok).toBe(true);
    expect(again.status).toBe('discarded');
    const appliedDraft = createPlan(tempDir, { ...basePlanInput(projectId, 10), status: 'applied' });
    const applied = updatePlan(tempDir, projectId, appliedDraft.planId, { transactionId: 'txn-applied' });
    const reject = await discardPlan(tempDir, applied.planId, { projectId });
    expect(reject.ok).toBe(false);
    expect(reject.error?.code).toBe('plan-already-applied');
    const cross = await discardPlan(tempDir, plan.planId, { projectId: projectB });
    expect(cross.ok).toBe(false);
    expect(cross.error?.code).toBe('cross-project-denied');
    const missing = await discardPlan(tempDir, 'plan-missing-000000', { projectId });
    expect(missing.ok).toBe(false);
    expect(missing.error?.code).toBe('plan-not-found');
  });
});

/* ========================================================================== */
/* 3. Execution boundary: untrusted projects, validation errors, cross-project */
/* ========================================================================== */

describe('AI tool execution boundary', () => {
  const untrusted = 'ai-untrusted';
  const untrustedBuilt = 'ai-untrusted-built';

  beforeAll(async () => {
    importedProjects.push(untrusted, untrustedBuilt);
    await svc.importFiles(ts, untrusted, [{ path: 'main.tex', text: UNTRUSTED_TEX }]);
    await svc.importFiles(ts, untrustedBuilt, [{ path: 'main.tex', text: UNTRUSTED_BUILT_TEX }]);
    // User-triggered build on an untrusted project (restricted mode); AI must still never compile.
    const run = await svc.compile(ts, { projectId: untrustedBuilt, mainFile: 'main.tex', engine: 'pdflatex', trust: 'untrusted', synctex: true, timeoutMs: 30_000 });
    expect(['success', 'warning']).toContain(run.result.status);
    expect(run.result.trusted).toBe(false);
  }, 120_000);

  it('rejects unknown tools, malformed arguments and malformed project ids with structured errors', async () => {
    const unknown = await callTool(untrusted, 'deleteEverything', { path: '/etc/passwd' });
    expectError(unknown, 'unknown-tool');
    expect(unknown.error?.status).toBe(400);
    expect((unknown.error?.details as { allowedTools?: string[] })?.allowedTools).toHaveLength(20);
    const badProject = await executeTool(ts.dataDir, ts.service.compiler, { projectId: '../escape', tool: 'getProjectContext', args: {} });
    expectError(badProject, 'invalid-project-id');
    const missingProject = await callTool('ai-no-such-project', 'getProjectContext', {});
    expectError(missingProject, 'project-not-found');
    const badArgs = await executeTool(ts.dataDir, ts.service.compiler, { projectId: untrusted, tool: 'getProjectContext', args: 'not-an-object' as unknown as Record<string, unknown> });
    expectError(badArgs, 'invalid-tool-arguments');
    const unknownArg = await callTool(untrusted, 'getProjectContext', { bogus: true });
    expectError(unknownArg, 'invalid-tool-arguments');
    expect((unknownArg.error?.details as { errors?: string[] })?.errors?.join(' ')).toMatch(/bogus/);
    const wrongType = await callTool(untrusted, 'getProjectContext', { maxChars: 'many' });
    expectError(wrongType, 'invalid-tool-arguments');
    const outOfRange = await callTool(untrusted, 'getProjectContext', { maxChars: 5 });
    expectError(outOfRange, 'invalid-tool-arguments');
    const badEnum = await callTool(untrusted, 'listPaperObjects', { type: 'chart' });
    expectError(badEnum, 'invalid-tool-arguments');
    const missingRequired = await callTool(untrusted, 'searchLiterature', {});
    expectError(missingRequired, 'invalid-tool-arguments');
    const badType = await callTool(untrusted, 'proposeTextPatch', { suggestedText: 'x', file: 'main.tex', start: 'zero', end: 1, originalText: 'a' });
    expectError(badType, 'invalid-tool-arguments');
    const arrayArgs = await executeTool(ts.dataDir, ts.service.compiler, { projectId: untrusted, tool: 'getProjectContext', args: [] as unknown as Record<string, unknown> });
    expectError(arrayArgs, 'invalid-tool-arguments');
  });

  it('denies cross-project arguments, snapshots and tool targets', async () => {
    const argsProject = await callTool(untrusted, 'getProjectContext', { projectId: untrustedBuilt });
    expectError(argsProject, 'cross-project-denied');
    expect(argsProject.error?.status).toBe(403);
    const nestedProject = await callTool(untrusted, 'createLayoutIntent', { intent: { projectId: untrustedBuilt, objectId: 'fig:label:fig:x' } });
    expectError(nestedProject, 'cross-project-denied');
    const snapshotOther = await callTool(untrusted, 'getProjectContext', {}, { snapshot: { projectId: untrustedBuilt, project: { id: untrustedBuilt } } });
    expectError(snapshotOther, 'cross-project-denied');
    // A matching top-level projectId equal to the bound project is tolerated and stripped, never trusted as a target switch.
    const matchingProject = await callTool(untrusted, 'getProjectContext', { projectId: untrusted });
    expect(matchingProject.ok).toBe(true);
    const foreignObject = await callTool(untrusted, 'getFigureProperties', { label: 'fig:single' });
    expectError(foreignObject, 'object-not-found');
  });

  it('dropped foreign snapshot items and still serves project-scoped read tools on untrusted projects', async () => {
    const snapshot: ProjectSnapshot = {
      projectId: untrusted,
      project: { id: untrusted, name: 'Untrusted' },
      terms: [
        { id: 't-own', zh: '语义分割', en: 'semantic segmentation', abbr: 'SS', status: 'approved', projectId: untrusted },
        { id: 't-foreign', zh: '外部', en: 'foreign term', abbr: 'FT', status: 'approved', projectId: 'someone-else' },
      ],
      experiments: [
        { id: 'e-own', name: 'Own experiment', projectId: untrusted, metrics: [{ name: 'Accuracy', value: 1 }] },
        { id: 'e-foreign', name: 'Foreign experiment', projectId: 'someone-else' },
      ],
      tables: [
        { id: 'tab:foreign', label: 'tab:foreign', caption: 'foreign', projectId: 'someone-else' },
      ],
    };
    const res = await callTool(untrusted, 'getProjectContext', { maxChars: 8000 }, { snapshot });
    expect(res.ok).toBe(true);
    const data = res.data as { project: { trust: string }; snapshot: { droppedForeignItems: number; terms: number; experiments: number; tables: number }; terms: { source: string; confirmed: unknown[] }; compile: { available: boolean } };
    expect(data.project.trust).toBe('untrusted');
    expect(data.snapshot.droppedForeignItems).toBe(3);
    expect(data.snapshot.terms).toBe(1);
    expect(data.snapshot.experiments).toBe(1);
    expect(data.snapshot.tables).toBe(0);
    expect(res.warnings?.join(' ')).toMatch(/snapshot-items-dropped: 3/);
    expect(data.compile.available).toBe(false);
    const section = await callTool(untrusted, 'getPaperSection', { title: 'Intro' });
    expect(section.ok).toBe(true);
    expect((section.data as { text: string }).text).toContain('QUARTZ-UNTRUSTED-7');
    const exp = await callTool(untrusted, 'getExperimentSummary', {}, { snapshot });
    expect(exp.ok).toBe(true);
    expect((exp.data as { experiments: { id: string }[] }).experiments.map((item) => item.id)).toEqual(['e-own']);
  });

  it('rejects trialCompile with untrusted-project even when a user-built official baseline exists, and never starts a compiler job', async () => {
    expect(latestOfficialFor(untrustedBuilt)?.status).toBeTruthy();
    const src = sourceOf(untrustedBuilt);
    const start = src.indexOf('edit quickly');
    const result = await callTool(untrustedBuilt, 'trialCompile', {
      patches: [{ file: 'main.tex', start, end: start + 'edit quickly'.length, originalText: 'edit quickly', newText: 'edit slowly' }],
      label: 'untrusted probe',
    });
    expectError(result, 'untrusted-project');
    expect(result.error?.status).toBe(403);
    expect(fs.existsSync(path.join(ts.dataDir, 'visual', 'candidates', untrustedBuilt))).toBe(false);
    // Plan trail: untrusted propose tools create a draft plan with patches but skip autoTrial.
    const proposed = await callTool(untrustedBuilt, 'proposeTextPatch', {
      file: 'main.tex',
      start,
      end: start + 'edit quickly'.length,
      originalText: 'edit quickly',
      suggestedText: 'edit slowly',
    }, { autoTrial: true });
    expect(proposed.ok, JSON.stringify(proposed.error)).toBe(true);
    const plan = proposed.plan as AiEditPlan;
    expect(plan.status).toBe('draft');
    expect(plan.patches).toHaveLength(1);
    expect(plan.trial ?? null).toBeNull();
    expect(plan.candidateId ?? null).toBeNull();
    expect(proposed.warnings?.join(' ')).toMatch(/untrusted-project/);
    expect((proposed.data as { untrusted: boolean; trialSkippedReason: string }).untrusted).toBe(true);
    expect((proposed.data as { trialSkippedReason: string }).trialSkippedReason).toBe('untrusted-project');
    expect(fs.existsSync(path.join(ts.dataDir, 'visual', 'candidates', untrustedBuilt))).toBe(false);
    // Explicit trialCompile for the stored plan is rejected as well.
    const planTrial = await callTool(untrustedBuilt, 'trialCompile', { planId: plan.planId });
    expectError(planTrial, 'untrusted-project');
    // Draft plan without a candidate cannot be applied (and never without confirm).
    const noConfirm = await applyPlan(ts.dataDir, ts.service.compiler, plan.planId, { projectId: untrustedBuilt, confirm: false });
    expect(noConfirm.ok).toBe(false);
    expect(noConfirm.error?.code).toBe('confirmation-required');
    const noCandidate = await applyPlan(ts.dataDir, ts.service.compiler, plan.planId, { projectId: untrustedBuilt, confirm: true });
    expect(noCandidate.ok).toBe(false);
    expect(noCandidate.error?.code).toBe('trial-required');
    expect(sourceOf(untrustedBuilt)).toContain('edit quickly');
    const discarded = await discardPlan(ts.dataDir, plan.planId, { projectId: untrustedBuilt });
    expect(discarded.ok).toBe(true);
  }, 60_000);

  it('reads work without a baseline and layout proposals fail cleanly when no official build exists', async () => {
    const list = await callTool(untrusted, 'listPaperObjects', {});
    expect(list.ok).toBe(true);
    expect((list.data as { counts: { total: number }; baseline: { available: boolean } }).baseline.available).toBe(false);
    expect((list.data as { counts: { total: number } }).counts.total).toBe(0);
    expect(list.warnings?.join(' ')).toMatch(/baseline-map-unavailable/);
    const layout = await callTool(untrusted, 'proposeFigureLayout', { target: { kind: 'keep' } });
    expect(layout.ok).toBe(false);
    expect(['stale-build', 'no-baseline-build']).toContain(layout.error?.code);
    expect(layout.error?.status).toBe(409);
    const intent = await callTool(untrusted, 'createLayoutIntent', { target: { kind: 'keep' } });
    expect(intent.ok).toBe(false);
    expect(['stale-build', 'no-baseline-build']).toContain(intent.error?.code);
  });
});

function latestOfficialFor(projectId: string) {
  return readLatestResult(ts.dataDir, projectId);
}

/* ========================================================================== */
/* 4. Custom metrics table project (no compile): heuristics + snapshots        */
/* ========================================================================== */

describe('Table direction heuristics and project-scoped read tools (no compile)', () => {
  const projectId = 'ai-metrics';
  const foreignProject = 'ai-metrics-foreign';

  beforeAll(async () => {
    importedProjects.push(projectId, foreignProject);
    await svc.importFiles(ts, projectId, [{ path: 'main.tex', text: METRICS_TABLE_TEX }]);
    await svc.importFiles(ts, foreignProject, [{ path: 'main.tex', text: UNTRUSTED_TEX }]);
    await svc.setProjectTrust(ts, projectId, 'trusted', 'created');
    await svc.setProjectTrust(ts, foreignProject, 'trusted', 'created');
  });

  it('getTableData derives directionCertain for Params/FPS/Latency/Accuracy and unknown numeric metrics', async () => {
    const res = await callTool(projectId, 'getTableData', { label: 'tab:metrics' });
    expect(res.ok, JSON.stringify(res.error)).toBe(true);
    const data = res.data as {
      tableObjectId: string;
      editability: string;
      editable: boolean;
      columns: { index: number; headerText: string; direction: string; directionCertain: boolean; directionBasis: string; directionReason: string; numeric: boolean; needsConfirmation: boolean }[];
      rows: { index: number; kind: string; cells: { col: number; value: string; editable: boolean }[] }[];
      directionConfirmations: { column: number; required: boolean; confirmed: boolean; direction: string }[];
      uncertainColumns: { column: number; header: string; required: boolean }[];
      requiresDirectionConfirmation: boolean;
    };
    expect(data.tableObjectId).toBe('tab:label:tab:metrics');
    expect(data.editable).toBe(true);
    expect(data.columns.map((column) => column.headerText)).toEqual(['Method', 'Params (M)', 'FPS', 'Latency (ms)', 'Accuracy', 'Mystery']);
    const byHeader = Object.fromEntries(data.columns.map((column) => [column.headerText, column]));
    expect(byHeader.Method).toMatchObject({ numeric: false, direction: 'none', directionCertain: true, needsConfirmation: false });
    expect(byHeader['Params (M)']).toMatchObject({ numeric: true, direction: 'min', directionCertain: true, directionBasis: 'metric', needsConfirmation: false });
    expect(byHeader.FPS).toMatchObject({ numeric: true, direction: 'max', directionCertain: true, directionBasis: 'metric', needsConfirmation: false });
    expect(byHeader['Latency (ms)']).toMatchObject({ numeric: true, direction: 'min', directionCertain: true, directionBasis: 'metric', needsConfirmation: false });
    expect(byHeader.Accuracy).toMatchObject({ numeric: true, direction: 'max', directionCertain: true, directionBasis: 'metric', needsConfirmation: false });
    expect(byHeader.Mystery).toMatchObject({ numeric: true, direction: 'max', directionCertain: false, directionBasis: 'default', needsConfirmation: true });
    expect(byHeader.Mystery.directionReason).toMatch(/unrecognized metric|defaulted/i);
    expect(data.uncertainColumns.map((column) => column.column)).toEqual([5]);
    expect(data.requiresDirectionConfirmation).toBe(true);
    expect(data.directionConfirmations.find((entry) => entry.column === 5)).toMatchObject({ required: true, confirmed: false });
    expect(data.directionConfirmations.find((entry) => entry.column === 1)).toMatchObject({ required: false, confirmed: true });
    // Rows and cells.
    expect(data.rows.map((row) => row.kind)).toEqual(['header', 'data', 'data']);
    expect(data.rows[1].cells.map((cell) => cell.value)).toEqual(['Alpha', '12.5', '30.2', '8.4', '91.2', '3.1']);
    expect(data.rows[1].cells.every((cell) => cell.editable)).toBe(true);
  });

  it('getTableData omitted target lists all tables and reports read-only reasons', async () => {
    const all = await callTool(projectId, 'getTableData', {});
    expect(all.ok, JSON.stringify(all.error)).toBe(true);
    const data = all.data as { tableCount: number; editableCount: number; tables: { tableLabel: string | null; editable: boolean }[] };
    expect(data.tableCount).toBe(2);
    expect(data.editableCount).toBe(1);
    const complex = await callTool(projectId, 'getTableData', { label: 'tab:metrics-complex' });
    expect(complex.ok).toBe(true);
    const cdata = complex.data as { editability: string; editable: boolean; readonlyReasons: string[]; rows: { cells: { editable: boolean }[] }[] };
    expect(cdata.editable).toBe(false);
    expect(cdata.editability).toBe('readonly');
    expect(cdata.readonlyReasons.length).toBeGreaterThan(0);
    expect(cdata.rows.every((row) => row.cells.every((cell) => cell.editable === false))).toBe(true);
    expect(complex.warnings?.join(' ')).toMatch(/table-readonly/);
    const missing = await callTool(projectId, 'getTableData', { label: 'tab:nope' });
    expectError(missing, 'table-not-found');
    const wrongType = await callTool(projectId, 'getTableData', { label: 'sec:nope' });
    expectError(wrongType, 'table-not-found');
  });

  it('getTableData attaches a matching project-scoped snapshot table and falls back to snapshot-only tables', async () => {
    const snapshot = makeSnapshot(projectId, {
      tables: [
        { id: 'tab:metrics', label: 'tab:metrics', caption: 'snapshot caption', projectId, columns: [{ key: 'method', label: 'Method' }], rows: [{ label: 'Alpha', values: { method: 'Alpha' } }] },
        { id: 'tab:snapshot-only', label: 'tab:snapshot-only', caption: 'snapshot only', projectId, columns: [{ key: 'a', label: 'A' }], rows: [{ label: 'r', values: { a: 1 } }] },
        { id: 'tab:foreign', label: 'tab:foreign', caption: 'foreign', projectId: 'someone-else' },
      ],
    });
    const res = await callTool(projectId, 'getTableData', { label: 'tab:metrics' }, { snapshot });
    expect(res.ok).toBe(true);
    expect((res.data as { snapshotTable: { caption: string } | null }).snapshotTable?.caption).toBe('snapshot caption');
    const only = await callTool(projectId, 'getTableData', { label: 'tab:snapshot-only' }, { snapshot });
    expect(only.ok, JSON.stringify(only.error)).toBe(true);
    const odata = only.data as { source: string; availableInSource: boolean; editable: boolean; warnings: string[] };
    expect(odata.source).toBe('snapshot');
    expect(odata.availableInSource).toBe(false);
    expect(odata.editable).toBe(false);
    expect(only.warnings?.join(' ')).toMatch(/snapshot table only/i);
    // Foreign snapshot table is filtered and never matches.
    const foreign = await callTool(projectId, 'getTableData', { label: 'tab:foreign' }, { snapshot });
    expectError(foreign, 'table-not-found');
  });

  it('proposeTableFormatting uses the first editable table when omitted and requires confirmation for the unknown numeric column', async () => {
    const res = await callTool(projectId, 'proposeTableFormatting', { edits: { values: { '1,5': '5.0' } } }, { autoTrial: true });
    expect(res.ok, JSON.stringify(res.error)).toBe(true);
    const plan = res.plan as AiEditPlan;
    expect(plan.kind).toBe('table-format');
    expect(plan.status).toBe('draft');
    expect(plan.requiresDirectionConfirmation).toBe(true);
    expect(plan.patches).toEqual([]);
    expect(plan.trial ?? null).toBeNull();
    expect(plan.proposalTool).toBe('proposeTableFormatting');
    expect((plan.proposalArgs as { tableObjectId?: string }).tableObjectId).toBe('tab:label:tab:metrics');
    const data = res.data as { requiresDirectionConfirmation: boolean; uncertainColumns: { column: number; header: string }[]; directionConfirmations: { column: number; required: boolean; confirmed: boolean }[] };
    expect(data.requiresDirectionConfirmation).toBe(true);
    expect(data.uncertainColumns.map((entry) => entry.column)).toEqual([5]);
    expect(plan.directionConfirmations?.find((entry) => entry.column === 5)).toMatchObject({ required: true, confirmed: false });
    expect(plan.directionConfirmations?.find((entry) => entry.column === 2)).toMatchObject({ required: false, confirmed: true });
    // Confirming the uncertain column builds patches without a trial (no baseline in this project).
    const confirmed = await callTool(projectId, 'proposeTableFormatting', { edits: { values: { '1,5': '5.0' } }, confirmedDirections: { '5': 'min' } }, { autoTrial: true });
    expect(confirmed.ok, JSON.stringify(confirmed.error)).toBe(true);
    const cplan = confirmed.plan as AiEditPlan;
    expect(cplan.requiresDirectionConfirmation).toBe(false);
    expect(cplan.patches.length).toBeGreaterThan(0);
    expect(cplan.tableEdit?.changedCells).toHaveLength(1);
    expect(cplan.tableEdit?.changedCells[0]).toMatchObject({ row: 1, column: 5, before: '3.1', after: '5.0' });
    expect(cplan.status).toBe('draft');
    expect(cplan.trial ?? null).toBeNull();
    expect(confirmed.warnings?.join(' ')).toMatch(/no-baseline-build/);
    expect((confirmed.data as { needsTrial: boolean; trialSkippedReason: string }).needsTrial).toBe(true);
    expect((confirmed.data as { trialSkippedReason: string }).trialSkippedReason).toBe('no-baseline-build');
    // Read-only table is rejected with its reasons.
    const readonly = await callTool(projectId, 'proposeTableFormatting', { label: 'tab:metrics-complex', edits: { values: { '1,1': '2.0' } } });
    expectError(readonly, 'table-readonly');
    expect((readonly.error?.details as { readonlyReasons?: string[] })?.readonlyReasons?.length).toBeGreaterThan(0);
    // Applying either draft plan is rejected: no confirmations resolved for the first, no candidate for both.
    const applyFirst = await applyPlan(ts.dataDir, ts.service.compiler, plan.planId, { projectId, confirm: true });
    expect(applyFirst.ok).toBe(false);
    expect(applyFirst.error?.code).toBe('direction-confirmation-required');
    const applyConfirmed = await applyPlan(ts.dataDir, ts.service.compiler, cplan.planId, { projectId, confirm: true });
    expect(applyConfirmed.ok).toBe(false);
    expect(applyConfirmed.error?.code).toBe('trial-required');
    expect(sourceOf(projectId)).toContain('3.1');
    await discardPlan(ts.dataDir, plan.planId, { projectId });
    await discardPlan(ts.dataDir, cplan.planId, { projectId });
  });

  it('getExperimentSummary reads only the project snapshot and infers metric directions from names', async () => {
    const noSnapshot = await callTool(projectId, 'getExperimentSummary', {});
    expect(noSnapshot.ok).toBe(true);
    expect(noSnapshot.warnings?.join(' ')).toMatch(/snapshot-required/);
    const snapshot = makeSnapshot(projectId, {
      experiments: [
        {
          id: 'exp-own',
          name: 'Main comparison',
          projectId,
          metrics: [
            { name: 'Accuracy', value: 92.5, unit: '%', direction: 'higher' },
            { name: 'Latency', value: 9.9, unit: 'ms' },
            { name: 'Mystery Metric', value: 4.4 },
            { name: 'Latency (ms)', value: 12.0 },
          ],
        },
        { id: 'exp-mock', name: 'Mock demo', projectId, isMock: true, metrics: [{ name: 'FPS', value: 30 }] },
        { id: 'exp-foreign', name: 'Foreign', projectId: 'someone-else', metrics: [] },
      ],
      tables: [{ id: 'tab:metrics', label: 'tab:metrics', caption: 'c', projectId, sourceExperimentId: 'exp-own', columns: [{ key: 'a', label: 'A' }], rows: [{ label: 'r', values: { a: 1 } }] }],
    });
    const res = await callTool(projectId, 'getExperimentSummary', {}, { snapshot });
    expect(res.ok).toBe(true);
    const data = res.data as {
      source: string;
      experiments: { id: string; metrics: { name: string; direction: string | null; directionKnown: boolean; directionSource: string }[] }[];
      tables: { id: string; sourceExperimentId: string | null }[];
      summary: { experimentCount: number; metricCount: number; unknownDirections: { metric: string }[]; mockCount: number };
    };
    expect(data.source).toBe('snapshot');
    expect(data.experiments.map((exp) => exp.id)).toEqual(['exp-own', 'exp-mock']);
    const metrics = Object.fromEntries(data.experiments[0].metrics.map((metric) => [metric.name, metric]));
    expect(metrics.Accuracy).toMatchObject({ direction: 'max', directionKnown: true, directionSource: 'snapshot' });
    expect(metrics.Latency).toMatchObject({ direction: 'min', directionKnown: true, directionSource: 'metric-name' });
    expect(metrics['Mystery Metric']).toMatchObject({ direction: null, directionKnown: false, directionSource: 'unknown' });
    expect(metrics['Latency (ms)']).toMatchObject({ direction: 'min', directionKnown: true });
    expect(data.summary.experimentCount).toBe(2);
    expect(data.summary.mockCount).toBe(1);
    expect(data.summary.unknownDirections.map((entry) => entry.metric)).toEqual(['Mystery Metric']);
    expect(data.tables.map((table) => table.id)).toEqual(['tab:metrics']);
    // includeMock=false filters mock experiments; experimentId selects one.
    const realOnly = await callTool(projectId, 'getExperimentSummary', { includeMock: false }, { snapshot });
    expect((realOnly.data as { experiments: { id: string }[] }).experiments.map((exp) => exp.id)).toEqual(['exp-own']);
    const selected = await callTool(projectId, 'getExperimentSummary', { experimentId: 'exp-mock' }, { snapshot });
    expect((selected.data as { experiments: { id: string }[] }).experiments.map((exp) => exp.id)).toEqual(['exp-mock']);
    const missing = await callTool(projectId, 'getExperimentSummary', { experimentId: 'exp-none' }, { snapshot });
    expectError(missing, 'experiment-not-found');
  });

  it('checkTerminology works with no term store and getProjectContext stays within its character budget', async () => {
    const terms = await callTool(projectId, 'checkTerminology', { text: 'Some text without terms.' });
    expect(terms.ok, JSON.stringify(terms.error)).toBe(true);
    const tdata = terms.data as { source: string; report: { ok: boolean; issues: unknown[]; checkedFiles: string[] }; confirmedMap: unknown[]; terms: { counts: { total: number } } };
    expect(tdata.source).toBe('none');
    expect(tdata.report.ok).toBe(true);
    expect(tdata.report.issues).toEqual([]);
    expect(tdata.terms.counts.total).toBe(0);
    expect(terms.warnings?.join(' ')).toMatch(/no-terms/);
    const snapshot = makeSnapshot(projectId, { terms: [{ id: 't1', zh: '语义分割', en: 'semantic segmentation', abbr: 'SS', status: 'approved', projectId }] });
    const snapshotTerms = await callTool(projectId, 'checkTerminology', { includeConfirmed: true }, { snapshot });
    expect(snapshotTerms.ok).toBe(true);
    expect((snapshotTerms.data as { confirmedMap: unknown[] }).confirmedMap).toHaveLength(1);
    // Budget: a tiny maxChars forces truncation and keeps the JSON payload bounded.
    const context = await callTool(projectId, 'getProjectContext', { maxChars: 800 }, { snapshot: makeSnapshot(projectId) });
    expect(context.ok, JSON.stringify(context.error)).toBe(true);
    const cdata = context.data as { budget: { maxChars: number; usedChars: number; truncated: boolean }; truncated: boolean; omitted: string[]; paper: { sections: unknown[]; objects: unknown[] } };
    expect(cdata.budget.maxChars).toBe(800);
    expect(cdata.truncated).toBe(true);
    expect(cdata.budget.truncated).toBe(true);
    expect(cdata.budget.usedChars).toBeLessThanOrEqual(800);
    expect(JSON.stringify(cdata).length).toBeLessThanOrEqual(1000);
    expect(cdata.omitted.length).toBeGreaterThan(0);
    const full = await callTool(projectId, 'getProjectContext', {}, { snapshot: makeSnapshot(projectId) });
    expect(full.ok).toBe(true);
    const fdata = full.data as { truncated: boolean; paper: { counts: { tables: number; sections: number }; objects: { objectId: string }[] }; project: { trust: string; mainFile: string }; compile: { available: boolean }; files: { path: string }[] };
    expect(fdata.truncated).toBe(false);
    expect(fdata.paper.counts.tables).toBe(2);
    expect(fdata.paper.objects.map((obj) => obj.objectId)).toContain('tab:label:tab:metrics');
    expect(fdata.project.trust).toBe('trusted');
    expect(fdata.project.mainFile).toBe('main.tex');
    expect(fdata.compile.available).toBe(false);
    expect(fdata.files.map((file) => file.path)).toContain('main.tex');
  });
});


/* ========================================================================== */
/* 5. Tables project (real TeX compile + real trial builds + apply/undo)       */
/* ========================================================================== */

describe('Tables project: read tools, table formatting, layout, text patches, trial/apply/undo (real TeX)', () => {
  const projectId = 'ai-tables';
  const otherLitProject = 'ai-other-lit';
  let baselineJobId = '';
  let originalSource = '';
  let originalFingerprint = '';
  let docA = '';
  let paragraph1Id = '';
  let paragraph1Text = '';
  let paragraph2Id = '';
  let paragraph2Text = '';
  let docAChunk1 = { id: '', text: '', page: 1 };
  let tablePlan: AiEditPlan | null = null;
  let tableLayoutPlan: AiEditPlan | null = null;
  let paragraphPlan: AiEditPlan | null = null;

  beforeAll(async () => {
    importedProjects.push(projectId, otherLitProject);
    await importFixture(projectId, [{ source: 'visual/tables/main.tex', path: 'main.tex' }], { trusted: true });
    const run = await compileProject(ts, projectId);
    expect(['success', 'warning']).toContain(run.result.status);
    expect(run.result.pdf?.hasSynctex).toBe(true);
    baselineJobId = run.result.jobId;
    originalSource = sourceOf(projectId);
    originalFingerprint = currentFingerprint(ts, projectId);

    // Project-scoped literature KB fixture (real literatureStore persistence + knowledgeBase search).
    const doc1Text = 'The proposed method improves semantic segmentation accuracy on the GeoAnchor benchmark by 4.2 points.';
    const doc2Text = 'Table highlights mark the best and second-best values in each numeric metric column.';
    const savedA = await saveLiteratureExtraction(ts.dataDir, projectId, {
      fileName: 'geoanchor-layout.pdf',
      bytes: Buffer.from('%PDF-1.4\n% EasyTex AI tool KB fixture A\n'),
      title: 'EasyTex Visual Layout and Tables',
      authors: ['A. Researcher'],
      year: 2026,
      pages: [
        { page: 1, text: doc1Text, charStart: 0, charEnd: doc1Text.length, charCount: doc1Text.length },
        { page: 2, text: doc2Text, charStart: doc1Text.length + 1, charEnd: doc1Text.length + 1 + doc2Text.length, charCount: doc2Text.length },
      ],
      chunks: [
        { id: '', literatureId: '', projectId: '', pdfSha256: '', page: 1, section: 'Results', text: doc1Text, charStart: 0, charEnd: doc1Text.length, contentType: 'paragraph', indexVersion: 1, order: 0 },
        { id: '', literatureId: '', projectId: '', pdfSha256: '', page: 2, section: 'Experiments', text: doc2Text, charStart: doc1Text.length + 1, charEnd: doc1Text.length + 1 + doc2Text.length, contentType: 'paragraph', indexVersion: 1, order: 1 },
      ],
      textStatus: 'ok',
      stats: { pages: 2, pagesWithText: 2, pagesWithoutText: 0, columns: 1, removedHeaderFooterLines: 0, hyphenJoins: 0, chars: doc1Text.length + doc2Text.length, warnings: [] },
    });
    docA = savedA.document.id;
    const storedChunks = getLiteratureChunks(ts.dataDir, projectId, docA);
    expect(storedChunks.length).toBe(2);
    docAChunk1 = { id: storedChunks[0].id, text: storedChunks[0].text, page: storedChunks[0].page };

    await svc.importFiles(ts, otherLitProject, [{ path: 'main.tex', text: UNTRUSTED_TEX }]);
    await svc.setProjectTrust(ts, otherLitProject, 'trusted', 'created');
    const savedB = await saveLiteratureExtraction(ts.dataDir, otherLitProject, {
      fileName: 'foreign.pdf',
      bytes: Buffer.from('%PDF-1.4\n% EasyTex AI tool KB fixture B foreign project\n'),
      title: 'Foreign Project Paper',
      pages: [{ page: 1, text: 'semantic segmentation accuracy in a foreign project must never leak into another project.', charStart: 0, charEnd: 88, charCount: 88 }],
      chunks: [{ id: '', literatureId: '', projectId: '', pdfSha256: '', page: 1, text: 'semantic segmentation accuracy in a foreign project must never leak into another project.', charStart: 0, charEnd: 88, contentType: 'paragraph', indexVersion: 1, order: 0 }],
      textStatus: 'ok',
      stats: { pages: 1, pagesWithText: 1, pagesWithoutText: 0, columns: 1, removedHeaderFooterLines: 0, hyphenJoins: 0, chars: 88, warnings: [] },
    });
    expect(savedB.document.id).not.toBe(docA);

    // Project-scoped terminology store (approved + pending).
    saveTerm(ts.dataDir, projectId, { english: 'semantic segmentation', chinese: '语义分割', abbreviation: 'SS', preferredTranslation: '语义分割', reviewStatus: 'approved', origin: 'user', confidence: 1 });
    saveTerm(ts.dataDir, projectId, { english: 'visual layout', chinese: '视觉排版', abbreviation: 'VL', preferredTranslation: '视觉排版', reviewStatus: 'pending', origin: 'user', confidence: 0.6 });

    const paper = paperFor(ts, projectId);
    const p1 = paper.paragraphs.find((para) => originalSource.slice(para.range.start, para.range.end).includes('Evaluation paragraph 1'));
    const p2 = paper.paragraphs.find((para) => originalSource.slice(para.range.start, para.range.end).includes('Evaluation paragraph 2'));
    if (!p1 || !p2) throw new Error('Evaluation paragraphs not found in POM');
    paragraph1Id = p1.id;
    paragraph1Text = originalSource.slice(p1.range.start, p1.range.end);
    paragraph2Id = p2.id;
    paragraph2Text = originalSource.slice(p2.range.start, p2.range.end);
  }, 180_000);

  it('getProjectContext, getPaperSection, listPaperObjects and getCompileDiagnostics read the compiled project', async () => {
    const snapshot = makeSnapshot(projectId);
    const ctx = await callTool(projectId, 'getProjectContext', {}, { snapshot });
    expect(ctx.ok, JSON.stringify(ctx.error)).toBe(true);
    const cdata = ctx.data as {
      project: { name: string; trust: string; mainFile: string };
      paper: { counts: { tables: number; figures: number; sections: number }; sections: { title: string }[]; objects: { objectId: string; label: string | null }[]; fingerprint: string };
      files: { path: string; kind: string }[];
      terms: { source: string; confirmed: { english: string; chinese: string; abbreviation: string }[]; pending: unknown[]; total: number };
      references: { snapshot: { id: string }[]; citations: unknown[] };
      experiments: { id: string }[];
      literature: { documentCount: number; documents: { id: string; title: string }[] };
      compile: { available: boolean; stale: boolean; latestJobId: string; status: string };
      snapshot: { droppedForeignItems: number };
      budget: { truncated: boolean };
    };
    expect(cdata.project.name).toBe('Snapshot ' + projectId);
    expect(cdata.project.trust).toBe('trusted');
    expect(cdata.paper.counts.tables).toBe(3);
    expect(cdata.paper.counts.sections).toBe(2);
    expect(cdata.paper.fingerprint).toBe(originalFingerprint);
    expect(cdata.paper.sections.map((section) => section.title)).toEqual(['Evaluation', 'Discussion']);
    expect(cdata.paper.objects.map((obj) => obj.objectId)).toEqual(['tab:label:tab:standard', 'tab:label:tab:wide-standard', 'tab:label:tab:complex-readonly']);
    expect(cdata.files.map((file) => file.path)).toEqual(['main.tex']);
    expect(cdata.terms.source).toBe('terminology');
    expect(cdata.terms.confirmed).toHaveLength(1);
    expect(cdata.terms.confirmed[0]).toMatchObject({ english: 'semantic segmentation', chinese: '语义分割', abbreviation: 'SS' });
    expect(cdata.terms.pending).toHaveLength(1);
    expect(cdata.references.snapshot.map((ref) => ref.id)).toEqual(['ref-1']);
    expect(cdata.experiments.map((exp) => exp.id)).toEqual(['exp-1']);
    expect(cdata.literature?.documentCount).toBe(1);
    expect(cdata.literature?.documents[0]).toMatchObject({ id: docA, title: 'EasyTex Visual Layout and Tables' });
    expect(cdata.compile.available).toBe(true);
    expect(cdata.compile.stale).toBe(false);
    expect(cdata.compile.latestJobId).toBe(baselineJobId);
    expect(cdata.budget.truncated).toBe(false);

    // Section reading by title / id / file, with paragraphs and floats.
    const section = await callTool(projectId, 'getPaperSection', { title: 'Evaluation' });
    expect(section.ok, JSON.stringify(section.error)).toBe(true);
    const sdata = section.data as {
      section: { id: string; title: string; file: string; startLine: number; endLine: number; headingRange: { startLine: number } };
      text: string;
      totalChars: number;
      truncated: boolean;
      paragraphs: { id: string; preview: string }[];
      floats: { objectId: string }[];
      subsections: unknown[];
      matchedSections: number;
      defaulted: boolean;
      warnings: string[];
    };
    expect(sdata.section.title).toBe('Evaluation');
    expect(sdata.section.id).toMatch(/^sec:main\.tex#/);
    expect(sdata.text).toContain('STANDARD-TABLE-CAPTION');
    expect(sdata.text).toContain('WIDE-STANDARD-TABLE-CAPTION');
    expect(sdata.text).toContain('COMPLEX-TABLE-CAPTION');
    expect(sdata.text).toContain('Evaluation paragraph 4');
    expect(sdata.text).not.toContain('Discussion paragraph 1');
    expect(sdata.text).toContain('quick brown fox');
    expect(sdata.totalChars).toBe(sdata.text.length);
    expect(sdata.truncated).toBe(false);
    expect(sdata.defaulted).toBe(false);
    expect(sdata.matchedSections).toBe(1);
    expect(sdata.floats.map((float) => float.objectId)).toEqual(['tab:label:tab:standard', 'tab:label:tab:wide-standard', 'tab:label:tab:complex-readonly']);
    expect(sdata.paragraphs.find((para) => para.id === paragraph1Id)?.preview).toContain('The first table is a standard booktabs table');
    const byId = await callTool(projectId, 'getPaperSection', { sectionId: sdata.section.id });
    expect(byId.ok).toBe(true);
    expect((byId.data as { section: { id: string } }).section.id).toBe(sdata.section.id);
    const byFile = await callTool(projectId, 'getPaperSection', { file: 'main.tex' });
    expect((byFile.data as { section: { title: string } }).section.title).toBe('Evaluation');
    const firstDefault = await callTool(projectId, 'getPaperSection', {});
    expect(firstDefault.ok).toBe(true);
    expect((firstDefault.data as { defaulted: boolean; section: { title: string } }).defaulted).toBe(true);
    const discussion = await callTool(projectId, 'getPaperSection', { title: 'discussion' });
    expect((discussion.data as { section: { title: string }; text: string }).section.title).toBe('Discussion');
    expect((discussion.data as { text: string }).text).toContain('Discussion paragraph 6');
    const short = await callTool(projectId, 'getPaperSection', { title: 'Evaluation', maxChars: 200 });
    expect(short.ok, JSON.stringify(short.error)).toBe(true);
    expect((short.data as { truncated: boolean; text: string }).truncated).toBe(true);
    expect((short.data as { text: string }).text.length).toBeLessThanOrEqual(200);
    const missing = await callTool(projectId, 'getPaperSection', { title: 'Nonexistent section' });
    expectError(missing, 'section-not-found');

    // POM/map object listing.
    const list = await callTool(projectId, 'listPaperObjects', { includeGeometry: true });
    expect(list.ok, JSON.stringify(list.error)).toBe(true);
    const ldata = list.data as {
      counts: { total: number; tables: number; figures: number; mapped: number; unmapped: number };
      objects: { objectId: string; label: string | null; type: string; mapped: boolean; page: number | null; rect: unknown; geometry: { mapped: boolean; rect: unknown } | null; tabular: { complex: boolean } | null; sourceOnly: boolean }[];
      baseline: { available: boolean; jobId: string; stale: boolean };
    };
    expect(ldata.counts.total).toBe(3);
    expect(ldata.counts.tables).toBe(3);
    expect(ldata.counts.figures).toBe(0);
    expect(ldata.counts.mapped).toBeGreaterThanOrEqual(2);
    expect(ldata.baseline).toMatchObject({ available: true, jobId: baselineJobId, stale: false });
    const standard = ldata.objects.find((obj) => obj.objectId === 'tab:label:tab:standard')!;
    expect(standard).toMatchObject({ label: 'tab:standard', type: 'table', mapped: true, sourceOnly: false });
    expect(standard.page).toBeGreaterThanOrEqual(1);
    expect(standard.geometry?.mapped).toBe(true);
    expect(standard.rect).toBeTruthy();
    const complex = ldata.objects.find((obj) => obj.objectId === 'tab:label:tab:complex-readonly')!;
    expect(complex.tabular?.complex).toBe(true);
    const onlyWide = await callTool(projectId, 'listPaperObjects', { label: 'tab:wide-standard' });
    expect((onlyWide.data as { counts: { total: number }; objects: { label: string }[] }).counts.total).toBe(1);
    expect((onlyWide.data as { objects: { label: string }[] }).objects[0].label).toBe('tab:wide-standard');
    const figuresOnly = await callTool(projectId, 'listPaperObjects', { type: 'figure' });
    expect((figuresOnly.data as { counts: { total: number } }).counts.total).toBe(0);

    // Compile diagnostics: latest official result + log excerpt.
    const diag = await callTool(projectId, 'getCompileDiagnostics', {});
    expect(diag.ok, JSON.stringify(diag.error)).toBe(true);
    const ddata = diag.data as {
      available: boolean;
      stale: boolean;
      source: string;
      primary: { jobId: string; status: string; errors: number };
      diagnostics: { severity: string }[];
      log: { excerpt: string; totalLines: number; returnedLines: number; truncated: boolean; url: string } | null;
      official: { jobId: string };
    };
    expect(ddata.available).toBe(true);
    expect(ddata.stale).toBe(false);
    expect(ddata.source).toBe('official');
    expect(ddata.primary.jobId).toBe(baselineJobId);
    expect(['success', 'warning']).toContain(ddata.primary.status);
    expect(ddata.primary.errors).toBe(0);
    expect(ddata.official.jobId).toBe(baselineJobId);
    expect(ddata.log).toBeTruthy();
    expect(ddata.log!.excerpt).toMatch(/Output written|This is pdfTeX|Transcript written/);
    expect(ddata.log!.returnedLines).toBeLessThanOrEqual(40);
    expect(ddata.log!.url).toContain('/api/compile/projects/' + projectId + '/jobs/' + baselineJobId + '/log');
    const errorsOnly = await callTool(projectId, 'getCompileDiagnostics', { severity: 'error' });
    expect((errorsOnly.data as { diagnostics: { severity: string }[] }).diagnostics.every((item) => item.severity === 'error')).toBe(true);
    const shortLog = await callTool(projectId, 'getCompileDiagnostics', { logLines: 3 });
    expect((shortLog.data as { log: { returnedLines: number; truncated: boolean } }).log.returnedLines).toBeLessThanOrEqual(3);
    expect((shortLog.data as { log: { truncated: boolean } }).log.truncated).toBe(true);
    const noLog = await callTool(projectId, 'getCompileDiagnostics', { includeLog: false });
    expect((noLog.data as { log: unknown }).log).toBeNull();
  }, 60_000);

  it('getTableData reports directionCertain for standard/wide/complex tables and searchLiterature returns verified citations', async () => {
    const standard = await callTool(projectId, 'getTableData', { label: 'tab:standard' });
    expect(standard.ok, JSON.stringify(standard.error)).toBe(true);
    const sdata = standard.data as {
      tableObjectId: string;
      editability: string;
      columns: { index: number; headerText: string; direction: string; directionCertain: boolean; directionBasis: string; directionReason: string; numeric: boolean; needsConfirmation: boolean }[];
      rows: { index: number; kind: string; cells: { value: string; editable: boolean }[] }[];
      directionConfirmations: { column: number; required: boolean; confirmed: boolean; direction: string }[];
      uncertainColumns: { column: number; header: string }[];
      requiresDirectionConfirmation: boolean;
      tableRange: { startLine: number; endLine: number };
      file: string;
    };
    expect(sdata.tableObjectId).toBe('tab:label:tab:standard');
    expect(sdata.file).toBe('main.tex');
    expect(sdata.editability).toBe('full');
    expect(sdata.columns.map((column) => column.headerText)).toEqual(['Method', 'mIoU (%)', 'OA (%)', 'FPS']);
    const cols = Object.fromEntries(sdata.columns.map((column) => [column.headerText, column]));
    // Recognized metric names (miou, oa, fps) are direction-certain without arrows.
    expect(cols.Method).toMatchObject({ numeric: false, direction: 'none', directionCertain: true, needsConfirmation: false });
    for (const header of ['mIoU (%)', 'OA (%)', 'FPS']) {
      expect(cols[header], header).toMatchObject({ numeric: true, direction: 'max', directionCertain: true, directionBasis: 'metric', needsConfirmation: false });
      expect(cols[header].directionReason).toMatch(/indicates higher-is-better/);
    }
    expect(sdata.uncertainColumns).toEqual([]);
    expect(sdata.requiresDirectionConfirmation).toBe(false);
    expect(sdata.directionConfirmations.filter((entry) => entry.required)).toEqual([]);
    expect(sdata.directionConfirmations).toHaveLength(4);
    expect(sdata.directionConfirmations.every((entry) => entry.confirmed === true)).toBe(true);
    expect(sdata.rows).toHaveLength(5);
    expect(sdata.rows[0].cells.map((cell) => cell.value)).toEqual(['Method', 'mIoU (%)', 'OA (%)', 'FPS']);
    expect(sdata.rows[1].cells.map((cell) => cell.value)).toEqual(['Baseline', '39.4', '75.1', '24.3']);
    expect(sdata.rows[1].cells.every((cell) => cell.editable)).toBe(true);
    expect(sdata.tableRange.startLine).toBeGreaterThan(1);

    const wide = await callTool(projectId, 'getTableData', { tableObjectId: 'tab:label:tab:wide-standard' });
    expect(wide.ok, JSON.stringify(wide.error)).toBe(true);
    const wdata = wide.data as { columns: { headerText: string; direction: string; directionCertain: boolean; directionBasis: string }[]; requiresDirectionConfirmation: boolean; uncertainColumns: unknown[] };
    const wcols = Object.fromEntries(wdata.columns.map((column) => [column.headerText, column]));
    expect(wdata.columns.map((column) => column.headerText)).toEqual(['Method', 'mIoU (%) ↑', 'OA (%) ↑', 'Params (M) ↓', 'FPS ↑']);
    expect(wcols['mIoU (%) ↑']).toMatchObject({ direction: 'max', directionCertain: true, directionBasis: 'arrow' });
    expect(wcols['OA (%) ↑']).toMatchObject({ direction: 'max', directionCertain: true, directionBasis: 'arrow' });
    expect(wcols['Params (M) ↓']).toMatchObject({ direction: 'min', directionCertain: true, directionBasis: 'arrow' });
    expect(wcols['FPS ↑']).toMatchObject({ direction: 'max', directionCertain: true, directionBasis: 'arrow' });
    expect(wdata.requiresDirectionConfirmation).toBe(false);
    expect(wdata.uncertainColumns).toEqual([]);

    const complexTable = await callTool(projectId, 'getTableData', { label: 'tab:complex-readonly' });
    expect(complexTable.ok).toBe(true);
    const cdata = complexTable.data as { editable: boolean; editability: string; readonlyReasons: string[]; rows: { cells: { editable: boolean }[] }[] };
    expect(cdata.editable).toBe(false);
    expect(cdata.editability).toBe('readonly');
    expect(cdata.readonlyReasons.length).toBeGreaterThan(0);
    expect(cdata.rows.every((row) => row.cells.every((cell) => cell.editable === false))).toBe(true);
    // Read-only tables report directions for audit but never require confirmation.
    const complexData = complexTable.data as { requiresDirectionConfirmation: boolean; directionConfirmations: { required: boolean }[]; uncertainColumns: unknown[] };
    expect(complexData.requiresDirectionConfirmation).toBe(false);
    expect(complexData.directionConfirmations.every((entry) => entry.required === false)).toBe(true);

    // Literature search: verified hits with exact snippet + citation against current chunks.
    const search = await callTool(projectId, 'searchLiterature', { query: 'semantic segmentation accuracy', topK: 5 });
    expect(search.ok, JSON.stringify(search.error)).toBe(true);
    const sr = search.data as {
      hits: { literatureId: string; chunkId: string; page: number; snippet: string; text: string; verified: boolean; citation: { kind: string; verified: boolean; page: number; chunkId: string; snippet: string } }[];
      citations: { kind: string; verified: boolean; literatureId: string; page: number }[];
      searchedDocuments: number;
      literatureIds: string[];
      ignoredLiteratureIds: string[];
    };
    expect(sr.searchedDocuments).toBe(1);
    expect(sr.literatureIds).toEqual([docA]);
    expect(sr.hits.length).toBe(1);
    const hit = sr.hits[0];
    expect(hit.literatureId).toBe(docA);
    expect(hit.chunkId).toBe(docAChunk1.id);
    expect(hit.page).toBe(1);
    expect(hit.verified).toBe(true);
    expect(hit.snippet).toBe('The proposed method improves semantic segmentation accuracy on the GeoAnchor benchmark by 4.2 points.');
    expect(docAChunk1.text.includes(hit.snippet)).toBe(true);
    expect(hit.citation).toMatchObject({ kind: 'literature', verified: true, page: 1, chunkId: docAChunk1.id });
    expect(sr.citations).toHaveLength(1);
    expect(sr.citations[0]).toMatchObject({ kind: 'literature', verified: true, literatureId: docA, page: 1 });
    // Never leaks the foreign project's document.
    expect(sr.hits.some((entry) => entry.literatureId !== docA)).toBe(false);

    const second = await callTool(projectId, 'searchLiterature', { query: 'highlights best second-best values numeric metric column', literatureIds: [docA] });
    expect(second.ok).toBe(true);
    const secondHits = (second.data as { hits: { page: number; snippet: string }[] }).hits;
    expect(secondHits.length).toBeGreaterThanOrEqual(1);
    expect(secondHits[0].page).toBe(2);
    expect(secondHits[0].snippet).toContain('best and second-best');

    const unknownIds = await callTool(projectId, 'searchLiterature', { query: 'semantic segmentation', literatureIds: ['lit-foreign-nope'] });
    expect(unknownIds.ok).toBe(true);
    expect((unknownIds.data as { hits: unknown[]; ignoredLiteratureIds: string[] }).hits).toEqual([]);
    expect((unknownIds.data as { ignoredLiteratureIds: string[] }).ignoredLiteratureIds).toEqual(['lit-foreign-nope']);
    expect(unknownIds.warnings?.join(' ')).toMatch(/foreign-literature-ids-ignored/);

    // Citation verification: tampered/deleted hits from a buggy or stale search layer are dropped.
    const tamperedDeps: AiToolDeps = {
      literature: {
        searchHits: () => [
          { literatureId: docA, literatureTitle: 'EasyTex Visual Layout and Tables', chunkId: docAChunk1.id, page: 1, score: 99, snippet: 'fabricated snippet not present in the chunk', text: 'fabricated' },
          { literatureId: docA, literatureTitle: 'EasyTex Visual Layout and Tables', chunkId: docAChunk1.id, page: 2, score: 98, snippet: 'The proposed method improves semantic segmentation accuracy on the GeoAnchor benchmark by 4.2 points.', text: docAChunk1.text },
          { literatureId: docA, literatureTitle: 'EasyTex Visual Layout and Tables', chunkId: 'ch-does-not-exist', page: 1, score: 97, snippet: 'anything', text: 'anything' },
        ],
      },
    };
    const tampered = await callTool(projectId, 'searchLiterature', { query: 'semantic segmentation accuracy' }, {}, tamperedDeps);
    expect(tampered.ok).toBe(true);
    expect((tampered.data as { hits: unknown[] }).hits).toEqual([]);
    expect((tampered.data as { droppedUnverified: number }).droppedUnverified).toBe(3);
    expect(tampered.warnings?.join(' ')).toMatch(/unverified-hits-dropped: 3/);

    // Project-scoped terminology consistency report.
    const terms = await callTool(projectId, 'checkTerminology', {});
    expect(terms.ok, JSON.stringify(terms.error)).toBe(true);
    const tdata = terms.data as {
      source: string;
      confirmedMap: { english: string; chinese: string; abbreviation: string; preferredTranslation: string; reviewStatus: string }[];
      terms: { confirmed: unknown[]; pending: unknown[]; counts: { total: number; approved: number; pending: number } };
      report: { projectId: string; checkedFiles: string[]; issues: { kind: string; severity: string }[]; ok: boolean };
      textChecked: boolean;
    };
    expect(tdata.source).toBe('terminology');
    expect(tdata.confirmedMap).toHaveLength(1);
    expect(tdata.confirmedMap[0]).toMatchObject({ english: 'semantic segmentation', chinese: '语义分割', abbreviation: 'SS', preferredTranslation: '语义分割', reviewStatus: 'approved' });
    expect(tdata.terms.counts).toMatchObject({ total: 2, approved: 1, pending: 1 });
    expect(tdata.textChecked).toBe(false);
    expect(tdata.report.projectId).toBe(projectId);
    expect(tdata.report.checkedFiles).toContain('main.tex');
    expect(Array.isArray(tdata.report.issues)).toBe(true);
    expect(typeof tdata.report.ok).toBe('boolean');
    const textCheck = await callTool(projectId, 'checkTerminology', { text: 'We study semantic segmentation. The semantic segmentation results are strong on the benchmark.' });
    expect(textCheck.ok).toBe(true);
    const tcdata = textCheck.data as { textChecked: boolean; textChars: number; report: { checkedFiles: string[]; issues: unknown[] } };
    expect(tcdata.textChecked).toBe(true);
    expect(tcdata.textChars).toBe('We study semantic segmentation. The semantic segmentation results are strong on the benchmark.'.length);
    expect(tcdata.report.checkedFiles).toEqual(['selection.tex']);
  }, 60_000);

  it('proposeTextPatch rejects protected-content violations and stale targets without creating plans', async () => {
    const before = listPlans(ts.dataDir, projectId, { limit: 200 }).length;
    const labelRange = findRange(originalSource, '\\label{tab:standard}');
    const labelViolation = await callTool(projectId, 'proposeTextPatch', {
      file: 'main.tex',
      ...labelRange,
      suggestedText: '\\label{tab:changed}',
      action: 'compile-fix',
    });
    expect(labelViolation.ok).toBe(false);
    expect(labelViolation.error?.code).toBe('protected-content-violation');
    expect(labelViolation.error?.status).toBe(422);
    const lcheck = (labelViolation.error?.details as { protectedContentCheck?: ProtectedContentCheck })?.protectedContentCheck;
    expect(lcheck?.ok).toBe(false);
    expect(lcheck?.violations.length).toBeGreaterThan(0);
    expect(labelViolation.plan).toBeNull();
    expect(listPlans(ts.dataDir, projectId, { limit: 200 }).length).toBe(before);

    const numberRange = findRange(originalSource, '39.4');
    const numberViolation = await callTool(projectId, 'proposeTextPatch', {
      file: 'main.tex',
      ...numberRange,
      suggestedText: '40.0',
      action: 'polish',
    });
    expect(numberViolation.ok).toBe(false);
    expect(numberViolation.error?.code).toBe('protected-content-violation');
    expect((numberViolation.error?.details as { protectedContentCheck?: ProtectedContentCheck })?.protectedContentCheck?.violations.some((violation) => violation.kind === 'changed-number')).toBe(true);

    const fox = findRange(originalSource, 'quick brown fox');
    const stale = await callTool(projectId, 'proposeTextPatch', { file: 'main.tex', start: fox.start, end: fox.end, originalText: 'something else entirely', suggestedText: 'quick auburn fox' });
    expectError(stale, 'base-text-mismatch');
    expect(stale.error?.status).toBe(409);
    const badRange = await callTool(projectId, 'proposeTextPatch', { file: 'main.tex', start: originalSource.length + 5, end: originalSource.length + 9, originalText: 'x', suggestedText: 'y' });
    expectError(badRange, 'invalid-range');
    const badFile = await callTool(projectId, 'proposeTextPatch', { file: '../escape.tex', start: 0, end: 0, originalText: '', suggestedText: 'x' });
    expectError(badFile, 'invalid-arguments');
    const missingPara = await callTool(projectId, 'proposeTextPatch', { paragraphId: 'para:main.tex#999', suggestedText: 'x' });
    expectError(missingPara, 'paragraph-not-found');
    expect(listPlans(ts.dataDir, projectId, { limit: 200 }).length).toBe(before);
    expect(fs.existsSync(path.join(ts.dataDir, 'visual', 'candidates', projectId))).toBe(false);
  }, 60_000);

  it('proposeTableFormatting for a fully certain table builds patches + tableEdit and a real trial candidate without confirmation prompts', async () => {
    const res = await callTool(projectId, 'proposeTableFormatting', { label: 'tab:standard', edits: { values: { '1,3': '25.0' } } }, { autoTrial: true });
    expect(res.ok, JSON.stringify(res.error)).toBe(true);
    const plan = res.plan as AiEditPlan;
    tablePlan = plan;
    expect(plan.kind).toBe('table-format');
    expect(plan.status).toBe('trial-ready');
    expect(plan.requiresDirectionConfirmation).toBe(false);
    expect(plan.candidateId).toMatch(/^cand-/);
    expect(plan.candidatePdfUrl).toMatch(/^\/api\/visual\/candidates\//);
    expect(plan.proposalTool).toBe('proposeTableFormatting');
    expect(plan.trial?.ok).toBe(true);
    expect(plan.validation).toBeTruthy();
    expect(plan.validation?.status).not.toBe('compile-failed');
    expect(['satisfied', 'partial', 'unsatisfied', 'unverifiable']).toContain(plan.validation?.status);
    // No uncertain numeric columns: all columns are still listed with required=false, confirmed=true for display/audit.
    expect(plan.directionConfirmations?.map((entry) => entry.column)).toEqual([0, 1, 2, 3]);
    for (const column of [0, 1, 2, 3]) {
      expect(plan.directionConfirmations?.find((entry) => entry.column === column)).toMatchObject({ required: false, confirmed: true, certain: true });
    }
    expect(sourceOf(projectId)).toBe(originalSource);
    expect(fs.existsSync(candidateDir(projectId, plan.candidateId!))).toBe(true);
    // Patches + tableEdit: mIoU/OA best+second and FPS (higher-is-better) best+second; edited Baseline FPS 24.3 -> 25.0 becomes second.
    expect(plan.patches.length).toBeGreaterThanOrEqual(6);
    patchInvariants(originalSource, plan.patches);
    expect(plan.tableEdit?.tableObjectId).toBe('tab:label:tab:standard');
    expect(plan.tableEdit?.changedCells).toHaveLength(1);
    expect(plan.tableEdit?.changedCells[0]).toMatchObject({ row: 1, column: 3, before: '24.3', after: '25.0', highlight: 'second' });
    const highlightsAfter = Object.fromEntries((plan.tableEdit?.highlightChanges ?? []).map((change) => [change.row + ',' + change.column, change.after]));
    expect(highlightsAfter['4,1']).toBe('best'); // GeoAnchor mIoU 48.6
    expect(highlightsAfter['2,1']).toBe('second'); // SCLIP mIoU 42.8
    expect(highlightsAfter['4,2']).toBe('best'); // GeoAnchor OA 81.2
    expect(highlightsAfter['2,2']).toBe('second'); // SCLIP OA 77.6
    expect(highlightsAfter['3,3']).toBe('best'); // CLIPSeg FPS 28.4
    expect(highlightsAfter['1,3']).toBe('second'); // edited Baseline FPS 25.0
    expect(plan.tableEdit?.highlightChanges).toHaveLength(6);
    // Dry-run validation of the stored plan succeeds and reports the expected fingerprint.
    const validatePlan = await callTool(projectId, 'validateTableFormatting', { planId: plan.planId });
    expect(validatePlan.ok, JSON.stringify(validatePlan.error)).toBe(true);
    const vp = validatePlan.data as { valid: boolean; errors: unknown[]; patchCount: number; newFingerprint: string; trialReady: boolean; unresolvedColumns: number[] };
    expect(vp.valid).toBe(true);
    expect(vp.errors).toEqual([]);
    expect(vp.patchCount).toBe(plan.patches.length);
    expect(vp.newFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(vp.newFingerprint).not.toBe(originalFingerprint);
    expect(vp.trialReady).toBe(true);
    expect(vp.unresolvedColumns).toEqual([]);
    // Geometry comparison + validation readback for the table plan.
    const compare = await callTool(projectId, 'comparePdfGeometry', { planId: plan.planId });
    expect(compare.ok, JSON.stringify(compare.error)).toBe(true);
    const cdata = compare.data as { summary: { objectCount: number; matched: number; pageCountBefore: number; pageCountAfter: number }; compared: { objectId: string; matched: boolean; before: { page: number } | null; after: { page: number } | null }[] };
    expect(cdata.summary.objectCount).toBe(3);
    expect(cdata.summary.matched).toBe(3);
    expect(cdata.summary.pageCountAfter).toBe(cdata.summary.pageCountBefore);
    expect(cdata.compared.find((item) => item.objectId === 'tab:label:tab:standard')?.matched).toBe(true);
    const stored = await callTool(projectId, 'getLayoutValidation', { planId: plan.planId });
    expect(stored.ok, JSON.stringify(stored.error)).toBe(true);
    expect((stored.data as { validationStatus: string }).validationStatus).toBe(plan.validation?.status);
    const recomputed = await callTool(projectId, 'getLayoutValidation', { candidateId: plan.candidateId });
    expect(recomputed.ok, JSON.stringify(recomputed.error)).toBe(true);
    expect((recomputed.data as { recomputed: boolean; compileStatus: string }).recomputed).toBe(true);
    expect(['success', 'warning']).toContain((recomputed.data as { compileStatus: string }).compileStatus);
  }, 180_000);

  it('proposeTableLayout builds a placement intent + trial; comparePdfGeometry and getLayoutValidation verify it', async () => {
    // Uninitialised layout args (omitted object) default to the first mapped table; here we target explicitly.
    const res = await callTool(projectId, 'proposeTableLayout', { label: 'tab:standard', placement: 'htbp', autoTrial: true, reason: 'Relax the float placement for the evaluation table' }, { autoTrial: true });
    expect(res.ok, JSON.stringify(res.error)).toBe(true);
    const plan = res.plan as AiEditPlan;
    tableLayoutPlan = plan;
    expect(plan.kind).toBe('table-layout');
    expect(plan.status).toBe('trial-ready');
    expect(plan.intent?.objectId).toBe('tab:label:tab:standard');
    expect(plan.intent?.objectType).toBe('table');
    expect(plan.intent?.baseJobId).toBe(baselineJobId);
    expect(plan.intent?.baseFingerprint).toBe(originalFingerprint);
    expect(plan.intent?.placement).toBe('htbp');
    expect(plan.intent?.target).toEqual({ kind: 'keep' });
    expect(plan.patches).toHaveLength(1);
    expect(plan.patches[0]).toMatchObject({ file: 'main.tex', originalText: '[t]', newText: '[htbp]', objectId: 'tab:label:tab:standard' });
    patchInvariants(originalSource, plan.patches);
    expect(plan.candidateId).toMatch(/^cand-/);
    expect(plan.trial?.ok).toBe(true);
    expect(plan.validation?.status).not.toBe('compile-failed');
    const data = res.data as { objectId: string; intentSummary: { title: string; placement: string }; patches: unknown[]; geometryBefore: { mapped: boolean }; needsTrial: boolean };
    expect(data.objectId).toBe('tab:label:tab:standard');
    expect(data.intentSummary.placement).toBe('htbp');
    expect(data.geometryBefore.mapped).toBe(true);
    expect(data.needsTrial).toBe(false);

    // validateSourcePatch accepts the stored layout plan (no protection false-positives on layout mechanics).
    const v = await callTool(projectId, 'validateSourcePatch', { planId: plan.planId });
    expect(v.ok).toBe(true);
    const vd = v.data as { valid: boolean; source: string; patchCount: number; protectedContentChecks: unknown[]; newFingerprint: string };
    expect(vd.valid).toBe(true);
    expect(vd.source).toBe('plan');
    expect(vd.patchCount).toBe(1);
    expect(vd.protectedContentChecks).toEqual([]);
    expect(vd.newFingerprint).not.toBe(originalFingerprint);

    // comparePdfGeometry: all objects, then one object by id and label.
    const compareAll = await callTool(projectId, 'comparePdfGeometry', { planId: plan.planId });
    expect(compareAll.ok, JSON.stringify(compareAll.error)).toBe(true);
    const ca = compareAll.data as {
      baselineJobId: string;
      candidateId: string;
      tolerance: number;
      compared: { objectId: string; matched: boolean; matchedBy: string; before: { page: number; rect: { width: number } } | null; after: { page: number; rect: { width: number } } | null; deltas: { page: number; moved: boolean; width: number } | null }[];
      summary: { objectCount: number; matched: number; pageCountBefore: number; pageCountAfter: number };
    };
    expect(ca.baselineJobId).toBe(baselineJobId);
    expect(ca.candidateId).toBe(plan.candidateId);
    expect(ca.tolerance).toBe(0.75);
    expect(ca.summary.objectCount).toBeGreaterThanOrEqual(3);
    expect(ca.summary.matched).toBeGreaterThanOrEqual(3);
    expect(ca.compared.every((item) => item.matchedBy === 'objectId')).toBe(true);
    const tablePair = ca.compared.find((item) => item.objectId === 'tab:label:tab:standard')!;
    expect(tablePair.matched).toBe(true);
    expect(tablePair.before).toBeTruthy();
    expect(tablePair.after).toBeTruthy();
    expect(tablePair.deltas).toBeTruthy();

    const compareOne = await callTool(projectId, 'comparePdfGeometry', { planId: plan.planId, objectId: 'tab:label:tab:standard' });
    expect(compareOne.ok).toBe(true);
    const co = compareOne.data as { compared: { objectId: string; matched: boolean; deltas: Record<string, unknown> }[]; summary: { objectCount: number } };
    expect(co.summary.objectCount).toBe(1);
    expect(co.compared[0].objectId).toBe('tab:label:tab:standard');
    expect(co.compared[0].matched).toBe(true);
    expect(co.compared[0].deltas).toHaveProperty('rectY');
    const compareLabel = await callTool(projectId, 'comparePdfGeometry', { planId: plan.planId, label: 'tab:wide-standard' });
    expect(compareLabel.ok).toBe(true);
    expect((compareLabel.data as { compared: { objectId: string }[] }).compared[0].objectId).toBe('tab:label:tab:wide-standard');
    // Error paths.
    const wrongBase = await callTool(projectId, 'comparePdfGeometry', { planId: plan.planId, baseJobId: 'job-other-123456' });
    expectError(wrongBase, 'baseline-mismatch');
    const unknownObj = await callTool(projectId, 'comparePdfGeometry', { planId: plan.planId, objectId: 'tab:label:tab:missing' });
    expectError(unknownObj, 'object-not-found');
    const badCandidate = await callTool(projectId, 'comparePdfGeometry', { planId: plan.planId, candidateId: 'cand-other0001' });
    expectError(badCandidate, 'candidate-mismatch');
    const noCandidatePlan = await callTool(projectId, 'comparePdfGeometry', { planId: 'plan-doesnotexist-123456' });
    expectError(noCandidatePlan, 'plan-not-found');

    // getLayoutValidation: stored report from plan + recomputed report from candidateId.
    const stored = await callTool(projectId, 'getLayoutValidation', { planId: plan.planId });
    expect(stored.ok, JSON.stringify(stored.error)).toBe(true);
    const sd = stored.data as { validation: { status: string; checks: unknown[]; baselineJobId: string }; validationStatus: string; candidateId: string; stale: boolean; planStatus: string; applied: boolean };
    expect(sd.validation.baselineJobId).toBe(baselineJobId);
    expect(sd.validationStatus).toBe(plan.validation?.status);
    expect(sd.candidateId).toBe(plan.candidateId);
    expect(sd.stale).toBe(false);
    expect(sd.planStatus).toBe('trial-ready');
    expect(sd.applied).toBe(false);
    expect(sd.validation.checks.length).toBeGreaterThan(0);
    const recomputed = await callTool(projectId, 'getLayoutValidation', { candidateId: plan.candidateId });
    expect(recomputed.ok, JSON.stringify(recomputed.error)).toBe(true);
    const rd = recomputed.data as { recomputed: boolean; validation: { status: string; baselineJobId: string; checks: { id: string }[] }; baselineJobId: string; baseFingerprint: string; stale: boolean; compileStatus: string; validationStatus: string };
    expect(rd.recomputed).toBe(true);
    expect(rd.baselineJobId).toBe(baselineJobId);
    expect(rd.baseFingerprint).toBe(originalFingerprint);
    expect(rd.validation.baselineJobId).toBe(baselineJobId);
    expect(['success', 'warning']).toContain(rd.compileStatus);
    expect(['satisfied', 'partial', 'unsatisfied', 'unverifiable']).toContain(rd.validationStatus);
    expect(rd.validation.checks.length).toBeGreaterThan(0);
    const validationNoId = await callTool(projectId, 'getLayoutValidation', {});
    expectError(validationNoId, 'invalid-arguments');
    const validationBadPlan = await callTool(projectId, 'getLayoutValidation', { planId: 'plan-doesnotexist-123456' });
    expectError(validationBadPlan, 'plan-not-found');

    // Layout diagnostics: wrong type, no-op, structural violation.
    const wrongType = await callTool(projectId, 'proposeFigureLayout', { label: 'tab:standard' });
    expectError(wrongType, 'not-a-figure');
    const noChanges = await callTool(projectId, 'proposeTableLayout', { label: 'tab:standard', placement: 't' });
    expectError(noChanges, 'no-changes');
    const violation = await callTool(projectId, 'proposeTableLayout', {
      label: 'tab:standard',
      target: { kind: 'keep' },
      placement: 'H',
    });
    expectError(violation, 'layout-violation');
    expect((violation.error?.details as { violations?: string[] })?.violations?.length).toBeGreaterThan(0);
    const badAnchor = await callTool(projectId, 'proposeTableLayout', {
      label: 'tab:standard',
      target: { kind: 'section', anchor: { kind: 'section', id: 'sec:main.tex#999', file: 'main.tex', line: 1, position: 'after' } },
    });
    expectError(badAnchor, 'layout-violation');
    // No plan or candidate was created by the rejected proposals.
    expect(listPlans(ts.dataDir, projectId, { kind: 'table-layout', limit: 50 })).toHaveLength(1);
  }, 180_000);

  it('proposeTextPatch + trialCompile(planId) + discard removes the candidate; selection targets are validated', async () => {
    // Selection-based patch.
    const fox = findRange(originalSource, 'quick brown fox');
    const selection = { file: 'main.tex', start: fox.start, end: fox.end, text: 'quick brown fox' };
    const draft = await callTool(
      projectId,
      'proposeTextPatch',
      { suggestedText: 'quick auburn fox', action: 'polish' },
      { selection, autoTrial: false },
    );
    expect(draft.ok, JSON.stringify(draft.error)).toBe(true);
    const p3 = draft.plan as AiEditPlan;
    expect(p3.kind).toBe('text');
    expect(p3.status).toBe('draft');
    expect(p3.patches[0]).toMatchObject({ file: 'main.tex', start: fox.start, end: fox.end, originalText: 'quick brown fox', newText: 'quick auburn fox' });
    expect(p3.textEdit).toMatchObject({ kind: 'selection', file: 'main.tex', start: fox.start, end: fox.end, originalText: 'quick brown fox', newText: 'quick auburn fox', action: 'polish' });
    expect(p3.protectedContentCheck?.ok).toBe(true);
    expect(p3.trial ?? null).toBeNull();
    expect((draft.data as { needsTrial: boolean }).needsTrial).toBe(true);
    // Draft plan cannot be applied until trialCompile has run.
    const early = await applyPlan(ts.dataDir, ts.service.compiler, p3.planId, { projectId, confirm: true });
    expect(early.ok).toBe(false);
    expect(early.error?.code).toBe('trial-required');
    // trialCompile runs the isolated trial for the stored plan and updates it.
    const trial = await callTool(projectId, 'trialCompile', { planId: p3.planId });
    expect(trial.ok, JSON.stringify(trial.error)).toBe(true);
    const tdata = trial.data as { candidateId: string; compileFailed: boolean; status: string; planId: string; trialOk: boolean; validationStatus: string; needsTrial: boolean };
    expect(tdata.compileFailed).toBe(false);
    expect(tdata.trialOk).toBe(true);
    expect(tdata.planId).toBe(p3.planId);
    expect(tdata.status).toBe('trial-ready');
    expect(tdata.validationStatus).not.toBe('compile-failed');
    expect(tdata.needsTrial).toBe(false);
    const p3t = trial.plan as AiEditPlan;
    expect(p3t.status).toBe('trial-ready');
    expect(p3t.candidateId).toMatch(/^cand-/);
    expect(p3t.trial?.candidateId).toBe(p3t.candidateId);
    expect(p3t.trial?.textEdit?.newText).toBe('quick auburn fox');
    expect(p3t.validation?.status).not.toBe('compile-failed');
    expect(sourceOf(projectId)).toBe(originalSource);
    // Candidate validation via candidateId and via plan.
    const val = await callTool(projectId, 'getLayoutValidation', { candidateId: p3t.candidateId });
    expect(val.ok, JSON.stringify(val.error)).toBe(true);
    expect((val.data as { recomputed: boolean; validationStatus: string }).recomputed).toBe(true);
    const compare = await callTool(projectId, 'comparePdfGeometry', { planId: p3.planId });
    expect(compare.ok).toBe(true);
    expect((compare.data as { summary: { objectCount: number } }).summary.objectCount).toBe(3);
    // validateSourcePatch validates the stored text plan (including protection check).
    const v = await callTool(projectId, 'validateSourcePatch', { planId: p3.planId });
    expect(v.ok).toBe(true);
    const vd = v.data as { valid: boolean; protectedContentChecks: { ok: boolean }[] };
    expect(vd.valid).toBe(true);
    expect(vd.protectedContentChecks).toHaveLength(1);
    expect(vd.protectedContentChecks[0].ok).toBe(true);
    // Discard removes the unpromoted candidate and marks the plan discarded.
    expect(fs.existsSync(candidateDir(projectId, p3t.candidateId!))).toBe(true);
    const discarded = await discardPlan(ts.dataDir, p3.planId, { projectId, removeCandidate: true });
    expect(discarded.ok).toBe(true);
    expect(discarded.status).toBe('discarded');
    expect(discarded.candidateRemoved).toBe(true);
    expect(fs.existsSync(candidateDir(projectId, p3t.candidateId!))).toBe(false);
    const applyDiscarded = await applyPlan(ts.dataDir, ts.service.compiler, p3.planId, { projectId, confirm: true });
    expect(applyDiscarded.ok).toBe(false);
    expect(applyDiscarded.error?.code).toBe('plan-discarded');
    // Stale selection text is rejected.
    const staleSelection = await callTool(
      projectId,
      'proposeTextPatch',
      { suggestedText: 'quick auburn fox' },
      { selection: { file: 'main.tex', start: fox.start, end: fox.end, text: 'old selection text' } },
    );
    expectError(staleSelection, 'base-text-mismatch');
  }, 180_000);

  it('proposeTextPatch by paragraphId targets the POM paragraph, checks protection and produces a trial-ready plan', async () => {
    expect(paragraph1Text).toContain('quick brown fox');
    expect(paragraph1Text).toContain('Evaluation paragraph 1');
    const suggested = paragraph1Text.replace('quick brown fox', 'quick auburn fox');
    const res = await callTool(projectId, 'proposeTextPatch', { paragraphId: paragraph1Id, suggestedText: suggested, action: 'polish' }, { autoTrial: true });
    expect(res.ok, JSON.stringify(res.error)).toBe(true);
    const plan = res.plan as AiEditPlan;
    paragraphPlan = plan;
    expect(plan.kind).toBe('text');
    expect(plan.status).toBe('trial-ready');
    expect(plan.patches).toHaveLength(1);
    expect(plan.patches[0]).toMatchObject({ file: 'main.tex', objectId: paragraph1Id, originalText: paragraph1Text, newText: suggested });
    expect(plan.textEdit).toMatchObject({ kind: 'paragraph', objectId: paragraph1Id, file: 'main.tex', originalText: paragraph1Text, newText: suggested, action: 'polish' });
    expect(plan.protectedContentCheck?.ok).toBe(true);
    expect(plan.patches[0].start).toBeGreaterThan(0);
    expect(plan.candidateId).toMatch(/^cand-/);
    expect(plan.candidatePdfUrl).toMatch(/^\/api\/visual\/candidates\//);
    expect(plan.trial?.ok).toBe(true);
    expect(plan.trial?.textEdit?.objectId).toBe(paragraph1Id);
    expect(plan.validation?.status).not.toBe('compile-failed');
    const data = res.data as { file: string; start: number; end: number; targetSource: string; textEdit: { kind: string }; protectedContentCheck: { ok: boolean }; needsTrial: boolean; trialSkippedReason: string | null };
    expect(data.file).toBe('main.tex');
    expect(data.targetSource).toBe('paragraph');
    expect(data.textEdit.kind).toBe('paragraph');
    expect(data.protectedContentCheck.ok).toBe(true);
    expect(data.trialSkippedReason).toBeNull();
    patchInvariants(originalSource, plan.patches);
    expect(sourceOf(projectId)).toBe(originalSource);
    // Comparison: no float geometry should move for a paragraph wording tweak.
    const compare = await callTool(projectId, 'comparePdfGeometry', { planId: plan.planId });
    expect(compare.ok, JSON.stringify(compare.error)).toBe(true);
    const cdata = compare.data as { summary: { objectCount: number; matched: number; moved: number; pageCountBefore: number; pageCountAfter: number }; compared: { objectId: string; deltas: { moved: boolean } | null }[] };
    expect(cdata.summary.objectCount).toBe(3);
    expect(cdata.summary.matched).toBe(3);
    expect(cdata.summary.moved).toBe(0);
    expect(cdata.summary.pageCountAfter).toBe(cdata.summary.pageCountBefore);
    // objectId alias for a paragraph is accepted too.
    const alias = await callTool(projectId, 'proposeTextPatch', { objectId: paragraph2Id, suggestedText: paragraph2Text.replace('quick brown fox', 'quick russet fox') }, { autoTrial: false });
    expect(alias.ok, JSON.stringify(alias.error)).toBe(true);
    const aliasPlan = alias.plan as AiEditPlan;
    expect(aliasPlan.textEdit?.kind).toBe('paragraph');
    expect(aliasPlan.textEdit?.objectId).toBe(paragraph2Id);
    expect(aliasPlan.status).toBe('draft');
    await discardPlan(ts.dataDir, aliasPlan.planId, { projectId });
  }, 180_000);

  it('trial-failed and protected plans cannot be applied; stale plans are reported with 409/stale and leave sources untouched', async () => {
    // --- Trial compile failure: plan becomes trial-failed and cannot be applied. ---
    const endMarker = '\\end{document}';
    const endRange = findRange(originalSource, endMarker);
    const brokenPlan = createPlan(ts.dataDir, {
      projectId,
      kind: 'text',
      title: 'Broken candidate trial',
      summary: 'Candidate compile must fail',
      patches: [{ file: 'main.tex', ...endRange, newText: '\\undefinedcontrolXYZ\n' + endMarker, reason: 'test broken candidate' }],
      baseFingerprint: originalFingerprint,
      textEdit: { kind: 'other', file: 'main.tex', ...endRange, newText: '\\undefinedcontrolXYZ\n' + endMarker, action: 'other' },
      warnings: [],
    });
    const failedTrial = await callTool(projectId, 'trialCompile', { planId: brokenPlan.planId });
    expect(failedTrial.ok, JSON.stringify(failedTrial.error)).toBe(true);
    const ftdata = failedTrial.data as { compileFailed: boolean; status: string; trialOk: boolean; validationStatus: string; candidateId: string };
    expect(ftdata.compileFailed).toBe(true);
    expect(ftdata.trialOk).toBe(false);
    expect(ftdata.status).toBe('trial-failed');
    expect(['compile-failed', 'unverifiable']).toContain(ftdata.validationStatus);
    const ftPlan = failedTrial.plan as AiEditPlan;
    expect(ftPlan.status).toBe('trial-failed');
    expect(ftPlan.trial?.ok).toBe(false);
    expect(ftPlan.validation?.status).toBe('compile-failed');
    expect(failedTrial.trial?.status).toBe('error');
    expect(fs.existsSync(candidateDir(projectId, ftdata.candidateId))).toBe(false);
    const applyFailed = await applyPlan(ts.dataDir, ts.service.compiler, brokenPlan.planId, { projectId, confirm: true });
    expect(applyFailed.ok).toBe(false);
    expect(applyFailed.error?.code).toBe('trial-failed');
    expect(applyFailed.httpStatus).toBe(409);
    expect(sourceOf(projectId)).toBe(originalSource);
    await discardPlan(ts.dataDir, brokenPlan.planId, { projectId });

    // --- Defense in depth: a plan carrying a failed protected-content check can never be applied. ---
    const foxForProtected = findRange(originalSource, 'quick brown fox', 1);
    const protectedPlan = createPlan(ts.dataDir, {
      projectId,
      kind: 'text',
      title: 'Protected suggestion',
      summary: 'Must not apply',
      patches: [{ file: 'main.tex', start: foxForProtected.start, end: foxForProtected.end, originalText: 'quick brown fox', newText: 'quick amber fox', reason: 'test' }],
      baseFingerprint: originalFingerprint,
      protectedContentCheck: {
        ok: false,
        mode: 'suggestion',
        violations: [{ kind: 'changed-label', before: '\\label{tab:standard}', after: '\\label{tab:changed}', message: 'label changed' }],
        tokens: [],
        protectedKinds: ['label'],
        summary: 'Suggestion only (do not auto-apply)',
      },
      warnings: [],
    });
    const applyProtected = await applyPlan(ts.dataDir, ts.service.compiler, protectedPlan.planId, { projectId, confirm: true });
    expect(applyProtected.ok).toBe(false);
    expect(applyProtected.error?.code).toBe('protected-content-violation');
    expect(applyProtected.httpStatus).toBe(422);
    expect((applyProtected.error?.details as { protectedContentCheck?: { ok: boolean } })?.protectedContentCheck?.ok).toBe(false);
    expect(sourceOf(projectId)).toBe(originalSource);
    await discardPlan(ts.dataDir, protectedPlan.planId, { projectId });

    // --- Stale source fingerprint after the plan was trialed. ---
    const fox2 = findRange(originalSource, 'quick brown fox', 1);
    const proposed = await callTool(projectId, 'proposeTextPatch', { file: 'main.tex', ...fox2, suggestedText: 'quick amber fox', action: 'polish' }, { autoTrial: true });
    expect(proposed.ok, JSON.stringify(proposed.error)).toBe(true);
    const stalePlan = proposed.plan as AiEditPlan;
    expect(stalePlan.status).toBe('trial-ready');
    const marker = '\n% stale marker for AI plan test\n';
    writeSource(projectId, originalSource + marker);
    const staleApply = await applyPlan(ts.dataDir, ts.service.compiler, stalePlan.planId, { projectId, confirm: true });
    expect(staleApply.ok).toBe(false);
    expect(staleApply.error?.code).toBe('base-fingerprint-mismatch');
    expect(staleApply.stale).toBe(true);
    expect(staleApply.httpStatus).toBe(409);
    expect(sourceOf(projectId)).toBe(originalSource + marker);
    const staleTrial = await callTool(projectId, 'trialCompile', { planId: stalePlan.planId });
    expectError(staleTrial, 'stale-base');
    expect(staleTrial.error?.status).toBe(409);
    const staleValidate = await callTool(projectId, 'validateSourcePatch', { planId: stalePlan.planId });
    expect(staleValidate.ok).toBe(true);
    const svd = staleValidate.data as { valid: boolean; errors: { code: string }[] };
    expect(svd.valid).toBe(false);
    expect(svd.errors.map((error) => error.code)).toContain('base-fingerprint-mismatch');
    // Restore the original source, then discard the stale plan (removes its candidate).
    writeSource(projectId, originalSource);
    expect(currentFingerprint(ts, projectId)).toBe(originalFingerprint);
    const discarded = await discardPlan(ts.dataDir, stalePlan.planId, { projectId, removeCandidate: true });
    expect(discarded.ok).toBe(true);
    expect(discarded.candidateRemoved).toBe(true);
    expect(fs.existsSync(candidateDir(projectId, stalePlan.candidateId!))).toBe(false);
    expect(sourceOf(projectId)).toBe(originalSource);
  }, 240_000);

  it('applyPlan applies the table plan (promoted PDF), blocks double apply / wrong project, and undo restores the source', async () => {
    const plan = tablePlan!;
    expect(plan).toBeTruthy();
    // Cross-project apply/discard/validation are denied.
    const crossApply = await applyPlan(ts.dataDir, ts.service.compiler, plan.planId, { projectId: otherLitProject, confirm: true });
    expect(crossApply.ok).toBe(false);
    expect(crossApply.error?.code).toBe('cross-project-denied');
    expect(crossApply.httpStatus).toBe(403);
    const crossDiscard = await discardPlan(ts.dataDir, plan.planId, { projectId: otherLitProject });
    expect(crossDiscard.ok).toBe(false);
    expect(crossDiscard.error?.code).toBe('cross-project-denied');
    const crossValidation = await callTool(otherLitProject, 'getLayoutValidation', { planId: plan.planId });
    expectError(crossValidation, 'cross-project-denied');

    // Apply without explicit confirm is always rejected.
    const noConfirm = await applyPlan(ts.dataDir, ts.service.compiler, plan.planId, { projectId, confirm: false });
    expect(noConfirm.ok).toBe(false);
    expect(noConfirm.error?.code).toBe('confirmation-required');
    expect(sourceOf(projectId)).toBe(originalSource);

    // Apply with confirm: source patches written, candidate promoted to the official build.
    const applied = await applyPlan(ts.dataDir, ts.service.compiler, plan.planId, { projectId, confirm: true });
    expect(applied.ok, JSON.stringify(applied.error)).toBe(true);
    expect(applied.httpStatus).toBe(200);
    expect(applied.planId).toBe(plan.planId);
    expect(applied.transactionId).toMatch(/^txn-/);
    expect(applied.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(applied.fingerprint).not.toBe(originalFingerprint);
    expect(applied.promoted).toBe(true);
    expect(applied.promotedJobId).toBeTruthy();
    expect(applied.stale).toBe(false);
    expect(applied.files?.map((file) => file.path)).toEqual(['main.tex']);
    const newSource = sourceOf(projectId);
    expect(newSource).not.toBe(originalSource);
    expect(newSource).toContain('Baseline & 39.4 & 75.1 & \\underline{25.0}');
    expect(newSource).not.toContain('\\underline{24.3}');
    expect(newSource).toContain('\\textbf{48.6}');
    expect(newSource).toContain('\\textbf{81.2}');
    expect(newSource).toContain('\\textbf{28.4}');
    expect(newSource).toContain('\\underline{42.8}');
    expect(newSource).toContain('\\underline{77.6}');
    expect(newSource).not.toContain('\\textbf{21.8}');
    expect(applied.files?.[0].content).toBe(newSource);
    // The promoted build is the current official PDF and matches the new source.
    const latest = readLatestResult(ts.dataDir, projectId);
    expect(latest?.jobId).toBe(applied.promotedJobId);
    expect(latest?.fingerprint).toBe(applied.fingerprint);
    // The trial candidate directory was moved into the promoted official build.
    expect(fs.existsSync(candidateDir(projectId, plan.candidateId!))).toBe(false);
    const planAfter = getPlan(ts.dataDir, projectId, plan.planId)!;
    expect(planAfter.status).toBe('applied');
    expect(planAfter.transactionId).toBe(applied.transactionId);
    expect(planAfter.appliedAt).toBeTruthy();
    expect(applied.plan?.status).toBe('applied');
    // Double apply and discard-after-apply are rejected.
    const again = await applyPlan(ts.dataDir, ts.service.compiler, plan.planId, { projectId, confirm: true });
    expect(again.ok).toBe(false);
    expect(again.error?.code).toBe('plan-already-applied');
    expect(again.httpStatus).toBe(409);
    const discardApplied = await discardPlan(ts.dataDir, plan.planId, { projectId });
    expect(discardApplied.ok).toBe(false);
    expect(discardApplied.error?.code).toBe('plan-already-applied');

    // Undo through the V0.3 visualService transaction book restores the pre-AI source.
    const undone = undoVisualTransaction(ts.dataDir, ts.service.compiler, projectId);
    expect(undone.ok).toBe(true);
    expect(undone.transactionId).toBe(applied.transactionId);
    expect(undone.fingerprint).toBe(originalFingerprint);
    expect(sourceOf(projectId)).toBe(originalSource);
    expect(undone.files.map((file) => file.path)).toEqual(['main.tex']);
    // The applied plan stays applied (the transaction can be redone, not re-applied).
    expect(getPlan(ts.dataDir, projectId, plan.planId)?.status).toBe('applied');
  }, 180_000);

  it('applies a paragraph text plan whose candidate was trialed before the undo, then undoes it cleanly', async () => {
    const plan = paragraphPlan!;
    expect(plan).toBeTruthy();
    expect(sourceOf(projectId)).toBe(originalSource);
    // The plan base fingerprint still matches the restored source (the earlier undo restored it).
    expect(plan.baseFingerprint).toBe(originalFingerprint);
    const applied = await applyPlan(ts.dataDir, ts.service.compiler, plan.planId, { projectId, confirm: true });
    expect(applied.ok, JSON.stringify(applied.error)).toBe(true);
    expect(applied.promoted).toBe(true);
    expect(applied.stale).toBe(false);
    expect(applied.transactionId).toMatch(/^txn-/);
    const newSource = sourceOf(projectId);
    expect(newSource).toContain('quick auburn fox');
    expect(countOccurrences(newSource, 'quick brown fox')).toBe(countOccurrences(originalSource, 'quick brown fox') - 1);
    expect(countOccurrences(newSource, 'quick auburn fox')).toBe(1);
    // Everything outside the paragraph is untouched: the table block is byte-identical.
    const tableBlock = (text: string) => text.slice(text.indexOf('\\begin{table}'), text.indexOf('\\end{table}') + '\\end{table}'.length);
    expect(tableBlock(newSource)).toBe(tableBlock(originalSource));
    const latest = readLatestResult(ts.dataDir, projectId);
    expect(latest?.jobId).toBe(applied.promotedJobId);
    expect(latest?.fingerprint).toBe(applied.fingerprint);
    const planAfter = getPlan(ts.dataDir, projectId, plan.planId)!;
    expect(planAfter.status).toBe('applied');
    expect(planAfter.transactionId).toBe(applied.transactionId);
    // Undo via visualService.
    const undone = undoVisualTransaction(ts.dataDir, ts.service.compiler, projectId);
    expect(undone.ok).toBe(true);
    expect(undone.transactionId).toBe(applied.transactionId);
    expect(undone.fingerprint).toBe(originalFingerprint);
    expect(sourceOf(projectId)).toBe(originalSource);
    // Layout plan was never applied: discard it (removes its unpromoted candidate) and check it cannot be applied.
    const layoutPlan = tableLayoutPlan!;
    const discardLayout = await discardPlan(ts.dataDir, layoutPlan.planId, { projectId, removeCandidate: true });
    expect(discardLayout.ok).toBe(true);
    expect(discardLayout.candidateRemoved).toBe(true);
    expect(fs.existsSync(candidateDir(projectId, layoutPlan.candidateId!))).toBe(false);
    const applyLayout = await applyPlan(ts.dataDir, ts.service.compiler, layoutPlan.planId, { projectId, confirm: true });
    expect(applyLayout.ok).toBe(false);
    expect(applyLayout.error?.code).toBe('plan-discarded');
    // Final state: original source restored, applied plans recorded in the history.
    expect(sourceOf(projectId)).toBe(originalSource);
    expect(currentFingerprint(ts, projectId)).toBe(originalFingerprint);
    const appliedIds = listPlans(ts.dataDir, projectId, { status: 'applied', limit: 50 }).map((item) => item.planId);
    expect(appliedIds).toEqual(expect.arrayContaining([tablePlan!.planId, paragraphPlan!.planId]));
  }, 180_000);
});

/* ========================================================================== */
/* 6. Table direction confirmation flow (real TeX)                             */
/* ========================================================================== */

describe('Table direction confirmation flow: uncertain columns, confirmPlanDirections, apply/undo (real TeX)', () => {
  const projectId = 'ai-table-confirm';
  let originalSource = '';
  let originalFingerprint = '';
  let baselineJobId = '';
  let confirmedPlan: AiEditPlan | null = null;

  beforeAll(async () => {
    importedProjects.push(projectId);
    await svc.importFiles(ts, projectId, [{ path: 'main.tex', text: CONFIRM_TABLE_TEX }]);
    await svc.setProjectTrust(ts, projectId, 'trusted', 'created');
    const run = await compileProject(ts, projectId);
    expect(['success', 'warning']).toContain(run.result.status);
    baselineJobId = run.result.jobId;
    originalSource = sourceOf(projectId);
    originalFingerprint = currentFingerprint(ts, projectId);
  }, 180_000);

  it('detects uncertain numeric columns (Alpha, Beta) while FPS is direction-certain', async () => {
    const table = await callTool(projectId, 'getTableData', { label: 'tab:confirm' });
    expect(table.ok, JSON.stringify(table.error)).toBe(true);
    const data = table.data as {
      tableObjectId: string;
      columns: { headerText: string; direction: string; directionCertain: boolean; directionBasis: string; needsConfirmation: boolean; numeric: boolean }[];
      uncertainColumns: { column: number; header: string; direction: string }[];
      requiresDirectionConfirmation: boolean;
      directionConfirmations: { column: number; required: boolean; confirmed: boolean }[];
    };
    expect(data.tableObjectId).toBe('tab:label:tab:confirm');
    expect(data.columns.map((column) => column.headerText)).toEqual(['Method', 'Alpha', 'Beta', 'FPS']);
    const cols = Object.fromEntries(data.columns.map((column) => [column.headerText, column]));
    expect(cols.Method).toMatchObject({ numeric: false, direction: 'none', directionCertain: true, needsConfirmation: false });
    expect(cols.Alpha).toMatchObject({ numeric: true, direction: 'max', directionCertain: false, directionBasis: 'default', needsConfirmation: true });
    expect(cols.Beta).toMatchObject({ numeric: true, direction: 'max', directionCertain: false, directionBasis: 'default', needsConfirmation: true });
    expect(cols.FPS).toMatchObject({ numeric: true, direction: 'max', directionCertain: true, directionBasis: 'metric', needsConfirmation: false });
    expect(data.uncertainColumns.map((entry) => entry.column)).toEqual([1, 2]);
    expect(data.requiresDirectionConfirmation).toBe(true);
    expect(data.directionConfirmations.filter((entry) => entry.required).map((entry) => entry.column)).toEqual([1, 2]);
  });

  it('unconfirmed formatting returns a draft confirmation plan (no patches/trial); apply and partial confirmations are rejected', async () => {
    const res = await callTool(projectId, 'proposeTableFormatting', { label: 'tab:confirm', edits: { values: { '1,2': '70.0' } }, autoTrial: true }, { autoTrial: true });
    expect(res.ok, JSON.stringify(res.error)).toBe(true);
    const p0 = res.plan as AiEditPlan;
    expect(p0.kind).toBe('table-format');
    expect(p0.status).toBe('draft');
    expect(p0.requiresDirectionConfirmation).toBe(true);
    expect(p0.patches).toEqual([]);
    expect(p0.tableEdit ?? null).toBeNull();
    expect(p0.trial ?? null).toBeNull();
    expect(p0.candidateId ?? null).toBeNull();
    expect(p0.proposalTool).toBe('proposeTableFormatting');
    expect((p0.proposalArgs as { label?: string }).label).toBe('tab:confirm');
    expect(p0.directionConfirmations?.map((entry) => entry.column)).toEqual([0, 1, 2, 3]);
    expect(p0.directionConfirmations?.find((entry) => entry.column === 0)).toMatchObject({ required: false, confirmed: true, certain: true });
    expect(p0.directionConfirmations?.find((entry) => entry.column === 1)).toMatchObject({ required: true, confirmed: false, certain: false, direction: 'max' });
    expect(p0.directionConfirmations?.find((entry) => entry.column === 2)).toMatchObject({ required: true, confirmed: false, certain: false, direction: 'max' });
    expect(p0.directionConfirmations?.find((entry) => entry.column === 3)).toMatchObject({ required: false, confirmed: true, certain: true });
    const udata = res.data as { requiresDirectionConfirmation: boolean; unresolvedColumns: number[]; uncertainColumns: { column: number; header: string }[]; stage: string; nextStep: string };
    expect(udata.stage).toBe('direction-confirmation');
    expect(udata.requiresDirectionConfirmation).toBe(true);
    expect(udata.unresolvedColumns).toEqual([1, 2]);
    expect(udata.uncertainColumns.map((entry) => entry.header)).toEqual(['Alpha', 'Beta']);
    expect(udata.nextStep).toMatch(/confirmPlanDirections|confirmedDirections/);
    expect(res.trial ?? null).toBeNull();
    expect(res.warnings?.join(' ')).toMatch(/direction-confirmation-required/);
    expect(sourceOf(projectId)).toBe(originalSource);
    expect(fs.existsSync(path.join(ts.dataDir, 'visual', 'candidates', projectId))).toBe(false);

    // Never applies without confirm; never applies while directions are unresolved.
    const noConfirm = await applyPlan(ts.dataDir, ts.service.compiler, p0.planId, { projectId, confirm: false });
    expect(noConfirm.ok).toBe(false);
    expect(noConfirm.error?.code).toBe('confirmation-required');
    const unresolvedApply = await applyPlan(ts.dataDir, ts.service.compiler, p0.planId, { projectId, confirm: true });
    expect(unresolvedApply.ok).toBe(false);
    expect(unresolvedApply.error?.code).toBe('direction-confirmation-required');
    expect(unresolvedApply.httpStatus).toBe(409);
    expect((unresolvedApply.error?.details as { unresolvedColumns?: number[] })?.unresolvedColumns).toEqual([1, 2]);
    expect(sourceOf(projectId)).toBe(originalSource);

    // validateTableFormatting reports the unresolved confirmations.
    const validatePlan = await callTool(projectId, 'validateTableFormatting', { planId: p0.planId });
    expect(validatePlan.ok).toBe(true);
    const vp = validatePlan.data as { valid: boolean; errors: { code: string; details?: { unresolvedColumns?: number[] } }[]; unresolvedColumns: number[]; requiresDirectionConfirmation: boolean; trialReady: boolean; patches: unknown[] };
    expect(vp.valid).toBe(false);
    expect(vp.errors.map((error) => error.code)).toContain('direction-confirmation-required');
    expect(vp.errors[0].details?.unresolvedColumns).toEqual([1, 2]);
    expect(vp.unresolvedColumns).toEqual([1, 2]);
    expect(vp.requiresDirectionConfirmation).toBe(true);
    expect(vp.trialReady).toBe(false);
    expect(vp.patches).toEqual([]);

    // confirmPlanDirections validation: wrong project, malformed directions, partial confirmation.
    const cross = await confirmPlanDirections(ts.dataDir, ts.service.compiler, { projectId: 'ai-other-lit', planId: p0.planId, confirmedDirections: { '1': 'max', '2': 'min' } });
    expect(cross.ok).toBe(false);
    expect(cross.error?.code).toBe('cross-project-denied');
    const badDirections = await confirmPlanDirections(ts.dataDir, ts.service.compiler, { projectId, planId: p0.planId, confirmedDirections: { '1': 'up' as unknown as 'max' } });
    expect(badDirections.ok).toBe(false);
    expect(badDirections.error?.code).toBe('invalid-direction');
    const partial = await confirmPlanDirections(ts.dataDir, ts.service.compiler, { projectId, planId: p0.planId, confirmedDirections: { '1': 'max' }, autoTrial: true });
    expect(partial.ok).toBe(false);
    expect(partial.error?.code).toBe('direction-confirmation-required');
    expect((partial.error?.details as { unresolvedColumns?: number[] })?.unresolvedColumns).toEqual([2]);
    expect(getPlan(ts.dataDir, projectId, p0.planId)?.status).toBe('draft');
    expect(fs.existsSync(path.join(ts.dataDir, 'visual', 'candidates', projectId))).toBe(false);

    // Direct confirmed proposal (no confirmPlanDirections): patches are built immediately, no trial when autoTrial=false.
    const direct = await callTool(projectId, 'proposeTableFormatting', {
      label: 'tab:confirm',
      edits: { values: { '2,1': '40.0' } },
      confirmedDirections: { '1': 'min', '2': 'max' },
    }, { autoTrial: false });
    expect(direct.ok, JSON.stringify(direct.error)).toBe(true);
    const directPlan = direct.plan as AiEditPlan;
    expect(directPlan.status).toBe('draft');
    expect(directPlan.requiresDirectionConfirmation).toBe(false);
    expect(directPlan.patches.length).toBeGreaterThan(0);
    expect(directPlan.trial ?? null).toBeNull();
    expect(directPlan.directionConfirmations?.find((entry) => entry.column === 1)).toMatchObject({ direction: 'min', confirmed: true, required: true });
    expect(directPlan.directionConfirmations?.find((entry) => entry.column === 2)).toMatchObject({ direction: 'max', confirmed: true, required: true });
    const validateDirect = await callTool(projectId, 'validateTableFormatting', { planId: directPlan.planId });
    expect(validateDirect.ok).toBe(true);
    expect((validateDirect.data as { valid: boolean }).valid).toBe(true);
    const discardDirect = await discardPlan(ts.dataDir, directPlan.planId, { projectId });
    expect(discardDirect.ok).toBe(true);
    expect(discardDirect.candidateRemoved).toBe(false);

    // Request-level confirmedDirections are merged with args-level ones (args win).
    const requestLevel = await callTool(
      projectId,
      'proposeTableFormatting',
      { label: 'tab:confirm', edits: { values: { '1,2': '74.0' } } },
      { confirmedDirections: { '1': 'max', '2': 'min' }, autoTrial: false },
    );
    expect(requestLevel.ok, JSON.stringify(requestLevel.error)).toBe(true);
    const requestPlan = requestLevel.plan as AiEditPlan;
    expect(requestPlan.status).toBe('draft');
    expect(requestPlan.requiresDirectionConfirmation).toBe(false);
    expect(requestPlan.patches.length).toBeGreaterThan(0);
    expect(requestPlan.directionConfirmations?.find((entry) => entry.column === 2)).toMatchObject({ direction: 'min', confirmed: true, required: true });
    await discardPlan(ts.dataDir, requestPlan.planId, { projectId });
    // Args-level directions override request-level ones for the same column.
    const overridden = await callTool(
      projectId,
      'proposeTableFormatting',
      { label: 'tab:confirm', confirmedDirections: { '1': 'min', '2': 'max' } },
      { confirmedDirections: { '1': 'max', '2': 'min' }, autoTrial: false },
    );
    expect(overridden.ok, JSON.stringify(overridden.error)).toBe(true);
    const overridePlan = overridden.plan as AiEditPlan;
    expect(overridePlan.status).toBe('draft');
    expect(overridePlan.requiresDirectionConfirmation).toBe(false);
    expect(overridePlan.directionConfirmations?.find((entry) => entry.column === 1)).toMatchObject({ direction: 'min', confirmed: true });
    expect(overridePlan.directionConfirmations?.find((entry) => entry.column === 2)).toMatchObject({ direction: 'max', confirmed: true });
    await discardPlan(ts.dataDir, overridePlan.planId, { projectId });

    // Keep p0 for the confirmation test below via a module-level variable stored on the test closure.
    unconfirmedPlan = p0;
  });

  let unconfirmedPlan: AiEditPlan | null = null;

  it('confirmPlanDirections re-runs the stored proposal with confirmed directions, trials it and keeps the old plan for audit', async () => {
    const p0 = unconfirmedPlan!;
    const before = listPlans(ts.dataDir, projectId, { limit: 200 }).length;
    const confirmed = await confirmPlanDirections(ts.dataDir, ts.service.compiler, {
      projectId,
      planId: p0.planId,
      confirmedDirections: { '1': 'max', '2': 'min' },
      autoTrial: true,
    });
    expect(confirmed.ok, JSON.stringify(confirmed.error)).toBe(true);
    expect(confirmed.httpStatus).toBe(200);
    expect(confirmed.supersededPlanId).toBe(p0.planId);
    expect(confirmed.planId).not.toBe(p0.planId);
    const p1 = confirmed.plan as AiEditPlan;
    confirmedPlan = p1;
    expect(p1.kind).toBe('table-format');
    expect(p1.status).toBe('trial-ready');
    expect(p1.requiresDirectionConfirmation).toBe(false);
    expect(p1.candidateId).toMatch(/^cand-/);
    expect(p1.candidatePdfUrl).toMatch(/^\/api\/visual\/candidates\//);
    expect(p1.trial?.ok).toBe(true);
    expect(p1.validation).toBeTruthy();
    expect(p1.validation?.status).not.toBe('compile-failed');
    expect(confirmed.trial?.candidateId).toBe(p1.candidateId);
    // Old plan discarded + superseded, kept for audit; new plan persisted.
    const oldPlan = getPlan(ts.dataDir, projectId, p0.planId)!;
    expect(oldPlan.status).toBe('discarded');
    expect(oldPlan.warnings.join(' ')).toMatch(new RegExp('Superseded by plan ' + p1.planId));
    expect(listPlans(ts.dataDir, projectId, { limit: 200 }).length).toBe(before + 1);
    expect(getPlan(ts.dataDir, projectId, p1.planId)?.status).toBe('trial-ready');
    // Source untouched; candidate exists.
    expect(sourceOf(projectId)).toBe(originalSource);
    expect(fs.existsSync(candidateDir(projectId, p1.candidateId!))).toBe(true);
    // Confirmed directions drive highlights: Alpha max, Beta min; FPS is metric max.
    patchInvariants(originalSource, p1.patches);
    expect(p1.tableEdit?.tableObjectId).toBe('tab:label:tab:confirm');
    expect(p1.tableEdit?.changedCells).toHaveLength(1);
    expect(p1.tableEdit?.changedCells[0]).toMatchObject({ row: 1, column: 2, before: '75.1', after: '70.0', highlight: 'best' });
    const highlightsAfter = Object.fromEntries((p1.tableEdit?.highlightChanges ?? []).map((change) => [change.row + ',' + change.column, change.after]));
    expect(highlightsAfter['4,1']).toBe('best'); // GeoAnchor Alpha 48.6 (max)
    expect(highlightsAfter['2,1']).toBe('second'); // SCLIP Alpha 42.8 (max, second)
    expect(highlightsAfter['1,2']).toBe('best'); // Baseline Beta 70.0 (min)
    expect(highlightsAfter['3,2']).toBe('second'); // CLIPSeg Beta 72.4 (min, second)
    expect(highlightsAfter['3,3']).toBe('best'); // CLIPSeg FPS 28.4 (max)
    expect(highlightsAfter['1,3']).toBe('second'); // Baseline FPS 24.3 (max, second)
    expect(p1.tableEdit?.highlightChanges).toHaveLength(6);
    const dirs = Object.fromEntries((p1.directionConfirmations ?? []).map((entry) => [entry.column, { direction: entry.direction, confirmed: entry.confirmed, required: entry.required }]));
    expect(dirs[0]).toEqual({ direction: 'none', confirmed: true, required: false });
    expect(dirs[1]).toEqual({ direction: 'max', confirmed: true, required: true });
    expect(dirs[2]).toEqual({ direction: 'min', confirmed: true, required: true });
    expect(dirs[3]).toEqual({ direction: 'max', confirmed: true, required: false });
    // Validation tool + geometry comparison + validation readback.
    const validateConfirmed = await callTool(projectId, 'validateTableFormatting', { planId: p1.planId });
    expect(validateConfirmed.ok).toBe(true);
    const vc = validateConfirmed.data as { valid: boolean; errorCount?: number; errors: unknown[]; patchCount: number; trialReady: boolean; newFingerprint: string };
    expect(vc.valid).toBe(true);
    expect(vc.errors).toEqual([]);
    expect(vc.patchCount).toBe(p1.patches.length);
    expect(vc.trialReady).toBe(true);
    expect(vc.newFingerprint).not.toBe(originalFingerprint);
    const compare = await callTool(projectId, 'comparePdfGeometry', { planId: p1.planId });
    expect(compare.ok, JSON.stringify(compare.error)).toBe(true);
    const cdata = compare.data as { compared: { objectId: string; matched: boolean; deltas: Record<string, unknown> | null }[]; summary: { objectCount: number; matched: number } };
    expect(cdata.summary.objectCount).toBe(1);
    expect(cdata.summary.matched).toBe(1);
    expect(cdata.compared[0].objectId).toBe('tab:label:tab:confirm');
    expect(cdata.compared[0].deltas).toBeTruthy();
    const stored = await callTool(projectId, 'getLayoutValidation', { planId: p1.planId });
    expect(stored.ok, JSON.stringify(stored.error)).toBe(true);
    expect((stored.data as { validationStatus: string }).validationStatus).toBe(p1.validation?.status);
    const recomputed = await callTool(projectId, 'getLayoutValidation', { candidateId: p1.candidateId });
    expect(recomputed.ok, JSON.stringify(recomputed.error)).toBe(true);
    expect((recomputed.data as { baselineJobId: string; recomputed: boolean }).baselineJobId).toBe(baselineJobId);
    // A trial-ready plan is not confirmable again; a plan without proposalTool is not confirmable.
    const again = await confirmPlanDirections(ts.dataDir, ts.service.compiler, { projectId, planId: p1.planId, confirmedDirections: { '1': 'min', '2': 'max' }, autoTrial: true });
    expect(again.ok).toBe(false);
    expect(again.error?.code).toBe('plan-not-confirmable');
    const manual = createPlan(ts.dataDir, {
      projectId,
      kind: 'table-format',
      title: 'Manual plan',
      summary: 'No proposal recorded',
      patches: [],
      baseFingerprint: originalFingerprint,
      directionConfirmations: [{ column: 1, header: 'Alpha', direction: 'max', certain: false, reason: 'test', required: true, confirmed: false }],
      requiresDirectionConfirmation: true,
      warnings: [],
    });
    const notConfirmable = await confirmPlanDirections(ts.dataDir, ts.service.compiler, { projectId, planId: manual.planId, confirmedDirections: { '1': 'max' }, autoTrial: false });
    expect(notConfirmable.ok).toBe(false);
    expect(notConfirmable.error?.code).toBe('plan-not-confirmable');
    await discardPlan(ts.dataDir, manual.planId, { projectId });
  }, 240_000);

  it('applies the confirmed plan, promotes the trial PDF, and undo restores the source', async () => {
    const p1 = confirmedPlan!;
    expect(p1).toBeTruthy();
    expect(sourceOf(projectId)).toBe(originalSource);
    const noConfirm = await applyPlan(ts.dataDir, ts.service.compiler, p1.planId, { projectId, confirm: false });
    expect(noConfirm.ok).toBe(false);
    expect(noConfirm.error?.code).toBe('confirmation-required');
    const applied = await applyPlan(ts.dataDir, ts.service.compiler, p1.planId, { projectId, confirm: true, confirmedDirections: { '1': 'max', '2': 'min' } });
    expect(applied.ok, JSON.stringify(applied.error)).toBe(true);
    expect(applied.promoted).toBe(true);
    expect(applied.stale).toBe(false);
    expect(applied.transactionId).toMatch(/^txn-/);
    const newSource = sourceOf(projectId);
    expect(newSource).not.toBe(originalSource);
    expect(newSource).not.toContain('75.1');
    expect(newSource).toContain('\\textbf{70.0}');
    expect(newSource).toContain('\\underline{72.4}');
    expect(newSource).toContain('\\textbf{48.6}');
    expect(newSource).toContain('\\underline{42.8}');
    expect(newSource).toContain('\\textbf{28.4}');
    expect(newSource).toContain('\\underline{24.3}');
    const latest = readLatestResult(ts.dataDir, projectId);
    expect(latest?.jobId).toBe(applied.promotedJobId);
    expect(latest?.fingerprint).toBe(applied.fingerprint);
    expect(getPlan(ts.dataDir, projectId, p1.planId)?.status).toBe('applied');
    const again = await applyPlan(ts.dataDir, ts.service.compiler, p1.planId, { projectId, confirm: true });
    expect(again.ok).toBe(false);
    expect(again.error?.code).toBe('plan-already-applied');
    const undone = undoVisualTransaction(ts.dataDir, ts.service.compiler, projectId);
    expect(undone.ok).toBe(true);
    expect(undone.transactionId).toBe(applied.transactionId);
    expect(undone.fingerprint).toBe(originalFingerprint);
    expect(sourceOf(projectId)).toBe(originalSource);
    expect(getPlan(ts.dataDir, projectId, p1.planId)?.status).toBe('applied');
    expect(listPlans(ts.dataDir, projectId, { status: 'discarded', limit: 20 }).some((plan) => plan.planId === unconfirmedPlan!.planId)).toBe(true);
  }, 180_000);
});

/* ========================================================================== */
/* 7. Figure project (real TeX): figure properties, layout trial, geometry     */
/* ========================================================================== */

describe('Figure project: getFigureProperties, proposeFigureLayout trial, comparePdfGeometry, createLayoutIntent, apply/undo (real TeX)', () => {
  const projectId = 'ai-fig';
  let originalSource = '';
  let originalFingerprint = '';
  let baselineJobId = '';
  let figurePlan: AiEditPlan | null = null;

  beforeAll(async () => {
    importedProjects.push(projectId);
    await importFixture(projectId, [
      { source: 'visual/fig-single/main.tex', path: 'main.tex' },
      { source: 'assets/figure.png', path: 'figures/figure.png' },
    ], { trusted: true });
    const run = await compileProject(ts, projectId);
    expect(['success', 'warning']).toContain(run.result.status);
    expect(run.result.pdf?.hasSynctex).toBe(true);
    baselineJobId = run.result.jobId;
    originalSource = sourceOf(projectId);
    originalFingerprint = currentFingerprint(ts, projectId);
  }, 180_000);

  it('getFigureProperties and listPaperObjects expose source + mapped PDF geometry', async () => {
    const res = await callTool(projectId, 'getFigureProperties', { label: 'fig:single' });
    expect(res.ok, JSON.stringify(res.error)).toBe(true);
    const data = res.data as {
      mapped: boolean;
      mapAvailable: boolean;
      object: { objectId: string; type: string; label: string; envName: string; columns: string; placement: string; centering: boolean; widthExpression: { value: string } | null; image: { path: string } | null; caption: { plain: string; text: string } | null; file: string; startLine: number; capabilities: string[] };
      geometry: { mapped: boolean; page: number; rect: { x: number; y: number; width: number; height: number }; bodyRect: { width: number; height: number } | null; column: string; confidence: string; measured: { widthRatio?: number } } | null;
      bounds: { textLeft: number; textRight: number; textWidth: number; columns: number } | null;
      baseline: { available: boolean; jobId: string; stale: boolean };
      defaulted: boolean;
    };
    expect(data.mapped).toBe(true);
    expect(data.mapAvailable).toBe(true);
    expect(data.defaulted).toBe(false);
    expect(data.object.objectId).toBe('fig:label:fig:single');
    expect(data.object.type).toBe('figure');
    expect(data.object.label).toBe('fig:single');
    expect(data.object.placement).toBe('ht');
    expect(data.object.centering).toBe(true);
    expect(data.object.widthExpression?.value).toBe('0.42\\linewidth');
    expect(data.object.image?.path).toBe('figures/figure.png');
    expect(data.object.caption?.plain).toContain('SINGLE-FIGURE-CAPTION');
    expect(data.object.file).toBe('main.tex');
    expect(data.object.capabilities).toEqual(expect.arrayContaining(['move', 'placement', 'width', 'caption', 'centering', 'table-data'].filter((cap) => cap !== 'table-data')));
    expect(data.geometry?.mapped).toBe(true);
    expect(data.geometry?.page).toBeGreaterThanOrEqual(1);
    expect(data.geometry?.rect.width).toBeGreaterThan(300);
    expect(data.geometry?.bodyRect?.width).toBeGreaterThan(150);
    expect(data.geometry?.column).toBe('single');
    expect(['high', 'medium']).toContain(data.geometry?.confidence);
    expect(data.geometry?.measured.widthRatio).toBeGreaterThan(0.9);
    expect(data.bounds?.textWidth).toBeGreaterThan(450);
    expect(data.bounds?.columns).toBe(1);
    expect(data.baseline).toMatchObject({ available: true, jobId: baselineJobId, stale: false });

    // Default object selection (first mapped figure) when no ref is supplied.
    const defaulted = await callTool(projectId, 'getFigureProperties', {});
    expect(defaulted.ok, JSON.stringify(defaulted.error)).toBe(true);
    expect((defaulted.data as { defaulted: boolean; object: { objectId: string } }).defaulted).toBe(true);
    expect((defaulted.data as { object: { objectId: string } }).object.objectId).toBe('fig:label:fig:single');
    expect(defaulted.warnings?.join(' ')).toMatch(/default-object/);
    // objectId ref also works; unknown refs fail cleanly.
    const byId = await callTool(projectId, 'getFigureProperties', { objectId: 'fig:label:fig:single' });
    expect(byId.ok).toBe(true);
    const missing = await callTool(projectId, 'getFigureProperties', { label: 'fig:missing' });
    expectError(missing, 'object-not-found');

    const list = await callTool(projectId, 'listPaperObjects', { type: 'figure' });
    expect(list.ok).toBe(true);
    const ldata = list.data as { counts: { total: number; figures: number; mapped: number; unmapped: number }; objects: { objectId: string; mapped: boolean; page: number | null; rect: unknown }[]; baseline: { available: boolean } };
    expect(ldata.counts).toMatchObject({ total: 1, figures: 1, mapped: 1, unmapped: 0 });
    expect(ldata.baseline.available).toBe(true);
    expect(ldata.objects[0]).toMatchObject({ objectId: 'fig:label:fig:single', mapped: true });
    expect(ldata.objects[0].page).toBeGreaterThanOrEqual(1);
    expect(ldata.objects[0].rect).toBeTruthy();
  }, 60_000);

  it('proposeFigureLayout widens the image with a minimal source patch and a real trial; comparePdfGeometry reports the width delta', async () => {
    const res = await callTool(projectId, 'proposeFigureLayout', { label: 'fig:single', widthExpression: '0.65\\linewidth', target: { kind: 'keep' }, reason: 'Widen the teaser figure' }, { autoTrial: true });
    expect(res.ok, JSON.stringify(res.error)).toBe(true);
    const plan = res.plan as AiEditPlan;
    figurePlan = plan;
    expect(plan.kind).toBe('figure-layout');
    expect(plan.status).toBe('trial-ready');
    expect(plan.intent?.objectId).toBe('fig:label:fig:single');
    expect(plan.intent?.objectType).toBe('figure');
    expect(plan.intent?.baseJobId).toBe(baselineJobId);
    expect(plan.intent?.baseFingerprint).toBe(originalFingerprint);
    expect(plan.intent?.widthExpression).toBe('0.65\\linewidth');
    expect(plan.intent?.layout).toBe('preserve');
    expect(plan.intent?.target).toEqual({ kind: 'keep' });
    expect(plan.patches).toHaveLength(1);
    expect(plan.patches[0]).toMatchObject({ file: 'main.tex', originalText: 'width=0.42\\linewidth', newText: 'width=0.65\\linewidth', objectId: 'fig:label:fig:single' });
    patchInvariants(originalSource, plan.patches);
    expect(plan.candidateId).toMatch(/^cand-/);
    expect(plan.trial?.ok).toBe(true);
    expect(plan.validation?.status).not.toBe('compile-failed');
    expect(['satisfied', 'partial', 'unsatisfied', 'unverifiable']).toContain(plan.validation?.status);
    const data = res.data as { objectId: string; intentSummary: { widthLabel?: string; title: string }; geometryBefore: { mapped: boolean; bodyWidth?: number }; patches: unknown[]; needsTrial: boolean; validation: { status: string } | null; candidateId: string };
    expect(data.objectId).toBe('fig:label:fig:single');
    expect(data.intentSummary.widthLabel).toContain('0.65\\linewidth');
    expect(data.geometryBefore.mapped).toBe(true);
    expect(data.needsTrial).toBe(false);
    expect(data.validation?.status).not.toBe('compile-failed');
    expect(data.candidateId).toBe(plan.candidateId);
    expect(sourceOf(projectId)).toBe(originalSource);
    expect(fs.existsSync(candidateDir(projectId, plan.candidateId!))).toBe(true);
    // validateSourcePatch on the layout plan: dry-run only, no protection false positives.
    const validate = await callTool(projectId, 'validateSourcePatch', { planId: plan.planId });
    expect(validate.ok).toBe(true);
    const vd = validate.data as { valid: boolean; source: string; newFingerprint: string; protectedContentChecks: unknown[] };
    expect(vd.valid).toBe(true);
    expect(vd.source).toBe('plan');
    expect(vd.newFingerprint).not.toBe(originalFingerprint);
    expect(vd.protectedContentChecks).toEqual([]);

    // comparePdfGeometry: single object by id, by label, and all objects.
    const compare = await callTool(projectId, 'comparePdfGeometry', { planId: plan.planId, objectId: 'fig:label:fig:single' });
    expect(compare.ok, JSON.stringify(compare.error)).toBe(true);
    const cd = compare.data as {
      baselineJobId: string;
      candidateId: string;
      baseFingerprint: string;
      candidateFingerprint: string;
      tolerance: number;
      compared: {
        objectId: string;
        matched: boolean;
        matchedBy: string;
        mapped: { before: boolean; after: boolean };
        before: { page: number; bodyWidth: number; bodyHeight: number; widthRatio: number | null; column: string; rect: { x: number; y: number; width: number } } | null;
        after: { page: number; bodyWidth: number; bodyHeight: number; widthRatio: number | null; column: string; rect: { x: number; y: number; width: number } } | null;
        deltas: { page: number; rectX: number; rectY: number; rectWidth: number; width: number; widthRatio: number | null; columnChanged: boolean; pageChanged: boolean; moved: boolean; widthChanged: boolean } | null;
      }[];
      summary: { objectCount: number; matched: number; moved: number; widthChanged: number; columnChanged: number; pageCountBefore: number; pageCountAfter: number; pageDelta: number };
    };
    expect(cd.baselineJobId).toBe(baselineJobId);
    expect(cd.candidateId).toBe(plan.candidateId);
    expect(cd.baseFingerprint).toBe(originalFingerprint);
    expect(cd.candidateFingerprint).not.toBe(originalFingerprint);
    expect(cd.tolerance).toBe(0.75);
    expect(cd.summary.objectCount).toBe(1);
    expect(cd.summary.matched).toBe(1);
    expect(cd.summary.widthChanged).toBe(1);
    expect(cd.summary.pageDelta).toBe(0);
    const pair = cd.compared[0];
    expect(pair.matchedBy).toBe('objectId');
    expect(pair.before?.bodyWidth).toBeGreaterThan(150);
    expect(pair.after?.bodyWidth).toBeGreaterThan((pair.before?.bodyWidth ?? 0) + 70);
    expect(pair.deltas?.width).toBeGreaterThan(70);
    expect(pair.deltas?.page).toBe(0);
    expect(pair.deltas?.pageChanged).toBe(false);
    expect(pair.deltas?.columnChanged).toBe(false);
    expect(pair.deltas?.widthChanged).toBe(true);
    expect(typeof pair.deltas?.rectWidth).toBe('number');
    expect(pair.mapped).toEqual({ before: true, after: true });
    const byLabel = await callTool(projectId, 'comparePdfGeometry', { planId: plan.planId, label: 'fig:single' });
    expect(byLabel.ok, JSON.stringify(byLabel.error)).toBe(true);
    expect((byLabel.data as { compared: { objectId: string; deltas: { width: number } }[] }).compared[0].objectId).toBe('fig:label:fig:single');
    expect((byLabel.data as { compared: { deltas: { width: number } }[] }).compared[0].deltas.width).toBeGreaterThan(70);
    const all = await callTool(projectId, 'comparePdfGeometry', { planId: plan.planId });
    expect(all.ok).toBe(true);
    expect((all.data as { summary: { objectCount: number; matched: number } }).summary).toMatchObject({ objectCount: 1, matched: 1 });
    // Error paths.
    const wrongBase = await callTool(projectId, 'comparePdfGeometry', { planId: plan.planId, baseJobId: 'job-wrong-123456' });
    expectError(wrongBase, 'baseline-mismatch');
    const wrongObj = await callTool(projectId, 'comparePdfGeometry', { planId: plan.planId, objectId: 'fig:label:fig:nope' });
    expectError(wrongObj, 'object-not-found');
    const missingCandidate = await callTool(projectId, 'comparePdfGeometry', { candidateId: 'cand-doesnotexist' });
    expectError(missingCandidate, 'candidate-not-found');
    expect((missingCandidate.error?.status ?? 0)).toBe(404);

    // getLayoutValidation: plan readback + candidate recomputation.
    const validation = await callTool(projectId, 'getLayoutValidation', { planId: plan.planId });
    expect(validation.ok, JSON.stringify(validation.error)).toBe(true);
    const vdata = validation.data as {
      validation: { status: string; checks: { id: string; status: string }[]; before: { objectId: string; bodyWidth?: number } | null; after: { objectId: string; bodyWidth?: number } | null; pageCountBefore: number; pageCountAfter: number; baselineJobId: string };
      validationStatus: string;
      candidateId: string;
      stale: boolean;
      planStatus: string;
      applied: boolean;
    };
    expect(vdata.validation.baselineJobId).toBe(baselineJobId);
    expect(vdata.validationStatus).toBe(plan.validation?.status);
    expect(vdata.validation.baselineJobId).toBe(baselineJobId);
    expect(vdata.validation.checks.length).toBeGreaterThan(0);
    expect(vdata.validation.after?.bodyWidth).toBeGreaterThan((vdata.validation.before?.bodyWidth ?? 0) + 70);
    expect(vdata.validation.pageCountAfter).toBe(vdata.validation.pageCountBefore);
    expect(vdata.candidateId).toBe(plan.candidateId);
    expect(vdata.stale).toBe(false);
    expect(vdata.planStatus).toBe('trial-ready');
    expect(vdata.applied).toBe(false);
    const recomputed = await callTool(projectId, 'getLayoutValidation', { candidateId: plan.candidateId });
    expect(recomputed.ok, JSON.stringify(recomputed.error)).toBe(true);
    const rd = recomputed.data as { recomputed: boolean; baselineJobId: string; validation: { status: string; checks: unknown[] }; compileStatus: string; stale: boolean };
    expect(rd.recomputed).toBe(true);
    expect(rd.baselineJobId).toBe(baselineJobId);
    expect(['success', 'warning']).toContain(rd.compileStatus);
    expect(rd.stale).toBe(false);
    expect(rd.validation.checks.length).toBeGreaterThan(0);
    const badCandidate = await callTool(projectId, 'getLayoutValidation', { candidateId: 'not-a-candidate' });
    expectError(badCandidate, 'invalid-arguments');
    const missingVal = await callTool(projectId, 'getLayoutValidation', { planId: 'plan-doesnotexist-123456' });
    expectError(missingVal, 'plan-not-found');
  }, 180_000);

  it('applies the figure layout plan, promotes the wider-image PDF, and undo restores the original width', async () => {
    const plan = figurePlan!;
    const applied = await applyPlan(ts.dataDir, ts.service.compiler, plan.planId, { projectId, confirm: true });
    expect(applied.ok, JSON.stringify(applied.error)).toBe(true);
    expect(applied.promoted).toBe(true);
    expect(applied.stale).toBe(false);
    const newSource = sourceOf(projectId);
    expect(newSource).toContain('width=0.65\\linewidth');
    expect(newSource).not.toContain('width=0.42\\linewidth');
    // Everything else is untouched.
    expect(newSource.replace('width=0.65\\linewidth', 'width=0.42\\linewidth')).toBe(originalSource);
    const latest = readLatestResult(ts.dataDir, projectId);
    expect(latest?.jobId).toBe(applied.promotedJobId);
    expect(latest?.fingerprint).toBe(applied.fingerprint);
    expect(getPlan(ts.dataDir, projectId, plan.planId)?.status).toBe('applied');
    const undone = undoVisualTransaction(ts.dataDir, ts.service.compiler, projectId);
    expect(undone.ok).toBe(true);
    expect(undone.transactionId).toBe(applied.transactionId);
    expect(undone.fingerprint).toBe(originalFingerprint);
    expect(sourceOf(projectId)).toBe(originalSource);
    // Recompile the restored sources so later layout proposals have a fresh official baseline again.
    const recompiled = await compileProject(ts, projectId, { force: true });
    expect(['success', 'warning']).toContain(recompiled.result.status);
    baselineJobId = recompiled.result.jobId;
    expect(currentFingerprint(ts, projectId)).toBe(originalFingerprint);
  }, 120_000);

  it('createLayoutIntent validates/builds patches without a target and creates a trial plan when a target is supplied', async () => {
    // No target: validate-only result (intent + patches, no plan, no trial).
    const validateOnly = await callTool(projectId, 'createLayoutIntent', { objectId: 'fig:label:fig:single', widthExpression: '0.55\\linewidth' });
    expect(validateOnly.ok, JSON.stringify(validateOnly.error)).toBe(true);
    expect(validateOnly.plan ?? null).toBeNull();
    const vod = validateOnly.data as { validationOnly: boolean; planCreated: boolean; noop: boolean; patches: { originalText: string; newText: string }[]; intent: { objectId: string; widthExpression: string; baseJobId: string; baseFingerprint: string; target: { kind: string } }; intentSummary: { widthLabel?: string } };
    expect(vod.validationOnly).toBe(true);
    expect(vod.planCreated).toBe(false);
    expect(vod.noop).toBe(false);
    expect(vod.patches).toHaveLength(1);
    expect(vod.patches[0]).toMatchObject({ originalText: 'width=0.42\\linewidth', newText: 'width=0.55\\linewidth' });
    expect(vod.intent.objectId).toBe('fig:label:fig:single');
    expect(vod.intent.widthExpression).toBe('0.55\\linewidth');
    expect(vod.intent.baseJobId).toBe(baselineJobId);
    expect(vod.intent.baseFingerprint).toBe(originalFingerprint);
    expect(vod.intent.target).toEqual({ kind: 'keep' });
    expect(vod.intentSummary.widthLabel).toContain('0.55\\linewidth');
    expect(validateOnly.warnings?.join(' ')).toMatch(/validation-only/);

    // A target supplied -> plan + trial (the stored proposal can be re-run later).
    const withTarget = await callTool(projectId, 'createLayoutIntent', { label: 'fig:single', target: { kind: 'keep' }, widthExpression: '0.5\\linewidth', autoTrial: true }, { autoTrial: true });
    expect(withTarget.ok, JSON.stringify(withTarget.error)).toBe(true);
    const plan = withTarget.plan as AiEditPlan;
    expect(plan.kind).toBe('figure-layout');
    expect(plan.status).toBe('trial-ready');
    expect(plan.proposalTool).toBe('createLayoutIntent');
    expect(plan.candidateId).toMatch(/^cand-/);
    expect(plan.trial?.ok).toBe(true);
    expect(plan.patches[0]).toMatchObject({ originalText: 'width=0.42\\linewidth', newText: 'width=0.5\\linewidth' });
    expect((withTarget.data as { validationOnly: boolean; planCreated: boolean }).planCreated).toBe(true);
    const discarded = await discardPlan(ts.dataDir, plan.planId, { projectId, removeCandidate: true });
    expect(discarded.ok).toBe(true);
    expect(discarded.candidateRemoved).toBe(true);
    expect(fs.existsSync(candidateDir(projectId, plan.candidateId!))).toBe(false);

    // 'intent' object form is accepted (top-level fields win).
    const intentForm = await callTool(projectId, 'createLayoutIntent', {
      intent: { objectId: 'fig:label:fig:single', widthExpression: '0.48\\linewidth', reason: 'intent object form' },
    });
    expect(intentForm.ok, JSON.stringify(intentForm.error)).toBe(true);
    const ifd = intentForm.data as { intent: { widthExpression: string; reason: string }; patches: { newText: string }[]; validationOnly: boolean };
    expect(ifd.validationOnly).toBe(true);
    expect(ifd.intent.widthExpression).toBe('0.48\\linewidth');
    expect(ifd.intent.reason).toBe('intent object form');
    expect(ifd.patches[0].newText).toBe('width=0.48\\linewidth');

    // No-op intent: patches empty, no plan even with a target.
    const noop = await callTool(projectId, 'createLayoutIntent', { label: 'fig:single', target: { kind: 'keep' }, widthExpression: '0.42\\linewidth' });
    expect(noop.ok, JSON.stringify(noop.error)).toBe(true);
    expect(noop.plan ?? null).toBeNull();
    expect((noop.data as { noop: boolean; patches: unknown[] }).noop).toBe(true);
    expect((noop.data as { patches: unknown[] }).patches).toEqual([]);
    expect(noop.warnings?.join(' ')).toMatch(/no-changes/);
  }, 180_000);

  it('rejects layout violations, no-op proposals, wrong object types and explicit trial errors', async () => {
    // Invalid anchor -> layout violation.
    const badAnchor = await callTool(projectId, 'proposeFigureLayout', {
      label: 'fig:single',
      target: { kind: 'paragraph', anchor: { kind: 'paragraph', id: 'para:main.tex#999', file: 'main.tex', line: 1, position: 'after' } },
    });
    expectError(badAnchor, 'layout-violation');
    expect((badAnchor.error?.details as { violations?: string[] })?.violations?.length).toBeGreaterThan(0);
    // Forbidden placement token.
    const badPlacement = await callTool(projectId, 'proposeFigureLayout', { label: 'fig:single', placement: 'H' });
    expectError(badPlacement, 'layout-violation');
    // Invalid width expression.
    const badWidth = await callTool(projectId, 'proposeFigureLayout', { label: 'fig:single', widthExpression: '0.5\\linewidth]' });
    expectError(badWidth, 'layout-violation');
    // No-op width.
    const noChanges = await callTool(projectId, 'proposeFigureLayout', { label: 'fig:single', widthExpression: '0.42\\linewidth' });
    expectError(noChanges, 'no-changes');
    // Wrong object type / missing object.
    const wrongType = await callTool(projectId, 'proposeTableLayout', { label: 'fig:single' });
    expectError(wrongType, 'wrong-object-type');
    const missing = await callTool(projectId, 'proposeFigureLayout', { label: 'fig:missing' });
    expectError(missing, 'object-not-found');
    // Omitted object defaults to the first mapped figure.
    const defaulted = await callTool(projectId, 'proposeFigureLayout', { widthExpression: '0.52\\linewidth' }, { autoTrial: false });
    expect(defaulted.ok, JSON.stringify(defaulted.error)).toBe(true);
    const defaultPlan = defaulted.plan as AiEditPlan;
    expect(defaultPlan.status).toBe('draft');
    expect(defaultPlan.trial ?? null).toBeNull();
    expect((defaulted.data as { defaultedObject: boolean; objectId: string }).defaultedObject).toBe(true);
    expect((defaulted.data as { objectId: string }).objectId).toBe('fig:label:fig:single');
    await discardPlan(ts.dataDir, defaultPlan.planId, { projectId });

    // Explicit trialCompile: patches + intent + base fingerprint, without a plan.
    const plan = figurePlan!;
    const explicitIntent = { ...(plan.intent as NonNullable<AiEditPlan['intent']>), baseJobId: baselineJobId, baseFingerprint: originalFingerprint };
    const explicit = await callTool(projectId, 'trialCompile', {
      patches: plan.patches,
      intent: explicitIntent,
      baseFingerprint: originalFingerprint,
      baseJobId: baselineJobId,
      label: 'explicit figure trial',
    });
    expect(explicit.ok, JSON.stringify(explicit.error)).toBe(true);
    const ed = explicit.data as { planId: string | null; candidateId: string; compileFailed: boolean; status: string; trialOk: boolean; validationStatus: string; needsTrial: boolean };
    expect(ed.planId).toBeNull();
    expect(ed.compileFailed).toBe(false);
    expect(ed.trialOk).toBe(true);
    expect(ed.status).toBe('trial-ready');
    expect(ed.needsTrial).toBe(false);
    expect(ed.candidateId).toMatch(/^cand-/);
    expect(explicit.plan ?? null).toBeNull();
    expect(explicit.trial?.ok).toBe(true);
    expect(explicit.trial?.validation.status).not.toBe('compile-failed');
    // comparePdfGeometry with an explicit candidateId + baseJobId.
    const compareExplicit = await callTool(projectId, 'comparePdfGeometry', { candidateId: ed.candidateId, baseJobId: baselineJobId, objectId: 'fig:label:fig:single' });
    expect(compareExplicit.ok, JSON.stringify(compareExplicit.error)).toBe(true);
    expect((compareExplicit.data as { compared: { deltas: { width: number } }[] }).compared[0].deltas.width).toBeGreaterThan(70);
    // Cleanup the explicit candidate directory (no plan owns it).
    fs.rmSync(candidateDir(projectId, ed.candidateId), { recursive: true, force: true });

    // Explicit trial error paths.
    const staleExplicit = await callTool(projectId, 'trialCompile', { patches: plan.patches, intent: explicitIntent, baseFingerprint: 'not-the-current-fingerprint' });
    expectError(staleExplicit, 'stale-base');
    const emptyExplicit = await callTool(projectId, 'trialCompile', {});
    expectError(emptyExplicit, 'empty-patches');
    const tablePlanWithoutCandidate = await callTool(projectId, 'comparePdfGeometry', { planId: 'plan-doesnotexist-123456' });
    expectError(tablePlanWithoutCandidate, 'plan-not-found');
    // Explicit textEdit that disagrees with its patch is rejected.
    const labelRange = findRange(originalSource, '\\label{fig:single}');
    const labelPatch = { file: 'main.tex', start: labelRange.start, end: labelRange.end, originalText: labelRange.originalText, newText: '\\label{fig:changed}', reason: 'label edit' };
    const mismatch = await callTool(projectId, 'trialCompile', {
      patches: [{ file: 'main.tex', start: 0, end: 0, originalText: '', newText: '% comment\n', reason: 'insert' }],
      textEdit: { kind: 'selection', file: 'main.tex', start: labelRange.start, end: labelRange.end, originalText: labelRange.originalText, newText: '\\label{fig:changed}' },
    });
    expectError(mismatch, 'invalid-arguments');
    // Explicit textEdit matching a patch is protection-checked.
    const protectedExplicit = await callTool(projectId, 'trialCompile', {
      patches: [labelPatch],
      textEdit: { kind: 'compile-fix', file: 'main.tex', start: labelRange.start, end: labelRange.end, originalText: labelRange.originalText, newText: '\\label{fig:changed}', action: 'compile-fix' },
    });
    expectError(protectedExplicit, 'protected-content-violation');
    expect(protectedExplicit.error?.status).toBe(422);
    const candidatesRoot = path.join(ts.dataDir, 'visual', 'candidates', projectId);
    expect(fs.existsSync(candidatesRoot) ? fs.readdirSync(candidatesRoot) : []).toEqual([]);
  }, 180_000);
});

/* ========================================================================== */
/* 8. Compile-fix project (real TeX): warning fix trial, stale/no-baseline     */
/* ========================================================================== */

describe('Compile-fix workflows: diagnostic-driven fix with trial, and stale/no-baseline draft behaviour (real TeX)', () => {
  const projectId = 'ai-compilefix';
  const staleProject = 'ai-compilefix-stale';
  const noBuildProject = 'ai-compilefix-nobuild';
  let originalSource = '';
  let originalFingerprint = '';
  let warningDiagnostics: { message: string; file?: string; line?: number; raw?: string; severity?: string; category?: string }[] = [];

  beforeAll(async () => {
    importedProjects.push(projectId, staleProject, noBuildProject);
    await svc.importFiles(ts, projectId, [{ path: 'main.tex', text: WARNING_FIX_TEX }]);
    await svc.setProjectTrust(ts, projectId, 'trusted', 'created');
    const run = await compileProject(ts, projectId);
    expect(['success', 'warning']).toContain(run.result.status);
    expect(run.result.pdf).toBeTruthy();
    originalSource = sourceOf(projectId);
    originalFingerprint = currentFingerprint(ts, projectId);
    const diag = await callTool(projectId, 'getCompileDiagnostics', {});
    warningDiagnostics = ((diag.data as { diagnostics: typeof warningDiagnostics }).diagnostics ?? []);

    // Stale-baseline project: successful baseline first, then a broken source attempt.
    await svc.importFiles(ts, staleProject, [{ path: 'main.tex', text: STALE_FIX_BASELINE_TEX }]);
    await svc.setProjectTrust(ts, staleProject, 'trusted', 'created');
    const base = await compileProject(ts, staleProject);
    expect(['success', 'warning']).toContain(base.result.status);
    writeSource(staleProject, STALE_FIX_BROKEN_TEX);
    const broken = await compileProject(ts, staleProject, { force: true });
    expect(broken.result.status).toBe('error');
    expect(broken.result.pdf).toBeNull();

    // Never-built project: broken source only.
    await svc.importFiles(ts, noBuildProject, [{ path: 'main.tex', text: STALE_FIX_BROKEN_TEX }]);
    await svc.setProjectTrust(ts, noBuildProject, 'trusted', 'created');
  }, 240_000);

  it('getCompileDiagnostics exposes warning-level diagnostics and proposeCompileFix rejects missing suggestions and protection violations', async () => {
    const diag = await callTool(projectId, 'getCompileDiagnostics', {});
    expect(diag.ok, JSON.stringify(diag.error)).toBe(true);
    const ddata = diag.data as { available: boolean; stale: boolean; source: string; primary: { status: string; warnings: number; errors: number; jobId: string }; diagnostics: { severity: string; message: string; category: string }[]; official: { jobId: string } | null; log: { excerpt: string } | null };
    expect(ddata.available).toBe(true);
    expect(ddata.stale).toBe(false);
    expect(ddata.source).toBe('official');
    expect(ddata.primary.errors).toBe(0);
    expect(ddata.primary.warnings).toBeGreaterThanOrEqual(1);
    expect(ddata.diagnostics.length).toBeGreaterThanOrEqual(1);
    expect(ddata.diagnostics.some((item) => /undefined|reference/i.test(item.message))).toBe(true);
    expect(ddata.log?.excerpt).toMatch(/Output written|This is pdfTeX|Transcript written/);

    // suggestedText is required for a compile fix.
    const noSuggestion = await callTool(projectId, 'proposeCompileFix', { diagnostic: warningDiagnostics[0] ?? { message: 'undefined reference' }, file: 'main.tex', line: 5 });
    expectError(noSuggestion, 'suggested-text-required');
    expect((noSuggestion.error?.details as { diagnostic?: unknown })?.diagnostic).toBeTruthy();
    expect(noSuggestion.plan ?? null).toBeNull();

    // Changing a protected \ref target is rejected before any plan is created.
    const lines = originalSource.split('\n');
    const targetLine = lines.findIndex((line) => line.includes('\\ref{sec:missing}')) + 1;
    expect(targetLine).toBeGreaterThan(0);
    const lineText = lines[targetLine - 1];
    const before = listPlans(ts.dataDir, projectId, { limit: 50 }).length;
    const violation = await callTool(projectId, 'proposeCompileFix', {
      diagnostic: warningDiagnostics[0] ?? { message: 'undefined reference' },
      file: 'main.tex',
      line: targetLine,
      suggestedText: lineText.replace('\\ref{sec:missing}', '\\ref{sec:intro}'),
    }, { autoTrial: true });
    expect(violation.ok).toBe(false);
    expect(violation.error?.code).toBe('protected-content-violation');
    expect(violation.error?.status).toBe(422);
    expect((violation.error?.details as { protectedContentCheck?: ProtectedContentCheck })?.protectedContentCheck?.ok).toBe(false);
    expect(listPlans(ts.dataDir, projectId, { limit: 50 }).length).toBe(before);
    expect(fs.existsSync(path.join(ts.dataDir, 'visual', 'candidates', projectId))).toBe(false);

    // No diagnostic at all on a project with no compile and no target -> no-diagnostic.
    const noDiag = await callTool(noBuildProject, 'proposeCompileFix', { suggestedText: 'anything' });
    expectError(noDiag, 'no-diagnostic');
  }, 60_000);

  it('proposeCompileFix adds the missing \\label via a minimal line patch and the real trial resolves the undefined reference', async () => {
    const lines = originalSource.split('\n');
    const targetLine = lines.findIndex((line) => line.includes('\\ref{sec:missing}')) + 1;
    const lineText = lines[targetLine - 1];
    const fixedLine = lineText + ' \\label{sec:missing}';
    const res = await callTool(projectId, 'proposeCompileFix', {
      diagnostic: warningDiagnostics[0] ?? { message: 'undefined reference' },
      suggestedText: fixedLine,
      action: 'compile-fix',
    }, { autoTrial: true });
    expect(res.ok, JSON.stringify(res.error)).toBe(true);
    const plan = res.plan as AiEditPlan;
    expect(plan.kind).toBe('compile-fix');
    expect(plan.status).toBe('trial-ready');
    expect(plan.candidateId).toMatch(/^cand-/);
    expect(plan.candidatePdfUrl).toMatch(/^\/api\/visual\/candidates\//);
    expect(plan.patches).toHaveLength(1);
    const lineStart = originalSource.split('\n').slice(0, targetLine - 1).reduce((sum, line) => sum + line.length + 1, 0);
    expect(plan.patches[0]).toMatchObject({ file: 'main.tex', start: lineStart, end: lineStart + lineText.length, originalText: lineText, newText: fixedLine });
    expect(plan.textEdit).toMatchObject({ kind: 'compile-fix', file: 'main.tex', start: lineStart, end: lineStart + lineText.length, originalText: lineText, newText: fixedLine, action: 'compile-fix' });
    expect(plan.protectedContentCheck?.ok).toBe(true);
    expect(plan.trial?.ok).toBe(true);
    expect(plan.trial?.textEdit?.kind).toBe('compile-fix');
    expect(plan.validation?.status).not.toBe('compile-failed');
    expect(plan.validation?.newUndefinedRefs).toEqual([]);
    expect(['satisfied', 'partial', 'unsatisfied', 'unverifiable']).toContain(plan.validation?.status);
    const data = res.data as { diagnostic: { message: string; file?: string; line?: number } | null; file: string; line: number | null; start: number; end: number; protectedContentCheck: { ok: boolean }; needsTrial: boolean; trialSkippedReason: string | null };
    expect(data.file).toBe('main.tex');
    expect(data.line).toBe(targetLine);
    expect(data.start).toBe(lineStart);
    expect(data.end).toBe(lineStart + lineText.length);
    expect(data.protectedContentCheck.ok).toBe(true);
    expect(data.trialSkippedReason).toBeNull();
    expect(data.needsTrial).toBe(false);
    expect(sourceOf(projectId)).toBe(originalSource);
    patchInvariants(originalSource, plan.patches);

    // Dry-run validation of the compile-fix plan re-runs protection with the compile-fix policy.
    const validate = await callTool(projectId, 'validateSourcePatch', { planId: plan.planId });
    expect(validate.ok).toBe(true);
    const vd = validate.data as { valid: boolean; protectedContentChecks: { ok: boolean }[]; newFingerprint: string };
    expect(vd.valid).toBe(true);
    expect(vd.protectedContentChecks).toHaveLength(1);
    expect(vd.protectedContentChecks[0].ok).toBe(true);
    expect(vd.newFingerprint).not.toBe(originalFingerprint);

    // A paragraph-targeted compile fix (draft, no trial) uses the POM paragraph range.
    const paper = paperFor(ts, projectId);
    const para = paper.paragraphs.find((item) => originalSource.slice(item.range.start, item.range.end).includes('\\ref{sec:missing}'));
    expect(para).toBeTruthy();
    const paraText = originalSource.slice(para!.range.start, para!.range.end);
    const paraFix = await callTool(projectId, 'proposeCompileFix', { paragraphId: para!.id, suggestedText: paraText + '\n\\label{sec:missing}' }, { autoTrial: false });
    expect(paraFix.ok, JSON.stringify(paraFix.error)).toBe(true);
    const paraPlan = paraFix.plan as AiEditPlan;
    expect(paraPlan.status).toBe('draft');
    expect(paraPlan.patches[0]).toMatchObject({ file: 'main.tex', start: para!.range.start, end: para!.range.end, originalText: paraText });
    expect(paraPlan.textEdit?.kind).toBe('compile-fix');
    expect(paraPlan.textEdit?.objectId).toBe(para!.id);
    await discardPlan(ts.dataDir, paraPlan.planId, { projectId });

    // Apply the fixed plan: the promoted PDF corresponds to the fixed source; undo restores the warning source.
    const applied = await applyPlan(ts.dataDir, ts.service.compiler, plan.planId, { projectId, confirm: true });
    expect(applied.ok, JSON.stringify(applied.error)).toBe(true);
    expect(applied.promoted).toBe(true);
    expect(sourceOf(projectId)).toContain('\\label{sec:missing}');
    expect(sourceOf(projectId)).toBe(originalSource.replace(lineText, fixedLine));
    expect(getPlan(ts.dataDir, projectId, plan.planId)?.status).toBe('applied');
    const undone = undoVisualTransaction(ts.dataDir, ts.service.compiler, projectId);
    expect(undone.ok).toBe(true);
    expect(undone.fingerprint).toBe(originalFingerprint);
    expect(sourceOf(projectId)).toBe(originalSource);
  }, 240_000);

  it('broken current source: diagnostics come from the failed attempt, compile-fix trial runs without a fresh baseline, and stale/no-baseline paths stay honest and confirm-gated', async () => {
    const diag = await callTool(staleProject, 'getCompileDiagnostics', {});
    expect(diag.ok, JSON.stringify(diag.error)).toBe(true);
    const ddata = diag.data as {
      available: boolean;
      stale: boolean;
      source: string;
      primary: { jobId: string; status: string };
      official: { jobId: string; status: string } | null;
      attempt: { jobId: string; status: string; failed: boolean } | null;
      attemptFailed: boolean;
      diagnostics: { message: string; severity: string; file?: string; line?: number }[];
      log: { excerpt: string } | null;
    };
    expect(ddata.available).toBe(true);
    expect(ddata.stale).toBe(true);
    expect(ddata.source).toBe('attempt');
    expect(ddata.attemptFailed).toBe(true);
    expect(ddata.primary.status).toBe('error');
    expect(ddata.official?.status).toMatch(/success|warning/);
    expect(ddata.attempt?.jobId).not.toBe(ddata.official?.jobId);
    expect(ddata.diagnostics.some((item) => item.severity === 'error')).toBe(true);
    expect(ddata.log?.excerpt).toMatch(/^!|Error|Undefined|Missing|Emergency/i);

    const brokenSource = sourceOf(staleProject);
    const lines = brokenSource.split('\n');
    const targetLine = lines.findIndex((line) => line.includes('\\textbf{unfinished')) + 1;
    expect(targetLine).toBeGreaterThan(0);
    const brokenLine = lines[targetLine - 1];
    const fixedLine = brokenLine + '}';
    const res = await callTool(staleProject, 'proposeCompileFix', {
      diagnostic: { message: ddata.diagnostics[0]?.message ?? 'unbalanced brace', file: 'main.tex', line: targetLine },
      suggestedText: fixedLine,
      action: 'compile-fix',
    }, { autoTrial: true });
    expect(res.ok, JSON.stringify(res.error)).toBe(true);
    const plan = res.plan as AiEditPlan;
    expect(plan.kind).toBe('compile-fix');
    // V0.4: compile-fix trials run even when the current build is stale/failed,
    // so the fix is validated by a real isolated compile before any apply.
    expect(plan.status).toBe('trial-ready');
    expect(plan.patches).toHaveLength(1);
    expect(plan.patches[0]).toMatchObject({ file: 'main.tex', originalText: brokenLine, newText: fixedLine });
    expect(plan.textEdit?.kind).toBe('compile-fix');
    expect(plan.protectedContentCheck?.ok).toBe(true);
    expect(plan.trial?.ok).toBe(true);
    expect(plan.candidateId).toMatch(/^cand-/);
    expect(plan.candidatePdfUrl).toMatch(/^\/api\/visual\/candidates\//);
    expect(plan.validation?.status).not.toBe('compile-failed');
    expect(['satisfied', 'partial']).toContain(plan.validation?.status);
    expect(res.trial?.ok).toBe(true);
    expect(res.warnings?.join(' ')).not.toMatch(/stale-base:/);
    expect(fs.existsSync(path.join(ts.dataDir, 'visual', 'candidates', staleProject))).toBe(true);
    expect(sourceOf(staleProject)).toBe(brokenSource);
    // Applying still requires explicit confirmation; then the fix is promoted and undo restores the broken source.
    const noConfirm = await applyPlan(ts.dataDir, ts.service.compiler, plan.planId, { projectId: staleProject, confirm: false });
    expect(noConfirm.ok).toBe(false);
    expect(noConfirm.error?.code).toBe('confirmation-required');
    expect(sourceOf(staleProject)).toBe(brokenSource);
    const apply = await applyPlan(ts.dataDir, ts.service.compiler, plan.planId, { projectId: staleProject, confirm: true });
    expect(apply.ok, JSON.stringify(apply.error)).toBe(true);
    expect(apply.promoted).toBe(true);
    expect(sourceOf(staleProject)).toBe(brokenSource.replace(brokenLine, fixedLine));
    const undone = undoVisualTransaction(ts.dataDir, ts.service.compiler, staleProject);
    expect(undone.ok).toBe(true);
    expect(sourceOf(staleProject)).toBe(brokenSource);

    // Never-built project: no baseline at all; the compile-fix trial still runs and
    // reports baseline-dependent checks honestly (page-count warn -> partial), then
    // the user can confirm-apply and undo.
    const noBuild = await callTool(noBuildProject, 'proposeCompileFix', { file: 'main.tex', line: targetLine, suggestedText: fixedLine }, { autoTrial: true });
    expect(noBuild.ok, JSON.stringify(noBuild.error)).toBe(true);
    const nbPlan = noBuild.plan as AiEditPlan;
    expect(nbPlan.kind).toBe('compile-fix');
    expect(nbPlan.status).toBe('trial-ready');
    expect(nbPlan.patches).toHaveLength(1);
    expect(nbPlan.trial?.ok).toBe(true);
    expect(nbPlan.candidateId).toMatch(/^cand-/);
    expect(nbPlan.validation?.status).not.toBe('compile-failed');
    expect(['partial', 'satisfied']).toContain(nbPlan.validation?.status);
    const nbData = noBuild.data as { needsTrial: boolean; trialSkippedReason: string | null; untrusted: boolean };
    expect(nbData.needsTrial).toBe(false);
    expect(nbData.trialSkippedReason ?? null).toBeNull();
    expect(sourceOf(noBuildProject)).toBe(brokenSource);
    const nbApply = await applyPlan(ts.dataDir, ts.service.compiler, nbPlan.planId, { projectId: noBuildProject, confirm: true });
    expect(nbApply.ok, JSON.stringify(nbApply.error)).toBe(true);
    expect(nbApply.promoted).toBe(true);
    expect(sourceOf(noBuildProject)).toBe(brokenSource.replace(brokenLine, fixedLine));
    const nbUndone = undoVisualTransaction(ts.dataDir, ts.service.compiler, noBuildProject);
    expect(nbUndone.ok).toBe(true);
    expect(sourceOf(noBuildProject)).toBe(brokenSource);
  }, 180_000);
});


