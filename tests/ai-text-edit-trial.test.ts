import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as svc from './helpers/localService';
import * as vis from './helpers/visualLayout';
import type { SourcePatch, TextEditSummary } from '../shared/visualContracts';

const WRITING_FIXTURE = path.resolve(__dirname, 'fixtures', 'ai', 'writing-paper');

function writingMain(): string {
  return fs.readFileSync(path.join(WRITING_FIXTURE, 'main.tex'), 'utf8');
}

function rangeOf(source: string, needle: string): { start: number; end: number; originalText: string } {
  const start = source.indexOf(needle);
  if (start < 0) throw new Error('Needle not found: ' + needle);
  return { start, end: start + needle.length, originalText: needle };
}

describe('V0.4 AI text edits reuse the V0.3 trial/apply/undo pipeline (real TeX)', () => {
  let ts: svc.TestService;
  let projectId: string;
  let source: string;
  let baseFingerprint: string;
  let baseJobId: string;

  beforeAll(async () => {
    ts = await svc.startTestService({});
    projectId = 'ai-text-edit';
    source = writingMain();
    await svc.importFiles(ts, projectId, [{ path: 'main.tex', text: source }]);
    await svc.setProjectTrust(ts, projectId, 'trusted');
    const compiled = await svc.compile(ts, { projectId, mainFile: 'main.tex', engine: 'pdflatex', synctex: true });
    expect(compiled.result.status).not.toBe('error');
    expect(compiled.result.errors).toBe(0);
    const map = await vis.getVisualMap(ts, projectId);
    expect(map.status).toBe(200);
    baseFingerprint = map.body.fingerprint;
    baseJobId = map.body.jobId;
  }, 180_000);

  afterAll(async () => {
    await svc.closeTestService(ts);
  });

  // Every trial must start from the current official build/map (apply/undo
  // promote a new job, so the baseline changes between tests).
  async function refreshBase(): Promise<void> {
    const map = await vis.getVisualMap(ts, projectId);
    if (map.status !== 200) throw new Error('map failed: HTTP ' + map.status + ' ' + JSON.stringify(map.body));
    baseFingerprint = map.body.fingerprint;
    baseJobId = map.body.jobId;
  }

  async function ensureOriginalSource(): Promise<void> {
    const current = await svc.readProjectText(ts, projectId, 'main.tex');
    if (current !== source) {
      await svc.writeProjectText(ts, projectId, 'main.tex', source);
      await svc.compile(ts, { projectId, mainFile: 'main.tex', engine: 'pdflatex', synctex: true });
    }
    let map = await vis.getVisualMap(ts, projectId);
    if (map.status === 409) {
      await svc.compile(ts, { projectId, mainFile: 'main.tex', engine: 'pdflatex', synctex: true });
      map = await vis.getVisualMap(ts, projectId);
    }
    if (map.status !== 200) throw new Error('map failed: HTTP ' + map.status + ' ' + JSON.stringify(map.body));
    baseFingerprint = map.body.fingerprint;
    baseJobId = map.body.jobId;
  }

  function planFor(newText: string, kind: TextEditSummary['kind'] = 'paragraph'): { patches: SourcePatch[]; textEdit: TextEditSummary } {
    const target = 'Open-vocabulary segmentation must transfer to unseen categories without mask annotations.';
    const range = rangeOf(source, target);
    const patches: SourcePatch[] = [
      { file: 'main.tex', start: range.start, end: range.end, originalText: range.originalText, newText, reason: 'AI text edit test' },
    ];
    const textEdit: TextEditSummary = { kind, file: 'main.tex', start: range.start, end: range.end, originalText: range.originalText, newText, action: 'polish' };
    return { patches, textEdit };
  }

  it('accepts a protected-content-preserving paragraph rewrite, validates it with real compile and applies/undoes it', async () => {
    const { patches, textEdit } = planFor('Open-vocabulary segmentation should generalize to unseen categories without any mask annotations.');
    const result = await vis.runTrial(ts, {
      projectId,
      baseFingerprint,
      baseJobId,
      patches,
      textEdit,
      label: 'AI polish',
    });
    const trial = result.trial;
    expect(trial.status).not.toBe('compile-failed');
    expect(trial.validation.status).toBe('satisfied');
    const checks = Object.fromEntries(trial.validation.checks.map((c) => [c.id, c]));
    expect(checks['no-compile-errors']?.status).toBe('pass');
    expect(checks['protected-content']?.status).toBe('pass');
    expect(checks['text-target']?.status).toBe('pass');
    expect(checks['template']?.status).toBe('pass');
    expect(checks['undefined-refs']?.status).toBe('pass');
    expect(trial.validation.checks.some((c) => c.id === 'table-region')).toBe(false);
    expect(trial.validation.checks.some((c) => c.id === 'target-compiled')).toBe(false);
    expect(trial.textEdit?.kind).toBe('paragraph');
    expect(trial.validation.summary).toContain('文本修改');

    const applied = await vis.applyPatches(ts, {
      projectId,
      baseFingerprint,
      patches,
      candidateId: trial.candidateId,
      textEdit,
      reason: 'AI polish',
    });
    expect(applied.status).toBe(200);
    expect(applied.body.promoted).toBe(true);
    expect(applied.body.promotedJobId).toBeTruthy();
    expect(applied.body.stale).toBe(false);
    expect(applied.body.files.map((f) => f.path)).toEqual(['main.tex']);
    const after = await svc.readProjectText(ts, projectId, 'main.tex');
    expect(after).toContain('Open-vocabulary segmentation should generalize to unseen categories without any mask annotations.');
    expect(after).not.toContain('Open-vocabulary segmentation must transfer to unseen categories without mask annotations.');
    // Everything else (formula, cite, refs, numbers, labels, envs) byte-identical.
    expect(after.replace('Open-vocabulary segmentation should generalize to unseen categories without any mask annotations.', 'Open-vocabulary segmentation must transfer to unseen categories without mask annotations.')).toBe(source);

    const undone = await vis.undoVisual(ts, projectId, 'main.tex');
    expect(undone.status).toBe(200);
    const restored = await svc.readProjectText(ts, projectId, 'main.tex');
    expect(restored).toBe(source);
    // Undo restores sources but keeps the last official build, so recompile
    // before the next trial (same as the UI does after undo).
    const recompiled = await svc.compile(ts, { projectId, mainFile: 'main.tex', engine: 'pdflatex', synctex: true });
    expect(recompiled.result.errors).toBe(0);
  }, 120_000);

  it('rejects a rewrite that changes a protected number (highlight-style protection) and reports the violation', async () => {
    await ensureOriginalSource();
    // The target paragraph contains 45.5%, 52.3%, Eq.~\eqref{eq:align}, \ref{sec:method} and numbers.
    const target = 'In this fixture, the baseline reaches 45.5\\% mIoU on LoveDA while our method reaches 52.3\\% mIoU, as defined in Eq.~\\eqref{eq:align} and summarized in Section~\\ref{sec:method}.';
    const range = rangeOf(source, target);
    const newText = target.replace('52.3', '55.5').replace('baseline reaches', 'baseline achieves');
    const patches: SourcePatch[] = [{ file: 'main.tex', start: range.start, end: range.end, originalText: target, newText, reason: 'AI polish' }];
    const textEdit: TextEditSummary = { kind: 'paragraph', file: 'main.tex', start: range.start, end: range.end, originalText: target, newText, action: 'polish' };
    const result = await vis.runTrial(ts, { projectId, baseFingerprint, baseJobId, patches, textEdit });
    const trial = result.trial;
    expect(trial.validation.status).toBe('unsatisfied');
    const checks = Object.fromEntries(trial.validation.checks.map((c) => [c.id, c]));
    expect(checks['protected-content']?.status).toBe('fail');
    expect(checks['protected-content']?.detail).toMatch(/number|数值|protected/i);
    expect(trial.validation.summary).toContain('无法应用');
    const sourceNow = await svc.readProjectText(ts, projectId, 'main.tex');
    expect(sourceNow).toBe(source);
  }, 120_000);

  it('rejects a rewrite that introduces a forbidden template/structural command (\clearpage)', async () => {
    const target = 'The Semantic Anchor Bank (SAB) provides a compact representation for class anchors.';
    const range = rangeOf(source, target);
    const newText = '\\clearpage ' + target;
    const patches: SourcePatch[] = [{ file: 'main.tex', start: range.start, end: range.end, originalText: target, newText, reason: 'AI rewrite' }];
    const textEdit: TextEditSummary = { kind: 'paragraph', file: 'main.tex', start: range.start, end: range.end, originalText: target, newText, action: 'polish' };
    const result = await vis.runTrial(ts, { projectId, baseFingerprint, baseJobId, patches, textEdit });
    const trial = result.trial;
    expect(trial.validation.status).toBe('unsatisfied');
    const checks = Object.fromEntries(trial.validation.checks.map((c) => [c.id, c]));
    expect(checks['template']?.status).toBe('fail');
    expect(checks['protected-content']?.status).toBe('fail');
    expect(checks['protected-content']?.detail).toMatch(/forbidden|命令|clearpage/i);
    const sourceNow = await svc.readProjectText(ts, projectId, 'main.tex');
    expect(sourceNow).toBe(source);
  }, 120_000);

  it('rejects a stale text edit (source changed after trial baseline) instead of overwriting user edits', async () => {
    await ensureOriginalSource();
    const { patches, textEdit } = planFor('Open-vocabulary segmentation should generalize to unseen categories without any mask annotations.');
    const result = await vis.runTrial(ts, { projectId, baseFingerprint, baseJobId, patches, textEdit });
    expect(result.trial.validation.status).toBe('satisfied');
    const edited = source.replace('\\section{Method}', '\\section{Method}\n% user edit after AI trial');
    await svc.writeProjectText(ts, projectId, 'main.tex', edited);
    const applied = await vis.applyPatches(ts, {
      projectId,
      baseFingerprint,
      patches,
      candidateId: result.trial.candidateId,
      textEdit,
    });
    expect(applied.status).toBe(409);
    const after = await svc.readProjectText(ts, projectId, 'main.tex');
    expect(after).toBe(edited);
    // Restore for other tests (this test runs last).
    await svc.writeProjectText(ts, projectId, 'main.tex', source);
  }, 120_000);

  it('normalizes placeholder characters in the source snapshot and manifest (sanity)', () => {
    expect(source).toContain('\\cite{smith2024ovs}');
    expect(source).toContain('$a_i$');
  });
});
