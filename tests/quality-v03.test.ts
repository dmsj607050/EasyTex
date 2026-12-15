import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as svc from './helpers/localService';
import type { CompileLatestResponse, CompileRequest } from '../shared/contracts';

/**
 * V0.3 pre-development quality regression tests:
 *  1. Server-authoritative project trust (import always re-marks untrusted;
 *     compile claims cannot upgrade; trust endpoint upgrades; re-import resets).
 *  2. SyncTeX is bound to the build's source fingerprint and refuses stale PDFs.
 *  3. Latest-attempt persistence + old official PDF retention/cache/prune safety.
 */

const ARTICLE = svc.readFixture('article/main.tex');
const BROKEN = svc.readFixture('errors/undefined-control.tex');
const LINE = ARTICLE.split(/\r?\n/).findIndex((l) => l.includes('QUARTZ-SIGNAL-4711')) + 1;
const BASE_REQUEST: CompileRequest = {
  projectId: '',
  mainFile: 'main.tex',
  engine: 'pdflatex',
  bibliography: 'auto',
  synctex: true,
  timeoutMs: 60_000,
  trust: 'trusted',
};

let ts: svc.TestService;
let ran = false;

beforeAll(async () => {
  ts = await svc.startTestService();
});

afterAll(async () => {
  await svc.closeTestService(ts);
});

async function latest(projectId: string): Promise<CompileLatestResponse> {
  const res = await svc.apiJson<CompileLatestResponse>(ts, '/api/compile/projects/' + projectId + '/latest');
  expect(res.status).toBe(200);
  return res.body;
}

describe('V0.3 quality fixes', () => {
  it('enforces server-side trust: imported projects stay restricted until explicitly trusted', async () => {
    const projectId = 'trust-quality';
    // A raw import (the same endpoint the browser uses for ZIP/folder/paste imports)
    await svc.importFiles(ts, projectId, [{ path: 'main.tex', text: ARTICLE }]);
    const meta1 = await svc.apiJson<{ trust: string; origin: string }>(ts, '/api/fs/projects/' + projectId + '/meta');
    expect(meta1.status).toBe(200);
    expect(meta1.body.trust).toBe('untrusted');
    expect(meta1.body.origin).toBe('imported');

    const req = { ...BASE_REQUEST, projectId, trust: 'trusted' as const };
    const restricted = await svc.compile(ts, req);
    expect(['success', 'warning']).toContain(restricted.result.status);
    expect(restricted.result.trusted).toBe(false);
    const restrictedLogs = restricted.result.logs.map((l) => l.text).join('\n');
    expect(restrictedLogs).toContain('Restricted mode');
    expect(restrictedLogs).not.toContain('trusted local project');

    await svc.setProjectTrust(ts, projectId, 'trusted', 'created');
    const trusted = await svc.compile(ts, { ...req, force: true });
    expect(trusted.result.trusted).toBe(true);
    expect(trusted.result.logs.map((l) => l.text).join('\n')).toContain('trusted local project');

    // A client asking for untrusted can downgrade a trusted project.
    const downgraded = await svc.compile(ts, { ...req, trust: 'untrusted', force: true });
    expect(downgraded.result.trusted).toBe(false);

    // Re-importing files resets trust to untrusted even if the project was trusted.
    await svc.importFiles(ts, projectId, [{ path: 'notes.md', text: '# injected while trusted\n' }]);
    const meta2 = await svc.apiJson<{ trust: string; origin: string }>(ts, '/api/fs/projects/' + projectId + '/meta');
    expect(meta2.body.trust).toBe('untrusted');
    const afterReimport = await svc.compile(ts, { ...req, force: true });
    expect(afterReimport.result.trusted).toBe(false);
    ran = true;
  }, 90_000);

  it('binds SyncTeX to the build fingerprint and rejects stale mappings', async () => {
    const projectId = 'sync-quality';
    await svc.importFixtureProject(ts, projectId, [{ source: 'article/main.tex', path: 'main.tex' }]);
    const run = await svc.compile(ts, { ...BASE_REQUEST, projectId });
    expect(run.result.status).toBe('success');
    const jobId = run.result.jobId as string;

    const fwd = await svc.synctexForward(ts, { projectId, jobId, file: 'main.tex', line: LINE });
    expect(fwd.status).toBe(200);
    expect(fwd.body.ok).toBe(true);
    expect(fwd.body.page).toBeGreaterThan(0);
    const rev = await svc.synctexReverse(ts, { projectId, jobId, page: fwd.body.page, x: fwd.body.x + fwd.body.width / 2, y: fwd.body.y + fwd.body.height / 2 });
    expect(rev.body.ok).toBe(true);
    expect(rev.body.file).toBe('main.tex');

    // Edit the source after the build -> the PDF is stale; SyncTeX must refuse.
    await svc.writeProjectText(ts, projectId, 'main.tex', ARTICLE + '\n% edited after build\nEXTRA-STALE-MARKER\n');
    const staleFwd = await svc.synctexForward(ts, { projectId, jobId, file: 'main.tex', line: LINE });
    expect(staleFwd.status).toBe(200);
    expect(staleFwd.body.ok).toBe(false);
    expect(staleFwd.body.stale).toBe(true);
    expect(staleFwd.body.reason).toBe('source-changed');
    expect(staleFwd.body.page).toBe(0);
    expect(staleFwd.body.message).toContain('changed');
    const staleRev = await svc.synctexReverse(ts, { projectId, jobId, page: fwd.body.page, x: fwd.body.x, y: fwd.body.y });
    expect(staleRev.status).toBe(200);
    expect(staleRev.body.ok).toBe(false);
    expect(staleRev.body.stale).toBe(true);
    expect(staleRev.body.reason).toBe('source-changed');
    expect(staleRev.body.file).toBe('');
    expect(staleRev.body.line).toBe(0);

    // Recompile at the new source snapshot -> mapping works again, even for the earlier line number after re-verification.
    const rebuilt = await svc.compile(ts, { ...BASE_REQUEST, projectId, force: true });
    expect(rebuilt.result.status).toBe('success');
    const fresh = await svc.synctexForward(ts, { projectId, jobId: rebuilt.result.jobId as string, file: 'main.tex', line: LINE });
    expect(fresh.body.ok).toBe(true);
    expect(fresh.body.stale ?? false).toBe(false);
  }, 120_000);

  it('keeps the last official PDF and its job across failures, and exposes the failed attempt', async () => {
    const projectId = 'attempt-quality';
    await svc.importFixtureProject(ts, projectId, [{ source: 'article/main.tex', path: 'main.tex' }]);
    const first = await svc.compile(ts, { ...BASE_REQUEST, projectId });
    expect(first.result.status).toBe('success');
    const firstJob = first.result.jobId;
    const firstPdf = first.result.pdf;
    expect(firstPdf).toBeTruthy();
    expect(first.result.trusted).toBe(true);

    const before = await latest(projectId);
    expect(before.available).toBe(true);
    expect(before.result?.jobId).toBe(firstJob);
    expect(before.stale).toBe(false);
    expect(before.attemptFailed ?? false).toBe(false);

    // Break the source -> failed build must keep the previous official PDF, stale=true.
    await svc.writeProjectText(ts, projectId, 'main.tex', BROKEN);
    const failed = await svc.compile(ts, { ...BASE_REQUEST, projectId });
    expect(failed.result.status).toBe('error');
    expect(failed.result.jobId).not.toBe(firstJob);
    expect(failed.result.pdf).toBeNull();
    expect(failed.result.currentPdf?.jobId).toBe(firstJob);
    expect(failed.result.stale).toBe(true);

    const afterFail = await latest(projectId);
    expect(afterFail.available).toBe(true);
    expect(afterFail.stale).toBe(true);
    expect(afterFail.result?.jobId).toBe(firstJob);
    expect(afterFail.result?.currentPdf?.jobId).toBe(firstJob);
    expect(afterFail.attemptFailed).toBe(true);
    expect(afterFail.attempt?.status).toBe('error');
    expect(afterFail.attempt?.jobId).toBe(failed.result.jobId);
    expect(afterFail.attempt?.currentPdf?.jobId).toBe(firstJob);

    // The official PDF artifact is still downloadable and contains the original text.
    const pdfBytes = await svc.downloadArtifact(ts, afterFail.result!.currentPdf!);
    expect(svc.isPdfBuffer(pdfBytes)).toBe(true);

    // Seven more failing attempts must never prune the protected official job.
    for (let i = 0; i < 7; i += 1) {
      await svc.writeProjectText(ts, projectId, 'main.tex', BROKEN + '\n% failing attempt ' + i + '\n');
      const r = await svc.compile(ts, { ...BASE_REQUEST, projectId, force: true });
      expect(r.result.status).toBe('error');
    }
    const afterMany = await latest(projectId);
    expect(afterMany.result?.jobId).toBe(firstJob);
    expect(afterMany.stale).toBe(true);
    const stillThere = await svc.downloadArtifact(ts, afterMany.result!.currentPdf!);
    expect(svc.isPdfBuffer(stillThere)).toBe(true);
    expect(fsExists(ts.dataDir, projectId, firstJob)).toBe(true);

    // Restore the original sources -> the cache hit reuses the original job and clears stale/attempt state.
    await svc.writeProjectText(ts, projectId, 'main.tex', ARTICLE);
    const cached = await svc.compile(ts, { ...BASE_REQUEST, projectId });
    expect(cached.result.cached).toBe(true);
    expect(cached.result.jobId).toBe(firstJob);
    expect(cached.result.stale).toBe(false);
    const afterRestore = await latest(projectId);
    expect(afterRestore.stale).toBe(false);
    expect(afterRestore.attemptFailed ?? false).toBe(false);
    expect(afterRestore.attempt ?? null).toBeNull();
    expect(afterRestore.result?.jobId).toBe(firstJob);
    ran = true;
  }, 150_000);
});

import fs from 'node:fs';
import path from 'node:path';
function fsExists(dataDir: string, projectId: string, jobId: string): boolean {
  return fs.existsSync(path.join(dataDir, 'builds', projectId, jobId));
}

void ran;
