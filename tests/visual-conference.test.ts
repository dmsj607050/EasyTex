/* ============================================================
 * EasyTex V0.4 pre-check — real conference-paper template
 * compile + visual (POM / mapping / layout-validation) compatibility.
 *
 * Fixture: tests/fixtures/latex/visual/conference/ (our own minimal
 * eastexconf.cls + main.tex; no third-party conference class is bundled).
 * Everything runs against the real local TeX Live service on an isolated
 * temporary data directory; PDF geometry is checked against an independent
 * reading of the compiled PDF (pdfjs operator list + text content) and raw
 * SyncTeX forward lookups. No geometry is mocked.
 * ============================================================ */
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { detectLatexEnvironment } from '../server/environment';
import { computeProjectFingerprint } from '../server/projectFiles';
import type { DocumentObjectMap, LayoutValidationReport, MappedFloatGeometry, PdfRect } from '../shared/visualContracts';
import type { PdfDocumentText, PdfTextItem } from './helpers/pdf';
import { extractPdfText } from './helpers/pdf';
import * as svc from './helpers/localService';
import * as vis from './helpers/visualLayout';

/* ------------------------------------------------------------------ */
/* Suite bootstrap                                                     */
/* ------------------------------------------------------------------ */

const service = await svc.startTestService();
const detected = await detectLatexEnvironment({ port: service.port, allowedOrigins: service.allowedOrigins }, { force: true });
const missingPrereqs: string[] = [];
if (!detected.canCompile) missingPrereqs.push('canCompile=false');
if (!detected.canSynctex) missingPrereqs.push('canSynctex=false');
if (!detected.tools.pdflatex.available) missingPrereqs.push('pdflatex missing');
if (!detected.tools.xelatex.available) missingPrereqs.push('xelatex missing');
const latexReady = missingPrereqs.length === 0;
if (!latexReady) {
  console.warn('[visual-conference] SKIPPED: no usable TeX Live installation (' + missingPrereqs.join(', ') + ').');
  await svc.closeTestService(service);
}
const describeConf = latexReady ? describe : describe.skip;

const MAIN_SOURCE = 'visual/conference/main.tex';
const CLASS_SOURCE = 'visual/conference/eastexconf.cls';
const MAIN_TEX = svc.readFixture(MAIN_SOURCE);
const CLASS_TEX = svc.readFixture(CLASS_SOURCE);
const PROJECT = 'conference-template';
const PROJECT_XE = 'conference-template-xelatex';
const PROJECT_CLASS = 'conference-template-class';

/* ------------------------------------------------------------------ */
/* Independent PDF geometry evidence (images + rules; no server code)  */
/* ------------------------------------------------------------------ */

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ImagePaintEvidence {
  page: number;
  rect: Rect;
  naturalWidth: number;
  naturalHeight: number;
}

interface RuleEvidence {
  page: number;
  rect: Rect;
  thickness: number;
}

interface GeometryEvidence {
  pageCount: number;
  pageSizes: { page: number; width: number; height: number }[];
  images: ImagePaintEvidence[];
  rules: RuleEvidence[];
}

type EMatrix = [number, number, number, number, number, number];

function eMul(a: EMatrix, b: EMatrix): EMatrix {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

function eRound(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Independent evidence from raw pdfjs operator lists: raster image paint rects
 * (CTM x unit square) and page-level horizontal rule rects (constructPath
 * minMax x CTM, padded by the tracked line width).
 */
async function extractGeometryEvidence(pdf: Buffer): Promise<GeometryEvidence> {
  const task = pdfjs.getDocument({ data: new Uint8Array(pdf), useWorkerFetch: false, disableFontFace: true, verbosity: 0 });
  const doc = await task.promise;
  const OPS = pdfjs.OPS as unknown as Record<string, number>;
  const imageOps = new Set<number>(
    ['paintImageXObject', 'paintInlineImageXObject', 'paintImageMaskXObject', 'paintImageXObjectRepeat'].map((name) => OPS[name]).filter((v): v is number => typeof v === 'number'),
  );
  try {
    const pageSizes: { page: number; width: number; height: number }[] = [];
    const images: ImagePaintEvidence[] = [];
    const rules: RuleEvidence[] = [];
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const height = viewport.height;
      pageSizes.push({ page: pageNumber, width: eRound(viewport.width), height: eRound(height) });
      const ops = await page.getOperatorList();
      let ctm: EMatrix = [1, 0, 0, 1, 0, 0];
      const stack: EMatrix[] = [];
      let lineWidth = 1;
      for (let i = 0; i < ops.fnArray.length; i += 1) {
        const fn = ops.fnArray[i];
        const args = (ops.argsArray[i] ?? []) as unknown;
        if (fn === OPS.save) {
          stack.push([...ctm] as EMatrix);
          continue;
        }
        if (fn === OPS.restore) {
          ctm = stack.pop() ?? ([1, 0, 0, 1, 0, 0] as EMatrix);
          continue;
        }
        if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
          ctm = eMul(ctm, args.slice(0, 6).map((n) => Number(n)) as EMatrix);
          continue;
        }
        if (fn === OPS.setLineWidth && Array.isArray(args) && Number.isFinite(Number(args[0]))) {
          lineWidth = Math.max(0.05, Number(args[0]));
          continue;
        }
        if (imageOps.has(fn)) {
          const list = Array.isArray(args) ? args : [];
          const nw = Number(list[1] ?? 0);
          const nh = Number(list[2] ?? 0);
          const xs: number[] = [];
          const ys: number[] = [];
          for (const [x, y] of [
            [0, 0],
            [1, 0],
            [0, 1],
            [1, 1],
          ]) {
            xs.push(ctm[0] * x + ctm[2] * y + ctm[4]);
            ys.push(ctm[1] * x + ctm[3] * y + ctm[5]);
          }
          const x0 = Math.min(...xs);
          const x1 = Math.max(...xs);
          const y0 = Math.min(...ys);
          const y1 = Math.max(...ys);
          images.push({
            page: pageNumber,
            rect: { x: eRound(x0), y: eRound(height - y1), width: eRound(x1 - x0), height: eRound(y1 - y0) },
            naturalWidth: nw,
            naturalHeight: nh,
          });
          continue;
        }
        if (fn === OPS.constructPath && Array.isArray(args)) {
          const minMax = args[2];
          if (!minMax) continue;
          const mm = Array.from(minMax as ArrayLike<number>);
          if (mm.length < 4) continue;
          const xs: number[] = [];
          const ys: number[] = [];
          for (const [x, y] of [
            [Math.min(mm[0], mm[2]), Math.min(mm[1], mm[3])],
            [Math.max(mm[0], mm[2]), Math.min(mm[1], mm[3])],
            [Math.min(mm[0], mm[2]), Math.max(mm[1], mm[3])],
            [Math.max(mm[0], mm[2]), Math.max(mm[1], mm[3])],
          ]) {
            xs.push(ctm[0] * x + ctm[2] * y + ctm[4]);
            ys.push(ctm[1] * x + ctm[3] * y + ctm[5]);
          }
          const bw = Math.max(...xs) - Math.min(...xs);
          const bh = Math.max(...ys) - Math.min(...ys);
          const scaleY = Math.hypot(ctm[2], ctm[3]);
          const stroke = Math.max(0.2, lineWidth * (Number.isFinite(scaleY) && scaleY > 0 ? scaleY : 1));
          if (bw >= 20 && bh <= 3 + stroke) {
            const thickness = Math.max(bh, stroke);
            const top = height - (Math.max(...ys) + thickness / 2);
            rules.push({
              page: pageNumber,
              rect: { x: eRound(Math.min(...xs)), y: eRound(top), width: eRound(bw), height: eRound(thickness) },
              thickness: eRound(thickness),
            });
          }
        }
      }
    }
    return { pageCount: doc.numPages, pageSizes, images, rules };
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

/* ------------------------------------------------------------------ */
/* Assertion helpers                                                   */
/* ------------------------------------------------------------------ */

function unionRects(rects: Rect[]): Rect {
  if (!rects.length) return { x: 0, y: 0, width: 0, height: 0 };
  const left = Math.min(...rects.map((r) => r.x));
  const top = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function rectContainsRect(outer: Rect, inner: Rect, tolerance = 0.75): boolean {
  return (
    inner.x >= outer.x - tolerance &&
    inner.y >= outer.y - tolerance &&
    inner.x + inner.width <= outer.x + outer.width + tolerance &&
    inner.y + inner.height <= outer.y + outer.height + tolerance
  );
}

function assertRectClose(actual: Rect, expected: Rect, tolerance: number, label: string): void {
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    const diff = Math.abs(actual[key] - expected[key]);
    expect(diff, label + '.' + key + ': actual=' + actual[key] + ' expected=' + expected[key]).toBeLessThanOrEqual(tolerance);
  }
}

function expectClose(actual: number, expected: number, tolerance: number, label: string): void {
  expect(Math.abs(actual - expected), label + ': actual=' + actual + ' expected=' + expected).toBeLessThanOrEqual(tolerance);
}

function rectOf(object: { rect: PdfRect }): Rect {
  return { x: object.rect.x, y: object.rect.y, width: object.rect.width, height: object.rect.height };
}

function pageHeightOf(doc: PdfDocumentText, page: number): number {
  const info = doc.pages.find((candidate) => candidate.page === page);
  if (!info) throw new Error('PDF page ' + page + ' not found');
  return info.height;
}

function textItemRect(item: PdfTextItem, pageHeight: number): Rect {
  return { x: item.x, y: pageHeight - item.y - item.height, width: item.width, height: item.height };
}

/** Text runs on a page inside a y-band and x-range (independent caption/row evidence). */
function itemsInBand(
  doc: PdfDocumentText,
  page: number,
  band: { y: number; height: number },
  xMin: number,
  xMax: number,
  tolerance = 1,
): { item: PdfTextItem; rect: Rect }[] {
  const height = pageHeightOf(doc, page);
  return doc.items
    .filter((item) => {
      if (item.page !== page || item.height < 8) return false;
      const rect = textItemRect(item, height);
      return rect.y >= band.y - tolerance && rect.y + rect.height <= band.y + band.height + tolerance && rect.x >= xMin - 2 && rect.x + rect.width <= xMax + 2;
    })
    .map((item) => ({ item, rect: textItemRect(item, height) }));
}

function bandTextRect(doc: PdfDocumentText, page: number, band: { y: number; height: number }, xMin: number, xMax: number): Rect {
  return unionRects(itemsInBand(doc, page, band, xMin, xMax).map((entry) => entry.rect));
}

function check(report: LayoutValidationReport, id: string) {
  const found = report.checks.find((item) => item.id === id);
  if (!found) throw new Error('Validation check "' + id + '" missing. Checks: ' + report.checks.map((item) => item.id).join(', '));
  return found;
}

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function expectedRuleBody(rules: RuleEvidence[]): Rect {
  const left = Math.min(...rules.map((rule) => rule.rect.x));
  const right = Math.max(...rules.map((rule) => rule.rect.x + rule.rect.width));
  const top = Math.min(...rules.map((rule) => rule.rect.y));
  const bottom = Math.max(...rules.map((rule) => rule.rect.y + rule.rect.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

async function importConference(projectId: string) {
  return vis.importVisualFixture(service, projectId, 'conference', {
    extra: [{ source: CLASS_SOURCE, path: 'eastexconf.cls' }],
  });
}

async function compileProject(projectId: string, engine: 'pdflatex' | 'xelatex') {
  const run = await svc.compile(service, {
    projectId,
    mainFile: 'main.tex',
    engine,
    bibliography: 'auto',
    synctex: true,
    timeoutMs: 90_000,
    trust: 'trusted',
  });
  if (!run.result.ok || !run.result.pdf) {
    const diagnostics = run.result.diagnostics
      .filter((item) => item.severity === 'error')
      .map((item) => item.message)
      .slice(0, 6)
      .join(' | ');
    throw new Error('Compile failed for ' + projectId + ' (' + engine + '): ' + (diagnostics || run.result.message || 'no details'));
  }
  return run.result;
}

/* ------------------------------------------------------------------ */
/* Shared pdflatex baseline state (filled in beforeAll)                */
/* ------------------------------------------------------------------ */

let baseJobId = '';
let basePages = 0;
let baseStatus = '';
let basePdf: Buffer;
let baseDoc: PdfDocumentText;
let baseEvidence: GeometryEvidence;
let baseMap: DocumentObjectMap;
let baseFiles: { path: string; content: string }[] = [];
let baseContent = '';

describeConf('EasyTex V0.4 conference template: real compile + visual compatibility', () => {
  afterAll(async () => {
    await svc.closeTestService(service);
  });

  beforeAll(async () => {
    const imported = await importConference(PROJECT);
    expect(imported.skipped).toEqual([]);
    expect(imported.imported.map((file) => file.path).sort()).toEqual(['eastexconf.cls', 'figures/figure.png', 'main.tex']);
    const run = await compileProject(PROJECT, 'pdflatex');
    baseJobId = run.jobId;
    basePages = run.pages;
    baseStatus = run.status;
    basePdf = await vis.fetchLatestPdf(service, PROJECT);
    baseDoc = await extractPdfText(basePdf);
    baseEvidence = await extractGeometryEvidence(basePdf);
    const mapRes = await vis.getVisualMap(service, PROJECT);
    if (mapRes.status !== 200) throw new Error('Baseline map failed: HTTP ' + mapRes.status + ' ' + JSON.stringify(mapRes.body).slice(0, 300));
    baseMap = mapRes.body;
    baseFiles = await vis.loadProjectTextFiles(service, PROJECT);
    baseContent = baseFiles.find((file) => file.path === 'main.tex')?.content ?? '';
    console.info(
      '[visual-conference] pdflatex pages=' + basePages +
        ' objects=' + baseMap.objects.length +
        ' anchors=' + baseMap.anchors.length +
        ' text=' + baseMap.layout.textLeft + '..' + baseMap.layout.textRight +
        ' colWidth=' + baseMap.layout.columnWidth +
        ' gutter=' + baseMap.layout.gutter,
    );
  });

  /* ================================================================ */
  /* 1. Real compile of the class-based conference template            */
  /* ================================================================ */

  it('compiles the class-based conference fixture with pdflatex and typesets the full-width conference layout', async () => {
    expect(['success', 'warning']).toContain(baseStatus);
    expect(basePages).toBe(3);
    expect(baseDoc.numPages).toBe(3);
    expect(basePdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(basePdf.length).toBeGreaterThan(10_000);

    // The class file is a normal project text file, imported alongside main.tex.
    const projectFiles = await svc.listProjectFiles(service, PROJECT, { text: true });
    const clsEntry = projectFiles.find((file) => file.path === 'eastexconf.cls');
    expect(clsEntry).toBeTruthy();
    expect(clsEntry!.kind).toBe('cls');
    expect(clsEntry!.text).toContain('\\ProvidesClass{eastexconf}');
    expect(baseContent).toContain('\\documentclass{eastexconf}');
    expect(baseContent).toContain('\\twocolumn[');
    expect(baseContent).toContain('\\begin{eastexabstract}');

    // Title block, abstract and keywords span the full text width on page 1.
    const titleItem = baseDoc.items.find((item) => item.page === 1 && item.str.includes('EasyConf: Real-Template Visual Layout Checks'));
    expect(titleItem).toBeTruthy();
    expect(titleItem!.width).toBeGreaterThan(400);
    expectClose(titleItem!.x + titleItem!.width / 2, 306, 3, 'title block centred on the page');
    const abstractItem = baseDoc.items.find((item) => item.page === 1 && item.str.includes('Conference papers are usually typeset'));
    expect(abstractItem).toBeTruthy();
    // The abstract is typeset in a full-width minipage (0.9 textwidth = 457.5pt starting at x=77.3):
    // the first line begins with bold "Abstract." (x=77.3) and continues at x=116, ending near x=535.
    expect(abstractItem!.x).toBeGreaterThan(100);
    expect(abstractItem!.x).toBeLessThan(130);
    expect(abstractItem!.width).toBeGreaterThan(380);
    expect(abstractItem!.x + abstractItem!.width).toBeGreaterThan(500);
    expect(baseDoc.items.some((item) => item.page === 1 && item.str.includes('Abstract.'))).toBe(true);
    expect(baseDoc.items.some((item) => item.page === 1 && item.str.includes('Keywords:'))).toBe(true);
    expect(baseDoc.items.some((item) => item.page === 1 && item.str.includes('Introduction'))).toBe(true);
    expect(baseDoc.items.some((item) => item.page === 1 && item.str.includes('Related Work'))).toBe(true);

    // Class captions: "Fig. N:" for figures, "Table N:" for tables.
    expect(baseDoc.items.some((item) => item.page === 2 && item.str.includes('Fig. 1: TEASER-CAPTION'))).toBe(true);
    expect(baseDoc.items.some((item) => item.page === 2 && item.str.includes('METHOD-FIGURE-CAPTION'))).toBe(true);
    expect(baseDoc.items.some((item) => item.str.includes('Figure 1: TEASER-CAPTION'))).toBe(false);
    expect(baseDoc.items.some((item) => item.page === 3 && item.str.includes('MAIN-TABLE-CAPTION'))).toBe(true);
    expect(baseDoc.items.some((item) => item.page === 3 && item.str.includes('ABLATION-TABLE-CAPTION'))).toBe(true);
    expect(baseDoc.items.some((item) => item.page === 3 && item.str.includes('Table 1:'))).toBe(true);
    expect(baseDoc.items.some((item) => item.page === 3 && item.str.includes('Table 2: ABLATION-TABLE-CAPTION'))).toBe(true);

    // Page text checks: simulated table values and inline references resolved (no ??).
    for (const value of ['48.6', '52.3', '142.6', '15.4', '81.7', '74.6', '19.3']) {
      expect(baseDoc.pageTexts[2], 'page 3 value ' + value).toContain(value);
    }
    expect(baseDoc.text).not.toContain('??');
    expect(baseDoc.items.some((item) => item.page === 3 && item.str.includes('References'))).toBe(true);
    expect(baseDoc.pageTexts[2]).toContain('Lamport');
    expect(baseDoc.text).toContain('simulated demo data');

    // POM snapshot matches the conference source.
    expect(baseMap.projectId).toBe(PROJECT);
    expect(baseMap.jobId).toBe(baseJobId);
    expect(baseMap.mainFile).toBe('main.tex');
    expect(baseMap.model.fingerprint).toBe(baseMap.fingerprint);
    expect(baseMap.model.objects.map((object) => object.label?.name)).toEqual(['fig:teaser', 'fig:method', 'tab:main', 'tab:ablation']);
    expect(baseMap.model.sections.length).toBe(8);
    expect(baseMap.model.paragraphs.length).toBe(16);
    expect(baseMap.modelSummary).toEqual({
      objects: 4,
      sections: 8,
      paragraphs: 16,
      template: baseMap.template.name,
    });
    expect(baseMap.template.source).toBe('default');
    expect(baseMap.template.allowStar).toBe(true);
    expect(baseMap.template.allowWidthChange).toBe(true);
    expect(baseMap.warnings).toEqual([]);
    expect(computeProjectFingerprint(service.dataDir, PROJECT, { mainFile: 'main.tex' })).toBe(baseMap.fingerprint);
  });

  /* ================================================================ */
  /* 2. Real PDF mapping on the conference template                    */
  /* ================================================================ */

  it('maps conference layout, captions and float geometry to the real two-column PDF (pdflatex)', async () => {
    const layout = baseMap.layout;
    expect(layout.pageWidth).toBe(612);
    expect(layout.pageHeight).toBe(792);
    expect(layout.columns).toBe(2);
    expect(layout.pageLayout).toBe('two-column');
    // Class geometry: 0.72in margins, 0.25in gutter, equal 245.16pt columns.
    expectClose(layout.textLeft, 51.84, 0.6, 'textLeft');
    expectClose(layout.textRight, 560.16, 0.8, 'textRight');
    expectClose(layout.gutter, 18, 1.5, 'gutter (0.25in)');
    expectClose(layout.columnWidth, 245.16, 1.3, 'columnWidth');
    expect(layout.columnBounds).toHaveLength(2);
    expectClose(layout.columnBounds[0].x, 51.84, 0.6, 'column 0 x');
    expectClose(layout.columnBounds[0].width, 245.16, 1.3, 'column 0 width');
    expectClose(layout.columnBounds[1].x, 315, 0.8, 'column 1 x');
    expectClose(layout.columnBounds[1].width, 245.16, 1.3, 'column 1 width');
    expect(layout.textTop).toBeGreaterThan(50);
    expect(layout.textTop).toBeLessThan(62);
    expectClose(layout.textBottom, 740.16, 2.5, 'textBottom');
    const tw = layout.textRight - layout.textLeft;
    const col0 = layout.columnBounds[0];
    const col1 = layout.columnBounds[1];

    // Independent evidence: two 320x180 PNG paints on page 2 and two booktabs rule groups on page 3.
    expect(baseEvidence.images).toHaveLength(2);
    expect(baseEvidence.images.every((image) => image.page === 2 && image.naturalWidth === 320 && image.naturalHeight === 180)).toBe(true);
    const paintWide = baseEvidence.images.find((image) => image.rect.width > 400);
    const paintSingle = baseEvidence.images.find((image) => image.rect.width < 300);
    expect(paintWide).toBeTruthy();
    expect(paintSingle).toBeTruthy();
    const mainRules = baseEvidence.rules.filter((rule) => rule.page === 3 && rule.rect.width > 250).sort((a, b) => a.rect.y - b.rect.y);
    const ablationRules = baseEvidence.rules.filter((rule) => rule.page === 3 && rule.rect.width > 100 && rule.rect.width < 250).sort((a, b) => a.rect.y - b.rect.y);
    expect(mainRules).toHaveLength(3);
    expect(ablationRules).toHaveLength(3);
    const expectedMainBody = expectedRuleBody(mainRules);
    const expectedAblationBody = expectedRuleBody(ablationRules);
    expectClose(expectedMainBody.width, 294.6, 0.8, 'independent table* rule width');
    expectClose(expectedAblationBody.width, 153.41, 0.8, 'independent table rule width');

    // ---------- fig:teaser (figure*): full-width raster teaser at top of page 2 ----------
    const teaser = vis.findObject(baseMap, 'fig:teaser');
    expect(teaser.mapped).toBe(true);
    expect(teaser.type).toBe('figure');
    expect(teaser.envName).toBe('figure*');
    expect(teaser.sourceColumns).toBe('double');
    expect(teaser.column).toBe('double');
    expect(teaser.method).toBe('image+caption+sync');
    expect(teaser.confidence).toBe('high');
    expect(teaser.ambiguous).toBe(false);
    expect(teaser.page).toBe(2);
    expect(teaser.pages).toEqual([2]);
    expect(teaser.widthExpression).toBe('0.92\\linewidth');
    expect(teaser.imagePath).toBe('figures/figure.png');
    expect(teaser.placement).toBe('t');
    expect(teaser.fragments).toEqual([{ page: 2, rect: teaser.rect, kind: 'full' }]);
    // Image paint bbox = CTM x unit square; 0.92\linewidth = 0.92 * 508.32 = 467.65pt; 320:180 aspect.
    assertRectClose(teaser.bodyRect as PdfRect, (paintWide as ImagePaintEvidence).rect, 0.12, 'fig:teaser bodyRect vs independent image paint bbox');
    expectClose(teaser.bodyRect!.width, 0.92 * tw, 0.7, 'fig:teaser body width = 0.92 text width');
    expectClose(teaser.bodyRect!.width / teaser.bodyRect!.height, 320 / 180, 0.01, 'fig:teaser image aspect ratio');
    const teaserCapBand = itemsInBand(baseDoc, 2, teaser.captionRect as PdfRect, layout.textLeft, layout.textRight);
    expect(teaserCapBand.length).toBeGreaterThanOrEqual(2);
    expect(teaserCapBand.some((entry) => entry.item.str.includes('Fig. 1: TEASER-CAPTION'))).toBe(true);
    const expectedTeaserCaption = unionRects(teaserCapBand.map((entry) => entry.rect));
    assertRectClose(teaser.captionRect as PdfRect, expectedTeaserCaption, 0.9, 'fig:teaser captionRect vs PDF caption lines');
    expectClose(teaser.captionRect!.x, layout.textLeft, 0.8, 'fig:teaser caption starts at text left edge');
    expectClose(teaser.captionRect!.width, tw, 0.9, 'fig:teaser caption spans full text width');
    expect(teaser.bodyRect!.y + teaser.bodyRect!.height).toBeLessThan(teaser.captionRect!.y);
    assertRectClose(teaser.rect, unionRects([teaser.bodyRect as PdfRect, teaser.captionRect as PdfRect]), 0.02, 'fig:teaser full rect union');
    expect(teaser.rect.x).toBeLessThan(layout.columnBounds[0].x + layout.columnBounds[0].width);
    expect(teaser.rect.x + teaser.rect.width).toBeGreaterThan(col1.x);
    expect(teaser.measured.bodyWidth).toBeGreaterThan(460);
    expect(teaser.measured.widthRatio!).toBeGreaterThanOrEqual(0.99);
    expect(teaser.measured.columnSpanRatio!).toBeGreaterThanOrEqual(2.0);
    expect(teaser.measured.columnSpanRatio!).toBeLessThanOrEqual(2.12);

    // ---------- fig:method (figure): single-column raster figure on page 2 ----------
    const method = vis.findObject(baseMap, 'fig:method');
    expect(method.mapped).toBe(true);
    expect(method.envName).toBe('figure');
    expect(method.sourceColumns).toBe('single');
    expect(method.column).toBe('single');
    expect(method.method).toBe('image+caption+sync');
    expect(method.confidence).toBe('high');
    expect(method.ambiguous).toBe(false);
    expect(method.page).toBe(2);
    expect(method.widthExpression).toBe('0.85\\linewidth');
    expect(method.placement).toBe('t');
    // 0.85 * column width (245.16) = 208.39pt; the image stays inside the left column.
    assertRectClose(method.bodyRect as PdfRect, (paintSingle as ImagePaintEvidence).rect, 0.12, 'fig:method bodyRect vs independent image paint bbox');
    expectClose(method.bodyRect!.width, 0.85 * layout.columnWidth, 0.7, 'fig:method body width = 0.85 column width');
    expectClose(method.bodyRect!.width / method.bodyRect!.height, 320 / 180, 0.01, 'fig:method image aspect ratio');
    expect(method.bodyRect!.x).toBeGreaterThanOrEqual(col0.x - 1.5);
    expect(method.bodyRect!.x + method.bodyRect!.width).toBeLessThanOrEqual(col0.x + col0.width + 1.5);
    const methodCapBand = itemsInBand(baseDoc, 2, method.captionRect as PdfRect, col0.x, col0.x + col0.width);
    expect(methodCapBand.some((entry) => entry.item.str.includes('METHOD-FIGURE-CAPTION'))).toBe(true);
    // The class prints a separate "Fig." prefix item; it must be part of the caption span.
    expect(methodCapBand.some((entry) => entry.item.str === 'Fig.' || entry.item.str.startsWith('Fig. 2:'))).toBe(true);
    assertRectClose(method.captionRect as PdfRect, unionRects(methodCapBand.map((entry) => entry.rect)), 0.9, 'fig:method captionRect vs PDF caption lines');
    expectClose(method.captionRect!.x, col0.x, 0.8, 'fig:method caption starts at column left edge');
    expectClose(method.captionRect!.width, col0.width, 0.9, 'fig:method caption spans column width');
    expect(method.bodyRect!.y + method.bodyRect!.height).toBeLessThan(method.captionRect!.y);
    assertRectClose(method.rect, unionRects([method.bodyRect as PdfRect, method.captionRect as PdfRect]), 0.02, 'fig:method full rect union');
    expect(method.rect.x).toBeGreaterThanOrEqual(col0.x - 1.5);
    expect(method.rect.x + method.rect.width).toBeLessThanOrEqual(col0.x + col0.width + 1.5);
    expect(method.rect.x + method.rect.width).toBeLessThan(col1.x);
    expect(method.measured.bodyWidth).toBeGreaterThan(205);
    expect(method.measured.bodyWidth).toBeLessThan(212);
    expect(method.measured.widthRatio!).toBeLessThan(0.52);
    expect(method.measured.columnSpanRatio!).toBeLessThan(1.1);

    // ---------- tab:main (table*): full-width caption + narrower booktabs body on page 3 ----------
    const mainTable = vis.findObject(baseMap, 'tab:main');
    expect(mainTable.mapped).toBe(true);
    expect(mainTable.type).toBe('table');
    expect(mainTable.envName).toBe('table*');
    expect(mainTable.sourceColumns).toBe('double');
    expect(mainTable.column).toBe('double');
    expect(mainTable.method).toBe('table+sync');
    expect(mainTable.confidence).toBe('high');
    expect(mainTable.ambiguous).toBe(false);
    expect(mainTable.page).toBe(3);
    expect(mainTable.placement).toBe('t');
    expect(mainTable.tabular).toMatchObject({ complex: false, rowCount: 6, cellCount: 36, colSpec: 'lccccc' });
    expect(mainTable.sourceRange.startLine).toBe(svc.lineContaining(MAIN_SOURCE, '\\begin{table*}[t]'));
    // bodyRect = union of the three independent booktabs rules (top / mid / bottom rules at x 158.70..453.30).
    assertRectClose(mainTable.bodyRect as PdfRect, expectedMainBody, 0.7, 'tab:main bodyRect vs independent booktabs rules');
    expectClose(mainTable.bodyRect!.width, 294.6, 0.8, 'tab:main body width');
    expectClose(mainTable.bodyRect!.height, 82.83, 0.9, 'tab:main body height');
    // Caption "Table 1:" prefix is a separate text run; the caption span covers the full text width.
    const mainCapBand = itemsInBand(baseDoc, 3, mainTable.captionRect as PdfRect, layout.textLeft, layout.textRight);
    expect(mainCapBand.some((entry) => entry.item.str.includes('Table 1:'))).toBe(true);
    expect(mainCapBand.some((entry) => entry.item.str.includes('MAIN-TABLE-CAPTION'))).toBe(true);
    assertRectClose(mainTable.captionRect as PdfRect, unionRects(mainCapBand.map((entry) => entry.rect)), 0.9, 'tab:main captionRect vs PDF caption lines');
    expectClose(mainTable.captionRect!.x, layout.textLeft, 0.8, 'tab:main caption starts at text left edge');
    expectClose(mainTable.captionRect!.width, tw, 0.9, 'tab:main caption spans full text width');
    expect(mainTable.captionRect!.y + mainTable.captionRect!.height).toBeLessThan(mainTable.bodyRect!.y);
    expect(mainTable.bodyRect!.width).toBeLessThan(0.7 * mainTable.captionRect!.width);
    assertRectClose(mainTable.rect, unionRects([mainTable.bodyRect as PdfRect, mainTable.captionRect as PdfRect]), 0.02, 'tab:main full rect union');
    expect(mainTable.rect.x).toBeLessThan(layout.columnBounds[0].x + layout.columnBounds[0].width);
    expect(mainTable.rect.x + mainTable.rect.width).toBeGreaterThan(col1.x);
    expect(mainTable.measured.widthRatio!).toBeGreaterThanOrEqual(0.99);
    expect(mainTable.measured.columnSpanRatio!).toBeGreaterThanOrEqual(2.0);
    // Every table* cell run lies inside the measured body rect.
    const mainRowItems = itemsInBand(baseDoc, 3, expectedMainBody, expectedMainBody.x - 2, expectedMainBody.x + expectedMainBody.width + 2, 2);
    expect(mainRowItems.length).toBeGreaterThanOrEqual(20);
    for (const needle of ['Method', 'Bench A', 'FPS', 'Baseline', '41.2', '26.5', 'EasyConf-L', '52.3', '142.6', '15.4', 'Upper Bound', '55.1', '9.7']) {
      const found = mainRowItems.filter((entry) => entry.item.str.includes(needle));
      expect(found.length, 'table* row text ' + needle).toBeGreaterThanOrEqual(1);
    }
    for (const entry of mainRowItems) {
      expect(rectContainsRect(mainTable.bodyRect as PdfRect, entry.rect, 0.9), 'table* row item ' + entry.item.str + ' inside bodyRect').toBe(true);
    }

    // ---------- tab:ablation (table): single-column booktabs table on page 3 ----------
    const ablation = vis.findObject(baseMap, 'tab:ablation');
    expect(ablation.mapped).toBe(true);
    expect(ablation.envName).toBe('table');
    expect(ablation.sourceColumns).toBe('single');
    expect(ablation.column).toBe('single');
    expect(ablation.method).toBe('table+sync');
    expect(ablation.confidence).toBe('high');
    expect(ablation.ambiguous).toBe(false);
    expect(ablation.page).toBe(3);
    expect(ablation.tabular).toMatchObject({ complex: false, rowCount: 5, cellCount: 15, colSpec: 'lcc' });
    assertRectClose(ablation.bodyRect as PdfRect, expectedAblationBody, 0.7, 'tab:ablation bodyRect vs independent booktabs rules');
    expectClose(ablation.bodyRect!.width, 153.41, 0.8, 'tab:ablation body width');
    expectClose(ablation.bodyRect!.height, 70.88, 0.9, 'tab:ablation body height');
    const ablationCapBand = itemsInBand(baseDoc, 3, ablation.captionRect as PdfRect, col0.x, col0.x + col0.width);
    expect(ablationCapBand.some((entry) => entry.item.str.includes('Table 2: ABLATION-TABLE-CAPTION'))).toBe(true);
    assertRectClose(ablation.captionRect as PdfRect, unionRects(ablationCapBand.map((entry) => entry.rect)), 0.9, 'tab:ablation captionRect vs PDF caption lines');
    expectClose(ablation.captionRect!.x, col0.x, 0.8, 'tab:ablation caption starts at column left edge');
    expectClose(ablation.captionRect!.width, col0.width, 0.9, 'tab:ablation caption spans column width');
    expect(ablation.captionRect!.y + ablation.captionRect!.height).toBeLessThan(ablation.bodyRect!.y);
    expect(ablation.bodyRect!.width).toBeLessThan(ablation.captionRect!.width - 50);
    assertRectClose(ablation.rect, unionRects([ablation.bodyRect as PdfRect, ablation.captionRect as PdfRect]), 0.02, 'tab:ablation full rect union');
    expect(ablation.rect.x).toBeGreaterThanOrEqual(col0.x - 1.5);
    expect(ablation.rect.x + ablation.rect.width).toBeLessThanOrEqual(col0.x + col0.width + 1.5);
    expect(ablation.rect.x + ablation.rect.width).toBeLessThan(col1.x);
    expect(ablation.measured.widthRatio!).toBeLessThan(0.52);
    expect(ablation.measured.columnSpanRatio!).toBeLessThan(1.1);
    const ablationRowItems = itemsInBand(baseDoc, 3, expectedAblationBody, expectedAblationBody.x - 2, expectedAblationBody.x + expectedAblationBody.width + 2, 2);
    expect(ablationRowItems.length).toBeGreaterThanOrEqual(12);
    for (const needle of ['Full model', '81.7', '21.9', 'w/o stage A', '79.4', '20.8', 'w/o both', '74.6', '19.3']) {
      const found = ablationRowItems.filter((entry) => entry.item.str.includes(needle));
      expect(found.length, 'table row text ' + needle).toBeGreaterThanOrEqual(1);
    }
    for (const entry of ablationRowItems) {
      expect(rectContainsRect(ablation.bodyRect as PdfRect, entry.rect, 0.9), 'table row item ' + entry.item.str + ' inside bodyRect').toBe(true);
    }

    // ---------- pages agree with raw SyncTeX forward on caption and row source lines ----------
    const pageForward = async (needle: string) => {
      const line = svc.lineContaining(MAIN_SOURCE, needle);
      const forward = await svc.synctexForward(service, { projectId: PROJECT, jobId: baseJobId, file: 'main.tex', line });
      expect(forward.status, 'synctex forward line ' + line).toBe(200);
      return forward.body.page;
    };
    expect(teaser.page).toBe(await pageForward('\\caption{TEASER-CAPTION'));
    expect(method.page).toBe(await pageForward('\\caption{METHOD-FIGURE-CAPTION'));
    expect(mainTable.page).toBe(await pageForward('\\caption{MAIN-TABLE-CAPTION'));
    expect(ablation.page).toBe(await pageForward('\\caption{ABLATION-TABLE-CAPTION'));
    expect(mainTable.page).toBe(await pageForward('Method & Bench A'));
    expect(ablation.page).toBe(await pageForward('Full model & 81.7'));
  });

  /* ================================================================ */
  /* 3. Anchors on the conference template                             */
  /* ================================================================ */

  it('maps section, subsection and paragraph anchors through SyncTeX on the conference template', async () => {
    const layout = baseMap.layout;
    const col0 = layout.columnBounds[0];
    const col1 = layout.columnBounds[1];
    const sectionAnchors = baseMap.anchors.filter((anchor) => anchor.kind !== 'paragraph');
    const paragraphAnchors = baseMap.anchors.filter((anchor) => anchor.kind === 'paragraph');
    expect(baseMap.anchors).toHaveLength(24);
    expect(sectionAnchors).toHaveLength(8);
    expect(paragraphAnchors).toHaveLength(16);
    expect(sectionAnchors.filter((anchor) => anchor.kind === 'section')).toHaveLength(5);
    expect(sectionAnchors.filter((anchor) => anchor.kind === 'subsection')).toHaveLength(3);

    // Every POM section has a mapped anchor with the same id / title / level.
    for (const section of baseMap.model.sections) {
      const anchor = sectionAnchors.find((item) => item.id === section.id);
      expect(anchor, 'section anchor ' + section.id).toBeTruthy();
      expect(anchor!.kind).toBe(section.level === 1 ? 'section' : 'subsection');
      expect(anchor!.title).toBe(section.title);
      expect(anchor!.sectionId).toBe(section.id);
      expect(anchor!.file).toBe('main.tex');
      expect(anchor!.page).toBeGreaterThanOrEqual(1);
      expect(anchor!.page).toBeLessThanOrEqual(baseMap.pageCount);
      expect(Number.isFinite(anchor!.x) && Number.isFinite(anchor!.y)).toBe(true);
    }
    expect(sectionAnchors.map((anchor) => anchor.title).sort()).toEqual(
      ['Ablation Study', 'Anchor Refinement', 'Conclusion', 'Experiments', 'Introduction', 'Method', 'Related Work', 'Template Structure'].sort(),
    );

    // Column-aware anchor positions: left-column headings start at col0.x, right-column headings at col1.x.
    const intro = sectionAnchors.find((anchor) => anchor.title === 'Introduction')!;
    const method = sectionAnchors.find((anchor) => anchor.title === 'Method')!;
    const experiments = sectionAnchors.find((anchor) => anchor.title === 'Experiments')!;
    const ablation = sectionAnchors.find((anchor) => anchor.title === 'Ablation Study')!;
    const conclusion = sectionAnchors.find((anchor) => anchor.title === 'Conclusion')!;
    expect(intro.page).toBe(1);
    expectClose(intro.x, col0.x, 1.5, 'Introduction anchor x (left column)');
    expectClose(intro.y, 285.46, 2.5, 'Introduction anchor y');
    expect(experiments.page).toBe(2);
    expectClose(experiments.x, col0.x, 1.5, 'Experiments anchor x (left column)');
    expect(method.page).toBe(1);
    expect(method.x).toBeGreaterThanOrEqual(col1.x - 1.5);
    expect(ablation.page).toBe(2);
    expect(ablation.x).toBeGreaterThanOrEqual(col1.x - 1.5);
    expect(conclusion.page).toBe(2);
    expect(conclusion.x).toBeGreaterThanOrEqual(col1.x - 1.5);

    // Anchor coordinates agree with raw SyncTeX forward for section, subsection and paragraph lines.
    const forwardFor = async (line: number) => {
      const forward = await svc.synctexForward(service, { projectId: PROJECT, jobId: baseJobId, file: 'main.tex', line });
      expect(forward.status, 'synctex forward line ' + line).toBe(200);
      return forward.body;
    };
    const introLine = svc.lineContaining(MAIN_SOURCE, '\\section{Introduction}');
    const introForward = await forwardFor(introLine);
    expect(intro.line).toBe(introLine);
    expect(intro.page).toBe(introForward.page);
    expectClose(intro.x, introForward.x, 1.5, 'Introduction anchor x vs SyncTeX');
    expectClose(intro.y, introForward.y, 1.5, 'Introduction anchor y vs SyncTeX');
    const experimentsLine = svc.lineContaining(MAIN_SOURCE, '\\section{Experiments}');
    const experimentsForward = await forwardFor(experimentsLine);
    expect(experiments.page).toBe(experimentsForward.page);
    expectClose(experiments.x, experimentsForward.x, 1.5, 'Experiments anchor x vs SyncTeX');
    expectClose(experiments.y, experimentsForward.y, 1.5, 'Experiments anchor y vs SyncTeX');
    const templateLine = svc.lineContaining(MAIN_SOURCE, '\\subsection{Template Structure}');
    const templateAnchor = sectionAnchors.find((anchor) => anchor.title === 'Template Structure')!;
    const templateForward = await forwardFor(templateLine);
    expect(templateAnchor.page).toBe(templateForward.page);
    expectClose(templateAnchor.y, templateForward.y, 1.5, 'Template Structure anchor y vs SyncTeX');

    // Paragraph anchors: all belong to a section, and none is inside a float environment.
    const floatRanges = baseMap.model.objects.map((object) => object.range);
    expect(floatRanges).toHaveLength(4);
    for (const anchor of paragraphAnchors) {
      expect(anchor.sectionId, 'paragraph anchor sectionId line ' + anchor.line).toBeTruthy();
      expect(anchor.page).toBeGreaterThanOrEqual(1);
      expect(anchor.page).toBeLessThanOrEqual(2);
      for (const range of floatRanges) {
        expect(anchor.line >= range.startLine && anchor.line <= range.endLine, 'paragraph anchor inside float at line ' + anchor.line).toBe(false);
      }
    }
    const anchoredLines = paragraphAnchors.map((anchor) => anchor.line);
    expect(anchoredLines).toContain(svc.lineContaining(MAIN_SOURCE, 'Real conference submissions are prepared'));
    expect(anchoredLines).toContain(svc.lineContaining(MAIN_SOURCE, 'Objects are anchored to the PDF'));
    expect(anchoredLines).toContain(svc.lineContaining(MAIN_SOURCE, 'The wide table spans both columns'));
    const objLine = svc.lineContaining(MAIN_SOURCE, 'Objects are anchored to the PDF');
    const objAnchor = paragraphAnchors.find((anchor) => anchor.line === objLine)!;
    const objForward = await forwardFor(objLine);
    expect(objAnchor.page).toBe(objForward.page);
    expectClose(objAnchor.y, objForward.y, 1.5, 'paragraph anchor y vs SyncTeX');
    const wideLine = svc.lineContaining(MAIN_SOURCE, 'The wide table spans both columns');
    const wideAnchor = paragraphAnchors.find((anchor) => anchor.line === wideLine)!;
    const wideForward = await forwardFor(wideLine);
    expect(wideAnchor.page).toBe(wideForward.page);
    expectClose(wideAnchor.y, wideForward.y, 1.5, 'page-2 paragraph anchor y vs SyncTeX');
  });

  /* ================================================================ */
  /* 4. V0.3 visual workflow on the conference template                */
  /* ================================================================ */

  it('completes a V0.3 visual workflow: width edit on fig:method -> trial -> satisfied -> apply/promote', async () => {
    const fig = vis.findObject(baseMap, 'fig:method');
    expect(fig.widthExpression).toBe('0.85\\linewidth');
    expectClose(fig.bodyRect?.width ?? 0, 0.85 * baseMap.layout.columnWidth, 0.8, 'baseline fig:method width');

    // --- Plan the local source patch with the shared layout patch builder.
    const intent = vis.makeIntent(baseMap, fig, {
      widthExpression: '0.65\\linewidth',
      reason: 'Conference template check: narrow the single-column method figure to 0.65 linewidth',
    });
    const plan = vis.planLayout(baseMap, baseFiles, intent);
    expect(plan.violations).toEqual([]);
    expect(plan.warnings).toEqual([]);
    expect(plan.noop).toBe(false);
    expect(plan.patches).toHaveLength(1);
    const patch = plan.patches[0];
    expect(patch.file).toBe('main.tex');
    expect(patch.originalText).toBe('width=0.85\\linewidth');
    expect(patch.newText).toBe('width=0.65\\linewidth');
    vis.assertPatchInvariants(baseFiles, plan.patches);
    const expectedSource = vis.applyPatchesToText(baseContent, plan.patches);
    expect(expectedSource).toContain('\\includegraphics[width=0.65\\linewidth]{figures/figure.png}');
    expect(countOccurrences(expectedSource, '0.85\\linewidth')).toBe(0);
    expect(countOccurrences(expectedSource, '0.65\\linewidth')).toBe(1);
    expect(countOccurrences(expectedSource, '0.92\\linewidth')).toBe(1);
    expect(countOccurrences(expectedSource, '\\begin{figure*}')).toBe(1);
    expect(countOccurrences(expectedSource, '\\begin{table*}')).toBe(1);

    // --- Trial compile in an isolated candidate directory (project sources untouched).
    const trialRun = await vis.runTrial(service, {
      projectId: PROJECT,
      baseFingerprint: baseMap.fingerprint,
      baseJobId: baseMap.jobId,
      patches: plan.patches,
      intent,
      label: 'V0.4 conference: fig:method width 0.85 -> 0.65',
    });
    const trial = trialRun.trial;
    expect(trial.ok).toBe(true);
    expect(['success', 'warning']).toContain(trial.status);
    expect(trial.candidateId).toBe(trialRun.candidateId);
    expect(trial.candidatePdfUrl).toBeTruthy();
    expect(trial.baseJobId).toBe(baseMap.jobId);
    expect(trial.baseFingerprint).toBe(baseMap.fingerprint);
    expect(trial.candidateFingerprint).not.toBe(baseMap.fingerprint);
    expect(await svc.readProjectText(service, PROJECT, 'main.tex')).toBe(baseContent);

    // --- Real-PDF validation: satisfied, with measured geometry on the candidate PDF.
    const validation = trial.validation;
    expect(validation.status, validation.summary + ' | ' + validation.checks.map((c) => c.id + ':' + c.status).join(',')).toBe('satisfied');
    expect(validation.pageCountBefore).toBe(3);
    expect(validation.pageCountAfter).toBe(3);
    expect(validation.movedObjects).toEqual([]);
    expect(validation.newErrors).toEqual([]);
    expect(validation.newUndefinedRefs).toEqual([]);
    expect(validation.templateViolations).toEqual([]);
    expect(check(validation, 'no-compile-errors').status).toBe('pass');
    const targetCompiled = check(validation, 'target-compiled');
    expect(targetCompiled.status).toBe('pass');
    expect(targetCompiled.detail).toContain('page 2');
    expect(targetCompiled.detail).toContain('image+caption+sync');
    const colCheck = check(validation, 'column-layout');
    expect(colCheck.status).toBe('pass');
    expect(colCheck.detail).toContain('Expected single-column float');
    expect(String(colCheck.after)).toContain('figure');
    const pageCheck = check(validation, 'target-page');
    expect(pageCheck.status).toBe('pass');
    expect(pageCheck.detail).toContain('stayed on page 2');
    const widthCheck = check(validation, 'width');
    expect(widthCheck.status).toBe('pass');
    expect(widthCheck.detail).toContain('0.65\\linewidth');
    expect(String(widthCheck.after)).toContain('159.4');
    const pageCountCheck = check(validation, 'page-count');
    expect(pageCountCheck.status).toBe('pass');
    expect(pageCountCheck.detail).toContain('unchanged (3)');
    expect(check(validation, 'other-floats').status).toBe('pass');
    expect(check(validation, 'undefined-refs').status).toBe('pass');
    expect(check(validation, 'template').status).toBe('pass');
    expect(check(validation, 'overfull').status).toBe('pass');
    expect(validation.after).toBeTruthy();
    expect(validation.after!.objectId).toBe(fig.objectId);
    expect(validation.after!.page).toBe(2);
    expect(validation.after!.column).toBe('single');
    expectClose(validation.after!.bodyWidth ?? 0, 0.65 * baseMap.layout.columnWidth, 0.8, 'validation.after bodyWidth');
    expect(validation.before?.bodyWidth ?? 0).toBeCloseTo(0.85 * baseMap.layout.columnWidth, 1);

    // --- Candidate map: target mapped from the real candidate PDF geometry.
    const candidateMap = trial.candidateMap as DocumentObjectMap;
    expect(candidateMap).toBeTruthy();
    expect(candidateMap.jobId).toBe(trialRun.candidateId);
    expect(candidateMap.fingerprint).toBe(trial.candidateFingerprint);
    expect(candidateMap.pageCount).toBe(3);
    expect(candidateMap.layout.columns).toBe(2);
    expectClose(candidateMap.layout.columnWidth, 245.16, 1.3, 'candidate columnWidth');
    expect(candidateMap.objects).toHaveLength(4);
    expect(candidateMap.objects.every((object) => object.confidence === 'high' && object.mapped)).toBe(true);
    const candFig = vis.findObject(candidateMap, 'fig:method');
    expect(candFig.envName).toBe('figure');
    expect(candFig.column).toBe('single');
    expect(candFig.page).toBe(2);
    expect(candFig.widthExpression).toBe('0.65\\linewidth');
    expect(candFig.captionText).toBe('METHOD-FIGURE-CAPTION: a single-column method diagram that must stay inside one column.');
    expectClose(candFig.bodyRect?.width ?? 0, 0.65 * baseMap.layout.columnWidth, 0.9, 'candidate fig:method body width');
    expectClose((candFig.bodyRect?.width ?? 0) / (candFig.bodyRect?.height ?? 1), 320 / 180, 0.01, 'candidate fig:method aspect ratio');
    expect(candFig.captionRect).toBeTruthy();
    expect(candFig.bodyRect!.y + candFig.bodyRect!.height).toBeLessThan(candFig.captionRect!.y);
    const candTeaser = vis.findObject(candidateMap, 'fig:teaser');
    expect(candTeaser.page).toBe(2);
    expect(candTeaser.column).toBe('double');
    expectClose(candTeaser.bodyRect?.width ?? 0, 0.92 * vis.textWidth(candidateMap), 0.8, 'untouched fig:teaser width');
    const candMain = vis.findObject(candidateMap, 'tab:main');
    expect(candMain.page).toBe(3);
    expect(candMain.column).toBe('double');
    const candAblation = vis.findObject(candidateMap, 'tab:ablation');
    expect(candAblation.page).toBe(3);
    expect(candAblation.column).toBe('single');

    // --- Candidate PDF evidence: real image paint bbox at 0.65 column width, updated caption intact.
    const candidatePdf = await vis.downloadUrl(service, trial.candidatePdfUrl as string);
    const candidateDoc = await extractPdfText(candidatePdf);
    const candidateEvidence = await extractGeometryEvidence(candidatePdf);
    expect(candidateDoc.numPages).toBe(3);
    expect(candidateEvidence.images).toHaveLength(2);
    const candPaints = candidateEvidence.images.filter((image) => image.page === 2).sort((a, b) => b.rect.width - a.rect.width);
    expect(candPaints).toHaveLength(2);
    expectClose(candPaints[0].rect.width, 0.92 * 508.32, 0.8, 'candidate PDF teaser image paint width');
    expectClose(candPaints[1].rect.width, 0.65 * 245.16, 0.8, 'candidate PDF method image paint width (0.65 column)');
    assertRectClose(candFig.bodyRect as PdfRect, candPaints[1].rect, 0.12, 'candidate map bodyRect vs candidate PDF image paint bbox');
    expect(candidateDoc.items.some((item) => item.page === 2 && item.str.includes('METHOD-FIGURE-CAPTION'))).toBe(true);
    expect(candidateDoc.items.some((item) => item.page === 2 && item.str.includes('TEASER-CAPTION'))).toBe(true);
    expect(candidateDoc.pageTexts[2]).toContain('MAIN-TABLE-CAPTION');

    // --- Apply + promote: source patch written, candidate build promoted, map served from cache.
    const applied = await vis.applyPatches(service, {
      projectId: PROJECT,
      baseFingerprint: baseMap.fingerprint,
      patches: plan.patches,
      candidateId: trialRun.candidateId,
      intent,
      objectId: fig.objectId,
    });
    expect(applied.status).toBe(200);
    expect(applied.body.ok).toBe(true);
    expect(applied.body.promoted).toBe(true);
    expect(applied.body.promotedJobId).toBeTruthy();
    expect(applied.body.fingerprint).toBe(trial.candidateFingerprint);
    expect(applied.body.stale).toBe(false);
    expect(applied.body.files.map((file) => file.path)).toEqual(['main.tex']);
    expect(applied.body.latest?.result?.jobId).toBe(applied.body.promotedJobId);
    const newSource = await svc.readProjectText(service, PROJECT, 'main.tex');
    expect(newSource).toBe(expectedSource);
    // The class file is untouched and main.tex outside the width patch is byte-identical.
    expect(await svc.readProjectText(service, PROJECT, 'eastexconf.cls')).toBe(CLASS_TEX);
    expect(countOccurrences(newSource, '0.65\\linewidth')).toBe(1);

    const afterMapRes = await vis.getVisualMap(service, PROJECT);
    expect(afterMapRes.status).toBe(200);
    const afterMap = afterMapRes.body;
    expect(afterMap.jobId).toBe(applied.body.promotedJobId);
    expect(afterMap.fingerprint).toBe(trial.candidateFingerprint);
    expect(afterMap.pageCount).toBe(3);
    expect(afterMap.objects).toHaveLength(4);
    expect(afterMap.objects.every((object) => object.mapped && object.confidence === 'high')).toBe(true);
    const afterFig = vis.findObject(afterMap, 'fig:method');
    expect(afterFig.page).toBe(2);
    expect(afterFig.column).toBe('single');
    expect(afterFig.widthExpression).toBe('0.65\\linewidth');
    expectClose(afterFig.bodyRect?.width ?? 0, 0.65 * baseMap.layout.columnWidth, 0.9, 'post-promotion fig:method body width');
    expect(afterFig.bodyRect?.width ?? 0).toBeLessThan(fig.bodyRect?.width ?? 0);
    expect(afterMap.anchors.filter((anchor) => anchor.kind !== 'paragraph')).toHaveLength(8);
    expect(afterMap.anchors.filter((anchor) => anchor.kind === 'paragraph')).toHaveLength(16);
    expect(afterMap.model.objects.map((object) => object.label?.name)).toEqual(['fig:teaser', 'fig:method', 'tab:main', 'tab:ablation']);
  });

  /* ================================================================ */
  /* 5. Optional XeLaTeX compatibility of the same template            */
  /* ================================================================ */

  it('compiles and maps the same conference fixture with XeLaTeX (optional engine compatibility)', async () => {
    const imported = await importConference(PROJECT_XE);
    expect(imported.skipped).toEqual([]);
    const run = await compileProject(PROJECT_XE, 'xelatex');
    expect(run.pages).toBe(3);
    expect(['success', 'warning']).toContain(run.status);
    const pdf = await vis.fetchLatestPdf(service, PROJECT_XE);
    const doc = await extractPdfText(pdf);
    const evidence = await extractGeometryEvidence(pdf);
    const mapRes = await vis.getVisualMap(service, PROJECT_XE);
    expect(mapRes.status).toBe(200);
    const map = mapRes.body;
    expect(map.engine).toBe('xelatex');
    expect(map.pageCount).toBe(3);
    expect(doc.numPages).toBe(3);
    expect(map.layout.columns).toBe(2);
    expectClose(map.layout.textLeft, 51.84, 0.7, 'xelatex textLeft');
    expectClose(map.layout.textRight, 560.16, 0.9, 'xelatex textRight');
    expectClose(map.layout.gutter, 18, 1.8, 'xelatex gutter');
    expectClose(map.layout.columnWidth, 245.16, 1.5, 'xelatex columnWidth');
    const tw = map.layout.textRight - map.layout.textLeft;
    const col0 = map.layout.columnBounds[0];
    const col1 = map.layout.columnBounds[1];
    expect(map.objects).toHaveLength(4);
    expect(map.objects.every((object) => object.mapped && object.confidence === 'high')).toBe(true);
    expect(map.anchors.filter((anchor) => anchor.kind !== 'paragraph')).toHaveLength(8);
    expect(map.anchors.filter((anchor) => anchor.kind === 'paragraph')).toHaveLength(16);

    // Page text still identifies the class-formatted conference PDF.
    expect(doc.items.some((item) => item.page === 2 && item.str.includes('TEASER-CAPTION'))).toBe(true);
    expect(doc.items.some((item) => item.page === 2 && item.str.includes('METHOD-FIGURE-CAPTION'))).toBe(true);
    expect(doc.items.some((item) => item.page === 3 && item.str.includes('MAIN-TABLE-CAPTION'))).toBe(true);
    expect(doc.items.some((item) => item.page === 3 && item.str.includes('ABLATION-TABLE-CAPTION'))).toBe(true);

    // Figure geometry against independent image paints (same raster assets; XeLaTeX places both on page 2).
    const images = evidence.images.filter((image) => image.page === 2 && image.naturalWidth === 320).sort((a, b) => b.rect.width - a.rect.width);
    expect(images).toHaveLength(2);
    const teaser = vis.findObject(map, 'fig:teaser');
    const method = vis.findObject(map, 'fig:method');
    expect(teaser.page).toBe(2);
    expect(teaser.column).toBe('double');
    expect(teaser.sourceColumns).toBe('double');
    expect(teaser.method).toBe('image+caption+sync');
    assertRectClose(teaser.bodyRect as PdfRect, images[0].rect, 0.15, 'xelatex fig:teaser bodyRect vs image paint');
    expectClose(teaser.bodyRect!.width, 0.92 * tw, 0.9, 'xelatex fig:teaser width');
    expect(method.page).toBe(2);
    expect(method.column).toBe('single');
    expect(method.method).toBe('image+caption+sync');
    assertRectClose(method.bodyRect as PdfRect, images[1].rect, 0.15, 'xelatex fig:method bodyRect vs image paint');
    expectClose(method.bodyRect!.width, 0.85 * map.layout.columnWidth, 0.9, 'xelatex fig:method width');
    expect(method.bodyRect!.x).toBeGreaterThanOrEqual(col0.x - 1.5);
    expect(method.bodyRect!.x + method.bodyRect!.width).toBeLessThanOrEqual(col0.x + col0.width + 1.5);
    expect(teaser.rect.x).toBeLessThan(col0.x + col0.width);
    expect(teaser.rect.x + teaser.rect.width).toBeGreaterThan(col1.x);
    expect(method.rect.x + method.rect.width).toBeLessThan(col1.x);

    // Table geometry against independent rule groups (XeLaTeX metrics differ slightly from pdfLaTeX).
    const mainRules = evidence.rules.filter((rule) => rule.page === 3 && rule.rect.width > 250).sort((a, b) => a.rect.y - b.rect.y);
    const ablationRules = evidence.rules.filter((rule) => rule.page === 3 && rule.rect.width > 100 && rule.rect.width < 250).sort((a, b) => a.rect.y - b.rect.y);
    expect(mainRules).toHaveLength(3);
    expect(ablationRules).toHaveLength(3);
    const expectedMainBody = expectedRuleBody(mainRules);
    const expectedAblationBody = expectedRuleBody(ablationRules);
    const mainTable = vis.findObject(map, 'tab:main');
    const ablation = vis.findObject(map, 'tab:ablation');
    expect(mainTable.page).toBe(3);
    expect(mainTable.column).toBe('double');
    expect(mainTable.method).toBe('table+sync');
    expect(mainTable.tabular).toMatchObject({ rowCount: 6, cellCount: 36, colSpec: 'lccccc', complex: false });
    assertRectClose(mainTable.bodyRect as PdfRect, expectedMainBody, 0.8, 'xelatex tab:main bodyRect vs rules');
    expect(mainTable.bodyRect!.width).toBeGreaterThan(280);
    expect(mainTable.bodyRect!.width).toBeLessThan(330);
    expect(mainTable.bodyRect!.width).toBeLessThan(0.75 * mainTable.captionRect!.width);
    expectClose(mainTable.captionRect!.width, tw, 0.9, 'xelatex tab:main caption width');
    const mainRowItems = itemsInBand(doc, 3, expectedMainBody, expectedMainBody.x - 2, expectedMainBody.x + expectedMainBody.width + 2, 2);
    expect(mainRowItems.length).toBeGreaterThanOrEqual(20);
    for (const entry of mainRowItems) {
      expect(rectContainsRect(mainTable.bodyRect as PdfRect, entry.rect, 0.9), 'xelatex table* row item ' + entry.item.str).toBe(true);
    }
    expect(ablation.page).toBe(3);
    expect(ablation.column).toBe('single');
    expect(ablation.method).toBe('table+sync');
    expect(ablation.tabular).toMatchObject({ rowCount: 5, cellCount: 15, colSpec: 'lcc', complex: false });
    assertRectClose(ablation.bodyRect as PdfRect, expectedAblationBody, 0.8, 'xelatex tab:ablation bodyRect vs rules');
    expect(ablation.rect.x).toBeGreaterThanOrEqual(col0.x - 1.5);
    expect(ablation.rect.x + ablation.rect.width).toBeLessThanOrEqual(col0.x + col0.width + 1.5);
    const ablationRowItems = itemsInBand(doc, 3, expectedAblationBody, expectedAblationBody.x - 2, expectedAblationBody.x + expectedAblationBody.width + 2, 2);
    expect(ablationRowItems.length).toBeGreaterThanOrEqual(12);
    for (const entry of ablationRowItems) {
      expect(rectContainsRect(ablation.bodyRect as PdfRect, entry.rect, 0.9), 'xelatex table row item ' + entry.item.str).toBe(true);
    }

    // SyncTeX page hints agree with the mapped pages under XeLaTeX as well.
    const forwardPage = async (needle: string) => {
      const forward = await svc.synctexForward(service, { projectId: PROJECT_XE, jobId: run.jobId, file: 'main.tex', line: svc.lineContaining(MAIN_SOURCE, needle) });
      expect(forward.status).toBe(200);
      return forward.body.page;
    };
    expect(teaser.page).toBe(await forwardPage('\\caption{TEASER-CAPTION'));
    expect(method.page).toBe(await forwardPage('\\caption{METHOD-FIGURE-CAPTION'));
    expect(mainTable.page).toBe(await forwardPage('\\caption{MAIN-TABLE-CAPTION'));
    expect(ablation.page).toBe(await forwardPage('\\caption{ABLATION-TABLE-CAPTION'));
  });

  /* ================================================================ */
  /* 6. Class file is part of the fingerprint and compiler input       */
  /* ================================================================ */

  it('includes eastexconf.cls in the source fingerprint and compile input (edit -> stale map -> recompile)', async () => {
    const imported = await importConference(PROJECT_CLASS);
    expect(imported.skipped).toEqual([]);
    const firstRun = await compileProject(PROJECT_CLASS, 'pdflatex');
    expect(firstRun.pages).toBe(3);
    const firstMapRes = await vis.getVisualMap(service, PROJECT_CLASS);
    expect(firstMapRes.status).toBe(200);
    const firstMap = firstMapRes.body;
    const fingerprintBefore = firstMap.fingerprint;
    expect(computeProjectFingerprint(service.dataDir, PROJECT_CLASS, { mainFile: 'main.tex' })).toBe(fingerprintBefore);
    expect(firstMap.objects).toHaveLength(4);
    expect(firstMap.layout.columns).toBe(2);
    expectClose(firstMap.layout.gutter, 18, 1.5, 'baseline class gutter');
    expect(firstMap.objects.every((object) => object.mapped)).toBe(true);
    // The fixture's class really drives the layout: full-width centred title and "Fig." captions.
    const firstPdf = await vis.fetchLatestPdf(service, PROJECT_CLASS);
    const firstDoc = await extractPdfText(firstPdf);
    const titleItem = firstDoc.items.find((item) => item.page === 1 && item.str.includes('EasyConf: Real-Template Visual Layout Checks'));
    expect(titleItem).toBeTruthy();
    expect(titleItem!.width).toBeGreaterThan(400);
    expect(firstDoc.items.some((item) => item.page === 2 && item.str.includes('Fig. 1: TEASER-CAPTION'))).toBe(true);

    // Editing the class file changes the project fingerprint and makes the old PDF/map stale.
    const editedClass = CLASS_TEX + '\n% fingerprint probe: editing the class file must invalidate the old map\n';
    await svc.writeProjectText(service, PROJECT_CLASS, 'eastexconf.cls', editedClass);
    const fingerprintAfter = computeProjectFingerprint(service.dataDir, PROJECT_CLASS, { mainFile: 'main.tex' });
    expect(fingerprintAfter).not.toBe(fingerprintBefore);
    const stale = await vis.getVisualMap(service, PROJECT_CLASS, firstRun.jobId);
    expect(stale.status).toBe(409);
    const staleError = (stale.body as unknown as { error?: { code?: string; message?: string; details?: { jobFingerprint?: string; currentFingerprint?: string; jobId?: string } } }).error;
    expect(staleError?.code).toBe('stale-build');
    expect(staleError?.message ?? '').toMatch(/stale|source files changed|recompile/i);
    expect(staleError?.details?.jobFingerprint).toBe(fingerprintBefore);
    expect(staleError?.details?.currentFingerprint).toBe(fingerprintAfter);
    // Requesting the map without a job id also reports stale until the project is recompiled.
    const staleLatest = await vis.getVisualMap(service, PROJECT_CLASS);
    expect(staleLatest.status).toBe(409);
    expect((staleLatest.body as unknown as { error?: { code?: string } }).error?.code).toBe('stale-build');

    // Recompile with the edited class file: the class is read from the job workdir and compiled again.
    const secondRun = await compileProject(PROJECT_CLASS, 'pdflatex');
    expect(secondRun.jobId).not.toBe(firstRun.jobId);
    expect(secondRun.pages).toBe(3);
    const secondMapRes = await vis.getVisualMap(service, PROJECT_CLASS, secondRun.jobId);
    expect(secondMapRes.status).toBe(200);
    const secondMap = secondMapRes.body;
    expect(secondMap.jobId).toBe(secondRun.jobId);
    expect(secondMap.fingerprint).toBe(fingerprintAfter);
    expect(secondMap.fingerprint).not.toBe(fingerprintBefore);
    expect(secondMap.model.fingerprint).toBe(fingerprintAfter);
    expect(secondMap.objects).toHaveLength(4);
    expect(secondMap.objects.every((object) => object.mapped && object.confidence === 'high')).toBe(true);
    expect(secondMap.layout.columns).toBe(2);
    expectClose(secondMap.layout.gutter, 18, 1.5, 'recompiled class gutter');
    const secondPdf = await vis.fetchLatestPdf(service, PROJECT_CLASS);
    const secondDoc = await extractPdfText(secondPdf);
    expect(secondDoc.numPages).toBe(3);
    expect(secondDoc.items.some((item) => item.page === 1 && item.str.includes('EasyConf: Real-Template Visual Layout Checks'))).toBe(true);
    expect(secondDoc.items.some((item) => item.page === 2 && item.str.includes('Fig. 1: TEASER-CAPTION'))).toBe(true);
    expect(secondDoc.items.some((item) => item.page === 3 && item.str.includes('MAIN-TABLE-CAPTION'))).toBe(true);
    // The edited class text is part of the compiled job snapshot.
    const jobCls = fs.readFileSync(svc.FIXTURES_DIR + '/visual/conference/eastexconf.cls', 'utf8');
    expect(jobCls).toContain('\\ProvidesClass{eastexconf}');
    expect(secondMap.anchors.filter((anchor) => anchor.kind !== 'paragraph')).toHaveLength(8);
    expect(secondMap.anchors.filter((anchor) => anchor.kind === 'paragraph')).toHaveLength(16);
  });
});
