import { describe, expect, it } from 'vitest';
import type { SourcePatch, SourceRange } from './visualContracts';
import {
  buildSourceTablePatches,
  classifyMetricHeader,
  computeHighlights,
  escapeSourceTableText,
  existingHighlightMark,
  getDirectionConfirmations,
  getEffectiveColumnDirection,
  highlightKey,
  inferMetricDirection,
  parseHighlightKey,
  parseSourceTable,
  parseSourceTableNumber,
  renderSourceTableCell,
  renderSourceTableCellWithFlags,
  sourcePatchesSignature,
  uncertainDirectionColumns,
  type SourceTableModel,
  type SourceTableObjectRef,
} from './latexTables';

/* ----------------------------- Test helpers ----------------------------- */

function makeTable(opts: {
  env?: 'table' | 'table*';
  colSpec: string;
  header?: string;
  rows: string[];
  rules?: 'booktabs' | 'hline' | 'none';
  caption?: string | null;
  label?: string | null;
  prefix?: string;
  suffix?: string;
}): string {
  const env = opts.env ?? 'table';
  const rules = opts.rules ?? 'booktabs';
  const out: string[] = [];
  if (opts.prefix) out.push(opts.prefix);
  out.push(`\\begin{${env}}[t]`);
  out.push('\\centering');
  if (opts.caption !== null) out.push(`\\caption{${opts.caption ?? 'Test caption.'}}`);
  if (opts.label !== null) out.push(`\\label{${opts.label ?? 'tab:test'}}`);
  out.push(`\\begin{tabular}{${opts.colSpec}}`);
  if (rules === 'booktabs') out.push('\\toprule');
  else if (rules === 'hline') out.push('\\hline');
  if (opts.header) {
    out.push(opts.header);
    if (rules === 'booktabs') out.push('\\midrule');
    else if (rules === 'hline') out.push('\\hline');
  }
  for (const row of opts.rows) {
    out.push(row);
    if (rules === 'hline') out.push('\\hline');
  }
  if (rules === 'booktabs') out.push('\\bottomrule');
  out.push('\\end{tabular}');
  out.push(`\\end{${env}}`);
  if (opts.suffix) out.push(opts.suffix);
  return out.join('\n');
}

function findTableEnv(content: string): { start: number; end: number; env: string } {
  const match = /\\begin\{(table\*?)\}/.exec(content);
  if (!match) throw new Error('fixture has no table env');
  const env = match[1];
  const start = match.index;
  const endToken = `\\end{${env}}`;
  const end = content.indexOf(endToken, start) + endToken.length;
  return { start, end, env };
}

function parseFixture(content: string, objectExtra: Record<string, unknown> = {}): SourceTableModel | null {
  let start: number;
  let end: number;
  try {
    ({ start, end } = findTableEnv(content));
  } catch {
    return null;
  }
  return parseSourceTable({
    projectId: 'proj-test',
    file: 'main.tex',
    content,
    object: { start, end, ...objectExtra } as SourceTableObjectRef,
  });
}

function mustParse(content: string, objectExtra: Record<string, unknown> = {}): SourceTableModel {
  const model = parseFixture(content, objectExtra);
  if (!model) throw new Error('expected table model');
  return model;
}

function applyPatches(content: string, patches: SourcePatch[]): string {
  let text = content;
  for (const patch of [...patches].sort((a, b) => b.start - a.start || b.end - a.end)) {
    expect(text.slice(patch.start, patch.end)).toBe(patch.originalText);
    text = text.slice(0, patch.start) + patch.newText + text.slice(patch.end);
  }
  return text;
}

function rowRaw(content: string, row: { range: SourceRange }): string {
  return content.slice(row.range.start, row.range.end);
}

function lineColAt(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, offset);
  return {
    line: before.split('\n').length,
    column: offset - (before.lastIndexOf('\n') + 1) + 1,
  };
}

function expectRangeMatches(content: string, range: SourceRange, expectedText: string): void {
  expect(content.slice(range.start, range.end)).toBe(expectedText);
  expect({ line: range.startLine, column: range.startColumn }).toEqual(lineColAt(content, range.start));
  expect({ line: range.endLine, column: range.endColumn }).toEqual(lineColAt(content, range.end));
}

function cellAt(model: SourceTableModel, row: number, col: number) {
  const cell = model.rows.find((item) => item.index === row)?.cells.find((item) => item.col === col);
  if (!cell) throw new Error(`missing cell (${row},${col})`);
  return cell;
}

/* ----------------------------- Fixtures ----------------------------- */

const GEO_CAPTION = String.raw`Zero-shot semantic segmentation on remote sensing benchmarks. Best results are shown in \textbf{bold}; second-best are \underline{underlined}. All numbers are simulated demo data.`;

/** Mirrors the GeoAnchor table in main.tex (plain numeric values, booktabs, arrows, \\%). */
const GEO_PLAIN = makeTable({
  env: 'table*',
  colSpec: 'lcccc',
  caption: GEO_CAPTION,
  label: 'tab:main-results',
  prefix: 'Some prose before the float.\n\n% >>> EasyTex table:main-results',
  suffix: '% <<< EasyTex table:main-results\n\nSome prose after the float.',
  header: String.raw`Method & mIoU (\%) $\uparrow$ & OA (\%) $\uparrow$ & Params (M) $\downarrow$ & FPS $\uparrow$ \\`,
  rows: [
    String.raw`MaskCLIP (ViT-B/16) & 39.4 & 75.1 & 86.2 & 24.3 \\`,
    String.raw`SCLIP (ViT-B/16) & 42.8 & 77.6 & 86.2 & 23.9 \\`,
    String.raw`CLIPSeg (ViT-B/16) & 36.2 & 72.4 & 62.1 & 28.4 \\`,
    String.raw`GeoAnchor (ViT-B/16) & 48.6 & 81.2 & 92.4 & 21.8 \\`,
    String.raw`GeoAnchor (ViT-L/14) & 52.3 & 83.7 & 308.1 & 9.6 \\`,
  ],
});

/** GeoAnchor table with the best/second marks that auto-highlighting would produce. */
const GEO_STYLED = makeTable({
  env: 'table*',
  colSpec: 'lcccc',
  caption: GEO_CAPTION,
  label: 'tab:main-results',
  prefix: 'Intro paragraph.\n\n% >>> EasyTex table:main-results',
  suffix: '% <<< EasyTex table:main-results',
  header: String.raw`Method & mIoU (\%) $\uparrow$ & OA (\%) $\uparrow$ & Params (M) $\downarrow$ & FPS $\uparrow$ \\`,
  rows: [
    String.raw`MaskCLIP (ViT-B/16) & 39.4 & 75.1 & \underline{86.2} & \underline{24.3} \\`,
    String.raw`SCLIP (ViT-B/16) & 42.8 & 77.6 & \underline{86.2} & 23.9 \\`,
    String.raw`CLIPSeg (ViT-B/16) & 36.2 & 72.4 & \textbf{62.1} & \textbf{28.4} \\`,
    String.raw`GeoAnchor (ViT-B/16) & \underline{48.6} & \underline{81.2} & 92.4 & 21.8 \\`,
    String.raw`GeoAnchor (ViT-L/14) & \textbf{52.3} & \textbf{83.7} & 308.1 & 9.6 \\`,
  ],
});

/** Small table: Score max (metric-name heuristic), Cost min (inferred from arrow). */
const SMALL_TABLE = makeTable({
  colSpec: 'lcc',
  caption: 'Small metrics table.',
  label: 'tab:small',
  header: String.raw`Method & Score (\%) & Cost $\downarrow$ \\`,
  rows: [
    String.raw`Alpha & 10.0 & 5.0 \\`,
    String.raw`Beta & 30.0 & 4.0 \\`,
    String.raw`Gamma & 20.0 & 3.0 \\`,
  ],
});

/** Ties, missing tokens, a text column and negative/percent/comma/± values. */
const TIES_TABLE = makeTable({
  colSpec: 'lccc',
  header: String.raw`Method & Acc & Loss $\downarrow$ & Note \\`,
  rows: [
    String.raw`A & 10 & 0.5 & x \\`,
    String.raw`B & 10 & 0.3 & y \\`,
    String.raw`C & 5 & 0.3 & z \\`,
    String.raw`D & — & 0.9 & w \\`,
    String.raw`E & N/A & — & v \\`,
    String.raw`F & & 0.1 & u \\`,
  ],
});

/* ============================================================
 * parseSourceTable — GeoAnchor reference tables
 * ============================================================ */

describe('parseSourceTable — GeoAnchor reference table', () => {
  it('parses the plain GeoAnchor table (booktabs, table*, arrows, percentages)', () => {
    const model = mustParse(GEO_PLAIN);
    expect(model.editability).toBe('full');
    expect(model.readonlyReasons).toEqual([]);
    expect(model.envName).toBe('table*');
    expect(model.rules).toBe('booktabs');
    expect(model.colSpec).toBe('lcccc');
    expect(model.tableLabel).toBe('tab:main-results');
    expect(model.tableObjectId).toBe('table:main-results');
    expect(model.sourceVersion).toBe('');
    expect(model.projectId).toBe('proj-test');
    expect(model.file).toBe('main.tex');
    expect(model.caption).toBe(
      'Zero-shot semantic segmentation on remote sensing benchmarks. Best results are shown in bold; second-best are underlined. All numbers are simulated demo data.',
    );
    // Exact ranges.
    expectRangeMatches(GEO_PLAIN, model.tableRange, model.raw);
    expect(model.raw.startsWith('\\begin{table*}[t]')).toBe(true);
    expect(model.raw.endsWith('\\end{table*}')).toBe(true);
    expectRangeMatches(GEO_PLAIN, model.tabularRange, GEO_PLAIN.slice(model.tabularRange.start, model.tabularRange.end));
    expect(GEO_PLAIN.slice(model.tabularRange.start, model.tabularRange.end).startsWith('\\begin{tabular}{lcccc}')).toBe(true);
    expectRangeMatches(GEO_PLAIN, model.colSpecRange, 'lcccc');
    // Prefix/suffix prose and markers are outside the table range.
    expect(GEO_PLAIN.slice(0, model.tableRange.start)).toContain('% >>> EasyTex table:main-results');
    expect(GEO_PLAIN.slice(model.tableRange.end)).toContain('% <<< EasyTex table:main-results');
    // Rows.
    expect(model.rows).toHaveLength(6);
    expect(model.rows.map((row) => row.kind)).toEqual(['header', 'data', 'data', 'data', 'data', 'data']);
    expect(model.rows.map((row) => row.index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(model.rows[0].cells.map((cell) => cell.value)).toEqual(['Method', 'mIoU (%) ↑', 'OA (%) ↑', 'Params (M) ↓', 'FPS ↑']);
    for (const cell of model.rows[0].cells) {
      expect(cell.editable).toBe(false);
      expect(cell.kind).toBe('text');
      expectRangeMatches(GEO_PLAIN, cell.range, cell.raw);
    }
    // Cells keep exact padding in raw while value is trimmed/decoded.
    const firstData = model.rows[1].cells;
    expect(firstData.map((cell) => cell.raw)).toEqual(['MaskCLIP (ViT-B/16) ', ' 39.4 ', ' 75.1 ', ' 86.2 ', ' 24.3 ']);
    expect(firstData.map((cell) => cell.value)).toEqual(['MaskCLIP (ViT-B/16)', '39.4', '75.1', '86.2', '24.3']);
    expect(firstData.map((cell) => cell.kind)).toEqual(['text', 'number', 'number', 'number', 'number']);
    expect(firstData.every((cell) => cell.editable)).toBe(true);
    for (const row of model.rows.slice(1)) {
      const raw = rowRaw(GEO_PLAIN, row);
      expectRangeMatches(GEO_PLAIN, row.range, raw);
      expect(raw.endsWith('\\\\')).toBe(true);
      for (const cell of row.cells) expectRangeMatches(GEO_PLAIN, cell.range, cell.raw);
    }
    // Columns + inferred directions.
    expect(model.columns.map((column) => column.align)).toEqual(['l', 'c', 'c', 'c', 'c']);
    expect(model.columns.map((column) => column.headerText)).toEqual(['Method', 'mIoU (%) ↑', 'OA (%) ↑', 'Params (M) ↓', 'FPS ↑']);
    expect(model.columns.map((column) => column.direction)).toEqual(['none', 'max', 'max', 'min', 'max']);
    expect(model.columns.map((column) => column.directionSource)).toEqual(['default', 'inferred', 'inferred', 'inferred', 'inferred']);
  });

  it('parses the styled GeoAnchor table, preserving existing bold/underline wrappers', () => {
    const model = mustParse(GEO_STYLED);
    expect(model.editability).toBe('full');
    expect(cellAt(model, 1, 3)).toMatchObject({ value: '86.2', kind: 'number', bold: false, underline: true, editable: true });
    expect(cellAt(model, 1, 3).raw).toBe(' \\underline{86.2} ');
    expect(cellAt(model, 3, 3)).toMatchObject({ value: '62.1', kind: 'number', bold: true, underline: false });
    expect(cellAt(model, 5, 1)).toMatchObject({ value: '52.3', kind: 'number', bold: true, underline: false });
    expect(cellAt(model, 4, 1)).toMatchObject({ value: '48.6', kind: 'number', bold: false, underline: true });
    expect(cellAt(model, 2, 4)).toMatchObject({ value: '23.9', kind: 'number', bold: false, underline: false });
  });

  it('accepts ParsedFloatObject / MappedFloatGeometry metadata and imprecise ranges', () => {
    const env = findTableEnv(SMALL_TABLE);
    const range: SourceRange = {
      file: 'main.tex',
      start: env.start,
      end: env.end,
      startLine: lineColAt(SMALL_TABLE, env.start).line,
      startColumn: lineColAt(SMALL_TABLE, env.start).column,
      endLine: lineColAt(SMALL_TABLE, env.end).line,
      endColumn: lineColAt(SMALL_TABLE, env.end).column,
    };
    // ParsedFloatObject-shaped object: caption.plain / label.name / id / sourceVersion are preferred.
    const parsedLike = {
      id: 'obj-table-7',
      type: 'table',
      projectId: 'proj-test',
      file: 'main.tex',
      range,
      sourceVersion: 'fp-abc',
      raw: SMALL_TABLE.slice(env.start, env.end),
      envName: 'table',
      columns: 'single',
      placement: 't',
      placementRaw: '[t]',
      caption: { id: 'cap-1', type: 'caption', text: 'Raw \textbf{caption}', plain: 'Plain caption from parser' },
      label: { id: 'lbl-1', type: 'label', name: 'tab:from-object' },
      centering: true,
      capabilities: [],
      ordinal: 1,
      warnings: [],
      confidence: 'high',
    };
    const fromParsed = parseSourceTable({ projectId: 'proj-test', file: 'main.tex', content: SMALL_TABLE, object: parsedLike as unknown as SourceTableObjectRef });
    expect(fromParsed).not.toBeNull();
    expect(fromParsed!.tableObjectId).toBe('obj-table-7');
    expect(fromParsed!.tableLabel).toBe('tab:from-object');
    expect(fromParsed!.caption).toBe('Plain caption from parser');
    expect(fromParsed!.sourceVersion).toBe('fp-abc');

    // MappedFloatGeometry-shaped object: objectId / sourceRange / sourceFile / captionText.
    const mappedLike = {
      objectId: 'mapped-table-1',
      type: 'table',
      mapped: true,
      label: 'tab:mapped',
      captionText: 'Mapped caption',
      captionRaw: 'Mapped \textbf{caption}',
      envName: 'table',
      placementRaw: '[t]',
      centering: true,
      sourceFile: 'main.tex',
      sourceRange: range,
      page: 1,
      pages: [1],
      rect: { x: 0, y: 0, width: 100, height: 100 },
      fragments: [],
      column: 'single',
      sourceColumns: 'single',
      measured: { fullWidth: 100, fullHeight: 100 },
      placement: 't',
      confidence: 'high',
      confidenceScore: 1,
      ambiguous: false,
      method: 'table+sync',
      warnings: [],
    };
    const fromMapped = parseSourceTable({ projectId: 'proj-test', file: 'main.tex', content: SMALL_TABLE, object: mappedLike });
    expect(fromMapped).not.toBeNull();
    expect(fromMapped!.tableObjectId).toBe('mapped-table-1');
    expect(fromMapped!.tableLabel).toBe('tab:mapped');
    expect(fromMapped!.caption).toBe('Mapped caption');

    // Imprecise range (only the tabular slice) still resolves the enclosing float via overlap.
    const tabStart = SMALL_TABLE.indexOf('\\begin{tabular}');
    const tabEnd = SMALL_TABLE.indexOf('\\end{tabular}') + '\\end{tabular}'.length;
    const imprecise = parseSourceTable({
      projectId: 'proj-test',
      file: 'main.tex',
      content: SMALL_TABLE,
      object: { start: tabStart, end: tabEnd, id: 'imprecise-1' },
    });
    expect(imprecise).not.toBeNull();
    expect(imprecise!.tableRange.start).toBe(SMALL_TABLE.indexOf('\\begin{table}'));
    expect(imprecise!.raw.startsWith('\\begin{table}[t]')).toBe(true);
    expect(imprecise!.rows).toHaveLength(4);
  });

  it('supports single-column table env, caption/label extraction and fallback ids', () => {
    const env = findTableEnv(SMALL_TABLE);
    const fallback = mustParse(SMALL_TABLE, { label: 'tab:fallback', start: env.start, end: env.end });
    expect(fallback.tableObjectId).toBe('table:fallback');
    expect(fallback.tableLabel).toBe('tab:fallback');
    expect(fallback.envName).toBe('table');
    // Without label metadata the label is parsed from the float.
    expect(mustParse(SMALL_TABLE).tableLabel).toBe('tab:small');
    // Id derived from the env start when no label exists anywhere.
    const noLabel = makeTable({ colSpec: 'lc', caption: null, label: null, header: String.raw`A & B \\`, rows: [String.raw`x & 1 \\`] });
    const model = mustParse(noLabel);
    expect(model.tableLabel).toBeUndefined();
    expect(model.caption).toBeUndefined();
    expect(model.tableObjectId).toBe(`source-table-${findTableEnv(noLabel).start}`);
    expect('tableLabel' in model).toBe(false);
    expect('caption' in model).toBe(false);
    // Caption formatting/escapes are decoded for display; label is parsed from the float.
    const captioned = makeTable({
      colSpec: 'lc',
      caption: String.raw`A \textbf{bold} caption with 100\% and ± noise (\emph{ok}).`,
      label: 'tab:decoded',
      header: String.raw`H1 & H2 \\`,
      rows: [String.raw`x & 1 \\`],
    });
    const decoded = mustParse(captioned);
    expect(decoded.caption).toBe('A bold caption with 100% and ± noise (ok).');
    expect(decoded.tableLabel).toBe('tab:decoded');
  });

  it('parses hline grid tables with vertical bars, alignments and \\\\[2pt] / \\\\* spacing', () => {
    const grid = makeTable({
      colSpec: '|l|c|r|',
      rules: 'hline',
      header: String.raw`Method & Acc & Loss \\`,
      rows: [
        String.raw`Alpha & 10 & 0.5 \\[2pt]`,
        String.raw`Beta & 20 & 0.4 \\*`,
      ],
    });
    const model = mustParse(grid);
    expect(model.editability).toBe('full');
    expect(model.rules).toBe('hline');
    expect(model.colSpec).toBe('|l|c|r|');
    expect(model.columns.map((column) => column.align)).toEqual(['l', 'c', 'r']);
    expect(model.rows.map((row) => row.kind)).toEqual(['header', 'data', 'data']);
    expect(rowRaw(grid, model.rows[1]).endsWith('\\\\[2pt]')).toBe(true);
    expect(rowRaw(grid, model.rows[2]).endsWith('\\\\*')).toBe(true);
    expect(cellAt(model, 1, 1)).toMatchObject({ value: '10', kind: 'number', editable: true });
    expect(cellAt(model, 2, 2)).toMatchObject({ value: '0.4', kind: 'number', editable: true });
    // Row-2 range includes the optional spacing argument; cells end before the terminator.
    expectRangeMatches(grid, model.rows[1].range, rowRaw(grid, model.rows[1]));
    expect(grid.slice(model.rows[1].cells[2].range.end, model.rows[1].range.end)).toBe('\\\\[2pt]');
  });

  it('detects no-rules tables and mixed booktabs+hline tables', () => {
    const noRules = makeTable({
      colSpec: 'lc',
      rules: 'none',
      header: String.raw`H1 & H2 \\`,
      rows: [String.raw`A & 1 \\`, String.raw`B & 2 \\`],
    });
    const plain = mustParse(noRules);
    expect(plain.rules).toBe('none');
    expect(plain.editability).toBe('full');
    expect(plain.rows.map((row) => row.kind)).toEqual(['header', 'data', 'data']);

    const mixed = [
      String.raw`\begin{table}`,
      String.raw`\begin{tabular}{lc}`,
      String.raw`\toprule`,
      String.raw`H1 & H2 \\`,
      String.raw`\hline`,
      String.raw`A & 1 \\`,
      String.raw`B & 2 \\`,
      String.raw`\bottomrule`,
      String.raw`\end{tabular}`,
      String.raw`\end{table}`,
    ].join('\n');
    const mixedModel = mustParse(mixed);
    expect(mixedModel.rules).toBe('mixed');
    expect(mixedModel.editability).toBe('full');
    expect(mixedModel.rows.map((row) => row.kind)).toEqual(['header', 'data', 'data']);
  });

  it('infers directions from arrows and defaults numeric columns to max', () => {
    const table = makeTable({
      colSpec: 'lcccccc',
      header: String.raw`Method & Up & Down & GlyphUp & GlyphDown & Both & Plain \\`,
      rows: [
        String.raw`H & $\uparrow$ & $\downarrow$ & ↑ & ↓ & ↑↓ & x \\`,
        String.raw`A & 1 & 2 & 3 & 4 & 5 & 6 \\`,
      ],
    });
    // Header row above is 'H & ...' and the first data row is A; let's restructure: the arrow labels must be in the header.
    void table;
    const proper = makeTable({
      colSpec: 'lcccccc',
      header: String.raw`Method & Up $\uparrow$ & Down $\downarrow$ & GlyphUp ↑ & GlyphDown ↓ & Both ↑↓ & Plain \\`,
      rows: [
        String.raw`A & 1 & 2 & 3 & 4 & 5 & 6 \\`,
        String.raw`B & 2 & 1 & 4 & 3 & 6 & 7 \\`,
      ],
    });
    const model = mustParse(proper);
    expect(model.columns.map((column) => column.direction)).toEqual(['none', 'max', 'min', 'max', 'min', 'max', 'max']);
    expect(model.columns.map((column) => column.directionSource)).toEqual([
      'default', 'inferred', 'inferred', 'inferred', 'inferred', 'default', 'default',
    ]);
    expect(model.columns.map((column) => column.headerText)).toEqual([
      'Method', 'Up ↑', 'Down ↓', 'GlyphUp ↑', 'GlyphDown ↓', 'Both ↑↓', 'Plain',
    ]);
    // Arrow on a text-only column is still inferred, but there is nothing to rank.
    const textArrow = makeTable({
      colSpec: 'll',
      header: String.raw`Name $\uparrow$ & Note \\`,
      rows: [String.raw`A & x \\`, String.raw`B & y \\`],
    });
    const textModel = mustParse(textArrow);
    expect(textModel.columns[0]).toMatchObject({ direction: 'max', directionSource: 'inferred' });
    expect(textModel.columns[1]).toMatchObject({ direction: 'none', directionSource: 'default' });
    expect(Object.values(computeHighlights(textModel)).every((mark) => mark === 'none')).toBe(true);
  });

  it('parses managed wrappers, escapes, numbers and empty cells', () => {
    const cells = makeTable({
      colSpec: 'lc',
      header: String.raw`Name & Value \\`,
      rows: [
        String.raw`Both & \underline{\textbf{39.4}} \\`,
        String.raw`Bold & \textbf{40.1} \\`,
        String.raw`Under & \underline{41.1} \\`,
        String.raw`Nested & \textbf{\underline{42.1}} \\`,
        String.raw`DoubleBold & \textbf{\textbf{43.1}} \\`,
        String.raw`Escapes & R\&D 100\% \_ \# \$ \{a\} \\`,
        String.raw`Specials & \textasciitilde{}x \textasciicircum{}y \textbackslash{}z \\`,
        String.raw`Percent & 48.6\% \\`,
        String.raw`Comma & 1,234.5 \\`,
        String.raw`Negative & -2.5 \\`,
        String.raw`PlusMinus & 82.4 ± 0.3 \\`,
        String.raw`Empty & \\`,
      ],
    });
    const model = mustParse(cells);
    expect(model.editability).toBe('full');
    expect(model.readonlyReasons).toEqual([]);
    expect(cellAt(model, 1, 1)).toMatchObject({ value: '39.4', kind: 'number', bold: true, underline: true, editable: true });
    expect(cellAt(model, 1, 1).raw).toBe(' \\underline{\\textbf{39.4}} ');
    expect(cellAt(model, 2, 1)).toMatchObject({ value: '40.1', kind: 'number', bold: true, underline: false });
    expect(cellAt(model, 3, 1)).toMatchObject({ value: '41.1', kind: 'number', bold: false, underline: true });
    expect(cellAt(model, 4, 1)).toMatchObject({ value: '42.1', kind: 'number', bold: true, underline: true });
    expect(cellAt(model, 5, 1)).toMatchObject({ value: '43.1', kind: 'number', bold: true, underline: false });
    expect(cellAt(model, 6, 1)).toMatchObject({ value: 'R&D 100% _ # $ {a}', kind: 'text', editable: true });
    expect(cellAt(model, 7, 1)).toMatchObject({ value: String.raw`~x ^y \z`, kind: 'text', editable: true });
    expect(cellAt(model, 8, 1)).toMatchObject({ value: '48.6%', kind: 'number' });
    expect(cellAt(model, 9, 1)).toMatchObject({ value: '1,234.5', kind: 'number' });
    expect(cellAt(model, 10, 1)).toMatchObject({ value: '-2.5', kind: 'number' });
    expect(cellAt(model, 11, 1)).toMatchObject({ value: '82.4 ± 0.3', kind: 'number' });
    expect(cellAt(model, 12, 1)).toMatchObject({ value: '', kind: 'empty', editable: true });
    // First data column is text and therefore non-managed; Value column is numeric.
    expect(model.columns[0].direction).toBe('none');
    expect(model.columns[1].direction).toBe('max');
  });

  it('keeps comments between rows editable and preserves them untouched', () => {
    const commented = [
      String.raw`\begin{table}`,
      String.raw`\begin{tabular}{lc}`,
      String.raw`\toprule`,
      '% header comment',
      String.raw`H1 & H2 \\ % first row note`,
      '% between rows',
      String.raw`Alpha & 10 \\`,
      '% before beta',
      String.raw`Beta & 20 \\`,
      String.raw`\bottomrule`,
      String.raw`\end{tabular}`,
      String.raw`\end{table}`,
    ].join('\n');
    const model = mustParse(commented);
    expect(model.editability).toBe('full');
    expect(model.readonlyReasons).toEqual([]);
    expect(model.rows).toHaveLength(3);
    expect(cellAt(model, 1, 0).value).toBe('Alpha');
    expect(cellAt(model, 2, 1).value).toBe('20');
    // Editing a cell does not touch comments.
    const plan = buildSourceTablePatches({ model, edits: { values: { '2,1': '25' } } });
    const applied = applyPatches(commented, plan.patches);
    expect(applied).toContain('% header comment');
    expect(applied).toContain('% between rows');
    expect(applied).toContain('% before beta');
    expect(applied).toContain('% first row note');
  });

  it('marks complex constructs read-only with clear reasons and zero patches', () => {
    // multicolumn / multirow / cmidrule
    const multi = [
      String.raw`\begin{table}`,
      String.raw`\begin{tabular}{lcc}`,
      String.raw`\toprule`,
      String.raw`\multicolumn{2}{c}{Scores} & \multirow{2}{*}{Note} \\`,
      String.raw`Method & mIoU & \\`,
      String.raw`\cmidrule(lr){2-3}`,
      String.raw`A & 10 & x \\`,
      String.raw`\bottomrule`,
      String.raw`\end{tabular}`,
      String.raw`\end{table}`,
    ].join('\n');
    const multiModel = mustParse(multi);
    expect(multiModel.editability).toBe('readonly');
    expect(multiModel.rules).toBe('mixed');
    expect(multiModel.readonlyReasons.join(' | ')).toMatch(/multicolumn/);
    expect(multiModel.readonlyReasons.join(' | ')).toMatch(/multirow/);
    expect(multiModel.readonlyReasons.join(' | ')).toMatch(/cmidrule/);
    expect(multiModel.readonlyReasons.join(' | ')).toMatch(/ragged row/);
    expect(multiModel.rows[0].cells[0].kind).toBe('unsupported');
    expect(multiModel.rows[0].cells[0].renderError).toMatch(/multicolumn/);
    expect(multiModel.rows.every((row) => row.cells.every((cell) => !cell.editable))).toBe(true);
    const multiPlan = buildSourceTablePatches({ model: multiModel, edits: { values: { '2,1': '99' } } });
    expect(multiPlan.patches).toEqual([]);
    expect(multiPlan.noChanges).toBe(true);
    expect(multiPlan.warnings.length).toBeGreaterThan(0);

    // cline
    const cline = [
      String.raw`\begin{table}`,
      String.raw`\begin{tabular}{lcc}`,
      String.raw`\toprule`,
      String.raw`A & 1 & 2 \\`,
      String.raw`\cline{2-3}`,
      String.raw`B & 3 & 4 \\`,
      String.raw`\bottomrule`,
      String.raw`\end{tabular}`,
      String.raw`\end{table}`,
    ].join('\n');
    const clineModel = mustParse(cline);
    expect(clineModel.editability).toBe('readonly');
    expect(clineModel.readonlyReasons.join(' | ')).toMatch(/cline/);
    expect(buildSourceTablePatches({ model: clineModel, edits: {} }).patches).toEqual([]);

    // paragraph / @{} / >{} / *{} column specs
    const complexSpec = makeTable({
      colSpec: '@{}p{3cm}>{\\raggedright}c@{}',
      header: String.raw`Name & Score \\`,
      rows: [String.raw`A & 10 \\`],
    });
    const specModel = mustParse(complexSpec);
    expect(specModel.editability).toBe('readonly');
    expect(specModel.columns).toHaveLength(2);
    expect(specModel.columns[0].align).toBe('l');
    expect(specModel.readonlyReasons.join(' | ')).toMatch(/paragraph column p\{\.\.\.\}/);
    expect(specModel.readonlyReasons.join(' | ')).toMatch(/@\{\.\.\.\} expression/);
    expect(specModel.readonlyReasons.join(' | ')).toMatch(/>\{\.\.\.\} modifier/);
    expect(specModel.rows[1].cells[1]).toMatchObject({ value: '10', kind: 'number', editable: false });

    // starred column repetition
    const repeatSpec = makeTable({
      colSpec: '*{3}{c}',
      header: String.raw`A & B & C \\`,
      rows: [String.raw`1 & 2 & 3 \\`],
    });
    const repeatModel = mustParse(repeatSpec);
    expect(repeatModel.editability).toBe('readonly');
    expect(repeatModel.columns.map((column) => column.align)).toEqual(['c', 'c', 'c']);
    expect(repeatModel.readonlyReasons.join(' | ')).toMatch(/\*\{n\}\{\.\.\.\} repetition/);
  });

  it('marks unsupported environments, wrappers, colors, multi-line cells and ragged rows read-only', () => {
    // tabularx
    const tabularx = [
      String.raw`\begin{table}`,
      String.raw`\begin{tabularx}{\linewidth}{lX}`,
      String.raw`A & 1 \\`,
      String.raw`B & 2 \\`,
      String.raw`\end{tabularx}`,
      String.raw`\end{table}`,
    ].join('\n');
    const txModel = mustParse(tabularx);
    expect(txModel.editability).toBe('readonly');
    expect(txModel.readonlyReasons.join(' | ')).toMatch(/unsupported table environment: tabularx/);
    expect(txModel.readonlyReasons.join(' | ')).toMatch(/X \(tabularx\) column/);
    expect(txModel.rows).toHaveLength(2);

    // resizebox-wrapped tabular
    const wrapped = [
      String.raw`\begin{table}`,
      String.raw`\resizebox{\linewidth}{!}{%`,
      String.raw`\begin{tabular}{lc}`,
      String.raw`A & 1 \\`,
      String.raw`B & 2 \\`,
      String.raw`\end{tabular}}`,
      String.raw`\end{table}`,
    ].join('\n');
    const wrappedModel = mustParse(wrapped);
    expect(wrappedModel.editability).toBe('readonly');
    expect(wrappedModel.readonlyReasons.join(' | ')).toMatch(/nested inside another construct/);
    expect(wrappedModel.rows).toHaveLength(2);

    // nested tabular inside a cell
    const nested = [
      String.raw`\begin{table}`,
      String.raw`\begin{tabular}{lc}`,
      String.raw`\toprule`,
      String.raw`H1 & H2 \\`,
      String.raw`\midrule`,
      String.raw`A & \begin{tabular}{c} x \\ y \end{tabular} \\`,
      String.raw`\bottomrule`,
      String.raw`\end{tabular}`,
      String.raw`\end{table}`,
    ].join('\n');
    const nestedModel = mustParse(nested);
    expect(nestedModel.editability).toBe('readonly');
    expect(nestedModel.readonlyReasons.join(' | ')).toMatch(/nested environment/);
    expect(nestedModel.rows[1].cells[1].kind).toBe('unsupported');

    // rowcolor / cellcolor
    const colored = [
      String.raw`\begin{table}`,
      String.raw`\begin{tabular}{lc}`,
      String.raw`\toprule`,
      String.raw`H1 & H2 \\`,
      String.raw`\midrule`,
      String.raw`\rowcolor{gray} A & \cellcolor{red} 1 \\`,
      String.raw`\bottomrule`,
      String.raw`\end{tabular}`,
      String.raw`\end{table}`,
    ].join('\n');
    const colorModel = mustParse(colored);
    expect(colorModel.editability).toBe('readonly');
    expect(colorModel.readonlyReasons.join(' | ')).toMatch(/rowcolor/);
    expect(colorModel.readonlyReasons.join(' | ')).toMatch(/cellcolor/);
    expect(colorModel.rows).toHaveLength(2);

    // makecell / shortstack
    const makecell = makeTable({
      colSpec: 'lc',
      header: String.raw`H1 & H2 \\`,
      rows: [String.raw`A & \makecell{one \\ two} \\`],
    });
    const makecellModel = mustParse(makecell);
    expect(makecellModel.editability).toBe('readonly');
    expect(makecellModel.readonlyReasons.join(' | ')).toMatch(/makecell/);

    // multi-line cell
    const multiline = makeTable({
      colSpec: 'lc',
      header: String.raw`H1 & H2 \\`,
      rows: [[String.raw`A & 1`, String.raw`continued \\`].join('\n')],
    });
    const multilineModel = mustParse(multiline);
    expect(multilineModel.editability).toBe('readonly');
    expect(multilineModel.readonlyReasons.join(' | ')).toMatch(/multi-line cell/);
    expect(cellAt(multilineModel, 1, 1).kind).toBe('unsupported');

    // comment inside a data cell
    const commentCell = makeTable({
      colSpec: 'lc',
      header: String.raw`H1 & H2 \\`,
      rows: [
        [String.raw`A & 1 % note`, String.raw`\\`].join('\n'),
        String.raw`B & 2 \\`,
      ],
    });
    const commentModel = mustParse(commentCell);
    expect(commentModel.editability).toBe('readonly');
    expect(commentModel.readonlyReasons.join(' | ')).toMatch(/comment inside cell/);
    expect(commentModel.readonlyReasons.join(' | ')).toMatch(/multi-line cell/);

    // ragged row
    const ragged = makeTable({
      colSpec: 'lcc',
      header: String.raw`H1 & H2 & H3 \\`,
      rows: [String.raw`A & 1 \\`, String.raw`B & 2 & 3 & 4 \\`],
    });
    const raggedModel = mustParse(ragged);
    expect(raggedModel.editability).toBe('readonly');
    expect(raggedModel.readonlyReasons.join(' | ')).toMatch(/ragged row \(1\): 2 cell\(s\), expected 3/);
    expect(raggedModel.readonlyReasons.join(' | ')).toMatch(/ragged row \(2\): 4 cell\(s\), expected 3/);

    // unknown command / unescaped math in a data cell
    const unknown = makeTable({
      colSpec: 'lc',
      header: String.raw`H1 & H2 \\`,
      rows: [String.raw`A & \foo{bar} \\`, String.raw`B & $x$ \\`],
    });
    const unknownModel = mustParse(unknown);
    expect(unknownModel.editability).toBe('readonly');
    expect(unknownModel.readonlyReasons.join(' | ')).toMatch(/unsupported command/);
    expect(unknownModel.readonlyReasons.join(' | ')).toMatch(/unescaped special character/);
    expect(cellAt(unknownModel, 1, 1).kind).toBe('unsupported');
    expect(cellAt(unknownModel, 2, 1).kind).toBe('unsupported');
  });

  it('marks rows without a row terminator and header multi-column constructs read-only', () => {
    // Last row without \\ at the end of the body.
    const noTerminator = [
      String.raw`\begin{table}`,
      String.raw`\begin{tabular}{lc}`,
      String.raw`\toprule`,
      String.raw`H1 & H2 \\`,
      String.raw`\midrule`,
      String.raw`A & 1 \\`,
      String.raw`B & 2`,
      String.raw`\bottomrule`,
      String.raw`\end{tabular}`,
      String.raw`\end{table}`,
    ].join('\n');
    const lastRowModel = mustParse(noTerminator);
    expect(lastRowModel.editability).toBe('readonly');
    expect(lastRowModel.readonlyReasons.join(' | ')).toMatch(/not terminated by/);
    expect(lastRowModel.rows).toHaveLength(3);
    expect(cellAt(lastRowModel, 2, 1).value).toBe('2');

    // Missing terminator on the final data row before \\end{tabular} (no bottomrule).
    const noBottom = [
      String.raw`\begin{table}`,
      String.raw`\begin{tabular}{lc}`,
      String.raw`H1 & H2 \\`,
      String.raw`A & 1 \\`,
      String.raw`B & 2`,
      String.raw`\end{tabular}`,
      String.raw`\end{table}`,
    ].join('\n');
    const noBottomModel = mustParse(noBottom);
    expect(noBottomModel.editability).toBe('readonly');
    expect(noBottomModel.readonlyReasons.join(' | ')).toMatch(/row without/);
    expect(noBottomModel.rows).toHaveLength(3);
    expect(cellAt(noBottomModel, 2, 1).value).toBe('2');

    // Structural command in a header cell.
    const headerMulti = [
      String.raw`\begin{table}`,
      String.raw`\begin{tabular}{lc}`,
      String.raw`\toprule`,
      String.raw`\multicolumn{2}{c}{Header} \\`,
      String.raw`\midrule`,
      String.raw`A & 1 \\`,
      String.raw`\bottomrule`,
      String.raw`\end{tabular}`,
      String.raw`\end{table}`,
    ].join('\n');
    const headerModel = mustParse(headerMulti);
    expect(headerModel.editability).toBe('readonly');
    expect(headerModel.readonlyReasons.join(' | ')).toMatch(/multicolumn/);
    expect(headerModel.rows[0].cells[0].kind).toBe('unsupported');
  });

  it('returns null when no safe table structure can be located', () => {
    expect(parseFixture('No table here at all.')).toBeNull();
    const figure = [
      String.raw`\begin{figure}[t]`,
      String.raw`\centering`,
      String.raw`\caption{Not a table.}`,
      String.raw`\end{figure}`,
    ].join('\n');
    expect(parseSourceTable({ projectId: 'p', file: 'main.tex', content: figure, object: { start: 0, end: figure.length } })).toBeNull();
    const noTabular = [
      String.raw`\begin{table}`,
      String.raw`\centering`,
      String.raw`\caption{No tabular.}`,
      String.raw`\end{table}`,
    ].join('\n');
    const env = findTableEnv(noTabular);
    expect(parseSourceTable({ projectId: 'p', file: 'main.tex', content: noTabular, object: { start: env.start, end: env.end } })).toBeNull();
    // Unclosed tabular cannot be matched safely.
    const unclosed = [
      String.raw`\begin{table}`,
      String.raw`\begin{tabular}{lc}`,
      String.raw`A & 1 \\`,
      String.raw`\end{table}`,
    ].join('\n');
    expect(parseSourceTable({ projectId: 'p', file: 'main.tex', content: unclosed, object: { start: 0, end: unclosed.length } })).toBeNull();
  });

  it('reports two tabular environments in one float as read-only', () => {
    const two = [
      String.raw`\begin{table}`,
      String.raw`\begin{tabular}{lc}`,
      String.raw`H1 & H2 \\`,
      String.raw`A & 1 \\`,
      String.raw`\end{tabular}`,
      String.raw`\begin{tabular}{lc}`,
      String.raw`H3 & H4 \\`,
      String.raw`B & 2 \\`,
      String.raw`\end{tabular}`,
      String.raw`\end{table}`,
    ].join('\n');
    const model = mustParse(two);
    expect(model.editability).toBe('readonly');
    expect(model.readonlyReasons.join(' | ')).toMatch(/multiple tabular environments/);
    expect(model.rows).toHaveLength(2);
    expect(cellAt(model, 1, 0).value).toBe('A');
  });
});

/* ============================================================
 * computeHighlights
 * ============================================================ */

describe('computeHighlights', () => {
  it('ranks higher-is-better and lower-is-better columns independently', () => {
    const model = mustParse(SMALL_TABLE);
    const marks = computeHighlights(model);
    expect(marks).toEqual({
      '0,0': 'none', '0,1': 'none', '0,2': 'none',
      '1,0': 'none', '1,1': 'none', '1,2': 'none',
      '2,0': 'none', '2,1': 'best', '2,2': 'second',
      '3,0': 'none', '3,1': 'second', '3,2': 'best',
    });
    // Alpha (10.0, 5.0) is never ranked; Beta is best Score and second Cost; Gamma is best Cost.
    expect(marks[highlightKey(2, 1)]).toBe('best');
    expect(marks[highlightKey(3, 2)]).toBe('best');
  });

  it('handles ties, missing tokens and non-numeric columns', () => {
    const model = mustParse(TIES_TABLE);
    const marks = computeHighlights(model);
    // Acc (max): 10, 10, 5, —, N/A, empty -> A and B tied best; C second.
    expect(marks[highlightKey(1, 1)]).toBe('best');
    expect(marks[highlightKey(2, 1)]).toBe('best');
    expect(marks[highlightKey(3, 1)]).toBe('second');
    expect(marks[highlightKey(4, 1)]).toBe('none');
    expect(marks[highlightKey(5, 1)]).toBe('none');
    expect(marks[highlightKey(6, 1)]).toBe('none');
    // Loss (min): 0.5, 0.3, 0.3, 0.9, —, 0.1 -> F best; B and C tied second.
    expect(marks[highlightKey(6, 2)]).toBe('best');
    expect(marks[highlightKey(2, 2)]).toBe('second');
    expect(marks[highlightKey(3, 2)]).toBe('second');
    expect(marks[highlightKey(1, 2)]).toBe('none');
    expect(marks[highlightKey(4, 2)]).toBe('none');
    expect(marks[highlightKey(5, 2)]).toBe('none');
    // Note is a text column with direction none; header rows are never highlighted.
    for (const row of [1, 2, 3, 4, 5, 6]) {
      expect(marks[highlightKey(row, 3)]).toBe('none');
      expect(marks[highlightKey(row, 0)]).toBe('none');
    }
    for (const col of [0, 1, 2, 3]) expect(marks[highlightKey(0, col)]).toBe('none');
  });

  it('returns only best when all values tie and ignores non-numeric cells', () => {
    const table = makeTable({
      colSpec: 'lc',
      header: String.raw`Name & Score \\`,
      rows: [
        String.raw`A & 5 \\`,
        String.raw`B & 5 \\`,
        String.raw`C & 5 \\`,
        String.raw`D & — \\`,
        String.raw`E & N/A \\`,
      ],
    });
    const marks = computeHighlights(mustParse(table));
    expect(marks[highlightKey(1, 1)]).toBe('best');
    expect(marks[highlightKey(2, 1)]).toBe('best');
    expect(marks[highlightKey(3, 1)]).toBe('best');
    expect(Object.values(marks).includes('second')).toBe(false);
  });

  it('ranks percent, comma, negative and ± values by their numeric leading value', () => {
    const table = makeTable({
      colSpec: 'lc',
      header: String.raw`Name & Score \\`,
      rows: [
        String.raw`Tiny & -2.5 \\`,
        String.raw`Percent & 48.6\% \\`,
        String.raw`Comma & 1,234.5 \\`,
        String.raw`Uncertain & 82.4 ± 0.3 \\`,
        String.raw`Second & 81.2 ± 0.5 \\`,
      ],
    });
    const marks = computeHighlights(mustParse(table));
    expect(marks[highlightKey(3, 1)]).toBe('best');
    expect(marks[highlightKey(4, 1)]).toBe('second');
    expect(marks[highlightKey(2, 1)]).toBe('none');
    expect(marks[highlightKey(1, 1)]).toBe('none');
  });

  it('respects direction overrides, including none on numeric columns', () => {
    const model = mustParse(SMALL_TABLE);
    // Cost is inferred min; overriding to max swaps best/second.
    const flipped = computeHighlights(model, { 2: 'max' });
    expect(flipped[highlightKey(1, 2)]).toBe('best');
    expect(flipped[highlightKey(2, 2)]).toBe('second');
    expect(flipped[highlightKey(3, 2)]).toBe('none');
    expect(flipped[highlightKey(2, 1)]).toBe('best');
    // none disables ranking for a column.
    const disabled = computeHighlights(model, { 1: 'none' });
    expect(disabled[highlightKey(1, 2)]).toBe('none');
    expect(disabled[highlightKey(2, 2)]).toBe('second');
    expect(disabled[highlightKey(3, 2)]).toBe('best');
    for (const row of [1, 2, 3]) {
      expect(disabled[highlightKey(row, 1)]).toBe('none');
    }
    // Effective direction helper.
    expect(getEffectiveColumnDirection(model.columns[2])).toBe('min');
    expect(getEffectiveColumnDirection(model.columns[2], { 2: 'none' })).toBe('none');
    expect(getEffectiveColumnDirection(model.columns[2], { 2: 'max' })).toBe('max');
  });

  it('exposes highlight key helpers', () => {
    expect(highlightKey(2, 3)).toBe('2,3');
    expect(parseHighlightKey('12,0')).toEqual({ row: 12, col: 0 });
    expect(parseHighlightKey('1,2,3')).toBeNull();
    expect(parseHighlightKey('a,b')).toBeNull();
  });
});

/* ============================================================
 * Small public helpers
 * ============================================================ */

describe('public helpers', () => {
  it.each<[string, number | null]>([
    ['39.4', 39.4],
    ['-3.2', -3.2],
    ['+4.2', 4.2],
    ['1,234.5', 1234.5],
    ['48.6%', 48.6],
    ['48.6 %', 48.6],
    ['82.4 ± 0.3', 82.4],
    ['.5', 0.5],
    ['—', null],
    ['N/A', null],
    ['', null],
    ['TBD', null],
    ['92.4M', null],
    ['~48.6', null],
    ['1.2e3', null],
    ['12 (best)', null],
  ])('parseSourceTableNumber(%j) -> %j', (input, expected) => {
    expect(parseSourceTableNumber(input)).toBe(expected);
  });

  it('escapes and renders cells deterministically', () => {
    expect(escapeSourceTableText(String.raw`R&D_100% #1 $x$ {a} ~ ^ \ end`)).toBe(
      String.raw`R\&D\_100\% \#1 \$x\$ \{a\} \textasciitilde{} \textasciicircum{} \textbackslash{} end`,
    );
    expect(escapeSourceTableText('line one\nline two\tx')).toBe('line one line two x');
    expect(renderSourceTableCell('52.3', 'best')).toBe(String.raw`\textbf{52.3}`);
    expect(renderSourceTableCell('48.6%', 'second')).toBe(String.raw`\underline{48.6\%}`);
    expect(renderSourceTableCell('R&D', 'none')).toBe(String.raw`R\&D`);
    expect(renderSourceTableCellWithFlags('R&D', false, false)).toBe(String.raw`R\&D`);
    expect(renderSourceTableCellWithFlags('52.3', true, false)).toBe(String.raw`\textbf{52.3}`);
    expect(renderSourceTableCellWithFlags('52.3', false, true)).toBe(String.raw`\underline{52.3}`);
    expect(renderSourceTableCellWithFlags('52.3', true, true)).toBe(String.raw`\textbf{\underline{52.3}}`);
  });

  it('maps existing wrappers to highlight marks', () => {
    expect(existingHighlightMark({ bold: false, underline: false })).toBe('none');
    expect(existingHighlightMark({ bold: true, underline: false })).toBe('best');
    expect(existingHighlightMark({ bold: false, underline: true })).toBe('second');
    expect(existingHighlightMark({ bold: true, underline: true })).toBe('best');
  });

});

/* ============================================================
 * buildSourceTablePatches
 * ============================================================ */

const SMALL_STYLED = makeTable({
  colSpec: 'lcc',
  caption: 'Small styled table.',
  label: 'tab:small-styled',
  header: String.raw`Method & Score (\%) & Cost $\downarrow$ \\`,
  rows: [
    String.raw`Alpha & 10.0 & 5.0 \\`,
    String.raw`Beta & \textbf{30.0} & \underline{4.0} \\`,
    String.raw`Gamma & \underline{20.0} & \textbf{3.0} \\`,
  ],
});

const TEXT_BOLD = makeTable({
  colSpec: 'lcc',
  header: String.raw`\textbf{Method} & Score & Metric \\`,
  rows: [
    String.raw`\textbf{Alpha} & 1.0 & 2.0 \\`,
    String.raw`Beta & 3.0 & 4.0 \\`,
  ],
});

function reparse(content: string, objectExtra: Record<string, unknown> = {}): SourceTableModel {
  const model = parseFixture(content, objectExtra);
  if (!model) throw new Error('re-parse failed');
  return model;
}

function tableRawText(content: string, model: SourceTableModel): string {
  return content.slice(model.tableRange.start, model.tableRange.end);
}

function expectRangesInContent(content: string, model: SourceTableModel): void {
  expectRangeMatches(content, model.tableRange, model.raw);
  expectRangeMatches(content, model.tabularRange, content.slice(model.tabularRange.start, model.tabularRange.end));
  expectRangeMatches(content, model.colSpecRange, model.colSpec);
  for (const row of model.rows) {
    expectRangeMatches(content, row.range, content.slice(row.range.start, row.range.end));
    for (const cell of row.cells) expectRangeMatches(content, cell.range, cell.raw);
  }
}

describe('buildSourceTablePatches — highlight-only plans', () => {
  it('applies auto-highlighting to the plain GeoAnchor table with 9 minimal cell patches', () => {
    const model = mustParse(GEO_PLAIN);
    const result = buildSourceTablePatches({ model, edits: {} });
    expect(result.noChanges).toBe(false);
    expect(result.warnings).toEqual([]);
    expect(result.summary).toBe('9 highlight changes');
    expect(result.tableEdit.changedCells).toEqual([]);
    expect(result.tableEdit.highlightChanges).toHaveLength(9);
    expect(result.tableEdit.tableObjectId).toBe('table:main-results');
    expect(result.tableEdit.tableLabel).toBe('tab:main-results');
    expect(result.tableEdit.sourceFile).toBe('main.tex');
    expect(result.patches).toHaveLength(9);
    // Row-major order; each patch replaces exactly one cell raw span.
    const expected = [
      { row: 1, col: 3, before: 'none', after: 'second', text: String.raw` \underline{86.2} ` },
      { row: 1, col: 4, before: 'none', after: 'second', text: String.raw` \underline{24.3} ` },
      { row: 2, col: 3, before: 'none', after: 'second', text: String.raw` \underline{86.2} ` },
      { row: 3, col: 3, before: 'none', after: 'best', text: String.raw` \textbf{62.1} ` },
      { row: 3, col: 4, before: 'none', after: 'best', text: String.raw` \textbf{28.4} ` },
      { row: 4, col: 1, before: 'none', after: 'second', text: String.raw` \underline{48.6} ` },
      { row: 4, col: 2, before: 'none', after: 'second', text: String.raw` \underline{81.2} ` },
      { row: 5, col: 1, before: 'none', after: 'best', text: String.raw` \textbf{52.3} ` },
      { row: 5, col: 2, before: 'none', after: 'best', text: String.raw` \textbf{83.7} ` },
    ];
    result.patches.forEach((patch, index) => {
      const item = expected[index];
      const originalCell = cellAt(model, item.row, item.col);
      expect(patch).toMatchObject({
        file: 'main.tex',
        objectId: 'table:main-results',
        start: originalCell.range.start,
        end: originalCell.range.end,
        originalText: originalCell.raw,
        newText: item.text,
      });
      expect(patch.reason).toBe(`table cell (${item.row},${item.col}): highlight`);
      expect(result.tableEdit.highlightChanges[index]).toEqual({
        row: item.row,
        column: item.col,
        before: item.before,
        after: item.after,
        rendered: item.text,
      });
    });
    // Sorted + non-overlapping and consistent with the original file content.
    for (let i = 0; i < result.patches.length; i++) {
      const patch = result.patches[i];
      expect(GEO_PLAIN.slice(patch.start, patch.end)).toBe(patch.originalText);
      if (i > 0) expect(patch.start).toBeGreaterThanOrEqual(result.patches[i - 1].end);
    }
    // Apply patches: untouched source stays byte-identical.
    const applied = applyPatches(GEO_PLAIN, result.patches);
    expect(applied).toContain('% >>> EasyTex table:main-results');
    expect(applied).toContain('% <<< EasyTex table:main-results');
    expect(applied.slice(0, findTableEnv(GEO_PLAIN).start)).toBe(GEO_PLAIN.slice(0, findTableEnv(GEO_PLAIN).start));
    expect(applied.slice(applied.indexOf('% <<< EasyTex table:main-results'))).toBe(
      GEO_PLAIN.slice(GEO_PLAIN.indexOf('% <<< EasyTex table:main-results')),
    );
    // Result table matches the applied source and all ranges are valid in it.
    expect(tableRawText(applied, result.table)).toBe(result.table.raw);
    expectRangesInContent(applied, result.table);
    expect(result.table.editability).toBe('full');
    expect(result.table.tableRange.start).toBe(findTableEnv(GEO_PLAIN).start);
    expect(result.table.tableRange.end - result.table.tableRange.start).toBe(result.table.raw.length);
    expect(result.table.rows).toHaveLength(6);
    expect(cellAt(result.table, 5, 1)).toMatchObject({ value: '52.3', bold: true, underline: false });
    expect(cellAt(result.table, 4, 1)).toMatchObject({ value: '48.6', bold: false, underline: true });
    expect(cellAt(result.table, 1, 1)).toMatchObject({ value: '39.4', bold: false, underline: false });
    // Reparsed table agrees on highlights and is editable.
    const reparsed = reparse(applied);
    expect(computeHighlights(reparsed)).toEqual(computeHighlights(model));
    expect(reparsed.editability).toBe('full');
    // Idempotent: applying the same (empty) edit plan again yields no changes.
    const second = buildSourceTablePatches({ model: reparsed, edits: {} });
    expect(second.noChanges).toBe(true);
    expect(second.patches).toEqual([]);
    expect(second.summary).toBe('No changes');
  });

  it('emits no patches when existing bold/underline marks already match the rankings', () => {
    const model = mustParse(GEO_STYLED);
    const result = buildSourceTablePatches({ model, edits: {} });
    expect(result.noChanges).toBe(true);
    expect(result.patches).toEqual([]);
    expect(result.summary).toBe('No changes');
    expect(result.warnings).toEqual([]);
    expect(result.tableEdit).toEqual({
      tableObjectId: 'table:main-results',
      sourceFile: 'main.tex',
      tableLabel: 'tab:main-results',
      changedCells: [],
      highlightChanges: [],
    });
    expect(result.table.raw).toBe(model.raw);
    expect(result.table.editability).toBe('full');
    // The fixture is a fixed point of the highlighter.
    expect(computeHighlights(mustParse(SMALL_STYLED))).toEqual({
      '0,0': 'none', '0,1': 'none', '0,2': 'none',
      '1,0': 'none', '1,1': 'none', '1,2': 'none',
      '2,0': 'none', '2,1': 'best', '2,2': 'second',
      '3,0': 'none', '3,1': 'second', '3,2': 'best',
    });
    expect(buildSourceTablePatches({ model: mustParse(SMALL_STYLED), edits: {} }).noChanges).toBe(true);
  });
});

describe('buildSourceTablePatches — value edits and highlight changes', () => {
  it('GEO_STYLED edit to a new best patches only the 3 affected cells', () => {
    const model = mustParse(GEO_STYLED);
    const result = buildSourceTablePatches({ model, edits: { values: { '1,1': '60.0' } } });
    expect(result.noChanges).toBe(false);
    expect(result.summary).toBe('1 cell edit, 3 highlight changes');
    expect(result.patches).toHaveLength(3);
    const byCell = (row: number, col: number) => result.patches.find((patch) => patch.reason.startsWith(`table cell (${row},${col}):`));
    const p11 = byCell(1, 1)!;
    expect(p11).toMatchObject({
      originalText: String.raw` 39.4 `,
      newText: String.raw` \textbf{60.0} `,
      reason: 'table cell (1,1): value + highlight',
    });
    const p41 = byCell(4, 1)!;
    expect(p41).toMatchObject({
      originalText: String.raw` \underline{48.6} `,
      newText: String.raw` 48.6 `,
      reason: 'table cell (4,1): highlight',
    });
    const p51 = byCell(5, 1)!;
    expect(p51).toMatchObject({
      originalText: String.raw` \textbf{52.3} `,
      newText: String.raw` \underline{52.3} `,
      reason: 'table cell (5,1): highlight',
    });
    // Every other rankable highlight (OA, Params, FPS) was already correct and stays untouched.
    expect(result.patches.filter((patch) => !['(1,1)', '(4,1)', '(5,1)'].some((key) => patch.reason.includes(key)))).toEqual([]);
    expect(result.tableEdit.changedCells).toEqual([
      { row: 1, column: 1, before: '39.4', after: '60.0', rendered: String.raw` \textbf{60.0} `, highlight: 'best' },
    ]);
    expect(result.tableEdit.highlightChanges).toEqual([
      { row: 1, column: 1, before: 'none', after: 'best', rendered: String.raw` \textbf{60.0} ` },
      { row: 4, column: 1, before: 'second', after: 'none', rendered: String.raw` 48.6 ` },
      { row: 5, column: 1, before: 'best', after: 'second', rendered: String.raw` \underline{52.3} ` },
    ]);
    const applied = applyPatches(GEO_STYLED, result.patches);
    expectRangesInContent(applied, result.table);
    expect(cellAt(result.table, 1, 1)).toMatchObject({ value: '60.0', bold: true, underline: false });
    expect(cellAt(result.table, 5, 1)).toMatchObject({ value: '52.3', bold: false, underline: true });
    expect(cellAt(result.table, 4, 1)).toMatchObject({ value: '48.6', bold: false, underline: false });
    expect(cellAt(result.table, 1, 3)).toMatchObject({ value: '86.2', bold: false, underline: true });
    expect(cellAt(result.table, 3, 3)).toMatchObject({ value: '62.1', bold: true, underline: false });
    // Reparse + idempotence with the same edit.
    const reparsed = reparse(applied);
    expect(reparsed.editability).toBe('full');
    const second = buildSourceTablePatches({ model: reparsed, edits: { values: { '1,1': '60.0' } } });
    expect(second.noChanges).toBe(true);
    expect(second.patches).toEqual([]);
  });

  it('a value edit that does not change rankings yields a single value patch', () => {
    const model = mustParse(GEO_STYLED);
    const result = buildSourceTablePatches({ model, edits: { values: { '1,1': '35.0' } } });
    expect(result.summary).toBe('1 cell edit');
    expect(result.patches).toHaveLength(1);
    expect(result.patches[0]).toMatchObject({
      originalText: String.raw` 39.4 `,
      newText: String.raw` 35.0 `,
      reason: 'table cell (1,1): value',
    });
    expect(result.tableEdit.changedCells).toEqual([
      { row: 1, column: 1, before: '39.4', after: '35.0', rendered: String.raw` 35.0 `, highlight: 'none' },
    ]);
    expect(result.tableEdit.highlightChanges).toEqual([]);
    const applied = applyPatches(GEO_STYLED, result.patches);
    expect(applied).toBe(GEO_STYLED.replace(String.raw` 39.4 `, String.raw` 35.0 `));
    expect(reparse(applied).rows[1].cells[1].value).toBe('35.0');
  });

  it('plain table: edits + highlight patches combine, untouched cells stay byte-identical', () => {
    const model = mustParse(SMALL_TABLE);
    const result = buildSourceTablePatches({ model, edits: { values: { '1,1': '12.0' } } });
    expect(result.noChanges).toBe(false);
    expect(result.summary).toBe('1 cell edit, 4 highlight changes');
    expect(result.patches).toHaveLength(5);
    expect(result.patches.map((patch) => patch.newText)).toEqual([
      String.raw` 12.0 `,
      String.raw` \textbf{30.0} `,
      String.raw` \underline{4.0} `,
      String.raw` \underline{20.0} `,
      String.raw` \textbf{3.0} `,
    ]);
    const applied = applyPatches(SMALL_TABLE, result.patches);
    const expected = makeTable({
      colSpec: 'lcc',
      caption: 'Small metrics table.',
      label: 'tab:small',
      header: String.raw`Method & Score (\%) & Cost $\downarrow$ \\`,
      rows: [
        String.raw`Alpha & 12.0 & 5.0 \\`,
        String.raw`Beta & \textbf{30.0} & \underline{4.0} \\`,
        String.raw`Gamma & \underline{20.0} & \textbf{3.0} \\`,
      ],
    });
    expect(applied).toBe(expected);
    expect(result.tableEdit.changedCells).toEqual([
      { row: 1, column: 1, before: '10.0', after: '12.0', rendered: String.raw` 12.0 `, highlight: 'none' },
    ]);
    expect(result.tableEdit.highlightChanges).toHaveLength(4);
    expect(reparse(applied).raw).toBe(result.table.raw);
    expect(buildSourceTablePatches({ model: reparse(applied), edits: { values: { '1,1': '12.0' } } }).patches).toEqual([]);
    // Without the edit, only the 4 highlight patches are produced.
    const highlightOnly = buildSourceTablePatches({ model, edits: {} });
    expect(highlightOnly.patches.map((patch) => patch.newText)).toEqual([
      String.raw` \textbf{30.0} `,
      String.raw` \underline{4.0} `,
      String.raw` \underline{20.0} `,
      String.raw` \textbf{3.0} `,
    ]);
  });

  it('handles a highlighted cell edited to a non-numeric value (ranking shifts)', () => {
    const model = mustParse(SMALL_STYLED);
    const result = buildSourceTablePatches({ model, edits: { values: { '3,1': 'N/A' } } });
    expect(result.summary).toBe('1 cell edit, 2 highlight changes');
    expect(result.patches).toHaveLength(2);
    expect(result.patches[0]).toMatchObject({
      originalText: String.raw` 10.0 `,
      newText: String.raw` \underline{10.0} `,
      reason: 'table cell (1,1): highlight',
    });
    expect(result.patches[1]).toMatchObject({
      originalText: String.raw` \underline{20.0} `,
      newText: String.raw` N/A `,
      reason: 'table cell (3,1): value + highlight',
    });
    expect(result.tableEdit.changedCells).toEqual([
      { row: 3, column: 1, before: '20.0', after: 'N/A', rendered: String.raw` N/A `, highlight: 'none' },
    ]);
    expect(result.tableEdit.highlightChanges).toEqual([
      { row: 1, column: 1, before: 'none', after: 'second', rendered: String.raw` \underline{10.0} ` },
      { row: 3, column: 1, before: 'second', after: 'none', rendered: String.raw` N/A ` },
    ]);
    const applied = applyPatches(SMALL_STYLED, result.patches);
    const reparsed = reparse(applied);
    expect(cellAt(reparsed, 3, 1)).toMatchObject({ value: 'N/A', kind: 'text', bold: false, underline: false });
    expect(cellAt(reparsed, 1, 1)).toMatchObject({ value: '10.0', kind: 'number', bold: false, underline: true });
    expect(cellAt(reparsed, 2, 1)).toMatchObject({ value: '30.0', bold: true, underline: false });
    expect(buildSourceTablePatches({ model: reparsed, edits: { values: { '3,1': 'N/A' } } }).noChanges).toBe(true);
  });
});

describe('buildSourceTablePatches — highlight toggle and directions', () => {
  it('highlightEnabled=false strips managed marks while preserving text-column formatting', () => {
    const plain = mustParse(GEO_PLAIN);
    const plainResult = buildSourceTablePatches({ model: plain, edits: { highlightEnabled: false } });
    expect(plainResult.noChanges).toBe(true);
    expect(plainResult.patches).toEqual([]);
    expect(plainResult.summary).toBe('No changes');

    const styled = mustParse(GEO_STYLED);
    const result = buildSourceTablePatches({ model: styled, edits: { highlightEnabled: false } });
    expect(result.noChanges).toBe(false);
    expect(result.summary).toBe('9 highlight changes');
    expect(result.patches).toHaveLength(9);
    expect(result.tableEdit.changedCells).toEqual([]);
    expect(result.tableEdit.highlightChanges).toHaveLength(9);
    expect(result.tableEdit.highlightChanges.every((change) => change.after === 'none')).toBe(true);
    const applied = applyPatches(GEO_STYLED, result.patches);
    // The caption keeps its original formatting; only tabular body rows are unformatted.
    expect(applied).toContain(String.raw`Best results are shown in \textbf{bold}; second-best are \underline{underlined}.`);
    const body = applied.slice(applied.indexOf('\\midrule'), applied.indexOf('\\bottomrule'));
    expect(body).not.toContain(String.raw`\textbf{`);
    expect(body).not.toContain(String.raw`\underline{`);
    expect(applied).toContain(String.raw`MaskCLIP (ViT-B/16) & 39.4 & 75.1 & 86.2 & 24.3 \\`);
    expect(applied).toContain(String.raw`GeoAnchor (ViT-L/14) & 52.3 & 83.7 & 308.1 & 9.6 \\`);
    const reparsed = reparse(applied);
    expect(reparsed.editability).toBe('full');
    expect(reparsed.rows.slice(1).every((row) => row.cells.every((cell) => !cell.bold && !cell.underline))).toBe(true);
    // Idempotent with highlighting still disabled.
    expect(buildSourceTablePatches({ model: reparsed, edits: { highlightEnabled: false } }).noChanges).toBe(true);

    // Manual formatting in a text column is preserved in both modes.
    const textModel = mustParse(TEXT_BOLD);
    const textOff = buildSourceTablePatches({ model: textModel, edits: { highlightEnabled: false } });
    expect(textOff.noChanges).toBe(true);
    expect(textOff.patches).toEqual([]);
    const textEdit = buildSourceTablePatches({
      model: textModel,
      edits: { highlightEnabled: false, values: { '1,0': 'Alpha Pro' } },
    });
    expect(textEdit.patches).toHaveLength(1);
    expect(textEdit.patches[0]).toMatchObject({
      originalText: String.raw`\textbf{Alpha} `,
      newText: String.raw`\textbf{Alpha Pro} `,
      reason: 'table cell (1,0): value',
    });
    expect(textEdit.tableEdit.changedCells).toEqual([
      { row: 1, column: 0, before: 'Alpha', after: 'Alpha Pro', rendered: String.raw`\textbf{Alpha Pro} `, highlight: 'none' },
    ]);
    expect(textEdit.tableEdit.highlightChanges).toEqual([]);
    const textApplied = applyPatches(TEXT_BOLD, textEdit.patches);
    expect(textApplied).toContain(String.raw`\textbf{Method} & Score & Metric`);
    expect(cellAt(reparse(textApplied), 1, 0)).toMatchObject({ value: 'Alpha Pro', bold: true, editable: true });
  });

  it('direction override flips a column between max and min', () => {
    const model = mustParse(SMALL_TABLE);
    const result = buildSourceTablePatches({ model, edits: { directions: { 2: 'max' } } });
    expect(result.summary).toBe('4 highlight changes');
    expect(result.patches.map((patch) => patch.newText)).toEqual([
      String.raw` \textbf{5.0} `,
      String.raw` \textbf{30.0} `,
      String.raw` \underline{4.0} `,
      String.raw` \underline{20.0} `,
    ]);
    expect(result.tableEdit.changedCells).toEqual([]);
    expect(result.tableEdit.highlightChanges).toEqual([
      { row: 1, column: 2, before: 'none', after: 'best', rendered: String.raw` \textbf{5.0} ` },
      { row: 2, column: 1, before: 'none', after: 'best', rendered: String.raw` \textbf{30.0} ` },
      { row: 2, column: 2, before: 'none', after: 'second', rendered: String.raw` \underline{4.0} ` },
      { row: 3, column: 1, before: 'none', after: 'second', rendered: String.raw` \underline{20.0} ` },
    ]);
    expect(result.table.columns[2]).toMatchObject({ direction: 'max', directionSource: 'explicit' });
    expect(result.table.columns[1]).toMatchObject({
      direction: 'max',
      directionSource: 'inferred',
      directionCertain: true,
      directionBasis: 'metric',
    });
    const applied = applyPatches(SMALL_TABLE, result.patches);
    const reparsed = reparse(applied);
    expect(cellAt(reparsed, 1, 2)).toMatchObject({ value: '5.0', bold: true, underline: false });
    expect(cellAt(reparsed, 3, 2)).toMatchObject({ value: '3.0', bold: false, underline: false });
    expect(buildSourceTablePatches({ model: reparsed, edits: { directions: { 2: 'max' } } }).noChanges).toBe(true);
  });

  it('direction override on a styled table only patches cells whose marks actually change', () => {
    const model = mustParse(SMALL_STYLED);
    const costMax = buildSourceTablePatches({ model, edits: { directions: { 2: 'max' } } });
    expect(costMax.summary).toBe('2 highlight changes');
    expect(costMax.patches).toHaveLength(2);
    expect(costMax.patches[0]).toMatchObject({
      originalText: String.raw` 5.0 `,
      newText: String.raw` \textbf{5.0} `,
      reason: 'table cell (1,2): highlight',
    });
    expect(costMax.patches[1]).toMatchObject({
      originalText: String.raw` \textbf{3.0} `,
      newText: String.raw` 3.0 `,
      reason: 'table cell (3,2): highlight',
    });
    // Beta's Cost underline (4.0) is already the correct second-best mark under max.
    expect(cellAt(model, 2, 2).underline).toBe(true);
    expect(cellAt(reparse(applyPatches(SMALL_STYLED, costMax.patches)), 2, 2)).toMatchObject({ bold: false, underline: true });

    const scoreNone = buildSourceTablePatches({ model, edits: { directions: { 1: 'none' } } });
    expect(scoreNone.summary).toBe('2 highlight changes');
    expect(scoreNone.patches.map((patch) => patch.newText)).toEqual([String.raw` 30.0 `, String.raw` 20.0 `]);
    expect(scoreNone.table.columns[1]).toMatchObject({ direction: 'none', directionSource: 'explicit' });
    expect(scoreNone.table.columns[2]).toMatchObject({ direction: 'min', directionSource: 'inferred' });
    const scoreApplied = applyPatches(SMALL_STYLED, scoreNone.patches);
    const scoreReparsed = reparse(scoreApplied);
    expect(scoreReparsed.rows.slice(1).every((row) => !row.cells[1].bold && !row.cells[1].underline)).toBe(true);
    expect(cellAt(scoreReparsed, 2, 2)).toMatchObject({ bold: false, underline: true });
    expect(buildSourceTablePatches({ model: scoreReparsed, edits: { directions: { 1: 'none' } } }).noChanges).toBe(true);
  });

  it('direction overrides that do not change any marks yield no patches but update the model', () => {
    const styled = mustParse(GEO_STYLED);
    const same = buildSourceTablePatches({ model: styled, edits: { directions: { 1: 'max' } } });
    expect(same.noChanges).toBe(true);
    expect(same.patches).toEqual([]);
    expect(same.table.columns[1]).toMatchObject({ direction: 'max', directionSource: 'explicit' });
    expect(same.table.columns[3]).toMatchObject({ direction: 'min', directionSource: 'inferred' });

    const small = mustParse(SMALL_STYLED);
    const textNone = buildSourceTablePatches({ model: small, edits: { directions: { 0: 'none' } } });
    expect(textNone.noChanges).toBe(true);
    expect(textNone.patches).toEqual([]);
    expect(textNone.table.columns[0]).toMatchObject({ direction: 'none', directionSource: 'explicit' });
    expect(textNone.warnings).toEqual([]);
  });

  it('warns about invalid direction overrides and keeps going', () => {
    const model = mustParse(GEO_STYLED);
    const result = buildSourceTablePatches({
      model,
      edits: { directions: { 1: 'sideways' as never, 9: 'max', 3: 'min' } },
    });
    expect(result.warnings.length).toBe(2);
    expect(result.warnings.join(' | ')).toMatch(/unknown column 9/);
    expect(result.warnings.join(' | ')).toMatch(/invalid direction 'sideways' for column 1/);
    expect(result.noChanges).toBe(true);
    expect(result.patches).toEqual([]);
    expect(result.table.columns[1]).toMatchObject({ direction: 'max', directionSource: 'inferred' });
    expect(result.table.columns[3]).toMatchObject({ direction: 'min', directionSource: 'explicit' });
  });
});

describe('buildSourceTablePatches — ignored edits, empty cells and metadata', () => {
  it('ignores header edits, unknown cells, invalid keys and unchanged values with warnings', () => {
    const model = mustParse(GEO_STYLED);
    const result = buildSourceTablePatches({
      model,
      edits: {
        values: {
          '0,1': '99',
          '1,1': '39.4',
          '9,1': '1',
          '1,9': '2',
          bad: '3',
        },
      },
    });
    expect(result.noChanges).toBe(true);
    expect(result.patches).toEqual([]);
    expect(result.tableEdit.changedCells).toEqual([]);
    expect(result.tableEdit.highlightChanges).toEqual([]);
    expect(result.warnings).toHaveLength(4);
    const joined = result.warnings.join(' | ');
    expect(joined).toMatch(/cannot edit header cell \(0,1\)/);
    expect(joined).toMatch(/unknown cell \(9,1\)/);
    expect(joined).toMatch(/unknown cell \(1,9\)/);
    expect(joined).toMatch(/invalid cell key 'bad'/);
  });

  it('readonly tables emit no patches and warn when edits are supplied', () => {
    const readonlyTable = makeTable({
      colSpec: '@{}lc@{}',
      header: String.raw`H1 & H2 \\`,
      rows: [String.raw`A & 1 \\`, String.raw`B & 2 \\`],
    });
    const model = mustParse(readonlyTable);
    expect(model.editability).toBe('readonly');
    const result = buildSourceTablePatches({
      model,
      edits: { values: { '1,1': '9' }, directions: { 1: 'min' } },
    });
    expect(result.noChanges).toBe(true);
    expect(result.patches).toEqual([]);
    expect(result.tableEdit.changedCells).toEqual([]);
    expect(result.tableEdit.highlightChanges).toEqual([]);
    expect(result.warnings.join(' | ')).toMatch(/read-only/);
    expect(result.table.columns[1]).toMatchObject({ direction: 'min', directionSource: 'explicit' });
  });

  it('fills empty cells (space-only and zero-length raw) and ranks the new values', () => {
    const table = makeTable({
      colSpec: 'lcc',
      header: String.raw`Method & A & B \\`,
      rows: [
        String.raw`Only & & \\`,
        String.raw`X && 5 \\`,
      ],
    });
    const model = mustParse(table);
    expect(model.editability).toBe('full');
    expect(cellAt(model, 1, 1)).toMatchObject({ raw: ' ', value: '', kind: 'empty', editable: true });
    expect(cellAt(model, 2, 1)).toMatchObject({ raw: '', value: '', kind: 'empty', editable: true });
    const result = buildSourceTablePatches({ model, edits: { values: { '1,1': '4.5', '2,1': '7' } } });
    expect(result.summary).toBe('2 cell edits, 3 highlight changes');
    expect(result.patches).toHaveLength(3);
    expect(result.patches[0]).toMatchObject({
      originalText: ' ',
      newText: String.raw` \underline{4.5}`,
      reason: 'table cell (1,1): value + highlight',
    });
    expect(result.patches[1]).toMatchObject({
      originalText: '',
      newText: String.raw`\textbf{7}`,
      reason: 'table cell (2,1): value + highlight',
    });
    expect(result.patches[2]).toMatchObject({
      originalText: String.raw` 5 `,
      newText: String.raw` \textbf{5} `,
      reason: 'table cell (2,2): highlight',
    });
    expect(result.tableEdit.changedCells).toEqual([
      { row: 1, column: 1, before: '', after: '4.5', rendered: String.raw` \underline{4.5}`, highlight: 'second' },
      { row: 2, column: 1, before: '', after: '7', rendered: String.raw`\textbf{7}`, highlight: 'best' },
    ]);
    const applied = applyPatches(table, result.patches);
    expect(applied).toContain(String.raw`Only & \underline{4.5}& \\`);
    expect(applied).toContain(String.raw`X &\textbf{7}& \textbf{5} \\`);
    const reparsed = reparse(applied);
    expect(reparsed.editability).toBe('full');
    expect(reparsed.rows[1].cells.map((cell) => cell.value)).toEqual(['Only', '4.5', '']);
    expect(reparsed.rows[2].cells.map((cell) => cell.value)).toEqual(['X', '7', '5']);
    expect(cellAt(reparsed, 1, 1)).toMatchObject({ kind: 'number', bold: false, underline: true });
    expect(cellAt(reparsed, 2, 1)).toMatchObject({ kind: 'number', bold: true, underline: false });
    expect(cellAt(reparsed, 2, 2)).toMatchObject({ kind: 'number', bold: true, underline: false });
    expectRangesInContent(applied, result.table);
    expect(buildSourceTablePatches({ model: reparsed, edits: { values: { '1,1': '4.5', '2,1': '7' } } }).noChanges).toBe(true);
  });

  it('omits tableLabel from TableEditSummary when the table has no label', () => {
    const table = makeTable({
      colSpec: 'lc',
      caption: null,
      label: null,
      header: String.raw`H1 & H2 \\`,
      rows: [String.raw`A & 1 \\`, String.raw`B & 2 \\`],
    });
    const model = mustParse(table);
    const result = buildSourceTablePatches({ model, edits: { values: { '1,1': '3' } } });
    expect(result.patches.length).toBeGreaterThan(0);
    expect('tableLabel' in result.tableEdit).toBe(false);
    expect(result.tableEdit.sourceFile).toBe('main.tex');
    expect(result.tableEdit.tableObjectId).toBe(model.tableObjectId);
    expect('tableLabel' in result.table).toBe(false);
    expect('caption' in result.table).toBe(false);
  });
});

describe('buildSourceTablePatches — text preservation and round-tripping', () => {
  it('preserves manual formatting in text columns and headers while applying highlights', () => {
    const model = mustParse(TEXT_BOLD);
    const result = buildSourceTablePatches({ model, edits: {} });
    expect(result.summary).toBe('4 highlight changes');
    expect(result.patches.map((patch) => patch.newText)).toEqual([
      String.raw` \underline{1.0} `,
      String.raw` \underline{2.0} `,
      String.raw` \textbf{3.0} `,
      String.raw` \textbf{4.0} `,
    ]);
    expect(result.patches.every((patch) => !patch.reason.includes('(1,0)') && !patch.reason.includes('(2,0)'))).toBe(true);
    const applied = applyPatches(TEXT_BOLD, result.patches);
    expect(applied).toContain(String.raw`\textbf{Method} & Score & Metric`);
    expect(applied).toContain(String.raw`\textbf{Alpha} & \underline{1.0} & \underline{2.0}`);
    const reparsed = reparse(applied);
    expect(cellAt(reparsed, 0, 0)).toMatchObject({ value: 'Method', bold: true, editable: false });
    expect(cellAt(reparsed, 1, 0)).toMatchObject({ value: 'Alpha', bold: true, underline: false, editable: true });
    expect(cellAt(reparsed, 2, 0)).toMatchObject({ value: 'Beta', bold: false });
    expect(buildSourceTablePatches({ model: reparsed, edits: {} }).noChanges).toBe(true);

    // Editing a manually bolded method cell keeps its bold wrapper.
    const edited = buildSourceTablePatches({ model, edits: { values: { '1,0': 'Alpha Pro' } } });
    expect(edited.summary).toBe('1 cell edit, 4 highlight changes');
    expect(edited.patches).toHaveLength(5);
    expect(edited.patches[0]).toMatchObject({
      originalText: String.raw`\textbf{Alpha} `,
      newText: String.raw`\textbf{Alpha Pro} `,
      reason: 'table cell (1,0): value',
    });
    expect(edited.tableEdit.changedCells).toEqual([
      { row: 1, column: 0, before: 'Alpha', after: 'Alpha Pro', rendered: String.raw`\textbf{Alpha Pro} `, highlight: 'none' },
    ]);
    expect(edited.tableEdit.highlightChanges.some((change) => change.column === 0)).toBe(false);
    const editedApplied = applyPatches(TEXT_BOLD, edited.patches);
    expect(cellAt(reparse(editedApplied), 1, 0)).toMatchObject({ value: 'Alpha Pro', bold: true, editable: true });
  });

  it('round-trips LaTeX special characters and whitespace through value edits', () => {
    const model = mustParse(GEO_STYLED);
    const special = 'R&D 100% _ # $ {x} ~ ^ \\ end';
    const result = buildSourceTablePatches({ model, edits: { values: { '1,0': special } } });
    expect(result.noChanges).toBe(false);
    expect(result.summary).toBe('1 cell edit');
    expect(result.patches).toHaveLength(1);
    const patch = result.patches[0];
    expect(patch).toMatchObject({
      originalText: String.raw`MaskCLIP (ViT-B/16) `,
      newText: String.raw`R\&D 100\% \_ \# \$ \{x\} \textasciitilde{} \textasciicircum{} \textbackslash{} end `,
      reason: 'table cell (1,0): value',
    });
    expect(result.tableEdit.changedCells).toEqual([
      {
        row: 1,
        column: 0,
        before: 'MaskCLIP (ViT-B/16)',
        after: special,
        rendered: patch.newText,
        highlight: 'none',
      },
    ]);
    expect(result.tableEdit.highlightChanges).toEqual([]);
    const applied = applyPatches(GEO_STYLED, result.patches);
    const reparsed = reparse(applied);
    expect(reparsed.editability).toBe('full');
    expect(cellAt(reparsed, 1, 0)).toMatchObject({ value: special, kind: 'text', bold: false, underline: false, editable: true });
    // The rest of the table is untouched.
    expect(cellAt(reparsed, 1, 1)).toMatchObject({ value: '39.4', bold: false, underline: false });
    expect(cellAt(reparsed, 5, 1)).toMatchObject({ value: '52.3', bold: true });
    expect(buildSourceTablePatches({ model: reparsed, edits: { values: { '1,0': special } } }).noChanges).toBe(true);
  });

  it('normalizes newlines/tabs in edited values to spaces and trims padding', () => {
    const model = mustParse(GEO_STYLED);
    const input = ['  Line one', 'Line two\tend  '].join('\n');
    const result = buildSourceTablePatches({ model, edits: { values: { '1,0': input } } });
    expect(result.summary).toBe('1 cell edit');
    expect(result.patches[0]).toMatchObject({
      originalText: String.raw`MaskCLIP (ViT-B/16) `,
      newText: String.raw`Line one Line two end `,
      reason: 'table cell (1,0): value',
    });
    expect(result.tableEdit.changedCells[0]).toMatchObject({ before: 'MaskCLIP (ViT-B/16)', after: 'Line one Line two end' });
    const reparsed = reparse(applyPatches(GEO_STYLED, result.patches));
    expect(cellAt(reparsed, 1, 0)).toMatchObject({ value: 'Line one Line two end', kind: 'text', editable: true });
    // Values that normalize to the existing value produce no patch.
    expect(buildSourceTablePatches({ model, edits: { values: { '1,1': '  39.4  ' } } }).noChanges).toBe(true);
  });

  it('round-trips percent, comma-separated and negative numeric edits', () => {
    const model = mustParse(SMALL_TABLE);
    const percent = buildSourceTablePatches({ model, edits: { values: { '1,1': '48.6%' } } });
    expect(percent.summary).toBe('1 cell edit, 4 highlight changes');
    expect(percent.patches.map((patch) => patch.newText)).toEqual([
      String.raw` \textbf{48.6\%} `,
      String.raw` \underline{30.0} `,
      String.raw` \underline{4.0} `,
      String.raw` \textbf{3.0} `,
    ]);
    expect(percent.patches[0].reason).toBe('table cell (1,1): value + highlight');
    expect(percent.tableEdit.changedCells).toEqual([
      { row: 1, column: 1, before: '10.0', after: '48.6%', rendered: String.raw` \textbf{48.6\%} `, highlight: 'best' },
    ]);
    expect(percent.tableEdit.highlightChanges.map((change) => `${change.row},${change.column}:${change.before}->${change.after}`)).toEqual([
      '1,1:none->best',
      '2,1:none->second',
      '2,2:none->second',
      '3,2:none->best',
    ]);
    const percentApplied = applyPatches(SMALL_TABLE, percent.patches);
    const percentReparsed = reparse(percentApplied);
    expect(cellAt(percentReparsed, 1, 1)).toMatchObject({ value: '48.6%', kind: 'number', bold: true, underline: false });
    expect(cellAt(percentReparsed, 2, 1)).toMatchObject({ value: '30.0', kind: 'number', bold: false, underline: true });
    expect(computeHighlights(percentReparsed)[highlightKey(1, 1)]).toBe('best');
    expect(buildSourceTablePatches({ model: percentReparsed, edits: { values: { '1,1': '48.6%' } } }).noChanges).toBe(true);

    const numbers = makeTable({
      colSpec: 'lc',
      label: 'tab:numbers',
      header: String.raw`Name & Value \\`,
      rows: [
        String.raw`A & 1.0 \\`,
        String.raw`B & 2.0 \\`,
        String.raw`C & 3.0 \\`,
      ],
    });
    const numModel = mustParse(numbers);
    const numResult = buildSourceTablePatches({ model: numModel, edits: { values: { '1,1': '1,234.5', '3,1': '-3.2' } } });
    expect(numResult.summary).toBe('2 cell edits, 2 highlight changes');
    expect(numResult.patches.map((patch) => patch.newText)).toEqual([
      String.raw` \textbf{1,234.5} `,
      String.raw` \underline{2.0} `,
      String.raw` -3.2 `,
    ]);
    expect(numResult.tableEdit.changedCells).toEqual([
      { row: 1, column: 1, before: '1.0', after: '1,234.5', rendered: String.raw` \textbf{1,234.5} `, highlight: 'best' },
      { row: 3, column: 1, before: '3.0', after: '-3.2', rendered: String.raw` -3.2 `, highlight: 'none' },
    ]);
    const numReparsed = reparse(applyPatches(numbers, numResult.patches));
    expect(cellAt(numReparsed, 1, 1)).toMatchObject({ value: '1,234.5', kind: 'number', bold: true });
    expect(cellAt(numReparsed, 2, 1)).toMatchObject({ value: '2.0', kind: 'number', underline: true });
    expect(cellAt(numReparsed, 3, 1)).toMatchObject({ value: '-3.2', kind: 'number', bold: false, underline: false });
    expect(buildSourceTablePatches({ model: numReparsed, edits: { values: { '1,1': '1,234.5', '3,1': '-3.2' } } }).noChanges).toBe(true);
  });

  it('normalizes cells that carry both managed wrappers', () => {
    const bothTable = makeTable({
      colSpec: 'lc',
      header: String.raw`Name & Score \\`,
      rows: [
        String.raw`A & \underline{\textbf{10}} \\`,
        String.raw`B & 5 \\`,
      ],
    });
    const model = mustParse(bothTable);
    expect(cellAt(model, 1, 1)).toMatchObject({ value: '10', kind: 'number', bold: true, underline: true });
    expect(cellAt(model, 1, 1).raw).toBe(String.raw` \underline{\textbf{10}} `);
    const result = buildSourceTablePatches({ model, edits: {} });
    expect(result.summary).toBe('2 highlight changes');
    expect(result.patches.map((patch) => patch.newText)).toEqual([
      String.raw` \textbf{10} `,
      String.raw` \underline{5} `,
    ]);
    expect(result.tableEdit.changedCells).toEqual([]);
    // Existing both-wrapper mark maps to 'best'; normalizing it to bold-only is reported.
    expect(result.tableEdit.highlightChanges).toEqual([
      { row: 1, column: 1, before: 'best', after: 'best', rendered: String.raw` \textbf{10} ` },
      { row: 2, column: 1, before: 'none', after: 'second', rendered: String.raw` \underline{5} ` },
    ]);
    const applied = applyPatches(bothTable, result.patches);
    const reparsed = reparse(applied);
    expect(cellAt(reparsed, 1, 1)).toMatchObject({ value: '10', bold: true, underline: false });
    expect(cellAt(reparsed, 2, 1)).toMatchObject({ value: '5', bold: false, underline: true });
    expect(buildSourceTablePatches({ model: reparsed, edits: {} }).noChanges).toBe(true);

    // When the both-wrapper cell becomes second-best, bold is replaced by underline.
    const swapTable = makeTable({
      colSpec: 'lc',
      header: String.raw`Name & Score \\`,
      rows: [
        String.raw`A & \underline{\textbf{10}} \\`,
        String.raw`B & 20 \\`,
      ],
    });
    const swap = buildSourceTablePatches({ model: mustParse(swapTable), edits: {} });
    expect(swap.patches.map((patch) => patch.newText)).toEqual([
      String.raw` \underline{10} `,
      String.raw` \textbf{20} `,
    ]);
    expect(swap.tableEdit.highlightChanges[0]).toEqual({
      row: 1,
      column: 1,
      before: 'best',
      after: 'second',
      rendered: String.raw` \underline{10} `,
    });
  });

  it('preserves comments between rows when patching cells', () => {
    const commented = [
      String.raw`\begin{table}`,
      String.raw`\begin{tabular}{lc}`,
      String.raw`\toprule`,
      String.raw`Name & Score \\`,
      String.raw`\midrule`,
      String.raw`A & 10 \\`,
      '% a comment between rows',
      String.raw`B & 20 \\`,
      String.raw`\bottomrule`,
      String.raw`\end{tabular}`,
      String.raw`\end{table}`,
    ].join('\n');
    const model = mustParse(commented);
    const result = buildSourceTablePatches({ model, edits: { values: { '1,1': '25' } } });
    expect(result.patches.map((patch) => patch.newText)).toEqual([
      String.raw` \textbf{25} `,
      String.raw` \underline{20} `,
    ]);
    const applied = applyPatches(commented, result.patches);
    expect(applied).toContain('% a comment between rows');
    expect(applied).toContain(String.raw`A & \textbf{25} \\`);
    expect(applied).toContain(String.raw`B & \underline{20} \\`);
    const reparsed = reparse(applied);
    expect(cellAt(reparsed, 1, 1)).toMatchObject({ value: '25', bold: true });
    expect(cellAt(reparsed, 2, 1)).toMatchObject({ value: '20', underline: true });
  });
});

describe('buildSourceTablePatches — combinations, summaries and metadata', () => {
  it('combines a value edit with highlightEnabled=false', () => {
    const model = mustParse(SMALL_STYLED);
    const result = buildSourceTablePatches({
      model,
      edits: { highlightEnabled: false, values: { '2,1': '35.0' } },
    });
    expect(result.summary).toBe('1 cell edit, 4 highlight changes');
    expect(result.patches.map((patch) => patch.newText)).toEqual([
      String.raw` 35.0 `,
      String.raw` 4.0 `,
      String.raw` 20.0 `,
      String.raw` 3.0 `,
    ]);
    expect(result.patches[0].reason).toBe('table cell (2,1): value + highlight');
    expect(result.tableEdit.changedCells).toEqual([
      { row: 2, column: 1, before: '30.0', after: '35.0', rendered: String.raw` 35.0 `, highlight: 'none' },
    ]);
    expect(result.tableEdit.highlightChanges.map((change) => `${change.row},${change.column}:${change.before}->${change.after}`)).toEqual([
      '2,1:best->none',
      '2,2:second->none',
      '3,1:second->none',
      '3,2:best->none',
    ]);
    const applied = applyPatches(SMALL_STYLED, result.patches);
    const reparsed = reparse(applied);
    expect(reparsed.editability).toBe('full');
    expect(reparsed.rows.slice(1).every((row) => row.cells.every((cell) => !cell.bold && !cell.underline))).toBe(true);
    expect(cellAt(reparsed, 2, 1).value).toBe('35.0');
    expect(buildSourceTablePatches({ model: reparsed, edits: { highlightEnabled: false, values: { '2,1': '35.0' } } }).noChanges).toBe(true);
  });

  it('formats singular summary wording for a single highlight change', () => {
    const table = makeTable({
      colSpec: 'lc',
      header: String.raw`Name & Value \\`,
      rows: [String.raw`A & 1 \\`, String.raw`B & — \\`],
    });
    const result = buildSourceTablePatches({ model: mustParse(table), edits: {} });
    expect(result.patches).toHaveLength(1);
    expect(result.patches[0]).toMatchObject({ originalText: String.raw` 1 `, newText: String.raw` \textbf{1} ` });
    expect(result.summary).toBe('1 highlight change');
    expect(result.tableEdit.highlightChanges).toEqual([
      { row: 1, column: 1, before: 'none', after: 'best', rendered: String.raw` \textbf{1} ` },
    ]);
    expect(result.tableEdit.changedCells).toEqual([]);
  });

  it('propagates sourceVersion, label and caption through the plan; handles empty tables', () => {
    const env = findTableEnv(SMALL_TABLE);
    const model = mustParse(SMALL_TABLE, { sourceVersion: 'fp-42', id: 'obj-9', start: env.start, end: env.end });
    const result = buildSourceTablePatches({ model, edits: { values: { '1,1': '11.0' } } });
    expect(result.table.sourceVersion).toBe('fp-42');
    expect(result.table.tableObjectId).toBe('obj-9');
    expect(result.table.tableLabel).toBe('tab:small');
    expect(result.table.caption).toBe('Small metrics table.');
    expect(result.table.envName).toBe('table');
    expect(result.table.rules).toBe('booktabs');
    expect(result.table.colSpec).toBe('lcc');
    expect(result.tableEdit.tableObjectId).toBe('obj-9');
    expect(result.patches.every((patch) => patch.objectId === 'obj-9')).toBe(true);

    // A tabular with a spec but no rows parses as an editable empty table with no patches.
    const empty = [
      String.raw`\begin{table}`,
      String.raw`\begin{tabular}{lc}`,
      String.raw`\toprule`,
      String.raw`\bottomrule`,
      String.raw`\end{tabular}`,
      String.raw`\end{table}`,
    ].join('\n');
    const emptyModel = mustParse(empty);
    expect(emptyModel.editability).toBe('full');
    expect(emptyModel.rows).toEqual([]);
    expect(emptyModel.columns.map((column) => column.align)).toEqual(['l', 'c']);
    expect(emptyModel.columns.map((column) => column.direction)).toEqual(['none', 'none']);
    const emptyPlan = buildSourceTablePatches({ model: emptyModel, edits: {} });
    expect(emptyPlan.noChanges).toBe(true);
    expect(emptyPlan.patches).toEqual([]);
    const emptyEdit = buildSourceTablePatches({ model: emptyModel, edits: { values: { '0,0': 'x' } } });
    expect(emptyEdit.noChanges).toBe(true);
    expect(emptyEdit.warnings.join(' | ')).toMatch(/unknown cell/);
  });

  it('builds comparable patch signatures', () => {
    const model = mustParse(SMALL_TABLE);
    const first = buildSourceTablePatches({ model, edits: {} });
    const second = buildSourceTablePatches({ model: mustParse(SMALL_TABLE), edits: {} });
    expect(sourcePatchesSignature(first.patches)).toBe(sourcePatchesSignature(second.patches));
    const changed = buildSourceTablePatches({ model, edits: { values: { '1,1': '12.0' } } });
    expect(sourcePatchesSignature(changed.patches)).not.toBe(sourcePatchesSignature(first.patches));
    expect(sourcePatchesSignature([])).toBe('');
  });
});

/* ============================================================
 * V0.4 metric direction inference + confirmations
 * ============================================================ */

describe('V0.4 metric-name direction heuristic', () => {
  it.each<[string, 'max' | 'min' | null]>([
    // Higher-is-better names (units, percent, math, arrows and formatting are stripped).
    ['Accuracy', 'max'],
    ['Accuracy (%)', 'max'],
    ['Acc', 'max'],
    ['Top-1 Accuracy (%)', 'max'],
    ['Top-5 Acc', 'max'],
    ['Top-1', 'max'],
    ['Top1', 'max'],
    ['Top-5', 'max'],
    ['mIoU (%)', 'max'],
    ['mIoU (\\%)', 'max'],
    ['IoU', 'max'],
    ['OA (%)', 'max'],
    ['AA', 'max'],
    ['F1', 'max'],
    ['F1-score', 'max'],
    ['Precision', 'max'],
    ['Recall', 'max'],
    ['AUC', 'max'],
    ['AUROC', 'max'],
    ['mAP', 'max'],
    ['mAP@50', 'max'],
    ['AP50', 'max'],
    ['BLEU-4', 'max'],
    ['ROUGE-L', 'max'],
    ['METEOR', 'max'],
    ['CIDEr', 'max'],
    ['PSNR (dB)', 'max'],
    ['SSIM', 'max'],
    ['Dice', 'max'],
    ['Throughput (img/s)', 'max'],
    ['FPS', 'max'],
    ['Hz', 'max'],
    ['Speedup', 'max'],
    ['Score', 'max'],
    ['Reward', 'max'],
    ['Success Rate (%)', 'max'],
    ['Coverage', 'max'],
    ['Frame Rate', 'max'],
    ['Frames per Second', 'max'],
    ['NDCG@10', 'max'],
    // Lower-is-better names.
    ['Params', 'min'],
    ['Params (M)', 'min'],
    ['Param', 'min'],
    ['Parameter', 'min'],
    ['Parameters (M)', 'min'],
    ['#Params', 'min'],
    ['Model Size (MB)', 'min'],
    ['Size', 'min'],
    ['FLOPs (G)', 'min'],
    ['GFLOPs', 'min'],
    ['MACs', 'min'],
    ['Memory (GB)', 'min'],
    ['VRAM', 'min'],
    ['Latency (ms)', 'min'],
    ['Inference Time (s)', 'min'],
    ['Training Time (s)', 'min'],
    ['Runtime', 'min'],
    ['Timing (ms)', 'min'],
    ['Time (s)', 'min'],
    ['Cost ($)', 'min'],
    ['Error', 'min'],
    ['Error Rate (%)', 'min'],
    ['Loss', 'min'],
    ['RMSE', 'min'],
    ['MAE', 'min'],
    ['MSE', 'min'],
    ['Perplexity', 'min'],
    ['WER (%)', 'min'],
    ['CER', 'min'],
    ['FID', 'min'],
    ['LPIPS', 'min'],
    ['Bandwidth (GB/s)', 'min'],
    ['Energy (J)', 'min'],
    ['Overhead', 'min'],
    ['GPU Hours', 'min'],
    ['Power Consumption (W)', 'min'],
    ['Top-5 Error (%)', 'min'],
    ['FID Score', 'min'],
    ['LPIPS Score', 'min'],
    ['Loss Score', 'min'],
    ['BLEU Score', 'max'],
    ['Accuracy Score', 'max'],
    // Formatting / arrows do not confuse name classification (arrow precedence is parser-level).
    ['Params (M) $\\uparrow$', 'min'],
    ['\\textbf{Latency} (ms)', 'min'],
    ['$\\downarrow$ Loss', 'min'],
    // Unknown or conflicting names.
    ['Mystery', null],
    ['Unknown Metric', null],
    ['Hyperparameters', null],
    ['Timestamp', null],
    ['Learning Rate', null],
    ['Rate', null],
    ['Method', null],
    ['Batch', null],
    ['Samples', null],
    ['', null],
    ['Accuracy / Latency', null],
    ['Top-1 Params', null],
  ])('classifyMetricHeader(%j) -> %j', (header, expected) => {
    const result = classifyMetricHeader(header);
    expect(result.direction).toBe(expected);
    expect(result.reason.length).toBeGreaterThan(0);
    expect(inferMetricDirection(header)).toBe(expected);
  });

  it('reports matched keywords, reasons and conflicts', () => {
    expect(classifyMetricHeader('Params (M)')).toMatchObject({ direction: 'min', matched: 'params' });
    expect(classifyMetricHeader('Params (M)').reason).toMatch(/lower-is-better/);
    expect(classifyMetricHeader('mIoU (%)')).toMatchObject({ direction: 'max', matched: 'miou' });
    expect(classifyMetricHeader('mIoU (%)').reason).toMatch(/higher-is-better/);
    expect(classifyMetricHeader('Model Size (MB)')).toMatchObject({ direction: 'min', matched: 'model size' });
    expect(classifyMetricHeader('Training Time (s)')).toMatchObject({ direction: 'min', matched: 'training time' });
    expect(classifyMetricHeader('Top-1 Accuracy (%)')).toMatchObject({ direction: 'max', matched: 'top 1 accuracy' });
    expect(classifyMetricHeader('Top-5 Error (%)')).toMatchObject({ direction: 'min', matched: 'top 5 error' });
    expect(classifyMetricHeader('#Params')).toMatchObject({ direction: 'min', matched: 'params' });
    const conflict = classifyMetricHeader('Accuracy / Latency');
    expect(conflict.direction).toBeNull();
    expect(conflict.reason).toMatch(/conflicting metric keywords/);
    expect(conflict.reason).toMatch(/accuracy/);
    expect(conflict.reason).toMatch(/latency/);
    const unknown = classifyMetricHeader('Mystery');
    expect(unknown.direction).toBeNull();
    expect(unknown.reason).toMatch(/unrecognized metric name/);
    expect(inferMetricDirection('Latency')).toBe('min');
    expect(inferMetricDirection('Accuracy')).toBe('max');
    expect(inferMetricDirection('Mystery')).toBeNull();
    void parseSourceTableNumber;
  });
});

describe('V0.4 column direction fields + confirmations', () => {
  const mixed = makeTable({
    colSpec: 'lccccc',
    header: String.raw`Method & Params (M) & Latency (ms) & Accuracy (\%) & FPS & Mystery \\`,
    rows: [
      String.raw`A & 86.2 & 12.5 & 75.1 & 24.3 & 5.0 \\`,
      String.raw`B & 62.1 & 8.0 & 81.2 & 28.4 & 3.0 \\`,
    ],
  });

  it('fills directionCertain / directionBasis / directionReason on parsed columns', () => {
    const model = mustParse(mixed);
    expect(model.columns.map((column) => column.headerText)).toEqual([
      'Method',
      'Params (M)',
      'Latency (ms)',
      'Accuracy (%)',
      'FPS',
      'Mystery',
    ]);
    expect(model.columns.map((column) => column.direction)).toEqual(['none', 'min', 'min', 'max', 'max', 'max']);
    expect(model.columns.map((column) => column.directionSource)).toEqual([
      'default', 'inferred', 'inferred', 'inferred', 'inferred', 'default',
    ]);
    expect(model.columns.map((column) => column.directionCertain)).toEqual([true, true, true, true, true, false]);
    expect(model.columns.map((column) => column.directionBasis)).toEqual([
      'default', 'metric', 'metric', 'metric', 'metric', 'default',
    ]);
    // Non-numeric column: no direction needed, certain.
    expect(model.columns[0].directionReason).toMatch(/non-numeric column/);
    // Recognized metric names carry the matched keyword in the reason.
    expect(model.columns[1].directionReason).toMatch(/params/);
    expect(model.columns[1].directionReason).toMatch(/lower-is-better/);
    expect(model.columns[2].directionReason).toMatch(/latency/);
    expect(model.columns[3].directionReason).toMatch(/accuracy/);
    expect(model.columns[4].directionReason).toMatch(/fps/);
    // Unknown numeric header: defaulted to max, but flagged uncertain.
    expect(model.columns[5]).toMatchObject({ direction: 'max', directionSource: 'default', directionCertain: false, directionBasis: 'default' });
    expect(model.columns[5].directionReason).toMatch(/unrecognized metric header/);
    expect(model.columns[5].directionReason).toMatch(/defaulted to higher-is-better/);
  });

  it('reports only unresolved uncertain numeric columns, with required flag and proposed direction', () => {
    const model = mustParse(mixed);
    const confirmations = getDirectionConfirmations(model);
    expect(confirmations).toHaveLength(1);
    expect(confirmations[0]).toEqual({
      column: 5,
      header: 'Mystery',
      direction: 'max',
      proposed: 'max',
      certain: false,
      reason: model.columns[5].directionReason,
      required: true,
      confirmed: false,
    });
    expect(uncertainDirectionColumns(model)).toEqual(confirmations);
    // Explicit direction overrides are treated as confirmation and remove the column from the list.
    expect(getDirectionConfirmations(model, { 5: 'min' })).toEqual([]);
    expect(getDirectionConfirmations(model, { 5: 'none' })).toEqual([]);
    // Confirming an already-certain column does not hide an unrelated uncertain column.
    expect(getDirectionConfirmations(model, { 1: 'max' }).map((entry) => entry.column)).toEqual([5]);
    // Invalid override values are ignored for confirmation purposes.
    expect(getDirectionConfirmations(model, { 5: 'sideways' as never }).map((entry) => entry.column)).toEqual([5]);
  });

  it('keeps buildSourceTablePatches pure: default max for unconfirmed columns, explicit overrides applied', () => {
    const model = mustParse(mixed);
    const unconfirmed = buildSourceTablePatches({ model, edits: {} });
    expect(unconfirmed.summary).toBe('10 highlight changes');
    expect(unconfirmed.patches).toHaveLength(10);
    expect(unconfirmed.table.columns[5]).toMatchObject({
      direction: 'max',
      directionSource: 'default',
      directionCertain: false,
      directionBasis: 'default',
    });
    expect(getDirectionConfirmations(unconfirmed.table).map((entry) => entry.column)).toEqual([5]);
    // Default max proposed for Mystery: A (5.0) best, B (3.0) second.
    expect(cellAt(unconfirmed.table, 1, 5)).toMatchObject({ bold: true, underline: false });
    expect(cellAt(unconfirmed.table, 2, 5)).toMatchObject({ bold: false, underline: true });

    // Confirmed min for Mystery: B (3.0) best, A (5.0) second.
    const minResult = buildSourceTablePatches({ model, edits: { directions: { 5: 'min' } } });
    expect(minResult.summary).toBe('10 highlight changes');
    expect(minResult.table.columns[5]).toMatchObject({
      direction: 'min',
      directionSource: 'explicit',
      directionCertain: true,
      directionBasis: 'explicit',
      directionReason: 'explicit direction override',
    });
    expect(cellAt(minResult.table, 1, 5)).toMatchObject({ value: '5.0', bold: false, underline: true });
    expect(cellAt(minResult.table, 2, 5)).toMatchObject({ value: '3.0', bold: true, underline: false });
    expect(getDirectionConfirmations(minResult.table)).toEqual([]);
    expect(getDirectionConfirmations(minResult.table, { 5: 'min' })).toEqual([]);
    const appliedMin = applyPatches(mixed, minResult.patches);
    expect(appliedMin).toContain(String.raw`A & \underline{86.2} & \underline{12.5} & \underline{75.1} & \underline{24.3} & \underline{5.0} \\`);
    expect(appliedMin).toContain(String.raw`B & \textbf{62.1} & \textbf{8.0} & \textbf{81.2} & \textbf{28.4} & \textbf{3.0} \\`);
    expectRangesInContent(appliedMin, minResult.table);

    // Confirmed none for Mystery: no managed marks for that column (8 highlight patches remain).
    const noneResult = buildSourceTablePatches({ model, edits: { directions: { 5: 'none' } } });
    expect(noneResult.summary).toBe('8 highlight changes');
    expect(noneResult.patches).toHaveLength(8);
    expect(noneResult.table.columns[5]).toMatchObject({
      direction: 'none',
      directionSource: 'explicit',
      directionCertain: true,
      directionBasis: 'explicit',
    });
    expect(cellAt(noneResult.table, 1, 5)).toMatchObject({ bold: false, underline: false });
    expect(cellAt(noneResult.table, 2, 5)).toMatchObject({ bold: false, underline: false });
    expect(getDirectionConfirmations(noneResult.table)).toEqual([]);
  });

  it('allows explicit overrides on known metric columns while keeping uncertain ones pending', () => {
    const model = mustParse(mixed);
    const result = buildSourceTablePatches({ model, edits: { directions: { 1: 'max' } } });
    expect(result.table.columns[1]).toMatchObject({
      direction: 'max',
      directionSource: 'explicit',
      directionCertain: true,
      directionBasis: 'explicit',
    });
    // Params max: A (86.2) best, B (62.1) second.
    expect(cellAt(result.table, 1, 1)).toMatchObject({ value: '86.2', bold: true, underline: false });
    expect(cellAt(result.table, 2, 1)).toMatchObject({ value: '62.1', bold: false, underline: true });
    expect(getDirectionConfirmations(result.table).map((entry) => entry.column)).toEqual([5]);
  });

  it('lets header arrows win over metric names and flags conflicting arrows as uncertain', () => {
    const arrows = makeTable({
      colSpec: 'lcccc',
      header: String.raw`Method & Params (M) $\uparrow$ & Accuracy (\%) $\downarrow$ & Latency (ms) & Both ↑↓ \\`,
      rows: [
        String.raw`A & 86.2 & 75.1 & 12.5 & 1 \\`,
        String.raw`B & 62.1 & 81.2 & 8.0 & 2 \\`,
      ],
    });
    const model = mustParse(arrows);
    // Arrows win even when the metric name implies the opposite direction.
    expect(model.columns[1]).toMatchObject({
      direction: 'max',
      directionSource: 'inferred',
      directionCertain: true,
      directionBasis: 'arrow',
    });
    expect(model.columns[1].directionReason).toMatch(/header arrow/);
    expect(model.columns[2]).toMatchObject({
      direction: 'min',
      directionSource: 'inferred',
      directionCertain: true,
      directionBasis: 'arrow',
    });
    // No arrows: Latency uses the metric heuristic.
    expect(model.columns[3]).toMatchObject({
      direction: 'min',
      directionSource: 'inferred',
      directionCertain: true,
      directionBasis: 'metric',
    });
    // Conflicting ↑↓: numeric column defaults to max but is uncertain and needs confirmation.
    expect(model.columns[4]).toMatchObject({
      direction: 'max',
      directionSource: 'default',
      directionCertain: false,
      directionBasis: 'default',
    });
    expect(model.columns[4].directionReason).toMatch(/conflicting header arrows/);
    const confirmations = getDirectionConfirmations(model);
    expect(confirmations).toHaveLength(1);
    expect(confirmations[0]).toMatchObject({ column: 4, header: 'Both ↑↓', direction: 'max', proposed: 'max', required: true, certain: false });
    expect(getDirectionConfirmations(model, { 4: 'min' })).toEqual([]);
    const confirmed = buildSourceTablePatches({ model, edits: { directions: { 4: 'min' } } });
    expect(confirmed.table.columns[4]).toMatchObject({
      direction: 'min',
      directionSource: 'explicit',
      directionCertain: true,
      directionBasis: 'explicit',
    });
    expect(cellAt(confirmed.table, 1, 4)).toMatchObject({ value: '1', bold: true });
    expect(cellAt(confirmed.table, 2, 4)).toMatchObject({ value: '2', bold: false, underline: true });
  });

  it('keeps metric names from forcing a direction on non-numeric columns, but arrows still apply', () => {
    const textMetrics = makeTable({
      colSpec: 'lll',
      header: String.raw`Method & Latency & Accuracy \\`,
      rows: [String.raw`A & fast & high \\`, String.raw`B & slow & low \\`],
    });
    const textModel = mustParse(textMetrics);
    expect(textModel.columns[1]).toMatchObject({
      direction: 'none',
      directionSource: 'default',
      directionCertain: true,
      directionBasis: 'default',
    });
    expect(textModel.columns[2]).toMatchObject({
      direction: 'none',
      directionSource: 'default',
      directionCertain: true,
      directionBasis: 'default',
    });
    expect(textModel.columns[1].directionReason).toMatch(/non-numeric column/);
    expect(getDirectionConfirmations(textModel)).toEqual([]);

    const textArrow = makeTable({
      colSpec: 'll',
      header: String.raw`Method & Latency $\uparrow$ \\`,
      rows: [String.raw`A & fast \\`, String.raw`B & slow \\`],
    });
    const arrowModel = mustParse(textArrow);
    expect(arrowModel.columns[1]).toMatchObject({
      direction: 'max',
      directionSource: 'inferred',
      directionCertain: true,
      directionBasis: 'arrow',
    });
    expect(getDirectionConfirmations(arrowModel)).toEqual([]);
  });

  it('detects newly numeric columns after value edits and lets explicit overrides confirm them', () => {
    const mysteryText = makeTable({
      colSpec: 'lcc',
      header: String.raw`Method & Mystery & Score \\`,
      rows: [String.raw`A & & 10 \\`, String.raw`B & & 20 \\`],
    });
    const base = mustParse(mysteryText);
    expect(base.columns[1]).toMatchObject({ direction: 'none', directionSource: 'default', directionCertain: true, directionBasis: 'default' });
    expect(base.columns[2]).toMatchObject({ direction: 'max', directionSource: 'inferred', directionCertain: true, directionBasis: 'metric' });
    expect(getDirectionConfirmations(base)).toEqual([]);

    // Typing numbers into the unknown/empty column makes it numeric and uncertain.
    const edited = buildSourceTablePatches({ model: base, edits: { values: { '1,1': '5', '2,1': '8' } } });
    expect(edited.summary).toBe('2 cell edits, 4 highlight changes');
    expect(edited.table.columns[1]).toMatchObject({
      direction: 'max',
      directionSource: 'default',
      directionCertain: false,
      directionBasis: 'default',
    });
    expect(edited.table.columns[1].directionReason).toMatch(/unrecognized metric header/);
    const pending = getDirectionConfirmations(edited.table);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ column: 1, header: 'Mystery', direction: 'max', proposed: 'max', required: true });
    // Default max: B (8) best, A (5) second.
    expect(cellAt(edited.table, 2, 1)).toMatchObject({ value: '8', bold: true });
    expect(cellAt(edited.table, 1, 1)).toMatchObject({ value: '5', underline: true });

    // Confirming min swaps the marks without touching the source values.
    const confirmed = buildSourceTablePatches({ model: base, edits: { values: { '1,1': '5', '2,1': '8' }, directions: { 1: 'min' } } });
    expect(confirmed.table.columns[1]).toMatchObject({
      direction: 'min',
      directionSource: 'explicit',
      directionCertain: true,
      directionBasis: 'explicit',
    });
    expect(getDirectionConfirmations(confirmed.table)).toEqual([]);
    expect(cellAt(confirmed.table, 1, 1)).toMatchObject({ value: '5', bold: true, underline: false });
    expect(cellAt(confirmed.table, 2, 1)).toMatchObject({ value: '8', bold: false, underline: true });
    expect(confirmed.summary).toBe('2 cell edits, 4 highlight changes');

    // Replacing the numbers with text makes the column non-numeric again: no confirmation needed.
    const textAgain = buildSourceTablePatches({ model: base, edits: { values: { '1,1': 'n/a', '2,1': 'n/a' } } });
    expect(textAgain.table.columns[1]).toMatchObject({
      direction: 'none',
      directionSource: 'default',
      directionCertain: true,
      directionBasis: 'default',
    });
    expect(getDirectionConfirmations(textAgain.table)).toEqual([]);
    expect(textAgain.summary).toBe('2 cell edits, 2 highlight changes');
  });

  it('reports readonly uncertain columns with required=false and keeps explicit overrides certain', () => {
    const readonlyTable = makeTable({
      colSpec: '@{}lc@{}',
      header: String.raw`H1 & H2 \\`,
      rows: [String.raw`A & 1 \\`, String.raw`B & 2 \\`],
    });
    const model = mustParse(readonlyTable);
    expect(model.editability).toBe('readonly');
    expect(model.columns[1]).toMatchObject({
      direction: 'max',
      directionSource: 'default',
      directionCertain: false,
      directionBasis: 'default',
    });
    const confirmations = getDirectionConfirmations(model);
    expect(confirmations).toHaveLength(1);
    expect(confirmations[0]).toMatchObject({
      column: 1,
      header: 'H2',
      direction: 'max',
      proposed: 'max',
      certain: false,
      required: false,
      confirmed: false,
    });
    expect(uncertainDirectionColumns(model)).toEqual(confirmations);
    const overridden = buildSourceTablePatches({ model, edits: { directions: { 1: 'min' } } });
    expect(overridden.table.columns[1]).toMatchObject({
      direction: 'min',
      directionSource: 'explicit',
      directionCertain: true,
      directionBasis: 'explicit',
    });
    expect(getDirectionConfirmations(overridden.table)).toEqual([]);
  });

  it('aligns existing fixtures with the new direction metadata', () => {
    const geoSrc = mustParse(GEO_STYLED);
    expect(geoSrc.columns.map((column) => column.directionBasis)).toEqual(['default', 'arrow', 'arrow', 'arrow', 'arrow']);
    expect(geoSrc.columns.map((column) => column.directionCertain)).toEqual([true, true, true, true, true]);
    expect(getDirectionConfirmations(geoSrc)).toEqual([]);

    const small = mustParse(SMALL_TABLE);
    expect(small.columns[1]).toMatchObject({ direction: 'max', directionSource: 'inferred', directionCertain: true, directionBasis: 'metric' });
    expect(small.columns[2]).toMatchObject({ direction: 'min', directionSource: 'inferred', directionCertain: true, directionBasis: 'arrow' });
    expect(getDirectionConfirmations(small)).toEqual([]);

    // Hline table without arrows: Loss becomes min via the metric heuristic (previously defaulted to max).
    const grid = makeTable({
      colSpec: '|l|c|r|',
      rules: 'hline',
      header: String.raw`Method & Acc & Loss \\`,
      rows: [String.raw`Alpha & 10 & 0.5 \\[2pt]`, String.raw`Beta & 20 & 0.4 \\*`],
    });
    const gridModel = mustParse(grid);
    expect(gridModel.columns.map((column) => column.direction)).toEqual(['none', 'max', 'min']);
    expect(gridModel.columns.map((column) => column.directionBasis)).toEqual(['default', 'metric', 'metric']);
    expect(gridModel.columns.map((column) => column.directionCertain)).toEqual([true, true, true]);
    expect(getDirectionConfirmations(gridModel)).toEqual([]);
  });
});


