import { describe, expect, it } from 'vitest';
import { seedTables } from '@/data/seed';
import {
  applyReplacements,
  buildFigureLatex,
  buildFormulaSnippet,
  computeTableHighlights,
  effectiveFigureLayout,
  escapeLatexText,
  findMatches,
  replaceTableMarkerBlock,
  tableMarkerKeyFromLatex,
} from '../editorUtils';

const table = seedTables[0];

describe('findMatches / applyReplacements', () => {
  it('finds case-insensitive matches and keeps non-overlapping order', () => {
    const matches = findMatches('Alpha alpha ALPHA beta', 'alpha', false);
    expect(matches.map((m) => [m.start, m.end])).toEqual([
      [0, 5],
      [6, 11],
      [12, 17],
    ]);
    expect(findMatches('Alpha alpha', 'alpha', true).map((m) => m.start)).toEqual([6]);
    expect(findMatches('aaaa', 'aa', false).map((m) => m.start)).toEqual([0, 2]);
    expect(findMatches('abc', '', false)).toEqual([]);
  });

  it('replaces all matches without regex replacement pitfalls', () => {
    const content = 'a $& b $& c';
    const matches = findMatches(content, '$&', true);
    expect(applyReplacements(content, matches, '$1')).toBe('a $1 b $1 c');
    expect(applyReplacements('nothing', [], 'x')).toBe('nothing');
  });
});

describe('computeTableHighlights', () => {
  it('marks best cells bold and second-best underlined per direction', () => {
    const { best, second } = computeTableHighlights(table);
    expect(best.has('row-5::miou')).toBe(true);
    expect(second.has('row-4::miou')).toBe(true);
    expect(best.has('row-4::miou')).toBe(false);
    expect(best.has('row-5::oa')).toBe(true);
    expect(second.has('row-4::oa')).toBe(true);
    expect(best.has('row-3::params')).toBe(true);
    expect(second.has('row-1::params')).toBe(true);
    expect(second.has('row-2::params')).toBe(true);
    expect(best.has('row-3::fps')).toBe(true);
    expect(second.has('row-1::fps')).toBe(true);
    expect([...best].some((key) => key.endsWith('::method'))).toBe(false);
  });

  it('respects autoHighlight and markSecondBest flags', () => {
    expect(computeTableHighlights({ ...table, autoHighlight: false }).best.size).toBe(0);
    const noSecond = computeTableHighlights({ ...table, markSecondBest: false });
    expect(noSecond.best.size).toBeGreaterThan(0);
    expect(noSecond.second.size).toBe(0);
  });
});

describe('formula & table insertion helpers', () => {
  it('builds inline and display formula snippets', () => {
    expect(buildFormulaSnippet('E = mc^2', 'inline')).toBe('$E = mc^2$');
    expect(buildFormulaSnippet('  \\frac{a}{b}  ', 'display')).toBe('\\begin{equation}\n  \\frac{a}{b}\n\\end{equation}');
    expect(buildFormulaSnippet('   ', 'inline')).toBe('');
  });

  it('falls back to the first marker pair when the label key changed', () => {
    const original = [
      '\\section{Experiments}',
      '% >>> EasyTex table:main-results',
      'OLD TABLE CODE',
      '% <<< EasyTex table:main-results',
      '\\end{document}',
    ].join('\n');
    const renamed = '\\begin{table*}[t]\n\\caption{Custom grid}\n\\label{tab:custom-grid}\n\\end{table*}\n';
    const key = tableMarkerKeyFromLatex(renamed);
    expect(key).toBe('custom-grid');
    const result = replaceTableMarkerBlock(original, renamed, key);
    expect(result.mode).toBe('markers');
    expect(result.content).not.toContain('OLD TABLE CODE');
    expect(result.content).toContain('% >>> EasyTex table:main-results');
    expect(result.content).toContain('\\label{tab:custom-grid}');
    expect(result.content).toContain('% <<< EasyTex table:main-results');
    expect(result.content.match(/% >>> EasyTex table:/g)?.length).toBe(1);
    expect(result.content.match(/% <<< EasyTex table:/g)?.length).toBe(1);
  });

  it('matches the preferred key when several marker pairs exist', () => {
    const original = [
      '% >>> EasyTex table:first',
      'A',
      '% <<< EasyTex table:first',
      '% >>> EasyTex table:second',
      'B',
      '% <<< EasyTex table:second',
    ].join('\n');
    const result = replaceTableMarkerBlock(original, 'NEW', 'second');
    expect(result.content).toContain('% >>> EasyTex table:first\nA\n% <<< EasyTex table:first');
    expect(result.content).toContain('% >>> EasyTex table:second\nNEW\n% <<< EasyTex table:second');
  });

  it('escapes captions for LaTeX and builds layout-aware figure LaTeX', () => {
    expect(escapeLatexText('Gain 6.8% & more_math')).toBe('Gain 6.8\\% \\& more\\_math');
    const figure = {
      id: 'fig-x',
      projectId: 'proj-x',
      name: 'Test figure',
      assetUrl: '/figures/architecture.svg',
      kind: 'diagram' as const,
      caption: 'Gain 6.8% & more_math',
      label: 'fig:test',
      widthPct: 60,
      columns: 'single' as const,
      placement: 'b' as const,
      tags: [],
      updatedAt: '2026-12-14T00:00:00+08:00',
    };
    const layout = effectiveFigureLayout(figure);
    expect(layout).toEqual({ slot: 'bottom', span: 'single', column: 'left', widthPct: 60 });
    const latex = buildFigureLatex(figure, { slot: 'bottom', span: 'single', column: 'left', widthPct: 60 });
    expect(latex).toContain('\\begin{figure}[b]');
    expect(latex).toContain('width=0.60\\columnwidth');
    expect(latex).toContain('Gain 6.8\\% \\& more\\_math');
    expect(latex).toContain('\\label{fig:test}');
  });
});
