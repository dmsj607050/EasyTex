import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as svc from './helpers/localService';
import * as vis from './helpers/visualLayout';
import { startAiStubServer } from './helpers/aiStubServer';
import type { AiConfigState, AiEditPlan, ModelConfig, WritingResult } from '../shared/aiContracts';
import type { CompileResult } from '../shared/contracts';

const AI_FIXTURES = path.resolve(__dirname, 'fixtures', 'ai');
const BASE = fs.readFileSync(path.join(AI_FIXTURES, 'writing-paper', 'main.tex'), 'utf8');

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

describe('V0.4 compile diagnostic assistant: minimal fix candidate → protected check → trial → confirm apply → real compile', () => {
  let ts: svc.TestService;
  const projectId = 'ai-compile-assist';
  let source = '';
  let badLine = 0;

  beforeAll(async () => {
    ts = await svc.startTestService({});
    const state = (await svc.apiJson<AiConfigState>(ts, '/api/ai/config')).body;
    await svc.apiJson(ts, '/api/ai/config', { method: 'PUT', body: { configs: [testConfig(state)], activeConfigId: 'eastex-test' } });
    // Introduce an undefined control sequence at the start of a real paragraph.
    source = BASE.replace('We study the Semantic Anchor Bank (SAB)', '\\badmacro We study the Semantic Anchor Bank (SAB)');
    const lines = source.split('\n');
    badLine = lines.findIndex((l) => l.includes('\\badmacro')) + 1;
    expect(badLine).toBeGreaterThan(0);
    await svc.importFiles(ts, projectId, [{ path: 'main.tex', text: source }]);
    await svc.setProjectTrust(ts, projectId, 'trusted');
    const compiled = await svc.compile(ts, { projectId, mainFile: 'main.tex', engine: 'pdflatex', synctex: false });
    expect(compiled.result.errors).toBeGreaterThan(0);
  }, 120_000);

  afterAll(async () => {
    await svc.closeTestService(ts);
  });

  it('explains the error, produces a minimal protected fix with trial and applies it after confirmation', async () => {
    const latest = await svc.apiJson<{ available: boolean; result?: CompileResult; attempt?: CompileResult }>(ts, '/api/compile/projects/' + projectId + '/latest');
    const diag = (latest.body.attempt?.diagnostics ?? latest.body.result?.diagnostics ?? []).find((d) => /undefined control sequence/i.test(d.message) || /badmacro/.test(d.message + (d.raw ?? '')));
    const fallback = {
      message: 'Undefined control sequence: \\badmacro',
      file: 'main.tex',
      line: badLine,
      raw: '! Undefined control sequence.\nl.' + badLine + ' \\badmacro We study the Semantic Anchor Bank',
      severity: 'error',
      category: 'undefined-control-sequence',
    };
    const diagnostic = diag ? { message: diag.message, file: diag.file ?? 'main.tex', line: diag.line ?? badLine, raw: diag.raw ?? fallback.raw, severity: diag.severity, category: diag.category } : fallback;

    const res = await svc.apiJson<WritingResult>(ts, '/api/ai/compile/assist', {
      method: 'POST',
      body: { projectId, diagnostic, createPlan: true, locale: 'zh' },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const r = res.body;
    expect(r.action).toBe('compile-fix');
    expect(r.ok, JSON.stringify({ diagnostic, error: (r as { error?: unknown }).error, warnings: r.warnings, check: r.protectedContentCheck.summary, suggested: r.suggestedText })).toBe(true);
    expect(r.protectedContentCheck.ok).toBe(true);
    // The undefined macro is removed; protected content (citation) is preserved.
    expect(r.suggestedText).not.toContain('\\badmacro');
    expect(r.suggestedText).toContain('\\cite{smith2024ovs}');
    expect(r.suggestedText).not.toContain('⟦E');
    expect(r.textEdit?.kind).toBe('compile-fix');
    const plan = r.plan as AiEditPlan;
    expect(plan.kind).toBe('compile-fix');
    expect(plan.protectedContentCheck?.ok).toBe(true);
    expect(r.trial).toBeTruthy();
    expect(r.trial!.status).not.toBe('compile-failed');
    expect(['satisfied', 'partial']).toContain(r.trial!.validation.status);
    const checks = Object.fromEntries(r.trial!.validation.checks.map((c) => [c.id, c]));
    expect(checks['no-compile-errors']?.status).toBe('pass');
    expect(checks['protected-content']?.status).toBe('pass');
    expect(checks['template']?.status).toBe('pass');
    // Source untouched before confirmation.
    expect(await svc.readProjectText(ts, projectId, 'main.tex')).toBe(source);

    const applied = await svc.apiJson<{ ok: boolean; latest?: { result?: { errors: number; status: string } } }>(ts, '/api/ai/plans/' + plan.planId + '/apply', {
      method: 'POST',
      body: { projectId, confirm: true },
    });
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(applied.body.ok).toBe(true);
    const after = await svc.readProjectText(ts, projectId, 'main.tex');
    expect(after).not.toContain('\\badmacro');
    expect(after).toContain('\\cite{smith2024ovs}');
    expect(after).not.toBe(source);
    // Everything before the bad line is untouched; the rest of the file is preserved.
    const beforeLines = source.split('\n').slice(0, badLine - 1).join('\n');
    expect(after.startsWith(beforeLines)).toBe(true);
    const latest2 = await svc.apiJson<{ available: boolean; result?: CompileResult }>(ts, '/api/compile/projects/' + projectId + '/latest');
    expect(latest2.body.result?.errors).toBe(0);
  }, 180_000);
});

describe('V0.4 compile-fix empty-suggestion safety: delete lone error token, never surrounding prose', () => {
  let ts: svc.TestService;
  let stub: Awaited<ReturnType<typeof startAiStubServer>>;
  const base = fs.readFileSync(path.join(AI_FIXTURES, 'writing-paper', 'main.tex'), 'utf8');
  const EMPTY_FIX_JSON = JSON.stringify({
    suggestedText: '',
    explanation: 'The target line contains only the undefined control sequence, so the minimal safe fix is to delete that line.',
    changes: [{ type: 'remove', before: '\\badmacro', after: '', reason: 'undefined control sequence' }],
    warnings: [],
  });

  beforeAll(async () => {
    ts = await svc.startTestService({});
    stub = await startAiStubServer({ openai: { kind: 'text', text: EMPTY_FIX_JSON } });
    const now = new Date().toISOString();
    const cfg: ModelConfig = {
      id: 'stub-empty-fix',
      name: 'Stub empty-fix',
      provider: 'openai-compatible',
      endpoint: stub.endpoint,
      model: 'stub-model',
      temperature: 0.2,
      maxTokens: 1024,
      contextWindow: 32000,
      timeoutMs: 15000,
      stream: false,
      isLocal: true,
      enabled: true,
      createdAt: now,
      updatedAt: now,
    };
    const put = await svc.apiJson(ts, '/api/ai/config', { method: 'PUT', body: { configs: [cfg], activeConfigId: cfg.id } });
    expect(put.status).toBe(200);
    const keyRes = await svc.apiJson(ts, '/api/ai/keys', { method: 'POST', body: { configId: cfg.id, apiKey: stub.apiKey } });
    expect(keyRes.status).toBe(200);
  }, 60_000);

  afterAll(async () => {
    await stub.close();
    await svc.closeTestService(ts);
  });

  async function prepareBroken(id: string, source: string): Promise<{ projectId: string; diagnostic: { message: string; file: string; line: number; raw: string; severity: string; category: string } }> {
    await svc.importFiles(ts, id, [{ path: 'main.tex', text: source }]);
    await svc.setProjectTrust(ts, id, 'trusted');
    const compiled = await svc.compile(ts, { projectId: id, mainFile: 'main.tex', engine: 'pdflatex', synctex: false });
    expect(compiled.result.errors).toBeGreaterThan(0);
    const lines = source.split('\n');
    const badLine = lines.findIndex((l) => l.includes('\\badmacro')) + 1;
    expect(badLine).toBeGreaterThan(0);
    return { projectId: id, diagnostic: { message: 'Undefined control sequence.', file: 'main.tex', line: badLine, raw: './main.tex:' + badLine + ': Undefined control sequence.', severity: 'error', category: 'syntax' } };
  }

  it('accepts an empty suggestion only when the target line is solely the erroring token, then trials/applies the line deletion', async () => {
    const source = base.replace('\\end{document}', '\\badmacro\n\\end{document}');
    const { projectId, diagnostic } = await prepareBroken('ai-compile-empty-ok', source);
    const res = await svc.apiJson<WritingResult>(ts, '/api/ai/compile/assist', { method: 'POST', body: { projectId, diagnostic, createPlan: true, autoTrial: true, locale: 'zh' } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const r = res.body;
    expect(r.ok, JSON.stringify({ error: (r as { error?: unknown }).error, warnings: r.warnings, check: r.protectedContentCheck?.summary })).toBe(true);
    expect(r.suggestedText).toBe('');
    expect(r.protectedContentCheck.ok).toBe(true);
    expect(r.textEdit).toMatchObject({ kind: 'compile-fix', newText: '' });
    const plan = r.plan as AiEditPlan;
    expect(plan.kind).toBe('compile-fix');
    expect(plan.status).toBe('trial-ready');
    expect(plan.patches).toHaveLength(1);
    expect(plan.patches[0].newText).toBe('');
    expect(plan.patches[0].originalText).toBe('\\badmacro');
    expect(r.trial?.validation.status).toBe('satisfied');
    const checks = Object.fromEntries(r.trial!.validation.checks.map((c) => [c.id, c]));
    expect(checks['protected-content']?.status).toBe('pass');
    expect(checks['text-target']?.status).toBe('pass');
    expect(checks['no-compile-errors']?.status).toBe('pass');
    expect(await svc.readProjectText(ts, projectId, 'main.tex')).toBe(source);
    const applied = await svc.apiJson<{ ok: boolean; promoted?: boolean }>(ts, '/api/ai/plans/' + plan.planId + '/apply', { method: 'POST', body: { projectId, confirm: true } });
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(applied.body.ok).toBe(true);
    expect(applied.body.promoted).toBe(true);
    const after = await svc.readProjectText(ts, projectId, 'main.tex');
    expect(after).not.toContain('\\badmacro');
    expect(after).toContain('\\end{document}');
    const latest = await svc.apiJson<{ available: boolean; result?: { errors: number; status: string } }>(ts, '/api/compile/projects/' + projectId + '/latest');
    expect(latest.body.result?.errors).toBe(0);
    expect(latest.body.result?.status).toMatch(/success|warning/);
  }, 120_000);

  it('rejects an empty suggestion when the target line also contains non-error prose (no silent deletion)', async () => {
    const target = 'We study the Semantic Anchor Bank (SAB)';
    const source = base.replace(target, '\\badmacro ' + target);
    const { projectId, diagnostic } = await prepareBroken('ai-compile-empty-guard', source);
    const res = await svc.apiJson<WritingResult>(ts, '/api/ai/compile/assist', { method: 'POST', body: { projectId, diagnostic, createPlan: true, autoTrial: true, locale: 'zh' } });
    expect(res.status).toBe(200);
    const r = res.body;
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('invalid-response');
    expect(r.error?.message).toMatch(/empty suggestion|non-error text/i);
    expect(r.plan ?? null).toBeNull();
    expect(r.patches ?? []).toEqual([]);
    expect(r.warnings.some((w) => /空建议|empty suggestion|误删|surrounding/i.test(w))).toBe(true);
    expect(await svc.readProjectText(ts, projectId, 'main.tex')).toBe(source);
    // No plan/candidate was created by the rejected suggestion.
    expect(fs.existsSync(path.join(ts.dataDir, 'ai', 'projects', projectId, 'plans'))).toBe(false);
  }, 120_000);
});
