import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as svc from './helpers/localService';
import * as vis from './helpers/visualLayout';
import type {
  AiConfigState,
  AiEditPlan,
  BilingualDraft,
  ModelConfig,
  WritingResult,
} from '../shared/aiContracts';

const AI_FIXTURES = path.resolve(__dirname, 'fixtures', 'ai');
const WRITING_MAIN = fs.readFileSync(path.join(AI_FIXTURES, 'writing-paper', 'main.tex'), 'utf8');

function testConfig(state: AiConfigState): ModelConfig {
  const preset = state.providers.find((p) => p.id === 'eastex-test');
  const now = new Date().toISOString();
  return {
    id: 'eastex-test',
    name: 'EasyTex 测试模型（模拟）',
    provider: 'eastex-test',
    endpoint: preset?.defaultEndpoint ?? 'eastex-test://local',
    model: 'eastex-test',
    temperature: 0.2,
    maxTokens: 2048,
    contextWindow: 128000,
    timeoutMs: 30000,
    stream: true,
    isLocal: true,
    enabled: true,
    createdAt: now,
    updatedAt: now,
  };
}

describe('V0.4 AI writing + bilingual drafts API (test provider, real TeX trial/apply)', () => {
  let ts: svc.TestService;
  const projectId = 'ai-writing-api';
  const target = 'We study the Semantic Anchor Bank (SAB) and the Anchor Refinement Module (ARM) under a fixed budget. Prior work \\cite{smith2024ovs} relies on prompt learning; our approach instead refines anchors with bidirectional updates.';
  let start = 0;
  let end = 0;

  beforeAll(async () => {
    ts = await svc.startTestService({});
    const state = (await svc.apiJson<AiConfigState>(ts, '/api/ai/config')).body;
    await svc.apiJson(ts, '/api/ai/config', { method: 'PUT', body: { configs: [testConfig(state)], activeConfigId: 'eastex-test' } });
    await svc.importFiles(ts, projectId, [{ path: 'main.tex', text: WRITING_MAIN }]);
    await svc.setProjectTrust(ts, projectId, 'trusted');
    const compiled = await svc.compile(ts, { projectId, mainFile: 'main.tex', engine: 'pdflatex', synctex: true });
    expect(compiled.result.errors).toBe(0);
    start = WRITING_MAIN.indexOf(target);
    expect(start).toBeGreaterThan(0);
    end = start + target.length;
  }, 180_000);

  afterAll(async () => {
    await svc.closeTestService(ts);
  });

  it('zh-to-en: generates a protected candidate, creates a trial-verified plan and applies only after confirmation', async () => {
    const res = await svc.apiJson<WritingResult>(ts, '/api/ai/writing', {
      method: 'POST',
      body: {
        projectId,
        action: 'zh-to-en',
        mode: 'zh-to-en',
        file: 'main.tex',
        start,
        end,
        text: target,
        instruction: '把这段中文草稿改写成学术英文，保持引用与术语一致。',
        chineseDraft: '我们研究语义锚点库和锚点细化模块，在固定预算下与已有提示学习方法进行对比。',
        createPlan: true,
        autoTrial: true,
        locale: 'zh',
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const r = res.body;
    expect(r.ok, JSON.stringify({ warnings: r.warnings, error: (r as { error?: unknown }).error, check: r.protectedContentCheck?.summary })).toBe(true);
    expect(r.protectedContentCheck.ok).toBe(true);
    expect(r.textEdit).toBeTruthy();
    expect(r.textEdit!.file).toBe('main.tex');
    expect(r.textEdit!.start).toBe(start);
    expect(r.textEdit!.end).toBe(end);
    expect(r.textEdit!.originalText).toBe(target);
    expect(r.textEdit!.newText).toBe(r.suggestedText);
    expect(r.suggestedText).not.toBe(target);
    expect(r.patches?.length).toBe(1);
    // Protected content is preserved in the restored suggestion.
    expect(r.suggestedText).toContain('\\cite{smith2024ovs}');
    expect(r.suggestedText).not.toContain('⟦E');
    expect(r.plan).toBeTruthy();
    const plan = r.plan as AiEditPlan;
    expect(plan.kind).toBe('text');
    expect(plan.status).not.toBe('trial-failed');
    expect(plan.protectedContentCheck?.ok).toBe(true);
    expect(r.trial).toBeTruthy();
    expect(['satisfied', 'partial']).toContain(r.trial!.validation.status);
    const checks = Object.fromEntries(r.trial!.validation.checks.map((c) => [c.id, c]));
    expect(checks['protected-content']?.status).toBe('pass');
    expect(checks['text-target']?.status).toBe('pass');
    expect(checks['no-compile-errors']?.status).toBe('pass');
    expect(r.model.isTest).toBe(true);
    expect(r.model.simulated).toBe(true);
    // Source untouched before apply.
    expect(await svc.readProjectText(ts, projectId, 'main.tex')).toBe(WRITING_MAIN);

    const noConfirm = await svc.apiJson<{ error?: { code: string } }>(ts, '/api/ai/plans/' + plan.planId + '/apply', { method: 'POST', body: { projectId, confirm: false } });
    expect(noConfirm.status).toBe(400);
    expect(await svc.readProjectText(ts, projectId, 'main.tex')).toBe(WRITING_MAIN);

    const applied = await svc.apiJson<{ ok: boolean; promoted?: boolean; transactionId?: string; latest?: { result?: { status: string } } }>(ts, '/api/ai/plans/' + plan.planId + '/apply', {
      method: 'POST',
      body: { projectId, confirm: true },
    });
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(applied.body.ok).toBe(true);
    const after = await svc.readProjectText(ts, projectId, 'main.tex');
    expect(after).not.toBe(WRITING_MAIN);
    expect(after).toContain(r.suggestedText);
    // Everything outside the target range is unchanged.
    expect(after.slice(0, start)).toBe(WRITING_MAIN.slice(0, start));
    expect(after.slice(start + r.suggestedText.length)).toBe(WRITING_MAIN.slice(end));
    // Real compile after apply is at least warning-free of errors (latest promoted build).
    const latest = await vis.getLatest(ts, projectId);
    expect(latest.available).toBe(true);
    expect(latest.result?.errors).toBe(0);

    // Undo restores the original source.
    const undone = await vis.undoVisual(ts, projectId, 'main.tex');
    expect(undone.status).toBe(200);
    expect(await svc.readProjectText(ts, projectId, 'main.tex')).toBe(WRITING_MAIN);
  }, 180_000);

  it('rejects a candidate that modifies protected numbers/content and creates no plan', async () => {
    const res = await svc.apiJson<WritingResult>(ts, '/api/ai/writing', {
      method: 'POST',
      body: {
        projectId,
        action: 'polish',
        mode: 'en-polish',
        file: 'main.tex',
        start,
        end,
        text: target,
        instruction: '请润色这段英文。[eastex-test:writing-violation]',
        createPlan: true,
        autoTrial: true,
        locale: 'zh',
      },
    });
    expect(res.status).toBe(200);
    const r = res.body;
    expect(r.protectedContentCheck.ok).toBe(false);
    expect(r.protectedContentCheck.violations.length).toBeGreaterThan(0);
    expect(r.ok).toBe(false);
    expect(r.plan ?? null).toBeNull();
    expect(r.patches ?? []).toEqual([]);
    expect(r.warnings.some((w) => /保护|protected/i.test(w))).toBe(true);
    expect(r.trial ?? null).toBeNull();
    // Source untouched.
    expect(await svc.readProjectText(ts, projectId, 'main.tex')).toBe(WRITING_MAIN);
    // The candidate is still returned for review (not empty).
    expect(r.suggestedText.length).toBeGreaterThan(0);
  }, 120_000);

  it('realtime translation returns a candidate without creating a plan or patches', async () => {
    const res = await svc.apiJson<WritingResult>(ts, '/api/ai/writing', {
      method: 'POST',
      body: {
        projectId,
        action: 'translate',
        mode: 'realtime',
        realtime: true,
        file: 'main.tex',
        start,
        end,
        text: target,
        instruction: '实时翻译候选，不覆盖原文',
        createPlan: false,
        autoTrial: false,
        locale: 'zh',
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const r = res.body;
    expect(r.mode).toBe('realtime');
    expect(r.protectedContentCheck.ok).toBe(true);
    expect(r.plan ?? null).toBeNull();
    expect(r.patches ?? []).toEqual([]);
    expect(r.trial ?? null).toBeNull();
    expect(r.suggestedText.length).toBeGreaterThan(0);
    // Source never modified by realtime candidates.
    expect(await svc.readProjectText(ts, projectId, 'main.tex')).toBe(WRITING_MAIN);
  }, 120_000);

  it('persists bilingual drafts across requests, supports updating candidate/status, staleness data and deletion (project-isolated)', async () => {
    const html = { start, end };
    const save1 = await svc.apiJson<{ draft: BilingualDraft; drafts: BilingualDraft[] }>(ts, '/api/ai/projects/' + projectId + '/bilingual', {
      method: 'POST',
      body: {
        file: 'main.tex',
        range: html,
        englishOriginal: target,
        chineseDraft: '我们研究语义锚点库与锚点细化模块，并在固定预算下与提示学习方法进行比较。',
        status: 'draft',
      },
    });
    expect(save1.status, JSON.stringify(save1.body)).toBe(200);
    const draftId = save1.body.draft.id;
    expect(draftId).toBeTruthy();
    expect(save1.body.draft.status).toBe('draft');
    expect(save1.body.draft.englishOriginal).toBe(target);

    // Update with candidate (status candidate).
    const save2 = await svc.apiJson<{ draft: BilingualDraft }>(ts, '/api/ai/projects/' + projectId + '/bilingual', {
      method: 'POST',
      body: {
        id: draftId,
        file: 'main.tex',
        range: { start, end },
        englishOriginal: target,
        chineseDraft: save1.body.draft.chineseDraft,
        englishCandidate: 'We study the Semantic Anchor Bank (SAB) and the Anchor Refinement Module (ARM) under a fixed budget.',
        status: 'candidate',
      },
    });
    expect(save2.status).toBe(200);
    expect(save2.body.draft.id).toBe(draftId);
    expect(save2.body.draft.status).toBe('candidate');
    expect(save2.body.draft.englishCandidate).toContain('Semantic Anchor Bank');

    const listed = await svc.apiJson<{ drafts: BilingualDraft[] }>(ts, '/api/ai/projects/' + projectId + '/bilingual');
    expect(listed.status).toBe(200);
    expect(listed.body.drafts.map((d) => d.id)).toContain(draftId);
    // Persisted to project-scoped file; a different project cannot see it.
    expect(fs.existsSync(path.join(ts.dataDir, 'ai', 'projects', projectId, 'bilingual.json'))).toBe(true);
    const other = await svc.apiJson<{ drafts: BilingualDraft[] }>(ts, '/api/ai/projects/ai-writing-other/bilingual');
    expect(other.body.drafts).toEqual([]);

    const del = await svc.apiJson<{ ok: boolean; drafts: BilingualDraft[] }>(ts, '/api/ai/projects/' + projectId + '/bilingual/' + draftId, { method: 'DELETE' });
    expect(del.status).toBe(200);
    expect(del.body.ok).toBe(true);
    expect(del.body.drafts.map((d) => d.id)).not.toContain(draftId);
    const missing = await svc.apiJson<{ ok: boolean }>(ts, '/api/ai/projects/' + projectId + '/bilingual/' + draftId, { method: 'DELETE' });
    expect(missing.body.ok).toBe(false);
  }, 60_000);
});
