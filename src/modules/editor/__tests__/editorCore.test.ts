import { describe, expect, it } from 'vitest';
import geoAnchorMain from '@/data/latex/geoanchor-main.tex?raw';
import { seedFigures, seedReferences, seedTables } from '@/data/seed';
import { parseDocument } from '../latexParser';
import { htmlToLatex, latexToHtml, latexToPlainText, renderKatexHtml } from '../latexInline';
import { buildPreviewModel } from '../pdfModel';
import {
  buildFigureLatex,
  effectiveFigureLayout,
  endDocumentInsertionOffset,
  escapeProseForLatex,
  insertSnippetAtOffset,
  offsetFromLineColumn,
  positionFromOffset,
  replaceTableMarkerBlock,
  tableMarkerKeyFromLatex,
} from '../editorUtils';

const figures = seedFigures.filter((f) => f.projectId === 'proj-geoanchor');
const tables = seedTables.filter((t) => t.projectId === 'proj-geoanchor');
const references = seedReferences.filter((r) => r.projectId === 'proj-geoanchor');

describe('latexParser', () => {
  it('parses front matter, abstract, sections and envs from GeoAnchor main.tex', () => {
    const parsed = parseDocument(geoAnchorMain);
    expect(parsed.hasDocumentEnv).toBe(true);
    expect(parsed.title?.raw).toContain('GeoAnchor: Semantic Anchor Alignment');
    expect(parsed.author?.raw).toContain('Lin Chen');
    expect(parsed.abstract?.editableRaw).toContain('Open-vocabulary remote sensing');
    expect(parsed.keywords?.raw).toContain('Keywords:');
    expect(parsed.sections.map((s) => s.heading.titleRaw)).toEqual([
      'Introduction',
      'Related Work',
      'Method',
      'Experiments',
      'Conclusion',
      'Acknowledgments',
    ]);
    expect(parsed.sections.map((s) => s.number)).toEqual(['1', '2', '3', '4', '5', '']);
    expect(parsed.figures.map((f) => f.label)).toEqual(['fig:overview', 'fig:qualitative']);
    expect(parsed.tables.map((t) => t.label)).toEqual(['tab:main-results']);
    expect(parsed.equations.map((e) => e.number)).toEqual([1, 2, 3]);
    expect(parsed.equations[0].label).toBe('eq:anchor');
    const intro = parsed.sections[0];
    const paragraphs = intro.entries.filter((e) => e.kind === 'block' && e.block.kind === 'paragraph');
    expect(paragraphs.length).toBeGreaterThanOrEqual(4);
    const itemize = intro.entries.find((e) => e.kind === 'block' && e.block.kind === 'itemize');
    expect(itemize && itemize.kind === 'block' && itemize.block.kind === 'itemize' && itemize.block.items.length).toBe(3);
  });

  it('produces exact source ranges for paragraphs and headings', () => {
    const parsed = parseDocument(geoAnchorMain);
    for (const block of parsed.blocks) {
      if (block.kind === 'paragraph') {
        expect(geoAnchorMain.slice(block.innerStart, block.innerEnd)).toBe(block.editableRaw);
      }
      if (block.kind === 'heading') {
        expect(geoAnchorMain.slice(block.innerStart, block.innerEnd)).toBe(block.titleRaw);
      }
      if (block.kind === 'abstract') {
        expect(geoAnchorMain.slice(block.innerStart, block.innerEnd)).toBe(block.editableRaw);
      }
      if (block.kind === 'itemize') {
        for (const item of block.items) {
          expect(geoAnchorMain.slice(item.innerStart, item.innerEnd)).toBe(item.raw);
        }
      }
    }
  });
});

describe('latexInline', () => {
  it('renders citations, refs and math for paper mode', () => {
    const html = latexToHtml('See GroupViT~\\cite{xu2022groupvit} and Table~\\ref{tab:main-results} with $x^2$.', {
      mode: 'paper',
      citeLabel: () => '[4]',
      refLabel: (k) => (k === 'tab:main-results' ? '1' : '??'),
    });
    expect(html).toContain('[4]');
    expect(html).toContain('>1<');
    expect(html).toContain('katex');
  });

  it('renders a safe katex error instead of throwing', () => {
    expect(renderKatexHtml('\\frac{a}{b}', false)).toContain('katex');
  });

  it('converts plain text and escapes prose', () => {
    const plain = latexToPlainText('We propose $x$ and \\cite{foo} in \\textbf{bold} at 50\\%._', {
      citeNumber: () => 3,
    });
    expect(plain).toContain('[3]');
    expect(plain).toContain('bold');
    expect(plain).toContain('50%.');
    expect(escapeProseForLatex('Gain 6.8% & more_math $x_1$')).toContain('6.8\\%');
    expect(escapeProseForLatex('Gain 6.8% & more_math $x_1$')).toContain('$x_1$');
  });

  it('renders visual-mode data-latex tokens for chips, math and escapes', () => {
    const html = latexToHtml(
      'Contributions \\cite{a,b} with \\textbf{bold} and $x^2$ plus 50\\% and ~space.',
      { mode: 'visual', citeLabel: (keys) => keys.join('+'), refLabel: () => '1' },
    );
    expect(html).toContain('data-latex="\\cite{a,b}"');
    expect(html).toContain('data-latex="$x^2$"');
    expect(html).toContain('data-latex="\\%"');
    expect(html).toContain('data-latex="~"');
    expect(html).toContain('data-cmd="textbf"');
    expect(html).not.toContain('contenteditable="true"');
  });

  it('htmlToLatex round-trips the serialized DOM contract (fake DOM tree)', () => {
    type FakeNode = { nodeType: 3; nodeValue: string } | { nodeType: 1; tagName: string; attrs: Record<string, string>; childNodes: FakeNode[]; getAttribute: (name: string) => string | null };
    const text = (nodeValue: string): FakeNode => ({ nodeType: 3, nodeValue });
    const el = (tagName: string, attrs: Record<string, string>, childNodes: FakeNode[]): FakeNode => ({
      nodeType: 1,
      tagName,
      attrs,
      childNodes,
      getAttribute: (name: string) => attrs[name] ?? null,
    });
    const root = el('DIV', {}, [
      text('Contributions '),
      el('SPAN', { 'data-latex': '\\cite{a,b}', contenteditable: 'false' }, [text('A+B')]),
      text(' with '),
      el('STRONG', { 'data-cmd': 'textbf' }, [text('bold')]),
      text(' and '),
      el('SPAN', { 'data-latex': '$x^2$', contenteditable: 'false' }, [text('x²')]),
      text(' plus 50'),
      el('SPAN', { 'data-latex': '\\%', contenteditable: 'false' }, [text('%')]),
      text(' and '),
      el('SPAN', { 'data-latex': '~', contenteditable: 'false' }, [text('\u00a0')]),
      text('space.'),
    ]);
    const serialized = htmlToLatex(root as unknown as HTMLElement);
    expect(serialized).toBe('Contributions \\cite{a,b} with \\textbf{bold} and $x^2$ plus 50\\% and ~space.');
  });
});

describe('preview model', () => {
  it('builds two pages, numbered figures, live table and paragraphs', () => {
    const model = buildPreviewModel({ mainContent: geoAnchorMain, figures, tables, references });
    expect(model.figures.map((f) => f.number)).toEqual([1, 2, 3, 4]);
    expect(model.figures[0].figure.id).toBe('fig-arch');
    expect(model.figures[1].figure.id).toBe('fig-qual');
    expect(model.tables[0].number).toBe(1);
    const allItems = [...model.page1.upper, ...model.page1.lower, ...model.page2.upper, ...model.page2.lower];
    expect(allItems.length).toBeGreaterThan(0);
    const page2Text = JSON.stringify(model.page2);
    expect(page2Text).toContain('Experiments');
    expect(model.page2.top.some((item) => item.kind === 'figure' && item.number === 1)).toBe(true);
    expect(model.page2.middle.some((item) => item.kind === 'table' && item.number === 1)).toBe(true);
    expect(model.page2.middle.some((item) => item.kind === 'figure' && item.number === 2)).toBe(true);
    expect(model.references.length).toBe(references.length);
    expect(model.paragraphs[0].kind).toBe('abstract');
    expect(model.paragraphs.some((p) => p.sectionTitle === 'Introduction' && p.index === 1)).toBe(true);
    expect(model.refMap['fig:overview']).toBe('1');
    expect(model.refMap['tab:main-results']).toBe('1');
    expect(model.refMap['eq:anchor']).toBe('1');
  });

  it('reflects table cell edits and figure layout changes live', () => {
    const editedTables = tables.map((table) => ({
      ...table,
      rows: table.rows.map((row, index) => (index === 0 ? { ...row, cells: { ...row.cells, miou: '60.0' } } : row)),
    }));
    const editedFigures = figures.map((figure) =>
      figure.id === 'fig-arch'
        ? { ...figure, caption: 'Updated caption', layout: { slot: 'bottom' as const, span: 'single' as const, column: 'left' as const, widthPct: 60 } }
        : figure,
    );
    const model = buildPreviewModel({ mainContent: geoAnchorMain, figures: editedFigures, tables: editedTables, references });
    const arch = model.figures.find((f) => f.figure.id === 'fig-arch');
    expect(arch?.layout.slot).toBe('bottom');
    expect(arch?.layout.widthPct).toBe(60);
    expect(model.page2.bottom.some((item) => item.kind === 'figure' && item.figure.id === 'fig-arch')).toBe(true);
    expect(model.page2.top.some((item) => item.kind === 'figure' && item.figure.id === 'fig-arch')).toBe(false);
    expect(model.page2.middle.find((item) => item.kind === 'table')).toBeTruthy();
  });
});

describe('editor utils', () => {
  it('computes line/column and offsets', () => {
    const content = 'line1\nline2\nline3';
    expect(offsetFromLineColumn(content, 2, 3)).toBe(8);
    expect(positionFromOffset(content, 8)).toEqual({ line: 2, column: 3 });
  });

  it('inserts block snippets with blank-line separation and inline math inline', () => {
    const base = 'Intro.\n\n\\end{document}\n';
    const block = insertSnippetAtOffset(base, endDocumentInsertionOffset(base), '\\begin{equation}\n  x = 1\n\\end{equation}');
    expect(block.content).toContain('Intro.\n\n\\begin{equation}');
    expect(block.content).toContain('\\end{equation}\n\n\\end{document}');
    const inline = insertSnippetAtOffset('Value  here.', 6, '$x^2$', { inline: true });
    expect(inline.content).toBe('Value $x^2$ here.');
  });

  it('replaces table markers and wraps code with the same markers', () => {
    const entry = {
      ...tables[0],
      rows: tables[0].rows.map((row, i) => (i === 0 ? { ...row, cells: { ...row.cells, miou: '60.0' } } : row)),
    };
    const code = '\\begin{table*}[t]\n\\caption{X}\n\\label{tab:main-results}\n\\end{table*}\n';
    const markerKey = tableMarkerKeyFromLatex(code);
    expect(markerKey).toBe('main-results');
    const result = replaceTableMarkerBlock(geoAnchorMain, code, markerKey);
    expect(result.mode).toBe('markers');
    expect(result.content).toContain('% >>> EasyTex table:main-results\n\\begin{table*}');
    expect(result.content).toContain('\\label{tab:main-results}\n\\end{table*}\n% <<< EasyTex table:main-results');
    expect(result.content.match(/% >>> EasyTex table:main-results/g)?.length).toBe(1);
    expect(result.content.match(/% <<< EasyTex table:main-results/g)?.length).toBe(1);
    expect(entry.id).toBe('tab-main');
  });

  it('falls back to before \\end{document} when markers are missing', () => {
    const content = '\\section{A}\nText.\n\\end{document}\n';
    const result = replaceTableMarkerBlock(content, '\\begin{table}\n\\end{table}', undefined);
    expect(result.mode).toBe('end-document');
    expect(result.content.indexOf('\\begin{table}')).toBeLessThan(result.content.indexOf('\\end{document}'));
  });

  it('builds layout-aware figure LaTeX', () => {
    const layout = effectiveFigureLayout(figures[0]);
    expect(layout).toEqual({ slot: 'top', span: 'double', column: 'left', widthPct: 92 });
    const latex = buildFigureLatex(figures[0], layout);
    expect(latex).toContain('\\begin{figure*}[t]');
    expect(latex).toContain('width=0.92\\linewidth');
    expect(latex).toContain('figures/architecture.pdf');
    expect(latex).toContain('\\label{fig:overview}');
    const single = buildFigureLatex({ ...figures[0], placement: 'htbp' }, { slot: 'middle', span: 'single', column: 'right', widthPct: 60 });
    expect(single).toContain('\\begin{figure}[htbp]');
    expect(single).toContain('\\columnwidth');
  });
});
