import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parsePaperDocument } from './paperObjects';
import {
  buildLayoutPatches,
  summarizeIntent,
  validateIntentAgainstTemplate,
  type BuildLayoutPatchesResult,
} from './layoutPatches';
import type {
  LayoutAnchorRef,
  LayoutIntent,
  PaperDocumentModel,
  ParsedFloatObject,
  SourcePatch,
  TemplateProfile,
} from './visualContracts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

function readAt(...parts: string[]): string {
  return readFileSync(resolve(repoRoot, ...parts), 'utf8');
}

function loadVisual(name: string): { path: string; content: string }[] {
  const files: { path: string; content: string }[] = [
    { path: 'main.tex', content: readAt('tests', 'fixtures', 'latex', 'visual', name, 'main.tex') },
  ];
  if (name === 'restricted-template') {
    files.push({ path: 'eastex-template.md', content: readAt('tests', 'fixtures', 'latex', 'visual', name, 'eastex-template.md') });
  }
  return files;
}

function loadGeoAnchor(): { path: string; content: string }[] {
  return [{ path: 'main.tex', content: readAt('shared', '__fixtures__', 'geoanchor-main.tex') }];
}

function loadMultifile(): { path: string; content: string }[] {
  return [
    { path: 'main.tex', content: readAt('tests', 'fixtures', 'latex', 'multifile', 'main.tex') },
    { path: 'sections/method.tex', content: readAt('tests', 'fixtures', 'latex', 'multifile', 'sections', 'method.tex') },
    { path: 'sections/results.tex', content: readAt('tests', 'fixtures', 'latex', 'multifile', 'sections', 'results.tex') },
  ];
}

function parse(files: { path: string; content: string }[], projectId: string, fingerprint = 'fp-base'): PaperDocumentModel {
  return parsePaperDocument({ projectId, mainFile: 'main.tex', fingerprint, files });
}

function makeIntent(
  object: ParsedFloatObject,
  overrides: Partial<LayoutIntent> = {},
  projectId = 'proj',
  fingerprint = 'fp-base',
): LayoutIntent {
  return {
    projectId,
    objectId: object.id,
    objectType: object.type,
    baseJobId: 'job-base',
    baseFingerprint: fingerprint,
    target: { kind: 'keep' },
    layout: 'preserve',
    placement: null,
    widthExpression: null,
    caption: null,
    centering: null,
    reason: 'test intent',
    ...overrides,
  };
}

function anchorOf(
  model: PaperDocumentModel,
  kind: 'section' | 'paragraph',
  predicate: (item: any) => boolean,
  position: 'before' | 'after',
): LayoutAnchorRef {
  const list = kind === 'section' ? model.sections : model.paragraphs;
  const item = (list as any[]).find(predicate);
  if (!item) throw new Error('anchor not found for ' + kind);
  return { kind, id: item.id, file: item.file, line: item.range.startLine, position };
}

function anchorFromId(model: PaperDocumentModel, kind: 'section' | 'paragraph', id: string, position: 'before' | 'after'): LayoutAnchorRef {
  const item = (kind === 'section' ? model.sections : model.paragraphs).find((entry) => entry.id === id);
  if (!item) throw new Error('anchor not found: ' + id);
  return { kind, id: item.id, file: item.file, line: item.range.startLine, position };
}

/** Apply patches against ORIGINAL offsets, processing from the end of each file. */
function applyPatchesDescending(files: { path: string; content: string }[], patches: SourcePatch[]): { path: string; content: string }[] {
  const byFile = new Map<string, SourcePatch[]>();
  for (const patch of patches) {
    const list = byFile.get(patch.file) ?? [];
    list.push(patch);
    byFile.set(patch.file, list);
  }
  return files.map((file) => {
    const list = byFile.get(file.path);
    if (!list || list.length === 0) return { ...file };
    let text = file.content;
    const sorted = [...list].sort((a, b) => b.start - a.start || b.end - a.end);
    for (const patch of sorted) {
      if (text.slice(patch.start, patch.end) !== patch.originalText) {
        throw new Error('patch originalText mismatch at ' + patch.file + ' [' + patch.start + ',' + patch.end + ')');
      }
      text = text.slice(0, patch.start) + patch.newText + text.slice(patch.end);
    }
    return { path: file.path, content: text };
  });
}

/** Apply patches ascending with a cumulative offset delta; must match the descending result. */
function applyPatchesAscending(files: { path: string; content: string }[], patches: SourcePatch[]): { path: string; content: string }[] {
  const byFile = new Map<string, SourcePatch[]>();
  for (const patch of patches) {
    const list = byFile.get(patch.file) ?? [];
    list.push(patch);
    byFile.set(patch.file, list);
  }
  return files.map((file) => {
    const list = byFile.get(file.path);
    if (!list || list.length === 0) return { ...file };
    let text = file.content;
    let delta = 0;
    const sorted = [...list].sort((a, b) => a.start - b.start || a.end - b.end);
    for (const patch of sorted) {
      const start = patch.start + delta;
      const end = patch.end + delta;
      if (text.slice(start, end) !== patch.originalText) {
        throw new Error('ascending apply mismatch at ' + patch.file + ' [' + patch.start + ',' + patch.end + ')');
      }
      text = text.slice(0, start) + patch.newText + text.slice(end);
      delta += patch.newText.length - (patch.end - patch.start);
    }
    return { path: file.path, content: text };
  });
}

/**
 * Verify that untouched text is exactly the original outside patch ranges and that every
 * originalText matches the base file. Returns the reconstructed texts.
 */
function expectUntouched(files: { path: string; content: string }[], patches: SourcePatch[]): void {
  const byFile = new Map<string, SourcePatch[]>();
  for (const patch of patches) {
    const source = files.find((file) => file.path === patch.file);
    expect(source, 'patch file exists: ' + patch.file).toBeDefined();
    expect(source!.content.slice(patch.start, patch.end), 'originalText matches base for ' + patch.reason).toBe(patch.originalText);
    expect(patch.start).toBeGreaterThanOrEqual(0);
    expect(patch.end).toBeLessThanOrEqual(source!.content.length);
    expect(patch.start).toBeLessThanOrEqual(patch.end);
    const list = byFile.get(patch.file) ?? [];
    list.push(patch);
    byFile.set(patch.file, list);
  }
  for (const [file, list] of byFile) {
    const source = files.find((entry) => entry.path === file)!;
    const sorted = [...list].sort((a, b) => a.start - b.start || a.end - b.end);
    let cursor = 0;
    let rebuilt = '';
    for (const patch of sorted) {
      expect(patch.start, 'no overlapping patches in ' + file).toBeGreaterThanOrEqual(cursor);
      rebuilt += source.content.slice(cursor, patch.start) + patch.newText;
      cursor = patch.end;
    }
    rebuilt += source.content.slice(cursor);
    // The reconstructed text equals the patched file (i.e. nothing outside the patch ranges changed).
    const patched = applyPatchesDescending(files, patches).find((entry) => entry.path === file)!;
    expect(patched.content).toBe(rebuilt);
  }
}

function expectNoForbiddenEdits(patches: SourcePatch[], templateFile = 'eastex-template.md'): void {
  for (const patch of patches) {
    expect(patch.file).not.toBe(templateFile);
    expect(patch.newText).not.toMatch(/\\clearpage|\\newpage|\\usepackage|\\geometry|\\hspace|\\vspace|\\marginpar/);
    expect(patch.newText).not.toContain('[H]');
    expect(patch.reason.length).toBeGreaterThan(0);
  }
}

interface RunResult extends BuildLayoutPatchesResult {
  patched: { path: string; content: string }[];
  candidate: PaperDocumentModel;
}

function run(
  files: { path: string; content: string }[],
  model: PaperDocumentModel,
  object: ParsedFloatObject,
  overrides: Partial<LayoutIntent> = {},
  projectId = model.projectId,
): RunResult {
  const result = buildLayoutPatches({ model, files, objectId: object.id, intent: makeIntent(object, overrides, projectId, model.fingerprint) });
  expectUntouched(files, result.patches);
  expectNoForbiddenEdits(result.patches);
  const patched = applyPatchesDescending(files, result.patches);
  const candidate = parse(patched, model.projectId, 'fp-candidate');
  if (!result.violations.length) {
    // Both application strategies must agree for original-coordinate patches.
    expect(applyPatchesAscending(files, result.patches)).toEqual(patched);
  }
  return { ...result, patched, candidate };
}

/* ========================================================================== */
/* Property edits on fig-single                                               */
/* ========================================================================== */

describe('buildLayoutPatches — property edits (fig-single)', () => {
  const files = loadVisual('fig-single');
  const original = files[0].content;
  const model = parse(files, 'fig-single');
  const figure = model.objects[0];

  it('is a no-op when the intent preserves every property', () => {
    const result = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, {}, 'fig-single', model.fingerprint) });
    expect(result.violations).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.patches).toEqual([]);
    expect(result.noop).toBe(true);
    expect(result.summary).toContain('No changes');
    expect(result.intentSummary).toMatchObject({
      placement: 'preserve',
      layout: 'single',
      targetLabel: 'in place',
    });
    expect(result.intentSummary.title).toContain('fig:single');
  });

  it('patches only the width token for a width edit and reparses to the new width', () => {
    const result = run(files, model, figure, { widthExpression: '0.55\\linewidth' });
    expect(result.violations).toEqual([]);
    expect(result.noop).toBe(false);
    expect(result.patches).toHaveLength(1);
    const patch = result.patches[0];
    expect(patch).toMatchObject({
      file: 'main.tex',
      originalText: 'width=0.42\\linewidth',
      newText: 'width=0.55\\linewidth',
      objectId: figure.id,
    });
    expect(patch.reason).toContain('width');
    expect(original.slice(patch.start, patch.end)).toBe('width=0.42\\linewidth');
    // The patch is strictly local: the float environment and caption are not regenerated.
    expect(patch.originalText.length).toBeLessThan(figure.raw.length);
    expect(result.patched[0].content).toBe(original.replace('width=0.42\\linewidth', 'width=0.55\\linewidth'));
    const moved = result.candidate.objects[0];
    expect(moved.id).toBe(figure.id);
    expect(moved.widthExpression?.value).toBe('0.55\\linewidth');
    expect(moved.raw).toBe(figure.raw.replace('width=0.42\\linewidth', 'width=0.55\\linewidth'));
    expect(moved.caption?.text).toBe(figure.caption?.text);
    expect(moved.label?.name).toBe('fig:single');
    expect(moved.placement).toBe('ht');
    expect(moved.centering).toBe(true);
    expect(result.candidate.warnings).toEqual([]);
    expect(result.summary).toContain('width');
    expect(result.intentSummary.widthLabel).toBe('width=0.55\\linewidth');
  });

  it('treats an identical width as a no-op (and allows it even when width changes are disabled)', () => {
    const result = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, { widthExpression: '0.42\\linewidth' }, 'fig-single', model.fingerprint) });
    expect(result.patches).toEqual([]);
    expect(result.noop).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it('replaces the placement optional argument and can remove it', () => {
    const toT = run(files, model, figure, { placement: 't' });
    expect(toT.violations).toEqual([]);
    expect(toT.patches).toHaveLength(1);
    expect(toT.patches[0]).toMatchObject({ originalText: '[ht]', newText: '[t]', file: 'main.tex' });
    expect(toT.patched[0].content).toBe(original.replace('\\begin{figure}[ht]', '\\begin{figure}[t]'));
    expect(toT.candidate.objects[0].placement).toBe('t');
    expect(toT.candidate.objects[0].placementRaw).toBe('[t]');
    expect(toT.candidate.objects[0].raw).toBe(figure.raw.replace('\\begin{figure}[ht]', '\\begin{figure}[t]'));

    const toB = run(files, model, figure, { placement: '[b]' });
    expect(toB.violations).toEqual([]);
    expect(toB.patches[0]).toMatchObject({ originalText: '[ht]', newText: '[b]' });
    expect(toB.candidate.objects[0].placement).toBe('b');

    const toBang = run(files, model, figure, { placement: '!htbp' });
    expect(toBang.violations).toEqual([]);
    expect(toBang.patches[0]).toMatchObject({ originalText: '[ht]', newText: '[!htbp]' });
    expect(toBang.candidate.objects[0].placement).toBe('!htbp');

    const removed = run(files, model, figure, { placement: '' });
    expect(removed.violations).toEqual([]);
    expect(removed.patches).toHaveLength(1);
    expect(removed.patches[0]).toMatchObject({ originalText: '[ht]', newText: '' });
    expect(removed.patched[0].content).toBe(original.replace('\\begin{figure}[ht]', '\\begin{figure}'));
    expect(removed.candidate.objects[0].placement).toBe('');
    expect(removed.candidate.objects[0].placementRaw).toBeNull();
    expect(removed.candidate.objects[0].placementRange).toBeUndefined();
  });

  it('treats the current placement as a no-op', () => {
    const result = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, { placement: '[ht]' }, 'fig-single', model.fingerprint) });
    expect(result.patches).toEqual([]);
    expect(result.noop).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it('replaces only the caption argument content and preserves the optional short caption', () => {
    const inline = makeInlineFixture();
    const inlineModel = parse(inline.files, 'inline');
    const figA = inlineModel.objects.find((o) => o.id === 'fig:label:fig:a')!;
    const result = run(inline.files, inlineModel, figA, { caption: 'Updated caption with \\textbf{bold} and 50\\% signs.' });
    expect(result.violations).toEqual([]);
    expect(result.patches).toHaveLength(1);
    const patch = result.patches[0];
    expect(patch.originalText).toBe('Long caption.');
    expect(patch.newText).toBe('Updated caption with \\textbf{bold} and 50\\% signs.');
    expect(result.patched[0].content).toContain('\\caption[Short]{Updated caption with \\textbf{bold} and 50\\% signs.}');
    expect(result.candidate.objects.find((o) => o.id === figA.id)?.caption).toMatchObject({
      text: 'Updated caption with \\textbf{bold} and 50\\% signs.',
      plain: 'Updated caption with bold and 50% signs.',
    });
    expect(result.candidate.objects.find((o) => o.id === figA.id)?.caption?.raw).toBe('\\caption[Short]{Updated caption with \\textbf{bold} and 50\\% signs.}');

    // Same caption text is a no-op.
    const same = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, { caption: figure.caption!.text }, 'fig-single', model.fingerprint) });
    expect(same.patches).toEqual([]);
    expect(same.noop).toBe(true);
  });

  it('removes and adds \\centering while leaving the rest of the float intact', () => {
    const removed = run(files, model, figure, { centering: false });
    expect(removed.violations).toEqual([]);
    expect(removed.patches).toHaveLength(1);
    expect(removed.patches[0]).toMatchObject({ originalText: '\\centering\n', newText: '', file: 'main.tex' });
    expect(removed.patched[0].content).toBe(original.replace('\\centering\n', ''));
    expect(removed.candidate.objects[0]).toMatchObject({ id: figure.id, centering: false });
    expect(removed.candidate.objects[0].centeringRange).toBeUndefined();
    expect(removed.candidate.objects[0].caption?.text).toBe(figure.caption?.text);
    expect(removed.candidate.objects[0].widthExpression?.value).toBe('0.42\\linewidth');

    // Adding centering back on the original (where centering is already present) is a no-op.
    const noop = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, { centering: true }, 'fig-single', model.fingerprint) });
    expect(noop.patches).toEqual([]);
    expect(noop.noop).toBe(true);

    // Add \centering to a float that has none (inline fixture).
    const inline = makeInlineFixture();
    const inlineModel = parse(inline.files, 'inline');
    const figA = inlineModel.objects.find((o) => o.id === 'fig:label:fig:a')!;
    expect(figA.centering).toBe(false);
    const added = run(inline.files, inlineModel, figA, { centering: true });
    expect(added.violations).toEqual([]);
    expect(added.patches).toHaveLength(1);
    expect(added.patches[0]).toMatchObject({ originalText: '', newText: '\n\\centering' });
    expect(added.patched[0].content).toContain('\\begin{figure}\n\\centering\n\\includegraphics[height=2cm]{a.png}');
    expect(added.candidate.objects.find((o) => o.id === figA.id)?.centering).toBe(true);
    expect(added.candidate.objects.find((o) => o.id === figA.id)?.caption?.text).toBe('Long caption.');
  });

  it('switches figure <-> figure* by renaming only the environment tokens', () => {
    const toStar = run(files, model, figure, { layout: 'double' });
    expect(toStar.violations).toEqual([]);
    expect(toStar.patches).toHaveLength(2);
    expect(toStar.patches.map((p) => ({ originalText: p.originalText, newText: p.newText }))).toEqual([
      { originalText: 'figure', newText: 'figure*' },
      { originalText: 'figure', newText: 'figure*' },
    ]);
    expect(toStar.patches.every((p) => p.originalText.length === 6)).toBe(true);
    expect(toStar.patched[0].content).toBe(original.replace('\\begin{figure}', '\\begin{figure*}').replace('\\end{figure}', '\\end{figure*}'));
    const starred = toStar.candidate.objects[0];
    expect(starred).toMatchObject({ id: figure.id, envName: 'figure*', environment: 'figure*', columns: 'double' });
    expect(starred.raw).toBe(figure.raw.replace('\\begin{figure}', '\\begin{figure*}').replace('\\end{figure}', '\\end{figure*}'));
    expect(starred.caption?.text).toBe(figure.caption?.text);
    expect(starred.widthExpression?.value).toBe('0.42\\linewidth');
    expect(toStar.intentSummary.layout).toBe('double');
    expect(toStar.summary).toContain('single → double');

    // Starred back to single-column.
    const twocol = loadVisual('twocol-floats');
    const twocolModel = parse(twocol, 'twocol-floats');
    const wide = twocolModel.objects.find((o) => o.id === 'fig:label:fig:wide')!;
    const toSingle = run(twocol, twocolModel, wide, { layout: 'single' });
    expect(toSingle.violations).toEqual([]);
    expect(toSingle.patches.map((p) => p.newText)).toEqual(['figure', 'figure']);
    expect(toSingle.candidate.objects.find((o) => o.id === wide.id)).toMatchObject({ envName: 'figure', columns: 'single' });

    // Table layout switch: table -> table*.
    const twocolTable = twocolModel.objects.find((o) => o.id === 'tab:label:tab:single')!;
    const tableStar = run(twocol, twocolModel, twocolTable, { layout: 'double' });
    expect(tableStar.violations).toEqual([]);
    expect(tableStar.patches.map((p) => p.newText)).toEqual(['table*', 'table*']);
    expect(tableStar.candidate.objects.find((o) => o.id === twocolTable.id)).toMatchObject({ envName: 'table*', columns: 'double' });
    expect(tableStar.candidate.objects.find((o) => o.id === twocolTable.id)?.tabular?.colSpec).toBe('lcc');

    // Already in the requested layout -> no-op.
    const same = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, { layout: 'single' }, 'fig-single', model.fingerprint) });
    expect(same.patches).toEqual([]);
    expect(same.noop).toBe(true);
  });

  it('applies combined property edits as minimal independent patches and reparses to the intended float', () => {
    const result = run(files, model, figure, {
      layout: 'double',
      placement: 't',
      widthExpression: '0.5\\linewidth',
      caption: 'COMBINED-CAPTION: edited with \\textbf{bold} and 50\\% text.',
      centering: false,
    });
    expect(result.violations).toEqual([]);
    expect(result.noop).toBe(false);
    expect(result.patches).toHaveLength(6);
    // No patch regenerates the whole float environment or caption command.
    for (const patch of result.patches) {
      expect(patch.originalText).not.toBe(figure.raw);
      expect(patch.newText.length).toBeLessThan(figure.raw.length);
      expect(patch.objectId).toBe(figure.id);
      expect(patch.file).toBe('main.tex');
    }
    expect(result.patches.map((p) => p.reason).join(' | ')).toContain('Change \\begin{figure}');
    expect(result.patches.map((p) => p.reason).join(' | ')).toContain('Set placement [t]');
    expect(result.patches.map((p) => p.reason).join(' | ')).toContain('Remove \\centering');
    expect(result.patches.map((p) => p.reason).join(' | ')).toContain('Set figure width');
    expect(result.patches.map((p) => p.reason).join(' | ')).toContain('Update caption text');

    const cand = result.candidate.objects[0];
    expect(cand).toMatchObject({
      id: figure.id,
      envName: 'figure*',
      columns: 'double',
      placement: 't',
      centering: false,
      widthExpression: { value: '0.5\\linewidth' },
      caption: {
        text: 'COMBINED-CAPTION: edited with \\textbf{bold} and 50\\% text.',
        plain: 'COMBINED-CAPTION: edited with bold and 50% text.',
      },
      label: { name: 'fig:single' },
      confidence: 'high',
    });
    expect(cand.placementRaw).toBe('[t]');
    expect(cand.range.startLine).toBe(figure.range.startLine);
    // The \centering line was removed, so the closing \end line moves up by one.
    expect(cand.range.endLine).toBe(figure.range.endLine - 1);
    expect(cand.raw.startsWith('\\begin{figure*}[t]\n\\includegraphics[width=0.5\\linewidth]')).toBe(true);
    expect(cand.raw.endsWith('\\label{fig:single}\n\\end{figure*}')).toBe(true);
    expect(result.candidate.sections.map((s) => s.title)).toEqual(['Introduction', 'Method', 'Results']);
    expect(result.candidate.paragraphs).toHaveLength(9);
    expect(result.candidate.warnings).toEqual([]);
    expect(result.summary).toContain('columns: single → double');
    expect(result.summary).toContain('caption updated');
    expect(result.intentSummary).toMatchObject({ placement: 't', layout: 'double', widthLabel: 'width=0.5\\linewidth' });
  });

  it('adds a placement argument and \\centering together when the float has neither', () => {
    const inline = makeInlineFixture();
    const inlineModel = parse(inline.files, 'inline');
    const figA = inlineModel.objects.find((o) => o.id === 'fig:label:fig:a')!;
    const result = run(inline.files, inlineModel, figA, { placement: 't', centering: true });
    expect(result.violations).toEqual([]);
    expect(result.patches).toHaveLength(1);
    expect(result.patches[0]).toMatchObject({ originalText: '', newText: '[t]\n\\centering' });
    expect(result.patched[0].content).toContain('\\begin{figure}[t]\n\\centering\n\\includegraphics[height=2cm]{a.png}');
    const cand = result.candidate.objects.find((o) => o.id === figA.id)!;
    expect(cand).toMatchObject({ envName: 'figure', placement: 't', centering: true });
    expect(cand.placementRaw).toBe('[t]');
    expect(cand.caption?.raw).toBe('\\caption[Short]{Long caption.}');

    // Environment switch + new placement + centering all at the header.
    const star = run(inline.files, inlineModel, figA, { layout: 'double', placement: '!htbp', centering: true });
    expect(star.violations).toEqual([]);
    expect(star.candidate.objects.find((o) => o.id === figA.id)).toMatchObject({
      envName: 'figure*',
      columns: 'double',
      placement: '!htbp',
      centering: true,
    });
    expect(star.patched[0].content).toContain('\\begin{figure*}[!htbp]\n\\centering\n\\includegraphics[height=2cm]{a.png}');
    expect(star.patched[0].content).toContain('\\end{figure*}');
  });

  it('adds a width option when options exist without width, and creates options when absent', () => {
    const inline = makeInlineFixture();
    const inlineModel = parse(inline.files, 'inline');
    const figA = inlineModel.objects.find((o) => o.id === 'fig:label:fig:a')!;
    expect(figA.image?.options).toBe('height=2cm');
    const withOptions = run(inline.files, inlineModel, figA, { widthExpression: '0.7\\linewidth' });
    expect(withOptions.violations).toEqual([]);
    expect(withOptions.patches).toHaveLength(1);
    expect(withOptions.patches[0]).toMatchObject({ originalText: '', newText: 'width=0.7\\linewidth, ' });
    expect(withOptions.patched[0].content).toContain('\\includegraphics[width=0.7\\linewidth, height=2cm]{a.png}');
    const candA = withOptions.candidate.objects.find((o) => o.id === figA.id)!;
    expect(candA.widthExpression?.value).toBe('0.7\\linewidth');
    expect(candA.image?.options).toBe('width=0.7\\linewidth, height=2cm');

    // No options at all -> insert [width=...] right after the command name.
    const noOptsFiles = makeDoc([
      '\\section{No options}',
      '\\begin{figure}[ht]',
      '\\centering',
      '\\includegraphics{plain.png}',
      '\\caption{Plain image.}',
      '\\label{fig:plain}',
      '\\end{figure}',
    ].join('\n'));
    const noOptsModel = parse(noOptsFiles, 'noopts');
    const plainFig = noOptsModel.objects[0];
    expect(plainFig.id).toBe('fig:label:fig:plain');
    expect(plainFig.image?.options).toBeUndefined();
    const created = run(noOptsFiles, noOptsModel, plainFig, { widthExpression: '0.5\\textwidth' });
    expect(created.violations).toEqual([]);
    expect(created.patches).toHaveLength(1);
    expect(created.patches[0]).toMatchObject({ originalText: '', newText: '[width=0.5\\textwidth]' });
    expect(created.patched[0].content).toContain('\\includegraphics[width=0.5\\textwidth]{plain.png}');
    const candPlain = created.candidate.objects[0];
    expect(candPlain.widthExpression?.value).toBe('0.5\\textwidth');
    expect(candPlain.image?.path).toBe('plain.png');
    expect(candPlain.caption?.plain).toBe('Plain image.');

    // Custom macro widths are just expressions and remain editable.
    const complex = loadVisual('complex-custom');
    const complexModel = parse(complex, 'complex-custom');
    const complexFig = complexModel.objects.find((o) => o.id === 'fig:label:fig:complex')!;
    const changed = run(complex, complexModel, complexFig, { widthExpression: '0.8\\linewidth' });
    expect(changed.violations).toEqual([]);
    expect(changed.patched[0].content).toContain('width=0.8\\linewidth');
    expect(changed.candidate.objects.find((o) => o.id === complexFig.id)?.widthExpression?.value).toBe('0.8\\linewidth');
  });

  it('rejects invalid widths, captions, placements and unsupported targets without emitting patches', () => {
    const cases: [string, Partial<LayoutIntent>, RegExp][] = [
      ['empty width', { widthExpression: '   ' }, /Width expression must not be empty/],
      ['multiline width', { widthExpression: '0.5\\linewidth\n+0.1' }, /single line/],
      ['unbalanced width braces', { widthExpression: '0.5\\linewidth{'} , /unbalanced braces/],
      ['width comma', { widthExpression: '0.5, height=1cm' }, /unbraced ","/],
      ['width bracket', { widthExpression: '0.5]' }, /unbraced "\]"/],
      ['caption unbalanced', { caption: 'Broken {brace' }, /unbalanced braces/],
      ['caption unescaped percent', { caption: '100% done' }, /unescaped "%"/],
      ['caption end env', { caption: 'Bad \\end{figure} text' }, /\\end\{\.\.\.\}/],
      ['placement H', { placement: 'H' }, /\[H\] placement is never generated/],
      ['placement !H', { placement: '!H' }, /\[H\] placement is never generated/],
      ['placement invalid chars', { placement: 'tz' }, /Unsupported placement/],
      ['placement only bang', { placement: '!' }, /at least one of t, b, h, p/],
      ['placement not allowed', { placement: 'bp' }, /not allowed by template/],
      ['unsupported layout', { layout: 'triple' as any }, /Unsupported layout value/],
      ['unsupported target', { target: { kind: 'sidebar' as any } }, /Unsupported layout target kind/],
      ['paragraph target without anchor', { target: { kind: 'paragraph', page: 1 } }, /requires target\.anchor/],
    ];
    for (const [label, overrides, pattern] of cases) {
      const result = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, overrides, 'fig-single', model.fingerprint) });
      expect(result.patches, label).toEqual([]);
      expect(result.noop, label).toBe(true);
      expect(result.violations.join(' '), label).toMatch(pattern);
      expect(result.summary, label).toContain('No patches');
    }
  });

  it('rejects width edits on tables, figures with multiple or zero includegraphics, and tables without captions', () => {
    // Table width.
    const twocol = loadVisual('twocol-floats');
    const twocolModel = parse(twocol, 'twocol-floats');
    const table = twocolModel.objects.find((o) => o.id === 'tab:label:tab:single')!;
    const tableWidth = buildLayoutPatches({ model: twocolModel, files: twocol, objectId: table.id, intent: makeIntent(table, { widthExpression: '0.5\\linewidth' }, 'twocol-floats', twocolModel.fingerprint) });
    expect(tableWidth.patches).toEqual([]);
    expect(tableWidth.violations.join(' ')).toMatch(/only supported for figures/);

    const inline = makeInlineFixture();
    const inlineModel = parse(inline.files, 'inline');
    // Multiple includegraphics.
    const multi = inlineModel.objects.find((o) => o.id === 'fig:label:fig:multi')!;
    const multiWidth = buildLayoutPatches({ model: inlineModel, files: inline.files, objectId: multi.id, intent: makeIntent(multi, { widthExpression: '0.5\\linewidth' }, 'inline', inlineModel.fingerprint) });
    expect(multiWidth.patches).toEqual([]);
    expect(multiWidth.violations).toEqual(['multiple includegraphics: edit in source']);
    // Caption edit on a complex table is still allowed (only the caption argument changes).
    const complex = loadVisual('complex-custom');
    const complexModel = parse(complex, 'complex-custom');
    const complexTable = complexModel.objects.find((o) => o.id === 'tab:label:tab:complex')!;
    const capEdit = run(complex, complexModel, complexTable, { caption: 'Complex table caption edited.' });
    expect(capEdit.violations).toEqual([]);
    expect(capEdit.patches).toHaveLength(1);
    expect(capEdit.patches[0].originalText).toBe(complexTable.caption!.text);
    expect(capEdit.candidate.objects.find((o) => o.id === complexTable.id)?.caption?.text).toBe('Complex table caption edited.');
    expect(capEdit.candidate.objects.find((o) => o.id === complexTable.id)?.tabular?.complex).toBe(true);

    // Missing caption + missing image figure.
    const bare = makeDoc([
      '\\section{Bare}',
      '\\begin{figure}[ht]',
      '\\centering',
      '\\label{fig:bare}',
      '\\end{figure}',
    ].join('\n'));
    const bareModel = parse(bare, 'bare');
    const bareFig = bareModel.objects[0];
    const noImage = buildLayoutPatches({ model: bareModel, files: bare, objectId: bareFig.id, intent: makeIntent(bareFig, { widthExpression: '0.5\\linewidth' }, 'bare', bareModel.fingerprint) });
    expect(noImage.patches).toEqual([]);
    expect(noImage.violations.join(' ')).toMatch(/no \\includegraphics/);
    const noCaption = buildLayoutPatches({ model: bareModel, files: bare, objectId: bareFig.id, intent: makeIntent(bareFig, { caption: 'New caption.' }, 'bare', bareModel.fingerprint) });
    expect(noCaption.patches).toEqual([]);
    expect(noCaption.violations.join(' ')).toMatch(/no \\caption command was found/);
  });

  it('fails closed on stale models, stale intents and missing files', () => {
    const unknown = buildLayoutPatches({ model, files, objectId: 'fig:label:does-not-exist', intent: makeIntent(figure, {}, 'fig-single', model.fingerprint) });
    expect(unknown.patches).toEqual([]);
    expect(unknown.violations[0]).toContain('Unknown object id');
    expect(unknown.intentSummary.title).toContain('does-not-exist');

    const staleFp = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, { widthExpression: '0.5\\linewidth' }, 'fig-single', 'fp-other') });
    expect(staleFp.patches).toEqual([]);
    expect(staleFp.violations.join(' ')).toMatch(/Stale layout intent: baseFingerprint/);

    const wrongProject = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, {}, 'other-project', model.fingerprint) });
    expect(wrongProject.patches).toEqual([]);
    expect(wrongProject.violations.join(' ')).toContain('belongs to project');

    const wrongObject = buildLayoutPatches({ model, files, objectId: figure.id, intent: { ...makeIntent(figure, {}, 'fig-single', model.fingerprint), objectId: 'fig:label:other' } });
    expect(wrongObject.patches).toEqual([]);
    expect(wrongObject.violations.join(' ')).toContain('targets object');

    const wrongType = buildLayoutPatches({ model, files, objectId: figure.id, intent: { ...makeIntent(figure, {}, 'fig-single', model.fingerprint), objectType: 'table' } });
    expect(wrongType.patches).toEqual([]);
    expect(wrongType.violations.join(' ')).toContain('object type');

    const editedFiles = [{ path: 'main.tex', content: original.replace('width=0.42\\linewidth', 'width=0.43\\linewidth') }];
    const stale = buildLayoutPatches({ model, files: editedFiles, objectId: figure.id, intent: makeIntent(figure, { widthExpression: '0.5\\linewidth' }, 'fig-single', model.fingerprint) });
    expect(stale.patches).toEqual([]);
    expect(stale.violations.join(' ')).toMatch(/Stale paper model/);

    const missing = buildLayoutPatches({ model, files: [], objectId: figure.id, intent: makeIntent(figure, { widthExpression: '0.5\\linewidth' }, 'fig-single', model.fingerprint) });
    expect(missing.patches).toEqual([]);
    expect(missing.violations.join(' ')).toContain('missing from the supplied project files');
  });
});

/* ========================================================================== */
/* Inline fixture used by several suites                                     */
/* ========================================================================== */

function makeDoc(body: string, extraPreamble = '\\usepackage{graphicx}\n\\usepackage{booktabs}\n\\usepackage{amsmath}'): { path: string; content: string }[] {
  return [
    {
      path: 'main.tex',
      content: ['\\documentclass{article}', extraPreamble, '\\begin{document}', body, '\\end{document}', ''].join('\n'),
    },
  ];
}

function makeInlineFixture(): { files: { path: string; content: string }[]; content: string } {
  const content = [
    '\\section{One}',
    '\\label{sec:one}',
    'Para one text.',
    '',
    '\\begin{figure}',
    '\\includegraphics[height=2cm]{a.png}',
    '\\caption[Short]{Long caption.}',
    '\\label{fig:a}',
    '\\end{figure}',
    '',
    '\\begin{figure}',
    '\\includegraphics{a.png}',
    '\\includegraphics{b.png}',
    '\\caption{Multi.}',
    '\\label{fig:multi}',
    '\\end{figure}',
    '',
    '\\begin{table}',
    '\\caption[Short table]{Table cap.}',
    '\\label{tab:a}',
    '\\begin{tabular}{lc}',
    'A & B \\\\',
    '\\end{tabular}',
    '\\end{table}',
    '',
    'Para two text.',
    '',
    '\\section{Two}',
    '\\label{sec:two}',
    'Para three text.',
  ].join('\n');
  return { files: makeDoc(content), content };
}

/* ========================================================================== */
/* Template restrictions                                                      */
/* ========================================================================== */

describe('template restrictions and validateIntentAgainstTemplate', () => {
  const files = loadVisual('restricted-template');
  const model = parse(files, 'restricted-template');
  const figure = model.objects.find((o) => o.id === 'fig:label:fig:restricted')!;
  const table = model.objects.find((o) => o.id === 'tab:label:tab:restricted')!;
  const template = model.template;

  it('blocks placements, starred floats, width and centering changes with readable violations', () => {
    const cases: [string, Partial<LayoutIntent>, RegExp][] = [
      ['placement b', { placement: 'b' }, /Placement \[b\] is not allowed by template/],
      ['placement htbp', { placement: 'htbp' }, /Placement \[htbp\] is not allowed by template/],
      ['starred layout', { layout: 'double' }, /does not allow starred \(full-width\) floats/],
      ['width change', { widthExpression: '0.8\\linewidth' }, /does not allow changing figure width/],
      ['centering removal', { centering: false }, /does not allow changing centering/],
    ];
    for (const [label, overrides, pattern] of cases) {
      const result = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, overrides, 'restricted-template', model.fingerprint) });
      expect(result.patches, label).toEqual([]);
      expect(result.noop, label).toBe(true);
      expect(result.violations.join(' '), label).toMatch(pattern);
    }
    // validateIntentAgainstTemplate reports the same template violations directly.
    const direct = validateIntentAgainstTemplate(
      makeIntent(figure, { placement: 'b', layout: 'double', widthExpression: '0.8\\linewidth', centering: false }, 'restricted-template', model.fingerprint),
      figure,
      template,
    );
    expect(direct).toHaveLength(4);
    expect(direct.join(' ')).toContain('Placement [b]');
    expect(direct.join(' ')).toContain('starred');
    expect(direct.join(' ')).toContain('figure width');
    expect(direct.join(' ')).toContain('centering');
  });

  it('allows no-op values and permitted edits (top placement, caption, anchor move)', () => {
    // Placement [t] is already present -> no-op, no violation.
    const samePlace = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, { placement: 't' }, 'restricted-template', model.fingerprint) });
    expect(samePlace.violations).toEqual([]);
    expect(samePlace.patches).toEqual([]);
    expect(samePlace.noop).toBe(true);

    // The table is already top-placed: [t] is permitted.
    expect(table.placement).toBe('t');

    // Caption edit + move to before a paragraph are allowed by this template.
    const targetPara = model.paragraphs.find((p) => p.preview.startsWith('After restricted figure paragraph 1'))!;
    const res = run(files, model, figure, {
      caption: 'RESTRICTED-CAPTION: edited caption.',
      target: { kind: 'paragraph', anchor: anchorFromId(model, 'paragraph', targetPara.id, 'before') },
    }, 'restricted-template');
    expect(res.violations).toEqual([]);
    expect(res.patches.length).toBeGreaterThanOrEqual(2);
    // The template file is never patched or modified.
    expect(res.patches.every((p) => p.file === 'main.tex')).toBe(true);
    expect(res.patched.find((f) => f.path === 'eastex-template.md')?.content).toBe(files[1].content);
    const cand = res.candidate.objects.find((o) => o.id === figure.id)!;
    expect(cand.caption?.text).toBe('RESTRICTED-CAPTION: edited caption.');
    expect(res.candidate.template.allowStar).toBe(false);
  });

  it('honours custom template profiles (allowPlacementChange=false, allowAnchorMove=false, allowStar=false)', () => {
    const figFiles = loadVisual('twocol-floats');
    const figModel = parse(figFiles, 'twocol-floats');
    const wide = figModel.objects.find((o) => o.id === 'fig:label:fig:wide')!; // already figure*
    const single = figModel.objects.find((o) => o.id === 'fig:label:fig:single')!; // already figure
    const customTemplate: TemplateProfile = {
      ...figModel.template,
      name: 'Custom Locked Template',
      source: 'eastex-template.md',
      allowPlacementChange: false,
      allowAnchorMove: false,
      allowStar: false,
      allowedPlacements: ['t'],
    };
    const customModel: PaperDocumentModel = { ...figModel, template: customTemplate };

    // Placement change blocked; same placement allowed.
    const placeChange = buildLayoutPatches({ model: customModel, files: figFiles, objectId: single.id, intent: makeIntent(single, { placement: 'b' }, 'twocol-floats', customModel.fingerprint) });
    expect(placeChange.violations.join(' ')).toContain('does not allow changing the placement');
    const placeSame = buildLayoutPatches({ model: customModel, files: figFiles, objectId: single.id, intent: makeIntent(single, { placement: 't' }, 'twocol-floats', customModel.fingerprint) });
    expect(placeSame.violations).toEqual([]);
    expect(placeSame.noop).toBe(true);

    // Anchor move blocked.
    const para = customModel.paragraphs[0];
    const move = buildLayoutPatches({ model: customModel, files: figFiles, objectId: single.id, intent: makeIntent(single, { target: { kind: 'paragraph', anchor: anchorFromId(customModel, 'paragraph', para.id, 'after') } }, 'twocol-floats', customModel.fingerprint) });
    expect(move.patches).toEqual([]);
    expect(move.violations.join(' ')).toContain('does not allow moving floats');

    // allowStar=false: converting a single-column float to starred is blocked...
    const toStar = buildLayoutPatches({ model: customModel, files: figFiles, objectId: single.id, intent: makeIntent(single, { layout: 'double' }, 'twocol-floats', customModel.fingerprint) });
    expect(toStar.violations.join(' ')).toContain('does not allow starred');
    // ...but an already-starred float keeping double layout is a no-op, and un-starring is allowed.
    const keepStar = buildLayoutPatches({ model: customModel, files: figFiles, objectId: wide.id, intent: makeIntent(wide, { layout: 'double' }, 'twocol-floats', customModel.fingerprint) });
    expect(keepStar.violations).toEqual([]);
    expect(keepStar.noop).toBe(true);
    const unstar = buildLayoutPatches({ model: customModel, files: figFiles, objectId: wide.id, intent: makeIntent(wide, { layout: 'single' }, 'twocol-floats', customModel.fingerprint) });
    expect(unstar.violations).toEqual([]);
    expect(unstar.patches).toHaveLength(2);
  });
});

/* ========================================================================== */
/* Moves within a file                                                        */
/* ========================================================================== */

describe('buildLayoutPatches — moves within a file (fig-single)', () => {
  const files = loadVisual('fig-single');
  const original = files[0].content;
  const model = parse(files, 'fig-single');
  const figure = model.objects[0];
  const intro1 = model.paragraphs.find((p) => p.preview.startsWith('Introduction paragraph 1'))!;
  const method2 = model.paragraphs.find((p) => p.preview.startsWith('Method paragraph 2'))!;
  const afterFig1 = model.paragraphs.find((p) => p.preview.startsWith('After figure paragraph 1'))!;
  const afterFig2 = model.paragraphs.find((p) => p.preview.startsWith('After figure paragraph 2'))!;
  const secMethod = model.sections.find((s) => s.title === 'Method')!;
  const secResults = model.sections.find((s) => s.title === 'Results')!;

  it('moves after a paragraph: deletes the original env and inserts the raw env at the anchor', () => {
    const target = { kind: 'paragraph' as const, anchor: anchorFromId(model, 'paragraph', intro1.id, 'after') };
    const result = run(files, model, figure, { target });
    expect(result.violations).toEqual([]);
    expect(result.patches).toHaveLength(2);
    const remove = result.patches.find((p) => p.newText === '')!;
    const insert = result.patches.find((p) => p.newText !== '')!;
    expect(remove).toMatchObject({ file: 'main.tex', start: figure.range.start, objectId: figure.id });
    expect(remove.originalText).toBe(original.slice(figure.range.start, remove.end));
    expect(remove.originalText.startsWith('\\begin{figure}[ht]')).toBe(true);
    expect(remove.originalText.endsWith('\\end{figure}\n\n')).toBe(true);
    expect(insert.originalText).toBe('');
    expect(insert.start).toBe(intro1.range.end);
    expect(insert.newText).toContain(figure.raw);
    expect(insert.start).toBeLessThan(figure.range.start);
    expect(insert.reason).toContain('insert figure');
    expect(result.intentSummary.targetLabel).toContain('after paragraph');
    expect(result.intentSummary.anchorLabel).toContain('Introduction paragraph 1');
    expect(result.summary).toContain('Move figure fig:single');

    // Original location no longer holds the figure; anchor now precedes the float.
    const patched = result.patched[0].content;
    expect(patched).toContain('Introduction paragraph 1: visual layout verification needs real typeset text so the PDF mapper can distinguish body prose from floats and captions. The quick brown fox jumps over the lazy dog while the anchor paragraph stays stable across source patches.\n\n\\begin{figure}[ht]\n\\centering');
    expect(patched.indexOf('\\begin{figure}[ht]')).toBeLessThan(patched.indexOf('Introduction paragraph 2'));
    expect(patched.indexOf('\\begin{figure}[ht]')).toBeGreaterThan(patched.indexOf('Introduction paragraph 1'));
    expect(patched.match(/\\begin\{figure\}/g)).toHaveLength(1);
    expect(patched).not.toContain('\\begin{figure}[ht]\n\\centering\n\\includegraphics[width=0.42\\linewidth]{figures/figure.png}\n\\caption{SINGLE-FIGURE-CAPTION: a raster figure used for width, caption and placement edits.}\n\\label{fig:single}\n\\end{figure}\n\n\\section{Results}');

    const cand = result.candidate.objects[0];
    expect(cand.id).toBe(figure.id);
    expect(cand.raw).toBe(figure.raw);
    const candIntro1 = result.candidate.paragraphs.find((p) => p.preview.startsWith('Introduction paragraph 1'))!;
    const candIntro2 = result.candidate.paragraphs.find((p) => p.preview.startsWith('Introduction paragraph 2'))!;
    expect(cand.range.startLine).toBeGreaterThan(candIntro1.range.startLine);
    expect(cand.range.startLine).toBeLessThan(candIntro2.range.startLine);
    expect(cand.range.startLine).toBeLessThan(secMethod.range.startLine);
    expect(result.candidate.sections.map((s) => s.title)).toEqual(['Introduction', 'Method', 'Results']);
    expect(result.candidate.paragraphs).toHaveLength(9);
    expect(result.candidate.paragraphs[0].preview.startsWith('Introduction paragraph 1')).toBe(true);
    expect(result.candidate.paragraphs[1].preview.startsWith('Introduction paragraph 2')).toBe(true);
    expect(result.candidate.paragraphs[2].sectionId).toBe(result.candidate.sections[1].id);
    expect(result.candidate.labels.find((l) => l.name === 'fig:single')?.parentId).toBe(figure.id);
  });

  it('moves before a section heading, placing the float directly before the heading', () => {
    const target = { kind: 'section' as const, anchor: anchorFromId(model, 'section', secResults.id, 'before') };
    const result = run(files, model, figure, { target });
    expect(result.violations).toEqual([]);
    expect(result.patches).toHaveLength(2);
    const patched = result.patched[0].content;
    expect(patched).toContain('\\end{figure}\n\n\\section{Results}');
    const figurePos = patched.indexOf('\\begin{figure}[ht]');
    const resultsPos = patched.indexOf('\\section{Results}');
    const methodPos = patched.indexOf('\\section{Method}');
    expect(figurePos).toBeGreaterThan(methodPos);
    expect(figurePos).toBeLessThan(resultsPos);
    expect(patched.match(/\\begin\{figure\}/g)).toHaveLength(1);
    expect(result.intentSummary.targetLabel).toBe('before section "Results"');
    const cand = result.candidate.objects[0];
    expect(cand.range.startLine).toBeLessThan(result.candidate.sections.find((s) => s.title === 'Results')!.range.startLine);
    expect(cand.range.startLine).toBeGreaterThan(result.candidate.sections.find((s) => s.title === 'Method')!.range.startLine);
    expect(result.candidate.paragraphs).toHaveLength(9);
  });

  it('moves after a section heading but keeps immediately attached \\label with the heading', () => {
    const target = { kind: 'section' as const, anchor: anchorFromId(model, 'section', secMethod.id, 'after') };
    const label = model.labels.find((l) => l.name === 'sec:method')!;
    expect(label.parentId).toBe(secMethod.id);
    const result = run(files, model, figure, { target });
    expect(result.violations).toEqual([]);
    const patched = result.patched[0].content;
    // Insertion must come AFTER \label{sec:method}, not between the heading and its label.
    expect(patched).toContain('\\section{Method}\n\\label{sec:method}\n\n\\begin{figure}[ht]');
    expect(patched.indexOf('\\label{sec:method}')).toBeLessThan(patched.indexOf('\\begin{figure}[ht]'));
    expect(patched.match(/\\begin\{figure\}/g)).toHaveLength(1);
    const candLabels = result.candidate.labels;
    const candSecMethod = result.candidate.sections.find((s) => s.title === 'Method')!;
    expect(candLabels.find((l) => l.name === 'sec:method')?.parentId).toBe(candSecMethod.id);
    expect(result.candidate.objects[0].range.startLine).toBeGreaterThan(candSecMethod.range.startLine);
    // The paragraph text still belongs to Method.
    const methodPara = result.candidate.paragraphs.find((p) => p.preview.startsWith('Method paragraph 1'))!;
    expect(methodPara.sectionId).toBe(candSecMethod.id);
  });

  it('combines a move with all property edits (env, placement, width, caption, centering)', () => {
    const target = { kind: 'section' as const, anchor: anchorFromId(model, 'section', secResults.id, 'before') };
    const result = run(files, model, figure, {
      target,
      layout: 'double',
      placement: 't',
      widthExpression: '0.6\\linewidth',
      caption: 'MOVED-CAPTION: edited while moving.',
      centering: false,
    });
    expect(result.violations).toEqual([]);
    expect(result.patches).toHaveLength(2);
    const remove = result.patches.find((p) => p.newText === '')!;
    const insert = result.patches.find((p) => p.newText !== '')!;
    expect(remove.originalText).toBe(original.slice(figure.range.start, remove.end));
    expect(insert.newText).toContain('\\begin{figure*}[t]\n\\includegraphics[width=0.6\\linewidth]');
    expect(insert.newText).toContain('\\caption{MOVED-CAPTION: edited while moving.}');
    expect(insert.newText).not.toContain('\\centering');
    expect(insert.newText.trimEnd().endsWith('\\end{figure*}')).toBe(true);
    const patched = result.patched[0].content;
    expect(patched).toContain('\\end{figure*}\n\n\\section{Results}');
    expect(patched.match(/\\begin\{figure\*?\}/g)).toHaveLength(1);
    const cand = result.candidate.objects[0];
    expect(cand).toMatchObject({
      id: figure.id,
      envName: 'figure*',
      columns: 'double',
      placement: 't',
      centering: false,
      widthExpression: { value: '0.6\\linewidth' },
      caption: { text: 'MOVED-CAPTION: edited while moving.', plain: 'MOVED-CAPTION: edited while moving.' },
      label: { name: 'fig:single' },
      confidence: 'high',
    });
    expect(result.candidate.objects).toHaveLength(1);
    expect(result.candidate.warnings).toEqual([]);
    expect(result.candidate.sections.map((s) => s.title)).toEqual(['Introduction', 'Method', 'Results']);
    expect(result.candidate.paragraphs).toHaveLength(9);
  });

  it('supports page-top and page-bottom targets using client-supplied anchors and placement', () => {
    const topTarget = {
      kind: 'page-top' as const,
      page: 1,
      anchor: anchorFromId(model, 'paragraph', intro1.id, 'before'),
    };
    const top = run(files, model, figure, { target: topTarget, placement: 't' });
    expect(top.violations).toEqual([]);
    expect(top.patches).toHaveLength(2); // delete + insert (property edits are folded into the inserted raw text)
    const topInsert = top.patches.find((p) => p.newText !== '')!;
    expect(topInsert.newText).toContain('\\begin{figure}[t]\n\\centering');
    const topPatched = top.patched[0].content;
    expect(topPatched).toContain('\\section{Introduction}\n\\label{sec:intro}\n\n\\begin{figure}[t]\n\\centering');
    expect(topPatched.indexOf('\\begin{figure}[t]')).toBeLessThan(topPatched.indexOf('Introduction paragraph 1'));
    expect(top.intentSummary.targetLabel).toBe('to the top of page 1');
    expect(top.intentSummary.anchorLabel).toContain('Introduction paragraph 1');
    const topCand = top.candidate.objects[0];
    expect(topCand).toMatchObject({ placement: 't', envName: 'figure' });
    expect(topCand.range.startLine).toBeLessThan(top.candidate.paragraphs[0].range.startLine);
    const introSec = top.candidate.sections[0];
    expect(topCand.range.startLine).toBeGreaterThan(introSec.range.startLine);
    expect(top.candidate.labels.find((l) => l.name === 'sec:intro')?.parentId).toBe(introSec.id);

    const bottomTarget = {
      kind: 'page-bottom' as const,
      page: 2,
      anchor: anchorFromId(model, 'paragraph', afterFig2.id, 'after'),
    };
    const bottom = run(files, model, figure, { target: bottomTarget, placement: 'b' });
    expect(bottom.violations).toEqual([]);
    expect(bottom.patches).toHaveLength(2);
    const bottomPatched = bottom.patched[0].content;
    expect(bottomPatched).toContain('\\begin{figure}[b]');
    expect(bottomPatched.indexOf('After figure paragraph 2')).toBeLessThan(bottomPatched.indexOf('\\begin{figure}[b]'));
    expect(bottomPatched.indexOf('\\begin{figure}[b]')).toBeLessThan(bottomPatched.indexOf('\\section{Results}'));
    expect(bottom.candidate.objects[0]).toMatchObject({ placement: 'b' });
    expect(bottom.intentSummary.targetLabel).toBe('to the bottom of page 2');

    // Under the restricted template, page-bottom's placement [b] is rejected.
    const restrictedFiles = loadVisual('restricted-template');
    const restrictedModel = parse(restrictedFiles, 'restricted-template');
    const restrictedFig = restrictedModel.objects.find((o) => o.id === 'fig:label:fig:restricted')!;
    const restrictedPara = restrictedModel.paragraphs.find((p) => p.preview.startsWith('After restricted figure paragraph 1'))!;
    const blocked = buildLayoutPatches({
      model: restrictedModel,
      files: restrictedFiles,
      objectId: restrictedFig.id,
      intent: makeIntent(restrictedFig, {
        target: { kind: 'page-bottom', page: 2, anchor: anchorFromId(restrictedModel, 'paragraph', restrictedPara.id, 'after') },
        placement: 'b',
      }, 'restricted-template', restrictedModel.fingerprint),
    });
    expect(blocked.patches).toEqual([]);
    expect(blocked.violations.join(' ')).toContain('Placement [b] is not allowed by template');
  });

  it('leaves the source byte-identical when a move targets the float\'s current position', () => {
    // Move before the paragraph that immediately follows the float.
    const beforeNext = run(files, model, figure, { target: { kind: 'paragraph', anchor: anchorFromId(model, 'paragraph', afterFig1.id, 'before') } });
    expect(beforeNext.violations).toEqual([]);
    expect(beforeNext.noop).toBe(false);
    expect(beforeNext.patched[0].content).toBe(original);

    // Move after the paragraph that immediately precedes the float.
    const afterPrev = run(files, model, figure, { target: { kind: 'paragraph', anchor: anchorFromId(model, 'paragraph', method2.id, 'after') } });
    expect(afterPrev.violations).toEqual([]);
    expect(afterPrev.patched[0].content).toBe(original);
  });

  it('rejects anchors that are unknown, mismatched, stale, or fall inside the float', () => {
    const unknown = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, { target: { kind: 'paragraph', anchor: { kind: 'paragraph', id: 'para:missing', file: 'main.tex', line: 1, position: 'before' } } }, 'fig-single', model.fingerprint) });
    expect(unknown.patches).toEqual([]);
    expect(unknown.violations.join(' ')).toContain('was not found in the paper model');

    const wrongKind = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, { target: { kind: 'paragraph', anchor: anchorFromId(model, 'section', secMethod.id, 'before') } }, 'fig-single', model.fingerprint) });
    expect(wrongKind.patches).toEqual([]);
    expect(wrongKind.violations.join(' ')).toContain('requires a paragraph anchor');

    const wrongKind2 = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, { target: { kind: 'section', anchor: anchorFromId(model, 'paragraph', intro1.id, 'after') } }, 'fig-single', model.fingerprint) });
    expect(wrongKind2.patches).toEqual([]);
    expect(wrongKind2.violations.join(' ')).toContain('requires a section anchor');

    const badPosition = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, { target: { kind: 'page-top', anchor: { ...anchorFromId(model, 'paragraph', intro1.id, 'before'), position: 'inside' as any } } }, 'fig-single', model.fingerprint) });
    expect(badPosition.patches).toEqual([]);
    expect(badPosition.violations.join(' ')).toContain('invalid position');

    const staleLine = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, { target: { kind: 'section', anchor: { ...anchorFromId(model, 'section', secResults.id, 'before'), line: 999 } } }, 'fig-single', model.fingerprint) });
    expect(staleLine.patches).toEqual([]);
    expect(staleLine.violations.join(' ')).toContain('does not match parsed line');

    const wrongFile = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, { target: { kind: 'section', anchor: { ...anchorFromId(model, 'section', secResults.id, 'before'), file: 'other.tex' } } }, 'fig-single', model.fingerprint) });
    expect(wrongFile.patches).toEqual([]);
    expect(wrongFile.violations.join(' ')).toContain('belongs to main.tex, not other.tex');

    // Page-edge targets without a mapped anchor degrade to placement-only
    // (never a guessed move): a warning is emitted and only [t]/[b] changes.
    const anchorlessEdge = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, { target: { kind: 'page-top', page: 1 } }, 'fig-single', model.fingerprint) });
    expect(anchorlessEdge.violations).toEqual([]);
    expect(anchorlessEdge.warnings.join(' ')).toContain('No source anchor was supplied');
    expect(anchorlessEdge.patches.length).toBeGreaterThan(0);
    expect(anchorlessEdge.patches.every((patch) => /\[t\]|placement/i.test(patch.newText + ' ' + patch.reason))).toBe(true);
    expect(anchorlessEdge.patches.some((patch) => patch.newText.includes('[t]'))).toBe(true);
    // A paragraph/section target still requires an explicit anchor.
    const anchorlessParagraph = buildLayoutPatches({ model, files, objectId: figure.id, intent: makeIntent(figure, { target: { kind: 'paragraph', page: 1 } }, 'fig-single', model.fingerprint) });
    expect(anchorlessParagraph.patches).toEqual([]);
    expect(anchorlessParagraph.violations.join(' ')).toContain('requires target.anchor');

    // A page-top target accepts either a paragraph or a section anchor (client supplies the page anchor).
    const pageTopSection = run(files, model, figure, { target: { kind: 'page-top', page: 1, anchor: anchorFromId(model, 'section', secMethod.id, 'before') } });
    expect(pageTopSection.violations).toEqual([]);
    const candMethod = pageTopSection.candidate.sections.find((s) => s.title === 'Method')!;
    expect(pageTopSection.candidate.objects[0].range.startLine).toBeLessThan(candMethod.range.startLine);

    // Synthetic anchor range placed inside the float: valid line/source, but offset falls inside the object range.
    const graphicsLineStart = original.indexOf('\\includegraphics[width=0.42\\linewidth]');
    const graphicsLineEnd = original.indexOf('\n', graphicsLineStart);
    const line = original.slice(0, graphicsLineStart).split('\n').length;
    const fakePara = {
      id: 'para:inside-float',
      type: 'paragraph' as const,
      projectId: model.projectId,
      file: 'main.tex',
      range: { file: 'main.tex', start: graphicsLineStart, end: graphicsLineEnd, startLine: line, startColumn: 1, endLine: line, endColumn: graphicsLineEnd - graphicsLineStart + 1 },
      sourceVersion: model.fingerprint,
      startLine: line,
      endLine: line,
      preview: 'fake',
      confidence: 'high' as const,
    };
    const fakeModel: PaperDocumentModel = { ...model, paragraphs: [...model.paragraphs, fakePara] };
    const insideBefore = buildLayoutPatches({ model: fakeModel, files, objectId: figure.id, intent: makeIntent(figure, { target: { kind: 'paragraph', anchor: { kind: 'paragraph', id: fakePara.id, file: 'main.tex', line, position: 'before' } } }, 'fig-single', model.fingerprint) });
    expect(insideBefore.patches).toEqual([]);
    expect(insideBefore.violations.join(' ')).toContain('falls inside the selected float');
    const insideAfter = buildLayoutPatches({ model: fakeModel, files, objectId: figure.id, intent: makeIntent(figure, { target: { kind: 'paragraph', anchor: { kind: 'paragraph', id: fakePara.id, file: 'main.tex', line, position: 'after' } } }, 'fig-single', model.fingerprint) });
    expect(insideAfter.patches).toEqual([]);
    expect(insideAfter.violations.join(' ')).toContain('falls inside the selected float');
  });

  it('detects a stale anchor when the anchor source was edited after parsing', () => {
    // Edit the Results heading (after the float, so the float range still matches) while keeping the model unchanged.
    const edited = [{ path: 'main.tex', content: original.replace('\\section{Results}', '\\section{Results Renamed}') }];
    const result = buildLayoutPatches({ model, files: edited, objectId: figure.id, intent: makeIntent(figure, { target: { kind: 'section', anchor: anchorFromId(model, 'section', secResults.id, 'before') } }, 'fig-single', model.fingerprint) });
    expect(result.patches).toEqual([]);
    expect(result.violations.join(' ')).toContain('Stale anchor');
  });
});

/* ========================================================================== */
/* Cross-file moves                                                           */
/* ========================================================================== */

describe('buildLayoutPatches — cross-file moves', () => {
  const files = loadMultifile();
  const model = parse(files, 'multifile', 'fp-mf');
  const table = model.objects[0];
  const introPara = model.paragraphs[0];
  const conclusion = model.sections.find((s) => s.title === 'Conclusion')!;

  it('moves a float from an included file into main.tex with patches on both files', () => {
    const result = run(files, model, table, { target: { kind: 'paragraph', anchor: anchorFromId(model, 'paragraph', introPara.id, 'after') } }, 'multifile');
    expect(result.violations).toEqual([]);
    expect(result.patches).toHaveLength(2);
    const remove = result.patches.find((p) => p.file === 'sections/results.tex')!;
    const insert = result.patches.find((p) => p.file === 'main.tex')!;
    expect(remove.newText).toBe('');
    expect(remove.originalText.startsWith('\\begin{table}[ht]')).toBe(true);
    // The table is immediately followed by a paragraph line in results.tex, so only one newline is consumed.
    expect(remove.originalText.endsWith('\\end{table}\n')).toBe(true);
    expect(insert.originalText).toBe('');
    expect(insert.newText).toContain(table.raw);
    expect(insert.newText.startsWith('\n\n\\begin{table}[ht]')).toBe(true);
    expect(insert.start).toBe(introPara.range.end);

    // Only main.tex and sections/results.tex changed; sections/method.tex is untouched.
    const patchedMain = result.patched.find((f) => f.path === 'main.tex')!.content;
    const patchedMethod = result.patched.find((f) => f.path === 'sections/method.tex')!.content;
    const patchedResults = result.patched.find((f) => f.path === 'sections/results.tex')!.content;
    expect(patchedMethod).toBe(files[1].content);
    expect(patchedResults).not.toContain('\\begin{table}');
    expect(patchedResults).not.toContain('A small table included');
    expect(patchedResults).toContain('\\section{Results}');
    expect(patchedMain).toContain('\\begin{table}[ht]');
    expect(patchedMain.indexOf('\\begin{table}[ht]')).toBeGreaterThan(patchedMain.indexOf('MAININTROMARKER'));
    expect(patchedMain.indexOf('\\begin{table}[ht]')).toBeLessThan(patchedMain.indexOf('\\input{sections/method}'));
    expect(patchedMain.match(/\\begin\{table\}/g)).toHaveLength(1);

    // Reparse: the same deterministic object id now lives in main.tex, still before the includes/sections order.
    const cand = result.candidate;
    expect(cand.warnings).toEqual([]);
    expect(cand.objects).toHaveLength(1);
    const moved = cand.objects[0];
    expect(moved).toMatchObject({
      id: 'tab:label:tab:results',
      file: 'main.tex',
      envName: 'table',
      placement: 'ht',
      centering: true,
      caption: { plain: 'A small table included from a subdirectory.' },
      label: { name: 'tab:results' },
    });
    expect(moved.tabular).toMatchObject({ colSpec: 'lc', rowCount: 2, cellCount: 4, complex: false });
    expect(cand.objects[0].raw).toBe(table.raw);
    expect(cand.sections.map((s) => ({ title: s.title, file: s.file }))).toEqual([
      { title: 'Introduction', file: 'main.tex' },
      { title: 'Method', file: 'sections/method.tex' },
      { title: 'Results', file: 'sections/results.tex' },
      { title: 'Conclusion', file: 'main.tex' },
    ]);
    expect(cand.includes.map((e) => ({ target: e.target, resolved: e.resolved, from: e.from }))).toEqual([
      { target: 'sections/method', resolved: 'sections/method.tex', from: 'main.tex' },
      { target: 'sections/results', resolved: 'sections/results.tex', from: 'main.tex' },
    ]);
    expect(cand.labels.find((l) => l.name === 'tab:results')?.parentId).toBe('tab:label:tab:results');
    expect(cand.labels.find((l) => l.name === 'eq:sum')?.parentId).toBe(cand.equations[0].id);
    // Paragraphs: results marker and closing sentence merge (the float that split them moved away).
    expect(cand.paragraphs.map((p) => p.file)).toEqual(['main.tex', 'sections/method.tex', 'sections/method.tex', 'sections/results.tex', 'main.tex']);
    expect(cand.paragraphs[4].preview.startsWith('MAINCONCLUSIONMARKER')).toBe(true);
  });

  it('combines a cross-file move with env, caption and centering edits', () => {
    const result = run(files, model, table, {
      target: { kind: 'section', anchor: anchorFromId(model, 'section', conclusion.id, 'before') },
      layout: 'single',
      placement: 'ht',
      caption: 'MOVED-TABLE-CAPTION: cross-file caption edit.',
      centering: false,
    }, 'multifile');
    expect(result.violations).toEqual([]);
    expect(result.patches).toHaveLength(2);
    const insert = result.patches.find((p) => p.file === 'main.tex')!;
    expect(insert.newText).toContain('\\begin{table}[ht]\n\\begin{tabular}{lc}');
    expect(insert.newText).toContain('\\caption{MOVED-TABLE-CAPTION: cross-file caption edit.}');
    expect(insert.newText).not.toContain('\\centering');
    expect(insert.newText.trimEnd().endsWith('\\end{table}')).toBe(true);
    const patchedMain = result.patched.find((f) => f.path === 'main.tex')!.content;
    expect(patchedMain).toContain('\\end{table}\n\n\\section{Conclusion}');
    expect(patchedMain.indexOf('\\begin{table}[ht]')).toBeGreaterThan(patchedMain.indexOf('\\include{sections/results}'));
    expect(patchedMain.indexOf('\\begin{table}[ht]')).toBeLessThan(patchedMain.indexOf('\\section{Conclusion}'));
    const cand = result.candidate.objects[0];
    expect(cand).toMatchObject({
      id: 'tab:label:tab:results',
      file: 'main.tex',
      envName: 'table',
      placement: 'ht',
      centering: false,
      caption: { text: 'MOVED-TABLE-CAPTION: cross-file caption edit.', plain: 'MOVED-TABLE-CAPTION: cross-file caption edit.' },
      label: { name: 'tab:results' },
      confidence: 'high',
    });
    expect(cand.raw.startsWith('\\begin{table}[ht]\n\\begin{tabular}{lc}')).toBe(true);
    expect(result.candidate.warnings).toEqual([]);
    expect(result.candidate.sections.map((s) => s.title)).toEqual(['Introduction', 'Method', 'Results', 'Conclusion']);
  });

  it('moves a figure across files while applying a width edit and env switch in the inserted raw text', () => {
    const twoFiles = [
      {
        path: 'main.tex',
        content: ['\\documentclass{article}', '\\usepackage{graphicx}', '\\begin{document}', '\\section{Main}', '\\label{sec:main}', 'Main paragraph.', '', '\\input{chap}', '\\section{End}', 'End paragraph.', '\\end{document}', ''].join('\n'),
      },
      {
        path: 'chap.tex',
        content: ['\\section{Chapter}', '\\label{sec:chap}', 'Chapter text.', '', '\\begin{figure}[ht]', '\\centering', '\\includegraphics[width=0.4\\linewidth]{fig.png}', '\\caption{Chapter figure.}', '\\label{fig:chap}', '\\end{figure}', ''].join('\n'),
      },
    ];
    const twoModel = parse(twoFiles, 'twofiles', 'fp-two');
    expect(twoModel.objects).toHaveLength(1);
    const fig = twoModel.objects[0];
    expect(fig).toMatchObject({ id: 'fig:label:fig:chap', file: 'chap.tex', envName: 'figure', columns: 'single' });
    const mainEnd = twoModel.sections.find((s) => s.title === 'End')!;
    const result = run(twoFiles, twoModel, fig, {
      target: { kind: 'section', anchor: anchorFromId(twoModel, 'section', mainEnd.id, 'before') },
      layout: 'double',
      widthExpression: '0.9\\linewidth',
      caption: 'MOVED-FIGURE: now full width.',
    }, 'twofiles');
    expect(result.violations).toEqual([]);
    expect(result.patches).toHaveLength(2);
    const remove = result.patches.find((p) => p.file === 'chap.tex')!;
    const insert = result.patches.find((p) => p.file === 'main.tex')!;
    expect(remove.originalText).toContain('\\begin{figure}[ht]');
    expect(insert.newText).toContain('\\begin{figure*}[ht]\n\\centering\n\\includegraphics[width=0.9\\linewidth]{fig.png}');
    expect(insert.newText).toContain('\\caption{MOVED-FIGURE: now full width.}');
    expect(insert.newText.trimEnd().endsWith('\\end{figure*}')).toBe(true);
    const cand = result.candidate;
    expect(cand.objects).toHaveLength(1);
    expect(cand.objects[0]).toMatchObject({
      id: 'fig:label:fig:chap',
      file: 'main.tex',
      envName: 'figure*',
      columns: 'double',
      placement: 'ht',
      centering: true,
      widthExpression: { value: '0.9\\linewidth' },
      caption: { text: 'MOVED-FIGURE: now full width.' },
      label: { name: 'fig:chap' },
      confidence: 'high',
    });
    expect(cand.sections.map((s) => ({ title: s.title, file: s.file }))).toEqual([
      { title: 'Main', file: 'main.tex' },
      { title: 'Chapter', file: 'chap.tex' },
      { title: 'End', file: 'main.tex' },
    ]);
    expect(cand.includes).toEqual([{ from: 'main.tex', target: 'chap', resolved: 'chap.tex', line: 8 }]);
    expect(result.patched.find((f) => f.path === 'chap.tex')!.content).not.toContain('\\begin{figure}');
    expect(result.patched.find((f) => f.path === 'chap.tex')!.content).toContain('Chapter text.');
  });
});

/* ========================================================================== */
/* Smart Table markers and summary helpers                                    */
/* ========================================================================== */

describe('buildLayoutPatches — Smart Table marker awareness and summaries', () => {
  it('warns when moving a float that sits between EasyTex table markers and never edits the markers', () => {
    const files = loadGeoAnchor();
    const model = parse(files, 'proj-geoanchor');
    const table = model.objects.find((o) => o.id === 'tab:label:tab:main-results')!;
    const conclusion = model.sections.find((s) => s.title === 'Conclusion')!;
    const result = run(files, model, table, { target: { kind: 'section', anchor: anchorFromId(model, 'section', conclusion.id, 'before') } }, 'proj-geoanchor');
    expect(result.violations).toEqual([]);
    expect(result.patches).toHaveLength(2);
    expect(result.warnings.some((w) => w.includes('Smart Table markers'))).toBe(true);
    const patched = result.patched[0].content;
    // Marker comments stay in place (never modified); the table env moved out of the marker block.
    expect(patched).toContain('% >>> EasyTex table:main-results');
    expect(patched).toContain('% <<< EasyTex table:main-results');
    expect(patched.indexOf('% >>> EasyTex table:main-results')).toBeLessThan(patched.indexOf('% <<< EasyTex table:main-results'));
    expect(patched.match(/\\begin\{table\*\}/g)).toHaveLength(1);
    const markerBlock = patched.slice(patched.indexOf('% >>> EasyTex table'), patched.indexOf('% <<< EasyTex table'));
    expect(markerBlock).not.toContain('\\begin{table*}');
    expect(patched).toContain('\\end{table*}\n\n\\section{Conclusion}');
    expect(result.candidate.objects).toHaveLength(3);
    const candTable = result.candidate.objects.find((o) => o.id === table.id)!;
    expect(candTable.label?.name).toBe('tab:main-results');
    expect(candTable.caption?.plain).toContain('Zero-shot semantic segmentation');
    expect(candTable.tabular).toMatchObject({ colSpec: 'lcccc', rowCount: 6, cellCount: 30, complex: false });
    expect(result.candidate.sections).toHaveLength(18);
    expect(result.candidate.paragraphs).toHaveLength(25);

    // Property-only edits on the marked table do not emit the marker warning and keep markers untouched.
    const captionEdit = run(files, model, table, { caption: 'Zero-shot segmentation results (caption updated).' }, 'proj-geoanchor');
    expect(captionEdit.violations).toEqual([]);
    expect(captionEdit.patches).toHaveLength(1);
    expect(captionEdit.warnings).toEqual([]);
    expect(captionEdit.patched[0].content).toContain('\\caption{Zero-shot segmentation results (caption updated).}');
    expect(captionEdit.patched[0].content).toContain('% >>> EasyTex table:main-results');
    expect(captionEdit.patched[0].content).toContain('% <<< EasyTex table:main-results');
  });

  it('summarizes keep, move, placement, width and layout intents for the UI', () => {
    const files = loadVisual('fig-single');
    const model = parse(files, 'fig-single');
    const figure = model.objects[0];
    const intro1 = model.paragraphs.find((p) => p.preview.startsWith('Introduction paragraph 1'))!;
    const secMethod = model.sections.find((s) => s.title === 'Method')!;

    const keep = summarizeIntent(makeIntent(figure, { placement: 't', widthExpression: '0.5\\linewidth', centering: false, layout: 'double' }, 'fig-single', model.fingerprint), figure);
    expect(keep.title).toBe('Update figure fig:single');
    expect(keep.placement).toBe('t');
    expect(keep.layout).toBe('double');
    expect(keep.widthLabel).toBe('width=0.5\\linewidth');
    expect(keep.detail).toContain('columns: single → double');
    expect(keep.detail).toContain('placement: [ht] → [t]');
    expect(keep.detail).toContain('width: 0.42\\linewidth → 0.5\\linewidth');
    expect(keep.detail).toContain('centering removed');
    expect(keep.targetLabel).toBe('in place');
    expect(keep.anchorLabel).toBeUndefined();

    const move = summarizeIntent(makeIntent(figure, {
      target: { kind: 'paragraph', anchor: anchorFromId(model, 'paragraph', intro1.id, 'after') },
      placement: '',
      layout: 'preserve',
    }, 'fig-single', model.fingerprint), figure, (anchor) => (anchor.id === intro1.id ? 'Introduction paragraph 1' : undefined));
    expect(move.title).toBe('Move figure fig:single after paragraph "Introduction paragraph 1"');
    expect(move.targetLabel).toBe('after paragraph "Introduction paragraph 1"');
    expect(move.anchorLabel).toBe('Introduction paragraph 1');
    expect(move.placement).toBe('remove');
    expect(move.layout).toBe('single');
    expect(move.detail).toContain('placement: [ht] → none');
    expect(move.widthLabel).toBe('width=0.42\\linewidth');

    const bareMove = summarizeIntent(makeIntent(figure, { target: { kind: 'section', anchor: anchorFromId(model, 'section', secMethod.id, 'before') } }, 'fig-single', model.fingerprint), figure);
    const bareMoveNamed = summarizeIntent(makeIntent(figure, { target: { kind: 'section', anchor: anchorFromId(model, 'section', secMethod.id, 'before') } }, 'fig-single', model.fingerprint), figure, (a) => (a.id === secMethod.id ? 'Method' : undefined));
    expect(bareMove.title).toBe('Move figure fig:single before section "' + secMethod.id + '"');
    expect(bareMove.detail).toBe('Only the float position changes; no property edits are needed.');
    expect(bareMoveNamed.title).toBe('Move figure fig:single before section "Method"');

    const noop = summarizeIntent(makeIntent(figure, {}, 'fig-single', model.fingerprint), figure);
    expect(noop.detail).toBe('No effective changes; source already matches the requested layout.');
    expect(noop.placement).toBe('preserve');

    const page = summarizeIntent(makeIntent(figure, { target: { kind: 'page-top', page: 2, anchor: anchorFromId(model, 'paragraph', intro1.id, 'before') } }, 'fig-single', model.fingerprint), figure);
    expect(page.title).toBe('Move figure fig:single to the top of page 2');
    expect(page.targetLabel).toBe('to the top of page 2');
    expect(page.anchorLabel).toBe(intro1.id);
  });
});
