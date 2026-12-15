/* ============================================================
 * EasyTex V0.2 — real LaTeX integration tests.
 *
 * Every compile in this suite runs the real local TeX Live installation
 * through server/app.ts (createLocalService + listenLocalService) on an
 * ephemeral loopback port with a temporary data directory. Nothing is mocked:
 * PDFs are parsed with pdfjs-dist, ZIPs with fflate and SyncTeX is exercised
 * through the real synctex CLI.
 *
 * If environment detection reports no usable TeX installation the whole suite
 * is skipped with a clear console warning instead of pretending to pass.
 * ============================================================ */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { afterAll, describe, expect, it } from 'vitest';
import type {
  ApiErrorBody,
  AuthResponse,
  CompileArtifact,
  CompileLatestResponse,
  CompileResult,
  ImportFileInput,
  LatexDiagnostic,
  LatexEnvironment,
  ProjectFileEntry,
  SyncForwardResult,
  SyncReverseResult,
  WriteFileResult,
} from '../shared/contracts';
import { detectMainFile } from '../shared/fileTypes';
import { detectLatexEnvironment } from '../server/environment';
import type { PaperTable } from '@/types';
import { generateTableLatex } from '@/modules/editor/smart-table/latex';
import { replaceTableMarkerBlock } from '@/modules/editor/editorUtils';
import * as svc from './helpers/localService';
import {
  countPdfImagePaints,
  extractPdfText,
  findTextItem,
  findTextItems,
  lineSpanFor,
  pageInfo,
  type PdfDocumentText,
} from './helpers/pdf';

/* ------------------------------------------------------------------ */
/* Suite bootstrap (top-level await: detection decides skip vs run)    */
/* ------------------------------------------------------------------ */

const service = await svc.startTestService();
const detected = await detectLatexEnvironment(
  { port: service.port, allowedOrigins: service.allowedOrigins },
  { force: true },
);

const missingPrereqs: string[] = [];
if (!detected.canCompile) missingPrereqs.push('canCompile=false');
for (const tool of ['latexmk', 'pdflatex', 'xelatex', 'lualatex', 'bibtex', 'biber', 'synctex', 'kpsewhich'] as const) {
  if (!detected.tools[tool].available) missingPrereqs.push(tool + ' missing');
}
if (!detected.canSynctex) missingPrereqs.push('canSynctex=false');
if (!detected.bibliography.bibtex) missingPrereqs.push('bibtex unavailable');
if (!detected.bibliography.biber) missingPrereqs.push('biber unavailable');
const realLatexReady = missingPrereqs.length === 0;

if (!realLatexReady) {
  console.warn(
    '[real-compile] SKIPPED: no usable TeX Live installation for the real LaTeX integration suite (' +
      missingPrereqs.join(', ') +
      '). Detected distribution: ' +
      (detected.distribution ?? 'none') +
      '. Install TeX Live with pdflatex/xelatex/lualatex/bibtex/biber/synctex to run these tests.',
  );
  await svc.closeTestService(service);
}

const describeReal = realLatexReady ? describe : describe.skip;

/* ------------------------------------------------------------------ */
/* Shared assertion helpers                                            */
/* ------------------------------------------------------------------ */

function requirePdf(result: CompileResult): CompileArtifact {
  if (!result.pdf) {
    throw new Error('Expected a PDF artifact, but compile status was ' + result.status + ' with pdf=null');
  }
  return result.pdf;
}

function requireItem(doc: PdfDocumentText, needle: string) {
  const item = findTextItem(doc, needle);
  if (!item) {
    throw new Error(
      'No PDF text item containing ' + JSON.stringify(needle) + '. First 400 chars: ' + doc.text.slice(0, 400),
    );
  }
  return item;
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

function expectValidPdf(buffer: Buffer, artifact?: CompileArtifact): void {
  expect(buffer.length).toBeGreaterThan(1000);
  expect(buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  if (artifact) expect(buffer.length).toBe(artifact.size);
}

/** Conservative diagnostic contract: only reliable diagnostics may carry file/line. */
function assertConservativeLocations(diagnostics: LatexDiagnostic[]): void {
  for (const diagnostic of diagnostics) {
    if (diagnostic.reliable) {
      expect(diagnostic.file, 'reliable diagnostic ' + diagnostic.id + ' must carry a file').toBeTruthy();
      expect(diagnostic.line, 'reliable diagnostic ' + diagnostic.id + ' must carry a line').toBeGreaterThanOrEqual(1);
    } else {
      expect(diagnostic.file, 'unreliable diagnostic ' + diagnostic.id + ' must not fabricate a file').toBeUndefined();
      expect(diagnostic.line, 'unreliable diagnostic ' + diagnostic.id + ' must not fabricate a line').toBeUndefined();
    }
  }
}

function logTexts(result: CompileResult): string[] {
  return result.logs.map((line) => line.text);
}

async function fetchArtifactBytes(ts: svc.TestService, url: string): Promise<Buffer> {
  const res = await svc.api(ts, url);
  expect(res.status).toBe(200);
  return Buffer.from(await res.arrayBuffer());
}

/* ------------------------------------------------------------------ */
/* The suites                                                          */
/* ------------------------------------------------------------------ */

describeReal('EasyTex V0.2 real LaTeX integration', () => {
  afterAll(async () => {
    await svc.closeTestService(service);
  });

  /* ================================================================ */
  /* 1. Environment detection                                          */
  /* ================================================================ */
  describe('1. Environment detection', () => {
    it('detects TeX Live 2025 with every required tool, engine, package and the shell-escape policy', async () => {
      const health = await svc.apiJson<{ ok: boolean; service: { name: string; version: string; protocol: number; port: number } }>(
        service,
        '/api/health',
      );
      expect(health.status).toBe(200);
      expect(health.body.ok).toBe(true);
      expect(health.body.service.name).toBe('eastex-local-latex');
      expect(health.body.service.port).toBe(service.port);

      const response = await svc.apiJson<LatexEnvironment>(service, '/api/environment');
      expect(response.status).toBe(200);
      const env = response.body;

      expect(env.ok).toBe(true);
      expect(env.distribution).toBe('TeX Live 2025');
      expect(env.os.platform).toBe(process.platform);
      expect(Number.isFinite(Date.parse(env.detectedAt))).toBe(true);

      // All tools resolve to real executables on disk.
      const toolNames = ['latexmk', 'pdflatex', 'xelatex', 'lualatex', 'bibtex', 'biber', 'synctex', 'kpsewhich'] as const;
      for (const name of toolNames) {
        const tool = env.tools[name];
        expect(tool.name).toBe(name);
        expect(tool.available, name + ' should be available').toBe(true);
        expect(tool.path, name + ' should report an executable path').toBeTruthy();
        expect(fs.existsSync(tool.path as string), name + ' path should exist: ' + tool.path).toBe(true);
      }
      for (const name of ['pdflatex', 'xelatex', 'lualatex', 'bibtex', 'biber', 'synctex', 'kpsewhich'] as const) {
        expect(env.tools[name].version, name + ' should report a version').toBeTruthy();
      }
      expect(env.tools.pdflatex.path).toMatch(/pdflatex/i);
      expect(env.tools.xelatex.path).toMatch(/xelatex/i);
      expect(env.tools.lualatex.path).toMatch(/lualatex/i);

      expect(env.engines).toEqual(['pdflatex', 'xelatex', 'lualatex']);
      expect(env.bibliography).toEqual({ bibtex: true, biber: true });
      expect(env.canCompile).toBe(true);
      expect(env.canSynctex).toBe(true);

      // Packages required by the committed fixtures must be present.
      for (const pkg of ['booktabs.sty', 'amsmath.sty', 'graphicx.sty', 'biblatex.sty', 'geometry.sty', 'amssymb.sty']) {
        const info = env.packages?.[pkg];
        expect(info, pkg + ' should be probed').toBeTruthy();
        expect(info?.available, pkg + ' should be installed').toBe(true);
        expect(info?.path, pkg + ' should resolve to a path').toBeTruthy();
        expect(fs.existsSync(info?.path as string), pkg + ' path should exist').toBe(true);
      }

      // Service policy: token auth, allowlisted origin, forced-off shell escape.
      expect(env.service.name).toBe('eastex-local-latex');
      expect(env.service.version).toBe('0.2.0');
      expect(env.service.protocol).toBe(1);
      expect(env.service.port).toBe(service.port);
      expect(env.service.auth).toBe('token');
      expect(env.service.shellEscape).toBe('disabled');
      expect(env.service.allowedOrigins).toEqual([svc.TEST_ORIGIN]);
      expect(env.service.limits.maxConcurrentJobs).toBeGreaterThanOrEqual(1);
      expect(env.service.limits.defaultTimeoutMs).toBeGreaterThanOrEqual(5000);
      expect(env.service.limits.maxTimeoutMs).toBeGreaterThanOrEqual(env.service.limits.defaultTimeoutMs);
      expect(env.service.limits.maxFileBytes).toBeGreaterThan(0);
      // The environment payload never leaks the session token.
      expect(JSON.stringify(env)).not.toContain(service.token);
    });
  });

  /* ================================================================ */
  /* 2. Security / auth                                                */
  /* ================================================================ */
  describe('2. Security and authentication', () => {
    it('issues tokens only to allowlisted origins and rejects missing/invalid credentials', async () => {
      // --- Auth endpoint -------------------------------------------------
      const authRes = await svc.api(service, '/api/auth', { method: 'POST', token: null });
      expect(authRes.status).toBe(200);
      expect(authRes.headers.get('access-control-allow-origin')).toBe(svc.TEST_ORIGIN);
      const auth = (await authRes.json()) as AuthResponse;
      expect(auth.token).toMatch(/^[0-9a-f]{64}$/);
      expect(auth.token).toBe(service.token);
      expect(Number.isFinite(Date.parse(auth.expiresAt))).toBe(true);
      expect(Date.parse(auth.expiresAt)).toBeGreaterThan(Date.now());
      expect(auth.service).toMatchObject({ name: 'eastex-local-latex', version: '0.2.0', protocol: 1, port: service.port });

      // A second service instance gets a different random session token.
      const second = await svc.startTestService();
      try {
        expect(second.token).not.toBe(service.token);
        expect(second.port).not.toBe(service.port);
      } finally {
        await svc.closeTestService(second);
      }

      const evilOrigin = await svc.apiJson<ApiErrorBody>(service, '/api/auth', {
        method: 'POST',
        token: null,
        origin: 'http://evil.example',
      });
      expect(evilOrigin.status).toBe(403);
      expect(svc.errorCode(evilOrigin.body)).toBe('forbidden-origin');

      // A loopback origin on a port that is NOT in the allowlist is rejected too.
      const otherPortOrigin = await svc.apiJson<ApiErrorBody>(service, '/api/auth', {
        method: 'POST',
        token: null,
        origin: 'http://127.0.0.1:4173',
      });
      expect(otherPortOrigin.status).toBe(403);
      expect(svc.errorCode(otherPortOrigin.body)).toBe('forbidden-origin');

      // Browsers must send an Origin/Referer for the token endpoint.
      const noOriginAuth = await svc.apiJson<ApiErrorBody>(service, '/api/auth', { method: 'POST', token: null, origin: null });
      expect(noOriginAuth.status).toBe(403);
      expect(svc.errorCode(noOriginAuth.body)).toBe('missing-origin');

      // --- Protected APIs ------------------------------------------------
      const noToken = await svc.apiJson<ApiErrorBody>(service, '/api/environment', { token: null });
      expect(noToken.status).toBe(401);
      expect(svc.errorCode(noToken.body)).toBe('unauthorized');

      const badToken = await svc.apiJson<ApiErrorBody>(service, '/api/environment', { token: 'f'.repeat(64) });
      expect(badToken.status).toBe(401);
      expect(svc.errorCode(badToken.body)).toBe('unauthorized');

      const wrongLengthToken = await svc.apiJson<ApiErrorBody>(service, '/api/environment', { token: 'abc123' });
      expect(wrongLengthToken.status).toBe(401);
      expect(svc.errorCode(wrongLengthToken.body)).toBe('unauthorized');

      const evilWithToken = await svc.apiJson<ApiErrorBody>(service, '/api/environment', { origin: 'http://evil.example' });
      expect(evilWithToken.status).toBe(403);
      expect(svc.errorCode(evilWithToken.body)).toBe('forbidden-origin');

      const healthNoToken = await svc.apiJson<ApiErrorBody>(service, '/api/health', { token: null });
      expect(healthNoToken.status).toBe(401);
      expect(svc.errorCode(healthNoToken.body)).toBe('unauthorized');

      // Local non-browser clients may omit Origin when they present the bearer token.
      const noOriginWithToken = await svc.apiJson<LatexEnvironment>(service, '/api/environment', { origin: null });
      expect(noOriginWithToken.status).toBe(200);
      expect(noOriginWithToken.body.ok).toBe(true);

      // CORS preflight for an allowlisted origin advertises the token header.
      const preflight = await svc.api(service, '/api/compile', {
        method: 'OPTIONS',
        token: null,
        headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-easytex-token' },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-allow-origin')).toBe(svc.TEST_ORIGIN);
      expect(preflight.headers.get('access-control-allow-headers') ?? '').toContain('X-EasyTex-Token');

      // Disallowed origins never receive CORS approval.
      const evilPreflight = await svc.api(service, '/api/compile', { method: 'OPTIONS', token: null, origin: 'http://evil.example' });
      expect(evilPreflight.headers.get('access-control-allow-origin')).toBeNull();
    });

    it('rejects traversal, absolute paths, drive letters and unsupported extensions on filesystem routes', async () => {
      const projectId = 'security-paths';
      const importResult = await svc.importFiles(service, projectId, [
        { path: 'main.tex', text: svc.readFixture('article/main.tex') },
        { path: 'notes/ok.md', text: 'safe notes' },
        { path: 'main.tex', text: 'duplicate should be skipped' },
        { path: '../evil.tex', text: 'evil' },
        { path: 'nested/../../evil.tex', text: 'evil' },
        { path: '/abs.tex', text: 'evil' },
        { path: 'C:/x.tex', text: 'evil' },
        { path: 'C:\\x.tex', text: 'evil' },
        { path: 'evil.exe', text: 'MZ' },
        { path: '.DS_Store', text: 'junk' },
        { path: '__MACOSX/._main.tex', text: 'junk' },
        { path: '', text: 'empty' },
      ]);
      expect(importResult.imported.map((entry) => entry.path).sort()).toEqual(['main.tex', 'notes/ok.md']);
      const skipped = new Map(importResult.skipped.map((item) => [item.path, item.reason]));
      expect(skipped.get('main.tex')).toBe('duplicate');
      // Leading-dot paths are rejected as junk before segment validation; nested traversal hits unsafe-segment.
      expect(skipped.get('../evil.tex')).toBe('junk');
      expect(skipped.get('nested/../../evil.tex')).toBe('unsafe-segment');
      expect(skipped.get('/abs.tex')).toBe('absolute-path');
      expect(skipped.get('C:/x.tex')).toBe('drive-letter');
      expect(skipped.get('C:\\x.tex')).toBe('drive-letter');
      expect(skipped.get('evil.exe')).toBe('unsupported-extension');
      expect(skipped.get('.DS_Store')).toBe('junk');
      expect(skipped.get('__MACOSX/._main.tex')).toBe('junk');
      expect(skipped.get('')).toBe('empty-path');

      // Every mutating/reading FS route rejects unsafe paths with HTTP 400 + reason.
      const badPaths: Array<[string, string]> = [
        ['../evil.tex', 'unsafe-segment'],
        ['nested/../../evil.tex', 'unsafe-segment'],
        ['/abs.tex', 'absolute-path'],
        ['C:/x.tex', 'drive-letter'],
        ['C:\\x.tex', 'drive-letter'],
        ['evil.exe', 'unsupported-extension'],
        ['dir/evil.exe', 'unsupported-extension'],
        ['bad\u0000.tex', 'invalid-characters'],
      ];
      for (const [badPath, reason] of badPaths) {
        const put = await svc.apiJson<ApiErrorBody>(service, '/api/fs/projects/' + projectId + '/file', {
          method: 'PUT',
          body: { path: badPath, text: 'attempt' },
        });
        expect(put.status, 'PUT ' + badPath).toBe(400);
        expect(svc.errorCode(put.body)).toBe('invalid-path');
        expect(svc.errorMessage(put.body) ?? '').toContain(reason);
      }

      const encodedTraversal = encodeURIComponent('../evil.tex');
      for (const pathname of [
        '/api/fs/projects/' + projectId + '/file?text=1&path=' + encodedTraversal,
        '/api/fs/projects/' + projectId + '/file?path=' + encodedTraversal,
        '/api/fs/projects/' + projectId + '/file?text=1&path=' + encodeURIComponent('/abs.tex'),
        '/api/fs/projects/' + projectId + '/file?text=1&path=' + encodeURIComponent('C:/x.tex'),
      ]) {
        const res = await svc.apiJson<ApiErrorBody>(service, pathname);
        expect(res.status, pathname).toBe(400);
        expect(svc.errorCode(res.body)).toBe('invalid-path');
      }

      const deleteTraversal = await svc.apiJson<ApiErrorBody>(
        service,
        '/api/fs/projects/' + projectId + '/file?path=' + encodedTraversal,
        { method: 'DELETE' },
      );
      expect(deleteTraversal.status).toBe(400);
      expect(svc.errorCode(deleteTraversal.body)).toBe('invalid-path');

      for (const body of [
        { from: 'main.tex', to: '../evil.tex' },
        { from: '../evil.tex', to: 'safe.tex' },
        { from: 'main.tex', to: '/abs.tex' },
        { from: 'main.tex', to: 'C:/x.tex' },
        { from: 'main.tex', to: 'evil.exe' },
      ]) {
        const res = await svc.apiJson<ApiErrorBody>(service, '/api/fs/projects/' + projectId + '/rename', {
          method: 'POST',
          body,
        });
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(svc.errorCode(res.body)).toBe('invalid-path');
      }

      // Project id traversal is rejected before any filesystem access.
      for (const pathname of [
        '/api/fs/projects/..%2F..%2Fetc/files',
        '/api/fs/projects/bad%20id/files',
        '/api/fs/projects/..%2Fetc',
      ]) {
        const res = await svc.apiJson<ApiErrorBody>(service, pathname, pathname.endsWith('etc') ? { method: 'DELETE' } : {});
        expect(res.status, pathname).toBe(400);
        expect(svc.errorCode(res.body)).toBe('invalid-project-id');
      }

      // Nothing escaped the project directory and the original files are intact.
      const files = await svc.listProjectFiles(service, projectId);
      expect(files.map((file) => file.path).sort()).toEqual(['main.tex', 'notes/ok.md']);
      expect(await svc.readProjectText(service, projectId, 'notes/ok.md')).toBe('safe notes');

      const escapedCandidates = [
        path.join(service.dataDir, 'evil.tex'),
        path.join(service.dataDir, 'projects', 'evil.tex'),
        path.join(service.dataDir, 'projects', projectId, '..', 'evil.tex'),
        path.join(service.dataDir, 'x.tex'),
        path.join(service.dataDir, 'evil.exe'),
        path.join(service.dataDir, 'abs.tex'),
        path.join(service.dataDir, 'projects', 'bad id'),
        path.join(process.cwd(), 'evil.tex'),
        path.join(process.cwd(), 'evil.exe'),
      ];
      for (const candidate of escapedCandidates) {
        expect(fs.existsSync(candidate), 'must not exist: ' + candidate).toBe(false);
      }
      expect(
        svc.listFilesRecursive(service.dataDir).filter((file) => /(?:^|[\\/])(?:evil|abs|x)\.(?:tex|exe)$/i.test(file)),
      ).toEqual([]);
    });

    it('forces shell escape off for a \\write18 payload', async () => {
      const projectId = 'security-shell-escape';
      await svc.importFixtureProject(service, projectId, [{ source: 'security/shell-escape.tex', path: 'main.tex' }]);

      const run = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      const result = run.result;

      // The document may fail or succeed depending on TeX's write18 handling, but
      // it must never execute the shell command.
      expect(['success', 'warning', 'error']).toContain(result.status);
      expect(result.engine).toBe('pdflatex');
      expect(result.projectId).toBe(projectId);
      expect(result.mainFile).toBe('main.tex');

      const texts = logTexts(result);
      expect(texts.some((text) => /Shell escape: disabled \(forced\)/.test(text))).toBe(true);
      expect(texts.some((text) => /\[EasyTex\] Pass 1\/3 — pdfLaTeX main\.tex/.test(text))).toBe(true);

      // The payload would create pwned.txt if shell escape were active.
      const workspacePwned = path.join(process.cwd(), 'pwned.txt');
      const dataPwned = svc.listFilesRecursive(service.dataDir).filter((file) => /pwned/i.test(path.basename(file)));
      const fixturePwned = svc.listFilesRecursive(svc.FIXTURES_DIR).filter((file) => /pwned/i.test(path.basename(file)));
      expect(dataPwned).toEqual([]);
      expect(fixturePwned).toEqual([]);
      expect(fs.existsSync(workspacePwned)).toBe(false);
      expect(fs.existsSync(path.join(service.dataDir, 'pwned.txt'))).toBe(false);
      expect(fs.existsSync(path.join(service.dataDir, 'projects', projectId, 'pwned.txt'))).toBe(false);

      // The project itself only contains the source file; no shell side effects.
      const projectFiles = await svc.listProjectFiles(service, projectId);
      expect(projectFiles.map((file) => file.path)).toEqual(['main.tex']);

      if (result.ok) {
        const pdf = requirePdf(result);
        const bytes = await svc.downloadArtifact(service, pdf);
        expectValidPdf(bytes, pdf);
      }
      // The build output directory must not contain a pwned.txt either.
      const buildFiles = svc.listFilesRecursive(path.join(service.dataDir, 'builds', projectId));
      expect(buildFiles.filter((file) => /pwned/i.test(path.basename(file)))).toEqual([]);
    });
  });

  /* ================================================================ */
  /* 3. Real project filesystem                                        */
  /* ================================================================ */
  describe('3. Real project filesystem', () => {
    it('imports nested files, lists/reads/writes, moves across directories and deletes', async () => {
      const projectId = 'fs-project';
      const articleText = svc.readFixture('article/main.tex');
      const pngBytes = svc.readFixtureBytes('assets/figure.png');
      const pdfBytes = svc.readFixtureBytes('assets/figure.pdf');
      const introText = '\\section{Intro}\nFS-INTRO-MARKER\n';
      const clsText = '% EasyTex fixture class\n\\ProvidesClass{custom}\n';
      const styText = '% EasyTex fixture style\n\\ProvidesPackage{custom}\n';
      const bibText = '@article{fsref,\n  title = {{FS Reference}},\n  author = {Tester, File},\n  year = {2026}\n}\n';
      const tableText = '% table mirror\n';
      const readmeText = '# FS readme\n';

      const importResult = await svc.importFiles(service, projectId, [
        { path: 'main.tex', text: articleText },
        { path: 'sections/intro.tex', text: introText },
        { path: 'classes/custom.cls', text: clsText },
        { path: 'styles/custom.sty', text: styText },
        { path: 'bib/references.bib', text: bibText },
        { path: 'tables/results.tex', text: tableText },
        { path: 'notes/readme.md', text: readmeText },
        { path: 'figures/figure.png', base64: pngBytes.toString('base64'), mime: 'image/png' },
        { path: 'figures/figure.pdf', base64: pdfBytes.toString('base64'), mime: 'application/pdf' },
        { path: 'main.tex', text: 'duplicate ignored' },
        { path: '../evil.tex', text: 'evil' },
        { path: 'evil.exe', text: 'MZ' },
        { path: '.DS_Store', text: 'junk' },
      ]);

      const expectedPaths = [
        'bib/references.bib',
        'classes/custom.cls',
        'figures/figure.pdf',
        'figures/figure.png',
        'main.tex',
        'notes/readme.md',
        'sections/intro.tex',
        'styles/custom.sty',
        'tables/results.tex',
      ];
      expect(importResult.imported.map((entry) => entry.path).sort()).toEqual(expectedPaths);
      const skipped = new Map(importResult.skipped.map((item) => [item.path, item.reason]));
      expect(skipped.get('main.tex')).toBe('duplicate');
      expect(skipped.get('../evil.tex')).toBe('junk');
      expect(skipped.get('evil.exe')).toBe('unsupported-extension');
      expect(skipped.get('.DS_Store')).toBe('junk');
      expect(importResult.imported.find((entry) => entry.path === 'main.tex')?.kind).toBe('tex');
      expect(importResult.imported.find((entry) => entry.path === 'figures/figure.png')?.kind).toBe('image');

      // --- listFiles -----------------------------------------------------
      const files = await svc.listProjectFiles(service, projectId);
      expect(files.map((file) => file.path)).toEqual(expectedPaths);
      const byPath = new Map(files.map((file) => [file.path, file]));
      expect(byPath.get('main.tex')).toMatchObject({
        path: 'main.tex',
        kind: 'tex',
        mime: 'text/plain; charset=utf-8',
        size: Buffer.byteLength(articleText, 'utf8'),
        encoding: 'utf8',
      });
      expect(byPath.get('bib/references.bib')).toMatchObject({ kind: 'bib', mime: 'text/x-bibtex; charset=utf-8', encoding: 'utf8' });
      expect(byPath.get('classes/custom.cls')).toMatchObject({ kind: 'cls', encoding: 'utf8' });
      expect(byPath.get('styles/custom.sty')).toMatchObject({ kind: 'sty', encoding: 'utf8' });
      expect(byPath.get('notes/readme.md')).toMatchObject({ kind: 'md', mime: 'text/markdown; charset=utf-8', encoding: 'utf8' });
      expect(byPath.get('figures/figure.png')).toMatchObject({
        kind: 'image',
        mime: 'image/png',
        encoding: 'base64',
        size: pngBytes.length,
      });
      expect(byPath.get('figures/figure.pdf')).toMatchObject({
        kind: 'pdf',
        mime: 'application/pdf',
        encoding: 'base64',
        size: pdfBytes.length,
      });
      for (const file of files) {
        expect(Number.isFinite(Date.parse(file.updatedAt)), 'updatedAt should be ISO for ' + file.path).toBe(true);
        expect(file.text).toBeUndefined();
      }

      // listFiles?text=1 includes text only for text kinds.
      const filesWithText = await svc.listProjectFiles(service, projectId, { text: true });
      const textByPath = new Map(filesWithText.map((file) => [file.path, file]));
      expect(textByPath.get('main.tex')?.text).toBe(articleText);
      expect(textByPath.get('classes/custom.cls')?.text).toBe(clsText);
      expect(textByPath.get('notes/readme.md')?.text).toBe(readmeText);
      expect(textByPath.get('figures/figure.png')?.text).toBeUndefined();
      expect(textByPath.get('figures/figure.pdf')?.text).toBeUndefined();

      // --- read -----------------------------------------------------------
      const introRead = await svc.apiJson<{ path: string; text: string }>(
        service,
        '/api/fs/projects/' + projectId + '/file?text=1&path=' + encodeURIComponent('sections/intro.tex'),
      );
      expect(introRead.status).toBe(200);
      expect(introRead.body).toEqual({ path: 'sections/intro.tex', text: introText });

      const pngRes = await svc.api(service, '/api/fs/projects/' + projectId + '/file?path=' + encodeURIComponent('figures/figure.png'));
      expect(pngRes.status).toBe(200);
      expect(pngRes.headers.get('content-type')).toBe('image/png');
      expect(Buffer.from(await pngRes.arrayBuffer()).equals(pngBytes)).toBe(true);

      const pdfRes = await svc.api(service, '/api/fs/projects/' + projectId + '/file?path=' + encodeURIComponent('figures/figure.pdf'));
      expect(pdfRes.status).toBe(200);
      expect(pdfRes.headers.get('content-type')).toBe('application/pdf');
      expect(Buffer.from(await pdfRes.arrayBuffer()).equals(pdfBytes)).toBe(true);

      const missingRead = await svc.apiJson<ApiErrorBody>(
        service,
        '/api/fs/projects/' + projectId + '/file?text=1&path=' + encodeURIComponent('sections/nope.tex'),
      );
      expect(missingRead.status).toBe(404);
      expect(svc.errorCode(missingRead.body)).toBe('file-not-found');

      // --- write ----------------------------------------------------------
      const newSection = await svc.writeProjectText(service, projectId, 'sections/new-section.tex', 'NEW-SECTION-MARKER\n');
      expect(newSection).toMatchObject({ path: 'sections/new-section.tex', kind: 'tex', encoding: 'utf8', size: 19 });
      expect(await svc.readProjectText(service, projectId, 'sections/new-section.tex')).toBe('NEW-SECTION-MARKER\n');

      const overwritten = await svc.writeProjectText(service, projectId, 'notes/readme.md', '# Updated readme\n');
      expect(overwritten.path).toBe('notes/readme.md');
      expect(await svc.readProjectText(service, projectId, 'notes/readme.md')).toBe('# Updated readme\n');

      const extraPng = await svc.apiJson<WriteFileResult>(service, '/api/fs/projects/' + projectId + '/file', {
        method: 'PUT',
        body: { path: 'figures/extra.png', base64: pngBytes.toString('base64'), mime: 'image/png' },
      });
      expect(extraPng.status).toBe(200);
      expect(extraPng.body.file).toMatchObject({ path: 'figures/extra.png', kind: 'image', mime: 'image/png', size: pngBytes.length });
      const extraPngRes = await svc.api(service, '/api/fs/projects/' + projectId + '/file?path=' + encodeURIComponent('figures/extra.png'));
      expect(Buffer.from(await extraPngRes.arrayBuffer()).equals(pngBytes)).toBe(true);

      const textRequired = await svc.apiJson<ApiErrorBody>(service, '/api/fs/projects/' + projectId + '/file', {
        method: 'PUT',
        body: { path: 'notes/no-text.txt' },
      });
      expect(textRequired.status).toBe(400);
      expect(svc.errorCode(textRequired.body)).toBe('text-required');

      const base64Required = await svc.apiJson<ApiErrorBody>(service, '/api/fs/projects/' + projectId + '/file', {
        method: 'PUT',
        body: { path: 'figures/no-base64.png', text: 'not binary' },
      });
      expect(base64Required.status).toBe(400);
      expect(svc.errorCode(base64Required.body)).toBe('base64-required');

      const badBase64 = await svc.apiJson<ApiErrorBody>(service, '/api/fs/projects/' + projectId + '/file', {
        method: 'PUT',
        body: { path: 'figures/bad.png', base64: 'definitely not base64!!!' },
      });
      expect(badBase64.status).toBe(400);
      expect(svc.errorCode(badBase64.body)).toBe('invalid-base64');

      const nulText = await svc.apiJson<ApiErrorBody>(service, '/api/fs/projects/' + projectId + '/file', {
        method: 'PUT',
        body: { path: 'notes/nul.txt', text: 'before\u0000after' },
      });
      expect(nulText.status).toBe(400);
      expect(svc.errorCode(nulText.body)).toBe('invalid-text');

      // --- rename / move across directories -------------------------------
      const moved = await svc.apiJson<{ file: ProjectFileEntry }>(service, '/api/fs/projects/' + projectId + '/rename', {
        method: 'POST',
        body: { from: 'notes/readme.md', to: 'docs/renamed.md' },
      });
      expect(moved.status).toBe(200);
      expect(moved.body.file).toMatchObject({ path: 'docs/renamed.md', kind: 'md' });
      expect(await svc.readProjectText(service, projectId, 'docs/renamed.md')).toBe('# Updated readme\n');
      expect((await svc.api(service, '/api/fs/projects/' + projectId + '/file?text=1&path=' + encodeURIComponent('notes/readme.md'))).status).toBe(404);

      const movedBinary = await svc.apiJson<{ file: ProjectFileEntry }>(service, '/api/fs/projects/' + projectId + '/rename', {
        method: 'POST',
        body: { from: 'figures/extra.png', to: 'assets/extra.png' },
      });
      expect(movedBinary.status).toBe(200);
      expect(movedBinary.body.file).toMatchObject({ path: 'assets/extra.png', kind: 'image', mime: 'image/png' });
      const movedBinaryRes = await svc.api(service, '/api/fs/projects/' + projectId + '/file?path=' + encodeURIComponent('assets/extra.png'));
      expect(Buffer.from(await movedBinaryRes.arrayBuffer()).equals(pngBytes)).toBe(true);
      expect((await svc.api(service, '/api/fs/projects/' + projectId + '/file?path=' + encodeURIComponent('figures/extra.png'))).status).toBe(404);

      const renameMissing = await svc.apiJson<ApiErrorBody>(service, '/api/fs/projects/' + projectId + '/rename', {
        method: 'POST',
        body: { from: 'docs/nope.md', to: 'docs/nope2.md' },
      });
      expect(renameMissing.status).toBe(404);
      expect(svc.errorCode(renameMissing.body)).toBe('file-not-found');

      const renameCollision = await svc.apiJson<ApiErrorBody>(service, '/api/fs/projects/' + projectId + '/rename', {
        method: 'POST',
        body: { from: 'docs/renamed.md', to: 'main.tex' },
      });
      expect(renameCollision.status).toBe(409);
      expect(svc.errorCode(renameCollision.body)).toBe('target-exists');
      expect(await svc.readProjectText(service, projectId, 'docs/renamed.md')).toBe('# Updated readme\n');

      // --- delete ---------------------------------------------------------
      const deleted = await svc.apiJson<{ ok: boolean; path: string }>(
        service,
        '/api/fs/projects/' + projectId + '/file?path=' + encodeURIComponent('sections/new-section.tex'),
        { method: 'DELETE' },
      );
      expect(deleted.status).toBe(200);
      expect(deleted.body).toEqual({ ok: true, path: 'sections/new-section.tex' });
      expect(
        (await svc.api(service, '/api/fs/projects/' + projectId + '/file?text=1&path=' + encodeURIComponent('sections/new-section.tex'))).status,
      ).toBe(404);

      const deleteMissing = await svc.apiJson<ApiErrorBody>(
        service,
        '/api/fs/projects/' + projectId + '/file?path=' + encodeURIComponent('sections/new-section.tex'),
        { method: 'DELETE' },
      );
      expect(deleteMissing.status).toBe(404);
      expect(svc.errorCode(deleteMissing.body)).toBe('file-not-found');

      const deleteMoved = await svc.apiJson<{ ok: boolean; path: string }>(
        service,
        '/api/fs/projects/' + projectId + '/file?path=' + encodeURIComponent('docs/renamed.md'),
        { method: 'DELETE' },
      );
      expect(deleteMoved.status).toBe(200);
      // Empty parent directories are pruned after delete.
      expect(fs.existsSync(path.join(service.dataDir, 'projects', projectId, 'docs'))).toBe(false);

      await svc.api(service, '/api/fs/projects/' + projectId + '/file?path=' + encodeURIComponent('assets/extra.png'), { method: 'DELETE' });
      expect(fs.existsSync(path.join(service.dataDir, 'projects', projectId, 'assets'))).toBe(false);

      const remaining = (await svc.listProjectFiles(service, projectId)).map((file) => file.path).sort();
      expect(remaining).toEqual([
        'bib/references.bib',
        'classes/custom.cls',
        'figures/figure.pdf',
        'figures/figure.png',
        'main.tex',
        'sections/intro.tex',
        'styles/custom.sty',
        'tables/results.tex',
      ]);
    });

    it('exports a ZIP preserving nested paths and bytes, and detects the main entry', async () => {
      const projectId = 'fs-export';
      const articleText = svc.readFixture('article/main.tex');
      const pngBytes = svc.readFixtureBytes('assets/figure.png');
      const pdfBytes = svc.readFixtureBytes('assets/figure.pdf');
      const introText = '\\section{Intro}\nINTRO-FOR-EXPORT\n';
      const readmeText = '# Export fixture\n';
      await svc.importFiles(service, projectId, [
        { path: 'main.tex', text: articleText },
        { path: 'sections/intro.tex', text: introText },
        { path: 'figures/figure.png', base64: pngBytes.toString('base64'), mime: 'image/png' },
        { path: 'figures/figure.pdf', base64: pdfBytes.toString('base64'), mime: 'application/pdf' },
        { path: 'notes/readme.md', text: readmeText },
      ]);

      const exportRes = await svc.api(service, '/api/fs/projects/' + projectId + '/export?name=fs-export-smoke');
      expect(exportRes.status).toBe(200);
      expect(exportRes.headers.get('content-type')).toBe('application/zip');
      expect(exportRes.headers.get('content-disposition') ?? '').toContain('attachment');
      expect(exportRes.headers.get('content-disposition') ?? '').toContain('fs-export-smoke.zip');
      const zipBytes = Buffer.from(await exportRes.arrayBuffer());
      expect(zipBytes.length).toBeGreaterThan(1000);
      expect(zipBytes.subarray(0, 2).toString('ascii')).toBe('PK');

      const unzipped = unzipSync(new Uint8Array(zipBytes));
      const zipPaths = Object.keys(unzipped).sort();
      const expectedPaths = [
        'figures/figure.pdf',
        'figures/figure.png',
        'main.tex',
        'notes/readme.md',
        'sections/intro.tex',
      ];
      expect(zipPaths).toEqual(expectedPaths);

      const expectedBytes: Record<string, Buffer> = {
        'figures/figure.pdf': pdfBytes,
        'figures/figure.png': pngBytes,
        'main.tex': Buffer.from(articleText, 'utf8'),
        'notes/readme.md': Buffer.from(readmeText, 'utf8'),
        'sections/intro.tex': Buffer.from(introText, 'utf8'),
      };
      for (const zipPath of zipPaths) {
        const archived = Buffer.from(unzipped[zipPath]);
        expect(archived.equals(expectedBytes[zipPath]), 'ZIP bytes for ' + zipPath).toBe(true);
        const direct = await svc.api(service, '/api/fs/projects/' + projectId + '/file?path=' + encodeURIComponent(zipPath));
        expect(Buffer.from(await direct.arrayBuffer()).equals(archived), 'ZIP == project bytes for ' + zipPath).toBe(true);
      }

      // Main entry detection uses the real listed files and their contents.
      const files = await svc.listProjectFiles(service, projectId, { text: true });
      const contents: Record<string, string> = {};
      for (const file of files) if (typeof file.text === 'string') contents[file.path] = file.text;
      expect(detectMainFile(files.map((file) => file.path), contents)).toBe('main.tex');
      // Additional deterministic detection cases through the shared helper.
      expect(
        detectMainFile(['sections/intro.tex'], {
          'sections/intro.tex': '\\documentclass{article}\n\\begin{document}x\\end{document}',
        }),
      ).toBe('sections/intro.tex');
      expect(
        detectMainFile(['sections/intro.tex', 'paper.tex'], {
          'sections/intro.tex': '\\documentclass{article}',
          'paper.tex': '\\documentclass{article}',
        }),
      ).toBe('paper.tex');
      expect(
        detectMainFile(['a.tex', 'b.tex'], {
          'a.tex': 'plain notes without a class',
          'b.tex': '\\documentclass{article}\n\\begin{document}x\\end{document}',
        }),
      ).toBe('b.tex');
      expect(detectMainFile(['notes/readme.md', 'figures/figure.png'])).toBeNull();
    });

    it('deletes a project together with its files and build artifacts', async () => {
      const projectId = 'fs-delete';
      await svc.importFixtureProject(service, projectId, [{ source: 'article/main.tex', path: 'main.tex' }]);
      const run = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      expect(run.result.ok).toBe(true);
      const pdf = requirePdf(run.result);
      expectValidPdf(await svc.downloadArtifact(service, pdf), pdf);

      const projectDir = path.join(service.dataDir, 'projects', projectId);
      const buildsDir = path.join(service.dataDir, 'builds', projectId);
      expect(fs.existsSync(projectDir)).toBe(true);
      expect(fs.existsSync(path.join(buildsDir, pdf.jobId))).toBe(true);
      const latestBefore = await svc.apiJson<CompileLatestResponse>(service, '/api/compile/projects/' + projectId + '/latest');
      expect(latestBefore.body.available).toBe(true);

      const deleted = await svc.apiJson<{ ok: boolean; projectId: string }>(service, '/api/fs/projects/' + projectId, {
        method: 'DELETE',
      });
      expect(deleted.status).toBe(200);
      expect(deleted.body).toEqual({ ok: true, projectId });

      expect(fs.existsSync(projectDir)).toBe(false);
      expect(svc.listFilesRecursive(buildsDir)).toEqual([]);
      expect(await svc.listProjectFiles(service, projectId)).toEqual([]);

      const readAfter = await svc.apiJson<ApiErrorBody>(
        service,
        '/api/fs/projects/' + projectId + '/file?text=1&path=' + encodeURIComponent('main.tex'),
      );
      expect(readAfter.status).toBe(404);

      const latestAfter = await svc.apiJson<CompileLatestResponse>(service, '/api/compile/projects/' + projectId + '/latest');
      expect(latestAfter.status).toBe(200);
      expect(latestAfter.body.available).toBe(false);
    });
  });

  /* ================================================================ */
  /* 4. Real LaTeX fixtures (a-g)                                      */
  /* ================================================================ */
  describe('4. Real LaTeX fixtures', () => {
    it('a. plain article (pdflatex): title, paragraphs and math compile into a real PDF with streamed logs', async () => {
      const projectId = 'article-pdflatex';
      await svc.importFixtureProject(service, projectId, [{ source: 'article/main.tex', path: 'main.tex' }]);

      const run = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      const result = run.result;

      expect(result.ok).toBe(true);
      expect(result.status).toBe('success');
      expect(result.engine).toBe('pdflatex');
      expect(result.projectId).toBe(projectId);
      expect(result.mainFile).toBe('main.tex');
      expect(result.errors).toBe(0);
      expect(result.warnings).toBe(0);
      expect(result.diagnostics).toEqual([]);
      expect(result.pages).toBe(1);
      expect(result.cached).toBe(false);
      expect(result.stale).toBe(false);
      expect(result.bibliographyTool).toBe('none');
      expect(result.exitCode).toBe(0);
      expect(result.durationMs).toBeGreaterThan(0);

      const pdf = requirePdf(result);
      expect(pdf.jobId).toBe(result.jobId);
      expect(pdf.pages).toBe(1);
      expect(pdf.hasSynctex).toBe(true);
      expect(pdf.synctexUrl).toBeTruthy();
      expect(result.currentPdf?.jobId).toBe(pdf.jobId);

      // SSE contract: job event first, streamed logs, done event last.
      expect(run.job.jobId).toBe(result.jobId);
      expect(run.job.cached).toBe(false);
      expect(run.events[0]?.type).toBe('job');
      expect(run.events[run.events.length - 1]?.type).toBe('done');
      expect(run.events.filter((event) => event.type === 'log').length).toBeGreaterThan(10);
      expect(run.logs.length).toBeGreaterThanOrEqual(result.logs.length);
      expect(run.logs.filter((line) => line.text.startsWith('EasyTex local LaTeX build')).length).toBe(1);

      // Logs describe the real engine, the forced shell-escape policy and the pass plan.
      const texts = logTexts(result);
      expect(texts[0]).toContain('EasyTex local LaTeX build ' + result.jobId);
      expect(texts[0]).toContain('pdfLaTeX');
      expect(texts[0]).toContain('trusted local project');
      expect(texts.some((text) => text.includes('Shell escape: disabled (forced)'))).toBe(true);
      expect(texts).toContain('[EasyTex] Pass 1/3 — pdfLaTeX main.tex');
      expect(texts).toContain('[EasyTex] Pass 2/3 — pdfLaTeX main.tex');
      expect(texts.some((text) => text.includes('This is pdfTeX'))).toBe(true);
      expect(texts.some((text) => /Output written on main\.pdf \(1 page/.test(text))).toBe(true);
      const lastLog = result.logs[result.logs.length - 1];
      expect(lastLog.level).toBe('success');
      expect(lastLog.text).toContain('Build finished');
      expect(lastLog.text).toContain('real pdfLaTeX output');

      // Artifacts: real PDF bytes, real TeX log, real gzip SyncTeX.
      const pdfBytes = await svc.downloadArtifact(service, pdf);
      expectValidPdf(pdfBytes, pdf);
      const pdfRes = await svc.api(service, pdf.pdfUrl);
      expect(pdfRes.status).toBe(200);
      expect(pdfRes.headers.get('content-type')).toBe('application/pdf');
      const logText = await svc.downloadLog(service, pdf);
      expect(logText).toContain('This is pdfTeX');
      expect(logText).toContain('Output written on main.pdf');
      const synctexRes = await svc.api(service, pdf.synctexUrl as string);
      expect(synctexRes.status).toBe(200);
      const synctexGz = Buffer.from(await synctexRes.arrayBuffer());
      expect(synctexGz[0]).toBe(0x1f);
      expect(synctexGz[1]).toBe(0x8b);

      // Text extraction from the real PDF.
      const doc = await extractPdfText(pdfBytes);
      expect(doc.numPages).toBe(1);
      expect(doc.pages[0]).toMatchObject({ page: 1, width: 612, height: 792 });
      expect(doc.metadata.producer + ' ' + doc.metadata.creator).toMatch(/pdfTeX/i);
      expect(doc.text).toContain('Real LaTeX Compilation with EasyTex');
      expect(doc.text).toContain('Ada Lovelace');
      expect(doc.text).toContain('Alan Turing');
      expect(doc.text).toContain('Abstract');
      expect(doc.text).toContain('Introduction');
      expect(doc.text).toContain('Method');
      expect(doc.text).toContain('Conclusion');
      expect(doc.text).toContain('QUARTZ-SIGNAL-4711');
      expect(doc.text).toContain('The compiled artifact is a genuine PDF produced by TeX Live');
      // Cross-references resolved on the real rerun pass.
      expect(doc.text).toContain('Section 2');
      expect(doc.text).toContain('Equation (1)');
      // Inline/display math survives as text and symbols.
      expect(doc.text).toContain('E = mc2');
      expect(doc.text).toContain('a2 + b2 = c2');
      expect(doc.text).toContain('±');
    });

    it('b. two-column article (xelatex): table, Unicode text and real two-column geometry', async () => {
      const projectId = 'twocolumn-xelatex';
      await svc.importFixtureProject(service, projectId, [{ source: 'twocolumn/main.tex', path: 'main.tex' }]);

      const run = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'xelatex', trust: 'trusted' });
      const result = run.result;

      expect(result.ok).toBe(true);
      expect(result.status).toBe('success');
      expect(result.engine).toBe('xelatex');
      expect(result.errors).toBe(0);
      expect(result.warnings).toBe(0);
      expect(result.pages).toBe(1);
      expect(result.diagnostics).toEqual([]);

      const texts = logTexts(result);
      expect(texts[0]).toContain('XeLaTeX');
      expect(texts).toContain('[EasyTex] Pass 1/3 — XeLaTeX main.tex');
      expect(texts).toContain('[EasyTex] Pass 2/3 — XeLaTeX main.tex');
      expect(texts.some((text) => text.includes('This is XeTeX'))).toBe(true);

      const pdf = requirePdf(result);
      expect(pdf.hasSynctex).toBe(true);
      const pdfBytes = await svc.downloadArtifact(service, pdf);
      expectValidPdf(pdfBytes, pdf);
      const doc = await extractPdfText(pdfBytes);
      expect(doc.numPages).toBe(1);
      expect(doc.metadata.producer + ' ' + doc.metadata.creator).toMatch(/XeTeX|xdvipdfmx/i);

      // Text and table content.
      expect(doc.text).toContain('Two-Column XeLaTeX Layout with a Table');
      expect(doc.text).toContain('Table 1');
      expect(doc.text).toContain('mIoU');
      expect(doc.text).toContain('Speed');
      expect(doc.text).toContain('Baseline');
      expect(doc.text).toContain('39.4');
      expect(doc.text).toContain('GeoAnchor');
      expect(doc.text).toContain('52.3');
      // Unicode punctuation and symbols pass through XeLaTeX's UTF-8 pipeline.
      expect(doc.text).toContain('—');
      expect(doc.text).toContain('±');
      expect(doc.text).toContain('ALPHACOLUMNLEFT');
      expect(doc.text).toContain('BETACOLUMNRIGHT');
      expect(doc.text.indexOf('ALPHACOLUMNLEFT')).toBeLessThan(doc.text.indexOf('BETACOLUMNRIGHT'));

      // Real geometry: left-column marker starts at the left margin (~51.8pt),
      // right-column marker starts in the second column (~311pt on a 612pt page).
      const page = pageInfo(doc, 1);
      expect(page).toMatchObject({ width: 612, height: 792 });
      const alpha = requireItem(doc, 'ALPHACOLUMNLEFT');
      const beta = requireItem(doc, 'BETACOLUMNRIGHT');
      const heading = requireItem(doc, 'Right Column');
      expect(alpha.page).toBe(1);
      expect(beta.page).toBe(1);
      expect(heading.page).toBe(1);
      expect(alpha.x).toBeLessThan(120);
      expect(heading.x).toBeGreaterThan(250);
      expect(beta.x).toBeGreaterThan(300);
      expect(beta.x - alpha.x).toBeGreaterThan(200);
      expect(beta.x + beta.width).toBeLessThanOrEqual(page.width - 40);
      // Both columns contain real text runs.
      const leftItems = doc.items.filter((item) => item.page === 1 && item.x < 300 && item.str.trim().length > 0);
      const rightItems = doc.items.filter((item) => item.page === 1 && item.x > 300 && item.str.trim().length > 0);
      expect(leftItems.length).toBeGreaterThan(10);
      expect(rightItems.length).toBeGreaterThan(3);
      // The unstarred table float stays inside a single column.
      const tableItem = requireItem(doc, 'GeoAnchor');
      expect(tableItem.x).toBeLessThan(300);
      expect(tableItem.x + tableItem.width).toBeLessThan(310);
    });

    it('c. mathematics (lualatex): display equations compile and extract as math text', async () => {
      const projectId = 'math-lualatex';
      await svc.importFixtureProject(service, projectId, [{ source: 'math/main.tex', path: 'main.tex' }]);

      const run = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'lualatex', trust: 'trusted' });
      const result = run.result;

      expect(result.ok).toBe(true);
      expect(result.status).toBe('success');
      expect(result.engine).toBe('lualatex');
      expect(result.errors).toBe(0);
      expect(result.warnings).toBe(0);
      expect(result.pages).toBe(1);
      expect(result.diagnostics).toEqual([]);

      const texts = logTexts(result);
      expect(texts[0]).toContain('LuaLaTeX');
      expect(texts).toContain('[EasyTex] Pass 1/3 — LuaLaTeX main.tex');
      expect(texts.some((text) => /This is (?:LuaHBTeX|LuaTeX)/.test(text))).toBe(true);

      const pdf = requirePdf(result);
      const pdfBytes = await svc.downloadArtifact(service, pdf);
      expectValidPdf(pdfBytes, pdf);
      const doc = await extractPdfText(pdfBytes);
      expect(doc.numPages).toBe(1);
      expect(doc.metadata.producer + ' ' + doc.metadata.creator).toMatch(/LuaTeX|LuaHBTeX/i);

      expect(doc.text).toContain('Real Mathematics with LuaLaTeX');
      expect(doc.text).toContain('Gaussian integral');
      expect(doc.text).toContain('Maxwell equations');
      expect(doc.text).toContain('Euler');
      expect(doc.text).toContain('MATH-LUATEX-MARKER');
      expect(doc.text).toContain('OpenType');
      // Equation numbers from the display environments (equation, align, equation).
      for (const number of ['(1)', '(2)', '(3)', '(4)']) {
        expect(doc.text, 'equation number ' + number).toContain(number);
      }
      // Real math glyphs extracted from the LuaLaTeX-typeset PDF.
      for (const symbol of ['∫', 'π', '∇', '±', '√']) {
        expect(doc.text, 'math symbol ' + symbol).toContain(symbol);
      }
      expect(doc.text).toContain('√π');
    });

    it('d. graphics (pdflatex): real PNG and PDF figures are embedded with no missing-file diagnostics', async () => {
      const projectId = 'image-pdflatex';
      await svc.importFixtureProject(service, projectId, [
        { source: 'image/main.tex', path: 'main.tex' },
        { source: 'assets/figure.png', path: 'figures/figure.png' },
        { source: 'assets/figure.pdf', path: 'figures/figure.pdf' },
      ]);

      const run = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      const result = run.result;

      expect(result.ok).toBe(true);
      expect(result.status).toBe('success');
      expect(result.engine).toBe('pdflatex');
      expect(result.errors).toBe(0);
      expect(result.warnings).toBe(0);
      expect(result.pages).toBe(1);
      expect(result.diagnostics.filter((diag) => diag.category === 'missing-file')).toEqual([]);
      expect(result.diagnostics).toEqual([]);
      expect(result.logs.some((line) => /File .* not found/i.test(line.text))).toBe(false);

      const pdf = requirePdf(result);
      const pdfBytes = await svc.downloadArtifact(service, pdf);
      expectValidPdf(pdfBytes, pdf);
      const doc = await extractPdfText(pdfBytes);
      expect(doc.numPages).toBe(1);
      expect(doc.text).toContain('Real Graphics Inclusion');
      expect(doc.text).toContain('PNG-FIGURE-CAPTION');
      expect(doc.text).toContain('PDF-FIGURE-CAPTION');
      expect(doc.text).toContain('Both graphics resolve from the project subdirectory without missing-file diagnostics');
      // Text from the vector figure.pdf proves the PDF asset was really rendered.
      expect(doc.text).toContain('Semantic Anchor Bank');
      // The raster PNG is embedded and painted as an image XObject.
      const imagePaints = await countPdfImagePaints(pdfBytes);
      expect(imagePaints).toBeGreaterThanOrEqual(1);
    });

    it('e. BibTeX: cite + bibliographystyle + bibliography resolve real entries in the PDF', async () => {
      const projectId = 'bibtex-project';
      await svc.importFixtureProject(service, projectId, [
        { source: 'bibtex/main.tex', path: 'main.tex' },
        { source: 'bibtex/references.bib', path: 'references.bib' },
      ]);

      const run = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      const result = run.result;

      expect(result.ok).toBe(true);
      expect(result.status).toBe('success');
      expect(result.engine).toBe('pdflatex');
      expect(result.bibliographyTool).toBe('bibtex');
      expect(result.errors).toBe(0);
      expect(result.warnings).toBe(0);
      expect(result.pages).toBe(1);
      expect(result.diagnostics).toEqual([]);

      const texts = logTexts(result);
      const bibIndex = texts.findIndex((text) => text.includes('[EasyTex] Bibliography — bibtex main'));
      const pass2Index = texts.findIndex((text) => text.includes('[EasyTex] Pass 2/3 — pdfLaTeX main.tex'));
      const pass3Index = texts.findIndex((text) => text.includes('[EasyTex] Pass 3/3 — pdfLaTeX main.tex'));
      expect(bibIndex).toBeGreaterThanOrEqual(0);
      expect(pass2Index).toBeGreaterThan(bibIndex);
      expect(pass3Index).toBeGreaterThan(pass2Index);
      expect(texts.some((text) => text.includes('This is BibTeX'))).toBe(true);
      expect(texts.some((text) => text.includes('Database file #1: references.bib'))).toBe(true);

      const pdf = requirePdf(result);
      const pdfBytes = await svc.downloadArtifact(service, pdf);
      expectValidPdf(pdfBytes, pdf);
      const doc = await extractPdfText(pdfBytes);
      expect(doc.numPages).toBe(1);

      // In-text citation numbers.
      expect(doc.text).toContain('Vaswani et al. [1]');
      expect(doc.text).toContain('Devlin et al. [2]');
      expect(doc.text).toContain('He et al. [3]');
      // Bibliography section rendered from references.bib by real BibTeX.
      expect(doc.text).toContain('References');
      expect(doc.text).toContain('Attention Is All You Need');
      expect(doc.text).toContain('Deep Residual Learning for Image Recognition');
      expect(doc.text).toContain('Vaswani');
      expect(doc.text).toContain('Shazeer');
      expect(doc.text).toContain('Devlin');
      expect(doc.text).toContain('Toutanova');
      expect(doc.text).toContain('pp. 5998');
    });

    it('f. Biber / biblatex: addbibresource + printbibliography resolve entries through real Biber', async () => {
      const projectId = 'biber-project';
      await svc.importFixtureProject(service, projectId, [
        { source: 'biber/main.tex', path: 'main.tex' },
        { source: 'biber/references.bib', path: 'references.bib' },
      ]);

      const run = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      const result = run.result;

      expect(result.ok).toBe(true);
      expect(result.status).toBe('success');
      expect(result.engine).toBe('pdflatex');
      expect(result.bibliographyTool).toBe('biber');
      expect(result.errors).toBe(0);
      expect(result.warnings).toBe(0);
      expect(result.pages).toBe(1);
      expect(result.diagnostics).toEqual([]);

      const texts = logTexts(result);
      const bibIndex = texts.findIndex((text) => text.includes('[EasyTex] Bibliography — biber main'));
      const pass2Index = texts.findIndex((text) => text.includes('[EasyTex] Pass 2/3 — pdfLaTeX main.tex'));
      const pass3Index = texts.findIndex((text) => text.includes('[EasyTex] Pass 3/3 — pdfLaTeX main.tex'));
      expect(bibIndex).toBeGreaterThanOrEqual(0);
      expect(pass2Index).toBeGreaterThan(bibIndex);
      expect(pass3Index).toBeGreaterThan(pass2Index);
      expect(texts.some((text) => /This is Biber|INFO - This is Biber/i.test(text))).toBe(true);

      const pdf = requirePdf(result);
      const pdfBytes = await svc.downloadArtifact(service, pdf);
      expectValidPdf(pdfBytes, pdf);
      const doc = await extractPdfText(pdfBytes);
      expect(doc.numPages).toBe(1);

      expect(doc.text).toContain('Lewis et al. [1]');
      expect(doc.text).toContain('Devlin et al. [2]');
      expect(doc.text).toContain('References');
      expect(doc.text).toContain('Retrieval-Augmented Generation');
      expect(doc.text).toContain('NLP Tasks');
      expect(doc.text).toContain('Lewis');
      expect(doc.text).toContain('Perez');
      expect(doc.text).toContain('Piktus');
      expect(doc.text).toContain('Devlin');
      expect(doc.text).toContain('BERT: Pre-training of Deep Bidirectional');
      expect(doc.text).toContain('pp. 9459');
    });

    it('g. multi-file project: input/include compile, real SyncTeX forward/reverse and PDF-click reverse', async () => {
      const projectId = 'multifile-synctex';
      await svc.importFixtureProject(service, projectId, [
        { source: 'multifile/main.tex', path: 'main.tex' },
        { source: 'multifile/sections/method.tex', path: 'sections/method.tex' },
        { source: 'multifile/sections/results.tex', path: 'sections/results.tex' },
      ]);

      const run = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      const result = run.result;

      expect(result.ok).toBe(true);
      expect(result.status).toBe('success');
      expect(result.engine).toBe('pdflatex');
      expect(result.errors).toBe(0);
      expect(result.warnings).toBe(0);
      expect(result.pages).toBe(3);
      expect(result.diagnostics).toEqual([]);

      const texts = logTexts(result);
      expect(texts).toContain('[EasyTex] Pass 1/3 — pdfLaTeX main.tex');
      expect(texts).toContain('[EasyTex] Pass 2/3 — pdfLaTeX main.tex');

      const pdf = requirePdf(result);
      expect(pdf.hasSynctex).toBe(true);
      expect(pdf.synctexUrl).toBeTruthy();
      const pdfBytes = await svc.downloadArtifact(service, pdf);
      expectValidPdf(pdfBytes, pdf);
      const doc = await extractPdfText(pdfBytes);
      expect(doc.numPages).toBe(3);
      expect(result.pages).toBe(doc.numPages);

      // All four markers and the resolved cross-file references appear.
      expect(doc.text).toContain('MAININTROMARKER');
      expect(doc.text).toContain('METHODINPUTMARKER');
      expect(doc.text).toContain('RESULTSINCLUDEMARKER');
      expect(doc.text).toContain('MAINCONCLUSIONMARKER');
      expect(doc.text).toContain('It also references Section 2');
      expect(doc.text).toContain('mentions Section 1');
      expect(doc.text).toContain('reference back');
      expect(doc.text).toContain('Multi-file Project with SyncTeX');

      // include starts a fresh page; the conclusion ends up on the last page.
      expect(requireItem(doc, 'MAININTROMARKER').page).toBe(1);
      expect(requireItem(doc, 'METHODINPUTMARKER').page).toBe(1);
      expect(requireItem(doc, 'RESULTSINCLUDEMARKER').page).toBe(2);
      expect(requireItem(doc, 'MAINCONCLUSIONMARKER').page).toBe(3);

      const targets: Array<{ file: string; token: string; page: number }> = [
        { file: 'main.tex', token: 'MAININTROMARKER', page: 1 },
        { file: 'sections/method.tex', token: 'METHODINPUTMARKER', page: 1 },
        { file: 'sections/results.tex', token: 'RESULTSINCLUDEMARKER', page: 2 },
        { file: 'main.tex', token: 'MAINCONCLUSIONMARKER', page: 3 },
      ];

      for (const target of targets) {
        const sourceFile = 'multifile/' + target.file;
        const line = svc.lineContaining(sourceFile, target.token);

        const forward = await svc.synctexForward(service, {
          projectId,
          jobId: result.jobId,
          file: target.file,
          line,
        });
        expect(forward.status, 'forward ' + target.file + ':' + line).toBe(200);
        const hit: SyncForwardResult = forward.body;
        expect(hit.ok).toBe(true);
        expect(hit.file).toBe(target.file);
        expect(hit.line).toBe(line);
        expect(hit.approximate, 'forward should be exact for ' + target.file + ':' + line).toBe(false);
        expect(hit.page).toBe(target.page);

        const bounds = pageInfo(doc, hit.page);
        expect(hit.x).toBeGreaterThanOrEqual(0);
        expect(hit.y).toBeGreaterThanOrEqual(0);
        expect(hit.width).toBeGreaterThan(0);
        expect(hit.height).toBeGreaterThan(0);
        // SyncTeX reports the line box width as the full column measure, so x/y
        // (and the box size itself) are what must stay within the page bounds.
        expect(hit.x).toBeLessThanOrEqual(bounds.width);
        expect(hit.y).toBeLessThanOrEqual(bounds.height);
        expect(hit.width).toBeLessThanOrEqual(bounds.width);
        expect(hit.height).toBeLessThanOrEqual(bounds.height);
        expect(hit.x + hit.width / 2).toBeLessThanOrEqual(bounds.width);
        expect(hit.y + hit.height * 0.6).toBeLessThanOrEqual(bounds.height);

        // Reverse at the forward point maps back to the same source file + line.
        const reverse = await svc.synctexReverse(service, {
          projectId,
          jobId: result.jobId,
          page: hit.page,
          x: hit.x + hit.width / 2,
          y: hit.y + hit.height * 0.6,
        });
        expect(reverse.status, 'reverse at forward point ' + target.file + ':' + line).toBe(200);
        const back: SyncReverseResult = reverse.body;
        expect(back.ok).toBe(true);
        expect(back.file).toBe(target.file);
        expect(back.line).toBe(line);
      }

      // Reverse from an independent PDF click coordinate (obtained from the real
      // PDF text geometry, converted from PDF bottom-left to SyncTeX top-left).
      for (const token of ['MAININTROMARKER', 'METHODINPUTMARKER', 'RESULTSINCLUDEMARKER']) {
        const target = targets.find((entry) => entry.token === token);
        if (!target) throw new Error('missing target for ' + token);
        const item = requireItem(doc, token);
        const bounds = pageInfo(doc, item.page);
        const clickX = item.x + 20;
        const clickY = bounds.height - item.y - item.height / 2;
        const reverse = await svc.synctexReverse(service, {
          projectId,
          jobId: result.jobId,
          page: item.page,
          x: clickX,
          y: clickY,
        });
        expect(reverse.status, 'pdf-click reverse ' + token).toBe(200);
        expect(reverse.body.ok, 'pdf-click reverse ' + token).toBe(true);
        expect(reverse.body.file, 'pdf-click reverse ' + token).toBe(target.file);
        expect(reverse.body.line, 'pdf-click reverse ' + token).toBe(svc.lineContaining('multifile/' + target.file, token));
      }

      // Error semantics: unknown source file / negative coordinates.
      const missingForward = await svc.apiJson<ApiErrorBody>(service, '/api/synctex/forward', {
        method: 'POST',
        body: { projectId, jobId: result.jobId, file: 'sections/missing.tex', line: 1 },
      });
      expect(missingForward.status).toBe(404);
      expect(svc.errorCode(missingForward.body)).toBe('source-file-not-found');

      const badReverse = await svc.apiJson<ApiErrorBody>(service, '/api/synctex/reverse', {
        method: 'POST',
        body: { projectId, jobId: result.jobId, page: 1, x: -5, y: 10 },
      });
      expect(badReverse.status).toBe(400);
      expect(svc.errorCode(badReverse.body)).toBe('invalid-coordinates');
    });
  });

  /* ================================================================ */
  /* 4. Real LaTeX fixtures (h-i)                                      */
  /* ================================================================ */
  describe('4. Real LaTeX fixtures (continued)', () => {
    it('h. Smart Table: marker insertion, bold/second-best values and full-width table* vs single-column table geometry', async () => {
      const projectId = 'smart-table';
      const fixtureSource = svc.readFixture('smart-table/twocolumn.tex');
      expect(countOccurrences(fixtureSource, '% >>> EasyTex table:main-results')).toBe(1);
      expect(countOccurrences(fixtureSource, '% <<< EasyTex table:main-results')).toBe(1);
      await svc.importFixtureProject(service, projectId, [{ source: 'smart-table/twocolumn.tex', path: 'main.tex' }]);

      const table: PaperTable = {
        id: 'tab-main-results',
        projectId,
        label: 'tab:main-results',
        caption:
          'TABLECAP Main results on 100% of runs_with & #1 preprocessing; best values are bold and second-best are underlined. This caption is intentionally long so that its first line fills the available text measure and reveals whether the table spans a single column or the full page width.',
        columns: [
          { id: 'method', label: 'Method', direction: 'none' },
          { id: 'miou', label: 'mIoU (%)', direction: 'higher' },
          { id: 'fps', label: 'FPS', direction: 'higher' },
        ],
        rows: [
          { id: 'r1', cells: { method: 'MaskCLIP', miou: '39.4 ± 0.3', fps: '24.3' } },
          { id: 'r2', cells: { method: 'SCLIP', miou: '42.8 ± 0.2', fps: '23.9' } },
          { id: 'r3', cells: { method: 'GeoAnchor_100%', miou: '52.3 ± 0.4', fps: '21.8' } },
          { id: 'r4', cells: { method: 'GeoAnchor-L', miou: '48.6 ± 0.3', fps: '9.6' } },
        ],
        placement: 'table*',
        style: 'booktabs',
        autoHighlight: true,
        markSecondBest: true,
        updatedAt: '2026-12-15T00:00:00.000Z',
      };

      // --- Real generator output: booktabs, highlights, escaping -----------
      const tableStarLatex = generateTableLatex(table);
      expect(tableStarLatex).toContain('\\begin{table*}[t]');
      expect(tableStarLatex).toContain('\\end{table*}');
      expect(tableStarLatex).toContain('\\centering');
      expect(tableStarLatex).toContain('\\toprule');
      expect(tableStarLatex).toContain('\\midrule');
      expect(tableStarLatex).toContain('\\bottomrule');
      expect(tableStarLatex).not.toContain('\\hline');
      expect(tableStarLatex).toContain('\\begin{tabular}{lcc}');
      expect(tableStarLatex).toContain('\\label{tab:main-results}');
      expect(tableStarLatex).toContain('\\caption{');
      // Special characters in the caption/cells are escaped by the generator.
      expect(tableStarLatex).toContain('100\\%');
      expect(tableStarLatex).toContain('runs\\_with');
      expect(tableStarLatex).toContain('\\&');
      expect(tableStarLatex).toContain('\\#1');
      expect(tableStarLatex).toContain('GeoAnchor\\_100\\%');
      expect(tableStarLatex).toContain('52.3 $\\pm$ 0.4');
      // autoHighlight + markSecondBest: best bold, second-best underlined.
      expect(tableStarLatex).toContain('\\textbf{52.3 $\\pm$ 0.4}');
      expect(tableStarLatex).toContain('\\underline{48.6 $\\pm$ 0.3}');
      expect(tableStarLatex).toContain('\\textbf{24.3}');
      expect(tableStarLatex).toContain('\\underline{23.9}');

      // --- Replace marker block twice: no duplicated table / caption -------
      const first = replaceTableMarkerBlock(fixtureSource, tableStarLatex, 'main-results');
      expect(first.mode).toBe('markers');
      const second = replaceTableMarkerBlock(first.content, tableStarLatex, 'main-results');
      expect(second.mode).toBe('markers');
      expect(second.content).toBe(first.content);
      expect(countOccurrences(second.content, '\\begin{table')).toBe(1);
      expect(countOccurrences(second.content, '\\begin{table*}')).toBe(1);
      expect(countOccurrences(second.content, '\\end{table*}')).toBe(1);
      expect(countOccurrences(second.content, '\\caption{')).toBe(1);
      expect(countOccurrences(second.content, '\\begin{tabular}')).toBe(1);
      expect(countOccurrences(second.content, '\\label{tab:main-results}')).toBe(1);
      expect(countOccurrences(second.content, '% >>> EasyTex table:main-results')).toBe(1);
      expect(countOccurrences(second.content, '% <<< EasyTex table:main-results')).toBe(1);
      expect(second.content).toContain(tableStarLatex);

      await svc.writeProjectText(service, projectId, 'main.tex', second.content);
      const starRun = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      const starResult = starRun.result;
      expect(starResult.ok).toBe(true);
      expect(starResult.status).toBe('success');
      expect(starResult.errors).toBe(0);
      expect(starResult.warnings).toBe(0);
      expect(starResult.diagnostics).toEqual([]);
      const starPdf = requirePdf(starResult);
      const starBytes = await svc.downloadArtifact(service, starPdf);
      expectValidPdf(starBytes, starPdf);
      const starDoc = await extractPdfText(starBytes);
      expect(starResult.pages).toBe(starDoc.numPages);

      expect(starDoc.text).toContain('TABLECAP');
      expect(starDoc.text).toContain('100%');
      expect(starDoc.text).toContain('& #1');
      expect(starDoc.text).toContain('GeoAnchor 100%');
      expect(starDoc.text).toContain('Method');
      expect(starDoc.text).toContain('mIoU');
      expect(starDoc.text).toContain('FPS');
      for (const value of ['52.3', '48.6', '24.3', '23.9']) {
        expect(starDoc.text, 'table value ' + value).toContain(value);
      }

      // Real font evidence for bold best vs regular second-best values.
      const boldMiou = requireItem(starDoc, '52.3');
      const secondMiou = requireItem(starDoc, '48.6');
      const boldFps = requireItem(starDoc, '24.3');
      const secondFps = requireItem(starDoc, '23.9');
      expect(boldMiou.fontName).toBe(boldFps.fontName);
      expect(secondMiou.fontName).toBe(secondFps.fontName);
      expect(boldMiou.fontName).not.toBe(secondMiou.fontName);

      // Full-width table*: the caption's first line spans the whole text measure.
      const starCaption = requireItem(starDoc, 'TABLECAP');
      const starSpan = lineSpanFor(starDoc, starCaption);
      const starPage = pageInfo(starDoc, starSpan.page);
      expect(starSpan.width).toBeGreaterThan(400);
      expect(starSpan.minX).toBeLessThan(80);
      expect(starSpan.maxX).toBeGreaterThan(520);
      expect(Math.abs(starSpan.centerX - starPage.width / 2)).toBeLessThan(25);
      expect(starSpan.minX).toBeLessThan(starPage.width / 2 - 200);
      expect(starSpan.maxX).toBeGreaterThan(starPage.width / 2 + 200);

      // --- Toggle placement to single-column table and recompile -----------
      const tableSingle: PaperTable = { ...table, placement: 'table' };
      const singleLatex = generateTableLatex(tableSingle);
      expect(singleLatex).toContain('\\begin{table}');
      expect(singleLatex).not.toContain('\\begin{table*}');

      const third = replaceTableMarkerBlock(second.content, singleLatex, 'main-results');
      expect(third.mode).toBe('markers');
      expect(countOccurrences(third.content, '\\begin{table')).toBe(1);
      expect(countOccurrences(third.content, '\\begin{table*}')).toBe(0);
      expect(countOccurrences(third.content, '\\end{table}')).toBe(1);
      expect(countOccurrences(third.content, '\\caption{')).toBe(1);
      expect(countOccurrences(third.content, '\\begin{tabular}')).toBe(1);
      expect(countOccurrences(third.content, 'TABLECAP')).toBe(1);
      expect(countOccurrences(third.content, '% >>> EasyTex table:main-results')).toBe(1);
      expect(countOccurrences(third.content, '% <<< EasyTex table:main-results')).toBe(1);
      await svc.writeProjectText(service, projectId, 'main.tex', third.content);

      const singleRun = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      const singleResult = singleRun.result;
      expect(singleResult.ok).toBe(true);
      expect(singleResult.status).toBe('success');
      expect(singleResult.errors).toBe(0);
      expect(singleResult.warnings).toBe(0);
      expect(singleResult.cached).toBe(false);
      expect(singleResult.jobId).not.toBe(starResult.jobId);
      const singlePdf = requirePdf(singleResult);
      const singleBytes = await svc.downloadArtifact(service, singlePdf);
      expectValidPdf(singleBytes, singlePdf);
      const singleDoc = await extractPdfText(singleBytes);
      expect(singleDoc.numPages).toBe(1);
      for (const value of ['52.3', '48.6', '24.3', '23.9']) {
        expect(singleDoc.text, 'single-column table value ' + value).toContain(value);
      }

      // Single-column table: the caption is confined to one column (~249pt) and
      // the table content stays in the left column.
      const singleCaption = requireItem(singleDoc, 'TABLECAP');
      const singleSpan = lineSpanFor(singleDoc, singleCaption);
      expect(singleSpan.width).toBeLessThan(300);
      expect(singleSpan.maxX).toBeLessThan(320);
      expect(singleSpan.centerX).toBeLessThan(260);
      expect(starSpan.width).toBeGreaterThan(singleSpan.width + 150);
      expect(starSpan.width).toBeGreaterThan(singleSpan.width * 1.5);
      const singleValue = requireItem(singleDoc, '52.3');
      expect(singleValue.x).toBeLessThan(300);
      expect(requireItem(singleDoc, 'Method').x).toBeLessThan(300);

      // Marker block survived both replacements in the stored source.
      const stored = await svc.readProjectText(service, projectId, 'main.tex');
      expect(countOccurrences(stored, '% >>> EasyTex table:main-results')).toBe(1);
      expect(countOccurrences(stored, '\\begin{table')).toBe(1);
      expect(countOccurrences(stored, '\\caption{')).toBe(1);
    });

    it('i1. syntax error keeps the previous PDF, reports stale and recovers after a real recompile', async () => {
      const projectId = 'errors-lifecycle';
      await svc.importFixtureProject(service, projectId, [{ source: 'article/main.tex', path: 'main.tex' }]);

      // 1) Successful baseline compile.
      const firstRun = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      const first = firstRun.result;
      expect(first.ok).toBe(true);
      expect(first.status).toBe('success');
      const firstPdf = requirePdf(first);
      const firstDoc = await extractPdfText(await svc.downloadArtifact(service, firstPdf));
      expect(firstDoc.text).toContain('QUARTZ-SIGNAL-4711');
      expect(firstDoc.text).not.toContain('FIXEDMARKER');

      // 2) Break the source with a real undefined control sequence.
      await svc.writeProjectText(service, projectId, 'main.tex', svc.readFixture('errors/undefined-control.tex'));
      const brokenRun = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      const broken = brokenRun.result;

      expect(broken.ok).toBe(false);
      expect(broken.status).toBe('error');
      expect(broken.errors).toBeGreaterThanOrEqual(1);
      expect(broken.jobId).not.toBe(first.jobId);
      expect(broken.pdf).toBeNull();
      expect(broken.pages).toBe(0);
      expect(broken.stale).toBe(true);
      expect(broken.currentPdf?.jobId).toBe(firstPdf.jobId);
      expect(broken.message ?? '').toContain('Undefined control sequence');
      expect(broken.failedStep).toBe('latex');

      const errorDiag = broken.diagnostics.find((diag) => diag.severity === 'error');
      expect(errorDiag).toBeTruthy();
      expect(errorDiag).toMatchObject({
        severity: 'error',
        category: 'syntax',
        file: 'main.tex',
        line: svc.lineContaining('errors/undefined-control.tex', '\\undefinedmacroXYZ'),
        reliable: true,
      });
      expect(errorDiag?.message).toContain('Undefined control sequence');
      expect(errorDiag?.raw).toContain('Undefined control sequence');
      assertConservativeLocations(broken.diagnostics);
      expect(logTexts(broken).some((text) => text.includes('TeX reported errors in pass 1; skipping bibliography and reruns'))).toBe(true);

      // Latest endpoint still serves the previous PDF, flagged stale.
      const latestAfterFailure = await svc.apiJson<CompileLatestResponse>(service, '/api/compile/projects/' + projectId + '/latest');
      expect(latestAfterFailure.status).toBe(200);
      expect(latestAfterFailure.body.available).toBe(true);
      expect(latestAfterFailure.body.stale).toBe(true);
      const latestResult = latestAfterFailure.body.result as CompileResult;
      expect(latestResult.jobId).toBe(first.jobId);
      expect(latestResult.pdf?.jobId).toBe(firstPdf.jobId);
      expect(latestResult.stale).toBe(true);
      expect(latestResult.status).toBe('success');
      const oldPdfBytes = await fetchArtifactBytes(service, latestResult.pdf?.pdfUrl as string);
      expectValidPdf(oldPdfBytes, latestResult.pdf ?? undefined);
      expect((await extractPdfText(oldPdfBytes)).text).toContain('QUARTZ-SIGNAL-4711');

      // 3) Fix the source with different content so a fresh compile really runs.
      const fixedSource = svc
        .readFixture('article/main.tex')
        .replace(
          'The compiled artifact is a genuine PDF produced by TeX Live, not a mock or a fake log.',
          'FIXEDMARKER: the repaired source compiled again into a real PDF.',
        );
      expect(fixedSource).toContain('FIXEDMARKER');
      await svc.writeProjectText(service, projectId, 'main.tex', fixedSource);

      const fixedRun = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      const fixed = fixedRun.result;
      expect(fixed.ok).toBe(true);
      expect(fixed.status).toBe('success');
      expect(fixed.errors).toBe(0);
      expect(fixed.cached).toBe(false);
      expect(fixed.stale).toBe(false);
      expect(fixed.jobId).not.toBe(first.jobId);
      const fixedPdf = requirePdf(fixed);
      expect(fixedPdf.jobId).toBe(fixed.jobId);
      expect(fixed.currentPdf?.jobId).toBe(fixedPdf.jobId);
      const fixedDoc = await extractPdfText(await svc.downloadArtifact(service, fixedPdf));
      expect(fixedDoc.text).toContain('FIXEDMARKER');
      expect(fixedDoc.text).toContain('QUARTZ-SIGNAL-4711');
      expect(fixedDoc.text).not.toContain('Intentional Undefined Control Sequence');

      const latestAfterFix = await svc.apiJson<CompileLatestResponse>(service, '/api/compile/projects/' + projectId + '/latest');
      expect(latestAfterFix.body.available).toBe(true);
      expect(latestAfterFix.body.stale).toBe(false);
      expect(latestAfterFix.body.result?.jobId).toBe(fixed.jobId);
      expect(latestAfterFix.body.result?.pdf?.jobId).toBe(fixedPdf.jobId);
    });

    it('i2. missing package reports a missing-package error with the raw TeX message retained', async () => {
      const projectId = 'errors-missing-package';
      await svc.importFixtureProject(service, projectId, [{ source: 'errors/missing-package.tex', path: 'main.tex' }]);

      const run = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      const result = run.result;

      expect(result.ok).toBe(false);
      expect(result.status).toBe('error');
      expect(result.errors).toBeGreaterThanOrEqual(1);
      expect(result.pdf).toBeNull();
      expect(result.pages).toBe(0);
      expect(result.currentPdf).toBeNull();
      expect(result.stale).toBe(false);
      expect(result.failedStep).toBe('latex');
      expect(logTexts(result).some((text) => text.includes('TeX reported errors in pass 1; skipping bibliography and reruns'))).toBe(true);

      const pkgDiag = result.diagnostics.find((diag) => diag.category === 'missing-package');
      expect(pkgDiag, 'expected a missing-package diagnostic').toBeTruthy();
      expect(pkgDiag?.severity).toBe('error');
      expect(pkgDiag?.message).toContain('notapackagexyz');
      expect(pkgDiag?.message).toContain('not found');
      // Raw TeX message is retained, not replaced by a synthetic one.
      expect(pkgDiag?.raw).toContain('notapackagexyz');
      expect(pkgDiag?.raw).toContain('not found');
      expect(pkgDiag?.raw).toContain('! LaTeX Error');
      expect(pkgDiag?.file).toBe('main.tex');
      // TeX's emergency-stop context points at the line just after the failed \usepackage.
      const packageLine = svc.lineContaining('errors/missing-package.tex', '\\usepackage{notapackagexyz}');
      expect(pkgDiag?.line).toBeGreaterThanOrEqual(packageLine);
      expect(pkgDiag?.line).toBeLessThanOrEqual(packageLine + 1);
      expect(pkgDiag?.reliable).toBe(true);
      expect(result.message ?? '').toContain('notapackagexyz');
      assertConservativeLocations(result.diagnostics);
    });

    it('i3. missing image reports a missing-file error mapped to the includegraphics line', async () => {
      const projectId = 'errors-missing-image';
      await svc.importFixtureProject(service, projectId, [{ source: 'errors/missing-image.tex', path: 'main.tex' }]);

      const run = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      const result = run.result;

      expect(result.ok).toBe(false);
      expect(result.status).toBe('error');
      expect(result.errors).toBeGreaterThanOrEqual(1);
      expect(result.pdf).toBeNull();
      expect(result.failedStep).toBe('latex');

      const fileDiag = result.diagnostics.find((diag) => diag.category === 'missing-file');
      expect(fileDiag, 'expected a missing-file diagnostic').toBeTruthy();
      expect(fileDiag?.severity).toBe('error');
      expect(fileDiag?.message).toContain('definitely-missing.png');
      expect(fileDiag?.raw).toContain('definitely-missing.png');
      expect(fileDiag?.file).toBe('main.tex');
      expect(fileDiag?.line).toBe(svc.lineContaining('errors/missing-image.tex', '\\includegraphics'));
      expect(fileDiag?.reliable).toBe(true);
      expect(result.diagnostics.filter((diag) => diag.category === 'missing-file').length).toBe(1);
      assertConservativeLocations(result.diagnostics);
    });

    it('i4. diagnostics inside an included file map to that file, and unmapped summary warnings stay unfiled', async () => {
      const projectId = 'diagnostics-included';
      await svc.importFixtureProject(service, projectId, [
        { source: 'diagnostics/main.tex', path: 'main.tex' },
        { source: 'diagnostics/sections/foo.tex', path: 'sections/foo.tex' },
      ]);

      const run = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      const result = run.result;

      expect(result.ok).toBe(false);
      expect(result.status).toBe('error');
      expect(result.errors).toBe(1);
      expect(result.warnings).toBe(3);
      expect(result.pdf).toBeNull();
      expect(result.pages).toBe(0);
      expect(result.failedStep).toBe('latex');
      expect(result.message ?? '').toContain('Undefined control sequence');
      expect(logTexts(result).some((text) => text.includes('TeX reported errors in pass 1; skipping bibliography and reruns'))).toBe(true);

      const fooSource = 'diagnostics/sections/foo.tex';
      const undefLine = svc.lineContaining(fooSource, '\\undefinedmacroXYZ');
      const refLine = svc.lineContaining(fooSource, '\\ref{sec:does-not-exist}');
      const overfullLine = svc.lineContaining(fooSource, 'AAAAAAAAAA');

      // Error: undefined control sequence in the included file.
      const errorDiag = result.diagnostics.find((diag) => diag.severity === 'error');
      expect(errorDiag).toBeTruthy();
      expect(errorDiag).toMatchObject({
        severity: 'error',
        category: 'syntax',
        file: 'sections/foo.tex',
        line: undefLine,
        reliable: true,
      });
      expect(errorDiag?.message).toContain('Undefined control sequence');
      expect(errorDiag?.raw).toContain('./sections/foo.tex:' + undefLine + ':');

      // Warning: undefined reference in the included file.
      const refDiag = result.diagnostics.find((diag) => diag.category === 'undefined-reference');
      expect(refDiag).toBeTruthy();
      expect(refDiag).toMatchObject({
        severity: 'warning',
        category: 'undefined-reference',
        file: 'sections/foo.tex',
        line: refLine,
        reliable: true,
      });
      expect(refDiag?.message).toContain('Reference');
      expect(refDiag?.message).toContain('undefined');
      expect(refDiag?.raw).toContain('on input line ' + refLine);

      // Warning: overfull box in the included file.
      const boxDiag = result.diagnostics.find((diag) => diag.category === 'box');
      expect(boxDiag).toBeTruthy();
      expect(boxDiag).toMatchObject({
        severity: 'warning',
        category: 'box',
        file: 'sections/foo.tex',
        line: overfullLine,
        reliable: true,
      });
      expect(boxDiag?.message).toContain('Overfull');
      expect(boxDiag?.message).toContain('at lines ' + overfullLine + '--');

      // Unmapped run-level warning: no fabricated file/line.
      const summaryDiag = result.diagnostics.find((diag) => /Label\(s\) may have changed/.test(diag.message));
      expect(summaryDiag, 'expected the unfiled label-change summary warning').toBeTruthy();
      expect(summaryDiag?.category).toBe('other');
      expect(summaryDiag?.reliable).toBe(false);
      expect(summaryDiag?.file).toBeUndefined();
      expect(summaryDiag?.line).toBeUndefined();
      assertConservativeLocations(result.diagnostics);
    });

    it('i5. overfull box in main.tex maps to main.tex while an unmapped package warning stays unfiled', async () => {
      const projectId = 'diagnostics-warnings';
      await svc.importFixtureProject(service, projectId, [{ source: 'diagnostics/warnings.tex', path: 'main.tex' }]);
      const overfullLine = svc.lineContaining('diagnostics/warnings.tex', 'AAAAAAAAAA');

      const run = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      const result = run.result;

      expect(result.ok).toBe(true);
      expect(result.status).toBe('warning');
      expect(result.errors).toBe(0);
      expect(result.warnings).toBe(2);
      expect(result.pdf).toBeTruthy();
      expect(result.stale).toBe(false);
      expect(logTexts(result).some((text) => /Build completed with 2 warning\(s\)/.test(text))).toBe(true);

      const boxDiag = result.diagnostics.find((diag) => diag.category === 'box');
      expect(boxDiag).toBeTruthy();
      expect(boxDiag).toMatchObject({
        severity: 'warning',
        category: 'box',
        file: 'main.tex',
        line: overfullLine,
        reliable: true,
      });
      expect(boxDiag?.message).toContain('Overfull \\hbox');

      // Package geometry raises an over-specification warning during package load:
      // it must not be given a fabricated source location.
      const pkgDiag = result.diagnostics.find((diag) => diag.category === 'other');
      expect(pkgDiag).toBeTruthy();
      expect(pkgDiag?.severity).toBe('warning');
      expect(pkgDiag?.reliable).toBe(false);
      expect(pkgDiag?.file).toBeUndefined();
      expect(pkgDiag?.line).toBeUndefined();
      expect(pkgDiag?.message).toContain('Over-specification');
      expect(pkgDiag?.raw).toContain('Package geometry Warning');
      assertConservativeLocations(result.diagnostics);

      // A warning-only compile still produces a valid PDF artifact.
      const pdf = requirePdf(result);
      const pdfBytes = await svc.downloadArtifact(service, pdf);
      expectValidPdf(pdfBytes, pdf);
      const doc = await extractPdfText(pdfBytes);
      expect(doc.numPages).toBe(1);
      expect(doc.text).toContain('Warning Mapping Fixture');
      expect(doc.text).toContain('WARNMARKER');
    });
  });

  /* ================================================================ */
  /* 5. Compile orchestration                                          */
  /* ================================================================ */
  describe('5. Compile orchestration', () => {
    it('serves cache hits, force rebuilds and keeps latest pointing at the newest job', async () => {
      const projectId = 'orchestration-cache';
      await svc.importFixtureProject(service, projectId, [{ source: 'article/main.tex', path: 'main.tex' }]);
      const request = { projectId, mainFile: 'main.tex', engine: 'pdflatex' as const, trust: 'trusted' as const };

      const first = await svc.compile(service, request);
      expect(first.result.ok).toBe(true);
      expect(first.result.cached).toBe(false);
      expect(first.result.stale).toBe(false);
      const job1 = first.result.jobId;
      const pdf1 = requirePdf(first.result);
      expectValidPdf(await svc.downloadArtifact(service, pdf1), pdf1);

      // Second identical request -> cache hit reusing the same job id.
      const cached = await svc.compile(service, request);
      expect(cached.result.cached).toBe(true);
      expect(cached.job.cached).toBe(true);
      expect(cached.result.jobId).toBe(job1);
      expect(cached.result.pdf?.jobId).toBe(job1);
      expect(cached.result.ok).toBe(true);
      expect(cached.result.stale).toBe(false);
      expect(cached.result.durationMs).toBe(0);
      expect(cached.result.logs.some((line) => line.text.includes('EasyTex cache hit'))).toBe(true);

      // Force rebuild -> brand new job, newest artifact wins.
      const forced = await svc.compile(service, { ...request, force: true });
      expect(forced.result.cached).toBe(false);
      expect(forced.result.ok).toBe(true);
      expect(forced.result.jobId).not.toBe(job1);
      expect(forced.result.pdf?.jobId).toBe(forced.result.jobId);
      expect(forced.result.stale).toBe(false);
      const job2 = forced.result.jobId;

      const latest = await svc.apiJson<CompileLatestResponse>(service, '/api/compile/projects/' + projectId + '/latest');
      expect(latest.status).toBe(200);
      expect(latest.body.available).toBe(true);
      expect(latest.body.stale).toBe(false);
      expect(latest.body.result?.jobId).toBe(job2);
      expect(latest.body.result?.jobId).not.toBe(job1);
      expect(latest.body.result?.pdf?.jobId).toBe(job2);
      const latestResult = latest.body.result as CompileResult;
      const latestPdf = requirePdf(latestResult);
      expectValidPdf(await svc.downloadArtifact(service, latestPdf), latestPdf);

      // Another identical request now reuses the forced job.
      const afterForce = await svc.compile(service, request);
      expect(afterForce.result.cached).toBe(true);
      expect(afterForce.result.jobId).toBe(job2);

      // The first job's artifact is still downloadable after the rebuild.
      expectValidPdf(await svc.downloadArtifact(service, pdf1), pdf1);

      // A project that never compiled has no latest PDF.
      const emptyLatest = await svc.apiJson<CompileLatestResponse>(service, '/api/compile/projects/orchestration-empty/latest');
      expect(emptyLatest.status).toBe(200);
      expect(emptyLatest.body.available).toBe(false);
    });

    it('cancels an infinite-loop compile promptly and enforces timeoutMs=5000, keeping the previous PDF', async () => {
      const projectId = 'cancel-timeout';
      await svc.importFixtureProject(service, projectId, [{ source: 'article/main.tex', path: 'main.tex' }]);

      // Previous successful PDF used to verify old-PDF preservation.
      const initialRun = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      const initial = initialRun.result;
      expect(initial.ok).toBe(true);
      const previousPdf = requirePdf(initial);
      const previousBytes = await svc.downloadArtifact(service, previousPdf);
      expectValidPdf(previousBytes, previousPdf);

      // Replace main.tex with a real infinite TeX loop.
      await svc.writeProjectText(service, projectId, 'main.tex', svc.readFixture('errors/infinite-loop.tex'));

      // --- Cancel a running job -------------------------------------------
      const handle = svc.startCompile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      const job = await handle.job;
      expect(job.jobId).not.toBe(initial.jobId);
      expect(job.cached).toBe(false);
      // Wait until the real pdfTeX process is running and streaming output.
      await handle.waitForLog((line) => /This is pdfTeX/i.test(line.text), 20_000);
      const cancelAt = Date.now();
      const cancelRes = await svc.apiJson<{ cancelled: boolean }>(service, '/api/compile/projects/' + projectId + '/cancel', {
        method: 'POST',
        body: { jobId: job.jobId },
      });
      expect(cancelRes.status).toBe(200);
      expect(cancelRes.body.cancelled).toBe(true);
      const cancelled = await handle.done;
      const cancelLatency = Date.now() - cancelAt;
      expect(cancelLatency).toBeLessThan(5000);

      expect(cancelled.jobId).toBe(job.jobId);
      expect(cancelled.status).toBe('cancelled');
      expect(cancelled.ok).toBe(false);
      expect(cancelled.pdf).toBeNull();
      expect(cancelled.stale).toBe(true);
      expect(cancelled.currentPdf?.jobId).toBe(initial.jobId);
      expect(cancelled.message ?? '').toMatch(/cancelled/i);
      expect(logTexts(cancelled).some((text) => text.includes('Compile cancelled by user; previous PDF kept if available.'))).toBe(true);
      expect(logTexts(cancelled).some((text) => text.includes('[EasyTex] Pass 1/3 — pdfLaTeX main.tex'))).toBe(true);

      const latestAfterCancel = await svc.apiJson<CompileLatestResponse>(service, '/api/compile/projects/' + projectId + '/latest');
      expect(latestAfterCancel.body.available).toBe(true);
      expect(latestAfterCancel.body.stale).toBe(true);
      expect(latestAfterCancel.body.result?.jobId).toBe(initial.jobId);
      expect(latestAfterCancel.body.result?.pdf?.jobId).toBe(previousPdf.jobId);
      const oldAfterCancel = await fetchArtifactBytes(service, latestAfterCancel.body.result?.pdf?.pdfUrl as string);
      expectValidPdf(oldAfterCancel);
      expect((await extractPdfText(oldAfterCancel)).text).toContain('QUARTZ-SIGNAL-4711');

      // Cancelling an already finished job is a harmless no-op.
      const secondCancel = await svc.apiJson<{ cancelled: boolean }>(service, '/api/compile/projects/' + projectId + '/cancel', {
        method: 'POST',
        body: { jobId: job.jobId },
      });
      expect(secondCancel.status).toBe(200);
      expect(secondCancel.body.cancelled).toBe(false);

      // --- Timeout (minimum allowed timeoutMs is 5000) ---------------------
      const timeoutStarted = Date.now();
      const timeoutRun = await svc.compile(service, {
        projectId,
        mainFile: 'main.tex',
        engine: 'pdflatex',
        trust: 'trusted',
        timeoutMs: 5000,
      });
      const timeoutElapsed = Date.now() - timeoutStarted;
      const timedOut = timeoutRun.result;
      expect(timedOut.ok).toBe(false);
      expect(timedOut.status).toBe('timeout');
      expect(timedOut.errors).toBeGreaterThanOrEqual(1);
      expect(timedOut.pdf).toBeNull();
      expect(timedOut.stale).toBe(true);
      expect(timedOut.currentPdf?.jobId).toBe(initial.jobId);
      expect(timedOut.message ?? '').toMatch(/timed out/i);
      expect(timeoutElapsed).toBeLessThan(20_000);
      expect(timeoutElapsed).toBeGreaterThanOrEqual(4500);
      expect(timedOut.durationMs).toBeGreaterThanOrEqual(4500);
      expect(timedOut.durationMs).toBeLessThan(20_000);

      const timeoutDiag = timedOut.diagnostics.find((diag) => diag.severity === 'error');
      expect(timeoutDiag).toBeTruthy();
      expect(timeoutDiag?.category).toBe('other');
      expect(timeoutDiag?.message).toContain('timed out');
      expect(timeoutDiag?.raw).toContain('Timeout: 5000ms');
      expect(timeoutDiag?.reliable).toBe(false);
      assertConservativeLocations(timedOut.diagnostics);
      expect(logTexts(timedOut).some((text) => text.includes('Compile timed out after 5s; previous PDF kept if available.'))).toBe(true);

      const latestAfterTimeout = await svc.apiJson<CompileLatestResponse>(service, '/api/compile/projects/' + projectId + '/latest');
      expect(latestAfterTimeout.body.available).toBe(true);
      expect(latestAfterTimeout.body.stale).toBe(true);
      expect(latestAfterTimeout.body.result?.jobId).toBe(initial.jobId);
      expect(latestAfterTimeout.body.result?.pdf?.jobId).toBe(previousPdf.jobId);
      const oldAfterTimeout = await fetchArtifactBytes(service, latestAfterTimeout.body.result?.pdf?.pdfUrl as string);
      expectValidPdf(oldAfterTimeout);
      expect((await extractPdfText(oldAfterTimeout)).text).toContain('QUARTZ-SIGNAL-4711');
    });
  });

  /* ================================================================ */
  /* 6. Export ZIP and re-import                                       */
  /* ================================================================ */
  describe('6. Export ZIP and re-import', () => {
    it('exports a compiled smoke project, unzips it with fflate, re-imports it under a new id and compiles it', async () => {
      const sourceId = 'export-smoke';
      await svc.importFixtureProject(service, sourceId, [
        { source: 'image/main.tex', path: 'main.tex' },
        { source: 'assets/figure.png', path: 'figures/figure.png' },
        { source: 'assets/figure.pdf', path: 'figures/figure.pdf' },
      ]);
      await svc.writeProjectText(service, sourceId, 'notes/readme.md', '# Exported smoke project\n');

      // Source project is a real compiled smoke project.
      const sourceRun = await svc.compile(service, { projectId: sourceId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      expect(sourceRun.result.ok).toBe(true);
      const sourcePdf = requirePdf(sourceRun.result);
      expectValidPdf(await svc.downloadArtifact(service, sourcePdf), sourcePdf);

      const zipBytes = await svc.fetchProjectZip(service, sourceId, 'smoke-export');
      expect(zipBytes.subarray(0, 2).toString('ascii')).toBe('PK');
      const unzipped = unzipSync(new Uint8Array(zipBytes));
      const expectedPaths = ['figures/figure.pdf', 'figures/figure.png', 'main.tex', 'notes/readme.md'];
      // Only the supported project source files are exported; build outputs are not.
      expect(Object.keys(unzipped).sort()).toEqual(expectedPaths);
      expect(Buffer.from(unzipped['figures/figure.png']).equals(svc.readFixtureBytes('assets/figure.png'))).toBe(true);
      expect(Buffer.from(unzipped['figures/figure.pdf']).equals(svc.readFixtureBytes('assets/figure.pdf'))).toBe(true);
      expect(Buffer.from(unzipped['main.tex']).toString('utf8')).toBe(svc.readFixture('image/main.tex'));
      expect(Buffer.from(unzipped['notes/readme.md']).toString('utf8')).toBe('# Exported smoke project\n');

      // Re-import the unzipped entries into a brand new project id.
      const targetId = 'export-reimported';
      const importInputs: ImportFileInput[] = expectedPaths.map((zipPath) => {
        const bytes = Buffer.from(unzipped[zipPath]);
        if (/\.(?:tex|bib|cls|sty|bst|md|txt)$/i.test(zipPath)) return { path: zipPath, text: bytes.toString('utf8') };
        return { path: zipPath, base64: bytes.toString('base64') };
      });
      const imported = await svc.importFiles(service, targetId, importInputs);
      expect(imported.skipped).toEqual([]);
      expect(imported.imported.map((entry) => entry.path).sort()).toEqual(expectedPaths);
      expect(imported.imported.find((entry) => entry.path === 'figures/figure.png')?.encoding).toBe('base64');

      const targetFiles = await svc.listProjectFiles(service, targetId, { text: true });
      const contents: Record<string, string> = {};
      for (const file of targetFiles) if (typeof file.text === 'string') contents[file.path] = file.text;
      expect(detectMainFile(targetFiles.map((file) => file.path), contents)).toBe('main.tex');

      // The re-imported project compiles for real.
      const reimportRun = await svc.compile(service, { projectId: targetId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      const reimport = reimportRun.result;
      expect(reimport.ok).toBe(true);
      expect(reimport.status).toBe('success');
      expect(reimport.errors).toBe(0);
      expect(reimport.warnings).toBe(0);
      expect(reimport.bibliographyTool).toBe('none');
      expect(reimport.diagnostics).toEqual([]);
      const reimportPdf = requirePdf(reimport);
      const reimportBytes = await svc.downloadArtifact(service, reimportPdf);
      expectValidPdf(reimportBytes, reimportPdf);
      const doc = await extractPdfText(reimportBytes);
      expect(doc.numPages).toBe(1);
      expect(doc.text).toContain('Real Graphics Inclusion');
      expect(doc.text).toContain('PNG-FIGURE-CAPTION');
      expect(doc.text).toContain('PDF-FIGURE-CAPTION');
      expect(doc.text).toContain('Semantic Anchor Bank');
      expect(await countPdfImagePaints(reimportBytes)).toBeGreaterThanOrEqual(1);
    });
  });
});

