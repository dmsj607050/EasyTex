import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  computeSourceVersion,
  defaultTemplateProfile,
  parsePaperDocument,
  parseTemplateProfile,
  parseTemplateProfileWithWarnings,
  plainLatexToText,
  TEMPLATE_FILE_NAME,
} from './paperObjects';
import { DEFAULT_ALLOWED_PLACEMENTS, DEFAULT_TEMPLATE_NOTES } from './templateProfile';
import type { PaperDocumentModel, ParsedFloatObject, TemplateProfile } from './visualContracts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

function readAt(...parts: string[]): string {
  return readFileSync(resolve(repoRoot, ...parts), 'utf8');
}

/** Load a fixture directory (only tex/md text files, recursively) as project files. */
function loadDir(relDir: string, baseParts: string[] = ['tests', 'fixtures', 'latex']): { path: string; content: string }[] {
  const root = resolve(repoRoot, ...baseParts, relDir);
  const out: { path: string; content: string }[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const full = resolve(dir, name);
      const rel = prefix ? prefix + '/' + name : name;
      if (statSync(full).isDirectory()) walk(full, rel);
      else if (/\.(tex|md)$/i.test(name)) out.push({ path: rel, content: readFileSync(full, 'utf8') });
    }
  };
  walk(root, '');
  return out;
}

function loadVisual(name: string): { path: string; content: string }[] {
  return loadDir(name, ['tests', 'fixtures', 'latex', 'visual']);
}

function parse(
  files: { path: string; content: string }[],
  projectId = 'proj-test',
  mainFile = 'main.tex',
  fingerprint = 'fp-test',
): PaperDocumentModel {
  return parsePaperDocument({ projectId, mainFile, fingerprint, files });
}

function sourceOf(files: { path: string; content: string }[], path: string): string {
  const file = files.find((entry) => entry.path === path);
  if (!file) throw new Error('missing fixture file ' + path);
  return file.content;
}

function stripTimestamp(model: PaperDocumentModel): Omit<PaperDocumentModel, 'parsedAt'> {
  const { parsedAt: _parsedAt, ...rest } = model;
  return rest;
}

/** Inline document helper: wraps a body in a real article preamble/document environment. */
function makeDoc(body: string, options: { preamble?: string; main?: string } = {}): { path: string; content: string }[] {
  const preamble = options.preamble ?? '\\usepackage{graphicx}\n\\usepackage{booktabs}\n\\usepackage{amsmath}';
  const main = options.main ?? 'main.tex';
  return [
    {
      path: main,
      content: [
        '\\documentclass{article}',
        preamble,
        '\\begin{document}',
        body,
        '\\end{document}',
        '',
      ].join('\n'),
    },
  ];
}

/* ========================================================================== */
/* GeoAnchor seed manuscript                                                  */
/* ========================================================================== */

describe('parsePaperDocument — GeoAnchor manuscript', () => {
  const content = readAt('shared', '__fixtures__', 'geoanchor-main.tex');
  const files = [{ path: 'main.tex', content }];
  const model = parse(files, 'proj-geoanchor', 'main.tex', 'fp-geo');

  it('parses the document root, file metadata and template without warnings', () => {
    expect(model.projectId).toBe('proj-geoanchor');
    expect(model.mainFile).toBe('main.tex');
    expect(model.fingerprint).toBe('fp-geo');
    expect(model.warnings).toEqual([]);
    expect(model.includes).toEqual([]);
    expect(model.files).toEqual([
      { path: 'main.tex', version: computeSourceVersion(content), bytes: Buffer.byteLength(content, 'utf8') },
    ]);
    expect(model.template.source).toBe('default');
    expect(model.template.name).toBe('Default LaTeX article (safe defaults)');
    expect(() => new Date(model.parsedAt).toISOString()).not.toThrow();
  });

  it('finds the three floats with deterministic label-based ids and full metadata', () => {
    expect(model.objects.map((o) => o.id)).toEqual([
      'fig:label:fig:overview',
      'tab:label:tab:main-results',
      'fig:label:fig:qualitative',
    ]);
    const [overview, table, qualitative] = model.objects;
    expect(overview).toMatchObject({
      type: 'figure',
      envName: 'figure*',
      environment: 'figure*',
      columns: 'double',
      placement: 't',
      placementRaw: '[t]',
      centering: true,
      ordinal: 1,
      confidence: 'high',
      warnings: [],
      capabilities: ['move', 'placement', 'columns', 'width', 'caption', 'centering'],
      sourceVersion: 'fp-geo',
    });
    expect(overview.label?.name).toBe('fig:overview');
    expect(overview.label?.parentId).toBe('fig:label:fig:overview');
    expect(overview.caption?.id).toBe('caption:fig:label:fig:overview');
    expect(overview.caption?.parentId).toBe('fig:label:fig:overview');
    expect(overview.caption?.plain).toContain('Overview of GeoAnchor.');
    expect(overview.caption?.plain).toContain('open-vocabulary masks without mask annotations.');
    expect(overview.image?.path).toBe('figures/architecture.pdf');
    expect(overview.widthExpression?.raw).toBe('width=0.92\\linewidth');
    expect(overview.widthExpression?.value).toBe('0.92\\linewidth');
    expect(overview.range.startLine).toBe(85);
    expect(overview.range.endLine).toBe(90);
    expect(overview.raw).toBe(content.slice(overview.range.start, overview.range.end));
    expect(overview.raw.startsWith('\\begin{figure*}[t]')).toBe(true);
    expect(overview.raw.endsWith('\\end{figure*}')).toBe(true);
    expect(overview.placementRange && content.slice(overview.placementRange.start, overview.placementRange.end)).toBe('[t]');
    expect(overview.centeringRange && content.slice(overview.centeringRange.start, overview.centeringRange.end)).toBe('\\centering');
    expect(overview.widthExpression && content.slice(overview.widthExpression.range.start, overview.widthExpression.range.end)).toBe('width=0.92\\linewidth');

    expect(table).toMatchObject({
      type: 'table',
      envName: 'table*',
      columns: 'double',
      placement: 't',
      centering: true,
      ordinal: 1,
      confidence: 'high',
      capabilities: ['move', 'placement', 'columns', 'caption', 'centering', 'table-data'],
    });
    expect(table.label?.name).toBe('tab:main-results');
    expect(table.image).toBeUndefined();
    expect(table.widthExpression).toBeUndefined();
    expect(table.tabular).toBeDefined();
    expect(table.tabular).toMatchObject({
      colSpec: 'lcccc',
      rowCount: 6,
      cellCount: 30,
      complex: false,
      complexReasons: [],
    });
    expect(table.tabular!.raw).toBe(content.slice(table.tabular!.envRange.start, table.tabular!.envRange.end));
    expect(table.tabular!.raw.startsWith('\\begin{tabular}{lcccc}')).toBe(true);
    expect(table.tabular!.raw.endsWith('\\end{tabular}')).toBe(true);
    expect(table.tabular!.range).toEqual(table.tabular!.envRange);
    expect(table.caption?.plain).toContain('Best results are shown in bold; second-best are underlined.');
    expect(table.caption?.plain).toContain('All numbers are simulated demo data.');
    expect(table.raw).toBe(content.slice(table.range.start, table.range.end));
    expect(table.raw.startsWith('\\begin{table*}[t]')).toBe(true);
    expect(table.raw.endsWith('\\end{table*}')).toBe(true);

    expect(qualitative).toMatchObject({
      envName: 'figure*',
      columns: 'double',
      placement: 't',
      ordinal: 2,
      confidence: 'high',
    });
    expect(qualitative.label?.name).toBe('fig:qualitative');
    expect(qualitative.image?.path).toBe('figures/qualitative.pdf');
    expect(qualitative.widthExpression?.value).toBe('0.96\\linewidth');
  });

  it('parses sections, subsection parent chains and exact title ranges', () => {
    expect(model.sections).toHaveLength(18);
    expect(model.sections.map((s) => s.ordinal)).toEqual(Array.from({ length: 18 }, (_, i) => i + 1));
    expect(model.sections.map((s) => s.title)).toEqual([
      'Introduction', 'Related Work', 'Open-Vocabulary Segmentation', 'Vision-Language Adaptation',
      'Method', 'Overview', 'Semantic Anchor Bank', 'Bidirectional Anchor-Feature Refinement', 'Training Objective',
      'Anchor-Guided Mask Decoder', 'Experiments', 'Experimental Setup', 'Main Results', 'Ablation Study',
      'Qualitative Analysis', 'Discussion', 'Conclusion', 'Acknowledgments',
    ]);
    const byTitle = (title: string) => model.sections.find((s) => s.title === title)!;
    expect(byTitle('Introduction')).toMatchObject({ level: 1, type: 'section', confidence: 'high' });
    expect(byTitle('Introduction').parentId).toBeUndefined();
    expect(byTitle('Open-Vocabulary Segmentation')).toMatchObject({ level: 2, type: 'subsection', parentId: byTitle('Related Work').id });
    expect(byTitle('Overview')).toMatchObject({ level: 2, type: 'subsection', parentId: byTitle('Method').id });
    expect(byTitle('Method')).toMatchObject({ level: 1, type: 'section' });
    expect(byTitle('Method').parentId).toBeUndefined();
    expect(byTitle('Acknowledgments').level).toBe(1);
    expect(byTitle('Acknowledgments').range.startLine).toBe(140);
    for (const section of model.sections) {
      expect(section.sourceVersion).toBe('fp-geo');
      expect(content.slice(section.range.start, section.range.end).startsWith('\\' + (section.level === 1 ? 'section' : section.level === 2 ? 'subsection' : 'subsubsection'))).toBe(true);
      expect(content.slice(section.titleRange.start, section.titleRange.end)).toBe(section.title);
      expect(section.range.startLine).toBeLessThanOrEqual(section.titleRange.startLine);
    }
  });

  it('parses body paragraphs with sections, excludes lists/floats/headings and keeps ranges exact', () => {
    expect(model.paragraphs).toHaveLength(25);
    const abstract = model.paragraphs[0];
    expect(abstract.preview.startsWith('Open-vocabulary remote sensing (RS) segmentation aims')).toBe(true);
    expect(abstract.sectionId).toBeUndefined();
    expect(abstract.startLine).toBe(18);
    expect(abstract.endLine).toBe(18);
    expect(abstract.range.startLine).toBe(abstract.startLine);
    expect(abstract.range.endLine).toBe(abstract.endLine);
    const abstractSlice = content.slice(abstract.range.start, abstract.range.end);
    expect(abstractSlice.startsWith('Open-vocabulary remote sensing (RS) segmentation aims')).toBe(true);
    expect(abstractSlice.endsWith('are simulated demo data.')).toBe(true);
    expect(abstract.preview.endsWith('…')).toBe(true);
    expect(abstract.preview.length).toBe(160);

    const keywords = model.paragraphs[1];
    expect(keywords.preview).toBe('Keywords: open-vocabulary segmentation; remote sensing; vision-language models; semantic anchors.');
    expect(keywords.sectionId).toBeUndefined();
    expect(keywords.range.startLine).toBe(21);

    const intro = model.sections.find((s) => s.title === 'Introduction')!;
    const introParas = model.paragraphs.filter((p) => p.sectionId === intro.id);
    expect(introParas).toHaveLength(6);
    expect(introParas[0].preview.startsWith('Remote sensing imagery underpins')).toBe(true);
    expect(introParas[4].preview).toBe('Our contributions are summarized as follows:');
    expect(introParas[5].preview.startsWith('The remainder of this paper is organized as follows.')).toBe(true);
    // itemize contents are excluded from paragraphs.
    expect(model.paragraphs.some((p) => p.preview.startsWith('We identify the semantic mismatch'))).toBe(false);
    expect(model.paragraphs.some((p) => p.preview.startsWith('We propose a bidirectional'))).toBe(false);
    // captions and section headings are not paragraphs.
    expect(model.paragraphs.some((p) => p.preview.startsWith('Overview of GeoAnchor.'))).toBe(false);
    expect(model.paragraphs.some((p) => p.preview === 'Introduction')).toBe(false);
    // equation envs split paragraphs around them.
    const method = model.sections.find((s) => s.title === 'Method')!;
    const methodParas = model.paragraphs.filter((p) => p.sectionId === method.id);
    // Method has no prose before its first subsection heading.
    expect(methodParas).toHaveLength(0);
    const overview = model.sections.find((s) => s.title === 'Overview')!;
    expect(model.paragraphs.filter((p) => p.sectionId === overview.id)).toHaveLength(1);
    expect(model.paragraphs.some((p) => p.preview.startsWith('where $W_q$'))).toBe(false);
    expect(model.paragraphs.some((p) => p.preview.startsWith('where Wq, Wk, and Wv are shared projection matrices.'))).toBe(true);
    expect(model.paragraphs.some((p) => p.preview.startsWith('where g is a learnable gate'))).toBe(true);
    const training = model.sections.find((s) => s.title === 'Training Objective')!;
    expect(model.paragraphs.some((p) => p.sectionId === training.id && p.preview.startsWith('We train GeoAnchor'))).toBe(true);
    for (const paragraph of model.paragraphs) {
      expect(paragraph.sourceVersion).toBe('fp-geo');
      expect(paragraph.confidence).toBe('high');
      expect(paragraph.range.file).toBe('main.tex');
      expect(paragraph.endLine).toBeGreaterThanOrEqual(paragraph.startLine);
      expect(content.slice(paragraph.range.start, paragraph.range.end).trim().length).toBeGreaterThan(0);
      expect(paragraph.preview.length).toBeLessThanOrEqual(160);
    }
  });

  it('parses equations with labels and parent links', () => {
    expect(model.equations).toHaveLength(3);
    expect(model.equations.map((e) => ({ envName: e.envName, label: e.label }))).toEqual([
      { envName: 'equation', label: 'eq:anchor' },
      { envName: 'equation', label: 'eq:gate' },
      { envName: 'equation', label: 'eq:loss' },
    ]);
    for (const equation of model.equations) {
      expect(equation.raw).toBe(content.slice(equation.range.start, equation.range.end));
      expect(equation.raw.startsWith('\\begin{equation}')).toBe(true);
      expect(equation.raw.endsWith('\\end{equation}')).toBe(true);
      expect(equation.confidence).toBe('high');
      const label = model.labels.find((l) => l.name === equation.label)!;
      expect(label.parentId).toBe(equation.id);
      expect(label.range.start).toBeGreaterThan(equation.range.start);
      expect(label.range.end).toBeLessThan(equation.range.end);
    }
  });

  it('consolidates captions, labels and references with stable ids and parent ids', () => {
    expect(model.captions.map((c) => c.id)).toEqual([
      'caption:fig:label:fig:overview',
      'caption:tab:label:tab:main-results',
      'caption:fig:label:fig:qualitative',
    ]);
    for (const caption of model.captions) {
      expect(caption.raw).toBe(content.slice(caption.range.start, caption.range.end));
      expect(caption.raw.startsWith('\\caption{')).toBe(true);
      expect(caption.text).toBe(caption.raw.slice('\\caption{'.length, -1));
      expect(caption.plain.length).toBeGreaterThan(20);
      expect(caption.parentId).toBeTruthy();
    }
    expect(model.labels).toHaveLength(11);
    expect(model.labels.map((l) => l.name)).toEqual([
      'sec:intro', 'sec:related', 'sec:method', 'eq:anchor', 'eq:gate', 'eq:loss',
      'fig:overview', 'sec:experiments', 'tab:main-results', 'fig:qualitative', 'sec:conclusion',
    ]);
    const secIntro = model.sections.find((s) => s.title === 'Introduction')!;
    const introLabel = model.labels.find((l) => l.name === 'sec:intro')!;
    expect(introLabel.parentId).toBe(secIntro.id);
    expect(introLabel.range.startLine).toBe(24);
    expect(introLabel.raw).toBe('\\label{sec:intro}');
    const figLabel = model.labels.find((l) => l.name === 'fig:overview')!;
    expect(figLabel.parentId).toBe('fig:label:fig:overview');
    const tabLabel = model.labels.find((l) => l.name === 'tab:main-results')!;
    expect(tabLabel.parentId).toBe('tab:label:tab:main-results');
    for (const label of model.labels) {
      expect(label.id).toMatch(/^label:/);
      expect(label.raw).toBe(content.slice(label.range.start, label.range.end));
      expect(label.confidence).toBe('high');
    }
    expect(new Set(model.labels.map((l) => l.id)).size).toBe(model.labels.length);

    expect(model.references).toHaveLength(17);
    const refCommands = new Set(model.references.map((r) => r.command));
    expect(refCommands).toEqual(new Set(['ref', 'cite']));
    const refs = model.references;
    const introRemainder = model.paragraphs.find((p) => p.preview.startsWith('The remainder of this paper'))!;
    const secRelatedRef = refs.find((r) => r.key === 'sec:related')!;
    expect(secRelatedRef).toMatchObject({ type: 'reference', command: 'ref', key: 'sec:related', parentId: introRemainder.id });
    expect(secRelatedRef.raw).toBe('\\ref{sec:related}');
    const cite = refs.find((r) => r.command === 'cite' && r.key === 'xu2022groupvit')!;
    expect(cite.parentId).toBeTruthy();
    expect(model.paragraphs.find((p) => p.id === cite.parentId)).toBeDefined();
    expect(cite.id).toBe('ref:cite:xu2022groupvit#1');
    for (const ref of refs) {
      expect(ref.id.startsWith('ref:' + ref.command + ':' + ref.key + '#')).toBe(true);
      expect(ref.raw).toBe(content.slice(ref.range.start, ref.range.end));
      expect(ref.confidence).toBe('high');
    }
    expect(new Set(refs.map((r) => r.id)).size).toBe(refs.length);
  });

  it('is deterministic across repeated parses (excluding parsedAt)', () => {
    const again = parse(files, 'proj-geoanchor', 'main.tex', 'fp-geo');
    expect(stripTimestamp(again)).toEqual(stripTimestamp(model));
    expect(again.objects.map((o) => o.id)).toEqual(model.objects.map((o) => o.id));
  });
});

/* ========================================================================== */
/* Existing V0.2 fixtures: twocolumn, image, multifile                        */
/* ========================================================================== */

describe('parsePaperDocument — existing V0.2 fixtures', () => {
  it('parses the twocolumn table fixture and paragraph/section assignment', () => {
    const files = [{ path: 'main.tex', content: readAt('tests', 'fixtures', 'latex', 'twocolumn', 'main.tex') }];
    const model = parse(files, 'twocolumn', 'main.tex', 'fp-two');
    expect(model.warnings).toEqual([]);
    expect(model.objects).toHaveLength(1);
    const table = model.objects[0];
    expect(table).toMatchObject({
      id: 'tab:label:tab:two-column',
      type: 'table',
      envName: 'table',
      columns: 'single',
      placement: 't',
      centering: true,
      confidence: 'high',
      capabilities: ['move', 'placement', 'columns', 'caption', 'centering', 'table-data'],
    });
    expect(table.tabular).toMatchObject({ colSpec: 'lcc', rowCount: 3, cellCount: 9, complex: false });
    expect(table.caption?.plain).toBe('A booktabs table placed inside a single column.');
    expect(table.range.startLine).toBe(12);
    expect(table.range.endLine).toBe(24);
    expect(model.sections.map((s) => s.title)).toEqual(['Left Column', 'Right Column']);
    expect(model.sections.map((s) => s.range.startLine)).toEqual([26, 40]);
    expect(model.paragraphs).toHaveLength(8);
    const left = model.sections[0];
    const right = model.sections[1];
    expect(model.paragraphs.filter((p) => p.sectionId === left.id)).toHaveLength(6);
    expect(model.paragraphs.filter((p) => p.sectionId === right.id)).toHaveLength(2);
    const ref = model.references.find((r) => r.key === 'tab:two-column')!;
    expect(ref.command).toBe('ref');
    expect(model.paragraphs.find((p) => p.id === ref.parentId)).toBeDefined();
    const label = model.labels.find((l) => l.name === 'sec:left')!;
    expect(label.parentId).toBe(left.id);
  });

  it('parses the image fixture with two labeled figures', () => {
    const files = [{ path: 'main.tex', content: readAt('tests', 'fixtures', 'latex', 'image', 'main.tex') }];
    const model = parse(files, 'image', 'main.tex', 'fp-img');
    expect(model.warnings).toEqual([]);
    expect(model.objects.map((o) => o.id)).toEqual(['fig:label:fig:png', 'fig:label:fig:pdf']);
    expect(model.objects.map((o) => o.image?.path)).toEqual(['figures/figure.png', 'figures/figure.pdf']);
    expect(model.objects.map((o) => o.widthExpression?.value)).toEqual(['0.42\\linewidth', '0.42\\linewidth']);
    expect(model.objects.every((o) => o.placement === 'ht' && o.placementRaw === '[ht]' && o.centering)).toBe(true);
    expect(model.sections.map((s) => s.title)).toEqual(['PNG and PDF figures']);
    expect(model.paragraphs.some((p) => p.preview.startsWith('The first figure is a raster PNG'))).toBe(true);
    expect(model.paragraphs.some((p) => p.preview.startsWith('The second figure is a vector PDF'))).toBe(true);
    expect(model.paragraphs.some((p) => p.preview.startsWith('Both graphics resolve'))).toBe(true);
  });

  it('recursively resolves input/include, keeps document order and section context across files', () => {
    const files = [
      { path: 'main.tex', content: readAt('tests', 'fixtures', 'latex', 'multifile', 'main.tex') },
      { path: 'sections/method.tex', content: readAt('tests', 'fixtures', 'latex', 'multifile', 'sections', 'method.tex') },
      { path: 'sections/results.tex', content: readAt('tests', 'fixtures', 'latex', 'multifile', 'sections', 'results.tex') },
    ];
    const model = parse(files, 'multifile', 'main.tex', 'fp-mf');
    expect(model.warnings).toEqual([]);
    expect(model.files.map((f) => f.path)).toEqual(['main.tex', 'sections/method.tex', 'sections/results.tex']);
    expect(model.includes).toEqual([
      { from: 'main.tex', target: 'sections/method', resolved: 'sections/method.tex', line: 16 },
      { from: 'main.tex', target: 'sections/results', resolved: 'sections/results.tex', line: 18 },
    ]);
    expect(model.sections.map((s) => ({ title: s.title, file: s.file, ordinal: s.ordinal }))).toEqual([
      { title: 'Introduction', file: 'main.tex', ordinal: 1 },
      { title: 'Method', file: 'sections/method.tex', ordinal: 2 },
      { title: 'Results', file: 'sections/results.tex', ordinal: 3 },
      { title: 'Conclusion', file: 'main.tex', ordinal: 4 },
    ]);
    expect(model.sections.every((s) => s.parentId === undefined)).toBe(true);
    expect(model.paragraphs.map((p) => ({ file: p.file, section: model.sections.find((s) => s.id === p.sectionId)?.title }))).toEqual([
      { file: 'main.tex', section: 'Introduction' },
      { file: 'sections/method.tex', section: 'Method' },
      { file: 'sections/method.tex', section: 'Method' },
      { file: 'sections/results.tex', section: 'Results' },
      { file: 'sections/results.tex', section: 'Results' },
      { file: 'main.tex', section: 'Conclusion' },
    ]);
    expect(model.equations).toHaveLength(1);
    expect(model.equations[0]).toMatchObject({ file: 'sections/method.tex', envName: 'equation', label: 'eq:sum' });
    expect(model.objects).toHaveLength(1);
    expect(model.objects[0]).toMatchObject({
      id: 'tab:label:tab:results',
      type: 'table',
      file: 'sections/results.tex',
      envName: 'table',
      placement: 'ht',
      centering: true,
      confidence: 'high',
    });
    expect(model.objects[0].caption?.plain).toBe('A small table included from a subdirectory.');
    expect(model.objects[0].tabular).toMatchObject({ colSpec: 'lc', rowCount: 2, cellCount: 4, complex: false });
    // label directly after a section heading in an included file still attaches to that section.
    const results = model.sections.find((s) => s.title === 'Results')!;
    expect(model.labels.find((l) => l.name === 'sec:results')?.parentId).toBe(results.id);
    expect(model.labels.find((l) => l.name === 'eq:sum')?.parentId).toBe(model.equations[0].id);
    expect(model.labels.find((l) => l.name === 'tab:results')?.parentId).toBe('tab:label:tab:results');
    // refs attach to the containing paragraph, including ones in included files.
    const methodRef = model.references.find((r) => r.key === 'sec:method')!;
    const introPara = model.paragraphs[0];
    expect(methodRef.parentId).toBe(introPara.id);
    const introRef = model.references.find((r) => r.key === 'sec:intro')!;
    expect(model.paragraphs.find((p) => p.id === introRef.parentId)?.file).toBe('sections/method.tex');
    for (const file of files) {
      const meta = model.files.find((f) => f.path === file.path)!;
      expect(meta.version).toBe(computeSourceVersion(file.content));
      expect(meta.bytes).toBe(Buffer.byteLength(file.content, 'utf8'));
    }
  });
});

/* ========================================================================== */
/* Visual fixtures (tests/fixtures/latex/visual)                              */
/* ========================================================================== */

describe('parsePaperDocument — V0.3 visual fixtures', () => {
  it('fig-single: one high-confidence figure and section anchor metadata', () => {
    const files = loadVisual('fig-single');
    const model = parse(files, 'fig-single', 'main.tex', 'fp-fs');
    expect(model.warnings).toEqual([]);
    expect(model.objects).toHaveLength(1);
    const figure = model.objects[0];
    expect(figure).toMatchObject({
      id: 'fig:label:fig:single',
      type: 'figure',
      envName: 'figure',
      columns: 'single',
      placement: 'ht',
      placementRaw: '[ht]',
      centering: true,
      confidence: 'high',
      capabilities: ['move', 'placement', 'columns', 'width', 'caption', 'centering'],
    });
    expect(figure.image?.path).toBe('figures/figure.png');
    expect(figure.widthExpression?.value).toBe('0.42\\linewidth');
    expect(figure.caption?.plain).toBe('SINGLE-FIGURE-CAPTION: a raster figure used for width, caption and placement edits.');
    expect(model.sections.map((s) => s.title)).toEqual(['Introduction', 'Method', 'Results']);
    expect(model.paragraphs).toHaveLength(9);
    const figurePara = model.paragraphs.find((p) => p.preview.startsWith('After figure paragraph 1'))!;
    expect(figurePara.sectionId).toBe(model.sections[1].id);
    // The figure is not part of any paragraph range.
    for (const paragraph of model.paragraphs) {
      expect(paragraph.range.end <= figure.range.start || paragraph.range.start >= figure.range.end).toBe(true);
    }
  });

  it('twocol-floats: parses starred and single floats with correct column layout metadata', () => {
    const files = loadVisual('twocol-floats');
    const model = parse(files, 'twocol-floats', 'main.tex', 'fp-tf');
    expect(model.warnings).toEqual([]);
    expect(model.objects.map((o) => ({ id: o.id, env: o.envName, cols: o.columns }))).toEqual([
      { id: 'fig:label:fig:wide', env: 'figure*', cols: 'double' },
      { id: 'tab:label:tab:wide', env: 'table*', cols: 'double' },
      { id: 'fig:label:fig:single', env: 'figure', cols: 'single' },
      { id: 'tab:label:tab:single', env: 'table', cols: 'single' },
    ]);
    expect(model.objects.map((o) => o.ordinal)).toEqual([1, 1, 2, 2]);
    expect(model.objects.map((o) => o.placement)).toEqual(['t', 't', 't', 't']);
    expect(model.objects[1].tabular).toMatchObject({ colSpec: 'lcccc', rowCount: 4, cellCount: 20, complex: false });
    expect(model.objects[3].tabular).toMatchObject({ colSpec: 'lcc', rowCount: 3, cellCount: 9, complex: false });
    expect(model.sections.map((s) => s.title)).toEqual(['Left Column', 'Right Column', 'Discussion']);
    expect(model.paragraphs).toHaveLength(14);
  });

  it('cross-page: finds bottom floats and all paragraphs', () => {
    const files = loadVisual('cross-page');
    const model = parse(files, 'cross-page', 'main.tex', 'fp-cp');
    expect(model.warnings).toEqual([]);
    expect(model.objects.map((o) => ({ id: o.id, placement: o.placement, env: o.envName }))).toEqual([
      { id: 'fig:label:fig:crosspage', placement: 'b', env: 'figure' },
      { id: 'tab:label:tab:crosspage', placement: 'b', env: 'table' },
    ]);
    expect(model.sections.map((s) => s.title)).toEqual(['Opening', 'Second Part']);
    expect(model.paragraphs).toHaveLength(34);
  });

  it('dup-missing: falls back to file#ordinal ids, records missing label/caption warnings and lowers confidence', () => {
    const files = loadVisual('dup-missing');
    const model = parse(files, 'dup-missing', 'main.tex', 'fp-dm');
    expect(model.warnings).toEqual([]);
    expect(model.objects.map((o) => o.id)).toEqual([
      'fig:file:main.tex#1',
      'fig:file:main.tex#2',
      'tab:file:main.tex#1',
    ]);
    const [fig1, fig2, table] = model.objects;
    expect(fig1.label).toBeNull();
    expect(fig2.label).toBeNull();
    expect(fig1.warnings).toEqual(['missing \\label']);
    expect(fig2.warnings).toEqual(['missing \\label']);
    expect(fig1.confidence).toBe('medium');
    expect(fig2.caption?.plain).toBe('REPEATED-CAPTION: identical caption text used to test ambiguity handling.');
    expect(fig1.caption?.plain).toBe(fig2.caption?.plain);
    expect(fig1.caption?.id).toBe('caption:fig:file:main.tex#1');
    expect(fig2.caption?.id).toBe('caption:fig:file:main.tex#2');
    expect(table.caption).toBeNull();
    expect(table.label).toBeNull();
    expect(table.warnings).toEqual(['missing \\caption', 'missing \\label']);
    expect(table.confidence).toBe('medium');
    expect(table.capabilities).not.toContain('caption');
    expect(table.capabilities).toContain('table-data');
    expect(table.tabular).toMatchObject({ colSpec: 'lcc', rowCount: 3, cellCount: 9, complex: false });
    expect(model.captions).toHaveLength(2);
    expect(model.labels).toEqual([]);
    expect(model.paragraphs).toHaveLength(8);
    expect(model.paragraphs.some((p) => p.preview.startsWith('Between paragraph 1'))).toBe(true);
  });

  it('complex-custom: handles comments, escapes, nested notebox/list, custom macros and complex table detection', () => {
    const files = loadVisual('complex-custom');
    const content = files[0].content;
    const model = parse(files, 'complex-custom', 'main.tex', 'fp-cc');
    expect(model.warnings).toEqual([]);
    expect(model.objects.map((o) => o.id)).toEqual(['fig:label:fig:complex', 'tab:label:tab:complex']);
    const [figure, table] = model.objects;
    // width uses the custom \figwidth macro; the caption is parsed with escaped percent.
    expect(figure.widthExpression?.raw).toBe('width=\\figwidth');
    expect(figure.widthExpression?.value).toBe('\\figwidth');
    expect(figure.caption?.plain).toBe('COMPLEX-FIGURE-CAPTION: custom width macro and 50% escaped text.');
    expect(figure.image?.path).toBe('figures/figure.png');
    expect(figure.confidence).toBe('high');
    // commented-out fake figure/includegraphics never become objects.
    expect(content.includes('% A comment that mentions \\begin{figure}')).toBe(true);
    expect(model.objects.filter((o) => o.type === 'figure')).toHaveLength(1);
    // custom macro inside table cells makes the table complex/read-only for table-data edits.
    expect(table.tabular).toMatchObject({ colSpec: 'lcc', rowCount: 3, cellCount: 9, complex: true });
    expect(table.tabular?.complexReasons).toEqual(['cell macro: \\datanum']);
    expect(table.warnings.join(' ')).toContain('tabular is complex');
    expect(table.capabilities).not.toContain('table-data');
    expect(table.capabilities).toContain('source-only');
    expect(table.capabilities).toContain('caption');
    expect(table.confidence).toBe('medium');
    // notebox content is treated as a normal container: paragraph inside it is captured, list items are not.
    const noteboxPara = model.paragraphs.find((p) => p.preview.startsWith('Inside a custom environment: Nested paragraph 1'))!;
    expect(noteboxPara).toBeDefined();
    expect(noteboxPara.sectionId).toBe(model.sections[0].id);
    expect(model.paragraphs.some((p) => p.preview.startsWith('First nested item'))).toBe(false);
    // escapes and inline math survive in paragraph previews.
    const firstPara = model.paragraphs[0];
    expect(firstPara.preview).toContain('100%');
    expect(firstPara.preview).toContain('{like this}');
    expect(firstPara.preview).toContain('42');
    // section label attaches to the section, figure/table labels attach to their float.
    expect(model.labels.find((l) => l.name === 'sec:complex')?.parentId).toBe(model.sections[0].id);
    expect(model.labels.find((l) => l.name === 'fig:complex')?.parentId).toBe('fig:label:fig:complex');
    expect(model.labels.find((l) => l.name === 'tab:complex')?.parentId).toBe('tab:label:tab:complex');
  });

  it('tables: standard and wide tables are simple; multicolumn table is complex with readable reasons', () => {
    const files = loadVisual('tables');
    const model = parse(files, 'tables', 'main.tex', 'fp-tables');
    expect(model.warnings).toEqual([]);
    expect(model.objects.map((o) => o.id)).toEqual([
      'tab:label:tab:standard',
      'tab:label:tab:wide-standard',
      'tab:label:tab:complex-readonly',
    ]);
    const [standard, wide, complex] = model.objects;
    expect(standard.tabular).toMatchObject({ colSpec: 'lccc', rowCount: 5, cellCount: 20, complex: false, complexReasons: [] });
    expect(standard.capabilities).toEqual(['move', 'placement', 'columns', 'caption', 'centering', 'table-data']);
    expect(standard.confidence).toBe('high');
    expect(wide.tabular).toMatchObject({ colSpec: 'lcccc', rowCount: 4, cellCount: 20, complex: false });
    expect(wide.envName).toBe('table*');
    expect(wide.caption?.plain).toBe('WIDE-STANDARD-TABLE-CAPTION: a full-width table with explicit direction arrows.');
    expect(complex.tabular?.complex).toBe(true);
    expect(complex.tabular?.complexReasons).toContain('multicolumn: multi-column cell');
    expect(complex.tabular?.complexReasons.some((r) => r.startsWith('ragged row:'))).toBe(true);
    expect(complex.tabular?.rowCount).toBe(3);
    expect(complex.tabular?.cellCount).toBe(8);
    expect(complex.capabilities).not.toContain('table-data');
    expect(complex.capabilities).toContain('source-only');
    expect(complex.capabilities).toContain('caption');
    expect(complex.caption?.plain).toContain('COMPLEX-TABLE-CAPTION');
    expect(complex.confidence).toBe('medium');
  });

  it('restricted-template: loads the project template profile from eastex-template.md', () => {
    const files = loadVisual('restricted-template');
    expect(files.map((f) => f.path).sort()).toEqual(['eastex-template.md', 'main.tex']);
    const model = parse(files, 'restricted', 'main.tex', 'fp-rt');
    expect(model.warnings).toEqual([]);
    expect(model.template).toMatchObject({
      name: 'Restricted Conference Template (top-only, no starred floats)',
      source: 'eastex-template.md',
      allowedPlacements: ['t'],
      allowPlacementChange: true,
      allowStar: false,
      allowAnchorMove: true,
      allowCenteringChange: false,
      allowWidthChange: false,
      allowTableEdit: true,
    });
    expect(model.template.notes).toHaveLength(3);
    expect(model.template.notes[0]).toContain('Only top-placed floats [t]');
    expect(model.template.raw).toContain('"allowStar": false');
    // The template file is not a source file and does not appear in model.files.
    expect(model.files.map((f) => f.path)).toEqual(['main.tex']);
    // Layout parsing still sees width/centering in source; template restrictions are applied when planning patches.
    expect(model.objects).toHaveLength(2);
    expect(model.objects[0].widthExpression?.value).toBe('0.5\\linewidth');
    expect(model.objects[0].centering).toBe(true);
  });
});

/* ========================================================================== */
/* Inline documents: includes, degradation, equations, duplicate labels, etc. */
/* ========================================================================== */

describe('parsePaperDocument — includes and degradation', () => {
  it('resolves nested includes, records unresolved/duplicate/cycle edges and ignores commented includes', () => {
    const files = [
      {
        path: 'main.tex',
        content: [
          '\\documentclass{article}',
          '\\begin{document}',
          '\\section{Start}',
          'Before include.',
          '\\input{chapters/one}',
          '% \\input{commented/out}',
          '\\include{missing/chapter}',
          '\\include{chapters/one.tex}',
          'After include.',
          '\\end{document}',
        ].join('\n'),
      },
      {
        path: 'chapters/one.tex',
        content: [
          '\\section{Chapter One}',
          '\\label{sec:ch1}',
          'Chapter text.',
          '\\input{main}',
        ].join('\n'),
      },
    ];
    const model = parse(files, 'inc', 'main.tex', 'fp-inc');
    // Unresolved include, duplicate include, circular include: all recorded as warnings/edges.
    expect(model.includes).toEqual([
      { from: 'main.tex', target: 'chapters/one', resolved: 'chapters/one.tex', line: 5 },
      { from: 'chapters/one.tex', target: 'main', resolved: 'main.tex', line: 4 },
      { from: 'main.tex', target: 'missing/chapter', resolved: null, line: 7 },
      { from: 'main.tex', target: 'chapters/one.tex', resolved: 'chapters/one.tex', line: 8 },
    ]);
    expect(model.warnings.some((w) => w.includes('Unresolved \\include{missing/chapter}') && w.includes('main.tex:7'))).toBe(true);
    expect(model.warnings.some((w) => w.includes('chapters/one.tex is included more than once'))).toBe(true);
    expect(model.warnings.some((w) => w.includes('Circular include of main.tex'))).toBe(true);
    // Commented include is not an include edge at all.
    expect(model.includes.some((e) => e.target.includes('commented'))).toBe(false);
    expect(model.files.map((f) => f.path)).toEqual(['main.tex', 'chapters/one.tex']);
    // Only one expansion of chapters/one.tex -> one section and one label.
    expect(model.sections.map((s) => s.title)).toEqual(['Start', 'Chapter One']);
    expect(model.labels.map((l) => l.name)).toEqual(['sec:ch1']);
    // Paragraphs: before include, chapter text, after include.
    expect(model.paragraphs.map((p) => p.file)).toEqual(['main.tex', 'chapters/one.tex', 'main.tex']);
    expect(model.paragraphs[2].preview).toBe('After include.');
    const sec1 = model.sections[1];
    expect(model.labels[0].parentId).toBe(sec1.id);
    expect(model.paragraphs[1].sectionId).toBe(sec1.id);
  });

  it('degrades malformed main documents without guessing objects', () => {
    const files = [
      {
        path: 'main.tex',
        content: ['\\documentclass{article}', '\\begin{document}', '\\section{Broken}', '\\begin{figure}', '\\caption{nope}', ''].join('\n'),
      },
    ];
    const model = parse(files, 'broken', 'main.tex', 'fp-broken');
    expect(model.objects).toEqual([]);
    expect(model.sections).toEqual([]);
    expect(model.paragraphs).toEqual([]);
    expect(model.equations).toEqual([]);
    expect(model.captions).toEqual([]);
    expect(model.warnings.some((w) => w.includes('without a matching \\end{document}'))).toBe(true);
    expect(model.files.map((f) => f.path)).toEqual(['main.tex']);
  });

  it('skips an unclosed float block without guessing a float or caption, then recovers at the next section', () => {
    const files = makeDoc([
      '\\section{Broken}',
      'Text before.',
      '\\begin{figure}',
      '\\includegraphics{a.png}',
      '\\caption{Unclosed caption.}',
      'Still text inside the unclosed block.',
      '\\section{Recovered}',
      'Recovered paragraph.',
    ].join('\n'));
    const model = parse(files, 'unclosed-fig', 'main.tex', 'fp-uf');
    expect(model.sections.map((s) => s.title)).toEqual(['Broken', 'Recovered']);
    expect(model.objects).toEqual([]);
    expect(model.captions).toEqual([]);
    expect(model.equations).toEqual([]);
    expect(model.paragraphs.map((p) => p.preview)).toEqual(['Text before.', 'Recovered paragraph.']);
    expect(model.warnings.some((w) => w.includes('Unmatched \\begin{figure}') && w.includes('skipped the unclosed block'))).toBe(true);
    expect(model.paragraphs[1].sectionId).toBe(model.sections[1].id);
  });

  it('keeps parsing the main document when one included file is malformed', () => {
    const files = [
      {
        path: 'main.tex',
        content: [
          '\\documentclass{article}',
          '\\begin{document}',
          '\\section{Good One}',
          'First paragraph.',
          '\\input{broken}',
          '\\section{Good Two}',
          'Second paragraph.',
          '\\end{document}',
        ].join('\n'),
      },
      { path: 'broken.tex', content: ['\\begin{document}', '\\section{Broken}', '\\begin{figure}', '\\caption{x}'].join('\n') },
    ];
    const model = parse(files, 'partial', 'main.tex', 'fp-partial');
    expect(model.sections.map((s) => s.title)).toEqual(['Good One', 'Good Two']);
    expect(model.paragraphs.map((p) => p.preview)).toEqual(['First paragraph.', 'Second paragraph.']);
    expect(model.objects).toEqual([]);
    expect(model.includes).toEqual([{ from: 'main.tex', target: 'broken', resolved: 'broken.tex', line: 5 }]);
    expect(model.warnings.some((w) => w.includes('broken.tex') && w.includes('no objects were extracted'))).toBe(true);
    expect(model.files.map((f) => f.path)).toEqual(['main.tex', 'broken.tex']);
  });

  it('handles a main file without \\begin{document} and missing main files safely', () => {
    const fragment = [
      '\\documentclass{article}',
      '\\usepackage{graphicx}',
      '\\title{Not A Paragraph}',
      '\\section{Intro}',
      'Body text here.',
      '\\begin{figure}[h]',
      '\\includegraphics{a.png}',
      '\\caption{Cap.}',
      '\\label{fig:a}',
      '\\end{figure}',
    ].join('\n');
    const model = parse([{ path: 'main.tex', content: fragment }], 'frag', 'main.tex', 'fp-frag');
    expect(model.warnings.some((w) => w.includes('no \\begin{document} environment found'))).toBe(true);
    expect(model.sections.map((s) => s.title)).toEqual(['Intro']);
    expect(model.paragraphs.map((p) => p.preview)).toEqual(['Body text here.']);
    expect(model.objects.map((o) => o.id)).toEqual(['fig:label:fig:a']);
    expect(model.paragraphs.some((p) => p.preview.includes('Not A Paragraph'))).toBe(false);

    const missing = parse([{ path: 'other.tex', content: 'x' }], 'missing', 'main.tex', 'fp-missing');
    expect(missing.warnings.some((w) => w.includes('Main file "main.tex" was not found'))).toBe(true);
    expect(missing.files).toEqual([]);
    expect(missing.objects).toEqual([]);
    expect(missing.template.source).toBe('default');
  });
});

describe('parsePaperDocument — floats, equations, labels and paragraphs edge cases', () => {
  it('handles display math variants and $$...$$ / \\[...\\] equations', () => {
    const files = makeDoc([
      '\\section{Math}',
      'Inline $x+1$ is not an equation.',
      '$$a+b$$',
      '\\[c+d\\]',
      '\\begin{equation}',
      '\\label{eq:a}',
      'E = mc^2',
      '\\end{equation}',
      '\\begin{align}',
      'x &= 1 \\\\',
      'y &= 2',
      '\\end{align}',
      '\\begin{gather}',
      '\\label{eq:g}',
      'z = 3',
      '\\end{gather}',
      '\\begin{equation*}',
      'u = 4',
      '\\end{equation*}',
      '\\begin{alignat}{2}',
      'a &= 1',
      '\\end{alignat}',
      'After math paragraph.',
    ].join('\n'));
    const model = parse(files, 'math', 'main.tex', 'fp-math');
    expect(model.warnings).toEqual([]);
    expect(model.equations.map((e) => e.envName)).toEqual([
      'displaymath', 'displaymath', 'equation', 'align', 'gather', 'equation*', 'alignat',
    ]);
    expect(model.equations[0].raw).toBe('$$a+b$$');
    expect(model.equations[1].raw).toBe('\\[c+d\\]');
    expect(model.equations[2].raw.startsWith('\\begin{equation}')).toBe(true);
    expect(model.equations[2].label).toBe('eq:a');
    expect(model.equations[4].label).toBe('eq:g');
    expect(model.equations[3].label).toBeUndefined();
    expect(model.paragraphs.map((p) => p.preview)).toEqual([
      'Inline x+1 is not an equation.',
      'After math paragraph.',
    ]);
    const eqA = model.equations[2];
    expect(model.labels.find((l) => l.name === 'eq:a')?.parentId).toBe(eqA.id);
    expect(model.labels.find((l) => l.name === 'eq:g')?.parentId).toBe(model.equations[4].id);
    expect(model.paragraphs[0].sectionId).toBe(model.sections[0].id);
  });

  it('ignores floats/captions/equations inside comments, verbatim, \\verb, \\iffalse and macro definitions', () => {
    const files = makeDoc([
      '\\newcommand{\\fakefig}{\\begin{figure}\\caption{Macro caption}\\label{fig:macro}\\end{figure}}',
      '\\section{Real}',
      '% \\begin{figure}[h] \\includegraphics{fake.png} \\caption{Commented} \\label{fig:comment} \\end{figure}',
      'Visible text % \\begin{table} \\caption{Also commented}',
      '\\begin{verbatim}',
      '\\begin{figure}',
      '\\caption{Verbatim caption}',
      '\\end{figure}',
      '\\end{verbatim}',
      '\\verb|\\begin{equation}E=mc^2\\end{equation}|',
      '\\iffalse',
      '\\begin{figure}',
      '\\caption{Conditional caption}',
      '\\end{figure}',
      '\\fi',
      '\\begin{comment}',
      '\\begin{table}\\caption{Comment env}\\end{table}',
      '\\end{comment}',
      '\\begin{figure}[t]',
      '\\includegraphics{real.png}',
      '\\caption{Real caption.}',
      '\\label{fig:real}',
      '\\end{figure}',
      'After.',
    ].join('\n'), { preamble: '\\usepackage{graphicx}\n\\usepackage{comment}' });
    const model = parse(files, 'hidden', 'main.tex', 'fp-hidden');
    expect(model.warnings).toEqual([]);
    expect(model.objects.map((o) => o.id)).toEqual(['fig:label:fig:real']);
    expect(model.equations).toEqual([]);
    expect(model.captions.map((c) => c.plain)).toEqual(['Real caption.']);
    expect(model.labels.map((l) => l.name)).toEqual(['fig:real']);
    expect(model.paragraphs.map((p) => p.preview)).toEqual(['Visible text', 'After.']);
  });

  it('disambiguates duplicate labels with ordinal suffixes and warnings, and handles missing labels/captions', () => {
    const files = makeDoc([
      '\\section{Duplicates}',
      '\\begin{figure}[ht]',
      '\\includegraphics{a.png}',
      '\\caption{First.}',
      '\\label{fig:dup}',
      '\\end{figure}',
      '\\begin{figure}[ht]',
      '\\includegraphics{b.png}',
      '\\caption{Second.}',
      '\\label{fig:dup}',
      '\\end{figure}',
      '\\begin{figure}[ht]',
      '\\includegraphics{c.png}',
      '\\caption{No label.}',
      '\\end{figure}',
      '\\begin{table}[ht]',
      '\\begin{tabular}{lc}',
      'A & B \\\\',
      '\\end{tabular}',
      '\\end{table}',
    ].join('\n'));
    const model = parse(files, 'dup', 'main.tex', 'fp-dup');
    expect(model.objects.map((o) => o.id)).toEqual([
      'fig:label:fig:dup',
      'fig:label:fig:dup#2',
      'fig:file:main.tex#3',
      'tab:file:main.tex#1',
    ]);
    expect(model.warnings.some((w) => w.includes('Duplicate float label "fig:dup"') && w.includes('fig:label:fig:dup#2'))).toBe(true);
    expect(model.labels.map((l) => l.id)).toEqual(['label:fig:dup', 'label:fig:dup#2']);
    expect(model.warnings.some((w) => w.includes('Duplicate \\label{fig:dup}') && w.includes('label:fig:dup#2'))).toBe(true);
    expect(model.objects[0].label?.id).toBe('label:fig:dup');
    expect(model.objects[1].label?.id).toBe('label:fig:dup#2');
    expect(model.objects[2].label).toBeNull();
    expect(model.objects[2].warnings).toEqual(['missing \\label']);
    expect(model.objects[2].confidence).toBe('medium');
    // Table without caption: no guessed caption, lowered confidence, no caption capability.
    const table = model.objects[3];
    expect(table.caption).toBeNull();
    expect(table.warnings).toEqual(['missing \\caption', 'missing \\label']);
    expect(table.confidence).toBe('medium');
    expect(table.capabilities).not.toContain('caption');
    // Captions get deterministic ids even without labels.
    expect(model.captions.map((c) => c.id)).toEqual([
      'caption:fig:label:fig:dup',
      'caption:fig:label:fig:dup#2',
      'caption:fig:file:main.tex#3',
    ]);
  });

  it('flags multiple includegraphics, missing images, multiple labels/centering and malformed captions', () => {
    const files = makeDoc([
      '\\section{Warnings}',
      '\\begin{figure}[ht]',
      '\\centering',
      '\\centering',
      '\\includegraphics{a.png}',
      '\\includegraphics{b.png}',
      '\\caption{Two images.}',
      '\\label{fig:one}',
      '\\label{fig:two}',
      '\\end{figure}',
      '\\begin{figure}[ht]',
      '\\caption{No image.}',
      '\\label{fig:noimg}',
      '\\end{figure}',
      '\\begin{figure}[ht]',
      '\\includegraphics{a.png}',
      '\\caption',
      '\\label{fig:badcap}',
      '\\end{figure}',
    ].join('\n'));
    const model = parse(files, 'warn', 'main.tex', 'fp-warn');
    const [twoImages, noImage, badCaption] = model.objects;
    expect(twoImages.id).toBe('fig:label:fig:one');
    expect(twoImages.capabilities).not.toContain('width');
    expect(twoImages.capabilities).toContain('source-only');
    expect(twoImages.warnings.some((w) => w.includes('multiple \\includegraphics commands (2)'))).toBe(true);
    expect(twoImages.warnings.some((w) => w.includes('multiple \\label commands'))).toBe(true);
    expect(twoImages.warnings.some((w) => w.includes('multiple \\centering commands'))).toBe(true);
    expect(twoImages.image?.path).toBe('a.png');
    expect(twoImages.centering).toBe(true);
    expect(twoImages.confidence).toBe('low');
    expect(noImage.id).toBe('fig:label:fig:noimg');
    expect(noImage.image).toBeUndefined();
    expect(noImage.widthExpression).toBeUndefined();
    expect(noImage.capabilities).not.toContain('width');
    expect(noImage.warnings).toEqual(['no \\includegraphics command found; width editing disabled — edit in source']);
    expect(noImage.confidence).toBe('medium');
    expect(badCaption.id).toBe('fig:label:fig:badcap');
    expect(badCaption.caption).toBeNull();
    expect(badCaption.warnings.some((w) => w.includes('caption command could not be parsed'))).toBe(true);
    expect(badCaption.capabilities).not.toContain('caption');
    expect(model.captions.map((c) => c.plain)).toEqual(['Two images.', 'No image.']);
  });

  it('captures optional short captions and preserves raw caption text', () => {
    const files = makeDoc([
      '\\section{Captions}',
      '\\begin{figure}[ht]',
      '\\includegraphics{a.png}',
      '\\caption[Short caption]{Long caption with \\textbf{bold}, \\emph{emphasis}, $x^2$ and 100\\% signs.}',
      '\\label{fig:cap}',
      '\\end{figure}',
    ].join('\n'));
    const model = parse(files, 'cap', 'main.tex', 'fp-cap');
    const caption = model.objects[0].caption!;
    expect(caption.raw).toBe('\\caption[Short caption]{Long caption with \\textbf{bold}, \\emph{emphasis}, $x^2$ and 100\\% signs.}');
    expect(caption.text).toBe('Long caption with \\textbf{bold}, \\emph{emphasis}, $x^2$ and 100\\% signs.');
    expect(caption.plain).toBe('Long caption with bold, emphasis, x2 and 100% signs.');
    expect(caption.raw).toBe(files[0].content.slice(caption.range.start, caption.range.end));
  });

  it('handles paragraphs spanning multiple lines, \\par, lists, container environments and labels inside paragraphs', () => {
    const files = makeDoc([
      '\\section{Paras}',
      'First line of a paragraph',
      'that continues on a second line.',
      '',
      'Second paragraph after a blank line.',
      '\\par',
      'Third paragraph after a forced break.',
      '\\begin{itemize}',
      '\\item List item one.',
      '\\item List item two.',
      '\\end{itemize}',
      '\\begin{quote}',
      'Quoted paragraph text.',
      '\\end{quote}',
      'Final paragraph with \\label{para:mark} inside and \\ref{sec:ref}.',
    ].join('\n'));
    const model = parse(files, 'paras', 'main.tex', 'fp-paras');
    expect(model.paragraphs.map((p) => p.preview)).toEqual([
      'First line of a paragraph that continues on a second line.',
      'Second paragraph after a blank line.',
      'Third paragraph after a forced break.',
      'Quoted paragraph text.',
      'Final paragraph with inside and .',
    ]);
    const first = model.paragraphs[0];
    expect(first.startLine).toBe(7);
    expect(first.endLine).toBe(8);
    expect(first.range.startLine).toBe(7);
    expect(first.range.endLine).toBe(8);
    expect(first.sectionId).toBe(model.sections[0].id);
    // label and ref inside the final paragraph attach to that paragraph.
    const final = model.paragraphs[4];
    expect(model.labels.find((l) => l.name === 'para:mark')?.parentId).toBe(final.id);
    expect(model.references[0].parentId).toBe(final.id);
    expect(model.references[0].key).toBe('sec:ref');
    // list items are excluded.
    expect(model.paragraphs.some((p) => p.preview.includes('List item'))).toBe(false);
    // quote is a container env, not excluded.
    expect(model.paragraphs[3].preview).toBe('Quoted paragraph text.');
  });

  it('attaches labels immediately after a heading to that section and supports nested container envs/floats', () => {
    const files = makeDoc([
      '\\section{Outer}',
      '\\label{sec:outer}',
      '\\subsection{Inner}',
      '\\label{sec:inner}',
      'Inner paragraph.',
      '\\begin{center}',
      '\\begin{figure}[t]',
      '\\centering',
      '\\includegraphics{a.png}',
      '\\caption{Centered float.}',
      '\\label{fig:center}',
      '\\end{figure}',
      '\\end{center}',
      '\\subsection{Sibling}',
      'Sibling paragraph.',
    ].join('\n'));
    const model = parse(files, 'nest', 'main.tex', 'fp-nest');
    expect(model.warnings).toEqual([]);
    const [outer, inner, sibling] = model.sections;
    expect(outer.title).toBe('Outer');
    expect(inner.parentId).toBe(outer.id);
    expect(inner.level).toBe(2);
    expect(sibling.parentId).toBe(outer.id);
    expect(model.labels.find((l) => l.name === 'sec:outer')?.parentId).toBe(outer.id);
    expect(model.labels.find((l) => l.name === 'sec:inner')?.parentId).toBe(inner.id);
    expect(model.objects).toHaveLength(1);
    expect(model.objects[0].id).toBe('fig:label:fig:center');
    const figureLine = files[0].content.split('\n').findIndex((line) => line.startsWith('\\begin{figure}')) + 1;
    expect(model.objects[0].range.startLine).toBe(figureLine);
    expect(model.paragraphs.map((p) => p.preview)).toEqual(['Inner paragraph.', 'Sibling paragraph.']);
    expect(model.paragraphs[0].sectionId).toBe(inner.id);
    expect(model.paragraphs[1].sectionId).toBe(sibling.id);
  });
});

/* ========================================================================== */
/* Template profile                                                           */
/* ========================================================================== */

describe('parseTemplateProfile', () => {
  const docFiles = [{ path: 'main.tex', content: makeDoc('Text.')[0].content }];

  it('returns safe defaults when eastex-template.md is absent', () => {
    const profile = parseTemplateProfile(docFiles, 'main.tex');
    expect(profile).toEqual(defaultTemplateProfile());
    expect(profile.name).toBe('Default LaTeX article (safe defaults)');
    expect(profile.source).toBe('default');
    expect(profile.allowedPlacements).toEqual([...DEFAULT_ALLOWED_PLACEMENTS]);
    expect(profile.allowedPlacements).not.toContain('H');
    expect(profile.allowedPlacements).toContain('!htbp');
    expect(profile.allowPlacementChange).toBe(true);
    expect(profile.allowStar).toBe(true);
    expect(profile.allowAnchorMove).toBe(true);
    expect(profile.allowCenteringChange).toBe(true);
    expect(profile.allowWidthChange).toBe(true);
    expect(profile.allowTableEdit).toBe(true);
    expect(profile.raw).toBeUndefined();
    expect(profile.notes).toEqual([...DEFAULT_TEMPLATE_NOTES]);
    expect(profile.notes.join(' ')).toContain('may move');
    expect(profile.notes.join(' ')).toContain('[H]');
    expect(profile.notes.join(' ')).toContain('\\clearpage');
  });

  it('parses raw JSON without fences and fills absent fields from defaults', () => {
    const raw = JSON.stringify({ name: 'Raw JSON Template', allowedPlacements: ['t', 'b'], allowStar: false });
    const files = [...docFiles, { path: TEMPLATE_FILE_NAME, content: raw }];
    const profile = parseTemplateProfile(files, 'main.tex');
    expect(profile).toMatchObject({
      name: 'Raw JSON Template',
      source: 'eastex-template.md',
      allowedPlacements: ['t', 'b'],
      allowPlacementChange: true,
      allowStar: false,
      allowAnchorMove: true,
      allowCenteringChange: true,
      allowWidthChange: true,
      allowTableEdit: true,
      raw,
    });
    expect(profile.notes).toEqual([...DEFAULT_TEMPLATE_NOTES]);
  });

  it('parses JSON from a fenced code block ignoring surrounding markdown and other code blocks', () => {
    const raw = [
      '# Template',
      '',
      '```latex',
      '\\begin{figure}[t]',
      '```',
      '',
      '```json',
      '{',
      '  "name": "Fenced Template",',
      '  "allowedPlacements": ["[t]", "!htbp", "H", "q", "t"],',
      '  "allowPlacementChange": false,',
      '  "notes": "not-an-array"',
      '}',
      '```',
    ].join('\n');
    const result = parseTemplateProfileWithWarnings([...docFiles, { path: TEMPLATE_FILE_NAME, content: raw }], 'main.tex');
    // malformed field (notes type) -> safe default + warning
    expect(result.template.source).toBe('default');
    expect(result.warnings.some((w) => w.includes('"notes" must be an array of strings'))).toBe(true);

    const validRaw = raw.replace('"notes": "not-an-array"', '"notes": ["Custom note."]');
    const valid = parseTemplateProfileWithWarnings([...docFiles, { path: TEMPLATE_FILE_NAME, content: validRaw }], 'main.tex');
    expect(valid.template).toMatchObject({
      name: 'Fenced Template',
      source: 'eastex-template.md',
      allowedPlacements: ['t', '!htbp'],
      allowPlacementChange: false,
      notes: ['Custom note.'],
    });
    expect(valid.warnings.some((w) => w.includes('ignored placement "H"'))).toBe(true);
    expect(valid.warnings.some((w) => w.includes('ignored invalid placement entry "q"'))).toBe(true);
  });

  it('falls back to the default profile with a warning when the JSON is malformed or has wrong types', () => {
    const badJson = parseTemplateProfileWithWarnings([...docFiles, { path: TEMPLATE_FILE_NAME, content: '```json\n{ not json }\n```' }], 'main.tex');
    expect(badJson.template).toEqual(defaultTemplateProfile());
    expect(badJson.warnings).toHaveLength(1);
    expect(badJson.warnings[0]).toContain('does not contain a parseable JSON template profile');
    expect(badJson.warnings[0]).toContain('falling back to the default safe template profile');

    const markdownOnly = parseTemplateProfileWithWarnings([...docFiles, { path: TEMPLATE_FILE_NAME, content: '# No JSON here\n\nJust notes.' }], 'main.tex');
    expect(markdownOnly.template.source).toBe('default');
    expect(markdownOnly.warnings[0]).toContain('does not contain a parseable JSON template profile');

    const wrongType = parseTemplateProfileWithWarnings([...docFiles, { path: TEMPLATE_FILE_NAME, content: '{"allowStar": "no", "allowWidthChange": 0}' }], 'main.tex');
    expect(wrongType.template.source).toBe('default');
    expect(wrongType.warnings.some((w) => w.includes('"allowStar" must be true or false'))).toBe(true);
    expect(wrongType.warnings.some((w) => w.includes('"allowWidthChange" must be true or false'))).toBe(true);

    const arrayJson = parseTemplateProfileWithWarnings([...docFiles, { path: TEMPLATE_FILE_NAME, content: '[1,2,3]' }], 'main.tex');
    // Raw arrays do not start with '{', so they are not parsed as a profile object.
    expect(arrayJson.template.source).toBe('default');
    expect(arrayJson.warnings.length).toBeGreaterThan(0);

    const emptyName = parseTemplateProfileWithWarnings([...docFiles, { path: TEMPLATE_FILE_NAME, content: '{"name": ""}' }], 'main.tex');
    expect(emptyName.template.source).toBe('default');
    expect(emptyName.warnings.some((w) => w.includes('"name" must be a non-empty string'))).toBe(true);
  });

  it('propagates malformed-profile warnings into PaperDocumentModel.warnings', () => {
    const files = [...docFiles, { path: TEMPLATE_FILE_NAME, content: '```json\n{ broken\n```' }];
    const model = parse(files, 'bad-tpl', 'main.tex', 'fp-bad-tpl');
    expect(model.template.source).toBe('default');
    expect(model.template.name).toBe('Default LaTeX article (safe defaults)');
    expect(model.warnings.some((w) => w.includes('eastex-template.md') && w.includes('falling back'))).toBe(true);
    expect(model.objects).toEqual([]);
    expect(model.paragraphs).toHaveLength(1);
  });

  it('finds eastex-template.md next to a nested main file when it is not at the project root', () => {
    const files = [
      { path: 'paper/main.tex', content: makeDoc('Text.')[0].content },
      { path: 'paper/eastex-template.md', content: '{"name": "Nested Template", "allowStar": false}' },
    ];
    const profile = parseTemplateProfile(files, 'paper/main.tex');
    expect(profile.name).toBe('Nested Template');
    expect(profile.allowStar).toBe(false);
    expect(profile.source).toBe('eastex-template.md');
  });
});

/* ========================================================================== */
/* Helper exports                                                             */
/* ========================================================================== */

describe('plainLatexToText and computeSourceVersion', () => {
  it('renders captions and titles to best-effort plain text', () => {
    expect(plainLatexToText('A \\textbf{bold} and \\underline{underlined} caption with $\\pm$ and $x^2$ and 50\\% signs --- done.')).toBe(
      'A bold and underlined caption with ± and x2 and 50% signs — done.',
    );
    expect(plainLatexToText('Section~\\ref{sec:x} and \\cite{key} and \\emph{emphasis}.')).toBe('Section and and emphasis.');
    expect(plainLatexToText('100\\% \\& \\_ \\# \\$ \\{braces\\}')).toBe('100% & _ # $ {braces}');
    expect(plainLatexToText('Line one \\\\ line two')).toBe('Line one line two');
    expect(plainLatexToText('')).toBe('');
  });

  it('computes deterministic content versions', () => {
    expect(computeSourceVersion('abc')).toBe(computeSourceVersion('abc'));
    expect(computeSourceVersion('abc')).not.toBe(computeSourceVersion('abd'));
    expect(computeSourceVersion('abc')).toMatch(/^[0-9a-f]{16}$/);
    expect(computeSourceVersion('')).toMatch(/^[0-9a-f]{16}$/);
  });
});
