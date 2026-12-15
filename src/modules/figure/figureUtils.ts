import type {
  ChartConfig,
  ChartPoint,
  ChartSeries,
  ChartSubplot,
  Figure,
  FigureKind,
  FigureLayout,
} from '@/types';
import { uid } from '@/lib/format';
import { toFiniteNumber } from './charts/chartMath';

/* ============================================================
 * Figure Studio — constants, presets, LaTeX generation and file helpers.
 * ============================================================ */

export const PAPER_BG = '#fbfaf6';
export const MAX_IMPORT_BYTES = 1.5 * 1024 * 1024;

/** Figures that ship with the demo seed. They are marked as demo content in the UI. */
export const SEEDED_FIGURE_IDS = new Set(['fig-arch', 'fig-qual', 'fig-pareto', 'fig-teaser', 'fig-lumina']);

export const DEFAULT_PALETTE = ['#4f84f2', '#c98b4a', '#5aa99a', '#8794a7', '#a99bf5', '#d98a9e'];

export interface PalettePreset {
  key: string;
  colors: string[];
}

export const PALETTES: PalettePreset[] = [
  { key: 'default', colors: DEFAULT_PALETTE },
  { key: 'earth', colors: ['#3f6b8f', '#b67a3f', '#6a8f5b', '#a8554f', '#7d6b9e', '#8a8a80'] },
  { key: 'teal', colors: ['#1f7a8c', '#59a9a0', '#c98b4a', '#3f6b8f', '#8f7bb5', '#9aa7a0'] },
  { key: 'mono', colors: ['#1c2026', '#4e5866', '#77808c', '#9aa2ad', '#bcc3cb', '#d9dde2'] },
  { key: 'vivid', colors: ['#2563eb', '#e07a2f', '#0f9d8a', '#d6457a', '#7c5cd6', '#c2a23a'] },
];

export function resolvePaletteColors(colors?: string[]): string[] {
  if (Array.isArray(colors) && colors.length > 0) {
    const valid = colors.filter((c) => typeof c === 'string' && c.trim().length > 0);
    if (valid.length > 0) return valid;
  }
  return DEFAULT_PALETTE;
}

export function isSeededFigure(figure: Figure): boolean {
  return SEEDED_FIGURE_IDS.has(figure.id);
}

export function kindLabelKey(kind: FigureKind): string {
  switch (kind) {
    case 'diagram':
      return 'figure.kind.diagram';
    case 'qualitative':
      return 'figure.kind.qualitative';
    case 'chart':
      return 'figure.kind.chart';
    case 'image':
      return 'figure.kind.image';
    case 'plot':
      return 'figure.kind.plot';
    default:
      return 'figure.kind.chart';
  }
}

export function chartTypeLabelKey(type: ChartConfig['chartType']): string {
  switch (type) {
    case 'line':
      return 'figure.type.line';
    case 'scatter':
      return 'figure.type.scatter';
    case 'multi':
      return 'figure.type.multi';
    default:
      return 'figure.type.bar';
  }
}

/* ----------------------------- Filenames & LaTeX ----------------------------- */

/** ASCII-safe slug used for download filenames and LaTeX asset paths. */
export function slugify(input: string, fallback = 'figure'): string {
  const ascii = (input || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .toLowerCase()
    .slice(0, 64)
    .replace(/-+$/g, '');
  return ascii || fallback;
}

/**
 * Base filename for exports and LaTeX references:
 * - charts use the figure name slug (they are rendered from config, not the seed SVG);
 * - bundled local assets keep their asset basename (e.g. architecture);
 * - imported assets / Chinese names fall back to a safe figure-<id> slug.
 */
export function exportBaseName(figure: Figure): string {
  const fallback = 'figure-' + (figure.id || 'export').replace(/^fig-/, '').replace(/[^a-zA-Z0-9]+/g, '-');
  if (figure.chartConfig) {
    return slugify(figure.name || figure.label || '', fallback);
  }
  const url = figure.assetUrl ?? '';
  if (url && !url.startsWith('data:') && !url.startsWith('blob:')) {
    const clean = url.split(/[?#]/)[0];
    const base = clean.split('/').pop() ?? '';
    const slug = slugify(base.replace(/\.[a-z0-9]+$/i, ''), '');
    if (slug && slug !== 'figure') return slug;
  }
  return slugify(figure.name || figure.label || '', fallback);
}

/** Asset path written into the generated LaTeX figure environment. */
export function latexAssetPath(figure: Figure): string {
  return 'figures/' + exportBaseName(figure) + '.pdf';
}

const LATEX_ESCAPES: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  '$': '\\$',
  '&': '\\&',
  '#': '\\#',
  '^': '\\textasciicircum{}',
  '_': '\\_',
  '~': '\\textasciitilde{}',
  '%': '\\%',
};

/** Escape LaTeX special characters, including the backslash itself. */
export function escapeLatex(input: string): string {
  return (input ?? '').replace(/[\\{}$&#^_~%]/g, (ch) => LATEX_ESCAPES[ch] ?? ch);
}

/** Build a complete LaTeX figure environment from the figure's current properties. */
export function buildLatexSnippet(figure: Figure): string {
  const env = figure.columns === 'double' ? 'figure*' : 'figure';
  const placement = figure.placement || 'htbp';
  const width = Math.min(100, Math.max(35, Math.round(Number.isFinite(figure.widthPct) ? figure.widthPct : 90)));
  const dim = figure.columns === 'double' ? '\\linewidth' : '\\columnwidth';
  const widthArg = width >= 100 ? dim : (width / 100).toFixed(2) + dim;
  const caption = escapeLatex((figure.caption ?? '').replace(/\s+/g, ' ').trim());
  const label = (figure.label ?? '').trim().replace(/[\s{}%#\\]/g, '');
  const lines: string[] = [];
  lines.push('\\begin{' + env + '}[' + placement + ']');
  lines.push('  \\centering');
  lines.push('  \\includegraphics[width=' + widthArg + ']{' + latexAssetPath(figure) + '}');
  if (caption) lines.push('  \\caption{' + caption + '}');
  if (label) lines.push('  \\label{' + label + '}');
  lines.push('\\end{' + env + '}');
  return lines.join('\n');
}

/* ----------------------------- Layout helpers ----------------------------- */

export function placementToSlot(placement: Figure['placement']): FigureLayout['slot'] {
  if (placement === 'b') return 'bottom';
  if (placement === 'h' || placement === 'H') return 'middle';
  return 'top';
}

export interface LayoutSummary {
  slot: FigureLayout['slot'];
  span: FigureLayout['span'];
  column: FigureLayout['column'];
  widthPct: number;
}

export function deriveLayoutSummary(figure: Figure): LayoutSummary {
  const span: FigureLayout['span'] = figure.columns === 'double' ? 'double' : 'single';
  const widthPct = Math.min(100, Math.max(35, Math.round(figure.widthPct || 90)));
  return {
    slot: figure.layout?.slot ?? placementToSlot(figure.placement ?? 'htbp'),
    span: figure.layout?.span ?? span,
    column: figure.layout?.column ?? 'left',
    widthPct,
  };
}

/** Sync layout metadata when top-level properties (columns / widthPct / placement) change. */
export function buildLayoutPatch(figure: Figure, patch: Partial<Figure>): Partial<Figure> {
  if (patch.columns === undefined && patch.widthPct === undefined && patch.placement === undefined) return {};
  const columns = patch.columns ?? figure.columns;
  const widthPct = Math.min(100, Math.max(35, Math.round(patch.widthPct ?? figure.widthPct ?? 90)));
  const placement = patch.placement ?? figure.placement;
  const existing = figure.layout;
  const next: FigureLayout = {
    slot: patch.placement !== undefined ? placementToSlot(placement) : existing?.slot ?? placementToSlot(placement),
    span: columns === 'double' ? 'double' : 'single',
    column: existing?.column ?? 'left',
    widthPct,
  };
  const same =
    existing &&
    existing.slot === next.slot &&
    existing.span === next.span &&
    existing.column === next.column &&
    existing.widthPct === next.widthPct;
  return same ? {} : { layout: next };
}

/* ----------------------------- Chart presets ----------------------------- */

const BAR_SERIES_DATA: ChartPoint[] = [
  { x: 'CLIPSeg', y: 36.2 },
  { x: 'MaskCLIP', y: 39.4 },
  { x: 'SCLIP', y: 42.8 },
  { x: 'GeoAnchor', y: 48.6 },
];

const SCALING_DATA: ChartPoint[] = [
  { x: 0.6, y: 45.1 },
  { x: 1.2, y: 48.6 },
  { x: 2.4, y: 50.4 },
  { x: 4.8, y: 51.8 },
];

export const SUBPLOT_PRESET_TITLES = ['Zero-shot mIoU', 'Anchor count scaling', 'Accuracy vs. throughput', 'Component ablation'];

export function makeDefaultSubplotPreset(index: number): ChartSubplot {
  const safeIndex = ((index % 4) + 4) % 4;
  if (safeIndex === 1) {
    return {
      id: uid('sp'),
      title: 'Anchor count scaling',
      chartType: 'line',
      xLabel: 'Anchor count (M)',
      yLabel: 'mIoU (%)',
      series: [
        {
          id: uid('s'),
          name: 'GeoAnchor ViT-B/16',
          color: '#5aa99a',
          data: SCALING_DATA.map((p) => ({ ...p })),
        },
      ],
    };
  }
  if (safeIndex === 2) {
    return {
      id: uid('sp'),
      title: 'Accuracy vs. throughput',
      chartType: 'scatter',
      xLabel: 'FPS',
      yLabel: 'mIoU (%)',
      series: [
        {
          id: uid('s'),
          name: 'GeoAnchor',
          color: '#4f84f2',
          data: [
            { x: 21.8, y: 48.6, label: 'ViT-B/16' },
            { x: 9.6, y: 52.3, label: 'ViT-L/14' },
          ],
        },
        {
          id: uid('s'),
          name: 'SCLIP',
          color: '#8794a7',
          data: [{ x: 23.9, y: 42.8, label: 'ViT-B/16' }],
        },
      ],
    };
  }
  if (safeIndex === 3) {
    return {
      id: uid('sp'),
      title: 'Component ablation',
      chartType: 'bar',
      xLabel: 'Variant',
      yLabel: 'mIoU (%)',
      series: [
        {
          id: uid('s'),
          name: 'mIoU (%)',
          color: '#c98b4a',
          data: [
            { x: 'Full model', y: 48.6 },
            { x: 'w/o alignment', y: 44.1 },
            { x: 'w/o refinement', y: 42.2 },
          ],
        },
      ],
    };
  }
  return {
    id: uid('sp'),
    title: 'Zero-shot mIoU',
    chartType: 'bar',
    xLabel: 'Method',
    yLabel: 'mIoU (%)',
    series: [
      { id: uid('s'), name: 'mIoU (%)', color: '#4f84f2', data: BAR_SERIES_DATA.map((p) => ({ ...p })) },
    ],
  };
}

export function buildDefaultSubplots(): ChartSubplot[] {
  return [makeDefaultSubplotPreset(0), makeDefaultSubplotPreset(1)];
}

export function createChartConfig(type: ChartConfig['chartType']): ChartConfig {
  if (type === 'line') {
    return {
      chartType: 'line',
      title: 'Scaling with anchor count',
      subtitle: 'GeoAnchor ViT-B/16 · sample data — replace with your results',
      xLabel: 'Anchor count (M)',
      yLabel: 'mIoU (%)',
      series: [
        {
          id: uid('s'),
          name: 'GeoAnchor ViT-B/16',
          color: DEFAULT_PALETTE[0],
          data: SCALING_DATA.map((p) => ({ ...p })),
        },
      ],
      showLegend: true,
      showGrid: true,
      palette: [...DEFAULT_PALETTE],
    };
  }
  if (type === 'scatter') {
    return {
      chartType: 'scatter',
      title: 'Accuracy–efficiency trade-off',
      subtitle: 'Zero-shot mIoU vs. inference throughput · sample data',
      xLabel: 'FPS',
      yLabel: 'mIoU (%)',
      series: [
        {
          id: uid('s'),
          name: 'GeoAnchor',
          color: DEFAULT_PALETTE[0],
          data: [
            { x: 21.8, y: 48.6, label: 'ViT-B/16' },
            { x: 9.6, y: 52.3, label: 'ViT-L/14' },
          ],
        },
        {
          id: uid('s'),
          name: 'SCLIP',
          color: DEFAULT_PALETTE[3],
          data: [{ x: 23.9, y: 42.8, label: 'ViT-B/16' }],
        },
        {
          id: uid('s'),
          name: 'MaskCLIP',
          color: DEFAULT_PALETTE[1],
          data: [{ x: 24.3, y: 39.4, label: 'ViT-B/16' }],
        },
        {
          id: uid('s'),
          name: 'CLIPSeg',
          color: DEFAULT_PALETTE[2],
          data: [{ x: 28.4, y: 36.2, label: 'ViT-B/16' }],
        },
      ],
      showLegend: true,
      showGrid: true,
      palette: [...DEFAULT_PALETTE],
    };
  }
  if (type === 'multi') {
    const barSeries: ChartSeries[] = [
      { id: uid('s'), name: 'mIoU (%)', color: DEFAULT_PALETTE[0], data: BAR_SERIES_DATA.map((p) => ({ ...p })) },
    ];
    return {
      chartType: 'multi',
      title: 'Results overview',
      subtitle: 'Sample panels — replace with your own results',
      xLabel: '',
      yLabel: '',
      series: barSeries,
      subplots: buildDefaultSubplots(),
      showLegend: true,
      showGrid: true,
      palette: [...DEFAULT_PALETTE],
    };
  }
  return {
    chartType: 'bar',
    title: 'Zero-shot mIoU by method',
    subtitle: 'LoveDA → DeepGlobe · sample data — replace with your results',
    xLabel: 'Method',
    yLabel: 'mIoU (%)',
    series: [
      { id: uid('s'), name: 'mIoU (%)', color: DEFAULT_PALETTE[0], data: BAR_SERIES_DATA.map((p) => ({ ...p })) },
    ],
    showLegend: true,
    showGrid: true,
    palette: [...DEFAULT_PALETTE],
  };
}

export function makeFigureBase(projectId: string, name: string): Omit<Figure, 'id'> {
  const now = new Date().toISOString();
  return {
    projectId,
    name,
    kind: 'chart',
    caption: '',
    label: '',
    widthPct: 90,
    columns: 'double',
    placement: 'htbp',
    layout: { slot: 'top', span: 'double', column: 'left', widthPct: 90 },
    tags: ['chart'],
    updatedAt: now,
    createdAt: now,
  };
}

export function createChartFigure(projectId: string, type: ChartConfig['chartType'], name: string): Figure {
  return {
    ...makeFigureBase(projectId, name),
    id: uid('fig'),
    chartConfig: createChartConfig(type),
  };
}

export function humanizeFilename(filename: string): string {
  const base = (filename || '').replace(/\.[^.]+$/, '');
  const cleaned = base.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned || 'Imported image';
}

export function isSvgFile(file: File): boolean {
  return file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
}

export function isSupportedImageFile(file: File): boolean {
  if (isSvgFile(file)) return true;
  return file.type === 'image/png' || file.type === 'image/jpeg' || /\.(png|jpe?g)$/i.test(file.name);
}

export function createImportedFigure(projectId: string, file: File, dataUrl: string): Figure {
  const base = humanizeFilename(file.name);
  const svg = isSvgFile(file);
  const now = new Date().toISOString();
  return {
    id: uid('fig'),
    projectId,
    name: base,
    assetUrl: dataUrl,
    kind: svg ? 'diagram' : 'image',
    caption: base,
    label: 'fig:' + slugify(base, 'imported'),
    widthPct: 85,
    columns: 'single',
    placement: 'htbp',
    layout: { slot: 'top', span: 'single', column: 'left', widthPct: 85 },
    tags: ['imported'],
    updatedAt: now,
    createdAt: now,
  };
}

/* ----------------------------- Chart mutations ----------------------------- */

/** Recolor every series (top-level and subplots) with a palette preset. */
export function applyPalette(config: ChartConfig, colors: string[]): ChartConfig {
  const next = colors.length > 0 ? colors : DEFAULT_PALETTE;
  const recolor = (series: ChartSeries[]): ChartSeries[] =>
    series.map((s, index) => ({ ...s, color: next[index % next.length] }));
  return {
    ...config,
    palette: [...next],
    series: recolor(config.series),
    subplots: config.subplots?.map((subplot) => ({ ...subplot, series: recolor(subplot.series) })),
  };
}

/**
 * Switching a category chart to scatter: map non-numeric X values to their index
 * and preserve the former category as the point label so the chart never goes blank.
 */
export function coerceSeriesForType(
  series: ChartSeries[],
  fromType: ChartConfig['chartType'],
  toType: ChartConfig['chartType'],
): ChartSeries[] {
  if (toType !== 'scatter' || fromType === 'scatter') return series;
  return series.map((s) => ({
    ...s,
    data: s.data.map((point, index) => {
      if (toFiniteNumber(point.x) !== null) return point;
      const category = String(point.x ?? '').trim();
      return {
        ...point,
        x: index + 1,
        label: point.label ?? (category || undefined),
      };
    }),
  }));
}

export function createSeries(index: number, color: string, chartType: 'bar' | 'line' | 'scatter', reference?: ChartSeries): ChartSeries {
  const base: ChartSeries = { id: uid('s'), name: 'Series ' + (index + 1), color, data: [] };
  if (reference && reference.data.length > 0) {
    if (chartType === 'scatter') {
      const valid = reference.data
        .map((p) => ({ x: toFiniteNumber(p.x), y: toFiniteNumber(p.y) }))
        .filter((p): p is { x: number; y: number } => p.x !== null && p.y !== null);
      if (valid.length > 0) {
        base.data = valid.slice(0, 4).map((p, i) => ({ x: p.x + 1, y: Math.round((p.y + (i === 0 ? 1.5 : -1.5)) * 100) / 100 }));
      } else {
        base.data = [{ x: 1, y: 1 }, { x: 2, y: 2 }];
      }
    } else {
      base.data = reference.data.map((p) => ({ x: p.x, y: 0 }));
    }
  } else {
    base.data = chartType === 'scatter' ? [{ x: 1, y: 1 }] : [{ x: 'Category 1', y: 0 }];
  }
  return base;
}

export function createPoint(chartType: 'bar' | 'line' | 'scatter', series: ChartSeries): ChartPoint {
  const data = series.data;
  const last = data[data.length - 1];
  if (chartType === 'scatter') {
    const lastX = last ? toFiniteNumber(last.x) : null;
    const lastY = last ? toFiniteNumber(last.y) : null;
    return { x: Math.round(((lastX ?? 0) + 1) * 100) / 100, y: lastY ?? 1 };
  }
  const allNumeric = data.length > 0 && data.every((p) => toFiniteNumber(p.x) !== null);
  const lastY = last ? toFiniteNumber(last.y) : null;
  if (allNumeric) {
    const lastX = last ? toFiniteNumber(last.x) ?? 0 : 0;
    return { x: Math.round((lastX + 1) * 100) / 100, y: lastY ?? 0 };
  }
  return { x: 'Category ' + (data.length + 1), y: lastY ?? 0 };
}

/* ----------------------------- Browser helpers ----------------------------- */

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Unexpected file reader result'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  window.setTimeout(() => {
    anchor.remove();
    URL.revokeObjectURL(url);
  }, 1500);
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '0';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

/** Natural dimensions / aspect ratio for an image element or SVG text. */
export function parseSvgDimensions(svgText: string): { width: number; height: number } | null {
  const viewBox = /viewBox\s*=\s*["']\s*([-\d.]+)[\s,]+([-\d.]+)[\s,]+([-\d.]+)[\s,]+([-\d.]+)\s*["']/i.exec(svgText);
  if (viewBox) {
    const w = Number(viewBox[3]);
    const h = Number(viewBox[4]);
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) return { width: w, height: h };
  }
  const widthAttr = /<svg[^>]*\swidth\s*=\s*["']([\d.]+)(?:px)?["']/i.exec(svgText);
  const heightAttr = /<svg[^>]*\sheight\s*=\s*["']([\d.]+)(?:px)?["']/i.exec(svgText);
  if (widthAttr && heightAttr) {
    const w = Number(widthAttr[1]);
    const h = Number(heightAttr[1]);
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) return { width: w, height: h };
  }
  return null;
}

export function extOfAssetUrl(url: string, fallback: string): string {
  if (url.startsWith('data:')) {
    const mime = /^data:image\/([a-z0-9.+-]+)/i.exec(url);
    if (mime) {
      const m = mime[1].toLowerCase();
      if (m === 'svg+xml') return 'svg';
      if (m === 'jpeg') return 'jpg';
      return m;
    }
    return fallback;
  }
  const m = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(url);
  return m ? m[1].toLowerCase() : fallback;
}

export function decodeDataUrlText(dataUrl: string): string {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return '';
  const meta = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  if (/;base64/i.test(meta)) {
    const binary = atob(payload);
    try {
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return new TextDecoder('utf-8').decode(bytes);
    } catch {
      return binary;
    }
  }
  try {
    return decodeURIComponent(payload);
  } catch {
    return payload;
  }
}

export { toFiniteNumber };
