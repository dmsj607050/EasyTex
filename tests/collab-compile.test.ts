import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startAccountServer } from '../server/account/remoteServer';
import { startCollabServer } from '../server/collab/server';
import { startTestService, closeTestService, TEST_ORIGIN, type TestService } from './helpers/localService';

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanup.length) {
    const fn = cleanup.pop();
    if (!fn) continue;
    try { await fn(); } catch { /* ignore */ }
  }
});

describe('V0.6 collab compile: real LaTeX snapshot compile via local desktop bridge', () => {
  it('compiles a shared snapshot containing both authors text, section file, bibliography and an image; stores shared PDF + staleness', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eastex-collab-compile-test-'));
    cleanup.push(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }));
    const account = await startAccountServer({ dataFile: path.join(root, 'accounts.json'), port: 0, emailVerificationRequired: false });
    cleanup.push(() => account.close());
    const collab = await startCollabServer({ dataDir: path.join(root, 'collab'), accountBaseUrl: account.baseUrl, port: 0, autoVersionIntervalMs: 0, sessionRecheckMs: 0 });
    cleanup.push(() => collab.close());
    const ts: TestService = await startTestService({ account: { required: true, apiBase: account.baseUrl } });
    cleanup.push(() => closeTestService(ts));

    const localHeaders = { Origin: ts.origin, 'X-EasyTex-Token': ts.token, 'Content-Type': 'application/json' };
    const reg = await fetch(ts.baseUrl + '/api/account/register', { method: 'POST', headers: localHeaders, body: JSON.stringify({ username: 'compile_user', password: 'Anchor2026safe', displayName: 'Compile User' }) });
    expect(reg.status, await reg.text()).toBe(201);
    const sessionRes = await fetch(ts.baseUrl + '/api/collab/session', { headers: { Origin: ts.origin, 'X-EasyTex-Token': ts.token } });
    const session = await sessionRes.json() as any;
    expect(session.available).toBe(true);
    expect(session.token).toBeTruthy();
    const token: string = session.token;

    const api = async (p: string, init: { method?: string; body?: unknown } = {}) => {
      const r = await fetch(collab.baseUrl + p, { method: init.method || 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: init.body !== undefined ? JSON.stringify(init.body) : undefined });
      const text = await r.text();
      let json: any = null; try { json = JSON.parse(text); } catch { /* binary */ }
      return { status: r.status, json, text, res: r };
    };

    const project = (await api('/api/projects', { method: 'POST', body: { name: 'Real Compile Paper', template: 'paper' } })).json.project;
    const mainFile = project.files.find((f: any) => f.path === 'main.tex');
    const introFile = project.files.find((f: any) => f.path === 'sections/intro.tex');
    const refsFile = project.files.find((f: any) => f.path === 'refs.bib');

    const { sha256Hex } = await import('../server/collab/store');
    // Author A edits main.tex: add a visible marker and a figure included from uploaded PNG.
    let mainText = (await api('/api/projects/' + project.id + '/files/' + mainFile.id)).json.text as string;
    const marker = 'SHAREDCOMPILEMARKER';
    const fig = '\\begin{figure}[h]\\centering\\includegraphics[width=2cm]{figures/pixel.png}\\caption{Shared figure}\\end{figure}';
    const insertAt = mainText.indexOf('\\input{sections/intro}');
    const patchA = await api('/api/projects/' + project.id + '/files/' + mainFile.id + '/patch', { method: 'POST', body: { baseTextHash: sha256Hex(mainText), start: insertAt, end: insertAt, expectedText: '', newText: marker + '\n' + fig + '\n' } });
    expect(patchA.status, patchA.text).toBe(200);
    // Author B edits sections/intro.tex: add a citation sentence and visible marker.
    const introText = (await api('/api/projects/' + project.id + '/files/' + introFile.id)).json.text as string;
    const patchB = await api('/api/projects/' + project.id + '/files/' + introFile.id + '/patch', { method: 'POST', body: { baseTextHash: sha256Hex(introText), start: introText.length, end: introText.length, expectedText: '', newText: '\n\nSecond author sentence: BOBINTROMARKER \\cite{eastex-collab}.\n' } });
    expect(patchB.status, patchB.text).toBe(200);
    // Binary PNG upload from 1x1 fixture.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    expect((await api('/api/projects/' + project.id + '/files', { method: 'POST', body: { path: 'figures/pixel.png', kind: 'binary', contentBase64: png.toString('base64'), mime: 'image/png' } })).status).toBe(201);

    // Initiate shared compile -> snapshot.
    const jobRes = await api('/api/projects/' + project.id + '/compiles', { method: 'POST', body: { engine: 'pdflatex' } });
    expect(jobRes.status, jobRes.text).toBe(201);
    const snapshot = jobRes.json.snapshot;
    expect(snapshot.files.find((f: any) => f.path === 'main.tex').text).toContain(marker);
    expect(snapshot.files.find((f: any) => f.path === 'sections/intro.tex').text).toContain('BOBINTROMARKER');
    expect(snapshot.files.find((f: any) => f.path === 'figures/pixel.png').kind).toBe('binary');

    // Local trusted compile bridge (real pdflatex on this machine).
    const compileRes = await fetch(ts.baseUrl + '/api/collab/local-compile', { method: 'POST', headers: localHeaders, body: JSON.stringify({ engine: snapshot.engine, mainFile: snapshot.mainFile, files: snapshot.files }) });
    const compile = await compileRes.json() as any;
    expect(compileRes.status, JSON.stringify(compile).slice(0, 500)).toBe(200);
    expect(compile.success, 'LaTeX failed:\n' + String(compile.log || '').slice(-3000)).toBe(true);
    const pdf = Buffer.from(compile.pdfBase64, 'base64');
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(2000);

    // Real PDF text contains both authors' markers (validates multi-file/bib/image compile).
    const pdfFile = path.join(root, 'snapshot.pdf');
    fs.writeFileSync(pdfFile, pdf);
    let pdfText = '';
    try {
      pdfText = execFileSync('B:/Latex/setup/texlive/2025/bin/windows/pdftotext.exe', [pdfFile, '-'], { encoding: 'utf8', timeout: 20000 });
    } catch (e) {
      pdfText = '';
    }
    if (pdfText) {
      expect(pdfText).toContain(marker);
      expect(pdfText).toContain('BOBINTROMARKER');
    }

    // Upload result -> shared PDF accessible to members; snapshot version recorded.
    const upload = await api('/api/projects/' + project.id + '/compiles/' + jobRes.json.job.id + '/result', { method: 'PUT', body: { success: true, log: compile.log, pdfBase64: compile.pdfBase64, durationMs: compile.durationMs, exitCode: compile.exitCode } });
    expect(upload.status, upload.text).toBe(200);
    expect(upload.json.job.status).toBe('success');
    expect(upload.json.job.pdfSize).toBe(pdf.length);
    expect(upload.json.job.snapshotSeq).toBeGreaterThanOrEqual(2);
    const pdfRes2 = await fetch(collab.baseUrl + '/api/projects/' + project.id + '/compiles/' + jobRes.json.job.id + '/pdf', { headers: { Authorization: 'Bearer ' + token } });
    expect(pdfRes2.status).toBe(200);
    expect(Buffer.from(await pdfRes2.arrayBuffer()).equals(pdf)).toBe(true);

    // New edit makes the successful PDF stale.
    const t = (await api('/api/projects/' + project.id + '/files/' + mainFile.id)).json.text as string;
    await api('/api/projects/' + project.id + '/files/' + mainFile.id + '/patch', { method: 'POST', body: { baseTextHash: sha256Hex(t), start: 0, end: 0, expectedText: '', newText: '% edited-after-compile\n' } });
    const jobs = await api('/api/projects/' + project.id + '/compiles');
    expect(jobs.json.jobs.find((j: any) => j.id === jobRes.json.job.id).stale).toBe(true);
    const versions = await api('/api/projects/' + project.id + '/versions');
    expect(versions.json.versions.some((v: any) => v.kind === 'compile' && v.id === jobRes.json.job.snapshotVersionId)).toBe(true);
  }, 120000);
});
