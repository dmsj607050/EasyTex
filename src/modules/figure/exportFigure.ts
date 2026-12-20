import { jsPDF } from 'jspdf';
import type { Figure } from '@/types';
import {
  PAPER_BG,
  decodeDataUrlText,
  downloadBlob,
  exportBaseName,
  extOfAssetUrl,
  parseSvgDimensions,
} from './figureUtils';

/* ============================================================
 * Export pipeline — all client-side, no network beyond local assets.
 *   SVG : serialize the live chart SVG / bundled SVG asset, or embed a raster
 *         asset as a data URL inside a paper-backed SVG wrapper.
 *   PNG : rasterize the visual on a paper-coloured canvas at 2x.
 *   PDF : rasterize at 2x and place on a page sized to the figure aspect ratio.
 * ============================================================ */

export type ExportFormat = 'svg' | 'png' | 'pdf';

export type ExportErrorCode = 'no-chart' | 'no-asset' | 'tainted' | 'failed';

export class ExportError extends Error {
  code: ExportErrorCode;
  constructor(code: ExportErrorCode, message: string) {
    super(message);
    this.name = 'ExportError';
    this.code = code;
  }
}

export interface ExportOutcome {
  filename: string;
  format: ExportFormat;
  /** True when a raster asset was embedded as a data URL inside an SVG export. */
  embeddedRaster: boolean;
}

export interface ExportOptions {
  figure: Figure;
  /** The live SVG element rendered by FigureChart (required for chart figures). */
  chartSvg?: SVGSVGElement | null;
  format: ExportFormat;
}

const EXPORT_SCALE = 2;
const MAX_CANVAS_SIDE = 4096;

/* ----------------------------- SVG helpers ----------------------------- */

export interface SerializedChart {
  /** Full standalone file text, including XML declaration. */
  fileText: string;
  /** SVG markup without the XML declaration (for rasterization). */
  markup: string;
  width: number;
  height: number;
}

/** Clone the live chart SVG into a standalone, self-contained SVG document. */
export function serializeChartSvg(svgEl: SVGSVGElement): SerializedChart {
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.removeAttribute('style');
  clone.removeAttribute('class');
  clone.removeAttribute('data-testid');
  clone.removeAttribute('data-figure-chart');
  clone.removeAttribute('data-chart-type');

  let width = 800;
  let height = 480;
  const viewBox = svgEl.getAttribute('viewBox');
  if (viewBox) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3]) && parts[2] > 0 && parts[3] > 0) {
      width = parts[2];
      height = parts[3];
    }
  }
  clone.setAttribute('width', String(Math.round(width)));
  clone.setAttribute('height', String(Math.round(height)));
  const markup = new XMLSerializer().serializeToString(clone);
  return {
    markup,
    fileText: '<?xml version="1.0" encoding="UTF-8"?>\n' + markup,
    width,
    height,
  };
}

/** Force explicit pixel dimensions on an SVG root so <img> rasterization is deterministic. */
export function withSvgSize(svgText: string, width: number, height: number): string {
  let out = svgText;
  if (!/\sxmlns\s*=/.test(out.slice(0, 500))) {
    out = out.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  out = out.replace(/<svg\b([^>]*)>/i, (_match, attrs: string) => {
    let next = attrs.replace(/\s(?:width|height)\s*=\s*("[^"]*"|'[^']*')/gi, '');
    next += ' width="' + Math.round(width) + '" height="' + Math.round(height) + '"';
    if (!/\sviewBox\s*=/i.test(next)) next += ' viewBox="0 0 ' + Math.round(width) + ' ' + Math.round(height) + '"';
    return '<svg' + next + '>';
  });
  return out;
}

function isDataUrl(url: string): boolean {
  return url.startsWith('data:');
}

function safeAssetExt(url: string): string {
  return extOfAssetUrl(url, '').toLowerCase();
}

function assetLooksLikeSvg(url: string): boolean {
  if (!url) return false;
  const ext = safeAssetExt(url);
  if (ext === 'svg') return true;
  if (isDataUrl(url)) return url.startsWith('data:image/svg+xml');
  return false;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new ExportError('no-asset', 'Image failed to load'));
    img.src = src;
  });
}

function loadSvgImage(markup: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const blob = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new ExportError('failed', 'Could not rasterize SVG'));
    };
    img.src = url;
  });
}

async function fetchText(url: string): Promise<string> {
  try {
    const response = await fetch(url, { cache: 'force-cache' });
    if (!response.ok) throw new ExportError('no-asset', 'HTTP ' + response.status);
    return await response.text();
  } catch (error) {
    if (error instanceof ExportError) throw error;
    throw new ExportError('no-asset', 'Could not fetch asset');
  }
}

async function readRasterDataUrl(url: string): Promise<string> {
  if (isDataUrl(url)) return url;
  try {
    const response = await fetch(url, { cache: 'force-cache' });
    if (!response.ok) throw new ExportError('no-asset', 'HTTP ' + response.status);
    const blob = await response.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') resolve(reader.result);
        else reject(new ExportError('no-asset', 'Could not read image'));
      };
      reader.onerror = () => reject(new ExportError('no-asset', 'Could not read image'));
      reader.readAsDataURL(blob);
    });
  } catch (error) {
    if (error instanceof ExportError) throw error;
    throw new ExportError('no-asset', 'Could not fetch image');
  }
}

/* ----------------------------- Visual preparation ----------------------------- */

interface PreparedVisual {
  filenameBase: string;
  width: number;
  height: number;
  /** Self-contained SVG for the visual (chart SVG, asset SVG, or raster wrapper). */
  svgMarkup: string;
  /** Standalone SVG file text (may include an XML declaration). */
  svgFileText: string;
  /** Raster data URL when the asset itself is a bitmap. */
  rasterDataUrl?: string;
  embeddedRaster: boolean;
}

function wrapRasterInSvg(dataUrl: string, width: number, height: number): string {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const escaped = dataUrl.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="' +
    w +
    '" height="' +
    h +
    '" viewBox="0 0 ' +
    w +
    ' ' +
    h +
    '">' +
    '<rect x="0" y="0" width="' +
    w +
    '" height="' +
    h +
    '" fill="' +
    PAPER_BG +
    '"/>' +
    '<image x="0" y="0" width="' +
    w +
    '" height="' +
    h +
    '" preserveAspectRatio="xMidYMid meet" href="' +
    escaped +
    '" xlink:href="' +
    escaped +
    '"/>' +
    '</svg>'
  );
}

async function prepareVisual(figure: Figure, chartSvg?: SVGSVGElement | null): Promise<PreparedVisual> {
  const filenameBase = exportBaseName(figure);

  // 1. Chart figures render from their live chart configuration.
  if (figure.chartConfig) {
    if (!chartSvg) throw new ExportError('no-chart', 'Chart canvas is not rendered');
    const serialized = serializeChartSvg(chartSvg);
    return {
      filenameBase,
      width: serialized.width,
      height: serialized.height,
      svgMarkup: serialized.markup,
      svgFileText: serialized.fileText,
      embeddedRaster: false,
    };
  }

  // 2. Asset figures (bundled SVGs or imported data URLs).
  const assetUrl = figure.assetUrl ?? '';
  if (!assetUrl) throw new ExportError('no-asset', 'Figure has no asset');
  try {
    if (assetLooksLikeSvg(assetUrl)) {
      let svgText = '';
      if (isDataUrl(assetUrl)) svgText = decodeDataUrlText(assetUrl);
      else svgText = await fetchText(assetUrl);
      if (!/<svg[\s>]/i.test(svgText)) throw new ExportError('no-asset', 'Asset is not valid SVG');
      const dims = parseSvgDimensions(svgText) ?? { width: 1200, height: 675 };
      const markup = withSvgSize(svgText, dims.width, dims.height);
      const hasDeclaration = /^\s*<\?xml/i.test(svgText);
      return {
        filenameBase,
        width: dims.width,
        height: dims.height,
        svgMarkup: markup,
        svgFileText: hasDeclaration ? svgText : '<?xml version="1.0" encoding="UTF-8"?>\n' + svgText,
        embeddedRaster: false,
      };
    }

    const dataUrl = await readRasterDataUrl(assetUrl);
    const img = await loadImageElement(dataUrl);
    const width = img.naturalWidth || 800;
    const height = img.naturalHeight || 600;
    const wrapper = wrapRasterInSvg(dataUrl, width, height);
    return {
      filenameBase,
      width,
      height,
      svgMarkup: wrapper,
      svgFileText: '<?xml version="1.0" encoding="UTF-8"?>\n' + wrapper,
      rasterDataUrl: dataUrl,
      embeddedRaster: true,
    };
  } catch (error) {
    if (error instanceof ExportError) throw error;
    throw new ExportError('no-asset', 'Asset could not be loaded');
  }
}

/* ----------------------------- Canvas rasterization ----------------------------- */

function createPaperCanvas(width: number, height: number): { canvas: HTMLCanvasElement; scale: number } {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const scale = Math.max(0.25, Math.min(EXPORT_SCALE, MAX_CANVAS_SIDE / Math.max(safeW, safeH)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(safeW * scale));
  canvas.height = Math.max(1, Math.round(safeH * scale));
  return { canvas, scale };
}

async function rasterizeVisual(visual: PreparedVisual): Promise<HTMLCanvasElement> {
  const { canvas, scale } = createPaperCanvas(visual.width, visual.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new ExportError('failed', '2D canvas is unavailable');
  ctx.fillStyle = PAPER_BG;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  let image: HTMLImageElement;
  if (visual.rasterDataUrl) {
    image = await loadImageElement(visual.rasterDataUrl);
  } else {
    image = await loadSvgImage(withSvgSize(visual.svgMarkup, visual.width, visual.height));
  }
  try {
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  } catch {
    throw new ExportError('tainted', 'Canvas could not draw the visual');
  }
  return canvas;
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new ExportError('tainted', 'Canvas could not be encoded (possibly tainted)'));
      }, 'image/png');
    } catch {
      reject(new ExportError('tainted', 'Canvas could not be encoded (possibly tainted)'));
    }
  });
}

/* ----------------------------- Public export functions ----------------------------- */

/** Render the current figure as a PNG that LaTeX engines can include. */
export async function renderFigurePng(figure: Figure, chartSvg?: SVGSVGElement | null): Promise<Blob> {
  return canvasToBlob(await rasterizeVisual(await prepareVisual(figure, chartSvg)));
}

async function exportSvg(visual: PreparedVisual): Promise<ExportOutcome> {
  const blob = new Blob([visual.svgFileText], { type: 'image/svg+xml;charset=utf-8' });
  const filename = visual.filenameBase + '.svg';
  downloadBlob(blob, filename);
  return { filename, format: 'svg', embeddedRaster: visual.embeddedRaster };
}

async function exportPng(visual: PreparedVisual): Promise<ExportOutcome> {
  const canvas = await rasterizeVisual(visual);
  const blob = await canvasToBlob(canvas);
  const filename = visual.filenameBase + '.png';
  downloadBlob(blob, filename);
  return { filename, format: 'png', embeddedRaster: visual.embeddedRaster };
}

async function exportPdf(visual: PreparedVisual): Promise<ExportOutcome> {
  const canvas = await rasterizeVisual(visual);
  let dataUrl: string;
  try {
    dataUrl = canvas.toDataURL('image/png');
  } catch {
    throw new ExportError('tainted', 'Canvas could not be encoded (possibly tainted)');
  }

  const margin = 22;
  const maxContent = 720;
  const aspect = canvas.width / canvas.height || 1;
  let pageW = aspect >= 1 ? maxContent + margin * 2 : maxContent * aspect + margin * 2;
  let pageH = aspect >= 1 ? maxContent / aspect + margin * 2 : maxContent + margin * 2;
  pageW = Math.max(120, Math.round(pageW));
  pageH = Math.max(120, Math.round(pageH));

  try {
    const doc = new jsPDF({
      orientation: pageW >= pageH ? 'landscape' : 'portrait',
      unit: 'pt',
      format: [pageW, pageH],
      compress: true,
    });
    const pw = doc.internal.pageSize.getWidth();
    const ph = doc.internal.pageSize.getHeight();
    const availW = Math.max(10, pw - margin * 2);
    const availH = Math.max(10, ph - margin * 2);
    const fit = Math.min(availW / canvas.width, availH / canvas.height);
    const contentW = canvas.width * fit;
    const contentH = canvas.height * fit;
    const x = (pw - contentW) / 2;
    const y = (ph - contentH) / 2;
    doc.addImage(dataUrl, 'PNG', x, y, contentW, contentH, undefined, 'FAST');
    const filename = visual.filenameBase + '.pdf';
    doc.save(filename);
    return { filename, format: 'pdf', embeddedRaster: visual.embeddedRaster };
  } catch (error) {
    if (error instanceof ExportError) throw error;
    throw new ExportError('failed', 'PDF generation failed');
  }
}

/**
 * Export a figure to SVG, PNG or PDF using the current chart render / asset.
 * Throws ExportError with a code the UI maps to a localised toast.
 */
export async function exportFigure({ figure, chartSvg, format }: ExportOptions): Promise<ExportOutcome> {
  const visual = await prepareVisual(figure, chartSvg);
  if (format === 'svg') return exportSvg(visual);
  if (format === 'png') return exportPng(visual);
  return exportPdf(visual);
}
