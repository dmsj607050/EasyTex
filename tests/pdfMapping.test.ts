/* ============================================================
 * EasyTex V0.3 — PDF geometry + object-to-PDF mapping tests.
 *
 * Every test compiles a real LaTeX document through the isolated local
 * service (temporary data dir, ephemeral port) and compares the object map
 * against an INDEPENDENT reading of the compiled PDF (the inline evidence
 * extractor below: raw pdfjs operator list + text content) and raw SyncTeX
 * forward lookups.
 * No PDF geometry, caption position or page number is mocked.
 * ============================================================ */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { detectLatexEnvironment } from '../server/environment';
import { getJobDir, readJobMeta } from '../server/jobStore';
import { computeProjectFingerprint, listProjectFiles } from '../server/projectFiles';
import { clusterTextRows, extractPdfGeometry, findCaptionMatches } from '../server/pdfGeometry';
import {
  StaleBuildError,
  SynctexUnavailableError,
  buildDocumentObjectMap,
  computeWorkFingerprint,
  getOfficialObjectMap,
} from '../server/objectMapping';
import type { DocumentObjectMap, MappedFloatGeometry, PdfRect } from '../shared/visualContracts';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as svc from './helpers/localService';


/* ------------------------------------------------------------------ */
/* Independent PDF evidence extractor (separate from server/pdfGeometry) */
/* ------------------------------------------------------------------ */

interface EvidenceTextItem {
  page: number;
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontName: string;
  xTop: number;
  yTop: number;
  baselineTop: number;
}

interface EvidenceRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface EvidenceGraphic {
  page: number;
  kind: 'image' | 'form';
  rect: EvidenceRect;
  pdfRect: EvidenceRect;
  depth: number;
  naturalWidth?: number;
  naturalHeight?: number;
}

interface EvidenceRule {
  page: number;
  rect: EvidenceRect;
  thickness: number;
}

interface EvidencePage {
  page: number;
  width: number;
  height: number;
  textItems: EvidenceTextItem[];
  images: EvidenceGraphic[];
  forms: EvidenceGraphic[];
  rules: EvidenceRule[];
  text: string;
}

interface PdfEvidence {
  pages: EvidencePage[];
  textItems: EvidenceTextItem[];
  images: EvidenceGraphic[];
  forms: EvidenceGraphic[];
  rules: EvidenceRule[];
}

type EMatrix = [number, number, number, number, number, number];
const E_IDENTITY: EMatrix = [1, 0, 0, 1, 0, 0];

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

function eMatrix(value: unknown): EMatrix | null {
  if (!value) return null;
  const arr = Array.from(value as ArrayLike<number>);
  if (arr.length < 6) return null;
  const m = arr.slice(0, 6).map((n) => Number(n));
  return m.some((n) => !Number.isFinite(n)) ? null : (m as EMatrix);
}

interface EBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function eTransformBox(m: EMatrix, box: EBox): EBox {
  const pts = [
    [box.x0, box.y0],
    [box.x1, box.y0],
    [box.x0, box.y1],
    [box.x1, box.y1],
  ].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

function eRound(value: number): number {
  return Math.round(value * 100) / 100;
}

function eTopLeft(box: EBox, pageHeight: number): EvidenceRect {
  return { x: eRound(box.x0), y: eRound(pageHeight - box.y1), width: eRound(box.x1 - box.x0), height: eRound(box.y1 - box.y0) };
}

function ePdfRect(box: EBox): EvidenceRect {
  return { x: eRound(box.x0), y: eRound(box.y0), width: eRound(box.x1 - box.x0), height: eRound(box.y1 - box.y0) };
}

/**
 * Read the compiled PDF independently of server/pdfGeometry.ts: raw pdfjs text
 * content plus operator-list CTM tracking for image paints, Form XObject BBoxes
 * and page-level horizontal/vertical rules.
 */
async function extractIndependentPdfEvidence(input: Uint8Array | Buffer): Promise<PdfEvidence> {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useWorkerFetch: false, disableFontFace: true, verbosity: 0 });
  const doc = await task.promise;
  const OPS = pdfjs.OPS as unknown as Record<string, number>;
  const imageOps = new Set<number>(
    ['paintImageXObject', 'paintInlineImageXObject', 'paintImageMaskXObject', 'paintImageXObjectRepeat', 'paintInlineImageXObjectGroup', 'paintImageMaskXObjectGroup']
      .map((name) => OPS[name])
      .filter((value): value is number => typeof value === 'number'),
  );
  try {
    const pages: EvidencePage[] = [];
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const width = eRound(viewport.width);
      const height = eRound(viewport.height);
      const [content, operatorList] = await Promise.all([page.getTextContent(), page.getOperatorList()]);
      const textItems: EvidenceTextItem[] = [];
      for (const raw of content.items) {
        if (!('str' in raw)) continue;
        const item = raw as { str: string; transform?: number[]; width?: number; height?: number; fontName?: string };
        if (!item.str || !item.str.trim()) continue;
        const transform = item.transform ?? [1, 0, 0, 1, 0, 0];
        const x = Number(transform[4] ?? 0);
        const y = Number(transform[5] ?? 0);
        const h = Number(item.height ?? 0);
        const w = Number(item.width ?? 0);
        const baselineTop = height - y;
        textItems.push({
          page: pageNumber,
          str: item.str,
          x: eRound(x),
          y: eRound(y),
          width: eRound(w),
          height: eRound(h),
          fontName: String(item.fontName ?? ''),
          xTop: eRound(x),
          yTop: eRound(baselineTop - h),
          baselineTop: eRound(baselineTop),
        });
      }
      const images: EvidenceGraphic[] = [];
      const forms: EvidenceGraphic[] = [];
      const rules: EvidenceRule[] = [];
      const fnArray = operatorList.fnArray as ArrayLike<number>;
      const argsArray = operatorList.argsArray as ArrayLike<unknown>;
      let ctm: EMatrix = [...E_IDENTITY] as EMatrix;
      const saveStack: EMatrix[] = [];
      const formStack: EMatrix[] = [];
      let formDepth = 0;
      let lineWidth = 1;
      const unit: EBox = { x0: 0, y0: 0, x1: 1, y1: 1 };
      for (let i = 0; i < fnArray.length; i += 1) {
        const fn = fnArray[i];
        const args = argsArray[i];
        if (fn === OPS.save) {
          saveStack.push([...ctm] as EMatrix);
          continue;
        }
        if (fn === OPS.restore) {
          ctm = saveStack.pop() ?? ([...E_IDENTITY] as EMatrix);
          continue;
        }
        if (fn === OPS.transform) {
          const m = eMatrix(args);
          if (m) ctm = eMul(ctm, m);
          continue;
        }
        if (fn === OPS.setLineWidth && Array.isArray(args) && Number.isFinite(Number(args[0]))) {
          lineWidth = Math.max(0.05, Number(args[0]));
          continue;
        }
        if (fn === OPS.paintFormXObjectBegin) {
          const list = Array.isArray(args) ? args : [];
          const matrix = eMatrix(list[0]);
          formStack.push([...ctm] as EMatrix);
          formDepth += 1;
          if (matrix) ctm = eMul(ctm, matrix);
          const bboxRaw = list[1];
          if (bboxRaw) {
            const b = Array.from(bboxRaw as ArrayLike<number>);
            if (b.length >= 4) {
              const box = eTransformBox(ctm, { x0: Math.min(b[0], b[2]), y0: Math.min(b[1], b[3]), x1: Math.max(b[0], b[2]), y1: Math.max(b[1], b[3]) });
              const rect = eTopLeft(box, height);
              if (rect.width > 2 && rect.height > 2) {
                forms.push({
                  page: pageNumber,
                  kind: 'form',
                  rect,
                  pdfRect: ePdfRect(box),
                  depth: formDepth,
                  naturalWidth: eRound(Math.abs(b[2] - b[0])),
                  naturalHeight: eRound(Math.abs(b[3] - b[1])),
                });
              }
            }
          }
          continue;
        }
        if (fn === OPS.paintFormXObjectEnd) {
          formDepth = Math.max(0, formDepth - 1);
          ctm = formStack.pop() ?? ctm;
          continue;
        }
        if (imageOps.has(fn)) {
          if (fn === OPS.paintImageXObjectRepeat) {
            const list = Array.isArray(args) ? args : [];
            const sx = Number(list[1]) || 1;
            const sy = Number(list[2]) || 1;
            const positions = Array.from((list[3] ?? []) as ArrayLike<number>);
            for (let k = 0; k + 1 < positions.length; k += 2) {
              const px = Number(positions[k]);
              const py = Number(positions[k + 1]);
              const box = eTransformBox(ctm, { x0: px, y0: py, x1: px + sx, y1: py + sy });
              images.push({ page: pageNumber, kind: 'image', rect: eTopLeft(box, height), pdfRect: ePdfRect(box), depth: formDepth });
            }
            continue;
          }
          if (fn === OPS.paintInlineImageXObjectGroup) {
            const list = Array.isArray(args) ? args : [];
            const map = Array.isArray(list[1]) ? (list[1] as Array<{ transform?: number[] }>) : [];
            for (const entry of map) {
              if (entry && Array.isArray(entry.transform)) {
                const m = eMatrix(entry.transform);
                if (m) {
                  const box = eTransformBox(eMul(ctm, m), unit);
                  images.push({ page: pageNumber, kind: 'image', rect: eTopLeft(box, height), pdfRect: ePdfRect(box), depth: formDepth });
                }
              }
            }
            continue;
          }
          const box = eTransformBox(ctm, unit);
          const list = Array.isArray(args) ? args : [];
          const nw = Number(list[1]);
          const nh = Number(list[2]);
          images.push({
            page: pageNumber,
            kind: 'image',
            rect: eTopLeft(box, height),
            pdfRect: ePdfRect(box),
            depth: formDepth,
            ...(Number.isFinite(nw) && nw > 0 ? { naturalWidth: nw } : {}),
            ...(Number.isFinite(nh) && nh > 0 ? { naturalHeight: nh } : {}),
          });
          continue;
        }
        if (fn === OPS.constructPath && formDepth === 0) {
          const list = Array.isArray(args) ? args : [];
          const minMax = list[2];
          if (!minMax) continue;
          const mm = Array.from(minMax as ArrayLike<number>);
          if (mm.length < 4) continue;
          const box = eTransformBox(ctm, { x0: Math.min(mm[0], mm[2]), y0: Math.min(mm[1], mm[3]), x1: Math.max(mm[0], mm[2]), y1: Math.max(mm[1], mm[3]) });
          const bw = box.x1 - box.x0;
          const bh = box.y1 - box.y0;
          const scaleY = Math.hypot(ctm[2], ctm[3]);
          const stroke = Math.max(0.2, lineWidth * (Number.isFinite(scaleY) && scaleY > 0 ? scaleY : 1));
          const horizontal = bw >= 12 && bh <= 3 + stroke;
          const vertical = bh >= 12 && bw <= 3 + stroke;
          if (horizontal || vertical) {
            const thickness = horizontal ? Math.max(bh, stroke) : Math.max(bw, stroke);
            const padded: EBox = horizontal
              ? { x0: box.x0, x1: box.x1, y0: box.y0 - thickness / 2, y1: box.y1 + thickness / 2 }
              : { x0: box.x0 - thickness / 2, x1: box.x1 + thickness / 2, y0: box.y0, y1: box.y1 };
            rules.push({ page: pageNumber, rect: eTopLeft(padded, height), thickness: eRound(thickness) });
          }
        }
      }
      pages.push({ page: pageNumber, width, height, textItems, images, forms, rules, text: textItems.map((item) => item.str).join(' ') });
    }
    return {
      pages,
      textItems: pages.flatMap((page) => page.textItems),
      images: pages.flatMap((page) => page.images),
      forms: pages.flatMap((page) => page.forms),
      rules: pages.flatMap((page) => page.rules),
    };
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

function unionRects(rects: EvidenceRect[]): EvidenceRect {
  if (!rects.length) return { x: 0, y: 0, width: 0, height: 0 };
  const left = Math.min(...rects.map((r) => r.x));
  const top = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function rectContainsRect(outer: EvidenceRect, inner: EvidenceRect, tolerance = 0.75): boolean {
  return (
    inner.x >= outer.x - tolerance &&
    inner.y >= outer.y - tolerance &&
    inner.x + inner.width <= outer.x + outer.width + tolerance &&
    inner.y + inner.height <= outer.y + outer.height + tolerance
  );
}

function evidenceItemRect(item: EvidenceTextItem): EvidenceRect {
  return { x: item.xTop, y: item.yTop, width: item.width, height: item.height };
}

function itemsContaining(evidence: PdfEvidence, page: number, needle: string): EvidenceTextItem[] {
  return evidence.textItems.filter((item) => item.page === page && item.str.includes(needle));
}

function itemContaining(evidence: PdfEvidence, page: number, needle: string): EvidenceTextItem {
  const found = itemsContaining(evidence, page, needle);
  if (!found.length) throw new Error('Text run containing ' + JSON.stringify(needle) + ' not found on page ' + page);
  return found[0];
}

function textRectContainingAny(evidence: PdfEvidence, page: number, needles: string[]): EvidenceRect {
  const rects: EvidenceRect[] = [];
  for (const needle of needles) {
    for (const item of itemsContaining(evidence, page, needle)) rects.push(evidenceItemRect(item));
  }
  return unionRects(rects);
}

function horizontalRulesInBand(evidence: PdfEvidence, page: number, yMin: number, yMax: number, minWidth = 20): EvidenceRule[] {
  return evidence.rules.filter((rule) => {
    if (rule.page !== page) return false;
    const top = rule.rect.y;
    const bottom = rule.rect.y + rule.rect.height;
    if (rule.rect.width < minWidth || rule.rect.height > 6) return false;
    return bottom >= yMin && top <= yMax;
  });
}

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
  console.warn('[pdf-mapping] SKIPPED: no usable TeX Live installation (' + missingPrereqs.join(', ') + ').');
  await svc.closeTestService(service);
}
const describeMap = latexReady ? describe : describe.skip;

/* ------------------------------------------------------------------ */
/* Inline LaTeX test projects                                          */
/* ------------------------------------------------------------------ */

const FLOATS_TEX = [
  '\\documentclass[10pt,twocolumn]{article}',
  '\\usepackage[margin=0.72in]{geometry}',
  '\\usepackage{graphicx}',
  '\\usepackage{booktabs}',
  '\\title{Wide and Narrow Floats}',
  '\\author{Mapping Tester}',
  '\\date{December 2026}',
  '\\begin{document}',
  '\\maketitle',
  '',
  '\\begin{table}[t]',
  '\\centering',
  '\\caption{SINGLE-TABLE-CAPTION: a narrow single-column booktabs table.}',
  '\\label{tab:single}',
  '\\begin{tabular}{lcc}',
  '\\toprule',
  'Method & mA & mB \\\\',
  '\\midrule',
  'First & 10.5 & 11.5 \\\\',
  'Second & 20.5 & 21.5 \\\\',
  'Third & 30.5 & 31.5 \\\\',
  '\\bottomrule',
  '\\end{tabular}',
  '\\end{table}',
  '',
  '\\begin{figure}[t]',
  '\\centering',
  '\\includegraphics[width=0.62\\linewidth]{figures/figure.png}',
  '\\caption{SINGLE-PNG-CAPTION: a single-column raster figure.}',
  '\\label{fig:png}',
  '\\end{figure}',
  '',
  '\\section{Column Flow}',
  'A first paragraph of body text starts the two-column flow on page one. It mentions the narrow table and the raster figure so that the reader can follow the discussion while the floats sit at the top of the columns.',
  '',
  'A second paragraph continues with enough material to push the text into the second column of the page. The layout engine should see justified lines in both columns and classify the document as two-column without relying on any source metadata.',
  '',
  'A third paragraph adds more sentences about float placement. Single-column floats are confined to one column, while starred environments span the full text width. That distinction is exercised by the wide figure and wide table that follow on the next page.',
  '',
  'A fourth paragraph keeps the left column flowing with additional filler content. It describes how captions may wrap across multiple lines and how the mapping code matches the caption plain text against the real PDF text runs.',
  '',
  'A fifth paragraph tops up the first column before the flow crosses the gutter. It mentions that the page layout is detected from the actual text x-distribution, not from the source preamble or environment names.',
  '',
  'A sixth paragraph starts the second column of page one. It has to be long enough that the two-column layout detector finds several left-only and right-only text lines with consistent column edges.',
  '',
  'A seventh paragraph continues in the right column and discusses how row baselines from SyncTeX are aligned with text runs near the table caption. The body of a table can be narrower than its caption, so the rules are used to bound it.',
  '',
  'An eighth paragraph adds a little more text so that both columns reach near the bottom of page one. The caption of the narrow table is short, while the wide floats on page two have captions that span the entire text width.',
  '',
  '\\clearpage',
  '',
  '\\begin{figure*}[t]',
  '\\centering',
  '\\includegraphics[width=0.72\\linewidth]{figures/figure.pdf}',
  '\\caption{WIDE-FIGURE-CAPTION: a full-width vector figure inserted with a starred environment.}',
  '\\label{fig:wide}',
  '\\end{figure*}',
  '',
  '\\begin{table*}[t]',
  '\\centering',
  '\\caption{WIDE-TABLE-CAPTION: a full-width booktabs table that spans both columns of the page.}',
  '\\label{tab:wide}',
  '\\begin{tabular}{lccc}',
  '\\toprule',
  'Model & Score & Latency & Notes \\\\',
  '\\midrule',
  'AlphaNet & 71.2 & 12.4 & baseline \\\\',
  'BetaNet & 78.6 & 15.1 & improved \\\\',
  '\\bottomrule',
  '\\end{tabular}',
  '\\end{table*}',
  '',
  'A ninth paragraph starts the two-column text below the wide floats on page two. It describes how an embedded vector figure is painted as a Form XObject whose BBox, transformed by the current CTM, gives an exact body rectangle.',
  '',
  'A tenth paragraph continues the discussion about raster images. A PNG graphic is painted with an image operator; the CTM applied to the unit square yields the exact image paint rectangle in PDF points.',
  '',
  'An eleventh paragraph explains why the top-left origin conversion matters. PDF text baselines use a bottom-left origin, while the object map reports top-left coordinates, so each text run records both representations.',
  '',
  'A twelfth paragraph notes that SyncTeX y positions already use a top-left origin. That makes them directly comparable with PDF text baseline positions and lets table rows be clustered without an extra flip.',
  '',
  'A thirteenth paragraph adds more filler for the right column. Duplicate captions and missing labels are handled with confidence penalties and explicit warnings rather than silent guesses or fabricated geometry.',
  '',
  'A fourteenth paragraph keeps the flow going across the gutter. The mapping result should stay stable across small TeX Live releases because it is anchored in measured PDF coordinates rather than hard-coded numbers.',
  '',
  'A fifteenth paragraph fills the right column of page two. Starred floats span both columns and are classified as double, while unstarred floats that fit a single column are classified as single.',
  '',
  'A sixteenth paragraph closes the page-two text so that both columns contain plenty of lines for layout detection. It also gives the captionless table a page with real body text around it.',
  '',
  '\\begin{figure}[t]',
  '\\centering',
  '\\includegraphics[width=0.5\\linewidth]{figures/figure.png}',
  '\\caption{MISSING-LABEL-CAPTION: this figure deliberately omits a label.}',
  '\\end{figure}',
  '',
  '\\begin{figure}[t]',
  '\\caption{}',
  '\\label{fig:empty}',
  '\\end{figure}',
  '',
  '\\begin{table}[t]',
  '\\caption{}',
  '\\label{tab:empty}',
  '\\end{table}',
  '',
  '\\begin{table}[t]',
  '\\centering',
  '\\begin{tabular}{ll}',
  'NoCapA & 1.1 \\\\',
  'NoCapB & 2.2 \\\\',
  '\\end{tabular}',
  '\\label{tab:nocap}',
  '\\end{table}',
  '',
  'A final paragraph follows the captionless floats and keeps the page visually normal. It mentions that a table without a caption is still mapped from SyncTeX row baselines and real row text, with lower confidence and a warning.',
  '\\end{document}',
  '',
].join('\n');

const DUPS_TEX = [
  '\\documentclass[11pt]{article}',
  '\\usepackage[margin=1in]{geometry}',
  '\\usepackage{graphicx}',
  '\\usepackage{booktabs}',
  '\\title{Duplicate Caption Probe}',
  '\\author{Mapping Tester}',
  '\\date{December 2026}',
  '\\begin{document}',
  '\\maketitle',
  '\\section{Two Figures}',
  'Both figures below intentionally share the same caption text on the same page. This paragraph gives the page a normal text line before the floats.',
  '\\begin{figure}[h]',
  '\\centering',
  '\\includegraphics[width=0.3\\linewidth]{figures/figure.png}',
  '\\caption{DUPLICATE-CAPTION: shared caption text for two distinct figures.}',
  '\\label{fig:dup1}',
  '\\end{figure}',
  '\\begin{figure}[h]',
  '\\centering',
  '\\includegraphics[width=0.34\\linewidth]{figures/figure.png}',
  '\\caption{DUPLICATE-CAPTION: shared caption text for two distinct figures.}',
  '\\label{fig:dup2}',
  '\\end{figure}',
  '\\begin{table}[h]',
  '\\centering',
  '\\caption{FALLBACK-TABLE-CAPTION: rows generated from an input file.}',
  '\\label{tab:fallback}',
  '\\begin{tabular}{lcc}',
  '\\input{rows.tex}',
  '\\end{tabular}',
  '\\end{table}',
  '\\begin{table}[h]',
  '\\centering',
  '\\begin{tabular}{ll}',
  'NoCapA & 1.1 \\\\',
  'NoCapB & 2.2 \\\\',
  '\\end{tabular}',
  '\\label{tab:nocap}',
  '\\end{table}',
  '\\end{document}',
  '',
].join('\n');

const ROWS_TEX = ['RowOne & 1.5 & 2.5 \\\\', 'RowTwo & 3.5 & 4.5 \\\\', ''].join('\n');

const NOSYNC_TEX = [
  '\\documentclass[11pt]{article}',
  '\\usepackage[margin=1in]{geometry}',
  '\\title{No SyncTeX Probe}',
  '\\author{Mapping Tester}',
  '\\date{December 2026}',
  '\\begin{document}',
  '\\maketitle',
  '\\section{Plain Text}',
  'This small document is compiled without SyncTeX to verify the mapping error contract. The object map service must refuse to map it instead of guessing page geometry.',
  '\\end{document}',
  '',
].join('\n');

/* ------------------------------------------------------------------ */
/* Projects, compiled artifacts and maps (filled in beforeAll)         */
/* ------------------------------------------------------------------ */

const P = {
  image: 'map-image',
  twocol: 'map-twocol',
  floats: 'map-floats',
  dups: 'map-dups',
  nosync: 'map-nosync',
  geo: 'map-geo',
} as const;

const timings: Record<string, number> = {};

let imageJobId = '';
let twocolJobId = '';
let floatsJobId = '';
let dupsJobId = '';
let nosyncJobId = '';
let geoJobId = '';

let imagePdf: Buffer;
let twocolPdf: Buffer;
let floatsPdf: Buffer;
let dupsPdf: Buffer;
let geoPdf: Buffer;

let imageEvidence: PdfEvidence;
let twocolEvidence: PdfEvidence;
let floatsEvidence: PdfEvidence;
let dupsEvidence: PdfEvidence;
let geoEvidence: PdfEvidence;

let imageMap: DocumentObjectMap;
let twocolMap: DocumentObjectMap;
let floatsMap: DocumentObjectMap;
let dupsMap: DocumentObjectMap;
let geoMap: DocumentObjectMap;

let geoMainPath = '';
let geoMainSource = '';
let geoFingerprint = '';

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function rectOfRect(rect: PdfRect): EvidenceRect {
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

function assertRectClose(actual: EvidenceRect, expected: EvidenceRect, tolerance: number, label: string): void {
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    const diff = Math.abs(actual[key] - expected[key]);
    expect(diff, label + '.' + key + ': actual=' + actual[key] + ' expected=' + expected[key]).toBeLessThanOrEqual(tolerance);
  }
}

function assertRectValid(rect: PdfRect, label: string, pageWidth = 612, pageHeight = 792): void {
  expect(Number.isFinite(rect.x) && Number.isFinite(rect.y) && Number.isFinite(rect.width) && Number.isFinite(rect.height), label + ' finite rect').toBe(true);
  expect(rect.width, label + ' width > 0').toBeGreaterThan(0);
  expect(rect.height, label + ' height > 0').toBeGreaterThan(0);
  expect(rect.x, label + ' x >= 0').toBeGreaterThanOrEqual(-0.5);
  expect(rect.y, label + ' y >= 0').toBeGreaterThanOrEqual(-0.5);
  expect(rect.x + rect.width, label + ' right <= page width').toBeLessThanOrEqual(pageWidth + 1);
  expect(rect.y + rect.height, label + ' bottom <= page height').toBeLessThanOrEqual(pageHeight + 1);
}

function byLabel(map: DocumentObjectMap, label: string): MappedFloatGeometry {
  const found = map.objects.find((object) => object.label === label);
  if (!found) throw new Error('No mapped object with label ' + label + '. Objects: ' + map.objects.map((o) => o.objectId + '/' + (o.label ?? '')).join(', '));
  return found;
}

function byCaptionPrefix(map: DocumentObjectMap, prefix: string): MappedFloatGeometry {
  const found = map.objects.find((object) => (object.captionText ?? '').startsWith(prefix));
  if (!found) throw new Error('No mapped object with caption prefix ' + prefix + '. Objects: ' + map.objects.map((o) => o.objectId + '/' + (o.captionText ?? '').slice(0, 24)).join(', '));
  return found;
}

function objectLabel(source: string, needle: string): number {
  return source.split(/\r?\n/).findIndex((line) => line.includes(needle)) + 1;
}

/** Independent caption/row rectangle: union of real PDF text runs inside a y-band and x-range. */
function bandTextRect(evidence: PdfEvidence, page: number, band: { y: number; height: number }, xMin: number, xMax: number): EvidenceRect {
  const items = evidence.textItems.filter(
    (item) =>
      item.page === page &&
      item.height >= 8 &&
      item.yTop >= band.y - 1 &&
      item.yTop + item.height <= band.y + band.height + 1 &&
      item.xTop >= xMin - 2 &&
      item.xTop + item.width <= xMax + 2,
  );
  return unionRects(items.map(evidenceItemRect));
}

const EXPECTED_METHODS = new Set(['image+caption+sync', 'form+caption+sync', 'table+sync', 'caption+sync', 'sync-only', 'manual']);

function assertMapSchema(map: DocumentObjectMap, expectedJobId: string, expectedPages: number): void {
  expect(map.projectId).toBeTruthy();
  expect(map.jobId).toBe(expectedJobId);
  expect(map.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  expect(map.mainFile).toBe('main.tex');
  expect(map.pageCount).toBe(expectedPages);
  expect(map.pages.length).toBe(expectedPages);
  expect(map.model).toBeTruthy();
  expect(map.model.fingerprint).toBe(map.fingerprint);
  expect(map.template).toBeTruthy();
  expect(typeof map.template.name).toBe('string');
  expect(map.modelSummary.objects).toBe(map.model.objects.length);
  expect(map.modelSummary.objects).toBe(map.objects.length);
  expect(map.modelSummary.sections).toBe(map.model.sections.length);
  expect(map.modelSummary.paragraphs).toBe(map.model.paragraphs.length);
  expect(map.modelSummary.template).toBe(map.template.name);
  expect(Array.isArray(map.warnings)).toBe(true);
  expect(typeof map.generatedAt).toBe('string');
  expect(Array.isArray(map.anchors)).toBe(true);
  // Every POM float has exactly one mapped entry, in POM order.
  expect(map.objects.map((o) => o.objectId)).toEqual(map.model.objects.map((o) => o.id));
  for (const object of map.objects) {
    expect(EXPECTED_METHODS.has(object.method), object.objectId + ' method ' + object.method).toBe(true);
    expect(['high', 'medium', 'low']).toContain(object.confidence);
    expect(object.confidenceScore).toBeGreaterThanOrEqual(0);
    expect(object.confidenceScore).toBeLessThanOrEqual(1);
    expect(typeof object.ambiguous).toBe('boolean');
    expect(object.sourceFile).toBeTruthy();
    expect(object.sourceRange.startLine).toBeGreaterThanOrEqual(1);
    expect(object.sourceRange.endLine).toBeGreaterThanOrEqual(object.sourceRange.startLine);
    expect(['single', 'double', 'unknown']).toContain(object.column);
    expect(['single', 'double']).toContain(object.sourceColumns);
    expect(Array.isArray(object.fragments)).toBe(true);
    expect(Array.isArray(object.warnings)).toBe(true);
    expect(typeof object.measured.fullWidth).toBe('number');
    expect(typeof object.measured.fullHeight).toBe('number');
    if (object.mapped) {
      expect(object.page).toBeGreaterThanOrEqual(1);
      expect(object.page).toBeLessThanOrEqual(map.pageCount);
      expect(object.pages).toContain(object.page);
      assertRectValid(object.rect, object.objectId);
      if (object.bodyRect) assertRectValid(object.bodyRect, object.objectId + '.bodyRect');
      if (object.captionRect) assertRectValid(object.captionRect, object.objectId + '.captionRect');
      expect(object.fragments.length).toBeGreaterThanOrEqual(1);
      expect(object.fragments.some((fragment) => fragment.page === object.page)).toBe(true);
      expect(object.confidenceScore).toBeGreaterThan(0.3);
    } else {
      expect(object.page).toBe(0);
      expect(object.pages).toEqual([]);
      expect(object.rect).toEqual({ x: 0, y: 0, width: 0, height: 0 });
      expect(object.fragments).toEqual([]);
      expect(object.column).toBe('unknown');
      expect(object.method).toBe('sync-only');
      expect(object.confidence).toBe('low');
      expect(object.measured).toEqual({ fullWidth: 0, fullHeight: 0 });
      expect(object.confidenceScore).toBeLessThanOrEqual(0.1);
      expect(object.warnings.some((warning) => /unmapped|no reliable/i.test(warning))).toBe(true);
    }
  }
}

async function compileMain(projectId: string, engine: 'pdflatex' | 'xelatex', options: { synctex?: boolean } = {}) {
  const result = await svc.compile(service, {
    projectId,
    mainFile: 'main.tex',
    engine,
    bibliography: 'auto',
    synctex: options.synctex !== false,
    timeoutMs: 90000,
    trust: 'trusted',
  });
  if (!result.result.ok || !result.result.pdf) {
    const diagnostics = result.result.diagnostics
      .filter((item) => item.severity === 'error')
      .map((item) => item.message)
      .slice(0, 6)
      .join(' | ');
    throw new Error('Compile failed for ' + projectId + ' (' + result.result.status + '): ' + (diagnostics || result.result.message || 'no details'));
  }
  return result.result;
}

async function downloadPdf(result: { pdf: { pdfUrl: string } | null }, label: string): Promise<Buffer> {
  if (!result.pdf) throw new Error('No PDF artifact for ' + label);
  const buffer = await svc.downloadArtifact(service, result.pdf as Parameters<typeof svc.downloadArtifact>[1]);
  expect(buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  return buffer;
}

describeMap('EasyTex V0.3 PDF geometry + object-to-PDF mapping (real compiles)', () => {
  afterAll(async () => {
    await svc.closeTestService(service);
  });

  beforeAll(async () => {
    /* ---- image fixture: one-column PNG + embedded PDF figure ---- */
    await svc.importFixtureProject(service, P.image, [
      { source: 'image/main.tex', path: 'main.tex' },
      { source: 'assets/figure.png', path: 'figures/figure.png' },
      { source: 'assets/figure.pdf', path: 'figures/figure.pdf' },
    ]);
    let result = await compileMain(P.image, 'pdflatex');
    imageJobId = result.jobId;
    imagePdf = await downloadPdf(result, P.image);
    imageEvidence = await extractIndependentPdfEvidence(imagePdf);
    let started = Date.now();
    imageMap = await getOfficialObjectMap(service.dataDir, P.image, imageJobId);
    timings.mapImage = Date.now() - started;

    /* ---- twocolumn fixture: xelatex two-column booktabs table ---- */
    await svc.importFixtureProject(service, P.twocol, [{ source: 'twocolumn/main.tex', path: 'main.tex' }]);
    result = await compileMain(P.twocol, 'xelatex');
    twocolJobId = result.jobId;
    twocolPdf = await downloadPdf(result, P.twocol);
    twocolEvidence = await extractIndependentPdfEvidence(twocolPdf);
    started = Date.now();
    twocolMap = await getOfficialObjectMap(service.dataDir, P.twocol, twocolJobId);
    timings.mapTwocol = Date.now() - started;

    /* ---- inline floats project: figure*, table*, single floats, missing label, empty floats, captionless table ---- */
    await svc.importFiles(service, P.floats, [
      { path: 'main.tex', text: FLOATS_TEX },
      { path: 'figures/figure.png', base64: svc.readFixtureBytes('assets/figure.png').toString('base64'), mime: 'image/png' },
      { path: 'figures/figure.pdf', base64: svc.readFixtureBytes('assets/figure.pdf').toString('base64'), mime: 'application/pdf' },
    ]);
    result = await compileMain(P.floats, 'pdflatex');
    floatsJobId = result.jobId;
    floatsPdf = await downloadPdf(result, P.floats);
    floatsEvidence = await extractIndependentPdfEvidence(floatsPdf);
    started = Date.now();
    floatsMap = await getOfficialObjectMap(service.dataDir, P.floats, floatsJobId);
    timings.mapFloats = Date.now() - started;

    /* ---- inline duplicate-caption project: same caption twice on one page + input rows + captionless table ---- */
    await svc.importFiles(service, P.dups, [
      { path: 'main.tex', text: DUPS_TEX },
      { path: 'rows.tex', text: ROWS_TEX },
      { path: 'figures/figure.png', base64: svc.readFixtureBytes('assets/figure.png').toString('base64'), mime: 'image/png' },
    ]);
    result = await compileMain(P.dups, 'pdflatex');
    dupsJobId = result.jobId;
    dupsPdf = await downloadPdf(result, P.dups);
    dupsEvidence = await extractIndependentPdfEvidence(dupsPdf);
    started = Date.now();
    dupsMap = await getOfficialObjectMap(service.dataDir, P.dups, dupsJobId);
    timings.mapDups = Date.now() - started;

    /* ---- no-SyncTeX project: exercises the error contract ---- */
    await svc.importFiles(service, P.nosync, [{ path: 'main.tex', text: NOSYNC_TEX }]);
    result = await compileMain(P.nosync, 'pdflatex', { synctex: false });
    nosyncJobId = result.jobId;

    /* ---- GeoAnchor seed manuscript: figure* + table* + figure*, 43 anchors ---- */
    geoMainPath = fileURLToPath(new URL('../src/data/latex/geoanchor-main.tex', import.meta.url));
    geoMainSource = fs.readFileSync(geoMainPath, 'utf8');
    await svc.importFiles(service, P.geo, [
      { path: 'main.tex', text: geoMainSource },
      { path: 'references.bib', text: fs.readFileSync(fileURLToPath(new URL('../src/data/latex/geoanchor-references.bib', import.meta.url)), 'utf8') },
      { path: 'figures/architecture.pdf', base64: fs.readFileSync(fileURLToPath(new URL('../public/figures/architecture.pdf', import.meta.url))).toString('base64'), mime: 'application/pdf' },
      { path: 'figures/qualitative.pdf', base64: fs.readFileSync(fileURLToPath(new URL('../public/figures/qualitative.pdf', import.meta.url))).toString('base64'), mime: 'application/pdf' },
    ]);
    result = await compileMain(P.geo, 'pdflatex');
    geoJobId = result.jobId;
    geoPdf = await downloadPdf(result, P.geo);
    geoEvidence = await extractIndependentPdfEvidence(geoPdf);
    geoFingerprint = computeProjectFingerprint(service.dataDir, P.geo, { mainFile: 'main.tex' });
    started = Date.now();
    geoMap = await getOfficialObjectMap(service.dataDir, P.geo, geoJobId);
    timings.mapGeo = Date.now() - started;

    console.info(
      '[pdf-mapping] cold map timings (ms): image=' + timings.mapImage +
        ' twocol=' + timings.mapTwocol +
        ' floats=' + timings.mapFloats +
        ' dups=' + timings.mapDups +
        ' geo=' + timings.mapGeo +
        ' | geo pages=' + geoMap.pageCount + ' objects=' + geoMap.objects.length + ' anchors=' + geoMap.anchors.length,
    );
  });

  /* ================================================================ */
  /* 1. PDF geometry + caption/text helpers                            */
  /* ================================================================ */

  describe('1. Real PDF geometry extraction and caption/text helpers', () => {
    it('extracts real page boxes, text runs, image paint rects and Form XObject rects', async () => {
      const geom = await extractPdfGeometry(imagePdf);
      expect(geom.pageCount).toBe(1);
      expect(geom.pages.length).toBe(1);
      expect(geom.pages[0].page).toBe(1);
      expect(geom.pages[0].width).toBe(612);
      expect(geom.pages[0].height).toBe(792);
      expect(geom.pages[0].text).toContain('PNG-FIGURE-CAPTION');
      expect(geom.pages[0].text).toContain('PDF-FIGURE-CAPTION');
      expect(geom.layout.columns).toBe(1);
      expect(geom.layout.pageLayout).toBe('one-column');
      expect(geom.textItems.length).toBe(imageEvidence.textItems.length);
      expect(geom.images.length).toBe(imageEvidence.images.length);
      expect(geom.forms.length).toBe(imageEvidence.forms.length);
      assertRectClose(geom.images[0].rect, imageEvidence.images[0].rect, 0.02, 'image paint rect');
      assertRectClose(geom.forms[0].rect, imageEvidence.forms[0].rect, 0.02, 'form BBox rect');
      // Raster image paint: 320x180 PNG at 0.42\linewidth -> 196.56 x 110.57 pt.
      expect(Math.abs(geom.images[0].rect.width - 196.56)).toBeLessThan(0.1);
      expect(Math.abs(geom.images[0].rect.height - 110.57)).toBeLessThan(0.1);
      // PDF bottom-left -> top-left conversion for each text run.
      const captionItem = geom.textItems.find((item) => item.str.includes('PNG-FIGURE-CAPTION'));
      expect(captionItem).toBeTruthy();
      expect(Math.abs((captionItem as { yTop: number }).yTop - (792 - ((captionItem as { y: number }).y + (captionItem as { height: number }).height)))).toBeLessThanOrEqual(0.02);
      expect(Math.abs((captionItem as { baselineTop: number }).baselineTop - (792 - (captionItem as { y: number }).y))).toBeLessThanOrEqual(0.02);
      expect((captionItem as { xTop: number }).xTop).toBe((captionItem as { x: number }).x);
      expect(geom.durationMs).toBeGreaterThanOrEqual(0);
      expect(geom.durationMs).toBeLessThan(5000);
    });

    it('aligns POM plain captions with real PDF caption spans (prefix, exact, wrapped, hyphenated)', async () => {
      const imgGeom = await extractPdfGeometry(imagePdf);
      const pngCap = findCaptionMatches(imgGeom, 'PNG-FIGURE-CAPTION: a real raster asset generated for the test fixtures.');
      expect(pngCap.length).toBe(1);
      expect(pngCap[0].page).toBe(1);
      expect(pngCap[0].exactText).toBe(true);
      expect(pngCap[0].score).toBe(1);
      expect(pngCap[0].prefix).toBe('Figure 1:');
      assertRectClose(pngCap[0].rect, evidenceItemRect(itemContaining(imageEvidence, 1, 'PNG-FIGURE-CAPTION')), 0.08, 'PNG caption span');

      const pdfCap = findCaptionMatches(imgGeom, 'PDF-FIGURE-CAPTION: a real vector PDF asset copied from the project figures.');
      expect(pdfCap.length).toBe(1);
      expect(pdfCap[0].exactText).toBe(true);
      expect(pdfCap[0].prefix).toBe('Figure 2:');
      assertRectClose(pdfCap[0].rect, evidenceItemRect(itemContaining(imageEvidence, 1, 'PDF-FIGURE-CAPTION')), 0.08, 'PDF caption span');
      expect(findCaptionMatches(imgGeom, 'CAPTION-TEXT-THAT-DOES-NOT-EXIST-ANYWHERE')).toEqual([]);

      // Wrapped caption with a hyphenated compound split across lines ("single-" / "column").
      const floatsGeom = await extractPdfGeometry(floatsPdf);
      const wrapped = findCaptionMatches(floatsGeom, 'SINGLE-TABLE-CAPTION: a narrow single-column booktabs table.');
      expect(wrapped.length).toBe(1);
      expect(wrapped[0].page).toBe(1);
      expect(wrapped[0].exactText).toBe(true);
      expect(wrapped[0].prefix).toBe('Table 1:');
      expect(wrapped[0].lines.length).toBe(2);
      const expectedWrapped = textRectContainingAny(floatsEvidence, 1, ['SINGLE-TABLE-CAPTION', 'column booktabs table']);
      assertRectClose(wrapped[0].rect, expectedWrapped, 0.9, 'wrapped caption span');
    });

    it('clusters table rows at shared top-left baselines and matches SyncTeX y', async () => {
      const geom = await extractPdfGeometry(twocolPdf);
      const page = geom.pages[0];
      const tableItems = page.textItems.filter((item) => item.xTop < 305 && item.yTop > 188 && item.yTop < 245 && item.height >= 8);
      const rows = clusterTextRows(tableItems, { baselineTolerance: 2.5, cellGap: 10 });
      expect(rows.length).toBe(3);
      expect(rows.map((row) => row.cells.length)).toEqual([3, 3, 3]);
      const methodItem = itemContaining(twocolEvidence, 1, 'Method');
      expect(Math.abs(rows[0].baselineTop - (methodItem.yTop + methodItem.height))).toBeLessThanOrEqual(0.6);
      const geoItem = itemContaining(twocolEvidence, 1, 'GeoAnchor');
      expect(Math.abs(rows[2].baselineTop - (geoItem.yTop + geoItem.height))).toBeLessThanOrEqual(0.6);
      expect(Math.abs(rows[0].left - methodItem.xTop)).toBeLessThanOrEqual(0.6);
      // Real SyncTeX view for the header row reports the same top-left baseline y.
      const headerLine = svc.lineContaining('twocolumn/main.tex', 'Method & mIoU');
      const forward = await svc.synctexForward(service, { projectId: P.twocol, jobId: twocolJobId, file: 'main.tex', line: headerLine });
      expect(forward.status).toBe(200);
      expect(forward.body.page).toBe(1);
      expect(Math.abs(forward.body.y - rows[0].baselineTop)).toBeLessThanOrEqual(1.5);
    });
  });

  /* ================================================================ */
  /* 2. image fixture: PNG + embedded PDF figures (one column)        */
  /* ================================================================ */

  describe('2. Image fixture: PNG image + embedded PDF figure', () => {
    it('maps both figures to exact real image/form paint rects and caption spans', () => {
      const fingerprint = computeProjectFingerprint(service.dataDir, P.image, { mainFile: 'main.tex' });
      expect(imageMap.fingerprint).toBe(fingerprint);
      assertMapSchema(imageMap, imageJobId, 1);
      expect(imageMap.engine).toBe('pdflatex');
      expect(imageMap.model.objects.length).toBe(2);
      expect(imageMap.modelSummary).toEqual({ objects: 2, sections: 1, paragraphs: 3, template: imageMap.template.name });

      const png = byLabel(imageMap, 'fig:png');
      expect(png.mapped).toBe(true);
      expect(png.type).toBe('figure');
      expect(png.envName).toBe('figure');
      expect(png.page).toBe(1);
      expect(png.pages).toEqual([1]);
      expect(png.method).toBe('image+caption+sync');
      expect(png.confidence).toBe('high');
      expect(png.ambiguous).toBe(false);
      expect(png.confidenceScore).toBeGreaterThanOrEqual(0.9);
      expect(png.column).toBe('single');
      expect(png.sourceColumns).toBe('single');
      expect(png.widthExpression).toBe('0.42\\linewidth');
      expect(png.imagePath).toBe('figures/figure.png');
      expect(png.placement).toBe('ht');
      expect(png.placementRaw).toBe('[ht]');
      expect(png.centering).toBe(true);
      expect(png.captionRange?.startLine).toBe(objectLabel(svc.readFixture('image/main.tex'), '\\caption{PNG-FIGURE-CAPTION'));
      expect(png.label).toBe('fig:png');
      expect(png.fragments).toEqual([{ page: 1, rect: png.rect, kind: 'full' }]);

      // Independent PDF evidence: PNG image paint bbox = CTM x unit square.
      const pngImage = imageEvidence.images.find((image) => image.page === 1 && image.naturalWidth === 320);
      expect(pngImage).toBeTruthy();
      assertRectClose(rectOfRect(png.bodyRect as PdfRect), (pngImage as EvidenceGraphic).rect, 0.08, 'PNG bodyRect vs image paint bbox');
      // Verify the top-left conversion from the raw PDF bottom-left bbox.
      expect(Math.abs(792 - ((pngImage as EvidenceGraphic).pdfRect.y + (pngImage as EvidenceGraphic).pdfRect.height) - (pngImage as EvidenceGraphic).rect.y)).toBeLessThanOrEqual(0.03);
      const pngCaptionItem = evidenceItemRect(itemContaining(imageEvidence, 1, 'PNG-FIGURE-CAPTION'));
      assertRectClose(rectOfRect(png.captionRect as PdfRect), pngCaptionItem, 0.08, 'PNG captionRect vs PDF caption span');
      // Full rect is the exact union of the measured body and caption.
      assertRectClose(rectOfRect(png.rect), unionRects([rectOfRect(png.bodyRect as PdfRect), rectOfRect(png.captionRect as PdfRect)]), 0.02, 'PNG full rect union');
      expect(png.bodyRect!.y + png.bodyRect!.height).toBeLessThan(png.captionRect!.y);
      expect(Math.abs(png.measured.bodyWidth! - 196.56)).toBeLessThan(0.1);
      expect(Math.abs(png.measured.bodyHeight! - 110.57)).toBeLessThan(0.1);
      expect(Math.abs(png.measured.captionWidth! - pngCaptionItem.width)).toBeLessThan(0.1);
      expect(png.measured.widthRatio).toBeGreaterThan(0.87);
      expect(png.measured.widthRatio).toBeLessThan(0.9);
      expect(png.measured.columnSpanRatio).toBe(png.measured.widthRatio);

      const pdfFigure = byLabel(imageMap, 'fig:pdf');
      expect(pdfFigure.mapped).toBe(true);
      expect(pdfFigure.page).toBe(1);
      expect(pdfFigure.method).toBe('form+caption+sync');
      expect(pdfFigure.confidence).toBe('high');
      expect(pdfFigure.ambiguous).toBe(false);
      expect(pdfFigure.column).toBe('single');
      expect(pdfFigure.widthExpression).toBe('0.42\\linewidth');
      expect(pdfFigure.imagePath).toBe('figures/figure.pdf');
      const form = imageEvidence.forms.find((candidate) => candidate.page === 1 && candidate.naturalWidth === 900);
      expect(form).toBeTruthy();
      // Embedded PDF figure: Form XObject BBox 900x360 x CTM 0.2184 -> 196.56 x 78.62 pt.
      assertRectClose(rectOfRect(pdfFigure.bodyRect as PdfRect), (form as EvidenceGraphic).rect, 0.08, 'PDF figure bodyRect vs Form BBox*CTM');
      expect(Math.abs(pdfFigure.measured.bodyWidth! - 196.56)).toBeLessThan(0.1);
      expect(Math.abs(pdfFigure.bodyRect!.y - (form as EvidenceGraphic).rect.y)).toBeLessThan(0.08);
      const pdfCaptionItem = evidenceItemRect(itemContaining(imageEvidence, 1, 'PDF-FIGURE-CAPTION'));
      assertRectClose(rectOfRect(pdfFigure.captionRect as PdfRect), pdfCaptionItem, 0.08, 'PDF figure captionRect');
      assertRectClose(rectOfRect(pdfFigure.rect), unionRects([rectOfRect(pdfFigure.bodyRect as PdfRect), rectOfRect(pdfFigure.captionRect as PdfRect)]), 0.02, 'PDF figure full rect union');
      // The two figures do not share body or caption geometry.
      expect(png.rect.y + png.rect.height).toBeLessThan(pdfFigure.rect.y);
    });

    it('detects one-column text area and SyncTeX-aligned section/paragraph anchors', async () => {
      const layout = imageMap.layout;
      expect(layout.columns).toBe(1);
      expect(layout.pageLayout).toBe('one-column');
      expect(Math.abs(layout.textLeft - 72)).toBeLessThanOrEqual(1);
      // Body lines are short, so the true 468pt text width is recovered from centred title/captions (textRight = 540).
      expect(Math.abs(layout.textRight - 540)).toBeLessThanOrEqual(2);
      expect(Math.abs(layout.columnWidth - 468)).toBeLessThanOrEqual(2.5);
      expect(layout.gutter).toBe(0);
      expect(layout.columnBounds.length).toBe(1);
      expect(layout.columnBounds[0].x).toBeCloseTo(layout.textLeft, 1);
      expect(layout.textTop).toBeGreaterThan(100);
      expect(layout.textTop).toBeLessThan(120);
      expect(layout.textBottom).toBeGreaterThan(560);
      expect(layout.textBottom).toBeLessThan(575);

      expect(imageMap.anchors.length).toBe(4);
      const section = imageMap.anchors.find((anchor) => anchor.kind === 'section');
      expect(section).toBeTruthy();
      expect(section!.title).toBe('PNG and PDF figures');
      expect(section!.page).toBe(1);
      expect(section!.sectionId).toBeTruthy();
      expect(section!.line).toBe(objectLabel(svc.readFixture('image/main.tex'), '\\section{PNG and PDF figures}'));
      // Anchor matches raw SyncTeX forward for the section line (x=left margin, y=top-left baseline).
      const forward = await svc.synctexForward(service, { projectId: P.image, jobId: imageJobId, file: 'main.tex', line: section!.line });
      expect(forward.status).toBe(200);
      expect(section!.page).toBe(forward.body.page);
      expect(Math.abs(section!.x - forward.body.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(section!.y - forward.body.y)).toBeLessThanOrEqual(1);

      const paragraphs = imageMap.anchors.filter((anchor) => anchor.kind === 'paragraph');
      expect(paragraphs.length).toBe(3);
      for (const anchor of paragraphs) {
        expect(anchor.page).toBe(1);
        expect(anchor.sectionId).toBe(section!.sectionId);
        expect(Number.isFinite(anchor.x) && Number.isFinite(anchor.y)).toBe(true);
        expect(anchor.y).toBeGreaterThan(section!.y);
      }
      const pngPara = paragraphs.find((anchor) => anchor.line === objectLabel(svc.readFixture('image/main.tex'), 'The first figure is a raster PNG asset'));
      expect(pngPara).toBeTruthy();
      const paraForward = await svc.synctexForward(service, { projectId: P.image, jobId: imageJobId, file: 'main.tex', line: pngPara!.line });
      expect(pngPara!.page).toBe(paraForward.body.page);
      expect(Math.abs(pngPara!.y - paraForward.body.y)).toBeLessThanOrEqual(1);
    });

    it('caches map.json keyed by jobId + fingerprint and rebuilds when the key is invalid', async () => {
      const jobDir = getJobDir(service.dataDir, P.image, imageJobId);
      const cacheFile = path.join(jobDir, 'map.json');
      expect(fs.existsSync(cacheFile)).toBe(true);
      const cachedOnDisk = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as DocumentObjectMap;
      expect(cachedOnDisk.jobId).toBe(imageJobId);
      expect(cachedOnDisk.fingerprint).toBe(imageMap.fingerprint);
      expect(cachedOnDisk.model.fingerprint).toBe(imageMap.fingerprint);
      expect(cachedOnDisk.generatedAt).toBe(imageMap.generatedAt);

      const started = Date.now();
      const cached = await getOfficialObjectMap(service.dataDir, P.image, imageJobId);
      const cachedMs = Date.now() - started;
      expect(cached.generatedAt).toBe(imageMap.generatedAt);
      expect(cachedMs).toBeLessThan(1500);
      expect(cachedMs).toBeLessThan(timings.mapImage + 500);

      // Wrong jobId in cache -> ignored and rebuilt with the correct key.
      fs.writeFileSync(cacheFile, JSON.stringify({ ...cachedOnDisk, jobId: 'job-tampered-000000' }, null, 2), 'utf8');
      const rebuilt = await getOfficialObjectMap(service.dataDir, P.image, imageJobId);
      expect(rebuilt.jobId).toBe(imageJobId);
      expect(rebuilt.generatedAt).not.toBe(cachedOnDisk.generatedAt);
      expect(JSON.parse(fs.readFileSync(cacheFile, 'utf8')).jobId).toBe(imageJobId);

      // Wrong fingerprint in cache -> ignored and rebuilt.
      fs.writeFileSync(cacheFile, JSON.stringify({ ...rebuilt, fingerprint: '0'.repeat(64) }, null, 2), 'utf8');
      const rebuilt2 = await getOfficialObjectMap(service.dataDir, P.image, imageJobId);
      expect(rebuilt2.fingerprint).toBe(imageMap.fingerprint);
      expect(rebuilt2.generatedAt).not.toBe(rebuilt.generatedAt);
      // Valid cache is used again afterwards.
      const cachedAgain = await getOfficialObjectMap(service.dataDir, P.image, imageJobId);
      expect(cachedAgain.generatedAt).toBe(rebuilt2.generatedAt);
    });

    it('buildDocumentObjectMap rebuilds the same map from a job snapshot (candidate-compatible input)', async () => {
      const meta = readJobMeta(service.dataDir, P.image, imageJobId);
      expect(meta).toBeTruthy();
      expect(meta!.fingerprint).toBe(imageMap.fingerprint);
      const jobDir = getJobDir(service.dataDir, P.image, imageJobId);
      const workRoot = path.resolve(jobDir, ...meta!.workRel.split('/'));
      const compileDir = path.resolve(jobDir, ...meta!.compileRel.split('/'));
      const projectFiles = listProjectFiles(service.dataDir, P.image, true);
      // Work-copy fingerprint restricted to project sources equals the recorded job fingerprint.
      const workFingerprint = computeWorkFingerprint(workRoot, 'main.tex', projectFiles.map((file) => file.path));
      expect(workFingerprint).toBe(meta!.fingerprint);
      const sourceFiles = projectFiles.filter((file) => typeof file.text === 'string').map((file) => ({ path: file.path, content: file.text as string }));
      const currentFingerprint = computeProjectFingerprint(service.dataDir, P.image, { mainFile: 'main.tex' });
      const built = await buildDocumentObjectMap({
        projectId: P.image,
        jobId: imageJobId,
        jobDir,
        workRoot,
        compileDir,
        mainFile: 'main.tex',
        fingerprint: currentFingerprint,
        engine: meta!.engine,
        sourceFiles,
        dataDir: service.dataDir,
        synctexPdfName: 'main.pdf',
      });
      expect(built.jobId).toBe(imageJobId);
      expect(built.fingerprint).toBe(currentFingerprint);
      expect(built.projectId).toBe(P.image);
      expect(built.model.fingerprint).toBe(currentFingerprint);
      expect(built.objects.map((object) => object.objectId)).toEqual(imageMap.objects.map((object) => object.objectId));
      for (const expected of imageMap.objects) {
        const actual = byLabel(built, expected.label!);
        expect(actual.page).toBe(expected.page);
        expect(actual.method).toBe(expected.method);
        assertRectClose(rectOfRect(actual.rect), rectOfRect(expected.rect), 0.02, 'direct build ' + expected.objectId);
        assertRectClose(rectOfRect(actual.bodyRect as PdfRect), rectOfRect(expected.bodyRect as PdfRect), 0.02, 'direct build body ' + expected.objectId);
      }
      expect(built.anchors.length).toBe(imageMap.anchors.length);
      expect(fs.existsSync(path.join(jobDir, 'map.json'))).toBe(true);
    });

    it('rejects a stale build after a source edit and recovers when sources are restored', async () => {
      const originalSource = svc.readFixture('image/main.tex');
      const modifiedSource = originalSource.replace('Real Graphics Inclusion', 'Real Graphics Inclusion (edited)');
      expect(modifiedSource).not.toBe(originalSource);
      const originalFingerprint = computeProjectFingerprint(service.dataDir, P.image, { mainFile: 'main.tex' });
      const jobDir = getJobDir(service.dataDir, P.image, imageJobId);
      const cacheBefore = fs.readFileSync(path.join(jobDir, 'map.json'), 'utf8');
      let staleError: unknown = null;
      try {
        await svc.writeProjectText(service, P.image, 'main.tex', modifiedSource);
        const editedFingerprint = computeProjectFingerprint(service.dataDir, P.image, { mainFile: 'main.tex' });
        expect(editedFingerprint).not.toBe(originalFingerprint);
        try {
          await getOfficialObjectMap(service.dataDir, P.image, imageJobId);
        } catch (error) {
          staleError = error;
        }
        expect(staleError).toBeInstanceOf(StaleBuildError);
        const error = staleError as StaleBuildError;
        expect(error.name).toBe('StaleBuildError');
        expect(error.code).toBe('stale-build');
        expect(error.status).toBe(409);
        expect(error.jobId).toBe(imageJobId);
        expect(error.projectId).toBe(P.image);
        expect(error.jobFingerprint).toBe(originalFingerprint);
        expect(error.currentFingerprint).toBe(editedFingerprint);
        expect(error.message).toMatch(/stale/i);
      } finally {
        await svc.writeProjectText(service, P.image, 'main.tex', originalSource);
      }
      // Restoring the exact source content restores the fingerprint; the cached map is reusable.
      const recovered = await getOfficialObjectMap(service.dataDir, P.image, imageJobId);
      expect(recovered.fingerprint).toBe(originalFingerprint);
      expect(recovered.objects.length).toBe(2);
      expect(JSON.parse(cacheBefore).generatedAt).toBe(recovered.generatedAt);
    });
  });

  /* ================================================================ */
  /* 3. twocolumn fixture: single-column table in two-column layout   */
  /* ================================================================ */

  describe('3. Two-column fixture: single-column booktabs table', () => {
    it('detects two-column page geometry from the real text x-distribution', () => {
      const layout = twocolMap.layout;
      expect(layout.columns).toBe(2);
      expect(layout.pageLayout).toBe('two-column');
      expect(Math.abs(layout.textLeft - 51.84)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(layout.textRight - 560.16)).toBeLessThanOrEqual(0.6);
      expect(Math.abs(layout.columnWidth - 249.18)).toBeLessThanOrEqual(0.8);
      expect(Math.abs(layout.gutter - 9.96)).toBeLessThanOrEqual(1);
      expect(layout.columnBounds.length).toBe(2);
      expect(Math.abs(layout.columnBounds[0].x - 51.84)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(layout.columnBounds[0].width - 249.18)).toBeLessThanOrEqual(0.8);
      expect(Math.abs(layout.columnBounds[1].x - 310.98)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(layout.columnBounds[1].width - 249.18)).toBeLessThanOrEqual(0.8);
      expect(layout.columnBounds[0].x + layout.columnBounds[0].width).toBeLessThan(layout.columnBounds[1].x + 0.5);
      expect(layout.columnWidth).toBeLessThan((layout.textRight - layout.textLeft) * 0.55);
      expect(layout.textTop).toBeGreaterThan(70);
      expect(layout.textTop).toBeLessThan(82);
      expect(layout.textBottom).toBeGreaterThan(735);
      expect(layout.textBottom).toBeLessThan(745);
    });

    it('maps the table body from real booktabs rules + SyncTeX row baselines, confined to one column', async () => {
      assertMapSchema(twocolMap, twocolJobId, 1);
      expect(twocolMap.engine).toBe('xelatex');
      expect(twocolMap.model.objects.length).toBe(1);
      expect(twocolMap.modelSummary.sections).toBe(2);
      const layout = twocolMap.layout;
      const col0 = layout.columnBounds[0];
      const col1 = layout.columnBounds[1];

      const table = byLabel(twocolMap, 'tab:two-column');
      expect(table.mapped).toBe(true);
      expect(table.type).toBe('table');
      expect(table.envName).toBe('table');
      expect(table.page).toBe(1);
      expect(table.pages).toEqual([1]);
      expect(table.method).toBe('table+sync');
      expect(table.confidence).toBe('high');
      expect(table.ambiguous).toBe(false);
      expect(table.confidenceScore).toBeGreaterThanOrEqual(0.9);
      expect(table.column).toBe('single');
      expect(table.sourceColumns).toBe('single');
      expect(table.placement).toBe('t');
      expect(table.placementRaw).toBe('[t]');
      expect(table.centering).toBe(true);
      expect(table.widthExpression).toBeUndefined();
      expect(table.label).toBe('tab:two-column');
      expect(table.captionText).toBe('A booktabs table placed inside a single column.');
      expect(table.captionRaw).toContain('\\caption{A booktabs table placed inside a single column.}');
      expect(table.tabular).toMatchObject({ rowCount: 3, cellCount: 9, colSpec: 'lcc', complex: false });
      expect(table.tabular!.range.startLine).toBeLessThanOrEqual(table.tabular!.range.endLine);
      expect(table.sourceRange.startLine).toBe(objectLabel(svc.readFixture('twocolumn/main.tex'), '\\begin{table}[t]'));
      expect(table.fragments).toEqual([{ page: 1, rect: table.rect, kind: 'full' }]);

      // Independent caption span and booktabs rules from the compiled PDF.
      const captionItem = evidenceItemRect(itemContaining(twocolEvidence, 1, 'Table 1: A booktabs table'));
      assertRectClose(rectOfRect(table.captionRect as PdfRect), captionItem, 0.08, 'table captionRect vs PDF caption span');
      expect(Math.abs(table.captionRect!.width - captionItem.width)).toBeLessThan(0.1);
      expect(table.captionRect!.width).toBeLessThanOrEqual(col0.width + 1);
      expect(table.captionRect!.width).toBeGreaterThan(col0.width - 3);

      const rules = horizontalRulesInBand(twocolEvidence, 1, 185, 245, 80).sort((a, b) => a.rect.y - b.rect.y);
      expect(rules.length).toBe(3);
      const ruleLeft = Math.min(...rules.map((rule) => rule.rect.x));
      const ruleRight = Math.max(...rules.map((rule) => rule.rect.x + rule.rect.width));
      const ruleTop = Math.min(...rules.map((rule) => rule.rect.y));
      const ruleBottom = Math.max(...rules.map((rule) => rule.rect.y + rule.rect.height));
      const expectedBody = { x: ruleLeft, y: ruleTop, width: ruleRight - ruleLeft, height: ruleBottom - ruleTop };
      assertRectClose(rectOfRect(table.bodyRect as PdfRect), expectedBody, 0.6, 'table bodyRect vs booktabs rules');
      expect(Math.abs(table.bodyRect!.width - 134.76)).toBeLessThanOrEqual(0.6);
      expect(Math.abs(table.bodyRect!.height - 46.97)).toBeLessThanOrEqual(0.7);
      // The table body is narrower than its caption line span.
      expect(table.bodyRect!.width).toBeLessThan(table.captionRect!.width - 100);

      // Every row text run lies inside the measured body rect.
      for (const needle of ['Method', 'mIoU', 'Speed', 'Baseline', '39.4', '24.3', 'GeoAnchor', '52.3', '21.8']) {
        const found = itemsContaining(twocolEvidence, 1, needle).filter((item) => item.yTop > 190 && item.yTop < 245);
        expect(found.length, 'row text ' + needle).toBeGreaterThanOrEqual(1);
        for (const item of found) {
          expect(rectContainsRect(rectOfRect(table.bodyRect as PdfRect), evidenceItemRect(item), 0.9), 'row item ' + needle + ' inside bodyRect').toBe(true);
        }
      }
      expect(rectContainsRect(rectOfRect(table.captionRect as PdfRect), captionItem, 0.9)).toBe(true);

      // Full rect = body union caption; confined to the left column, never crossing the gutter.
      assertRectClose(rectOfRect(table.rect), unionRects([rectOfRect(table.bodyRect as PdfRect), rectOfRect(table.captionRect as PdfRect)]), 0.02, 'table full rect union');
      expect(table.rect.x).toBeGreaterThanOrEqual(col0.x - 2);
      expect(table.rect.x + table.rect.width).toBeLessThanOrEqual(col0.x + col0.width + 2);
      expect(table.rect.x + table.rect.width).toBeLessThan(col1.x);
      expect(table.bodyRect!.x + table.bodyRect!.width).toBeLessThan(col1.x);
      expect(ruleRight).toBeLessThan(col1.x);

      // Measured ratios derive from real geometry and the detected text width.
      const textWidth = layout.textRight - layout.textLeft;
      expect(Math.abs(table.measured.fullWidth - 247.85)).toBeLessThanOrEqual(0.2);
      expect(Math.abs(table.measured.bodyWidth! - 134.76)).toBeLessThanOrEqual(0.3);
      expect(Math.abs(table.measured.captionWidth! - 247.85)).toBeLessThanOrEqual(0.2);
      expect(Math.abs(table.measured.widthRatio! - 247.85 / textWidth)).toBeLessThanOrEqual(0.01);
      expect(Math.abs(table.measured.columnSpanRatio! - 247.85 / layout.columnWidth)).toBeLessThanOrEqual(0.02);
      expect(table.measured.columnSpanRatio!).toBeLessThan(1.1);

      // Page agrees with raw SyncTeX forward on the caption and a row line.
      const captionLine = svc.lineContaining('twocolumn/main.tex', 'A booktabs table placed inside a single column.');
      const captionForward = await svc.synctexForward(service, { projectId: P.twocol, jobId: twocolJobId, file: 'main.tex', line: captionLine });
      expect(captionForward.status).toBe(200);
      expect(table.page).toBe(captionForward.body.page);
      const rowForward = await svc.synctexForward(service, { projectId: P.twocol, jobId: twocolJobId, file: 'main.tex', line: svc.lineContaining('twocolumn/main.tex', 'Baseline & 39.4') });
      expect(rowForward.body.page).toBe(table.page);
    });

    it('maps section + paragraph anchors through SyncTeX and skips paragraphs inside the float', async () => {
      const layout = twocolMap.layout;
      const col0 = layout.columnBounds[0];
      const col1 = layout.columnBounds[1];
      const sections = twocolMap.anchors.filter((anchor) => anchor.kind !== 'paragraph');
      const paragraphs = twocolMap.anchors.filter((anchor) => anchor.kind === 'paragraph');
      expect(sections.length).toBe(2);
      expect(paragraphs.length).toBe(8);
      expect(twocolMap.anchors.length).toBe(10);

      const left = sections.find((anchor) => anchor.title === 'Left Column');
      const right = sections.find((anchor) => anchor.title === 'Right Column');
      expect(left).toBeTruthy();
      expect(right).toBeTruthy();
      expect(left!.page).toBe(1);
      expect(right!.page).toBe(1);
      expect(Math.abs(left!.x - col0.x)).toBeLessThanOrEqual(1.5);
      expect(Math.abs(left!.y - 270.0)).toBeLessThanOrEqual(1.5);
      expect(right!.x).toBeGreaterThanOrEqual(col1.x - 1.5);
      expect(Math.abs(right!.y - 181.19)).toBeLessThanOrEqual(1.5);
      expect(left!.sectionId).toBeTruthy();
      expect(right!.sectionId).toBeTruthy();

      const leftLine = svc.lineContaining('twocolumn/main.tex', '\\section{Left Column}');
      const leftForward = await svc.synctexForward(service, { projectId: P.twocol, jobId: twocolJobId, file: 'main.tex', line: leftLine });
      expect(leftForward.status).toBe(200);
      expect(left!.page).toBe(leftForward.body.page);
      expect(Math.abs(left!.x - leftForward.body.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(left!.y - leftForward.body.y)).toBeLessThanOrEqual(1);
      const rightLine = svc.lineContaining('twocolumn/main.tex', '\\section{Right Column}');
      const rightForward = await svc.synctexForward(service, { projectId: P.twocol, jobId: twocolJobId, file: 'main.tex', line: rightLine });
      expect(rightForward.status).toBe(200);
      expect(right!.page).toBe(rightForward.body.page);
      expect(Math.abs(right!.x - rightForward.body.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(right!.y - rightForward.body.y)).toBeLessThanOrEqual(1);

      // Paragraph anchors: left-column starts have x in the left column, right-column starts in the right column.
      const leftParaLines = [28, 30, 32, 34, 36, 38];
      const rightParaLines = [42, 44];
      for (const line of leftParaLines) {
        const anchor = paragraphs.find((item) => item.line === line);
        expect(anchor, 'left paragraph line ' + line).toBeTruthy();
        expect(anchor!.page).toBe(1);
        expect(anchor!.x).toBeLessThan(col0.x + col0.width + 2);
        expect(anchor!.sectionId).toBe(left!.sectionId);
      }
      for (const line of rightParaLines) {
        const anchor = paragraphs.find((item) => item.line === line);
        expect(anchor, 'right paragraph line ' + line).toBeTruthy();
        expect(anchor!.page).toBe(1);
        expect(anchor!.x).toBeGreaterThanOrEqual(col1.x - 2);
        expect(anchor!.sectionId).toBe(right!.sectionId);
      }
      // Paragraphs inside the float range (lines 12-24) must not become document-flow anchors.
      const floatRange = twocolMap.model.objects[0].range;
      for (const anchor of paragraphs) {
        expect(anchor.line >= floatRange.startLine && anchor.line <= floatRange.endLine, 'paragraph anchor inside float at line ' + anchor.line).toBe(false);
      }
      // One paragraph anchor matches raw SyncTeX forward (page + baseline y).
      const pLine = 30;
      const paraForward = await svc.synctexForward(service, { projectId: P.twocol, jobId: twocolJobId, file: 'main.tex', line: pLine });
      const paraAnchor = paragraphs.find((item) => item.line === pLine)!;
      expect(paraAnchor.page).toBe(paraForward.body.page);
      expect(Math.abs(paraAnchor.y - paraForward.body.y)).toBeLessThanOrEqual(1.5);
    });
  });

  /* ================================================================ */
  /* 4. inline floats project: wide + narrow + missing + empty        */
  /* ================================================================ */

  describe('4. Inline floats project: figure*, table*, single floats, missing label, unmapped floats', () => {
    it('maps full-width figure* and table* to real full-width geometry (double column)', () => {
      assertMapSchema(floatsMap, floatsJobId, floatsMap.pageCount);
      const layout = floatsMap.layout;
      expect(layout.columns).toBe(2);
      expect(layout.pageLayout).toBe('two-column');
      expect(Math.abs(layout.textLeft - 51.84)).toBeLessThanOrEqual(0.6);
      expect(Math.abs(layout.textRight - 560.16)).toBeLessThanOrEqual(0.7);
      expect(Math.abs(layout.columnWidth - 249.18)).toBeLessThanOrEqual(0.9);
      expect(Math.abs(layout.gutter - 9.96)).toBeLessThanOrEqual(1.2);
      expect(floatsMap.objects.length).toBe(8);
      expect(floatsMap.objects.filter((object) => object.type === 'figure').length).toBe(4);
      expect(floatsMap.objects.filter((object) => object.type === 'table').length).toBe(4);
      const textWidth = layout.textRight - layout.textLeft;

      // ---- figure*: embedded PDF Form XObject spans both columns ----
      const wideFigure = byLabel(floatsMap, 'fig:wide');
      expect(wideFigure.mapped).toBe(true);
      expect(wideFigure.envName).toBe('figure*');
      expect(wideFigure.sourceColumns).toBe('double');
      expect(wideFigure.column).toBe('double');
      expect(wideFigure.method).toBe('form+caption+sync');
      expect(wideFigure.confidence).toBe('high');
      expect(wideFigure.ambiguous).toBe(false);
      expect(wideFigure.widthExpression).toBe('0.72\\linewidth');
      expect(wideFigure.imagePath).toBe('figures/figure.pdf');
      expect(wideFigure.page).toBeGreaterThanOrEqual(1);
      expect(wideFigure.page).toBeLessThanOrEqual(floatsMap.pageCount);
      const widePage = wideFigure.page;
      const wideForm = floatsEvidence.forms.find((form) => form.page === widePage && form.naturalWidth === 900 && form.rect.width > 300);
      expect(wideForm, 'architecture form on page ' + widePage).toBeTruthy();
      assertRectClose(rectOfRect(wideFigure.bodyRect as PdfRect), (wideForm as EvidenceGraphic).rect, 0.08, 'figure* bodyRect vs Form BBox*CTM');
      expect(Math.abs(wideFigure.measured.bodyWidth! - 0.72 * textWidth)).toBeLessThanOrEqual(1.5);
      // LaTeX numbers floats by placement order, so the wide figure/table are Figure/Table 2 here.
      const wideCapItem = evidenceItemRect(itemContaining(floatsEvidence, widePage, 'WIDE-FIGURE-CAPTION'));
      assertRectClose(rectOfRect(wideFigure.captionRect as PdfRect), wideCapItem, 0.1, 'figure* captionRect');
      assertRectClose(rectOfRect(wideFigure.captionRect as PdfRect), bandTextRect(floatsEvidence, widePage, wideFigure.captionRect as PdfRect, layout.textLeft, layout.textRight), 0.9, 'figure* captionRect vs caption band');
      assertRectClose(rectOfRect(wideFigure.rect), unionRects([rectOfRect(wideFigure.bodyRect as PdfRect), rectOfRect(wideFigure.captionRect as PdfRect)]), 0.02, 'figure* full rect');
      expect(wideFigure.rect.width).toBeGreaterThanOrEqual(0.85 * textWidth);
      // The caption is centred on the page (x=84.77 for a 442pt caption) but still crosses the gutter.
      expect(wideFigure.rect.x).toBeLessThan(layout.columnBounds[0].x + layout.columnBounds[0].width);
      expect(wideFigure.rect.x + wideFigure.rect.width).toBeGreaterThan(layout.columnBounds[1].x);
      expect(Math.abs(wideFigure.rect.x + wideFigure.rect.width / 2 - (layout.textLeft + layout.textRight) / 2)).toBeLessThanOrEqual(3);
      expect(wideFigure.measured.columnSpanRatio!).toBeGreaterThanOrEqual(1.6);
      expect(wideFigure.measured.widthRatio!).toBeGreaterThanOrEqual(0.85);

      // ---- table*: full-width caption, narrower tabular body bounded by rules ----
      const wideTable = byLabel(floatsMap, 'tab:wide');
      expect(wideTable.mapped).toBe(true);
      expect(wideTable.envName).toBe('table*');
      expect(wideTable.sourceColumns).toBe('double');
      expect(wideTable.column).toBe('double');
      expect(wideTable.method).toBe('table+sync');
      expect(wideTable.confidence).toBe('high');
      expect(wideTable.ambiguous).toBe(false);
      expect(wideTable.tabular).toMatchObject({ rowCount: 3, cellCount: 12, colSpec: 'lccc', complex: false });
      const tabPage = wideTable.page;
      const tabRules = horizontalRulesInBand(floatsEvidence, tabPage, 245, 320, 150).sort((a, b) => a.rect.y - b.rect.y);
      expect(tabRules.length, 'wide table booktabs rules on page ' + tabPage).toBe(3);
      const expectedBody = {
        x: Math.min(...tabRules.map((rule) => rule.rect.x)),
        y: Math.min(...tabRules.map((rule) => rule.rect.y)),
        width: Math.max(...tabRules.map((rule) => rule.rect.x + rule.rect.width)) - Math.min(...tabRules.map((rule) => rule.rect.x)),
        height: Math.max(...tabRules.map((rule) => rule.rect.y + rule.rect.height)) - Math.min(...tabRules.map((rule) => rule.rect.y)),
      };
      assertRectClose(rectOfRect(wideTable.bodyRect as PdfRect), expectedBody, 0.7, 'table* bodyRect vs rules');
      expect(wideTable.bodyRect!.width).toBeLessThan(wideTable.captionRect!.width - 100);
      const wideTabCap = evidenceItemRect(itemContaining(floatsEvidence, tabPage, 'WIDE-TABLE-CAPTION'));
      assertRectClose(rectOfRect(wideTable.captionRect as PdfRect), wideTabCap, 0.1, 'table* captionRect');
      assertRectClose(rectOfRect(wideTable.captionRect as PdfRect), bandTextRect(floatsEvidence, tabPage, wideTable.captionRect as PdfRect, layout.textLeft, layout.textRight), 0.9, 'table* captionRect vs caption band');
      for (const needle of ['AlphaNet', '71.2', '12.4', 'baseline', 'BetaNet', '78.6', '15.1', 'improved']) {
        const found = itemsContaining(floatsEvidence, tabPage, needle).filter((item) => item.yTop >= expectedBody.y - 5 && item.yTop <= expectedBody.y + expectedBody.height + 5);
        expect(found.length, 'table* row text ' + needle).toBeGreaterThanOrEqual(1);
        for (const item of found) {
          expect(rectContainsRect(rectOfRect(wideTable.bodyRect as PdfRect), evidenceItemRect(item), 0.9), 'table* row item ' + needle).toBe(true);
        }
      }
      assertRectClose(rectOfRect(wideTable.rect), unionRects([rectOfRect(wideTable.bodyRect as PdfRect), rectOfRect(wideTable.captionRect as PdfRect)]), 0.02, 'table* full rect');
      expect(wideTable.rect.width).toBeGreaterThanOrEqual(0.85 * textWidth);
      expect(wideTable.rect.x).toBeLessThan(layout.columnBounds[0].x + layout.columnBounds[0].width);
      expect(wideTable.rect.x + wideTable.rect.width).toBeGreaterThan(layout.columnBounds[1].x);
      expect(Math.abs(wideTable.rect.x + wideTable.rect.width / 2 - (layout.textLeft + layout.textRight) / 2)).toBeLessThanOrEqual(3);
      expect(wideTable.measured.columnSpanRatio!).toBeGreaterThanOrEqual(1.6);
      expect(wideTable.measured.widthRatio!).toBeGreaterThanOrEqual(0.85);
    });

    it('maps single-column figure/table inside one column and flags a missing label', () => {
      const layout = floatsMap.layout;
      const col0 = layout.columnBounds[0];
      const col1 = layout.columnBounds[1];
      const inOneColumn = (rect: PdfRect): boolean =>
        (rect.x >= col0.x - 2 && rect.x + rect.width <= col0.x + col0.width + 2) || (rect.x >= col1.x - 2 && rect.x + rect.width <= col1.x + col1.width + 2);

      // ---- single-column PNG figure ----
      const png = byLabel(floatsMap, 'fig:png');
      expect(png.mapped).toBe(true);
      expect(png.envName).toBe('figure');
      expect(png.sourceColumns).toBe('single');
      expect(png.column).toBe('single');
      expect(png.method).toBe('image+caption+sync');
      expect(png.confidence).toBe('high');
      expect(png.widthExpression).toBe('0.62\\linewidth');
      expect(inOneColumn(png.rect)).toBe(true);
      expect(png.measured.columnSpanRatio!).toBeLessThan(1.15);
      const pngImage = floatsEvidence.images.find((image) => image.page === png.page && image.naturalWidth === 320 && Math.abs(image.rect.width - 0.62 * layout.columnWidth) < 1.2);
      expect(pngImage, 'single-column PNG paint on page ' + png.page).toBeTruthy();
      assertRectClose(rectOfRect(png.bodyRect as PdfRect), (pngImage as EvidenceGraphic).rect, 0.08, 'figure bodyRect vs image paint bbox');
      expect(Math.abs(png.measured.bodyWidth! - 0.62 * layout.columnWidth)).toBeLessThanOrEqual(1.2);
      const pngCol = png.rect.x + png.rect.width / 2 < layout.columnBounds[1].x ? layout.columnBounds[0] : layout.columnBounds[1];
      const pngCapItems = itemsContaining(floatsEvidence, png.page, 'SINGLE-PNG-CAPTION');
      expect(pngCapItems.length).toBeGreaterThanOrEqual(1);
      for (const item of pngCapItems) expect(rectContainsRect(rectOfRect(png.captionRect as PdfRect), evidenceItemRect(item), 0.9)).toBe(true);
      assertRectClose(rectOfRect(png.captionRect as PdfRect), bandTextRect(floatsEvidence, png.page, png.captionRect as PdfRect, pngCol.x, pngCol.x + pngCol.width), 0.9, 'single PNG captionRect vs caption band');
      assertRectClose(rectOfRect(png.rect), unionRects([rectOfRect(png.bodyRect as PdfRect), rectOfRect(png.captionRect as PdfRect)]), 0.02, 'single PNG full rect');

      // ---- single-column booktabs table ----
      const single = byLabel(floatsMap, 'tab:single');
      expect(single.mapped).toBe(true);
      expect(single.envName).toBe('table');
      expect(single.sourceColumns).toBe('single');
      expect(single.column).toBe('single');
      expect(single.method).toBe('table+sync');
      expect(single.confidence).toBe('high');
      expect(single.tabular).toMatchObject({ rowCount: 4, cellCount: 12, colSpec: 'lcc', complex: false });
      expect(inOneColumn(single.rect)).toBe(true);
      expect(single.page).toBe(1);
      expect(inOneColumn(single.bodyRect as PdfRect)).toBe(true);
      const singleRules = horizontalRulesInBand(floatsEvidence, single.page, 190, 270, 80).sort((a, b) => a.rect.y - b.rect.y);
      expect(singleRules.length).toBe(3);
      const singleExpectedBody = {
        x: Math.min(...singleRules.map((rule) => rule.rect.x)),
        y: Math.min(...singleRules.map((rule) => rule.rect.y)),
        width: Math.max(...singleRules.map((rule) => rule.rect.x + rule.rect.width)) - Math.min(...singleRules.map((rule) => rule.rect.x)),
        height: Math.max(...singleRules.map((rule) => rule.rect.y + rule.rect.height)) - Math.min(...singleRules.map((rule) => rule.rect.y)),
      };
      assertRectClose(rectOfRect(single.bodyRect as PdfRect), singleExpectedBody, 0.7, 'single table bodyRect vs rules');
      expect(single.bodyRect!.width).toBeLessThan(single.captionRect!.width - 80);
      const singleCol = single.rect.x + single.rect.width / 2 < layout.columnBounds[1].x ? layout.columnBounds[0] : layout.columnBounds[1];
      assertRectClose(rectOfRect(single.captionRect as PdfRect), bandTextRect(floatsEvidence, single.page, single.captionRect as PdfRect, singleCol.x, singleCol.x + singleCol.width), 0.9, 'single table captionRect vs caption band');
      expect(rectContainsRect(rectOfRect(single.captionRect as PdfRect), evidenceItemRect(itemContaining(floatsEvidence, single.page, 'SINGLE-TABLE-CAPTION')), 0.9)).toBe(true);
      for (const needle of ['First', '10.5', '11.5', 'Third', '30.5', '31.5']) {
        const found = itemsContaining(floatsEvidence, single.page, needle).filter((item) => item.yTop >= singleExpectedBody.y - 5 && item.yTop <= singleExpectedBody.y + singleExpectedBody.height + 5);
        expect(found.length, 'single table row text ' + needle).toBeGreaterThanOrEqual(1);
        for (const item of found) {
          expect(rectContainsRect(rectOfRect(single.bodyRect as PdfRect), evidenceItemRect(item), 0.9), 'single table row item ' + needle).toBe(true);
        }
      }

      // ---- figure without \label: still mapped from real geometry, with explicit warnings ----
      const missingLabel = byCaptionPrefix(floatsMap, 'MISSING-LABEL-CAPTION:');
      expect(missingLabel.mapped).toBe(true);
      expect(missingLabel.label).toBeUndefined();
      expect(missingLabel.envName).toBe('figure');
      expect(missingLabel.method).toBe('image+caption+sync');
      expect(missingLabel.confidence).toBe('high');
      expect(missingLabel.column).toBe('single');
      expect(missingLabel.page).toBeGreaterThanOrEqual(1);
      expect(missingLabel.warnings.some((warning) => /missing \\label|no \\label/i.test(warning)), 'missing label warning').toBe(true);
      const missingImage = floatsEvidence.images.find((image) => image.page === missingLabel.page && image.naturalWidth === 320 && Math.abs(image.rect.width - 0.5 * layout.columnWidth) < 1);
      expect(missingImage, 'missing-label figure image paint on page ' + missingLabel.page).toBeTruthy();
      assertRectClose(rectOfRect(missingLabel.bodyRect as PdfRect), (missingImage as EvidenceGraphic).rect, 0.08, 'missing-label bodyRect vs image paint bbox');
      expect(inOneColumn(missingLabel.rect)).toBe(true);
      const missingCol = missingLabel.rect.x + missingLabel.rect.width / 2 < layout.columnBounds[1].x ? layout.columnBounds[0] : layout.columnBounds[1];
      assertRectClose(rectOfRect(missingLabel.captionRect as PdfRect), bandTextRect(floatsEvidence, missingLabel.page, missingLabel.captionRect as PdfRect, missingCol.x, missingCol.x + missingCol.width), 0.9, 'missing-label captionRect vs caption band');
      expect(rectContainsRect(rectOfRect(missingLabel.captionRect as PdfRect), evidenceItemRect(itemContaining(floatsEvidence, missingLabel.page, 'MISSING-LABEL-CAPTION')), 0.9)).toBe(true);
    });

    it('maps captionless floats from real rows/rules, marks empty-caption floats unmapped, and anchors the flow', async () => {
      // ---- captionless table: mapped from SyncTeX row baselines + real row text, lower confidence ----
      const nocap = byLabel(floatsMap, 'tab:nocap');
      expect(nocap.mapped).toBe(true);
      expect(nocap.captionText).toBeUndefined();
      expect(nocap.captionRaw).toBeUndefined();
      expect(nocap.captionRect).toBeUndefined();
      expect(nocap.bodyRect).toBeTruthy();
      expect(nocap.method).toBe('table+sync');
      expect(nocap.confidence).toBe('medium');
      expect(nocap.ambiguous).toBe(false);
      expect(nocap.confidenceScore).toBeLessThanOrEqual(0.65);
      expect(nocap.warnings.some((warning) => /no non-empty \\caption|no \\caption|missing \\caption/i.test(warning))).toBe(true);
      const nocapPage = nocap.page;
      const nocapItems = floatsEvidence.textItems.filter(
        (item) =>
          item.page === nocapPage &&
          item.height >= 8 &&
          item.yTop >= (nocap.bodyRect as PdfRect).y - 1 &&
          item.yTop + item.height <= (nocap.bodyRect as PdfRect).y + (nocap.bodyRect as PdfRect).height + 2 &&
          item.xTop >= (nocap.bodyRect as PdfRect).x - 2 &&
          item.xTop + item.width <= (nocap.bodyRect as PdfRect).x + (nocap.bodyRect as PdfRect).width + 2,
      );
      expect(nocapItems.length).toBeGreaterThanOrEqual(4);
      expect(nocapItems.some((item) => item.str.includes('NoCapA'))).toBe(true);
      expect(nocapItems.some((item) => item.str.includes('NoCapB'))).toBe(true);
      for (const item of nocapItems) {
        expect(rectContainsRect(rectOfRect(nocap.bodyRect as PdfRect), evidenceItemRect(item), 0.9), 'captionless row ' + item.str).toBe(true);
      }
      assertRectClose(rectOfRect(nocap.bodyRect as PdfRect), unionRects(nocapItems.map(evidenceItemRect)), 0.8, 'captionless table bodyRect vs row text band');
      expect(Math.abs(nocap.bodyRect!.height - 21.92)).toBeLessThanOrEqual(1.2);
      expect(nocap.fragments).toEqual([{ page: nocapPage, rect: nocap.rect, kind: 'full' }]);
      expect(nocap.rect).toEqual(nocap.bodyRect);

      // ---- empty-caption figure and table: unmapped, never guessed ----
      const emptyFigure = byLabel(floatsMap, 'fig:empty');
      const emptyTable = byLabel(floatsMap, 'tab:empty');
      for (const empty of [emptyFigure, emptyTable]) {
        expect(empty.mapped).toBe(false);
        expect(empty.page).toBe(0);
        expect(empty.pages).toEqual([]);
        expect(empty.rect).toEqual({ x: 0, y: 0, width: 0, height: 0 });
        expect(empty.fragments).toEqual([]);
        expect(empty.method).toBe('sync-only');
        expect(empty.confidence).toBe('low');
        expect(empty.ambiguous).toBe(false);
        expect(empty.column).toBe('unknown');
        expect(empty.measured).toEqual({ fullWidth: 0, fullHeight: 0 });
        expect(empty.bodyRect).toBeUndefined();
        expect(empty.captionRect).toBeUndefined();
      }
      expect(emptyTable.warnings.some((warning) => /marked unmapped instead of guessing/i.test(warning))).toBe(true);
      expect(emptyFigure.warnings.some((warning) => /empty|marked unmapped/i.test(warning))).toBe(true);

      // ---- anchors: section + paragraphs outside floats, pages agree with SyncTeX ----
      const sections = floatsMap.anchors.filter((anchor) => anchor.kind !== 'paragraph');
      const paragraphs = floatsMap.anchors.filter((anchor) => anchor.kind === 'paragraph');
      expect(sections.length).toBe(1);
      expect(sections[0].title).toBe('Column Flow');
      expect(sections[0].page).toBe(1);
      expect(paragraphs.length).toBeGreaterThanOrEqual(9);
      for (const anchor of floatsMap.anchors) {
        expect(anchor.page).toBeGreaterThanOrEqual(1);
        expect(anchor.page).toBeLessThanOrEqual(floatsMap.pageCount);
        expect(Number.isFinite(anchor.x) && Number.isFinite(anchor.y)).toBe(true);
      }
      for (const anchor of paragraphs) {
        const insideFloat = floatsMap.model.objects.some((object) => object.file === anchor.file && anchor.line >= object.range.startLine && anchor.line <= object.range.endLine);
        expect(insideFloat, 'paragraph anchor inside float at line ' + anchor.line).toBe(false);
      }
      const ninthLine = objectLabel(FLOATS_TEX, 'A ninth paragraph starts the two-column text');
      const ninthAnchor = paragraphs.find((anchor) => anchor.line === ninthLine);
      expect(ninthAnchor, 'ninth paragraph anchor').toBeTruthy();
      const forward = await svc.synctexForward(service, { projectId: P.floats, jobId: floatsJobId, file: 'main.tex', line: ninthLine });
      expect(forward.status).toBe(200);
      expect(ninthAnchor!.page).toBe(forward.body.page);
      expect(Math.abs(ninthAnchor!.y - forward.body.y)).toBeLessThanOrEqual(1.5);
      // Caption of the captionless table is absent from the PDF; the mapped page must still match SyncTeX for its row source line.
      const nocapRowLine = objectLabel(FLOATS_TEX, 'NoCapA & 1.1');
      const nocapForward = await svc.synctexForward(service, { projectId: P.floats, jobId: floatsJobId, file: 'main.tex', line: nocapRowLine });
      expect(nocapForward.status).toBe(200);
      expect(nocap.page).toBe(nocapForward.body.page);
    });
  });

  /* ================================================================ */
  /* 5. duplicate captions + input-generated rows + captionless table */
  /* ================================================================ */

  describe('5. Duplicate captions, input-generated rows, captionless table (one column)', () => {
    it('detects one-column layout and pairs duplicate-caption figures with their own image rects (ambiguous)', async () => {
      assertMapSchema(dupsMap, dupsJobId, dupsMap.pageCount);
      const layout = dupsMap.layout;
      expect(layout.columns).toBe(1);
      expect(layout.pageLayout).toBe('one-column');
      expect(Math.abs(layout.textLeft - 72)).toBeLessThanOrEqual(1);
      expect(Math.abs(layout.textRight - 540)).toBeLessThanOrEqual(2);
      expect(Math.abs(layout.columnWidth - 468)).toBeLessThanOrEqual(2.5);
      expect(dupsMap.objects.length).toBe(4);

      const dup1 = byLabel(dupsMap, 'fig:dup1');
      const dup2 = byLabel(dupsMap, 'fig:dup2');
      for (const figure of [dup1, dup2]) {
        expect(figure.mapped).toBe(true);
        expect(figure.page).toBe(1);
        expect(figure.method).toBe('image+caption+sync');
        expect(figure.ambiguous).toBe(true);
        expect(figure.confidenceScore).toBeLessThanOrEqual(0.82);
        expect(figure.column).toBe('single');
        expect(figure.sourceColumns).toBe('single');
        expect(figure.warnings.some((warning) => /matches 2 occurrences/i.test(warning))).toBe(true);
        expect(figure.warnings.some((warning) => /appears 2 times/i.test(warning))).toBe(true);
      }
      // Topmost occurrence is paired first (medium); the later identical occurrence relies on order/elimination (low).
      expect(dup1.confidence).toBe('medium');
      expect(dup1.confidenceScore).toBeGreaterThanOrEqual(0.55);
      expect(dup2.confidence).toBe('low');
      expect(dup2.confidenceScore).toBeLessThan(0.55);
      expect(dup2.warnings.some((warning) => /later occurrence/i.test(warning))).toBe(true);
      expect(dup1.captionText).toBe('DUPLICATE-CAPTION: shared caption text for two distinct figures.');
      expect(dup2.captionText).toBe(dup1.captionText);

      // Independent evidence: two images and two identical caption runs on page 1.
      const pageImages = dupsEvidence.images.filter((image) => image.page === 1 && image.naturalWidth === 320).sort((a, b) => a.rect.y - b.rect.y);
      expect(pageImages.length).toBe(2);
      expect(Math.abs(pageImages[0].rect.width - 140.41)).toBeLessThanOrEqual(1);
      expect(Math.abs(pageImages[1].rect.width - 159.12)).toBeLessThanOrEqual(1);
      assertRectClose(rectOfRect(dup1.bodyRect as PdfRect), pageImages[0].rect, 0.08, 'dup1 bodyRect vs first image paint bbox');
      assertRectClose(rectOfRect(dup2.bodyRect as PdfRect), pageImages[1].rect, 0.08, 'dup2 bodyRect vs second image paint bbox');
      // Each figure got its own image (different widths), not the same one twice.
      expect(Math.abs(dup1.bodyRect!.width - dup2.bodyRect!.width)).toBeGreaterThan(10);

      const captionItems = itemsContaining(dupsEvidence, 1, 'DUPLICATE-CAPTION').sort((a, b) => a.yTop - b.yTop);
      expect(captionItems.length).toBe(2);
      assertRectClose(rectOfRect(dup1.captionRect as PdfRect), evidenceItemRect(captionItems[0]), 0.08, 'dup1 captionRect vs first caption span');
      assertRectClose(rectOfRect(dup2.captionRect as PdfRect), evidenceItemRect(captionItems[1]), 0.08, 'dup2 captionRect vs second caption span');
      assertRectClose(rectOfRect(dup1.rect), unionRects([rectOfRect(dup1.bodyRect as PdfRect), rectOfRect(dup1.captionRect as PdfRect)]), 0.02, 'dup1 full rect');
      assertRectClose(rectOfRect(dup2.rect), unionRects([rectOfRect(dup2.bodyRect as PdfRect), rectOfRect(dup2.captionRect as PdfRect)]), 0.02, 'dup2 full rect');
      expect(dup1.rect.y + dup1.rect.height).toBeLessThan(dup2.rect.y);
      // Each caption sits directly below its own image.
      expect(dup1.captionRect!.y).toBeGreaterThan(dup1.bodyRect!.y + dup1.bodyRect!.height);
      expect(dup2.captionRect!.y).toBeGreaterThan(dup2.bodyRect!.y + dup2.bodyRect!.height);

      // Page agrees with raw SyncTeX forward on the duplicate caption line.
      const captionLine = objectLabel(DUPS_TEX, 'DUPLICATE-CAPTION');
      const forward = await svc.synctexForward(service, { projectId: P.dups, jobId: dupsJobId, file: 'main.tex', line: captionLine });
      expect(forward.status).toBe(200);
      expect(dup1.page).toBe(forward.body.page);
      expect(dup2.page).toBe(forward.body.page);
    });

    it('maps a table whose rows come from an input file and a captionless table; pages match SyncTeX', async () => {
      const fallback = byLabel(dupsMap, 'tab:fallback');
      expect(fallback.mapped).toBe(true);
      expect(fallback.method).toBe('table+sync');
      expect(fallback.confidence).toBe('medium');
      expect(fallback.confidenceScore).toBeLessThanOrEqual(0.85);
      expect(fallback.ambiguous).toBe(false);
      expect(fallback.page).toBe(1);
      expect(fallback.tabular).toBeTruthy();
      expect(fallback.tabular!.complex).toBe(true);
      expect(fallback.warnings.some((warning) => /reports 0 rows|without row-count cross-checking/i.test(warning))).toBe(true);
      expect(fallback.warnings.some((warning) => /complex|lossless edit subset/i.test(warning))).toBe(true);
      // Independent: both body rows are contained in bodyRect; caption sits above them.
      const rowItems = dupsEvidence.textItems.filter((item) => item.page === 1 && item.yTop > fallback.captionRect!.y + fallback.captionRect!.height - 1 && item.yTop < fallback.captionRect!.y + fallback.captionRect!.height + 45 && item.height >= 8);
      expect(rowItems.length).toBeGreaterThanOrEqual(2);
      expect(rowItems.some((item) => item.str.includes('RowOne'))).toBe(true);
      expect(rowItems.some((item) => item.str.includes('RowTwo'))).toBe(true);
      for (const item of rowItems) {
        expect(rectContainsRect(rectOfRect(fallback.bodyRect as PdfRect), evidenceItemRect(item), 0.9), 'fallback row item ' + item.str).toBe(true);
      }
      assertRectClose(rectOfRect(fallback.bodyRect as PdfRect), unionRects(rowItems.map(evidenceItemRect)), 1.2, 'fallback bodyRect vs row text union');
      expect(fallback.bodyRect!.y).toBeGreaterThanOrEqual(fallback.captionRect!.y + fallback.captionRect!.height);
      const fallbackCaption = evidenceItemRect(itemContaining(dupsEvidence, 1, 'FALLBACK-TABLE-CAPTION'));
      assertRectClose(rectOfRect(fallback.captionRect as PdfRect), fallbackCaption, 0.08, 'fallback captionRect');
      const fallbackForward = await svc.synctexForward(service, { projectId: P.dups, jobId: dupsJobId, file: 'main.tex', line: objectLabel(DUPS_TEX, 'FALLBACK-TABLE-CAPTION') });
      expect(fallback.page).toBe(fallbackForward.body.page);

      const nocap = byLabel(dupsMap, 'tab:nocap');
      expect(nocap.mapped).toBe(true);
      expect(nocap.captionText).toBeUndefined();
      expect(nocap.captionRect).toBeUndefined();
      expect(nocap.method).toBe('table+sync');
      expect(nocap.confidence).toBe('medium');
      expect(nocap.ambiguous).toBe(false);
      expect(nocap.bodyRect).toBeTruthy();
      const nocapItems = dupsEvidence.textItems.filter(
        (item) =>
          item.page === nocap.page &&
          item.height >= 8 &&
          item.yTop >= (nocap.bodyRect as PdfRect).y - 1 &&
          item.yTop + item.height <= (nocap.bodyRect as PdfRect).y + (nocap.bodyRect as PdfRect).height + 2 &&
          item.xTop >= (nocap.bodyRect as PdfRect).x - 2 &&
          item.xTop + item.width <= (nocap.bodyRect as PdfRect).x + (nocap.bodyRect as PdfRect).width + 2,
      );
      expect(nocapItems.length).toBeGreaterThanOrEqual(4);
      expect(nocapItems.some((item) => item.str.includes('NoCapA'))).toBe(true);
      expect(nocapItems.some((item) => item.str.includes('NoCapB'))).toBe(true);
      for (const item of nocapItems) {
        expect(rectContainsRect(rectOfRect(nocap.bodyRect as PdfRect), evidenceItemRect(item), 0.9), 'nocap row ' + item.str).toBe(true);
      }
      assertRectClose(rectOfRect(nocap.bodyRect as PdfRect), unionRects(nocapItems.map(evidenceItemRect)), 0.8, 'captionless bodyRect vs row text band');
      expect(nocap.warnings.some((warning) => /no non-empty \\caption|no \\caption|missing \\caption/i.test(warning))).toBe(true);
      const nocapForward = await svc.synctexForward(service, { projectId: P.dups, jobId: dupsJobId, file: 'main.tex', line: objectLabel(DUPS_TEX, 'NoCapA & 1.1') });
      expect(nocap.page).toBe(nocapForward.body.page);

      // Anchors: section + paragraph, none inside float ranges.
      expect(dupsMap.anchors.some((anchor) => anchor.kind === 'section' && anchor.title === 'Two Figures' && anchor.page === 1)).toBe(true);
      expect(dupsMap.anchors.some((anchor) => anchor.kind === 'paragraph' && anchor.page === 1)).toBe(true);
      for (const anchor of dupsMap.anchors) {
        const insideFloat = dupsMap.model.objects.some((object) => anchor.line >= object.range.startLine && anchor.line <= object.range.endLine);
        expect(insideFloat, 'anchor inside float at line ' + anchor.line).toBe(false);
      }
    });
  });

  /* ================================================================ */
  /* 6. GeoAnchor seed manuscript: full-width floats + anchors + perf  */
  /* ================================================================ */

  describe('6. GeoAnchor: figure*, table*, figure* with real geometry, anchors, cache, performance', () => {
    it('maps all three wide floats to measured form/rule/caption geometry and flags nothing as ambiguous', async () => {
      assertMapSchema(geoMap, geoJobId, 4);
      expect(geoMap.engine).toBe('pdflatex');
      expect(geoMap.mainFile).toBe('main.tex');
      expect(geoMap.fingerprint).toBe(geoFingerprint);
      expect(geoMap.model.fingerprint).toBe(geoFingerprint);
      expect(geoMap.template.source).toBe('default');
      expect(geoMap.modelSummary).toEqual({ objects: 3, sections: 18, paragraphs: 25, template: geoMap.template.name });
      expect(geoMap.modelSummary.objects).toBe(3);
      expect(geoMap.modelSummary.sections).toBe(18);

      const layout = geoMap.layout;
      expect(layout.columns).toBe(2);
      expect(layout.pageLayout).toBe('two-column');
      expect(Math.abs(layout.textLeft - 51.84)).toBeLessThanOrEqual(0.6);
      expect(Math.abs(layout.textRight - 560.16)).toBeLessThanOrEqual(0.7);
      expect(Math.abs(layout.columnWidth - 249.18)).toBeLessThanOrEqual(0.9);
      expect(Math.abs(layout.gutter - 9.96)).toBeLessThanOrEqual(1.2);
      const textWidth = layout.textRight - layout.textLeft;

      // ---------- figure* 1: embedded vector PDF at top of page 3 ----------
      const overview = byLabel(geoMap, 'fig:overview');
      expect(overview.mapped).toBe(true);
      expect(overview.type).toBe('figure');
      expect(overview.envName).toBe('figure*');
      expect(overview.page).toBe(3);
      expect(overview.pages).toEqual([3]);
      expect(overview.method).toBe('form+caption+sync');
      expect(overview.confidence).toBe('high');
      expect(overview.ambiguous).toBe(false);
      expect(overview.confidenceScore).toBeGreaterThanOrEqual(0.9);
      expect(overview.column).toBe('double');
      expect(overview.sourceColumns).toBe('double');
      expect(overview.widthExpression).toBe('0.92\\linewidth');
      expect(overview.imagePath).toBe('figures/architecture.pdf');
      expect(overview.captionText).toContain('Overview of GeoAnchor.');
      expect(overview.fragments).toEqual([{ page: 3, rect: overview.rect, kind: 'full' }]);
      const overviewForm = geoEvidence.forms.find((form) => form.page === 3 && form.naturalWidth === 900 && form.rect.width > 300);
      expect(overviewForm, 'architecture.pdf Form XObject on page 3').toBeTruthy();
      // Form BBox 900x360 under CTM 0.5196 -> 467.66 x 187.06 pt at (72.17, 51.84).
      assertRectClose(rectOfRect(overview.bodyRect as PdfRect), (overviewForm as EvidenceGraphic).rect, 0.08, 'GeoAnchor figure* bodyRect vs Form BBox*CTM');
      expect(Math.abs(overview.measured.bodyWidth! - 0.92 * textWidth)).toBeLessThanOrEqual(0.8);
      expect(overview.captionRect!.y).toBeGreaterThan(overview.bodyRect!.y + overview.bodyRect!.height);
      const overviewCapItems = geoEvidence.textItems.filter((item) => item.page === 3 && item.height >= 8 && item.yTop >= (overview.captionRect as PdfRect).y - 1 && item.yTop + item.height <= (overview.captionRect as PdfRect).y + (overview.captionRect as PdfRect).height + 1);
      expect(overviewCapItems.length).toBeGreaterThanOrEqual(2);
      assertRectClose(rectOfRect(overview.captionRect as PdfRect), unionRects(overviewCapItems.map(evidenceItemRect)), 0.9, 'GeoAnchor figure* captionRect vs PDF caption lines');
      assertRectClose(rectOfRect(overview.rect), unionRects([rectOfRect(overview.bodyRect as PdfRect), rectOfRect(overview.captionRect as PdfRect)]), 0.02, 'GeoAnchor figure* full rect');
      expect(overview.rect.x).toBeLessThanOrEqual(layout.textLeft + 2);
      expect(overview.rect.x + overview.rect.width).toBeGreaterThanOrEqual(layout.textRight - 2);
      expect(overview.measured.widthRatio!).toBeGreaterThanOrEqual(0.98);
      expect(overview.measured.columnSpanRatio!).toBeGreaterThanOrEqual(2);
      expect(overview.measured.columnSpanRatio!).toBeLessThanOrEqual(2.1);

      // ---------- table*: full-width caption, narrower tabular body from booktabs rules ----------
      const table = byLabel(geoMap, 'tab:main-results');
      expect(table.mapped).toBe(true);
      expect(table.type).toBe('table');
      expect(table.envName).toBe('table*');
      expect(table.page).toBe(4);
      expect(table.method).toBe('table+sync');
      expect(table.confidence).toBe('high');
      expect(table.ambiguous).toBe(false);
      expect(table.confidenceScore).toBeGreaterThanOrEqual(0.9);
      expect(table.column).toBe('double');
      expect(table.sourceColumns).toBe('double');
      expect(table.captionText).toContain('Zero-shot semantic segmentation on remote sensing benchmarks.');
      expect(table.tabular).toMatchObject({ rowCount: 6, cellCount: 30, colSpec: 'lcccc', complex: false });
      expect(table.tabular!.range.startLine).toBe(106);
      const page4Rules = horizontalRulesInBand(geoEvidence, 4, 78, 172, 100).sort((a, b) => a.rect.y - b.rect.y);
      expect(page4Rules.length, 'GeoAnchor booktabs rules on page 4').toBe(3);
      // The short underline rule under the caption word "underlined" (width 42.6) is excluded by the row-overlap filter.
      const expectedBody = {
        x: Math.min(...page4Rules.map((rule) => rule.rect.x)),
        y: Math.min(...page4Rules.map((rule) => rule.rect.y)),
        width: Math.max(...page4Rules.map((rule) => rule.rect.x + rule.rect.width)) - Math.min(...page4Rules.map((rule) => rule.rect.x)),
        height: Math.max(...page4Rules.map((rule) => rule.rect.y + rule.rect.height)) - Math.min(...page4Rules.map((rule) => rule.rect.y)),
      };
      assertRectClose(rectOfRect(table.bodyRect as PdfRect), expectedBody, 0.7, 'GeoAnchor table* bodyRect vs rules');
      expect(Math.abs(table.bodyRect!.width - 318.4)).toBeLessThanOrEqual(0.7);
      expect(Math.abs(table.bodyRect!.height - 82.83)).toBeLessThanOrEqual(0.7);
      // Body is much narrower than the full-width caption.
      expect(table.bodyRect!.width).toBeLessThan(0.7 * table.captionRect!.width);
      const tableCapItems = geoEvidence.textItems.filter((item) => item.page === 4 && item.height >= 8 && item.yTop >= (table.captionRect as PdfRect).y - 1 && item.yTop + item.height <= (table.captionRect as PdfRect).y + (table.captionRect as PdfRect).height + 1);
      expect(tableCapItems.length).toBeGreaterThanOrEqual(4);
      assertRectClose(rectOfRect(table.captionRect as PdfRect), unionRects(tableCapItems.map(evidenceItemRect)), 0.9, 'GeoAnchor table* captionRect vs PDF caption lines');
      expect(Math.abs(table.captionRect!.width - textWidth)).toBeLessThanOrEqual(0.6);
      // Every table cell run (header + 5 data rows) lies inside the rule-bounded body rect.
      for (const needle of ['Method', 'mIoU (%)', 'FPS', 'MaskCLIP (ViT-B/16)', '39.4', 'CLIPSeg (ViT-B/16)', 'GeoAnchor (ViT-L/14)', '52.3', '308.1', '9.6']) {
        const found = itemsContaining(geoEvidence, 4, needle).filter((item) => item.yTop >= expectedBody.y - 8 && item.yTop <= expectedBody.y + expectedBody.height + 8);
        expect(found.length, 'GeoAnchor table row text ' + needle).toBeGreaterThanOrEqual(1);
        for (const item of found) {
          expect(rectContainsRect(rectOfRect(table.bodyRect as PdfRect), evidenceItemRect(item), 0.9), 'GeoAnchor row item ' + needle + ' inside bodyRect').toBe(true);
        }
      }
      // The short underline rule must not be mistaken for the table body.
      const underlineRule = geoEvidence.rules.find((rule) => rule.page === 4 && rule.rect.width < 60 && rule.rect.y > 70 && rule.rect.y < 100);
      expect(underlineRule).toBeTruthy();
      expect(rectContainsRect(rectOfRect(table.bodyRect as PdfRect), underlineRule!.rect, 1)).toBe(false);
      assertRectClose(rectOfRect(table.rect), unionRects([rectOfRect(table.bodyRect as PdfRect), rectOfRect(table.captionRect as PdfRect)]), 0.02, 'GeoAnchor table* full rect');
      expect(table.rect.x).toBeLessThanOrEqual(layout.textLeft + 2);
      expect(table.rect.x + table.rect.width).toBeGreaterThanOrEqual(layout.textRight - 2);
      expect(table.measured.widthRatio!).toBeGreaterThanOrEqual(0.98);
      expect(table.measured.columnSpanRatio!).toBeGreaterThanOrEqual(2);

      // ---------- figure* 2: qualitative vector PDF with inner raster panels ----------
      const qualitative = byLabel(geoMap, 'fig:qualitative');
      expect(qualitative.mapped).toBe(true);
      expect(qualitative.envName).toBe('figure*');
      expect(qualitative.page).toBe(4);
      expect(qualitative.method).toBe('form+caption+sync');
      expect(qualitative.confidence).toBe('high');
      expect(qualitative.ambiguous).toBe(false);
      expect(qualitative.column).toBe('double');
      expect(qualitative.sourceColumns).toBe('double');
      expect(qualitative.widthExpression).toBe('0.96\\linewidth');
      expect(qualitative.captionText).toContain('Qualitative comparison on zero-shot remote sensing segmentation.');
      const qualitativeForm = geoEvidence.forms.find((form) => form.page === 4 && form.naturalWidth === 900 && form.rect.height > 150);
      expect(qualitativeForm, 'qualitative.pdf Form XObject on page 4').toBeTruthy();
      assertRectClose(rectOfRect(qualitative.bodyRect as PdfRect), (qualitativeForm as EvidenceGraphic).rect, 0.08, 'GeoAnchor figure* 2 bodyRect vs outer Form BBox*CTM');
      expect(Math.abs(qualitative.measured.bodyWidth! - 0.96 * textWidth)).toBeLessThanOrEqual(0.8);
      // Raster panels embedded inside the vector figure must NOT replace the outer form rect as the body.
      const innerImages = geoEvidence.images.filter((image) => image.page === 4 && image.depth >= 1);
      expect(innerImages.length).toBeGreaterThanOrEqual(6);
      for (const image of innerImages) {
        expect(rectContainsRect(rectOfRect(qualitative.bodyRect as PdfRect), image.rect, 1.5), 'inner raster inside figure body').toBe(true);
        expect(image.rect.width).toBeLessThan(qualitative.bodyRect!.width - 200);
      }
      expect(qualitative.bodyRect!.y).toBeLessThan(Math.min(...innerImages.map((image) => image.rect.y)));
      expect(qualitative.captionRect!.y).toBeGreaterThan(qualitative.bodyRect!.y + qualitative.bodyRect!.height);
      const qualitativeCapItems = geoEvidence.textItems.filter((item) => item.page === 4 && item.height >= 8 && item.yTop >= (qualitative.captionRect as PdfRect).y - 1 && item.yTop + item.height <= (qualitative.captionRect as PdfRect).y + (qualitative.captionRect as PdfRect).height + 1);
      expect(qualitativeCapItems.length).toBeGreaterThanOrEqual(2);
      assertRectClose(rectOfRect(qualitative.captionRect as PdfRect), unionRects(qualitativeCapItems.map(evidenceItemRect)), 0.9, 'GeoAnchor figure* 2 captionRect vs PDF caption lines');
      assertRectClose(rectOfRect(qualitative.rect), unionRects([rectOfRect(qualitative.bodyRect as PdfRect), rectOfRect(qualitative.captionRect as PdfRect)]), 0.02, 'GeoAnchor figure* 2 full rect');
      expect(qualitative.rect.x).toBeLessThanOrEqual(layout.textLeft + 2);
      expect(qualitative.rect.x + qualitative.rect.width).toBeGreaterThanOrEqual(layout.textRight - 2);
      expect(qualitative.measured.columnSpanRatio!).toBeGreaterThanOrEqual(2);

      // ---------- caption matching on the real GeoAnchor PDF (bold/underline inline runs) ----------
      const geoGeom = await extractPdfGeometry(geoPdf);
      const tableCaptionPlain = geoMap.model.objects.find((object) => object.type === 'table')!.caption!.plain;
      const tableMatches = findCaptionMatches(geoGeom, tableCaptionPlain);
      expect(tableMatches.length).toBe(1);
      expect(tableMatches[0].exactText).toBe(true);
      expect(tableMatches[0].prefix).toBe('Table 1:');
      expect(tableMatches[0].lines.length).toBe(2);
      assertRectClose(tableMatches[0].rect, rectOfRect(table.captionRect as PdfRect), 0.08, 'GeoAnchor table caption match vs map captionRect');
      const overviewCaptionPlain = geoMap.model.objects.find((object) => object.label?.name === 'fig:overview')!.caption!.plain;
      const overviewMatches = findCaptionMatches(geoGeom, overviewCaptionPlain);
      expect(overviewMatches.length).toBe(1);
      expect(overviewMatches[0].exactText).toBe(true);
      expect(overviewMatches[0].prefix).toBe('Figure 1:');
      expect(overviewMatches[0].lines.length).toBe(3);
      assertRectClose(overviewMatches[0].rect, rectOfRect(overview.captionRect as PdfRect), 0.08, 'GeoAnchor figure caption match vs map captionRect');
    });

    it('maps section/subsection/paragraph anchors via SyncTeX (skipping floats) and matches raw forward lookups', async () => {
      const layout = geoMap.layout;
      const col1 = layout.columnBounds[1];
      const sectionAnchors = geoMap.anchors.filter((anchor) => anchor.kind !== 'paragraph');
      const paragraphAnchors = geoMap.anchors.filter((anchor) => anchor.kind === 'paragraph');
      expect(sectionAnchors.length).toBe(18);
      expect(paragraphAnchors.length).toBe(25);
      expect(geoMap.anchors.length).toBe(43);
      expect(sectionAnchors.filter((anchor) => anchor.kind === 'section').length).toBe(6);
      expect(sectionAnchors.filter((anchor) => anchor.kind === 'subsection').length).toBe(12);

      // Every POM section has a mapped anchor with the same id/title/level.
      for (const section of geoMap.model.sections) {
        const anchor = sectionAnchors.find((item) => item.id === section.id);
        expect(anchor, 'section anchor ' + section.id).toBeTruthy();
        expect(anchor!.kind).toBe(section.level === 1 ? 'section' : 'subsection');
        expect(anchor!.title).toBe(section.title);
        expect(anchor!.sectionId).toBe(section.id);
        expect(anchor!.file).toBe(section.file);
        expect(anchor!.page).toBeGreaterThanOrEqual(1);
        expect(anchor!.page).toBeLessThanOrEqual(4);
        expect(Number.isFinite(anchor!.x) && Number.isFinite(anchor!.y)).toBe(true);
      }
      const titles = sectionAnchors.map((anchor) => anchor.title);
      for (const expected of ['Introduction', 'Related Work', 'Method', 'Experiments', 'Conclusion', 'Acknowledgments', 'Open-Vocabulary Segmentation', 'Training Objective', 'Qualitative Analysis', 'Discussion']) {
        expect(titles, 'section title ' + expected).toContain(expected);
      }

      // Paragraph anchors: none inside float ranges, all carry their section id.
      const floatRanges = geoMap.model.objects.map((object) => object.range);
      expect(floatRanges.length).toBe(3);
      // Two body paragraphs precede the first section: the abstract (line 18) and the Keywords paragraph (line 21).
      // They carry no sectionId; the remaining 23 paragraphs carry their section id.
      const firstSectionLine = objectLabel(geoMainSource, '\\section{Introduction}');
      const sectionless = paragraphAnchors.filter((anchor) => anchor.line < firstSectionLine);
      expect(sectionless.length).toBe(2);
      for (const anchor of sectionless) {
        expect(anchor.sectionId).toBeUndefined();
        expect(anchor.page).toBe(1);
      }
      expect(paragraphAnchors.filter((anchor) => anchor.sectionId).length).toBe(23);
      for (const anchor of paragraphAnchors) {
        if (anchor.line >= firstSectionLine) {
          expect(anchor.sectionId, 'paragraph anchor sectionId line ' + anchor.line).toBeTruthy();
        }
        for (const range of floatRanges) {
          expect(anchor.line >= range.startLine && anchor.line <= range.endLine, 'paragraph anchor inside float at line ' + anchor.line).toBe(false);
        }
        expect(anchor.page).toBeGreaterThanOrEqual(1);
        expect(anchor.page).toBeLessThanOrEqual(4);
      }

      // Spot-check SyncTeX alignment against raw synctex view forward lookups.
      const introLine = objectLabel(geoMainSource, '\\section{Introduction}');
      const intro = sectionAnchors.find((anchor) => anchor.title === 'Introduction')!;
      const introForward = await svc.synctexForward(service, { projectId: P.geo, jobId: geoJobId, file: 'main.tex', line: introLine });
      expect(introForward.status).toBe(200);
      expect(intro.line).toBe(introLine);
      expect(intro.page).toBe(introForward.body.page);
      expect(Math.abs(intro.x - introForward.body.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(intro.y - introForward.body.y)).toBeLessThanOrEqual(1);

      const methodLine = objectLabel(geoMainSource, '\\section{Method}');
      const methodAnchor = sectionAnchors.find((anchor) => anchor.title === 'Method')!;
      const methodForward = await svc.synctexForward(service, { projectId: P.geo, jobId: geoJobId, file: 'main.tex', line: methodLine });
      expect(methodAnchor.page).toBe(methodForward.body.page);
      expect(Math.abs(methodAnchor.y - methodForward.body.y)).toBeLessThanOrEqual(1);

      const trainingLine = objectLabel(geoMainSource, '\\subsection{Training Objective}');
      const trainingAnchor = sectionAnchors.find((anchor) => anchor.title === 'Training Objective')!;
      expect(trainingAnchor.page).toBe(2);
      expect(trainingAnchor.x).toBeGreaterThanOrEqual(col1.x - 1.5);
      const trainingForward = await svc.synctexForward(service, { projectId: P.geo, jobId: geoJobId, file: 'main.tex', line: trainingLine });
      expect(trainingAnchor.page).toBe(trainingForward.body.page);
      expect(Math.abs(trainingAnchor.y - trainingForward.body.y)).toBeLessThanOrEqual(1.5);

      const paraLine = objectLabel(geoMainSource, 'We evaluate under a zero-shot protocol');
      const paraAnchor = paragraphAnchors.find((anchor) => anchor.line === paraLine);
      expect(paraAnchor, 'Experimental Setup paragraph anchor').toBeTruthy();
      const paraForward = await svc.synctexForward(service, { projectId: P.geo, jobId: geoJobId, file: 'main.tex', line: paraLine });
      expect(paraAnchor!.page).toBe(paraForward.body.page);
      expect(Math.abs(paraAnchor!.y - paraForward.body.y)).toBeLessThanOrEqual(1.5);
    });

    it('meets the mapping latency target and serves the GeoAnchor map from map.json cache', async () => {
      expect(timings.mapGeo).toBeGreaterThan(0);
      expect(timings.mapGeo, 'cold GeoAnchor map must stay under 5s (actual ' + timings.mapGeo + 'ms)').toBeLessThan(5000);
      expect(geoMap.pageCount).toBe(4);
      const jobDir = getJobDir(service.dataDir, P.geo, geoJobId);
      const cacheFile = path.join(jobDir, 'map.json');
      expect(fs.existsSync(cacheFile)).toBe(true);
      const onDisk = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as DocumentObjectMap;
      expect(onDisk.jobId).toBe(geoJobId);
      expect(onDisk.fingerprint).toBe(geoFingerprint);
      expect(onDisk.model.fingerprint).toBe(geoFingerprint);
      expect(onDisk.generatedAt).toBe(geoMap.generatedAt);
      expect(onDisk.objects.length).toBe(3);
      expect(onDisk.anchors.length).toBe(43);

      const started = Date.now();
      const cached = await getOfficialObjectMap(service.dataDir, P.geo, geoJobId);
      const cachedMs = Date.now() - started;
      expect(cached.generatedAt).toBe(geoMap.generatedAt);
      expect(cached.objects.map((object) => object.objectId)).toEqual(geoMap.objects.map((object) => object.objectId));
      expect(cached.anchors.length).toBe(43);
      expect(cachedMs, 'cached map lookup (actual ' + cachedMs + 'ms)').toBeLessThan(1000);
      expect(cachedMs).toBeLessThan(timings.mapGeo);
    });

    it('rejects a stale build after editing GeoAnchor sources and recovers with the cached map when restored', async () => {
      const original = geoMainSource;
      const modified = original.replace('GeoAnchor: Semantic Anchor Alignment for Open-Vocabulary Remote Sensing Segmentation', 'GeoAnchor: Semantic Anchor Alignment for Open-Vocabulary Remote Sensing Segmentation (revision)');
      expect(modified).not.toBe(original);
      const cacheFile = path.join(getJobDir(service.dataDir, P.geo, geoJobId), 'map.json');
      let staleError: unknown = null;
      try {
        await svc.writeProjectText(service, P.geo, 'main.tex', modified);
        const modifiedFingerprint = computeProjectFingerprint(service.dataDir, P.geo, { mainFile: 'main.tex' });
        expect(modifiedFingerprint).not.toBe(geoFingerprint);
        try {
          await getOfficialObjectMap(service.dataDir, P.geo, geoJobId);
        } catch (error) {
          staleError = error;
        }
        expect(staleError).toBeInstanceOf(StaleBuildError);
        const error = staleError as StaleBuildError;
        expect(error.code).toBe('stale-build');
        expect(error.status).toBe(409);
        expect(error.jobId).toBe(geoJobId);
        expect(error.projectId).toBe(P.geo);
        expect(error.jobFingerprint).toBe(geoFingerprint);
        expect(error.currentFingerprint).toBe(modifiedFingerprint);
        expect(error.message).toMatch(/stale/i);
        // The stale check must not rewrite the cached map for the old fingerprint.
        const onDisk = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as DocumentObjectMap;
        expect(onDisk.fingerprint).toBe(geoFingerprint);
      } finally {
        await svc.writeProjectText(service, P.geo, 'main.tex', original);
      }
      const recovered = await getOfficialObjectMap(service.dataDir, P.geo, geoJobId);
      expect(recovered.fingerprint).toBe(geoFingerprint);
      expect(recovered.generatedAt).toBe(geoMap.generatedAt);
      expect(recovered.objects.length).toBe(3);
      expect(recovered.anchors.length).toBe(43);
    });
  });

  /* ================================================================ */
  /* 7. Error contract                                                 */
  /* ================================================================ */

  describe('7. Error contract: missing SyncTeX, unknown jobs, error classes', () => {
    it('throws SynctexUnavailableError for a job compiled without SyncTeX (both official lookup and build)', async () => {
      let error: unknown = null;
      try {
        await getOfficialObjectMap(service.dataDir, P.nosync, nosyncJobId);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(SynctexUnavailableError);
      const syncError = error as SynctexUnavailableError;
      expect(syncError.name).toBe('SynctexUnavailableError');
      expect(syncError.code).toBe('synctex-required');
      expect(syncError.status).toBe(409);
      expect(syncError.message).toMatch(/SyncTeX/i);
      const jobDir = getJobDir(service.dataDir, P.nosync, nosyncJobId);
      expect(fs.existsSync(path.join(jobDir, 'map.json'))).toBe(false);

      // buildDocumentObjectMap enforces the same contract on artifact resolution.
      const meta = readJobMeta(service.dataDir, P.nosync, nosyncJobId);
      expect(meta).toBeTruthy();
      const workRoot = path.resolve(jobDir, ...meta!.workRel.split('/'));
      const compileDir = path.resolve(jobDir, ...meta!.compileRel.split('/'));
      const projectFiles = listProjectFiles(service.dataDir, P.nosync, true);
      const sourceFiles = projectFiles.filter((file) => typeof file.text === 'string').map((file) => ({ path: file.path, content: file.text as string }));
      let buildError: unknown = null;
      try {
        await buildDocumentObjectMap({
          projectId: P.nosync,
          jobId: nosyncJobId,
          jobDir,
          workRoot,
          compileDir,
          mainFile: 'main.tex',
          fingerprint: computeProjectFingerprint(service.dataDir, P.nosync, { mainFile: 'main.tex' }),
          engine: 'pdflatex',
          sourceFiles,
          dataDir: service.dataDir,
          synctexPdfName: 'main.pdf',
        });
      } catch (caught) {
        buildError = caught;
      }
      expect(buildError).toBeInstanceOf(SynctexUnavailableError);
      expect((buildError as SynctexUnavailableError).code).toBe('synctex-required');
      expect((buildError as SynctexUnavailableError).message).toMatch(/SyncTeX/i);
    });

    it('throws job-not-found for unknown job ids and exposes the documented error fields', async () => {
      let error: unknown = null;
      try {
        await getOfficialObjectMap(service.dataDir, P.geo, 'job-does-not-exist-123456');
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeTruthy();
      const apiError = error as { code?: string; status?: number; message?: string };
      expect(apiError.code).toBe('job-not-found');
      expect(apiError.status).toBe(404);
      expect(String(apiError.message)).toMatch(/not found/i);

      // Error classes are constructible and carry the contract fields.
      const stale = new StaleBuildError('stale test', { jobFingerprint: 'job-fp', currentFingerprint: 'cur-fp', jobId: 'job-x', projectId: 'proj' });
      expect(stale).toBeInstanceOf(Error);
      expect(stale.name).toBe('StaleBuildError');
      expect(stale.code).toBe('stale-build');
      expect(stale.status).toBe(409);
      expect(stale.jobFingerprint).toBe('job-fp');
      expect(stale.currentFingerprint).toBe('cur-fp');
      expect(stale.jobId).toBe('job-x');
      expect(stale.projectId).toBe('proj');
      const synctex = new SynctexUnavailableError('SyncTeX data is unavailable for test.');
      expect(synctex.name).toBe('SynctexUnavailableError');
      expect(synctex.code).toBe('synctex-required');
      expect(synctex.status).toBe(409);
      expect(synctex.message).toMatch(/SyncTeX/);
    });
  });
});
