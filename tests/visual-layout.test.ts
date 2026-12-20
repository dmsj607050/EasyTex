/* ============================================================
 * EasyTex V0.3 — Visual LaTeX Engine real integration tests.
 *
 * Every test drives the real local service (isolated temp data dir + ephemeral
 * port) and the real TeX Live installation: official compiles, object↔PDF
 * mapping from real PDF/SyncTeX geometry, trial candidate compiles, validation
 * against measured PDF geometry, promotion, undo/redo and conflict handling.
 * No fake logs, fake PDFs or synthetic geometry are used for the main flows.
 *
 * The suite skips clearly if a usable TeX installation (pdflatex + synctex)
 * is unavailable; on this machine it runs for real.
 * ============================================================ */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { CompileLatestResponse, LatexDiagnostic } from '../shared/contracts';
import type {
  ApplyPatchesResponse,
  DocumentObjectMap,
  LayoutIntent,
  LayoutValidationReport,
  MappedFloatGeometry,
  SourcePatch,
  TrialResult,
  UndoRedoResponse,
  ValidationCheck,
} from '../shared/visualContracts';
import { validateLayoutCandidate } from '../server/layoutValidation';
import { detectLatexEnvironment } from '../server/environment';
import { buildSourceTablePatches, getDirectionConfirmations, getEffectiveColumnDirection } from '../shared/latexTables';
import * as svc from './helpers/localService';
import { extractPdfText, findTextItem } from './helpers/pdf';
import * as vis from './helpers/visualLayout';

/* ------------------------------------------------------------------ */
/* Suite bootstrap: skip cleanly when TeX/synctex is unavailable       */
/* ------------------------------------------------------------------ */

const service = await svc.startTestService();
const detected = await detectLatexEnvironment(
  { port: service.port, allowedOrigins: service.allowedOrigins },
  { force: true },
);
const missingPrereqs: string[] = [];
if (!detected.tools.pdflatex.available) missingPrereqs.push('pdflatex');
if (!detected.canSynctex) missingPrereqs.push('synctex');
if (!detected.tools.kpsewhich.available) missingPrereqs.push('kpsewhich');
const visualReady = missingPrereqs.length === 0;
if (!visualReady) {
  console.warn(
    '[visual-layout] SKIPPED: the V0.3 visual layout integration suite needs pdflatex + synctex (' +
      missingPrereqs.join(', ') +
      ' missing). Detected distribution: ' +
      (detected.distribution ?? 'none') +
      '. Install TeX Live (with synctex) to run these tests.',
  );
  await svc.closeTestService(service);
}

/* ------------------------------------------------------------------ */
/* Shared assertions / helpers                                         */
/* ------------------------------------------------------------------ */

function expectClose(actual: number, expected: number, tolerance: number, label: string): void {
  if (!Number.isFinite(actual)) throw new Error(label + ': expected a finite number, got ' + String(actual));
  expect(
    Math.abs(actual - expected),
    label + ': actual ' + actual.toFixed(3) + ' vs expected ' + expected.toFixed(3) + ' +/- ' + tolerance,
  ).toBeLessThanOrEqual(tolerance);
}

function check(report: LayoutValidationReport, id: string): ValidationCheck {
  const found = report.checks.find((item) => item.id === id);
  if (!found) {
    throw new Error('Missing validation check "' + id + '"; available: ' + report.checks.map((item) => item.id).join(', '));
  }
  return found;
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

function expectValidPdf(buffer: Buffer, label = 'PDF'): void {
  expect(buffer.length, label + ' should be non-trivial').toBeGreaterThan(5000);
  expect(buffer.subarray(0, 5).toString('ascii'), label + ' header').toBe('%PDF-');
  expect(vis.isPdf(buffer), label + ' helper check').toBe(true);
}

function sourceObject(map: DocumentObjectMap, objectId: string) {
  const found = map.model.objects.find((item) => item.id === objectId);
  if (!found) throw new Error('POM object not found: ' + objectId);
  return found;
}

async function loadVisualProject(
  ts: svc.TestService,
  projectId: string,
  dir: string,
  options: vis.VisualFixtureOptions = {},
) {
  await vis.importVisualFixture(ts, projectId, dir, options);
  const run = await svc.compile(ts, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
  expect(run.result.ok, 'official compile of ' + dir + ' should succeed').toBe(true);
  expect(['success', 'warning']).toContain(run.result.status);
  const mapRes = await vis.getVisualMap(ts, projectId, run.result.jobId);
  expect(mapRes.status, 'map for ' + dir).toBe(200);
  const map = mapRes.body;
  expect(map.projectId).toBe(projectId);
  expect(map.jobId).toBe(run.result.jobId);
  expect(map.engine).toBe('pdflatex');
  const content = await svc.readProjectText(ts, projectId, 'main.tex');
  const files = await vis.loadProjectTextFiles(ts, projectId);
  return { run, map, content, files };
}

const describeVisual = visualReady ? describe : describe.skip;

describeVisual('EasyTex V0.3 visual LaTeX engine (real TeX)', () => {
  afterAll(async () => {
    await svc.closeTestService(service);
  });

  /* ================================================================ */
  /* A. Image edit — fig-single                                       */
  /* ================================================================ */
  describe('A. Image edit (fig-single)', () => {
    it('maps fig:label:fig:single to real PDF image geometry at 0.42\\linewidth, widens it to 0.65\\linewidth and promotes the trial build', async () => {
      const projectId = 'visual-fig-single';
      const { run, map, content, files } = await loadVisualProject(service, projectId, 'fig-single');

      expect(run.result.status).toBe('success');
      expect(run.result.pages).toBe(2);
      expect(map.pageCount).toBe(2);
      expect(map.layout.columns).toBe(1);
      expect(map.layout.pageLayout).toBe('one-column');
      expectClose(map.layout.textLeft, 72, 0.5, 'textLeft');
      expectClose(map.layout.textRight, 540.01, 0.5, 'textRight');
      expectClose(map.layout.columnWidth, vis.textWidth(map), 0.5, 'columnWidth == textWidth');
      const tw = vis.textWidth(map);
      expect(tw).toBeGreaterThan(460);
      expect(tw).toBeLessThan(475);

      const obj = vis.findObject(map, 'fig:single');
      expect(obj.objectId).toBe('fig:label:fig:single');
      expect(obj.type).toBe('figure');
      expect(obj.mapped).toBe(true);
      expect(obj.ambiguous).toBe(false);
      expect(obj.confidence).toBe('high');
      expect(obj.method).toBe('image+caption+sync');
      expect(obj.page).toBe(1);
      expect(obj.envName).toBe('figure');
      expect(obj.sourceColumns).toBe('single');
      expect(obj.column).toBe('single');
      expect(obj.placement).toBe('ht');
      expect(obj.widthExpression).toBe('0.42\\linewidth');
      expect(obj.imagePath).toBe('figures/figure.png');
      expect(obj.sourceFile).toBe('main.tex');
      expect(obj.sourceRange.startLine).toBe(svc.lineContaining('visual/fig-single/main.tex', '\\begin{figure}'));

      // --- Geometry before: body width = 0.42 * textWidth, centred, PNG aspect 320:180.
      const body = obj.bodyRect;
      if (!body) throw new Error('fig:single has no bodyRect');
      expectClose(body.width, 0.42 * tw, 2.0, 'baseline image body width');
      expect(body.width).toBeGreaterThan(190);
      expect(body.width).toBeLessThan(200);
      expectClose(body.width / body.height, 320 / 180, 0.03, 'baseline image aspect ratio');
      expectClose(body.x + body.width / 2, map.layout.textLeft + tw / 2, 2.0, 'baseline image horizontal centre');
      expect(body.x).toBeGreaterThanOrEqual(map.layout.textLeft - 0.5);
      expect(body.x + body.width).toBeLessThanOrEqual(map.layout.textRight + 0.5);
      expect(body.y).toBeGreaterThanOrEqual(0);
      expect(body.y + body.height).toBeLessThanOrEqual(map.layout.pageHeight);
      expectClose(obj.rect.width, tw, 1.0, 'baseline float box width');
      expect(obj.rect.y).toBeLessThanOrEqual(body.y + 0.5);
      expect(obj.rect.y + obj.rect.height).toBeGreaterThanOrEqual(body.y + body.height - 0.5);
      expect(obj.captionRect?.width).toBeGreaterThan(tw - 3);
      expect(obj.measured.bodyWidth).toBeCloseTo(body.width, 0);
      expect(obj.measured.widthRatio).toBeGreaterThan(0.9); // full-width caption box in one-column layout

      // --- Real PDF before: 2 pages, one painted 320x180 image, real caption text.
      const basePdf = await vis.fetchLatestPdf(service, projectId);
      expectValidPdf(basePdf, 'baseline fig-single PDF');
      const baseDoc = await extractPdfText(basePdf);
      expect(baseDoc.numPages).toBe(2);
      expect(baseDoc.text).toContain('SINGLE-FIGURE-CAPTION');
      expect(baseDoc.text).toContain('Visual Layout Figure Fixture');
      const basePaints = await vis.pdfImagePaints(basePdf);
      expect(basePaints).toHaveLength(1);
      expect(basePaints[0]).toMatchObject({ page: 1, naturalWidth: 320, naturalHeight: 180 });

      // --- Plan: one minimal width patch; source outside the patch is untouched.
      const intent = vis.makeIntent(map, obj, {
        widthExpression: '0.65\\linewidth',
        reason: 'Widen Single-column Figure to 0.65 linewidth',
      });
      const plan = vis.planLayout(map, files, intent);
      expect(plan.violations).toEqual([]);
      expect(plan.warnings).toEqual([]);
      expect(plan.noop).toBe(false);
      expect(plan.patches).toHaveLength(1);
      const patch = plan.patches[0];
      expect(patch.file).toBe('main.tex');
      expect(patch.originalText).toBe('width=0.42\\linewidth');
      expect(patch.newText).toBe('width=0.65\\linewidth');
      expect(patch.objectId).toBe(obj.objectId);
      expect(patch.reason).toContain('width');
      vis.assertPatchInvariants(files, plan.patches);
      const expectedSource = content.slice(0, patch.start) + patch.newText + content.slice(patch.end);
      expect(vis.applyPatchesToText(content, plan.patches)).toBe(expectedSource);
      expect(expectedSource.slice(0, patch.start)).toBe(content.slice(0, patch.start));
      expect(expectedSource.slice(patch.start + patch.newText.length)).toBe(content.slice(patch.end));
      expect(countOccurrences(expectedSource, '0.65\\linewidth')).toBe(1);
      expect(countOccurrences(expectedSource, '0.42\\linewidth')).toBe(0);
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(content);

      // --- Trial: real candidate compile + geometry validation.
      const trialRun = await vis.runTrial(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        baseJobId: map.jobId,
        patches: plan.patches,
        intent,
        label: 'A: widen figure',
      });
      const trial = trialRun.trial;
      expect(trialRun.events[0]?.type).toBe('candidate');
      expect(trialRun.events[trialRun.events.length - 1]?.type).toBe('done');
      expect(trialRun.candidateId).toMatch(/^cand-/);
      expect(trialRun.logs.length).toBeGreaterThan(5);
      expect(trialRun.logs.some((line) => /isolated candidate copy/.test(line.text))).toBe(true);
      expect(trial.ok).toBe(true);
      expect(trial.status).toBe('success');
      expect(trial.candidateId).toBe(trialRun.candidateId);
      expect(trial.baseJobId).toBe(map.jobId);
      expect(trial.baseFingerprint).toBe(map.fingerprint);
      expect(trial.candidateFingerprint).toBeTruthy();
      expect(trial.candidateFingerprint).not.toBe(map.fingerprint);
      expect(trial.pages).toBe(2);
      expect(trial.candidatePdfUrl).toBeTruthy();

      const validation = trial.validation;
      expect(validation.status).toBe('satisfied');
      expect(validation.pageCountBefore).toBe(2);
      expect(validation.pageCountAfter).toBe(2);
      expect(validation.movedObjects).toEqual([]);
      expect(validation.newErrors).toEqual([]);
      expect(validation.newUndefinedRefs).toEqual([]);
      expect(validation.newOverfull).toEqual([]);
      expect(validation.templateViolations).toEqual([]);
      expect(check(validation, 'no-compile-errors').status).toBe('pass');
      expect(check(validation, 'target-compiled').status).toBe('pass');
      expect(check(validation, 'column-layout').status).toBe('pass');
      expect(check(validation, 'target-page').status).toBe('pass');
      const widthCheck = check(validation, 'width');
      expect(widthCheck.status).toBe('pass');
      expect(widthCheck.detail).toContain('0.65\\linewidth');
      expect(String(widthCheck.after)).toContain('304.2');
      expect(String(widthCheck.before)).toContain('196.');
      expect(check(validation, 'page-count').status).toBe('pass');
      expect(check(validation, 'other-floats').status).toBe('pass');
      expect(check(validation, 'undefined-refs').status).toBe('pass');
      expect(check(validation, 'overfull').status).toBe('pass');
      expect(validation.before?.bodyWidth).toBeCloseTo(0.42 * tw, 1);
      expect(validation.after?.bodyWidth).toBeCloseTo(0.65 * tw, 1);
      expect(validation.after?.page).toBe(1);
      expect(validation.after?.envName).toBe('figure');

      // Candidate geometry from the real candidate PDF mapping.
      if (!trial.candidateMap) throw new Error('trial.candidateMap is null');
      const candObj = vis.findObject(trial.candidateMap, 'fig:single');
      expect(candObj.widthExpression).toBe('0.65\\linewidth');
      const cbody = candObj.bodyRect;
      if (!cbody) throw new Error('candidate fig:single has no bodyRect');
      expectClose(cbody.width, 0.65 * tw, 2.0, 'candidate image body width');
      expect(cbody.width).toBeGreaterThan(300);
      expect(cbody.width).toBeLessThan(308);
      expectClose(cbody.width / cbody.height, 320 / 180, 0.03, 'candidate image aspect ratio');
      expectClose(cbody.x + cbody.width / 2, map.layout.textLeft + tw / 2, 2.0, 'candidate image horizontal centre');
      expect(candObj.page).toBe(1);

      // Candidate PDF: real bytes, painted image and caption before any promotion.
      const candPdf = await vis.downloadUrl(service, trial.candidatePdfUrl as string);
      expectValidPdf(candPdf, 'candidate PDF');
      const candDoc = await extractPdfText(candPdf);
      expect(candDoc.numPages).toBe(2);
      expect(candDoc.text).toContain('SINGLE-FIGURE-CAPTION');
      const candPaints = await vis.pdfImagePaints(candPdf);
      expect(candPaints).toHaveLength(1);
      expect(candPaints[0]).toMatchObject({ page: 1, naturalWidth: 320, naturalHeight: 180 });

      // Official state is untouched before apply.
      const beforeApplyLatest = await vis.getLatest(service, projectId);
      expect(beforeApplyLatest.result?.jobId).toBe(map.jobId);
      expect(beforeApplyLatest.stale).toBe(false);
      const beforeApplyMap = await vis.getVisualMap(service, projectId);
      expect(beforeApplyMap.status).toBe(200);
      expect(vis.findObject(beforeApplyMap.body, 'fig:single').bodyRect?.width).toBeCloseTo(0.42 * tw, 1);
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(content);

      // --- Apply + promote: candidate build becomes the official job without a second compile.
      const applied = await vis.applyPatches(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        patches: plan.patches,
        candidateId: trial.candidateId,
        intent,
        objectId: obj.objectId,
        reason: intent.reason,
      });
      expect(applied.status).toBe(200);
      const applyBody: ApplyPatchesResponse = applied.body;
      expect(applyBody.ok).toBe(true);
      expect(applyBody.promoted).toBe(true);
      expect(applyBody.promotedJobId).toBeTruthy();
      expect(applyBody.promotedJobId).not.toBe(map.jobId);
      expect(applyBody.fingerprint).toBe(trial.candidateFingerprint);
      expect(applyBody.stale).toBe(false);
      expect(applyBody.latest?.available).toBe(true);
      expect(applyBody.latest?.result?.jobId).toBe(applyBody.promotedJobId);
      expect(applyBody.latest?.stale).toBe(false);
      expect(applyBody.files.map((file) => file.path)).toEqual(['main.tex']);
      expect(applyBody.files[0].content).toBe(expectedSource);
      expect(applyBody.message ?? '').toContain('promoted');

      const latestAfterApply = await vis.getLatest(service, projectId);
      expect(latestAfterApply.result?.jobId).toBe(applyBody.promotedJobId);
      expect(latestAfterApply.result?.fingerprint).toBe(trial.candidateFingerprint);
      expect(latestAfterApply.stale).toBe(false);
      const officialPdf = await vis.downloadUrl(service, latestAfterApply.result?.pdf?.pdfUrl as string);
      expectValidPdf(officialPdf, 'promoted official PDF');
      expect(officialPdf.length).toBe(candPdf.length); // the candidate artifact itself was promoted
      const oldCandidate = await svc.api(service, trial.candidatePdfUrl as string);
      expect(oldCandidate.status).toBe(404); // candidate directory moved to the official job

      // Source after apply: only the width expression changed.
      const newSource = await svc.readProjectText(service, projectId, 'main.tex');
      expect(newSource).toBe(expectedSource);
      const includeLine = newSource.split('\n').find((line) => line.includes('includegraphics') && line.includes('figure.png'));
      expect(includeLine).toContain('width=0.65\\linewidth');
      expect(countOccurrences(newSource, '0.65\\linewidth')).toBe(1);
      expect(countOccurrences(newSource, '0.42\\linewidth')).toBe(0);
      expect(newSource.slice(0, patch.start)).toBe(content.slice(0, patch.start));
      expect(newSource.slice(patch.start + patch.newText.length)).toBe(content.slice(patch.end));

      // Latest map reflects the new width and is bound to the promoted job.
      const afterMapRes = await vis.getVisualMap(service, projectId);
      expect(afterMapRes.status).toBe(200);
      const afterMap = afterMapRes.body;
      expect(afterMap.jobId).toBe(applyBody.promotedJobId);
      expect(afterMap.fingerprint).toBe(trial.candidateFingerprint);
      const afterObj = vis.findObject(afterMap, 'fig:single');
      expect(afterObj.widthExpression).toBe('0.65\\linewidth');
      expectClose(afterObj.bodyRect?.width ?? 0, 0.65 * tw, 2.0, 'post-apply image body width');
      expect(afterObj.page).toBe(1);

      // The promoted candidate moved directories; its SyncTeX input paths must
      // still resolve to the project's source after that move.
      const sourceLine = newSource.slice(0, newSource.indexOf('\\includegraphics')).split('\n').length;
      const forward = await svc.synctexForward(service, {
        projectId, jobId: applyBody.promotedJobId!, file: 'main.tex', line: sourceLine, column: 1,
      });
      expect(forward.status).toBe(200);
      expect(forward.body.ok).toBe(true);
      const reverse = await svc.synctexReverse(service, {
        projectId, jobId: applyBody.promotedJobId!, page: forward.body.page,
        x: forward.body.x + Math.max(0, forward.body.width) / 2,
        y: forward.body.y + Math.max(0, forward.body.height) * 0.6,
      });
      expect(reverse.status).toBe(200);
      expect(reverse.body.ok).toBe(true);
      expect(reverse.body.file).toBe('main.tex');
    }, 90_000);
  });

  /* ================================================================ */
  /* B. Column switch — twocol-floats                                */
  /* ================================================================ */
  describe('B. Column switch (twocol-floats)', () => {
    it('converts single-column fig:single to a full-width figure* at 0.62\\linewidth (page count + float move reported as partial)', async () => {
      const projectId = 'visual-twocol-floats';
      const { run, map, content, files } = await loadVisualProject(service, projectId, 'twocol-floats');
      expect(run.result.pages).toBe(2);
      expect(map.pageCount).toBe(2);
      expect(map.layout.columns).toBe(2);
      expect(map.layout.pageLayout).toBe('two-column');
      expectClose(map.layout.textLeft, 51.84, 0.5, 'two-column textLeft');
      expectClose(map.layout.textRight, 560.16, 0.5, 'two-column textRight');
      expectClose(map.layout.columnWidth, 249.18, 0.5, 'two-column columnWidth');
      const tw = vis.textWidth(map);
      expectClose(tw, 508.32, 0.5, 'two-column textWidth');
      expect(map.layout.columnBounds).toHaveLength(2);
      expectClose(map.layout.columnBounds[0].x, 51.84, 0.5, 'column 1 x');
      expectClose(map.layout.columnBounds[1].x, 310.98, 0.5, 'column 2 x');

      // Baseline: fig:single is a single-column figure on page 2; fig:wide is full-width.
      const fig = vis.findObject(map, 'fig:single');
      expect(fig.objectId).toBe('fig:label:fig:single');
      expect(fig.page).toBe(2);
      expect(fig.envName).toBe('figure');
      expect(fig.sourceColumns).toBe('single');
      expect(fig.column).toBe('single');
      expect(fig.placement).toBe('t');
      expect(fig.widthExpression).toBe('0.86\\linewidth');
      expect(fig.sourceRange.startLine).toBe(svc.lineContaining('visual/twocol-floats/main.tex', 'SINGLE-FIGURE-CAPTION') - 3);
      const figBody = fig.bodyRect;
      if (!figBody) throw new Error('fig:single has no bodyRect');
      expectClose(figBody.width, 0.86 * 249.18, 2.0, 'baseline single-column body width');
      expect(figBody.width).toBeGreaterThan(210);
      expect(figBody.width).toBeLessThan(219);
      expectClose(fig.rect.width, 249.18, 1.5, 'baseline single-column float width');
      expect(figBody.x).toBeGreaterThanOrEqual(51.84 - 0.5);
      expect(figBody.x + figBody.width).toBeLessThanOrEqual(51.84 + 249.18 + 0.5);

      const wide = vis.findObject(map, 'fig:wide');
      expect(wide.page).toBe(2);
      expect(wide.envName).toBe('figure*');
      expect(wide.column).toBe('double');
      expect(wide.sourceColumns).toBe('double');
      expectClose(wide.bodyRect?.width ?? 0, 0.62 * tw, 2.0, 'wide figure body width');
      expect(wide.rect.width).toBeGreaterThan(0.8 * tw);
      expect(wide.bodyRect?.width ?? 0).toBeGreaterThan(300);
      expect(wide.bodyRect?.width ?? 0).toBeLessThan(320);

      // --- Plan: env figure -> figure* (begin/end) + width 0.86 -> 0.62.
      const intent = vis.makeIntent(map, fig, {
        layout: 'double',
        widthExpression: '0.62\\linewidth',
        reason: 'Convert single-column figure to full-width figure* at 0.62 linewidth',
      });
      const plan = vis.planLayout(map, files, intent);
      expect(plan.violations).toEqual([]);
      expect(plan.warnings).toEqual([]);
      expect(plan.noop).toBe(false);
      expect(plan.patches).toHaveLength(3);
      const envPatches = plan.patches.filter((patch) => patch.originalText === 'figure' && patch.newText === 'figure*');
      expect(envPatches).toHaveLength(2);
      const widthPatch = plan.patches.find((patch) => patch.originalText === 'width=0.86\\linewidth');
      expect(widthPatch?.newText).toBe('width=0.62\\linewidth');
      for (const patch of plan.patches) expect(patch.file).toBe('main.tex');
      vis.assertPatchInvariants(files, plan.patches);
      const expectedSource = vis.applyPatchesToText(content, plan.patches);
      expect(expectedSource).toContain('\\begin{figure*}[t]\n\\centering\n\\includegraphics[width=0.62\\linewidth]{figures/figure.png}\n\\caption{SINGLE-FIGURE-CAPTION');
      expect(countOccurrences(expectedSource, '\\begin{figure*}')).toBe(2);
      expect(countOccurrences(expectedSource, '\\begin{figure}')).toBe(0);
      expect(countOccurrences(expectedSource, '\\end{figure*}')).toBe(2);
      expect(countOccurrences(expectedSource, '0.62\\linewidth')).toBe(2);
      expect(countOccurrences(expectedSource, '0.86\\linewidth')).toBe(0);
      // Source outside the patches is byte-identical (the env/width edits are local only).
      const firstPatch = plan.patches[0];
      const lastPatch = plan.patches[plan.patches.length - 1];
      expect(expectedSource.slice(0, firstPatch.start)).toBe(content.slice(0, firstPatch.start));
      expect(expectedSource.slice(lastPatch.end + (expectedSource.length - content.length))).toBe(content.slice(lastPatch.end));

      // --- Trial: candidate env figure*, double column, body ~0.62*textWidth.
      const trialRun = await vis.runTrial(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        baseJobId: map.jobId,
        patches: plan.patches,
        intent,
        label: 'B: figure to figure*',
      });
      const trial = trialRun.trial;
      expect(trial.ok).toBe(true);
      expect(['success', 'warning']).toContain(trial.status);
      expect(trial.candidatePdfUrl).toBeTruthy();
      const validation = trial.validation;
      // Honest partial: the target intent is met, but the float moved to page 3,
      // the page count grew 2 -> 3 and tab:single shifted on page 2.
      expect(validation.status).toBe('partial');
      expect(validation.pageCountBefore).toBe(2);
      expect(validation.pageCountAfter).toBe(3);
      const colCheck = check(validation, 'column-layout');
      expect(colCheck.status).toBe('pass');
      expect(colCheck.detail).toContain('full-width');
      expect(colCheck.after).toContain('figure*');
      const widthCheck = check(validation, 'width');
      expect(widthCheck.status).toBe('pass');
      expect(widthCheck.detail).toContain('0.62\\linewidth');
      expect(String(widthCheck.after)).toContain('315.2');
      const pageCheck = check(validation, 'target-page');
      expect(pageCheck.status).toBe('warn');
      expect(pageCheck.detail).toMatch(/moved from page 2 to 3/);
      const pageCountCheck = check(validation, 'page-count');
      expect(pageCountCheck.status).toBe('warn');
      expect(pageCountCheck.detail).toMatch(/Page count changed 2 .* 3/);
      const otherFloatsCheck = check(validation, 'other-floats');
      expect(otherFloatsCheck.status).toBe('warn');
      expect(otherFloatsCheck.detail).toContain('tab:single');
      expect(validation.movedObjects.length).toBeGreaterThanOrEqual(1);
      expect(validation.movedObjects.some((moved) => moved.objectId === 'tab:label:tab:single' && moved.beforePage === 2 && moved.afterPage === 2)).toBe(true);
      expect(check(validation, 'undefined-refs').status).toBe('pass');
      expect(check(validation, 'template').status).toBe('pass');
      expect(validation.newUndefinedRefs).toEqual([]);
      expect(validation.after?.envName).toBe('figure*');
      expect(validation.after?.page).toBe(3);
      expect(validation.after?.column).toBe('double');
      expect(validation.before?.bodyWidth).toBeCloseTo(0.86 * 249.18, 1);
      expect(validation.after?.bodyWidth).toBeCloseTo(0.62 * tw, 1);

      if (!trial.candidateMap) throw new Error('trial.candidateMap is null');
      expect(trial.candidateMap.pageCount).toBe(3);
      const candFig = vis.findObject(trial.candidateMap, 'fig:single');
      expect(candFig.envName).toBe('figure*');
      expect(candFig.sourceColumns).toBe('double');
      expect(candFig.column).toBe('double');
      expect(candFig.page).toBe(3);
      expect(candFig.widthExpression).toBe('0.62\\linewidth');
      const candBody = candFig.bodyRect;
      if (!candBody) throw new Error('candidate fig:single has no bodyRect');
      expectClose(candBody.width, 0.62 * tw, 2.0, 'candidate full-width body width');
      expect(candBody.width).toBeGreaterThan(300);
      expect(candBody.width).toBeLessThan(320);
      expectClose(candBody.width / candBody.height, 320 / 180, 0.03, 'candidate image aspect ratio');
      // The full-width figure* box spans both columns (> 0.8 text width) and is centred on the page.
      expect(candFig.rect.width).toBeGreaterThan(0.8 * tw);
      expectClose(candFig.rect.width, 474.88, 2.0, 'candidate figure* box width');
      expectClose(candBody.x + candBody.width / 2, map.layout.textLeft + tw / 2, 5.0, 'candidate image centre (page centre)');
      // The untouched fig:wide stays a full-width figure* on page 2.
      const candWide = vis.findObject(trial.candidateMap, 'fig:wide');
      expect(candWide.envName).toBe('figure*');
      expect(candWide.page).toBe(2);
      expect(candWide.bodyRect?.width).toBeCloseTo(0.62 * tw, 1);

      const candPdf = await vis.downloadUrl(service, trial.candidatePdfUrl as string);
      expectValidPdf(candPdf, 'candidate B PDF');
      const candDoc = await extractPdfText(candPdf);
      expect(candDoc.numPages).toBe(3);
      expect(candDoc.pageTexts[2]).toContain('SINGLE-FIGURE-CAPTION');
      expect(candDoc.text).toContain('WIDE-FIGURE-CAPTION');
      const candPaints = await vis.pdfImagePaints(candPdf);
      expect(candPaints).toHaveLength(2); // fig:wide + converted fig:single
      expect(candPaints.every((paint) => paint.naturalWidth === 320 && paint.naturalHeight === 180)).toBe(true);

      // --- Apply + promote.
      const applied = await vis.applyPatches(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        patches: plan.patches,
        candidateId: trial.candidateId,
        intent,
        objectId: fig.objectId,
      });
      expect(applied.status).toBe(200);
      expect(applied.body.promoted).toBe(true);
      expect(applied.body.promotedJobId).toBeTruthy();
      expect(applied.body.fingerprint).toBe(trial.candidateFingerprint);
      expect(applied.body.stale).toBe(false);
      expect(applied.body.latest?.result?.jobId).toBe(applied.body.promotedJobId);
      expect(applied.body.files.map((file) => file.path)).toEqual(['main.tex']);

      const newSource = await svc.readProjectText(service, projectId, 'main.tex');
      expect(newSource).toBe(expectedSource);
      expect(countOccurrences(newSource, '\\begin{figure*}')).toBe(2);
      expect(countOccurrences(newSource, '\\begin{figure}')).toBe(0);
      expect(countOccurrences(newSource, '0.62\\linewidth')).toBe(2);
      // The figure* environment and caption are intact in source.
      const figIdx = newSource.indexOf('\\begin{figure*}[t]\n\\centering\n\\includegraphics[width=0.62\\linewidth]{figures/figure.png}\n\\caption{SINGLE-FIGURE-CAPTION');
      expect(figIdx).toBeGreaterThan(0);
      expect(newSource.indexOf('\\end{figure*}', figIdx)).toBeGreaterThan(figIdx);

      const afterMapRes = await vis.getVisualMap(service, projectId);
      expect(afterMapRes.status).toBe(200);
      const afterMap = afterMapRes.body;
      expect(afterMap.jobId).toBe(applied.body.promotedJobId);
      expect(afterMap.pageCount).toBe(3);
      expect(afterMap.layout.columns).toBe(2);
      const afterFig = vis.findObject(afterMap, 'fig:single');
      expect(afterFig.envName).toBe('figure*');
      expect(afterFig.sourceColumns).toBe('double');
      expect(afterFig.column).toBe('double');
      expect(afterFig.page).toBe(3);
      expect(afterFig.widthExpression).toBe('0.62\\linewidth');
      expectClose(afterFig.bodyRect?.width ?? 0, 0.62 * tw, 2.0, 'post-apply full-width body width');
      expect(afterFig.rect.width).toBeGreaterThan(0.8 * tw);
    }, 90_000);
  });

  /* ================================================================ */
  /* C. Drag intent — cross-page                                     */
  /* ================================================================ */
  describe('C. Drag intent (cross-page)', () => {
    it('moves tab:crosspage from page-2 bottom to page-2 top before a page-2 anchor with [t], preserving source outside the move', async () => {
      const projectId = 'visual-cross-page';
      const { run, map, content, files } = await loadVisualProject(service, projectId, 'cross-page');
      expect(run.result.status).toBe('success');
      expect(run.result.pages).toBe(2);
      expect(map.layout.columns).toBe(2);
      const tw = vis.textWidth(map);
      const th = vis.textHeight(map);
      const topZone = map.layout.textTop + 0.24 * th;
      const bottomZone = map.layout.textBottom - 0.24 * th;

      // Baseline: the table is deferred to the bottom of page 2.
      const table = vis.findObject(map, 'tab:crosspage');
      expect(table.objectId).toBe('tab:label:tab:crosspage');
      expect(table.type).toBe('table');
      expect(table.mapped).toBe(true);
      expect(table.page).toBe(2);
      expect(table.placement).toBe('b');
      expect(table.column).toBe('single');
      expect(table.sourceRange.startLine).toBe(svc.lineContaining('visual/cross-page/main.tex', '\\begin{table}[b]'));
      const baseTableRange = sourceObject(map, table.objectId).range;
      expect(table.rect.y).toBeGreaterThan(bottomZone - 80);
      expect(table.rect.y).toBeGreaterThanOrEqual(bottomZone);
      expect(table.rect.y + table.rect.height).toBeLessThanOrEqual(map.layout.textBottom + 1);
      expect(table.captionRect?.width).toBeLessThanOrEqual(map.layout.columnWidth + 1);

      // Pick a real page-2 anchor from map.anchors (first paragraph on page 2).
      const page2Anchors = map.anchors.filter((anchor) => anchor.page === 2).sort((a, b) => a.line - b.line);
      expect(page2Anchors.length).toBeGreaterThanOrEqual(5);
      const anchor = page2Anchors[0];
      expect(anchor.kind).toBe('paragraph');
      expect(anchor.file).toBe('main.tex');
      expect(anchor.line).toBe(svc.lineContaining('visual/cross-page/main.tex', 'Second paragraph 4'));
      expect(anchor.y).toBeLessThanOrEqual(topZone);
      expect(anchor.y).toBeGreaterThanOrEqual(map.layout.textTop - 15);

      // --- Intent: page-top of page 2, anchor before, placement [t].
      const intent = vis.makeIntent(map, table, {
        target: { kind: 'page-top', page: 2, anchor: vis.anchorRef(anchor, 'before') },
        placement: 't',
        reason: 'Drag table to the top of page 2 before the selected paragraph',
      });
      const plan = vis.planLayout(map, files, intent);
      expect(plan.violations).toEqual([]);
      expect(plan.warnings).toEqual([]);
      expect(plan.noop).toBe(false);
      // Move = insert edited env before the anchor + delete the original env.
      expect(plan.patches).toHaveLength(2);
      const insertPatch = plan.patches.find((patch) => patch.originalText === '' && patch.newText.includes('\\begin{table}[t]'));
      const deletePatch = plan.patches.find((patch) => patch.newText === '' && patch.originalText.includes('\\begin{table}[b]'));
      if (!insertPatch || !deletePatch) throw new Error('Expected insert + delete move patches');
      expect(insertPatch.file).toBe('main.tex');
      expect(deletePatch.file).toBe('main.tex');
      expect(insertPatch.newText).toContain('CROSSPAGE-TABLE-CAPTION');
      expect(insertPatch.newText).toContain('\\end{table}');
      expect(insertPatch.newText).not.toContain('\\begin{table}[b]');
      expect(insertPatch.start).toBe(content.indexOf('Second paragraph 4'));
      expect(deletePatch.start).toBe(baseTableRange.start);
      // The move deletes the env plus its trailing newline; the env slice itself must match exactly.
      expect(deletePatch.end).toBeGreaterThanOrEqual(baseTableRange.end);
      expect(deletePatch.end).toBeLessThanOrEqual(baseTableRange.end + 2);
      expect(deletePatch.originalText.startsWith(content.slice(baseTableRange.start, baseTableRange.end))).toBe(true);
      expect(deletePatch.originalText.slice(baseTableRange.end - baseTableRange.start).trim()).toBe('');
      vis.assertPatchInvariants(files, plan.patches);
      const expectedSource = vis.applyPatchesToText(content, plan.patches);
      // Table env now appears before the anchor exactly once; original bottom env removed.
      expect(expectedSource.indexOf('\\begin{table}[t]')).toBeGreaterThan(0);
      expect(expectedSource.indexOf('\\begin{table}[t]')).toBeLessThan(expectedSource.indexOf('Second paragraph 4'));
      expect(countOccurrences(expectedSource, '\\begin{table}')).toBe(1);
      expect(countOccurrences(expectedSource, '\\begin{table}[b]')).toBe(0);
      expect(countOccurrences(expectedSource, 'CROSSPAGE-TABLE-CAPTION')).toBe(1);
      // No [H], \clearpage, \newpage, margin or \usepackage was introduced.
      for (const forbidden of ['\\clearpage', '\\newpage', '[H]']) {
        expect(countOccurrences(expectedSource, forbidden), 'must not introduce ' + forbidden).toBe(countOccurrences(content, forbidden));
      }
      expect(countOccurrences(expectedSource, '\\usepackage')).toBe(countOccurrences(content, '\\usepackage'));
      expect(countOccurrences(expectedSource, 'margin=')).toBe(countOccurrences(content, 'margin='));
      for (const token of ['\\clearpage', '\\newpage', '[H]', '\\usepackage', 'margin=']) {
        expect(insertPatch.newText).not.toContain(token);
        expect(deletePatch.newText).not.toContain(token);
      }
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(content);

      // --- Trial: target near top of page 2, placement [t], validation satisfied.
      const trialRun = await vis.runTrial(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        baseJobId: map.jobId,
        patches: plan.patches,
        intent,
        label: 'C: drag table to page 2 top',
      });
      const trial = trialRun.trial;
      expect(trial.ok).toBe(true);
      expect(trial.status).toBe('success');
      expect(trial.candidatePdfUrl).toBeTruthy();
      const validation = trial.validation;
      expect(validation.status).toBe('satisfied');
      expect(validation.pageCountBefore).toBe(2);
      expect(validation.pageCountAfter).toBe(2);
      expect(validation.movedObjects).toEqual([]);
      expect(validation.newUndefinedRefs).toEqual([]);
      expect(validation.newOverfull).toEqual([]);
      const targetPageCheck = check(validation, 'target-page');
      expect(targetPageCheck.status).toBe('pass');
      expect(targetPageCheck.detail).toContain('near top of page 2');
      expect(String(targetPageCheck.before)).toContain('668');
      expect(String(targetPageCheck.after)).toMatch(/5[0-9]\.[0-9]/);
      const placementCheck = check(validation, 'placement');
      expect(placementCheck.status).toBe('pass');
      expect(placementCheck.before).toBe('[b]');
      expect(placementCheck.after).toBe('[t]');
      expect(check(validation, 'page-count').status).toBe('pass');
      expect(check(validation, 'other-floats').status).toBe('pass');
      expect(check(validation, 'column-layout').status).toBe('pass');
      expect(check(validation, 'undefined-refs').status).toBe('pass');
      expect(validation.after?.page).toBe(2);
      expect(validation.after?.envName).toBe('table');
      expect(validation.after?.placement).toBe('t');
      expect(validation.after?.sourceLine).toBe(anchor.line);
      expect(validation.after?.rect.y).toBeLessThanOrEqual(topZone);
      expect(validation.before?.rect.y).toBeGreaterThanOrEqual(bottomZone);
      expect(validation.after?.rect.width).toBeCloseTo(map.layout.columnWidth, 0);

      if (!trial.candidateMap) throw new Error('trial.candidateMap is null');
      const candTable = vis.findObject(trial.candidateMap, 'tab:crosspage');
      expect(candTable.page).toBe(2);
      expect(candTable.placement).toBe('t');
      expect(candTable.sourceRange.startLine).toBe(anchor.line);
      expect(candTable.rect.y).toBeLessThanOrEqual(topZone);
      expect(candTable.rect.y).toBeGreaterThanOrEqual(map.layout.textTop - 10);
      expect(candTable.bodyRect?.width).toBeGreaterThan(100);
      const candAnchors = trial.candidateMap.anchors.filter((item) => item.file === 'main.tex' && item.page === 2);
      expect(candAnchors.length).toBeGreaterThanOrEqual(5);
      expect(candAnchors.some((item) => item.line === anchor.line + 14)).toBe(true); // the anchor moved down after the table

      const candPdf = await vis.downloadUrl(service, trial.candidatePdfUrl as string);
      expectValidPdf(candPdf, 'candidate C PDF');
      const candDoc = await extractPdfText(candPdf);
      expect(candDoc.numPages).toBe(2);
      expect(candDoc.pageTexts[1]).toContain('CROSSPAGE-TABLE-CAPTION');
      expect(candDoc.pageTexts[1]).toContain('Alpha');
      expect(candDoc.pageTexts[1]).toContain('44.2');
      // The table caption is on page 2, near the top: its first text item is above the top-zone threshold.
      const captionItem = findTextItem(candDoc, 'CROSSPAGE-TABLE-CAPTION');
      if (!captionItem) throw new Error('caption text not found in candidate PDF');
      expect(captionItem.page).toBe(2);
      const pageTwo = candDoc.pages.find((page) => page.page === 2);
      if (!pageTwo) throw new Error('page 2 missing');
      expect(pageTwo.height - captionItem.y).toBeLessThanOrEqual(topZone + 15);

      // --- Apply + promote; source table env is before the anchor and official map matches.
      const applied = await vis.applyPatches(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        patches: plan.patches,
        candidateId: trial.candidateId,
        intent,
        objectId: table.objectId,
      });
      expect(applied.status).toBe(200);
      expect(applied.body.promoted).toBe(true);
      expect(applied.body.promotedJobId).toBeTruthy();
      expect(applied.body.stale).toBe(false);
      expect(applied.body.latest?.result?.jobId).toBe(applied.body.promotedJobId);
      expect(applied.body.files.map((file) => file.path)).toEqual(['main.tex']);

      const newSource = await svc.readProjectText(service, projectId, 'main.tex');
      expect(newSource).toBe(expectedSource);
      expect(newSource.indexOf('\\begin{table}[t]')).toBeLessThan(newSource.indexOf('Second paragraph 4'));
      expect(countOccurrences(newSource, '\\begin{table}')).toBe(1);
      expect(countOccurrences(newSource, 'CROSSPAGE-TABLE-CAPTION')).toBe(1);
      for (const forbidden of ['\\clearpage', '\\newpage', '[H]']) {
        expect(countOccurrences(newSource, forbidden)).toBe(countOccurrences(content, forbidden));
      }
      expect(countOccurrences(newSource, '\\usepackage')).toBe(countOccurrences(content, '\\usepackage'));
      expect(countOccurrences(newSource, 'margin=')).toBe(countOccurrences(content, 'margin='));

      const afterMapRes = await vis.getVisualMap(service, projectId);
      expect(afterMapRes.status).toBe(200);
      const afterMap = afterMapRes.body;
      expect(afterMap.jobId).toBe(applied.body.promotedJobId);
      expect(afterMap.pageCount).toBe(2);
      const afterTable = vis.findObject(afterMap, 'tab:crosspage');
      expect(afterTable.page).toBe(2);
      expect(afterTable.placement).toBe('t');
      expect(afterTable.sourceRange.startLine).toBe(anchor.line);
      expect(afterTable.rect.y).toBeLessThanOrEqual(afterMap.layout.textTop + 0.24 * (afterMap.layout.textBottom - afterMap.layout.textTop));
      expect(afterTable.bodyRect?.width).toBeGreaterThan(100);
    }, 90_000);
  });

  /* ================================================================ */
  /* D. Source-backed Smart Table — tables                           */
  /* ================================================================ */
  describe('D. Source table editing (tables)', () => {
    it('edits 48.6 -> 55.5 with auto highlights, verifies real PDF text, promotes, infers wide-table directions and keeps the complex table read-only', async () => {
      const projectId = 'visual-tables';
      const { run, map, content, files } = await loadVisualProject(service, projectId, 'tables');
      expect(run.result.pages).toBe(2);
      expect(map.pageCount).toBe(2);
      expect(map.layout.columns).toBe(2);
      expect(map.objects).toHaveLength(3);

      const stdObj = vis.findObject(map, 'tab:standard');
      const wideObj = vis.findObject(map, 'tab:wide-standard');
      const complexObj = vis.findObject(map, 'tab:complex-readonly');
      expect(stdObj.page).toBe(1);
      expect(stdObj.envName).toBe('table');
      expect(stdObj.column).toBe('single');
      expect(wideObj.page).toBe(2);
      expect(wideObj.envName).toBe('table*');
      expect(wideObj.column).toBe('double');
      expect(complexObj.page).toBe(2);
      expect(complexObj.envName).toBe('table');
      expect(complexObj.column).toBe('single');
      expect([stdObj, wideObj, complexObj].every((object) => object.mapped && object.confidence === 'high')).toBe(true);

      // --- Parse the three tables from source (real shared/latexTables parser).
      const stdModel = vis.tableModelFor(map, stdObj, content);
      const wideModel = vis.tableModelFor(map, wideObj, content);
      const complexModel = vis.tableModelFor(map, complexObj, content);

      expect(stdModel.editability).toBe('full');
      expect(stdModel.readonlyReasons).toEqual([]);
      expect(stdModel.rules).toBe('booktabs');
      expect(stdModel.colSpec).toBe('lccc');
      expect(stdModel.rows).toHaveLength(5); // header + 4 data rows
      expect(stdModel.columns.map((column) => column.headerText)).toEqual(['Method', 'mIoU (%)', 'OA (%)', 'FPS']);
      expect(stdModel.columns.map((column) => column.direction)).toEqual(['none', 'max', 'max', 'max']);
      // V0.4 metric-name heuristic: mIoU/OA/FPS are recognized as higher-is-better => inferred.
      expect(stdModel.columns.map((column) => column.directionSource)).toEqual(['default', 'inferred', 'inferred', 'inferred']);
      expect(stdModel.columns.map((column) => column.directionBasis)).toEqual(['default', 'metric', 'metric', 'metric']);
      expect(stdModel.columns.map((column) => column.directionCertain)).toEqual([true, true, true, true]);
      expect(getDirectionConfirmations(stdModel)).toEqual([]);
      expect(stdModel.rows[0].kind).toBe('header');
      expect(stdModel.rows.slice(1).every((row) => row.kind === 'data')).toBe(true);
      expect(stdModel.rows[0].cells.every((cell) => cell.editable === false)).toBe(true);
      expect(stdModel.rows.slice(1).every((row) => row.cells.every((cell) => cell.editable === true))).toBe(true);
      expect(stdModel.rows[4].cells.map((cell) => cell.value)).toEqual(['GeoAnchor', '48.6', '81.2', '21.8']);
      expect(stdModel.file).toBe('main.tex');
      expect(stdModel.tableRange.start).toBe(sourceObject(map, stdObj.objectId).range.start);

      // Wide table: explicit arrow headers are inferred as max/max/min/max directions.
      expect(wideModel.editability).toBe('full');
      expect(wideModel.columns.slice(1).map((column) => column.direction)).toEqual(['max', 'max', 'min', 'max']);
      expect(wideModel.columns.slice(1).map((column) => column.directionSource)).toEqual(['inferred', 'inferred', 'inferred', 'inferred']);
      expect(wideModel.columns.slice(1).map((column) => column.directionBasis)).toEqual(['arrow', 'arrow', 'arrow', 'arrow']);
      expect(wideModel.columns.slice(1).map((column) => column.directionCertain)).toEqual([true, true, true, true]);
      expect(getEffectiveColumnDirection(wideModel.columns[1])).toBe('max');
      expect(getEffectiveColumnDirection(wideModel.columns[3])).toBe('min');
      expect(getEffectiveColumnDirection(wideModel.columns[4])).toBe('max');
      expect(wideModel.rows.map((row) => row.cells.map((cell) => cell.value))).toEqual([
        ['Method', 'mIoU (%) ↑', 'OA (%) ↑', 'Params (M) ↓', 'FPS ↑'],
        ['MaskCLIP', '39.4', '75.1', '86.2', '24.3'],
        ['SCLIP', '42.8', '77.6', '86.2', '23.9'],
        ['GeoAnchor', '52.3', '83.7', '92.4', '21.8'],
      ]);

      // Complex table: read-only with real reasons; no editable cells.
      expect(complexModel.editability).toBe('readonly');
      expect(complexModel.readonlyReasons.some((reason) => /multicolumn/i.test(reason))).toBe(true);
      expect(complexModel.readonlyReasons.some((reason) => /ragged row/i.test(reason))).toBe(true);
      expect(complexModel.rows.flatMap((row) => row.cells).every((cell) => cell.editable === false)).toBe(true);
      const complexPom = sourceObject(map, complexObj.objectId);
      expect(complexPom.capabilities).toContain('source-only');
      expect(complexPom.capabilities).not.toContain('table-data');

      // --- Standard table: edit row 4 / col 1 GeoAnchor mIoU 48.6 -> 55.5.
      const stdPlan = buildSourceTablePatches({ model: stdModel, edits: { values: { '4,1': '55.5' } } });
      expect(stdPlan.noChanges).toBe(false);
      expect(stdPlan.warnings).toEqual([]);
      expect(stdPlan.tableEdit.changedCells).toHaveLength(1);
      expect(stdPlan.tableEdit.changedCells[0]).toMatchObject({
        row: 4,
        column: 1,
        before: '48.6',
        after: '55.5',
        highlight: 'best',
      });
      expect(stdPlan.tableEdit.changedCells[0].rendered).toContain('\\textbf{55.5}');
      // Auto highlights: new best/second cells get managed wrappers.
      const highlightMarks = stdPlan.tableEdit.highlightChanges.map((change) => [change.row, change.column, change.after].join(':')).sort();
      expect(highlightMarks).toEqual(['1:3:second', '2:1:second', '2:2:second', '3:3:best', '4:1:best', '4:2:best']);
      expect(stdPlan.patches).toHaveLength(6); // 5 highlight-only cells + 1 value+highlight cell
      for (const patch of stdPlan.patches) {
        expect(patch.file).toBe('main.tex');
        expect(patch.objectId).toBe(stdObj.objectId);
        // Minimal cell patches stay strictly inside the standard table environment.
        expect(patch.start).toBeGreaterThanOrEqual(stdModel.tableRange.start);
        expect(patch.end).toBeLessThanOrEqual(stdModel.tableRange.end);
      }
      vis.assertPatchInvariants(files, stdPlan.patches);
      const expectedSource = vis.applyPatchesToText(content, stdPlan.patches);
      const delta = expectedSource.length - content.length;
      expect(expectedSource.slice(0, stdModel.tableRange.start)).toBe(content.slice(0, stdModel.tableRange.start));
      expect(expectedSource.slice(stdModel.tableRange.end + delta)).toBe(content.slice(stdModel.tableRange.end));
      expect(countOccurrences(expectedSource, '48.6')).toBe(0);
      expect(countOccurrences(expectedSource, '55.5')).toBe(1);
      for (const rendered of ['\\textbf{55.5}', '\\textbf{81.2}', '\\textbf{28.4}', '\\underline{42.8}', '\\underline{77.6}', '\\underline{24.3}']) {
        expect(expectedSource, 'rendered cell ' + rendered).toContain(rendered);
      }
      expect(expectedSource).toContain('GeoAnchor & \\textbf{55.5} & \\textbf{81.2} & 21.8 \\\\');
      // Other tables are byte-identical (all patches live inside the standard table).
      expect(countOccurrences(expectedSource, 'WIDE-STANDARD-TABLE-CAPTION')).toBe(1);
      expect(countOccurrences(expectedSource, 'COMPLEX-TABLE-CAPTION')).toBe(1);

      // --- Trial with tableEdit: values verified against the real candidate PDF text.
      const trialRun = await vis.runTrial(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        baseJobId: map.jobId,
        patches: stdPlan.patches,
        tableEdit: stdPlan.tableEdit,
        label: 'D: edit GeoAnchor mIoU to 55.5',
      });
      const trial = trialRun.trial;
      expect(trial.ok).toBe(true);
      expect(['success', 'warning']).toContain(trial.status);
      expect(trial.candidatePdfUrl).toBeTruthy();
      expect(trial.tableEdit?.tableObjectId).toBe(stdObj.objectId);
      const validation = trial.validation;
      expect(validation.status).toBe('satisfied');
      expect(validation.pageCountBefore).toBe(2);
      expect(validation.pageCountAfter).toBe(2);
      expect(validation.movedObjects).toEqual([]);
      const cellCheck = check(validation, 'cell-values');
      expect(cellCheck.status).toBe('pass');
      expect(cellCheck.detail).toContain('55.5');
      expect(cellCheck.detail).toContain('found');
      expect(String(cellCheck.after)).toContain('55.5');
      const styleCheck = check(validation, 'highlight-styles');
      expect(styleCheck.status).toBe('pass');
      expect(styleCheck.detail).toContain('bold');
      expect(styleCheck.detail).toContain('underline');
      expect(check(validation, 'target-compiled').status).toBe('pass');
      expect(check(validation, 'template').status).toBe('pass');
      expect(check(validation, 'other-floats').status).toBe('pass');
      expect(check(validation, 'page-count').status).toBe('pass');
      expect(check(validation, 'undefined-refs').status).toBe('pass');
      expect(check(validation, 'overfull').status).toBe('pass');

      const candPdf = await vis.downloadUrl(service, trial.candidatePdfUrl as string);
      expectValidPdf(candPdf, 'candidate D PDF');
      const candDoc = await extractPdfText(candPdf);
      expect(candDoc.numPages).toBe(2);
      expect(candDoc.text).toContain('55.5');
      expect(candDoc.text).not.toContain('48.6');
      expect(candDoc.text).toContain('GeoAnchor');
      expect(candDoc.text).toContain('STANDARD-TABLE-CAPTION');
      // Other tables still present and untouched in the candidate PDF.
      expect(candDoc.text).toContain('WIDE-STANDARD-TABLE-CAPTION');
      expect(candDoc.text).toContain('COMPLEX-TABLE-CAPTION');
      expect(candDoc.text).toContain('92.4');
      expect(candDoc.text).toContain('86.2');

      if (!trial.candidateMap) throw new Error('trial.candidateMap is null');
      expect(vis.findObject(trial.candidateMap, 'tab:standard').page).toBe(1);
      expect(vis.findObject(trial.candidateMap, 'tab:wide-standard').page).toBe(2);
      expect(vis.findObject(trial.candidateMap, 'tab:complex-readonly').page).toBe(2);

      // --- Apply + promote; source has managed wrappers and \textbf{55.5}.
      const applied = await vis.applyPatches(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        patches: stdPlan.patches,
        candidateId: trial.candidateId,
        tableEdit: stdPlan.tableEdit,
        objectId: stdObj.objectId,
      });
      expect(applied.status).toBe(200);
      expect(applied.body.promoted).toBe(true);
      expect(applied.body.promotedJobId).toBeTruthy();
      expect(applied.body.stale).toBe(false);
      expect(applied.body.files.map((file) => file.path)).toEqual(['main.tex']);
      const newSource = await svc.readProjectText(service, projectId, 'main.tex');
      expect(newSource).toBe(expectedSource);
      expect(countOccurrences(newSource, '\\textbf{55.5}')).toBe(1);
      expect(countOccurrences(newSource, '48.6')).toBe(0);
      const changedLines = newSource.split('\n').filter((line, index) => line !== content.split('\n')[index]);
      expect(changedLines).toHaveLength(4); // only the four data rows of tab:standard changed
      expect(changedLines.join('\n')).toContain('GeoAnchor & \\textbf{55.5} & \\textbf{81.2} & 21.8 \\\\');

      // Other floats are not falsely flagged after promotion: wide/complex stay on page 2 at the same Y.
      const afterMapRes = await vis.getVisualMap(service, projectId);
      expect(afterMapRes.status).toBe(200);
      const afterMap = afterMapRes.body;
      expect(afterMap.jobId).toBe(applied.body.promotedJobId);
      const afterWide = vis.findObject(afterMap, 'tab:wide-standard');
      const afterComplex = vis.findObject(afterMap, 'tab:complex-readonly');
      expect(afterWide.page).toBe(wideObj.page);
      expect(afterComplex.page).toBe(complexObj.page);
      expectClose(afterWide.rect.y, wideObj.rect.y, 1.5, 'wide table Y after cell edit');
      expectClose(afterComplex.rect.y, complexObj.rect.y, 1.5, 'complex table Y after cell edit');

      // --- Wide table: edit one cell (MaskCLIP FPS 24.3 -> 24.4) — only targeted cells change.
      const widePlan = buildSourceTablePatches({ model: wideModel, edits: { values: { '1,4': '24.4' } } });
      expect(widePlan.noChanges).toBe(false);
      expect(widePlan.tableEdit.changedCells).toHaveLength(1);
      expect(widePlan.tableEdit.changedCells[0]).toMatchObject({ row: 1, column: 4, before: '24.3', after: '24.4', highlight: 'best' });
      expect(widePlan.tableEdit.changedCells[0].rendered).toContain('\\textbf{24.4}');
      expect(widePlan.patches.length).toBeGreaterThanOrEqual(1);
      for (const patch of widePlan.patches) {
        expect(patch.file).toBe('main.tex');
        expect(patch.objectId).toBe(wideObj.objectId);
        expect(patch.start).toBeGreaterThanOrEqual(wideModel.tableRange.start);
        expect(patch.end).toBeLessThanOrEqual(wideModel.tableRange.end);
      }
      vis.assertPatchInvariants(files, widePlan.patches);
      const valuePatches = widePlan.patches.filter((patch) => patch.newText.includes('24.4'));
      expect(valuePatches).toHaveLength(1);
      expect(valuePatches[0].originalText).toContain('24.3');
      expect(valuePatches[0].newText).toContain('\\textbf{24.4}');
      for (const patch of widePlan.patches) {
        if (patch === valuePatches[0]) continue;
        // Highlight-only patches keep the original numeric value and only add a managed wrapper.
        const numeric = /(\d+\.\d+)/.exec(patch.originalText);
        expect(numeric).toBeTruthy();
        expect(patch.newText).toContain(numeric ? numeric[1] : '');
        expect(/\\textbf\{|\\underline\{/.test(patch.newText)).toBe(true);
      }
      const wideExpected = vis.applyPatchesToText(content, widePlan.patches);
      const wideDelta = wideExpected.length - content.length;
      // Patches only touch the wide table: the standard and complex tables stay byte-identical.
      expect(wideExpected.slice(0, wideModel.tableRange.start)).toBe(content.slice(0, wideModel.tableRange.start));
      expect(wideExpected.slice(wideModel.tableRange.end + wideDelta)).toBe(content.slice(wideModel.tableRange.end));
      for (const value of ['39.4', '75.1', '86.2', '42.8', '77.6', '52.3', '83.7', '92.4', '23.9', '21.8']) {
        expect(wideExpected.split('\\begin{table*}[t]')[1] ?? '', 'untouched wide value ' + value).toContain(value);
      }
      expect(countOccurrences(wideExpected, '24.4')).toBe(1);

      // --- Complex table stays read-only: edits are ignored and no patches are produced.
      const complexPlan = buildSourceTablePatches({ model: complexModel, edits: { values: { '1,1': '99.0' } } });
      expect(complexPlan.noChanges).toBe(true);
      expect(complexPlan.patches).toEqual([]);
      expect(complexPlan.tableEdit.changedCells).toEqual([]);
      expect(complexPlan.summary).toBe('No changes');
      expect(complexPlan.warnings.some((warning) => /read-only/i.test(warning))).toBe(true);
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(newSource);
    }, 90_000);
  });

  /* ================================================================ */
  /* Restricted template                                             */
  /* ================================================================ */
  describe('C2. Restricted template profile (restricted-template)', () => {
    it('blocks placement/star/width/centering intents client- and server-side and allows a compliant caption edit', async () => {
      const projectId = 'visual-restricted';
      const { run, map, content, files } = await loadVisualProject(service, projectId, 'restricted-template', {
        withTemplate: true,
      });
      expect(run.result.status).toBe('success');
      const template = map.template;
      expect(template.source).toBe('eastex-template.md');
      expect(template.name).toBe('Restricted Conference Template (top-only, no starred floats)');
      expect(template.allowedPlacements).toEqual(['t']);
      expect(template.allowPlacementChange).toBe(true);
      expect(template.allowStar).toBe(false);
      expect(template.allowWidthChange).toBe(false);
      expect(template.allowCenteringChange).toBe(false);
      expect(template.allowAnchorMove).toBe(true);
      expect(template.allowTableEdit).toBe(true);
      expect(template.notes.length).toBeGreaterThanOrEqual(3);
      // The template file is a normal project text file (never compiled; listed in the project files).
      expect(map.model.files.map((file) => file.path)).toEqual(['main.tex']);
      expect(files.some((file) => file.path === 'eastex-template.md')).toBe(true);
      const templateSource = await svc.readProjectText(service, projectId, 'eastex-template.md');

      const fig = vis.findObject(map, 'fig:restricted');
      expect(fig.objectId).toBe('fig:label:fig:restricted');
      expect(fig.page).toBe(2);
      expect(fig.envName).toBe('figure');
      expect(fig.placement).toBe('t');
      expect(fig.widthExpression).toBe('0.5\\linewidth');
      expectClose(fig.bodyRect?.width ?? 0, 0.5 * vis.textWidth(map), 2.0, 'restricted figure width');

      // --- Client-side patch builder must fail closed for every restricted change.
      const cases: Array<{ name: string; overrides: Partial<LayoutIntent>; expectViolation: RegExp }> = [
        { name: 'placement b', overrides: { placement: 'b' }, expectViolation: /Placement \[b\] is not allowed/ },
        { name: 'double-column', overrides: { layout: 'double' }, expectViolation: /does not allow starred/i },
        { name: 'width edit', overrides: { widthExpression: '0.65\\linewidth' }, expectViolation: /does not allow changing figure width/i },
        { name: 'centering edit', overrides: { centering: false }, expectViolation: /centering/i },
      ];
      for (const testCase of cases) {
        const intent = vis.makeIntent(map, fig, testCase.overrides);
        const plan = vis.planLayout(map, files, intent);
        expect(plan.patches, testCase.name + ' must not produce patches').toEqual([]);
        expect(plan.noop, testCase.name + ' must be a no-op').toBe(true);
        expect(plan.violations.length, testCase.name + ' must report violations').toBeGreaterThanOrEqual(1);
        expect(plan.violations.join(' ')).toMatch(testCase.expectViolation);
        expect(plan.violations.join(' ')).toContain('Restricted Conference Template');
      }
      // A compliant [t] request is already satisfied and is a clean no-op (no violations).
      const noopPlan = vis.planLayout(map, files, vis.makeIntent(map, fig, { placement: 't' }));
      expect(noopPlan.patches).toEqual([]);
      expect(noopPlan.violations).toEqual([]);
      expect(noopPlan.noop).toBe(true);

      // --- Compliant caption edit builds exactly one local patch.
      const captionIntent = vis.makeIntent(map, fig, {
        caption: 'RESTRICTED-FIGURE-CAPTION: top-only placement edited.',
        reason: 'Clarify caption text only',
      });
      const captionPlan = vis.planLayout(map, files, captionIntent);
      expect(captionPlan.violations).toEqual([]);
      expect(captionPlan.patches).toHaveLength(1);
      const captionPatch = captionPlan.patches[0];
      expect(captionPatch.file).toBe('main.tex');
      expect(captionPatch.originalText).toBe('RESTRICTED-FIGURE-CAPTION: top-only placement fixture.');
      expect(captionPatch.newText).toBe('RESTRICTED-FIGURE-CAPTION: top-only placement edited.');
      vis.assertPatchInvariants(files, captionPlan.patches);
      const expectedSource = vis.applyPatchesToText(content, captionPlan.patches);
      for (const token of ['\\clearpage', '\\newpage', '[H]', '\\usepackage', 'margin=']) {
        expect(captionPatch.newText).not.toContain(token);
      }
      expect(countOccurrences(expectedSource, '\\begin{figure}')).toBe(countOccurrences(content, '\\begin{figure}'));
      expect(countOccurrences(expectedSource, '\\begin{figure*}')).toBe(0);
      expect(countOccurrences(expectedSource, '\\usepackage')).toBe(countOccurrences(content, '\\usepackage'));

      // --- Server-side template enforcement: non-compliant intents are rejected with 400 before any compile.
      const badIntents = [
        vis.makeIntent(map, fig, { placement: 'b' }),
        vis.makeIntent(map, fig, { layout: 'double' }),
        vis.makeIntent(map, fig, { widthExpression: '0.65\\linewidth' }),
      ];
      for (const badIntent of badIntents) {
        const res = await svc.apiJson<{ error: { code: string; message: string; details?: { violations?: string[] } } }>(
          service,
          '/api/visual/trial',
          {
            method: 'POST',
            body: {
              projectId,
              baseFingerprint: map.fingerprint,
              baseJobId: map.jobId,
              patches: captionPlan.patches,
              intent: badIntent,
            },
          },
        );
        expect(res.status, 'server must reject non-compliant intent').toBe(400);
        expect(res.body.error.code).toBe('template-violation');
        expect(res.body.error.message).toContain('template');
        expect(res.body.error.details?.violations?.length ?? 0).toBeGreaterThanOrEqual(1);
      }
      // Rejections never touched the source, template, or latest build.
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(content);
      expect(await svc.readProjectText(service, projectId, 'eastex-template.md')).toBe(templateSource);
      expect((await vis.getLatest(service, projectId)).result?.jobId).toBe(map.jobId);

      // --- Compliant caption edit: trial satisfies template + caption checks, promotion works.
      const trialRun = await vis.runTrial(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        baseJobId: map.jobId,
        patches: captionPlan.patches,
        intent: captionIntent,
        label: 'Restricted: caption edit',
      });
      const trial = trialRun.trial;
      expect(trial.ok).toBe(true);
      expect(trial.status).toBe('success');
      const validation = trial.validation;
      expect(validation.status).toBe('satisfied');
      const templateCheck = check(validation, 'template');
      expect(templateCheck.status).toBe('pass');
      expect(templateCheck.detail).toContain('eastex-template.md');
      const captionCheck = check(validation, 'caption');
      expect(captionCheck.status).toBe('pass');
      expect(check(validation, 'page-count').status).toBe('pass');
      expect(check(validation, 'other-floats').status).toBe('pass');
      expect(validation.movedObjects).toEqual([]);
      expect(validation.templateViolations).toEqual([]);

      const candPdf = await vis.downloadUrl(service, trial.candidatePdfUrl as string);
      expectValidPdf(candPdf, 'candidate restricted PDF');
      const candDoc = await extractPdfText(candPdf);
      expect(candDoc.text).toContain('RESTRICTED-FIGURE-CAPTION: top-only placement edited.');

      const applied = await vis.applyPatches(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        patches: captionPlan.patches,
        candidateId: trial.candidateId,
        intent: captionIntent,
        objectId: fig.objectId,
      });
      expect(applied.status).toBe(200);
      expect(applied.body.promoted).toBe(true);
      expect(applied.body.stale).toBe(false);
      expect(applied.body.files.map((file) => file.path)).toEqual(['main.tex']);
      const newSource = await svc.readProjectText(service, projectId, 'main.tex');
      expect(newSource).toBe(expectedSource);
      expect(newSource.split('\n').find((line) => line.includes('RESTRICTED-FIGURE-CAPTION'))).toBe(
        '\\caption{RESTRICTED-FIGURE-CAPTION: top-only placement edited.}',
      );
      // Template file is never rewritten by layout edits.
      expect(await svc.readProjectText(service, projectId, 'eastex-template.md')).toBe(templateSource);
      expect(countOccurrences(newSource, '\\begin{figure*}')).toBe(0);
      // Only the caption line changed.
      const changedLines = newSource.split('\n').filter((line, index) => line !== content.split('\n')[index]);
      expect(changedLines).toHaveLength(1);

      const afterMapRes = await vis.getVisualMap(service, projectId);
      expect(afterMapRes.status).toBe(200);
      const afterFig = vis.findObject(afterMapRes.body, 'fig:restricted');
      expect(afterFig.envName).toBe('figure');
      expect(afterFig.placement).toBe('t');
      expect(afterFig.widthExpression).toBe('0.5\\linewidth');
      expect(afterFig.captionText).toContain('top-only placement edited.');
      expect(afterMapRes.body.template.source).toBe('eastex-template.md');

      // eastex-template.md participates in the source fingerprint: editing it makes the official PDF stale.
      await svc.writeProjectText(service, projectId, 'eastex-template.md', templateSource + '\n<!-- external template edit -->\n');
      const mapAfterTemplateEdit = await svc.apiJson<{ error: { code: string } }>(
        service,
        '/api/visual/projects/' + projectId + '/map?jobId=' + encodeURIComponent(applied.body.promotedJobId as string),
      );
      expect(mapAfterTemplateEdit.status).toBe(409);
      expect(mapAfterTemplateEdit.body.error.code).toBe('stale-build');
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(expectedSource);
    }, 90_000);
  });

  /* ================================================================ */
  /* E. Failure, cancel, undo/redo and conflict                      */
  /* ================================================================ */
  describe('E. Failure, cancel, undo/redo and conflict', () => {
    it('bad-patch compile errors and cancelled trials leave the official PDF, latest job and sources untouched', async () => {
      const projectId = 'visual-failure-cancel';
      const { map, content, files } = await loadVisualProject(service, projectId, 'fig-single');
      const origJob = map.jobId;
      const fig = vis.findObject(map, 'fig:single');

      // (i) Bad patch: caption with an undefined control sequence -> real compile error.
      const badIntent = vis.makeIntent(map, fig, {
        caption: 'SINGLE-FIGURE-CAPTION: broken \\undefinedmacroXYZ',
        reason: 'bad patch',
      });
      const badPlan = vis.planLayout(map, files, badIntent);
      expect(badPlan.violations).toEqual([]);
      expect(badPlan.patches).toHaveLength(1);
      const badRun = await vis.runTrial(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        baseJobId: origJob,
        patches: badPlan.patches,
        intent: badIntent,
        label: 'bad patch',
      });
      const bad = badRun.trial;
      expect(bad.ok).toBe(false);
      expect(bad.status).toBe('error');
      expect(bad.errors).toBeGreaterThanOrEqual(1);
      expect(bad.candidatePdfUrl).toBeNull();
      expect(bad.validation.status).toBe('compile-failed');
      expect(check(bad.validation, 'no-compile-errors').status).toBe('fail');
      expect(bad.validation.after).toBeNull();
      expect(bad.validation.pageCountAfter).toBe(0);
      expect(bad.validation.notes.join(' ')).toMatch(/unchanged/i);
      expect(bad.diagnostics.some((diag) => diag.severity === 'error' && /Undefined control sequence/i.test(diag.message))).toBe(true);
      expect(bad.logs.some((line) => /isolated candidate copy/.test(line.text))).toBe(true);
      // Official state untouched.
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(content);
      const latestAfterBad = await vis.getLatest(service, projectId);
      expect(latestAfterBad.available).toBe(true);
      expect(latestAfterBad.result?.jobId).toBe(origJob);
      expect(latestAfterBad.stale).toBe(false);
      expect(latestAfterBad.attemptFailed ?? false).toBe(false);
      const mapAfterBad = await vis.getVisualMap(service, projectId, origJob);
      expect(mapAfterBad.status).toBe(200);
      expect(mapAfterBad.body.jobId).toBe(origJob);

      // (ii) Cancel a running trial: an infinite loop injected through a caption patch.
      const loopIntent = vis.makeIntent(map, fig, { caption: '\\loop\\iftrue\\repeat', reason: 'infinite loop' });
      const loopPlan = vis.planLayout(map, files, loopIntent);
      expect(loopPlan.violations).toEqual([]);
      expect(loopPlan.patches).toHaveLength(1);
      const handle = vis.startTrial(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        baseJobId: origJob,
        patches: loopPlan.patches,
        intent: loopIntent,
        label: 'infinite loop',
      });
      const candidate = await handle.candidate;
      expect(candidate.projectId).toBe(projectId);
      expect(candidate.candidateId).toMatch(/^cand-/);
      const cancelAt = Date.now();
      const cancelRes = await vis.cancelTrial(service, projectId, candidate.candidateId);
      expect(cancelRes.status).toBe(200);
      expect(cancelRes.body.cancelled).toBe(true);
      const cancelled = await handle.done;
      const cancelLatency = Date.now() - cancelAt;
      expect(cancelLatency).toBeLessThan(15000);
      expect(cancelled.ok).toBe(false);
      expect(cancelled.status).toBe('cancelled');
      expect(cancelled.candidatePdfUrl).toBeNull();
      expect(cancelled.validation.status).toBe('compile-failed');
      expect(cancelled.validation.summary.length).toBeGreaterThan(0);
      expect(handle.events[0]?.type).toBe('candidate');
      expect(handle.events[handle.events.length - 1]?.type).toBe('done');
      expect(handle.logs.some((line) => /cancelled/i.test(line.text))).toBe(true);
      // Cancelling an already finished candidate is a harmless no-op.
      const secondCancel = await vis.cancelTrial(service, projectId, candidate.candidateId);
      expect(secondCancel.status).toBe(200);
      expect(secondCancel.body.cancelled).toBe(false);
      // Official state still untouched.
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(content);
      const latestAfterCancel = await vis.getLatest(service, projectId);
      expect(latestAfterCancel.result?.jobId).toBe(origJob);
      expect(latestAfterCancel.stale).toBe(false);
      const mapAfterCancel = await vis.getVisualMap(service, projectId, origJob);
      expect(mapAfterCancel.status).toBe(200);
      expect(mapAfterCancel.body.jobId).toBe(origJob);
    }, 90_000);

    it('apply -> undo restores source exactly with stale=true -> redo re-applies with stale=false -> external edit blocks undo with 409 undo-conflict', async () => {
      const projectId = 'visual-undo-redo';
      const { map, content, files } = await loadVisualProject(service, projectId, 'fig-single');
      const fig = vis.findObject(map, 'fig:single');
      const intent = vis.makeIntent(map, fig, { widthExpression: '0.65\\linewidth', reason: 'undo/redo test' });
      const plan = vis.planLayout(map, files, intent);
      expect(plan.patches).toHaveLength(1);

      const trialRun = await vis.runTrial(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        baseJobId: map.jobId,
        patches: plan.patches,
        intent,
      });
      expect(trialRun.trial.ok).toBe(true);
      expect(trialRun.trial.validation.status).toBe('satisfied');

      const applied = await vis.applyPatches(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        patches: plan.patches,
        candidateId: trialRun.trial.candidateId,
        intent,
        objectId: fig.objectId,
      });
      expect(applied.status).toBe(200);
      expect(applied.body.promoted).toBe(true);
      expect(applied.body.stale).toBe(false);
      const promotedJobId = applied.body.promotedJobId as string;
      const afterFingerprint = applied.body.fingerprint;
      const afterApply = await svc.readProjectText(service, projectId, 'main.tex');
      expect(afterApply).not.toBe(content);
      expect(afterApply).toContain('width=0.65\\linewidth');
      expect((await vis.getLatest(service, projectId)).result?.jobId).toBe(promotedJobId);

      // --- Undo: exact restore, official build becomes stale.
      const undo = await vis.undoVisual(service, projectId);
      expect(undo.status).toBe(200);
      expect(undo.body.ok).toBe(true);
      expect(undo.body.direction).toBe('undo');
      expect(undo.body.transactionId).toBe(applied.body.transactionId);
      expect(undo.body.fingerprint).toBe(map.fingerprint);
      expect(undo.body.stale).toBe(true);
      expect(undo.body.latest?.result?.jobId).toBe(promotedJobId);
      expect(undo.body.latest?.stale).toBe(true);
      expect(undo.body.files.map((file) => file.path)).toEqual(['main.tex']);
      expect(undo.body.message ?? '').toMatch(/recompile|redo/i);
      const afterUndo = await svc.readProjectText(service, projectId, 'main.tex');
      expect(afterUndo).toBe(content); // byte-identical restore
      const latestAfterUndo = await vis.getLatest(service, projectId);
      expect(latestAfterUndo.stale).toBe(true);
      expect(latestAfterUndo.result?.jobId).toBe(promotedJobId);
      // The official PDF is now stale relative to the source -> map refuses with 409 stale-build.
      const staleMap = await svc.apiJson<{ error: { code: string; message: string } }>(
        service,
        '/api/visual/projects/' + projectId + '/map',
      );
      expect(staleMap.status).toBe(409);
      expect(staleMap.body.error.code).toBe('stale-build');

      // --- Redo: re-applies the exact edit; the official build matches again.
      const redo = await vis.redoVisual(service, projectId);
      expect(redo.status).toBe(200);
      expect(redo.body.direction).toBe('redo');
      expect(redo.body.fingerprint).toBe(afterFingerprint);
      expect(redo.body.stale).toBe(false);
      expect(redo.body.latest?.result?.jobId).toBe(promotedJobId);
      expect(redo.body.latest?.stale).toBe(false);
      expect(redo.body.message ?? '').toMatch(/matches the source/i);
      const afterRedo = await svc.readProjectText(service, projectId, 'main.tex');
      expect(afterRedo).toBe(afterApply);
      const freshMap = await vis.getVisualMap(service, projectId);
      expect(freshMap.status).toBe(200);
      expect(freshMap.body.jobId).toBe(promotedJobId);
      expect(vis.findObject(freshMap.body, 'fig:single').widthExpression).toBe('0.65\\linewidth');

      // --- External edit after redo: undo must refuse and must not overwrite the newer edit.
      const external = afterApply + '\n% external edit after redo\nEXTERNAL-MARKER\n';
      await svc.writeProjectText(service, projectId, 'main.tex', external);
      const conflict = await svc.apiJson<{
        error: { code: string; message: string; details?: { expectedFingerprint?: string; currentFingerprint?: string } };
      }>(service, '/api/visual/undo', { method: 'POST', body: { projectId, mainFile: 'main.tex' } });
      expect(conflict.status).toBe(409);
      expect(conflict.body.error.code).toBe('undo-conflict');
      expect(conflict.body.error.message).toMatch(/changed after this edit/i);
      expect(conflict.body.error.details?.expectedFingerprint).toBe(afterFingerprint);
      expect(conflict.body.error.details?.currentFingerprint).toBeTruthy();
      expect(conflict.body.error.details?.currentFingerprint).not.toBe(afterFingerprint);
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(external);
    }, 90_000);

    it('external source edits invalidate map/trial/apply with 409 stale-build / stale-base / base-fingerprint-mismatch and are preserved', async () => {
      const projectId = 'visual-external-conflict';
      const { map, content, files } = await loadVisualProject(service, projectId, 'fig-single');
      const fig = vis.findObject(map, 'fig:single');
      const intent = vis.makeIntent(map, fig, { widthExpression: '0.65\\linewidth' });
      const plan = vis.planLayout(map, files, intent);
      expect(plan.patches).toHaveLength(1);

      const external = content + '\n% EXTERNAL-EDIT-BEFORE-VISUAL\nEXTERNAL-KEEP-ME\n';
      await svc.writeProjectText(service, projectId, 'main.tex', external);

      // map: stale-build (explicit job id and latest).
      const staleMap = await svc.apiJson<{ error: { code: string; message: string } }>(
        service,
        '/api/visual/projects/' + projectId + '/map?jobId=' + encodeURIComponent(map.jobId),
      );
      expect(staleMap.status).toBe(409);
      expect(staleMap.body.error.code).toBe('stale-build');
      expect(staleMap.body.error.message).toMatch(/changed after this PDF was built|stale/i);
      const staleMapLatest = await svc.apiJson<{ error: { code: string } }>(service, '/api/visual/projects/' + projectId + '/map');
      expect(staleMapLatest.status).toBe(409);
      expect(staleMapLatest.body.error.code).toBe('stale-build');

      // trial: stale-base (rejected before any candidate compile).
      const staleTrial = await svc.apiJson<{ error: { code: string; message: string } }>(service, '/api/visual/trial', {
        method: 'POST',
        body: { projectId, baseFingerprint: map.fingerprint, baseJobId: map.jobId, patches: plan.patches, intent },
      });
      expect(staleTrial.status).toBe(409);
      expect(staleTrial.body.error.code).toBe('stale-base');
      expect(staleTrial.body.error.message).toMatch(/changed after the object map was loaded/i);

      // apply: base-fingerprint-mismatch.
      const staleApply = await svc.apiJson<{ error: { code: string; message: string } }>(service, '/api/visual/apply', {
        method: 'POST',
        body: { projectId, baseFingerprint: map.fingerprint, patches: plan.patches, intent },
      });
      expect(staleApply.status).toBe(409);
      expect(staleApply.body.error.code).toBe('base-fingerprint-mismatch');
      expect(staleApply.body.error.message).toMatch(/changed after this edit was prepared/i);

      // The external edit is preserved and the official build is now stale.
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(external);
      const latest = await vis.getLatest(service, projectId);
      expect(latest.result?.jobId).toBe(map.jobId);
      expect(latest.stale).toBe(true);
      const pdf = await vis.downloadUrl(service, latest.result?.pdf?.pdfUrl as string);
      expectValidPdf(pdf, 'official PDF after external edit');
    }, 90_000);

    it('honest validation: new undefined refs are not satisfied; page increase, other-float movement and unmapped targets are reported truthfully', async () => {
      const projectId = 'visual-validation-rules';
      const { map, files } = await loadVisualProject(service, projectId, 'cross-page');
      const fig = vis.findObject(map, 'fig:crosspage');
      const other = vis.findObject(map, 'tab:crosspage');
      expect(map.pageCount).toBe(2);
      expect(map.layout.columns).toBe(2);

      // --- Real trial: a caption referencing a missing label adds an undefined reference.
      const refIntent = vis.makeIntent(map, fig, {
        caption: 'CROSSPAGE-FIGURE-CAPTION: see Section~\\ref{sec:does-not-exist}.',
        reason: 'caption with undefined reference',
      });
      const refPlan = vis.planLayout(map, files, refIntent);
      expect(refPlan.violations).toEqual([]);
      expect(refPlan.patches).toHaveLength(1);
      const refRun = await vis.runTrial(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        baseJobId: map.jobId,
        patches: refPlan.patches,
        intent: refIntent,
      });
      const refTrial = refRun.trial;
      expect(refTrial.ok).toBe(true); // candidate still compiles (with a warning)
      expect(refTrial.status).toBe('warning');
      expect(refTrial.validation.status).not.toBe('satisfied');
      expect(refTrial.validation.status).toBe('partial');
      expect(refTrial.validation.newUndefinedRefs.length).toBeGreaterThanOrEqual(1);
      expect(refTrial.validation.newUndefinedRefs.some((diag) => /sec:does-not-exist/.test(diag.message + diag.raw))).toBe(true);
      const refCheck = check(refTrial.validation, 'undefined-refs');
      expect(refCheck.status).toBe('fail');
      expect(refCheck.detail).toContain('sec:does-not-exist');
      expect(check(refTrial.validation, 'caption').status).toBe('pass');
      expect(check(refTrial.validation, 'target-compiled').status).toBe('pass');
      // Official state untouched by the trial.
      expect((await vis.getLatest(service, projectId)).result?.jobId).toBe(map.jobId);

      // --- Pure validation rules driven by the real baseline map (candidate maps are cloned + perturbed).
      const baseIntent = vis.makeIntent(map, fig, { target: { kind: 'keep' }, layout: 'preserve' });
      const clone = (): DocumentObjectMap => JSON.parse(JSON.stringify(map)) as DocumentObjectMap;
      const baseArgs = {
        projectId,
        baseJobId: map.jobId,
        baseFingerprint: map.fingerprint,
        candidateFingerprint: map.fingerprint,
        baselineMap: map,
        baselinePageCount: map.pageCount,
        baselineDiagnostics: [] as LatexDiagnostic[],
        candidateStatus: 'success' as const,
        intent: baseIntent,
      };
      const runRule = (
        candidateMap: DocumentObjectMap,
        extra: { candidateDiagnostics?: LatexDiagnostic[]; candidatePageCount?: number } = {},
      ) =>
        validateLayoutCandidate({
          ...baseArgs,
          candidateMap,
          candidatePageCount: extra.candidatePageCount ?? map.pageCount,
          candidateDiagnostics: extra.candidateDiagnostics ?? [],
        });

      // Sanity: the untouched baseline clone is satisfied (no false alarms).
      const cleanReport = runRule(clone());
      expect(cleanReport.status).toBe('satisfied');
      expect(check(cleanReport, 'page-count').status).toBe('pass');
      expect(check(cleanReport, 'other-floats').status).toBe('pass');
      expect(check(cleanReport, 'undefined-refs').status).toBe('pass');

      // (a) Page increase -> partial, page-count warn.
      const pageUp = clone();
      pageUp.pageCount = map.pageCount + 1;
      pageUp.pages.push({ page: pageUp.pageCount, width: map.layout.pageWidth, height: map.layout.pageHeight });
      const pageReport = runRule(pageUp, { candidatePageCount: pageUp.pageCount });
      expect(pageReport.status).toBe('partial');
      expect(check(pageReport, 'page-count').status).toBe('warn');
      expect(check(pageReport, 'page-count').detail).toMatch(/Page count changed 2 .* 3/);
      expect(pageReport.movedObjects).toEqual([]);
      expect(check(pageReport, 'other-floats').status).toBe('pass');

      // (b) Another float moved > 12pt -> partial, other-floats warn + movedObjects.
      const shifted = clone();
      const otherClone = shifted.objects.find((object) => object.objectId === other.objectId);
      if (!otherClone) throw new Error('other object missing from cloned map');
      otherClone.rect.y += 50;
      if (otherClone.bodyRect) otherClone.bodyRect.y += 50;
      if (otherClone.captionRect) otherClone.captionRect.y += 50;
      const movedReport = runRule(shifted);
      expect(movedReport.status).toBe('partial');
      expect(check(movedReport, 'other-floats').status).toBe('warn');
      expect(check(movedReport, 'other-floats').detail).toContain('tab:crosspage');
      expect(movedReport.movedObjects).toHaveLength(1);
      expect(movedReport.movedObjects[0]).toMatchObject({ objectId: other.objectId, beforePage: 2, afterPage: 2 });
      expect(movedReport.movedObjects[0].afterY ?? 0).toBeGreaterThan(movedReport.movedObjects[0].beforeY ?? 0);
      expect(check(movedReport, 'page-count').status).toBe('pass');

      // (c) New undefined reference diagnostic -> not satisfied (undefined-refs fail).
      const undefinedDiag: LatexDiagnostic = {
        id: 'diag-x',
        severity: 'warning',
        category: 'undefined-reference',
        message: 'Reference sec:x on page 2 undefined on input line 79.',
        raw: 'LaTeX Warning: Reference sec:x on page 2 undefined on input line 79.',
        reliable: true,
        file: 'main.tex',
        line: 79,
        source: 'latex',
      };
      const undefinedReport = runRule(clone(), { candidateDiagnostics: [undefinedDiag] });
      expect(undefinedReport.status).not.toBe('satisfied');
      expect(undefinedReport.status).toBe('partial');
      expect(undefinedReport.newUndefinedRefs).toHaveLength(1);
      expect(check(undefinedReport, 'undefined-refs').status).toBe('fail');

      // (d) Target exists in the source model but could not be mapped -> unverifiable.
      const unmapped = clone();
      const unmappedTarget = unmapped.objects.find((object) => object.objectId === fig.objectId);
      if (!unmappedTarget) throw new Error('target missing from cloned map');
      unmappedTarget.mapped = false;
      const unmappedReport = runRule(unmapped);
      expect(unmappedReport.status).toBe('unverifiable');
      expect(unmappedReport.after).toBeNull();
      expect(check(unmappedReport, 'target-compiled').status).toBe('unknown');
      expect(unmappedReport.notes.join(' ')).toMatch(/Manual selection|recompile|verify/i);

      // (e) Target missing from the candidate source/model entirely -> unsatisfied.
      const missing = clone();
      missing.objects = missing.objects.filter((object) => object.objectId !== fig.objectId);
      missing.model.objects = missing.model.objects.filter((object) => object.id !== fig.objectId);
      const missingReport = runRule(missing);
      expect(missingReport.status).toBe('unsatisfied');
      expect(check(missingReport, 'target-compiled').status).toBe('fail');
      expect(missingReport.after).toBeNull();
    }, 90_000);
  });

  /* ================================================================ */
  /* F. Multi-file, ambiguity and complex sources                    */
  /* ================================================================ */
  describe('F. Multi-file, ambiguity and complex sources', () => {
    it('multifile: resolves included figure/table in sections/analysis.tex, patches only that file and keeps main.tex byte-identical', async () => {
      const projectId = 'visual-multifile';
      await vis.importVisualFixture(service, projectId, 'multifile', {
        extra: [{ source: 'visual/multifile/sections/analysis.tex', path: 'sections/analysis.tex' }],
      });
      const run = await svc.compile(service, { projectId, mainFile: 'main.tex', engine: 'pdflatex', trust: 'trusted' });
      expect(run.result.ok).toBe(true);
      expect(run.result.status).toBe('success');
      expect(run.result.pages).toBe(2);
      const mapRes = await vis.getVisualMap(service, projectId, run.result.jobId);
      expect(mapRes.status).toBe(200);
      const map = mapRes.body;
      expect(map.pageCount).toBe(2);
      const mainBase = await svc.readProjectText(service, projectId, 'main.tex');
      const analysisBase = await svc.readProjectText(service, projectId, 'sections/analysis.tex');
      const files = await vis.loadProjectTextFiles(service, projectId);
      expect(files.map((file) => file.path).sort()).toEqual(['main.tex', 'sections/analysis.tex']);

      // POM resolves \input via an include edge; object ranges live in the included file.
      expect(map.model.includes).toHaveLength(1);
      expect(map.model.includes[0]).toMatchObject({ from: 'main.tex', target: 'sections/analysis', resolved: 'sections/analysis.tex' });
      expect(map.model.includes[0].line).toBe(svc.lineContaining('visual/multifile/main.tex', '\\input{sections/analysis}'));
      const fig = vis.findObject(map, 'fig:included');
      const tab = vis.findObject(map, 'tab:included');
      expect(fig.objectId).toBe('fig:label:fig:included');
      expect(tab.objectId).toBe('tab:label:tab:included');
      expect(fig.sourceFile).toBe('sections/analysis.tex');
      expect(tab.sourceFile).toBe('sections/analysis.tex');
      expect(fig.sourceRange.file).toBe('sections/analysis.tex');
      expect(tab.sourceRange.file).toBe('sections/analysis.tex');
      const figBeginLine = svc.lineContaining('visual/multifile/sections/analysis.tex', '\\begin{figure}');
      const tabBeginLine = svc.lineContaining('visual/multifile/sections/analysis.tex', '\\begin{table}');
      expect(fig.sourceRange.startLine).toBe(figBeginLine);
      expect(tab.sourceRange.startLine).toBe(tabBeginLine);
      const figPom = sourceObject(map, fig.objectId);
      const tabPom = sourceObject(map, tab.objectId);
      expect(figPom.file).toBe('sections/analysis.tex');
      expect(tabPom.file).toBe('sections/analysis.tex');
      expect(analysisBase.slice(figPom.range.start, figPom.range.end)).toBe(figPom.raw);
      expect(analysisBase.slice(tabPom.range.start, tabPom.range.end)).toBe(tabPom.raw);
      expect(figPom.raw.startsWith('\\begin{figure}')).toBe(true);
      expect(tabPom.raw.startsWith('\\begin{table}')).toBe(true);
      expect(figPom.range.start).toBeLessThan(tabPom.range.start);

      // Anchors cover both files and map to real pages.
      const analysisAnchors = map.anchors.filter((anchor) => anchor.file === 'sections/analysis.tex');
      const mainAnchors = map.anchors.filter((anchor) => anchor.file === 'main.tex');
      expect(analysisAnchors.length).toBeGreaterThanOrEqual(3);
      expect(mainAnchors.length).toBeGreaterThanOrEqual(3);
      expect(analysisAnchors.some((anchor) => anchor.kind === 'section' && anchor.title === 'Included Analysis' && anchor.page === 1)).toBe(true);
      expect(analysisAnchors.some((anchor) => anchor.kind === 'paragraph' && anchor.line === 28 && anchor.page === 1)).toBe(true);
      expect(analysisAnchors.every((anchor) => anchor.page >= 1 && anchor.page <= map.pageCount)).toBe(true);
      expect(mainAnchors.some((anchor) => anchor.kind === 'section' && anchor.title === 'Conclusion' && anchor.page === 1)).toBe(true);
      expect(mainAnchors.some((anchor) => anchor.kind === 'paragraph' && anchor.page === 2)).toBe(true);

      // Baseline geometry: 0.5\linewidth of the 468pt text measure.
      const tw = vis.textWidth(map);
      expectClose(fig.bodyRect?.width ?? 0, 0.5 * tw, 2.0, 'included figure baseline width');
      expect(fig.bodyRect?.width ?? 0).toBeGreaterThan(230);
      expect(fig.bodyRect?.width ?? 0).toBeLessThan(238);

      // --- Plan: width patch touches only sections/analysis.tex; main.tex is never patched.
      const intent = vis.makeIntent(map, fig, { widthExpression: '0.65\\linewidth', reason: 'Widen included figure' });
      const plan = vis.planLayout(map, files, intent);
      expect(plan.violations).toEqual([]);
      expect(plan.patches).toHaveLength(1);
      const patch = plan.patches[0];
      expect(patch.file).toBe('sections/analysis.tex');
      expect(patch.originalText).toBe('width=0.5\\linewidth');
      expect(patch.newText).toBe('width=0.65\\linewidth');
      expect(patch.objectId).toBe(fig.objectId);
      vis.assertPatchInvariants(files, plan.patches);
      expect(plan.patches.some((item) => item.file === 'main.tex')).toBe(false);
      const expectedAnalysis = vis.applyPatchesToText(analysisBase, plan.patches);
      expect(expectedAnalysis).toContain('\\includegraphics[width=0.65\\linewidth]{figures/figure.png}');
      expect(countOccurrences(expectedAnalysis, '0.65\\linewidth')).toBe(1);
      expect(expectedAnalysis.slice(0, patch.start)).toBe(analysisBase.slice(0, patch.start));
      expect(expectedAnalysis.slice(patch.start + patch.newText.length)).toBe(analysisBase.slice(patch.end));

      // --- Trial.
      const trialRun = await vis.runTrial(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        baseJobId: map.jobId,
        patches: plan.patches,
        intent,
        label: 'F: widen included figure',
      });
      const trial = trialRun.trial;
      expect(trial.ok).toBe(true);
      expect(trial.status).toBe('success');
      expect(trial.candidatePdfUrl).toBeTruthy();
      const validation = trial.validation;
      expect(validation.status).toBe('satisfied');
      const widthCheck = check(validation, 'width');
      expect(widthCheck.status).toBe('pass');
      expect(String(widthCheck.before)).toContain('234');
      expect(String(widthCheck.after)).toContain('304.2');
      expect(validation.after?.sourceFile).toBe('sections/analysis.tex');
      expect(validation.after?.bodyWidth).toBeCloseTo(0.65 * tw, 1);
      expect(check(validation, 'page-count').status).toBe('pass');
      expect(check(validation, 'other-floats').status).toBe('pass');
      expect(validation.movedObjects).toEqual([]);

      if (!trial.candidateMap) throw new Error('candidateMap missing');
      const candFig = vis.findObject(trial.candidateMap, 'fig:included');
      expect(candFig.sourceFile).toBe('sections/analysis.tex');
      expect(candFig.widthExpression).toBe('0.65\\linewidth');
      expectClose(candFig.bodyRect?.width ?? 0, 0.65 * tw, 2.0, 'candidate included figure width');
      expect(vis.findObject(trial.candidateMap, 'tab:included').sourceFile).toBe('sections/analysis.tex');
      const candPdf = await vis.downloadUrl(service, trial.candidatePdfUrl as string);
      expectValidPdf(candPdf, 'candidate multifile PDF');
      const candDoc = await extractPdfText(candPdf);
      expect(candDoc.numPages).toBe(2);
      expect(candDoc.text).toContain('MULTIFILE-FIGURE-CAPTION');
      expect(candDoc.text).toContain('MULTIFILE-TABLE-CAPTION');
      expect(candDoc.text).toContain('Included Analysis');

      // --- Apply + promote: only sections/analysis.tex changes; main.tex stays byte-identical.
      const applied = await vis.applyPatches(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        patches: plan.patches,
        candidateId: trial.candidateId,
        intent,
        objectId: fig.objectId,
      });
      expect(applied.status).toBe(200);
      expect(applied.body.promoted).toBe(true);
      expect(applied.body.stale).toBe(false);
      expect(applied.body.files.map((file) => file.path)).toEqual(['sections/analysis.tex']);
      expect(applied.body.files[0].content).toBe(expectedAnalysis);
      expect(applied.body.latest?.result?.jobId).toBe(applied.body.promotedJobId);
      const mainAfter = await svc.readProjectText(service, projectId, 'main.tex');
      const analysisAfter = await svc.readProjectText(service, projectId, 'sections/analysis.tex');
      expect(mainAfter).toBe(mainBase);
      expect(analysisAfter).toBe(expectedAnalysis);

      const afterMapRes = await vis.getVisualMap(service, projectId);
      expect(afterMapRes.status).toBe(200);
      const afterMap = afterMapRes.body;
      expect(afterMap.jobId).toBe(applied.body.promotedJobId);
      const afterFig = vis.findObject(afterMap, 'fig:included');
      expect(afterFig.sourceFile).toBe('sections/analysis.tex');
      expect(afterFig.widthExpression).toBe('0.65\\linewidth');
      expectClose(afterFig.bodyRect?.width ?? 0, 0.65 * tw, 2.0, 'post-apply included figure width');
      expect(afterFig.sourceRange.startLine).toBe(figBeginLine);
      expect(vis.findObject(afterMap, 'tab:included').sourceRange.startLine).toBe(tabBeginLine);
      expect(afterMap.anchors.filter((anchor) => anchor.file === 'sections/analysis.tex').length).toBeGreaterThanOrEqual(3);
      expect(afterMap.anchors.filter((anchor) => anchor.file === 'main.tex').length).toBeGreaterThanOrEqual(3);
    }, 90_000);

    it('dup-missing: duplicate captions and the caption-less table are never mapped with high confidence', async () => {
      const projectId = 'visual-dup-missing';
      const { run, map, content } = await loadVisualProject(service, projectId, 'dup-missing');
      expect(run.result.status).toBe('success');
      expect(map.objects).toHaveLength(3);
      const figures = map.objects.filter((object) => object.type === 'figure');
      const tables = map.objects.filter((object) => object.type === 'table');
      expect(figures).toHaveLength(2);
      expect(tables).toHaveLength(1);

      // No labels exist in the source -> ids are file/ordinal based, never label guesses.
      expect(map.model.objects.every((pom) => pom.label === null || pom.label === undefined)).toBe(true);
      for (const figure of figures) {
        expect(figure.objectId).toMatch(/^fig:file:main\.tex#\d+$/);
        expect(figure.label).toBeUndefined();
        expect(figure.mapped).toBe(true);
        expect(figure.ambiguous).toBe(true);
        expect(figure.confidence).not.toBe('high');
        expect(['low', 'medium']).toContain(figure.confidence);
        expect(figure.confidenceScore).toBeLessThan(0.9);
        expect(figure.warnings.some((warning) => /Caption text (matches 2|appears 2)/i.test(warning))).toBe(true);
        expect(figure.warnings.some((warning) => /ambiguous|paired using SyncTeX/i.test(warning))).toBe(true);
        expect(figure.captionText ?? figure.captionRaw ?? '').toContain('REPEATED-CAPTION');
        expectClose(figure.bodyRect?.width ?? 0, 0.38 * vis.textWidth(map), 2.0, 'ambiguous figure width');
        expect(figure.bodyRect?.width ?? 0).toBeGreaterThan(160);
        expect(figure.bodyRect?.width ?? 0).toBeLessThan(190);
      }
      // The two identical figures are paired with two distinct real image rectangles.
      expect(figures[0].objectId).not.toBe(figures[1].objectId);
      expect(figures[0].rect.y).not.toBe(figures[1].rect.y);
      const captionLine = svc.lineContaining('visual/dup-missing/main.tex', 'REPEATED-CAPTION');
      // sourceRange is the float environment range; both captions sit 3 lines below it.
      const figureBeginLines = [...content.matchAll(/\\begin\{figure\}/g)].map(
        (match) => content.slice(0, match.index ?? 0).split('\n').length,
      );
      expect(figureBeginLines).toHaveLength(2);
      expect(figures[0].sourceRange.startLine).toBe(figureBeginLines[0]);
      expect(figures[1].sourceRange.startLine).toBe(figureBeginLines[1]);
      expect(captionLine).toBe(figureBeginLines[0] + 3);
      expect(figures[0].page).toBe(1);
      expect(figures[1].page).toBe(1);
      // POM: both figures carry missing-label warnings and never high confidence.
      for (const pom of map.model.objects.filter((object) => object.type === 'figure')) {
        expect(pom.label).toBeNull();
        expect(pom.confidence).not.toBe('high');
        expect(pom.warnings.join(' ')).toMatch(/missing \\label/);
      }

      // Caption-less table: no caption/label; medium confidence; never high-confidence guessing.
      const table = tables[0];
      expect(table.objectId).toBe('tab:file:main.tex#1');
      expect(table.label).toBeUndefined();
      expect(table.captionText).toBeUndefined();
      expect(table.captionRaw).toBeUndefined();
      expect(table.ambiguous).toBe(false);
      expect(table.confidence).not.toBe('high');
      expect(['low', 'medium']).toContain(table.confidence);
      expect(table.confidenceScore).toBeLessThanOrEqual(0.7);
      expect(table.warnings.some((warning) => /no non-empty \\caption|caption text/i.test(warning))).toBe(true);
      expect(table.mapped).toBe(true);
      expect(table.page).toBe(2);
      expect(table.bodyRect?.width ?? 0).toBeGreaterThan(100);
      const tablePom = sourceObject(map, table.objectId);
      expect(tablePom.label).toBeNull();
      expect(tablePom.caption).toBeNull();
      expect(tablePom.warnings.join(' ')).toMatch(/missing \\caption/);
      expect(tablePom.capabilities).not.toContain('caption');
      expect(tablePom.confidence).not.toBe('high');

      // No object in this fixture is high-confidence: the mapper never guesses silently.
      expect(map.objects.every((object) => object.confidence !== 'high')).toBe(true);

      // Real PDF: both captions are present; the caption-less table has no caption text.
      const pdf = await vis.fetchLatestPdf(service, projectId);
      expectValidPdf(pdf, 'dup-missing official PDF');
      const doc = await extractPdfText(pdf);
      expect(doc.numPages).toBe(2);
      expect(countOccurrences(doc.text, 'REPEATED-CAPTION')).toBe(2);
      expect(doc.text).toContain('12.8');
      // Mapping is read-only: the source is untouched.
      expect(await svc.readProjectText(service, projectId, 'main.tex')).toBe(content);
    }, 60_000);

    it('complex-custom: fake environments in comments/itemize are ignored, escaped percent is preserved and object IDs stay stable across a caption edit', async () => {
      const projectId = 'visual-complex-custom';
      const { run, map, content, files } = await loadVisualProject(service, projectId, 'complex-custom');
      expect(run.result.status).toBe('success');

      // Comments/itemize contain fake figure/end tokens; only the two real floats become objects.
      expect(map.model.objects.map((object) => object.id)).toEqual(['fig:label:fig:complex', 'tab:label:tab:complex']);
      expect(map.objects).toHaveLength(2);
      expect(map.objects.some((object) => object.imagePath === 'fake.png')).toBe(false);
      expect(content).toContain('% A comment that mentions \\begin{figure}[h] and \\includegraphics{fake.png}; it must never become an object.');
      expect(content).toContain('trailing comment with \\end{figure}');
      expect(content).toContain('\\begin{itemize}');

      const fig = vis.findObject(map, 'fig:complex');
      const tab = vis.findObject(map, 'tab:complex');
      expect(fig.objectId).toBe('fig:label:fig:complex');
      expect(fig.sourceFile).toBe('main.tex');
      const figSrcLine = svc.lineContaining('visual/complex-custom/main.tex', '\\begin{figure}[ht]');
      expect(fig.sourceRange.startLine).toBe(figSrcLine);
      expect(fig.widthExpression).toBe('\\figwidth');
      expect(sourceObject(map, fig.objectId).widthExpression?.value).toBe('\\figwidth');
      expect(fig.captionRaw).toContain('COMPLEX-FIGURE-CAPTION');
      expect(fig.captionRaw).toContain('50\\%');
      expect(fig.captionText).toContain('50%');
      expect(fig.imagePath).toBe('figures/figure.png');
      expect(fig.page).toBe(1);

      // Complex table: custom \datanum macros keep it read-only while the caption stays editable.
      expect(tab.tabular?.complex).toBe(true);
      expect((tab.tabular?.complexReasons ?? []).join(' ')).toMatch(/datanum/i);
      const tabPom = sourceObject(map, tab.objectId);
      expect(tabPom.capabilities).toContain('source-only');
      expect(tabPom.capabilities).not.toContain('table-data');
      expect(tabPom.capabilities).toContain('caption');
      const tabModel = vis.tableModelFor(map, tab, content);
      expect(tabModel.editability).toBe('readonly');
      expect(tabModel.readonlyReasons.join(' ')).toMatch(/datanum/i);
      expect(tabModel.rows.map((row) => row.cells.map((cell) => cell.value))).toEqual([
        ['Method', 'Score', 'Note'],
        ['\\datanum{Alpha}', '12.5', '50%'],
        ['Beta', '\\datanum{18.3}', 'custom'],
      ]);
      const readonlyPlan = buildSourceTablePatches({ model: tabModel, edits: { values: { '1,1': '99.0' } } });
      expect(readonlyPlan.noChanges).toBe(true);
      expect(readonlyPlan.patches).toEqual([]);
      expect(readonlyPlan.warnings.some((warning) => /read-only/i.test(warning))).toBe(true);

      // --- Caption edit for fig:complex: only the caption argument changes.
      const newCaption = 'COMPLEX-FIGURE-CAPTION: custom width macro and 50\\% edited text.';
      const intent = vis.makeIntent(map, fig, { caption: newCaption, reason: 'Caption edit with escaped percent' });
      const plan = vis.planLayout(map, files, intent);
      expect(plan.violations).toEqual([]);
      expect(plan.patches).toHaveLength(1);
      const patch = plan.patches[0];
      expect(patch.file).toBe('main.tex');
      expect(patch.originalText).toBe('COMPLEX-FIGURE-CAPTION: custom width macro and 50\\% escaped text.');
      expect(patch.newText).toBe(newCaption);
      vis.assertPatchInvariants(files, plan.patches);
      const expectedSource = vis.applyPatchesToText(content, plan.patches);
      expect(expectedSource.slice(0, patch.start)).toBe(content.slice(0, patch.start));
      expect(expectedSource.slice(patch.start + patch.newText.length)).toBe(content.slice(patch.end));
      for (const preserved of [
        '100\\%',
        '\\datanum{42}',
        '\\begin{itemize}',
        'trailing comment with \\end{figure}',
        '\\figwidth',
        '% A comment that mentions \\begin{figure}[h]',
      ]) {
        expect(expectedSource, 'preserved source text ' + preserved).toContain(preserved);
      }
      // The preserved comment itself contains a fake \begin{figure}[h] and the itemize comment a fake \end{figure};
      // only the caption edit changed, so raw token counts stay identical to the baseline.
      expect(countOccurrences(expectedSource, '\\begin{figure}')).toBe(countOccurrences(content, '\\begin{figure}'));
      expect(countOccurrences(expectedSource, '\\end{figure}')).toBe(countOccurrences(content, '\\end{figure}'));
      expect(countOccurrences(expectedSource, '\\caption{')).toBe(2); // figure + table captions only

      // --- Trial + candidate PDF: escaped percent renders as a real % glyph.
      const trialRun = await vis.runTrial(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        baseJobId: map.jobId,
        patches: plan.patches,
        intent,
        label: 'Complex: caption edit',
      });
      const trial = trialRun.trial;
      expect(trial.ok).toBe(true);
      expect(trial.status).toBe('success');
      expect(trial.candidatePdfUrl).toBeTruthy();
      expect(trial.validation.status).toBe('satisfied');
      expect(check(trial.validation, 'caption').status).toBe('pass');
      expect(check(trial.validation, 'target-compiled').status).toBe('pass');
      expect(check(trial.validation, 'page-count').status).toBe('pass');
      expect(check(trial.validation, 'other-floats').status).toBe('pass');
      expect(trial.validation.movedObjects).toEqual([]);
      const candPdf = await vis.downloadUrl(service, trial.candidatePdfUrl as string);
      expectValidPdf(candPdf, 'candidate complex PDF');
      const candDoc = await extractPdfText(candPdf);
      expect(candDoc.text).toContain('COMPLEX-FIGURE-CAPTION');
      expect(candDoc.text).toContain('50% edited text');
      expect(candDoc.text).toContain('100%');
      expect(candDoc.text).toContain('42');
      if (!trial.candidateMap) throw new Error('candidateMap missing');
      const candFig = vis.findObject(trial.candidateMap, 'fig:complex');
      expect(candFig.captionText).toContain('50% edited text');
      expect(candFig.captionRaw).toContain('50\\% edited text');
      expect(candFig.widthExpression).toBe('\\figwidth');
      expect(vis.findObject(trial.candidateMap, 'tab:complex').tabular?.complex).toBe(true);

      // --- Apply + map after: same object IDs, updated caption, unchanged other objects.
      const applied = await vis.applyPatches(service, {
        projectId,
        baseFingerprint: map.fingerprint,
        patches: plan.patches,
        candidateId: trial.candidateId,
        intent,
        objectId: fig.objectId,
      });
      expect(applied.status).toBe(200);
      expect(applied.body.promoted).toBe(true);
      expect(applied.body.stale).toBe(false);
      expect(applied.body.files.map((file) => file.path)).toEqual(['main.tex']);
      const newSource = await svc.readProjectText(service, projectId, 'main.tex');
      expect(newSource).toBe(expectedSource);
      expect(countOccurrences(newSource, newCaption)).toBe(1);
      const delta = newCaption.length - patch.originalText.length;
      const afterMapRes = await vis.getVisualMap(service, projectId);
      expect(afterMapRes.status).toBe(200);
      const afterMap = afterMapRes.body;
      expect(afterMap.jobId).toBe(applied.body.promotedJobId);
      // Object IDs are stable across the property edit (POM + mapped objects, same order).
      expect(afterMap.model.objects.map((object) => object.id)).toEqual(['fig:label:fig:complex', 'tab:label:tab:complex']);
      expect(afterMap.objects.map((object) => object.objectId)).toEqual(['fig:label:fig:complex', 'tab:label:tab:complex']);
      const afterFig = vis.findObject(afterMap, 'fig:complex');
      expect(afterFig.captionText).toContain('50% edited text');
      expect(afterFig.widthExpression).toBe('\\figwidth');
      expect(afterFig.sourceRange.startLine).toBe(figSrcLine);
      expect(afterFig.sourceRange.start).toBe(fig.sourceRange.start); // figure starts before the caption
      const afterTab = vis.findObject(afterMap, 'tab:complex');
      expect(afterTab.sourceRange.startLine).toBe(tab.sourceRange.startLine);
      expect(afterTab.sourceRange.start).toBe(tab.sourceRange.start + delta); // table follows the edited caption
      expect(afterTab.tabular?.complex).toBe(true);
      expect(afterMap.model.objects.find((object) => object.id === 'fig:label:fig:complex')?.caption?.text).toBe(newCaption);
    }, 90_000);
  });
});

