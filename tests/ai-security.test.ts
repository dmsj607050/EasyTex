import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as svc from './helpers/localService';
import { applyPlan } from '../server/ai/plans';
import { executeTool } from '../server/ai/tools';
import type {
  AiConfigState,
  AiEditPlan,
  AiPlanApplyResponse,
  AiToolExecutionResult,
  ModelConfig,
} from '../shared/aiContracts';
import { containsSecretLikeValue, redactBackupSecrets } from '../src/lib/secretRedaction';

const AI_FIXTURES = path.resolve(__dirname, 'fixtures', 'ai');
const TABLE_TEX = fs.readFileSync(path.join(AI_FIXTURES, 'agent-table', 'main.tex'), 'utf8');

function makeConfig(overrides: Partial<ModelConfig> & { id: string }): ModelConfig {
  const now = new Date().toISOString();
  return {
    name: 'Config ' + overrides.id,
    provider: 'openai-compatible',
    endpoint: 'https://api.example.invalid/v1',
    model: 'gpt-test',
    temperature: 0.2,
    maxTokens: 1024,
    contextWindow: 32000,
    timeoutMs: 5000,
    stream: true,
    isLocal: false,
    enabled: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('V0.4 security: credential redaction, key handling, tool/plan authorization and isolation', () => {
  let ts: svc.TestService;
  const projectA = 'ai-sec-a';
  const projectB = 'ai-sec-b';
  const projectU = 'ai-sec-untrusted';
  let configState: AiConfigState;

  beforeAll(async () => {
    ts = await svc.startTestService({});
    configState = (await svc.apiJson<AiConfigState>(ts, '/api/ai/config')).body;
    await svc.importFiles(ts, projectA, [{ path: 'main.tex', text: TABLE_TEX }]);
    await svc.setProjectTrust(ts, projectA, 'trusted');
    expect((await svc.compile(ts, { projectId: projectA, mainFile: 'main.tex', engine: 'pdflatex', synctex: true })).result.errors).toBe(0);
    await svc.importFiles(ts, projectB, [{ path: 'main.tex', text: '\\documentclass{article}\\begin{document}\\section{B}\\label{sec:b}Project B only. SECRET-B-BODY-9137.\\end{document}' }]);
    await svc.setProjectTrust(ts, projectB, 'trusted');
    await svc.importFiles(ts, projectU, [{ path: 'main.tex', text: TABLE_TEX }]);
    await svc.compile(ts, { projectId: projectU, mainFile: 'main.tex', engine: 'pdflatex', synctex: true });
    // Untrusted project: compile is possible after explicit user action, but AI auto-trial must stay disabled.
    await svc.setProjectTrust(ts, projectU, 'untrusted');
  }, 180_000);

  afterAll(async () => {
    await svc.closeTestService(ts);
  });

  it('redacts credential fields and secret-like values recursively in backups/exports', () => {
    const input = {
      settings: { ai: { apiKey: 'sk-legacy-key-1234567890abcdef', provider: 'openai' }, theme: 'dark' },
      nested: { api_key: 'abc', accessToken: 'tok', password: 'pw', authorization: 'Bearer x', safe: 'keep' },
      messages: [
        { role: 'user', content: 'my key is sk-ant-api03-abcdefghijklmnop and AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345 and Bearer abcdefghijklmnop' },
      ],
      arrayKeys: [{ apiKey: 'sk-should-vanish-1234567890', name: 'x' }],
    };
    const out = redactBackupSecrets(input) as typeof input;
    expect(out.settings.ai).toEqual({ provider: 'openai' } as never);
    expect((out.nested as Record<string, unknown>).safe).toBe('keep');
    expect((out.nested as Record<string, unknown>).api_key).toBeUndefined();
    expect((out.nested as Record<string, unknown>).accessToken).toBeUndefined();
    expect((out.nested as Record<string, unknown>).password).toBeUndefined();
    expect((out.nested as Record<string, unknown>).authorization).toBeUndefined();
    expect(out.messages[0].content).toContain('[REDACTED]');
    expect(out.messages[0].content).not.toMatch(/sk-ant-api03|AIzaSy|Bearer abcdef/);
    expect((out.arrayKeys[0] as Record<string, unknown>).apiKey).toBeUndefined();
    expect(containsSecretLikeValue(out)).toBe(false);
    expect(containsSecretLikeValue({ text: 'sk-abcdefghijklmnopqrstuvwxyz123456' })).toBe(true);
    // Harmless text with normal hyphens/numbers is not mangled.
    const plain = redactBackupSecrets({ note: 'baseline 45.5% mIoU; project-id ai-sec-a; 2026-12-15', label: 'sk-short' });
    expect(plain).toEqual({ note: 'baseline 45.5% mIoU; project-id ai-sec-a; 2026-12-15', label: 'sk-short' });
  });

  it('keeps API keys out of config responses, disk, project ZIPs and errors; resolves only allowlisted env vars', async () => {
    const key = 'sk-session-secret-abcdefghijklmnop0123456789';
    const cfg = makeConfig({ id: 'sec-openai', apiKeyEnv: 'EVIL_NOT_ALLOWED_ENV' });
    const put = await svc.apiJson<AiConfigState>(ts, '/api/ai/config', {
      method: 'PUT',
      body: { configs: [cfg], activeConfigId: cfg.id },
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    // Arbitrary apiKeyEnv names are ignored/stripped, never resolved.
    expect(put.body.configs[0].apiKeyEnv).toBeUndefined();
    expect(JSON.stringify(put.body)).not.toContain('apiKey"');
    const disk = fs.readFileSync(path.join(ts.dataDir, 'ai', 'config.json'), 'utf8');
    expect(disk).not.toContain('sk-session-secret');
    expect(disk).not.toContain('EVIL_NOT_ALLOWED_ENV');
    expect(disk).toContain('sec-openai');

    // Save a session key (server memory only).
    const keyRes = await svc.apiJson<AiConfigState>(ts, '/api/ai/keys', { method: 'POST', body: { configId: 'sec-openai', apiKey: key } });
    expect(keyRes.status).toBe(200);
    expect(JSON.stringify(keyRes.body)).not.toContain(key);
    const saved = keyRes.body.configs.find((c) => c.id === 'sec-openai')!;
    expect(saved.apiKeyConfigured).toBe(true);
    expect(saved.apiKeySource).toBe('session');
    expect(saved.apiKeyLabel).toBeTruthy();
    // Never written to disk with the key.
    expect(fs.readFileSync(path.join(ts.dataDir, 'ai', 'config.json'), 'utf8')).not.toContain(key);

    // Updating configs preserves the session key for kept ids; removing drops it.
    const rename = await svc.apiJson<AiConfigState>(ts, '/api/ai/config', {
      method: 'PUT',
      body: { configs: [{ ...cfg, name: 'Renamed' }], activeConfigId: 'sec-openai' },
    });
    expect(rename.status).toBe(200);
    expect(rename.body.configs[0].apiKeyConfigured).toBe(true);
    expect(rename.body.configs[0].name).toBe('Renamed');
    const keyUpdate = await svc.apiJson<AiConfigState>(ts, '/api/ai/config', {
      method: 'PUT',
      body: { configs: [{ ...cfg, name: 'Re-created' }], activeConfigId: 'sec-openai' },
    });
    expect(keyUpdate.body.configs[0].apiKeyConfigured).toBe(true);
    // Key value cannot be retrieved or echoed, even via ad-hoc test connection.
    const adhoc = await svc.apiJson<{ ok: boolean; message: string }>(ts, '/api/ai/config/test', {
      method: 'POST',
      body: { config: { ...cfg, id: 'adhoc', endpoint: 'http://127.0.0.1:9/v1', timeoutMs: 3000 }, apiKey: key },
    });
    expect(adhoc.status).toBe(200);
    expect(adhoc.body.ok).toBe(false);
    expect(JSON.stringify(adhoc.body)).not.toContain(key);
    expect(JSON.stringify(adhoc.body)).not.toMatch(/sk-session/);

    // Project ZIP never contains the key or AI config.
    const zip = await svc.fetchProjectZip(ts, projectA);
    expect(zip.length).toBeGreaterThan(0);
    expect(zip.includes(Buffer.from(key))).toBe(false);
    expect(zip.includes(Buffer.from('sk-session-secret'))).toBe(false);

    // Clear session key.
    const cleared = await svc.apiJson<AiConfigState>(ts, '/api/ai/keys/sec-openai', { method: 'DELETE' });
    expect(cleared.status).toBe(200);
    expect(cleared.body.configs[0].apiKeyConfigured).toBe(false);
    expect(cleared.body.configs[0].apiKeySource).toBe('none');

    // Env allowlist: EASYTEX_AI_<CONFIGID>_API_KEY works; unknown env names never resolve.
    const envKey = 'sk-env-secret-abcdefghijklmnop9876543210';
    process.env.EASYTEX_AI_ENVCHECK_API_KEY = envKey;
    process.env.EVIL_SECRET_SOURCE = envKey;
    try {
      const envRes = await svc.apiJson<AiConfigState>(ts, '/api/ai/config', {
        method: 'PUT',
        body: { configs: [makeConfig({ id: 'envcheck' }), makeConfig({ id: 'evilenv', apiKeyEnv: 'EVIL_SECRET_SOURCE' })], activeConfigId: 'envcheck' },
      });
      expect(envRes.status).toBe(200);
      const envCfg = envRes.body.configs.find((c) => c.id === 'envcheck')!;
      expect(envCfg.apiKeyConfigured).toBe(true);
      expect(envCfg.apiKeySource).toBe('env');
      expect(envCfg.apiKeyLabel).toContain('EASYTEX_AI_ENVCHECK_API_KEY');
      expect(JSON.stringify(envRes.body)).not.toContain(envKey);
      const evilCfg = envRes.body.configs.find((c) => c.id === 'evilenv')!;
      expect(evilCfg.apiKeyEnv).toBeUndefined();
      expect(evilCfg.apiKeyConfigured).toBe(false);
    } finally {
      delete process.env.EASYTEX_AI_ENVCHECK_API_KEY;
      delete process.env.EVIL_SECRET_SOURCE;
    }
    // Unknown config id / malformed config are rejected with clear errors, never echo the key.
    const badKey = await svc.apiJson<{ error?: { code: string } }>(ts, '/api/ai/keys', { method: 'POST', body: { configId: 'nope', apiKey: key } });
    expect(badKey.status).toBe(404);
    expect(JSON.stringify(badKey.body)).not.toContain(key);
    const badConfig = await svc.apiJson<{ error?: { code: string } }>(ts, '/api/ai/config', { method: 'PUT', body: { configs: [{ ...cfg, id: 'x', endpoint: 'http://evil.example/v1', timeoutMs: 1000 }] } });
    expect(badConfig.status).toBe(400);
  }, 60_000);

  it('never lets a tool call touch another project and rejects unknown/disallowed calls', async () => {
    // Route-level cross-project argument rejection.
    const cross = await svc.apiJson<{ error?: { code: string } }>(ts, '/api/ai/tools/execute', {
      method: 'POST',
      body: { projectId: projectA, tool: 'getProjectContext', args: { projectId: projectB } },
    });
    expect(cross.status).toBe(403);
    expect(cross.body.error?.code).toBe('cross-project-denied');
    // Unknown tool.
    const unknown = await svc.apiJson<AiToolExecutionResult>(ts, '/api/ai/tools/execute', {
      method: 'POST',
      body: { projectId: projectA, tool: 'deleteProject', args: {} },
    });
    expect(unknown.status).toBe(200);
    expect(unknown.body.ok).toBe(false);
    expect(unknown.body.error?.code).toBe('unknown-tool');
    // Tool execution inside project A cannot read project B's literature/files.
    const read = await executeTool(ts.dataDir, ts.service.compiler, { projectId: projectA, tool: 'getPaperSection', args: { title: 'Evaluation' } });
    expect(read.ok, JSON.stringify(read.error)).toBe(true);
    expect(JSON.stringify(read)).not.toContain('SECRET-B-BODY-9137');
    const readB = await executeTool(ts.dataDir, ts.service.compiler, { projectId: projectA, tool: 'getPaperSection', args: { title: 'B' } });
    expect(JSON.stringify(readB)).not.toContain('SECRET-B-BODY-9137');
    // Project B has no table and no plan from A.
    const tbl = await executeTool(ts.dataDir, ts.service.compiler, { projectId: projectB, tool: 'getTableData', args: {} });
    expect(JSON.stringify(tbl)).not.toContain('Stability');
    expect(JSON.stringify(tbl)).not.toContain('SECRET-B-BODY-9137');
  }, 60_000);

  it('requires explicit confirmation, blocks cross-project and untrusted auto-trial/apply, and rejects stale plans', async () => {
    // Create an unconfirmed table plan in project A through the API tool route.
    const proposed = await svc.apiJson<AiToolExecutionResult>(ts, '/api/ai/tools/execute', {
      method: 'POST',
      body: { projectId: projectA, tool: 'proposeTableFormatting', args: {}, createPlan: true, autoTrial: true },
    });
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(200);
    expect(proposed.body.ok).toBe(true);
    const planA = proposed.body.plan as AiEditPlan;
    expect(planA.projectId).toBe(projectA);
    expect(planA.status).toBe('draft');
    // No confirmation => 400, no source change.
    const noConfirm = await svc.apiJson<{ error?: { code: string } }>(ts, '/api/ai/plans/' + planA.planId + '/apply', { method: 'POST', body: { projectId: projectA, confirm: false } });
    expect(noConfirm.status).toBe(400);
    expect(noConfirm.body.error?.code).toBe('confirmation-required');
    // Cross-project get/apply/discard are denied/not found.
    const crossGet = await svc.apiJson<{ error?: { code: string } }>(ts, '/api/ai/plans/' + planA.planId + '?projectId=' + projectB);
    expect([403, 404]).toContain(crossGet.status);
    const crossApply = await svc.apiJson<{ error?: { code: string } }>(ts, '/api/ai/plans/' + planA.planId + '/apply', { method: 'POST', body: { projectId: projectB, confirm: true } });
    expect(crossApply.status).toBe(403);
    expect(crossApply.body.error?.code).toBe('cross-project-denied');
    const crossDiscard = await svc.apiJson<{ error?: { code: string } }>(ts, '/api/ai/plans/' + planA.planId + '/discard', { method: 'POST', body: { projectId: projectB } });
    expect([403, 404]).toContain(crossDiscard.status);
    // Discard A plan; applying a discarded plan fails.
    const discard = await svc.apiJson<{ ok: boolean }>(ts, '/api/ai/plans/' + planA.planId + '/discard', { method: 'POST', body: { projectId: projectA } });
    expect(discard.status).toBe(200);
    expect(discard.body.ok).toBe(true);
    const afterDiscard = await svc.apiJson<{ error?: { code: string } }>(ts, '/api/ai/plans/' + planA.planId + '/apply', { method: 'POST', body: { projectId: projectA, confirm: true } });
    expect(afterDiscard.status).toBe(409);
    expect(['plan-discarded', 'trial-required', 'plan-not-trial-ready']).toContain(afterDiscard.body.error?.code ?? '');

    // Untrusted project: propose creates draft, auto-trial is skipped, trialCompile denied, apply denied.
    const uPropose = await executeTool(ts.dataDir, ts.service.compiler, {
      projectId: projectU,
      tool: 'proposeTableFormatting',
      args: { confirmedDirections: { '5': 'max' } },
      createPlan: true,
      autoTrial: true,
    });
    expect(uPropose.ok, JSON.stringify(uPropose.error)).toBe(true);
    const uPlan = uPropose.plan as AiEditPlan;
    expect(uPlan.projectId).toBe(projectU);
    expect(uPlan.trial ?? null).toBeNull();
    expect(uPlan.status).toBe('draft');
    expect(uPlan.warnings.some((w) => /untrusted/i.test(w))).toBe(true);
    const uTrial = await executeTool(ts.dataDir, ts.service.compiler, {
      projectId: projectU,
      tool: 'trialCompile',
      args: { planId: uPlan.planId },
      createPlan: false,
    });
    expect(uTrial.ok).toBe(false);
    expect(uTrial.error?.code).toBe('untrusted-project');
    const uApply = await svc.apiJson<{ error?: { code: string } }>(ts, '/api/ai/plans/' + uPlan.planId + '/apply', { method: 'POST', body: { projectId: projectU, confirm: true } });
    expect([403, 409]).toContain(uApply.status);
    expect(await svc.readProjectText(ts, projectU, 'main.tex')).toBe(TABLE_TEX);

    // Stale plan: create + trial, then change the source externally; apply must refuse and keep user edits.
    const p2 = await svc.apiJson<AiToolExecutionResult>(ts, '/api/ai/tools/execute', {
      method: 'POST',
      body: { projectId: projectA, tool: 'proposeTableFormatting', args: { confirmedDirections: { '5': 'max' } }, createPlan: true, autoTrial: true },
    });
    expect(p2.body.ok, JSON.stringify(p2.body.error)).toBe(true);
    const plan2 = p2.body.plan as AiEditPlan;
    expect(plan2.trial).toBeTruthy();
    expect(plan2.patches.length).toBeGreaterThan(0);
    const edited = TABLE_TEX.replace('\\section{Evaluation}', '\\section{Evaluation}\n% user edited source after AI trial');
    await svc.writeProjectText(ts, projectA, 'main.tex', edited);
    const staleApply = await svc.apiJson<{ error?: { code: string }; stale?: boolean }>(ts, '/api/ai/plans/' + plan2.planId + '/apply', {
      method: 'POST',
      body: { projectId: projectA, confirm: true },
    });
    expect(staleApply.status).toBe(409);
    expect(['base-fingerprint-mismatch', 'stale-base', 'stale-plan', 'source-changed']).toContain(staleApply.body.error?.code ?? '');
    expect(await svc.readProjectText(ts, projectA, 'main.tex')).toBe(edited);
    // Direct server call path (not just HTTP) is also guarded.
    const direct = await applyPlan(ts.dataDir, ts.service.compiler, plan2.planId, { projectId: projectA, confirm: false });
    expect(direct.ok).toBe(false);
    expect(direct.httpStatus).toBe(400);
  }, 120_000);
});
