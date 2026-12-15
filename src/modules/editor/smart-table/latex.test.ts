import { describe, expect, it } from 'vitest';
import type { OptimizationDirection, PaperTable, TableColumn, TableRow } from '@/types';
import { seedTables } from '@/data/seed';
import {
  analyzeTableHighlights,
  buildColumnSpec,
  countHighlights,
  effectiveDirection,
  escapeLatex,
  generateTableLatex,
  hasDirectionArrow,
  parseCellNumeric,
  toDisplayText,
} from './latex';

function col(
  id: string,
  label: string,
  direction: OptimizationDirection = 'none',
  align?: TableColumn['align'],
): TableColumn {
  return align ? { id, label, direction, align } : { id, label, direction };
}

function row(id: string, cells: Record<string, string>): TableRow {
  return { id, cells };
}

function makeTable(overrides: Partial<PaperTable> = {}): PaperTable {
  return {
    id: 'tab-test',
    projectId: 'proj-test',
    label: 'tab:test',
    caption: 'A sample table.',
    columns: [
      col('method', 'Method'),
      col('acc', 'Accuracy (%)', 'higher', 'center'),
      col('loss', 'Loss', 'lower', 'center'),
    ],
    rows: [
      row('r1', { method: 'Alpha', acc: '80.0', loss: '0.50' }),
      row('r2', { method: 'Beta', acc: '90.0', loss: '0.40' }),
      row('r3', { method: 'Gamma', acc: '85.0', loss: '0.60' }),
    ],
    placement: 'table*',
    style: 'booktabs',
    autoHighlight: true,
    markSecondBest: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function lines(latex: string): string[] {
  return latex.split('\n');
}

/** First row line of a generated table (the header row). */
function headerLine(latex: string): string {
  return lines(latex).find((line) => line.includes(' & ')) ?? '';
}

describe('seed table tab-main (reference integration)', () => {
  const seed = seedTables.find((table) => table.id === 'tab-main');
  if (!seed) throw new Error('seed table tab-main is missing');

  it('matches the reference block structure and highlighting', () => {
    const expected = [
      String.raw`\begin{table*}[t]`,
      String.raw`\centering`,
      String.raw`\caption{Zero-shot semantic segmentation on remote sensing benchmarks. Best results are shown in bold; second-best are underlined. All numbers are simulated demo data.}`,
      String.raw`\label{tab:main-results}`,
      String.raw`\begin{tabular}{lcccc}`,
      String.raw`\toprule`,
      String.raw`Method & mIoU (\%) $\uparrow$ & OA (\%) $\uparrow$ & Params (M) $\downarrow$ & FPS $\uparrow$ \\`,
      String.raw`\midrule`,
      String.raw`MaskCLIP (ViT-B/16) & 39.4 & 75.1 & \underline{86.2} & \underline{24.3} \\`,
      String.raw`SCLIP (ViT-B/16) & 42.8 & 77.6 & \underline{86.2} & 23.9 \\`,
      String.raw`CLIPSeg (ViT-B/16) & 36.2 & 72.4 & \textbf{62.1} & \textbf{28.4} \\`,
      String.raw`GeoAnchor (ViT-B/16) & \underline{48.6} & \underline{81.2} & 92.4 & 21.8 \\`,
      String.raw`GeoAnchor (ViT-L/14) & \textbf{52.3} & \textbf{83.7} & 308.1 & 9.6 \\`,
      String.raw`\bottomrule`,
      String.raw`\end{tabular}`,
      String.raw`\end{table*}`,
    ].join('\n');
    expect(generateTableLatex(seed)).toBe(expected);
  });

  it('computes best/second marks per metric, including the Params tie', () => {
    const marks = analyzeTableHighlights(seed);
    expect(marks['row-1']['fps']).toBe('second');
    expect(marks['row-1']['params']).toBe('second');
    expect(marks['row-1']['miou']).toBeNull();
    expect(marks['row-2']['params']).toBe('second');
    expect(marks['row-3']['params']).toBe('best');
    expect(marks['row-3']['fps']).toBe('best');
    expect(marks['row-4']['miou']).toBe('second');
    expect(marks['row-4']['oa']).toBe('second');
    expect(marks['row-4']['params']).toBeNull();
    expect(marks['row-5']['miou']).toBe('best');
    expect(marks['row-5']['oa']).toBe('best');
    expect(marks['row-5']['params']).toBeNull();
    expect(marks['row-5']['fps']).toBeNull();
    expect(marks['row-1']['method']).toBeUndefined();
    expect(countHighlights(marks)).toEqual({ best: 4, second: 5 });
  });
});

describe('parseCellNumeric', () => {
  it.each<[string, number | null]>([
    ['39.4', 39.4],
    [' 86.2 ', 86.2],
    ['1,234.5', 1234.5],
    ['1,234', 1234],
    ['82.4 ± 0.3', 82.4],
    ['92.4M', 92.4],
    ['48.6%', 48.6],
    ['~48.6', 48.6],
    ['FPS 24.3', 24.3],
    ['−3.2', -3.2],
    ['-3.2', -3.2],
    ['.5', 0.5],
    ['+4.2', 4.2],
    ['1.2e3', 1200],
    ['TBD', null],
    ['—', null],
    ['–', null],
    ['-', null],
    ['--', null],
    ['N/A', null],
    ['n/a', null],
    ['', null],
    ['   ', null],
    ['ViT-B/16', null],
    ['v2', null],
    ['x1.5', null],
  ])('parses %j as %j', (input, expected) => {
    expect(parseCellNumeric(input)).toBe(expected);
  });

  it('handles nullish input', () => {
    expect(parseCellNumeric(undefined)).toBeNull();
    expect(parseCellNumeric(null)).toBeNull();
  });
});

describe('escapeLatex and display helpers', () => {
  it('escapes all LaTeX special characters', () => {
    expect(escapeLatex(String.raw`R&D_100% #1 $x$ {a} ~ ^ \ end`)).toBe(
      String.raw`R\&D\_100\% \#1 \$x\$ \{a\} \textasciitilde{} \textasciicircum{} \textbackslash{} end`,
    );
  });

  it('converts ± to $\\pm$ and normalizes whitespace', () => {
    expect(escapeLatex('82.4 ± 0.3')).toBe(String.raw`82.4 $\pm$ 0.3`);
    expect(escapeLatex('line one\nline two\tx')).toBe('line one line two x');
    expect(escapeLatex('  padded  ')).toBe('  padded  ');
  });

  it('preserves existing arrows as canonical math arrows', () => {
    expect(escapeLatex('mIoU ↑')).toBe(String.raw`mIoU $\uparrow$`);
    expect(escapeLatex(String.raw`mIoU $\uparrow$`)).toBe(String.raw`mIoU $\uparrow$`);
    expect(escapeLatex(String.raw`Loss \downarrow`)).toBe(String.raw`Loss $\downarrow$`);
    expect(escapeLatex('Loss ↓')).toBe(String.raw`Loss $\downarrow$`);
  });

  it('keeps typographic dashes as UTF-8', () => {
    expect(escapeLatex('—')).toBe('—');
    expect(escapeLatex('A–B')).toBe('A–B');
  });

  it('detects existing arrows in labels', () => {
    expect(hasDirectionArrow('mIoU (%)')).toBe(false);
    expect(hasDirectionArrow('mIoU ↑')).toBe(true);
    expect(hasDirectionArrow(String.raw`mIoU $\uparrow$`)).toBe(true);
    expect(hasDirectionArrow(String.raw`Loss \downarrow`)).toBe(true);
  });

  it('converts LaTeX-ish labels back to display text', () => {
    expect(toDisplayText(String.raw`mIoU (\%) $\uparrow$`)).toBe('mIoU (%) ↑');
    expect(toDisplayText(String.raw`mIoU (\%) \downarrow`)).toBe('mIoU (%) ↓');
    expect(toDisplayText('82.4 ± 0.3')).toBe('82.4 ± 0.3');
    expect(toDisplayText(String.raw`R\&D 100\%`)).toBe('R&D 100%');
  });

  it('treats the first column as the label column regardless of stored direction', () => {
    expect(effectiveDirection('higher', 0)).toBe('none');
    expect(effectiveDirection('higher', 1)).toBe('higher');
    expect(effectiveDirection('lower', 2)).toBe('lower');
    expect(effectiveDirection('none', 2)).toBe('none');
  });
});

describe('placement and table style', () => {
  it('uses table* with [t] for double-column placement', () => {
    const ls = lines(generateTableLatex(makeTable({ placement: 'table*' })));
    expect(ls[0]).toBe(String.raw`\begin{table*}[t]`);
    expect(ls.at(-1)).toBe(String.raw`\end{table*}`);
    expect(ls.join('\n')).not.toMatch(/\\begin\{table\}(?!\*)/);
  });

  it('uses plain table for single-column placement', () => {
    const ls = lines(generateTableLatex(makeTable({ placement: 'table' })));
    expect(ls[0]).toBe(String.raw`\begin{table}`);
    expect(ls.at(-1)).toBe(String.raw`\end{table}`);
    expect(ls.join('\n')).not.toContain('table*');
  });

  it('renders booktabs three-line rules without vertical bars', () => {
    const latex = generateTableLatex(makeTable({ style: 'booktabs' }));
    const ls = lines(latex);
    expect(ls).toHaveLength(14);
    expect(ls[4]).toBe(String.raw`\begin{tabular}{lcc}`);
    expect(ls[5]).toBe(String.raw`\toprule`);
    expect(ls[6]).toBe(String.raw`Method & Accuracy (\%) $\uparrow$ & Loss $\downarrow$ \\`);
    expect(ls[7]).toBe(String.raw`\midrule`);
    expect(ls[8]).toBe(String.raw`Alpha & 80.0 & \underline{0.50} \\`);
    expect(ls[9]).toBe(String.raw`Beta & \textbf{90.0} & \textbf{0.40} \\`);
    expect(ls[10]).toBe(String.raw`Gamma & \underline{85.0} & 0.60 \\`);
    expect(ls[11]).toBe(String.raw`\bottomrule`);
    expect(ls[12]).toBe(String.raw`\end{tabular}`);
    expect(ls[13]).toBe(String.raw`\end{table*}`);
    expect(latex).not.toContain(String.raw`\hline`);
    expect(latex).not.toMatch(/\|/);
  });

  it('renders grid style with vertical bars and \\hline rules', () => {
    const latex = generateTableLatex(makeTable({ style: 'grid' }));
    const ls = lines(latex);
    expect(ls).toHaveLength(16);
    expect(ls[4]).toBe(String.raw`\begin{tabular}{|l|c|c|}`);
    expect(ls[5]).toBe(String.raw`\hline`);
    expect(ls[6]).toBe(headerLine(latex));
    expect(ls[7]).toBe(String.raw`\hline`);
    expect(ls[8]).toBe(String.raw`Alpha & 80.0 & \underline{0.50} \\`);
    expect(ls[9]).toBe(String.raw`\hline`);
    expect(ls[10]).toBe(String.raw`Beta & \textbf{90.0} & \textbf{0.40} \\`);
    expect(ls[11]).toBe(String.raw`\hline`);
    expect(ls[12]).toBe(String.raw`Gamma & \underline{85.0} & 0.60 \\`);
    expect(ls[13]).toBe(String.raw`\hline`);
    expect(ls[14]).toBe(String.raw`\end{tabular}`);
    expect(ls[15]).toBe(String.raw`\end{table*}`);
    expect(ls.filter((line) => line === String.raw`\hline`)).toHaveLength(5);
    expect(latex).not.toContain(String.raw`\toprule`);
    expect(latex).not.toContain(String.raw`\midrule`);
    expect(latex).not.toContain(String.raw`\bottomrule`);
  });
});

describe('header arrows', () => {
  it('adds up/down arrows for higher/lower and none for none', () => {
    const latex = generateTableLatex(
      makeTable({
        columns: [
          col('method', 'Method'),
          col('acc', 'Accuracy (%)', 'higher'),
          col('loss', 'Loss', 'lower'),
          col('plain', 'Plain', 'none'),
        ],
        rows: [row('r1', { method: 'A', acc: '1', loss: '2', plain: '3' })],
      }),
    );
    expect(headerLine(latex)).toBe(
      String.raw`Method & Accuracy (\%) $\uparrow$ & Loss $\downarrow$ & Plain \\`,
    );
  });

  it('does not duplicate arrows that are already present in labels', () => {
    const latex = generateTableLatex(
      makeTable({
        columns: [
          col('method', 'Method'),
          col('a', String.raw`mIoU (%) $\uparrow$`, 'higher'),
          col('b', 'Speed ↑', 'higher'),
          col('c', 'Loss ↓', 'lower'),
          col('d', String.raw`Latency \downarrow`, 'lower'),
        ],
        rows: [row('r1', { method: 'A', a: '1', b: '2', c: '3', d: '4' })],
      }),
    );
    const header = headerLine(latex);
    expect(header).toBe(
      String.raw`Method & mIoU (\%) $\uparrow$ & Speed $\uparrow$ & Loss $\downarrow$ & Latency $\downarrow$ \\`,
    );
    expect(header.match(/\$\\uparrow\$/g)).toHaveLength(2);
    expect(header.match(/\$\\downarrow\$/g)).toHaveLength(2);
  });

  it('never adds an arrow to the first (label) column', () => {
    const latex = generateTableLatex(
      makeTable({
        columns: [col('method', 'Method', 'higher'), col('acc', 'Acc', 'higher')],
        rows: [row('r1', { method: '100', acc: '5' }), row('r2', { method: '200', acc: '9' })],
      }),
    );
    expect(headerLine(latex)).toBe(String.raw`Method & Acc $\uparrow$ \\`);
    expect(latex).toContain(String.raw`100 & \underline{5} \\`);
    expect(latex).toContain(String.raw`200 & \textbf{9} \\`);
    expect(latex).not.toContain(String.raw`\textbf{100}`);
    expect(latex).not.toContain(String.raw`\underline{100}`);
  });
});

describe('highlighting rules', () => {
  it('higher is better: best = max, second-best = next distinct lower', () => {
    const table = makeTable({
      columns: [col('method', 'Method'), col('acc', 'Acc', 'higher')],
      rows: [
        row('r1', { method: 'A', acc: '10' }),
        row('r2', { method: 'B', acc: '30' }),
        row('r3', { method: 'C', acc: '20' }),
      ],
    });
    expect(analyzeTableHighlights(table)).toEqual({
      r1: { acc: null },
      r2: { acc: 'best' },
      r3: { acc: 'second' },
    });
    const latex = generateTableLatex(table);
    expect(latex).toContain(String.raw`A & 10 \\`);
    expect(latex).toContain(String.raw`B & \textbf{30} \\`);
    expect(latex).toContain(String.raw`C & \underline{20} \\`);
  });

  it('lower is better: best = min, second-best = next distinct higher', () => {
    const table = makeTable({
      columns: [col('method', 'Method'), col('loss', 'Loss', 'lower')],
      rows: [
        row('r1', { method: 'A', loss: '10' }),
        row('r2', { method: 'B', loss: '30' }),
        row('r3', { method: 'C', loss: '20' }),
      ],
    });
    const marks = analyzeTableHighlights(table);
    expect(marks.r1.loss).toBe('best');
    expect(marks.r2.loss).toBeNull();
    expect(marks.r3.loss).toBe('second');
    const latex = generateTableLatex(table);
    expect(latex).toContain(String.raw`A & \textbf{10} \\`);
    expect(latex).toContain(String.raw`B & 30 \\`);
    expect(latex).toContain(String.raw`C & \underline{20} \\`);
  });

  it('bolds every tied best value', () => {
    const table = makeTable({
      columns: [col('method', 'Method'), col('acc', 'Acc', 'higher')],
      rows: [
        row('r1', { method: 'A', acc: '20' }),
        row('r2', { method: 'B', acc: '20' }),
        row('r3', { method: 'C', acc: '15' }),
        row('r4', { method: 'D', acc: '10' }),
      ],
    });
    const marks = analyzeTableHighlights(table);
    expect(marks.r1.acc).toBe('best');
    expect(marks.r2.acc).toBe('best');
    expect(marks.r3.acc).toBe('second');
    expect(marks.r4.acc).toBeNull();
    const latex = generateTableLatex(table);
    expect(latex.match(/\\textbf\{20\}/g)).toHaveLength(2);
    expect(latex).toContain(String.raw`C & \underline{15} \\`);
    expect(latex).toContain(String.raw`D & 10 \\`);
  });

  it('underlines every tied second-best value', () => {
    const table = makeTable({
      columns: [col('method', 'Method'), col('acc', 'Acc', 'higher')],
      rows: [
        row('r1', { method: 'A', acc: '20' }),
        row('r2', { method: 'B', acc: '15' }),
        row('r3', { method: 'C', acc: '15' }),
        row('r4', { method: 'D', acc: '5' }),
      ],
    });
    const marks = analyzeTableHighlights(table);
    expect(marks.r1.acc).toBe('best');
    expect(marks.r2.acc).toBe('second');
    expect(marks.r3.acc).toBe('second');
    expect(marks.r4.acc).toBeNull();
    const latex = generateTableLatex(table);
    expect(latex.match(/\\underline\{15\}/g)).toHaveLength(2);
    expect(latex).toContain(String.raw`D & 5 \\`);
  });

  it('has no second-best when all values are equal', () => {
    const table = makeTable({
      columns: [col('method', 'Method'), col('acc', 'Acc', 'higher')],
      rows: [
        row('r1', { method: 'A', acc: '5' }),
        row('r2', { method: 'B', acc: '5' }),
        row('r3', { method: 'C', acc: '5' }),
      ],
    });
    const marks = analyzeTableHighlights(table);
    expect(marks.r1.acc).toBe('best');
    expect(marks.r2.acc).toBe('best');
    expect(marks.r3.acc).toBe('best');
    expect(countHighlights(marks)).toEqual({ best: 3, second: 0 });
    const latex = generateTableLatex(table);
    expect(latex.match(/\\textbf\{5\}/g)).toHaveLength(3);
    expect(latex).not.toContain(String.raw`\underline`);
  });

  it('only ranks the top two distinct values', () => {
    const table = makeTable({
      columns: [col('method', 'Method'), col('acc', 'Acc', 'higher')],
      rows: [
        row('r1', { method: 'A', acc: '30' }),
        row('r2', { method: 'B', acc: '20' }),
        row('r3', { method: 'C', acc: '10' }),
      ],
    });
    const marks = analyzeTableHighlights(table);
    expect(marks.r1.acc).toBe('best');
    expect(marks.r2.acc).toBe('second');
    expect(marks.r3.acc).toBeNull();
    const latex = generateTableLatex(table);
    expect(latex).toContain(String.raw`C & 10 \\`);
  });

  it('produces no marks at all when autoHighlight is off', () => {
    const table = makeTable({ autoHighlight: false });
    expect(analyzeTableHighlights(table)).toEqual({});
    const latex = generateTableLatex(table);
    expect(latex).not.toContain(String.raw`\textbf`);
    expect(latex).not.toContain(String.raw`\underline`);
    expect(latex).toContain(String.raw`Beta & 90.0 & 0.40 \\`);
    expect(latex).toContain(String.raw`Alpha & 80.0 & 0.50 \\`);
  });

  it('keeps bold best values but drops underlines when markSecondBest is off', () => {
    const table = makeTable({ markSecondBest: false });
    const marks = analyzeTableHighlights(table);
    const values = Object.values(marks).flatMap((rowMarks) => Object.values(rowMarks));
    expect(values.every((value) => value === null || value === 'best')).toBe(true);
    expect(marks.r2.acc).toBe('best');
    expect(marks.r2.loss).toBe('best');
    expect(marks.r3.acc).toBeNull();
    expect(marks.r1.loss).toBeNull();
    const latex = generateTableLatex(table);
    expect(latex).not.toContain(String.raw`\underline`);
    expect(latex).toContain(String.raw`Beta & \textbf{90.0} & \textbf{0.40} \\`);
    expect(latex).toContain(String.raw`Alpha & 80.0 & 0.50 \\`);
  });

  it('never ranks columns with direction none', () => {
    const table = makeTable({
      columns: [col('method', 'Method'), col('plain', 'Plain', 'none')],
      rows: [
        row('r1', { method: 'A', plain: '1' }),
        row('r2', { method: 'B', plain: '2' }),
        row('r3', { method: 'C', plain: '3' }),
      ],
    });
    expect(analyzeTableHighlights(table)).toEqual({});
    const latex = generateTableLatex(table);
    expect(latex).not.toContain(String.raw`\textbf`);
    expect(latex).not.toContain(String.raw`\underline`);
  });

  it('handles ± uncertainty cells using the leading number', () => {
    const table = makeTable({
      columns: [col('method', 'Method'), col('acc', 'Accuracy (%)', 'higher')],
      rows: [
        row('r1', { method: 'A', acc: '82.4 ± 0.3' }),
        row('r2', { method: 'B', acc: '81.2 ± 0.5' }),
        row('r3', { method: 'C', acc: '81.2 ± 0.1' }),
      ],
    });
    const marks = analyzeTableHighlights(table);
    expect(marks.r1.acc).toBe('best');
    expect(marks.r2.acc).toBe('second');
    expect(marks.r3.acc).toBe('second');
    const latex = generateTableLatex(table);
    expect(latex).toContain(String.raw`A & \textbf{82.4 $\pm$ 0.3} \\`);
    expect(latex).toContain(String.raw`B & \underline{81.2 $\pm$ 0.5} \\`);
    expect(latex).toContain(String.raw`C & \underline{81.2 $\pm$ 0.1} \\`);
  });

  it('excludes blank, dash, N/A and non-numeric cells from ranking', () => {
    const table = makeTable({
      columns: [col('method', 'Method'), col('acc', 'Acc', 'higher')],
      rows: [
        row('r1', { method: 'A', acc: '—' }),
        row('r2', { method: 'B', acc: 'N/A' }),
        row('r3', { method: 'C', acc: '-' }),
        row('r4', { method: 'D', acc: '12.3' }),
        row('r5', { method: 'E', acc: '9.9' }),
        row('r6', { method: 'F', acc: 'TBD' }),
        row('r7', { method: 'G', acc: '' }),
      ],
    });
    const marks = analyzeTableHighlights(table);
    expect(marks.r1.acc).toBeNull();
    expect(marks.r2.acc).toBeNull();
    expect(marks.r3.acc).toBeNull();
    expect(marks.r4.acc).toBe('best');
    expect(marks.r5.acc).toBe('second');
    expect(marks.r6.acc).toBeNull();
    expect(marks.r7.acc).toBeNull();
    const latex = generateTableLatex(table);
    expect(latex).toContain(String.raw`A & — \\`);
    expect(latex).toContain(String.raw`B & N/A \\`);
    expect(latex).toContain(String.raw`C & - \\`);
    expect(latex).toContain(String.raw`D & \textbf{12.3} \\`);
    expect(latex).toContain(String.raw`E & \underline{9.9} \\`);
    expect(latex).toContain(String.raw`F & TBD \\`);
    expect(latex).not.toContain(String.raw`\textbf{—}`);
    expect(latex).not.toContain(String.raw`\underline{N/A}`);
  });

  it('parses comma separators and units of numeric cells', () => {
    const table = makeTable({
      columns: [col('method', 'Method'), col('acc', 'Acc', 'higher')],
      rows: [
        row('r1', { method: 'A', acc: '1,234.5' }),
        row('r2', { method: 'B', acc: '999.9' }),
        row('r3', { method: 'C', acc: '48.6%' }),
        row('r4', { method: 'D', acc: '~1,000.0' }),
      ],
    });
    const marks = analyzeTableHighlights(table);
    expect(marks.r1.acc).toBe('best');
    expect(marks.r2.acc).toBeNull();
    expect(marks.r3.acc).toBeNull();
    expect(marks.r4.acc).toBe('second');
    const latex = generateTableLatex(table);
    expect(latex).toContain(String.raw`A & \textbf{1,234.5} \\`);
    expect(latex).toContain(String.raw`D & \underline{\textasciitilde{}1,000.0} \\`);
  });
});

describe('captions, labels and escaping', () => {
  it('escapes caption and label text', () => {
    const latex = generateTableLatex(
      makeTable({ label: 'tab:a_b&c', caption: 'R&D: 100% ± 5 {x} ~ ^ _ # $ \\ end' }),
    );
    expect(latex).toContain(
      String.raw`\caption{R\&D: 100\% $\pm$ 5 \{x\} \textasciitilde{} \textasciicircum{} \_ \# \$ \textbackslash{} end}`,
    );
    expect(latex).toContain(String.raw`\label{tab:a\_b\&c}`);
  });

  it('omits an empty label', () => {
    const latex = generateTableLatex(makeTable({ label: '' }));
    expect(latex).not.toContain(String.raw`\label{`);
    expect(lines(latex)[2]).toContain(String.raw`\caption{A sample table.}`);
    expect(lines(latex)[3]).toBe(String.raw`\begin{tabular}{lcc}`);
  });

  it('omits a whitespace-only label and trims caption whitespace', () => {
    const latex = generateTableLatex(makeTable({ label: '   ', caption: '  First line\nsecond line  ' }));
    expect(latex).not.toContain(String.raw`\label{`);
    expect(latex).toContain(String.raw`\caption{First line second line}`);
  });

  it('emits an empty caption argument when caption is blank', () => {
    const latex = generateTableLatex(makeTable({ caption: '   ' }));
    expect(lines(latex)[2]).toBe(String.raw`\caption{}`);
  });

  it('escapes special characters inside body cells', () => {
    const table = makeTable({
      columns: [col('method', 'Method'), col('acc', 'Acc', 'higher')],
      rows: [
        row('r1', { method: String.raw`R&D_100% #1 $x$ {a} ~ ^ \ end`, acc: '5' }),
        row('r2', { method: 'Beta', acc: '9' }),
      ],
    });
    const latex = generateTableLatex(table);
    expect(latex).toContain(
      String.raw`R\&D\_100\% \#1 \$x\$ \{a\} \textasciitilde{} \textasciicircum{} \textbackslash{} end & \underline{5} \\`,
    );
    expect(latex).toContain(String.raw`Beta & \textbf{9} \\`);
  });
});

describe('structure, determinism and arbitrary tables', () => {
  it('is deterministic with clean newlines and no trailing newline', () => {
    const table = makeTable();
    const first = generateTableLatex(table);
    const second = generateTableLatex(table);
    expect(first).toBe(second);
    expect(first.endsWith('\n')).toBe(false);
    expect(first.startsWith(String.raw`\begin{table*}[t]` + '\n')).toBe(true);
    expect(first.endsWith(String.raw`\end{table*}`)).toBe(true);
    expect(first).not.toMatch(/\n\n/);
    expect(first).not.toMatch(/[ \t]+\n/);
  });

  it('keeps caption, label, tabular and rules in the reference order', () => {
    const ls = lines(generateTableLatex(makeTable()));
    expect(ls[0]).toBe(String.raw`\begin{table*}[t]`);
    expect(ls[1]).toBe(String.raw`\centering`);
    expect(ls[2]).toBe(String.raw`\caption{A sample table.}`);
    expect(ls[3]).toBe(String.raw`\label{tab:test}`);
    expect(ls[4]).toBe(String.raw`\begin{tabular}{lcc}`);
    expect(ls[5]).toBe(String.raw`\toprule`);
    expect(ls[6]).toBe(String.raw`Method & Accuracy (\%) $\uparrow$ & Loss $\downarrow$ \\`);
    expect(ls[7]).toBe(String.raw`\midrule`);
    expect(ls[8]).toBe(String.raw`Alpha & 80.0 & \underline{0.50} \\`);
    expect(ls[9]).toBe(String.raw`Beta & \textbf{90.0} & \textbf{0.40} \\`);
    expect(ls[10]).toBe(String.raw`Gamma & \underline{85.0} & 0.60 \\`);
    expect(ls[11]).toBe(String.raw`\bottomrule`);
    expect(ls[12]).toBe(String.raw`\end{tabular}`);
    expect(ls[13]).toBe(String.raw`\end{table*}`);
  });

  it('uses & as the cell separator and ends every row with a line break', () => {
    const table = makeTable();
    const ls = lines(generateTableLatex(table));
    const rowLines = ls.filter((line) => line.endsWith(String.raw` \\`) && line.includes(' & '));
    expect(rowLines).toHaveLength(4);
    for (const line of rowLines) {
      expect(line.split(' & ')).toHaveLength(table.columns.length);
    }
  });

  it('supports tables without rows', () => {
    const ls = lines(generateTableLatex(makeTable({ rows: [] })));
    expect(ls).toHaveLength(11);
    expect(ls[5]).toBe(String.raw`\toprule`);
    expect(ls[6]).toBe(String.raw`Method & Accuracy (\%) $\uparrow$ & Loss $\downarrow$ \\`);
    expect(ls[7]).toBe(String.raw`\midrule`);
    expect(ls[8]).toBe(String.raw`\bottomrule`);
    expect(ls[9]).toBe(String.raw`\end{tabular}`);
  });

  it('supports grid tables without rows', () => {
    const ls = lines(generateTableLatex(makeTable({ rows: [], style: 'grid' })));
    expect(ls[4]).toBe(String.raw`\begin{tabular}{|l|c|c|}`);
    expect(ls[5]).toBe(String.raw`\hline`);
    expect(ls[6]).toBe(headerLine(ls.join('\n')));
    expect(ls[7]).toBe(String.raw`\hline`);
    expect(ls[8]).toBe(String.raw`\end{tabular}`);
  });

  it('degrades gracefully for tables without columns', () => {
    const booktabs = lines(generateTableLatex(makeTable({ columns: [], rows: [] })));
    expect(booktabs[4]).toBe(String.raw`\begin{tabular}{l}`);
    expect(booktabs[5]).toBe(String.raw`\toprule`);
    expect(booktabs[6]).toBe(String.raw`\bottomrule`);
    expect(booktabs[7]).toBe(String.raw`\end{tabular}`);
    const grid = lines(generateTableLatex(makeTable({ columns: [], rows: [], style: 'grid' })));
    expect(grid[4]).toBe(String.raw`\begin{tabular}{|l|}`);
    expect(grid[5]).toBe(String.raw`\hline`);
    expect(grid[6]).toBe(String.raw`\end{tabular}`);
  });

  it('builds column specs from alignments with the first column always left', () => {
    const columns = [
      col('method', 'Method', 'none', 'right'),
      col('a', 'A', 'higher', 'left'),
      col('b', 'B', 'lower'),
      col('c', 'C', 'none', 'right'),
    ];
    expect(buildColumnSpec(columns, 'booktabs')).toBe('llcr');
    expect(buildColumnSpec(columns, 'grid')).toBe('|l|l|c|r|');
    const latex = generateTableLatex(
      makeTable({ columns, rows: [row('r1', { method: 'M', a: '1', b: '2', c: '3' })] }),
    );
    expect(latex).toContain(String.raw`\begin{tabular}{llcr}`);
  });

  it('works for arbitrary new tables such as Experiment exports', () => {
    const table: PaperTable = {
      id: 'tab-exp',
      projectId: 'proj-new',
      label: 'tab:ablation',
      caption: 'Ablation on the anchor bank.',
      columns: [
        col('method', 'Setting'),
        col('miou', 'mIoU (%)', 'higher', 'center'),
        col('latency', 'Latency (ms)', 'lower', 'right'),
      ],
      rows: [
        row('r1', { method: 'Baseline', miou: '40.1', latency: '12.4' }),
        row('r2', { method: '+ Anchor bank', miou: '44.1', latency: '14.8' }),
        row('r3', { method: '+ Bidirectional refinement', miou: '46.0', latency: '17.2' }),
      ],
      placement: 'table',
      style: 'grid',
      autoHighlight: true,
      markSecondBest: true,
      updatedAt: '2026-02-01T00:00:00.000Z',
    };
    const latex = generateTableLatex(table);
    expect(latex.startsWith(String.raw`\begin{table}` + '\n')).toBe(true);
    expect(latex).toContain(String.raw`\begin{tabular}{|l|c|r|}`);
    expect(latex).toContain(String.raw`\caption{Ablation on the anchor bank.}`);
    expect(latex).toContain(String.raw`\label{tab:ablation}`);
    expect(latex).toContain(String.raw`Setting & mIoU (\%) $\uparrow$ & Latency (ms) $\downarrow$ \\`);
    expect(latex).toContain(String.raw`Baseline & 40.1 & \textbf{12.4} \\`);
    expect(latex).toContain(String.raw`+ Anchor bank & \underline{44.1} & \underline{14.8} \\`);
    expect(latex).toContain(String.raw`+ Bidirectional refinement & \textbf{46.0} & 17.2 \\`);
    expect(latex.trimEnd().endsWith(String.raw`\end{table}`)).toBe(true);
  });
});
