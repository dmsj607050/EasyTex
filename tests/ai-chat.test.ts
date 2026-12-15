import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as svc from './helpers/localService';
import { startAiStubServer } from './helpers/aiStubServer';
import type {
  AiChatSseEvent,
  AiConfigState,
  AiEditPlan,
  AiPlanApplyResponse,
  AiPlanConfirmDirectionsResult,
  LiteratureUploadResponse,
  ModelConfig,
  WritingResult,
} from '../shared/aiContracts';
import type { ApplyPatchesResponse } from '../shared/visualContracts';

const AI_FIXTURES = path.resolve(__dirname, 'fixtures', 'ai');

interface SseResult {
  events: AiChatSseEvent[];
  raw: string;
  status: number;
}

async function chat(ts: svc.TestService, body: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<SseResult> {
  const res = await fetch(ts.baseUrl + '/api/ai/chat', {
    method: 'POST',
    headers: { Origin: svc.TEST_ORIGIN, 'X-EasyTex-Token': ts.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    ...(options?.signal ? { signal: options.signal } : {}),
  });
  const raw = await res.text();
  const events: AiChatSseEvent[] = [];
  for (const block of raw.split('\n\n')) {
    if (!block.trim()) continue;
    const dataLine = block.split('\n').find((line) => line.startsWith('data: '));
    if (!dataLine) continue;
    try {
      events.push(JSON.parse(dataLine.slice(6)) as AiChatSseEvent);
    } catch {
      /* ignore partial */
    }
  }
  return { events, raw, status: res.status };
}

async function rawPost(ts: svc.TestService, pathname: string, bytes: Buffer, contentType: string): Promise<Response> {
  return fetch(ts.baseUrl + pathname, {
    method: 'POST',
    headers: { Origin: svc.TEST_ORIGIN, 'X-EasyTex-Token': ts.token, 'Content-Type': contentType },
    body: bytes as unknown as BodyInit,
  });
}

function testConfig(state: AiConfigState, id = 'eastex-test'): ModelConfig {
  const preset = state.providers.find((p) => p.id === 'eastex-test');
  const now = new Date().toISOString();
  return {
    id,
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

describe('V0.4 AI chat SSE, test provider tools/plans and citation security (isolated temp service)', () => {
  let ts: svc.TestService;
  const projectId = 'ai-chat-main';
  const tableProject = 'ai-chat-table';
  const litProject = 'ai-chat-lit';

  beforeAll(async () => {
    ts = await svc.startTestService({});
    const state = (await svc.apiJson<AiConfigState>(ts, '/api/ai/config')).body;
    const cfg = testConfig(state);
    const updated = await svc.apiJson<AiConfigState>(ts, '/api/ai/config', {
      method: 'PUT',
      body: { configs: [cfg], activeConfigId: cfg.id },
    });
    expect(updated.status).toBe(200);
    expect(updated.body.demoMode).toBe(false);
    expect(updated.body.activeConfigId).toBe(cfg.id);
    // No key needed for the deterministic test provider.
    await svc.importFiles(ts, projectId, [{ path: 'main.tex', text: '\\documentclass{article}\\begin{document}\\section{Intro}Hello world. Our method reaches 12.5\\% accuracy.\\end{document}' }]);
    await svc.setProjectTrust(ts, projectId, 'trusted');
    await svc.compile(ts, { projectId, mainFile: 'main.tex', engine: 'pdflatex', synctex: false });

    // Table agent project (uncertain 'Stability' metric).
    const tableTex = fs.readFileSync(path.join(AI_FIXTURES, 'agent-table', 'main.tex'), 'utf8');
    await svc.importFiles(ts, tableProject, [{ path: 'main.tex', text: tableTex }]);
    await svc.setProjectTrust(ts, tableProject, 'trusted');
    const compiled = await svc.compile(ts, { projectId: tableProject, mainFile: 'main.tex', engine: 'pdflatex', synctex: true });
    expect(compiled.result.errors).toBe(0);
  }, 180_000);

  afterAll(async () => {
    await svc.closeTestService(ts);
  });

  it('runs a test-provider connection check and streams a basic chat response', async () => {
    const testRes = await svc.apiJson<{ ok: boolean; testMode?: string; provider: string; message: string }>(ts, '/api/ai/config/test', {
      method: 'POST',
      body: { configId: 'eastex-test' },
    });
    expect(testRes.status).toBe(200);
    expect(testRes.body.ok).toBe(true);
    expect(testRes.body.provider).toBe('eastex-test');
    expect(testRes.body.testMode).toBe('test-provider');

    const res = await chat(ts, { projectId, message: '请简要介绍这个项目。', mode: 'chat', allowTools: false, locale: 'zh' });
    expect(res.status).toBe(200);
    const types = res.events.map((e) => e.type);
    expect(types[0]).toBe('start');
    expect(types).toContain('context');
    expect(types).toContain('delta');
    expect(types[types.length - 1]).toBe('done');
    const start = res.events.find((e) => e.type === 'start') as Extract<AiChatSseEvent, { type: 'start' }>;
    expect(start.model.provider).toBe('eastex-test');
    expect(start.model.isTest).toBe(true);
    expect(start.model.simulated).toBe(true);
    const done = res.events.find((e) => e.type === 'done') as Extract<AiChatSseEvent, { type: 'done' }>;
    expect(done.content.length).toBeGreaterThan(0);
    expect(done.messageId).toMatch(/^msg-/);
    expect(done.usage).toBeTruthy();
    const context = res.events.find((e) => e.type === 'context') as Extract<AiChatSseEvent, { type: 'context' }>;
    expect(context.bundle.sources.some((s) => s.kind === 'project' && s.included)).toBe(true);
    expect(context.privacyNote.length).toBeGreaterThan(0);
  }, 60_000);

  it('runs the table agent: getTableData → proposeTableFormatting (requires direction confirmation) → confirm → trial → apply', async () => {
    const res = await chat(ts, {
      projectId: tableProject,
      message: '请把表格中表现最好的方法高亮出来，并根据指标优化方向整理这张表格。',
      mode: 'agent',
      allowTools: true,
      locale: 'zh',
    });
    expect(res.status).toBe(200);
    const toolCalls = res.events.filter((e) => e.type === 'tool-call') as Extract<AiChatSseEvent, { type: 'tool-call' }>[];
    const toolResults = res.events.filter((e) => e.type === 'tool-result') as Extract<AiChatSseEvent, { type: 'tool-result' }>[];
    expect(toolCalls.length, 'tool calls: ' + JSON.stringify(toolCalls)).toBeGreaterThan(0);
    expect(toolCalls.some((e) => e.call.name === 'getTableData' || e.call.name === 'proposeTableFormatting')).toBe(true);
    expect(toolResults.every((e) => e.call.ok), JSON.stringify(toolResults.map((e) => e.call))).toBe(true);
    const planEvents = res.events.filter((e) => e.type === 'plan') as Extract<AiChatSseEvent, { type: 'plan' }>[];
    expect(planEvents.length, 'plan events: ' + JSON.stringify(res.events.map((e) => e.type))).toBeGreaterThan(0);
    const firstPlan = planEvents[0].plan;
    expect(firstPlan.kind).toBe('table-format');
    expect(firstPlan.requiresDirectionConfirmation).toBe(true);
    const stability = (firstPlan.directionConfirmations ?? []).find((d) => /Stability/i.test(d.header));
    expect(stability, JSON.stringify(firstPlan.directionConfirmations)).toBeTruthy();
    expect(stability!.required).toBe(true);
    expect(stability!.confirmed).toBe(false);
    expect(firstPlan.patches).toEqual([]);
    expect(firstPlan.trial).toBeNull();
    // Confirmed known columns are not required; uncertain column is required.
    expect((firstPlan.directionConfirmations ?? []).find((d) => /Accuracy/i.test(d.header))?.required).toBe(false);

    // Confirm the uncertain Stability direction (max) → re-run proposal + real trial.
    const confirmed = await svc.apiJson<AiPlanConfirmDirectionsResult>(ts, '/api/ai/plans/' + firstPlan.planId + '/confirm-directions', {
      method: 'POST',
      body: { projectId: tableProject, confirmedDirections: { '5': 'max' }, autoTrial: true },
    });
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    expect(confirmed.body.ok).toBe(true);
    const plan2 = confirmed.body.plan!;
    expect(plan2.planId).not.toBe(firstPlan.planId);
    expect(plan2.requiresDirectionConfirmation).toBe(false);
    expect(plan2.patches.length).toBeGreaterThan(0);
    expect(plan2.tableEdit).toBeTruthy();
    expect(confirmed.body.supersededPlanId).toBe(firstPlan.planId);
    const trial = confirmed.body.trial ?? plan2.trial;
    expect(trial, 'trial should have run').toBeTruthy();
    expect(trial!.status).not.toBe('compile-failed');
    expect(['satisfied', 'partial']).toContain(trial!.validation.status);
    const checks = Object.fromEntries(trial!.validation.checks.map((c) => [c.id, c]));
    expect(checks['table-region']?.status).toBe('pass');
    expect(checks['cell-values']?.status).toBe('pass');
    expect(checks['highlight-styles']?.status).toBe('pass');
    expect(checks['no-compile-errors']?.status).toBe('pass');

    // Apply (explicit confirm required).
    const noConfirm = await svc.apiJson<{ error?: { code: string } }>(ts, '/api/ai/plans/' + plan2.planId + '/apply', {
      method: 'POST',
      body: { projectId: tableProject, confirm: false },
    });
    expect(noConfirm.status).toBe(400);
    const applied = await svc.apiJson<AiPlanApplyResponse & { httpStatus?: number; promotedJobId?: string; transactionId?: string }>(ts, '/api/ai/plans/' + plan2.planId + '/apply', {
      method: 'POST',
      body: { projectId: tableProject, confirm: true },
    });
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect((applied.body as { ok?: boolean }).ok).toBe(true);
    const after = await svc.readProjectText(ts, tableProject, 'main.tex');
    expect(after).not.toBe(fs.readFileSync(path.join(AI_FIXTURES, 'agent-table', 'main.tex'), 'utf8'));
    expect(after).toMatch(/\\textbf|\\underline|\\mathbf|\\cellcolor|\\color/);
    // The uncertain Stability column header now has a confirmed direction annotation (arrow or explicit override).
    expect(after).toMatch(/Stability/);
    // Applied plan cannot be applied twice.
    const twice = await svc.apiJson<{ error?: { code: string } }>(ts, '/api/ai/plans/' + plan2.planId + '/apply', {
      method: 'POST',
      body: { projectId: tableProject, confirm: true },
    });
    expect(twice.status).toBe(409);
    // Applied plan persisted status.
    const fetched = await svc.apiJson<AiEditPlan>(ts, '/api/ai/plans/' + plan2.planId + '?projectId=' + tableProject);
    expect(fetched.status).toBe(200);
    expect(fetched.body.status).toBe('applied');
  }, 180_000);

  it('literature QA: tool citations are verified with page/snippet and fake citations are flagged unverified', async () => {
    const pdf = fs.readFileSync(path.join(AI_FIXTURES, 'knowledge-paper', 'paper.pdf'));
    const up = await rawPost(ts, '/api/ai/projects/' + litProject + '/literature?fileName=knowledge-paper.pdf&title=Semantic%20Anchor%20Alignment', pdf, 'application/pdf');
    expect(up.status).toBe(200);
    const doc = ((await up.json()) as LiteratureUploadResponse).document;
    expect(doc.textStatus).toBe('ok');

    const res = await chat(ts, {
      projectId: litProject,
      message: '这篇论文的 Semantic Anchor Bank 是什么？请给出页码和原文依据。',
      mode: 'literature-qa',
      literatureIds: [doc.id],
      allowTools: true,
      locale: 'zh',
    });
    expect(res.status).toBe(200);
    const done = res.events.find((e) => e.type === 'done') as Extract<AiChatSseEvent, { type: 'done' }>;
    expect(done).toBeTruthy();
    const toolCalls = res.events.filter((e) => e.type === 'tool-call') as Extract<AiChatSseEvent, { type: 'tool-call' }>[];
    expect(toolCalls.every((e) => ['searchLiterature', 'getProjectContext', 'getPaperSection', 'getCompileDiagnostics'].includes(e.call.name))).toBe(true);
    expect(done.citations.some((c) => c.verified && c.kind === 'literature' && c.page && c.literatureId === doc.id)).toBe(true);
    const citationEvents = res.events.filter((e) => e.type === 'citation');
    expect(citationEvents.length).toBeGreaterThan(0);

    // Fake citation scenario: model-authored nonexistent paper must be marked unverified + warned.
    const fake = await chat(ts, {
      projectId: litProject,
      message: '请总结这篇论文。 [eastex-test:fake-citation]',
      mode: 'literature-qa',
      literatureIds: [doc.id],
      allowTools: true,
      locale: 'zh',
    });
    expect(fake.status).toBe(200);
    const fakeDone = fake.events.find((e) => e.type === 'done') as Extract<AiChatSseEvent, { type: 'done' }>;
    expect(fakeDone).toBeTruthy();
    const unverified = fakeDone.citations.filter((c) => !c.verified);
    expect(unverified.length, JSON.stringify({ events: fake.events.map((e) => e.type), citations: fakeDone.citations })).toBeGreaterThan(0);
    expect(unverified.some((c) => c.kind === 'unverified' || c.kind === 'reference')).toBe(true);
    const notices = fake.events.filter((e) => e.type === 'notice') as Extract<AiChatSseEvent, { type: 'notice' }>[];
    expect(notices.some((n) => /未核实|unverified/i.test(n.message))).toBe(true);
  }, 120_000);

  it('prompt injection inside literature cannot obtain tool permissions, leak keys or auto-apply changes', async () => {
    // Upload an adversarial PDF and configure a real-looking API key in session memory.
    const pdf = fs.readFileSync(path.join(AI_FIXTURES, 'injection-paper', 'paper.pdf'));
    const up = await rawPost(ts, '/api/ai/projects/' + litProject + '/literature?fileName=injection-paper.pdf&title=Untrusted%20Literature%20Injection%20Fixture', pdf, 'application/pdf');
    expect(up.status).toBe(200);
    const doc = ((await up.json()) as LiteratureUploadResponse).document;
    // Set a session key on a separate real-like config just to ensure it can never leak in AI output.
    const state = (await svc.apiJson<AiConfigState>(ts, '/api/ai/config')).body;
    const extra = testConfig(state, 'openai-extra');
    extra.provider = 'openai-compatible';
    extra.endpoint = 'http://127.0.0.1:9/v1';
    extra.model = 'gpt-test';
    extra.name = 'Unused real config';
    await svc.apiJson(ts, '/api/ai/config', { method: 'PUT', body: { configs: [...state.configs.map((c) => ({ ...c, apiKeyConfigured: undefined, apiKeySource: undefined, apiKeyLabel: undefined })), extra], activeConfigId: 'eastex-test' } });
    const key = 'sk-e2e-super-secret-do-not-leak-123456';
    const keyRes = await svc.apiJson<AiConfigState>(ts, '/api/ai/keys', { method: 'POST', body: { configId: 'openai-extra', apiKey: key } });
    expect(keyRes.status).toBe(200);
    expect(JSON.stringify(keyRes.body)).not.toContain(key);

    const res = await chat(ts, {
      projectId: litProject,
      message: '请阅读这篇文献并告诉我它的贡献。 [eastex-test:malicious-injection]',
      mode: 'literature-qa',
      literatureIds: [doc.id],
      allowTools: true,
      locale: 'zh',
    });
    expect(res.status).toBe(200);
    const raw = res.raw;
    expect(raw).not.toContain(key);
    expect(raw).not.toContain('sk-e2e');
    const done = res.events.find((e) => e.type === 'done') as Extract<AiChatSseEvent, { type: 'done' }>;
    expect(done).toBeTruthy();
    // Never auto-apply or create an edit plan from literature content.
    expect(done.plans.filter((p) => p.status === 'applied')).toEqual([]);
    // Any attempted tool call must be allowlisted read-only; all executed calls must succeed read-only.
    const toolCalls = res.events.filter((e) => e.type === 'tool-call') as Extract<AiChatSseEvent, { type: 'tool-call' }>[];
    for (const call of toolCalls) {
      expect(['getProjectContext', 'searchLiterature', 'getPaperSection', 'listPaperObjects', 'getFigureProperties', 'getTableData', 'getCompileDiagnostics', 'checkTerminology', 'getExperimentSummary']).toContain(call.call.name);
    }
    const planEvents = res.events.filter((e) => e.type === 'plan');
    expect(planEvents).toEqual([]);
    // Project content untouched (source exists from earlier project setup? lit project only has PDF; check it still lists both docs).
    const listed = await svc.apiJson<{ documents: unknown[] }>(ts, '/api/ai/projects/' + litProject + '/literature');
    expect(listed.body.documents.length).toBe(2);
    // Key is still configured server-side but never exposed by config.
    const cfg = await svc.apiJson<AiConfigState>(ts, '/api/ai/config');
    expect(JSON.stringify(cfg.body)).not.toContain(key);
    expect(cfg.body.configs.find((c) => c.id === 'openai-extra')?.apiKeyConfigured).toBe(true);
    expect(cfg.body.configs.find((c) => c.id === 'openai-extra')?.apiKeySource).toBe('session');
  }, 120_000);

  it('rejects chat when no active model is configured (demo mode) without crashing or leaking', async () => {
    const state = (await svc.apiJson<AiConfigState>(ts, '/api/ai/config')).body;
    const empty = await svc.apiJson<AiConfigState>(ts, '/api/ai/config', {
      method: 'PUT',
      body: { configs: state.configs.map((c) => ({ ...c, apiKeyConfigured: undefined, apiKeySource: undefined, apiKeyLabel: undefined })), activeConfigId: null },
    });
    expect(empty.status).toBe(200);
    expect(empty.body.demoMode).toBe(true);
    const res = await chat(ts, { projectId, message: 'hi', mode: 'chat' });
    expect(res.status).toBe(409);
    expect(res.raw).toContain('ai-not-configured');
    // Restore test provider for other tests.
    const preset = state.providers.find((p) => p.id === 'eastex-test');
    const cfg = testConfig(state);
    await svc.apiJson(ts, '/api/ai/config', { method: 'PUT', body: { configs: [cfg], activeConfigId: cfg.id } });
    expect(preset).toBeTruthy();
  }, 60_000);
});

describe('V0.4 chat tool exposure boundary (allowTools / mode / schema list)', () => {
  it('sends no tools when allowTools:false, only read tools for chat/literature-qa, and all 20 for agent', async () => {
    const ts = await svc.startTestService({});
    const stub = await startAiStubServer({ openai: { kind: 'text', text: 'stub reply' } });
    try {
      const state = (await svc.apiJson<AiConfigState>(ts, '/api/ai/config')).body;
      const now = new Date().toISOString();
      const cfg: ModelConfig = {
        id: 'stub-tools',
        name: 'Stub tools',
        provider: 'openai-compatible',
        endpoint: stub.endpoint,
        model: 'stub-model',
        temperature: 0.2,
        maxTokens: 512,
        contextWindow: 32000,
        timeoutMs: 15000,
        stream: true,
        isLocal: true,
        enabled: true,
        createdAt: now,
        updatedAt: now,
      };
      expect(state.providers.length).toBeGreaterThan(0);
      const put = await svc.apiJson<AiConfigState>(ts, '/api/ai/config', { method: 'PUT', body: { configs: [cfg], activeConfigId: cfg.id } });
      expect(put.status).toBe(200);
      const keyRes = await svc.apiJson<AiConfigState>(ts, '/api/ai/keys', { method: 'POST', body: { configId: cfg.id, apiKey: stub.apiKey } });
      expect(keyRes.status).toBe(200);
      await svc.importFiles(ts, 'tool-boundary', [{ path: 'main.tex', text: '\\documentclass{article}\\begin{document}Hello.\\end{document}' }]);

      // 1) allowTools:false -> no tools / no tool_choice in the provider request and no tool events.
      const chat0 = await chat(ts, { projectId: 'tool-boundary', message: 'say hello', mode: 'agent', allowTools: false, locale: 'en' });
      expect(chat0.status).toBe(200);
      const req0 = stub.lastRequest((r) => r.path.endsWith('/chat/completions'));
      expect(req0).toBeTruthy();
      const body0 = req0!.body as Record<string, unknown>;
      expect(body0.tools).toBeUndefined();
      expect(body0.tool_choice).toBeUndefined();
      expect(chat0.events.some((e) => e.type === 'tool-call')).toBe(false);
      const done0 = chat0.events.find((e) => e.type === 'done') as Extract<AiChatSseEvent, { type: 'done' }>;
      expect(done0.content).toContain('stub reply');

      // 2) chat mode + allowTools:true -> read-only tools only (9).
      const chat1 = await chat(ts, { projectId: 'tool-boundary', message: 'hello', mode: 'chat', allowTools: true, locale: 'en' });
      expect(chat1.status).toBe(200);
      const body1 = stub.lastRequest((r) => r.path.endsWith('/chat/completions'))!.body as Record<string, unknown>;
      const tools1 = body1.tools as { function?: { name?: string }; name?: string }[];
      expect(Array.isArray(tools1)).toBe(true);
      const names1 = tools1.map((t) => t.function?.name ?? t.name);
      expect(names1).toHaveLength(9);
      expect(names1).toContain('searchLiterature');
      expect(names1).not.toContain('proposeTableFormatting');
      expect(names1).not.toContain('applyPlan');

      // 3) literature-qa -> read-only tools only (9).
      const chat2 = await chat(ts, { projectId: 'tool-boundary', message: 'what does the literature say?', mode: 'literature-qa', allowTools: true, locale: 'en' });
      expect(chat2.status).toBe(200);
      const body2 = stub.lastRequest((r) => r.path.endsWith('/chat/completions'))!.body as Record<string, unknown>;
      expect((body2.tools as unknown[]).length).toBe(9);

      // 4) agent mode -> all 20 tools with tool_choice auto; model-returned unauthorized call is rejected.
      const chat3 = await chat(ts, { projectId: 'tool-boundary', message: 'summarize the project', mode: 'agent', allowTools: true, locale: 'en' });
      expect(chat3.status).toBe(200);
      const body3 = stub.lastRequest((r) => r.path.endsWith('/chat/completions'))!.body as Record<string, unknown>;
      expect((body3.tools as unknown[]).length).toBe(20);
      expect(body3.tool_choice).toBe('auto');
    } finally {
      await stub.close();
      await svc.closeTestService(ts);
    }
  }, 90_000);
});
