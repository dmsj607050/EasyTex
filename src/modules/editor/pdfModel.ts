/* ============================================================
 * Demo preview model builder
 * Turns the live project state (main.tex + figures + tables +
 * references) into a deterministic two-page demo-paper model.
 * Nothing here invokes a TeX engine: this is a simulated layout
 * used by the Demo PDF preview and the layout schematic.
 * ============================================================ */

import type { Figure, FigureLayout, PaperTable, Reference } from '@/types';
import {
  estimateWords,
  parseDocument,
  plainLatex,
  type BodyBlock,
  type ParsedDocument,
  type SectionNode,
} from './latexParser';
import { latexToHtml, type InlineContext } from './latexInline';
import { effectiveFigureLayout } from './editorUtils';

/* ----------------------------- Model types ----------------------------- */

export interface OrderedFigure {
  figure: Figure;
  number: number;
  layout: FigureLayout;
}

export interface OrderedTable {
  table: PaperTable;
  number: number;
}

export interface ReferenceEntry {
  number: number;
  text: string;
}

export interface ViewParagraph { kind: 'paragraph'; html: string }
export interface ViewItemize { kind: 'itemize'; items: string[] }
export interface ViewEquation { kind: 'equation'; tex: string; number: number | null; label?: string }
export interface ViewSubsection { kind: 'subsection'; number: string; titleHtml: string }
export type ViewEntry = ViewParagraph | ViewItemize | ViewEquation | ViewSubsection;

export interface SectionView {
  key: string;
  number: string;
  titleHtml: string;
  entries: ViewEntry[];
}

export type ZoneItem =
  | { kind: 'figure'; figure: Figure; number: number; layout: FigureLayout }
  | { kind: 'table'; table: PaperTable; number: number; span: 'single' | 'double' };

export interface PageView {
  top: ZoneItem[];
  upper: SectionView[];
  middle: ZoneItem[];
  lower: SectionView[];
  bottom: ZoneItem[];
}

export interface BilingualParagraph {
  id: string;
  kind: 'abstract' | 'paragraph';
  sectionTitle: string;
  sectionNumber: string;
  subsectionTitle: string;
  index: number;
  raw: string;
  contextKey: string;
}

export interface PreviewModel {
  titleHtml: string;
  authorLines: Array<{ html: string; small: boolean }>;
  dateHtml: string;
  abstractHtml: string;
  keywordsHtml: string;
  page1: PageView;
  page2: PageView;
  references: ReferenceEntry[];
  figures: OrderedFigure[];
  tables: OrderedTable[];
  paragraphs: BilingualParagraph[];
  citeMap: Record<string, number>;
  refMap: Record<string, string>;
  citeNumber: (key: string) => number | undefined;
  refLabel: (key: string) => string;
}

export interface LayoutMeta {
  titlePlain: string;
  authorsPlain: string;
  abstractPlain: string;
  sectionTitles: string[];
  orderedFigures: OrderedFigure[];
  orderedTables: OrderedTable[];
}

/* ----------------------------- Ordering helpers ----------------------------- */

export function orderProjectFigures(figures: Figure[], parsed: ParsedDocument): OrderedFigure[] {
  const list: Figure[] = [];
  const seen = new Set<string>();
  const envLabels = parsed.figures.map((block) => block.label).filter((label): label is string => Boolean(label));
  const resolved = envLabels.map((label) => figures.find((figure) => figure.label === label));
  const allResolved = resolved.length > 0 && resolved.every((item) => item !== undefined);
  if (allResolved) {
    for (const figure of resolved) {
      if (figure && !seen.has(figure.id)) {
        list.push(figure);
        seen.add(figure.id);
      }
    }
  }
  for (const figure of figures) {
    if (!seen.has(figure.id)) {
      list.push(figure);
      seen.add(figure.id);
    }
  }
  return list.map((figure, index) => ({
    figure,
    number: index + 1,
    layout: effectiveFigureLayout(figure),
  }));
}

export function orderProjectTables(tables: PaperTable[], parsed: ParsedDocument): OrderedTable[] {
  const list: PaperTable[] = [];
  const seen = new Set<string>();
  const envLabels = parsed.tables.map((block) => block.label).filter((label): label is string => Boolean(label));
  const resolved = envLabels.map((label) => tables.find((table) => table.label === label));
  const allResolved = resolved.length > 0 && resolved.every((item) => item !== undefined);
  if (allResolved) {
    for (const table of resolved) {
      if (table && !seen.has(table.id)) {
        list.push(table);
        seen.add(table.id);
      }
    }
  }
  for (const table of tables) {
    if (!seen.has(table.id)) {
      list.push(table);
      seen.add(table.id);
    }
  }
  return list.map((table, index) => ({ table, number: index + 1 }));
}

/* ----------------------------- Text helpers ----------------------------- */

function lastNameOf(name: string): string {
  const clean = name.trim();
  if (!clean) return '';
  if (clean.includes(',')) return clean.split(',')[0].trim();
  const parts = clean.split(/\s+/);
  return parts[parts.length - 1] ?? clean;
}

export function formatAuthorYear(reference: Reference | undefined, fallbackKey: string): string {
  if (!reference) return fallbackKey;
  const names = reference.authors.filter((name) => name && name !== 'others');
  if (!names.length) return fallbackKey;
  const first = lastNameOf(names[0]);
  if (names.length === 1) return first + ', ' + reference.year;
  if (names.length === 2) return first + ' & ' + lastNameOf(names[1]) + ', ' + reference.year;
  return first + ' et al., ' + reference.year;
}

function formatAuthorName(name: string): string {
  const clean = name.trim().replace(/\s+/g, ' ');
  if (!clean || clean === 'others') return '';
  if (clean.includes(',')) {
    const [last, rest] = clean.split(',', 2);
    const initials = rest
      .trim()
      .split(/\s+/)
      .map((part) => (part ? part[0].toUpperCase() + '.' : ''))
      .filter(Boolean)
      .join(' ');
    return initials ? initials + ' ' + last.trim() : last.trim();
  }
  const parts = clean.split(' ');
  if (parts.length === 1) return parts[0];
  const last = parts[parts.length - 1];
  const initials = parts
    .slice(0, -1)
    .map((part) => (part ? part[0].toUpperCase() + '.' : ''))
    .filter(Boolean)
    .join(' ');
  return initials ? initials + ' ' + last : last;
}

export function formatReferenceText(reference: Reference): string {
  const rawNames = reference.authors ?? [];
  const names = rawNames.map(formatAuthorName).filter(Boolean);
  const hadOthers = rawNames.includes('others');
  const shown = names.slice(0, 3).join(', ');
  const authorText = shown + (names.length > 3 || hadOthers ? ', et al.' : '');
  const title = (reference.title || 'Untitled').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
  const venue = (reference.venueShort || reference.venue || '').trim();
  const tail = [venue, String(reference.year)].filter(Boolean).join(', ');
  return [authorText ? authorText + '.' : '', title + '.', tail ? tail + '.' : ''].filter(Boolean).join(' ');
}

function splitAuthorLines(raw: string): Array<{ line: string; small: boolean }> {
  const chunks: string[] = [];
  let current = '';
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === '\\' && raw[i + 1] === '\\') {
      chunks.push(current);
      current = '';
      i += 1;
      continue;
    }
    current += raw[i];
  }
  chunks.push(current);
  const lines: Array<{ line: string; small: boolean }> = [];
  for (const chunk of chunks) {
    let line = chunk.trim();
    if (!line) continue;
    let small = false;
    if (line.startsWith('\\small')) {
      small = true;
      line = line.slice('\\small'.length).trim();
    }
    lines.push({ line, small });
  }
  return lines;
}

/* ----------------------------- Weighting / pagination ----------------------------- */

function blockWeight(block: BodyBlock): number {
  if (block.kind === 'paragraph') return estimateWords(block.raw);
  if (block.kind === 'itemize') return block.items.reduce((sum, item) => sum + estimateWords(item.raw), 0);
  if (block.kind === 'equation') return 22;
  if (block.kind === 'heading') return 6;
  return 0;
}

function sectionWeight(section: SectionNode): number {
  let total = 6;
  for (const entry of section.entries) {
    if (entry.kind === 'subsection') total += 6;
    else total += blockWeight(entry.block);
  }
  return Math.max(10, total);
}

function sumWeights(weights: number[]): number {
  return weights.reduce((sum, value) => sum + value, 0);
}

function splitUpperLower<T>(items: T[], weights: number[]): { upper: T[]; lower: T[] } {
  if (items.length <= 1) return { upper: items, lower: [] };
  const total = sumWeights(weights);
  const threshold = total * 0.4;
  let cumulative = 0;
  let splitCount = 0;
  for (let i = 0; i < items.length; i += 1) {
    cumulative += weights[i] ?? 1;
    splitCount = i + 1;
    if (cumulative >= threshold) break;
  }
  splitCount = Math.min(Math.max(1, splitCount), items.length - 1);
  return { upper: items.slice(0, splitCount), lower: items.slice(splitCount) };
}

function choosePageSplit(weights: number[], figureCount: number, tableCount: number, referenceCount: number): number {
  const n = weights.length;
  if (n === 0) return 0;
  if (n === 1) return 1;
  const frontWeight = 240;
  const page2Fixed = figureCount * 85 + tableCount * 95 + referenceCount * 14;
  let best = 1;
  let bestCost = Number.POSITIVE_INFINITY;
  for (let k = 1; k < n; k += 1) {
    const page1Weight = frontWeight + sumWeights(weights.slice(0, k));
    const page2Weight = sumWeights(weights.slice(k)) + page2Fixed;
    const cost = Math.abs(page1Weight - page2Weight);
    if (cost < bestCost) {
      bestCost = cost;
      best = k;
    }
  }
  return best;
}

/* ----------------------------- Model builder ----------------------------- */

export function buildPreviewModel(input: {
  mainContent: string;
  figures: Figure[];
  tables: PaperTable[];
  references: Reference[];
}): PreviewModel {
  const parsed = parseDocument(input.mainContent);
  const orderedFigures = orderProjectFigures(input.figures, parsed);
  const orderedTables = orderProjectTables(input.tables, parsed);
  const references = input.references;

  const citeMap: Record<string, number> = {};
  const refByKey = new Map<string, Reference>();
  references.forEach((reference, index) => {
    if (reference.key) {
      citeMap[reference.key] = index + 1;
      refByKey.set(reference.key, reference);
    }
  });

  const refMap: Record<string, string> = {};
  for (const section of parsed.sections) {
    if (section.heading.label) refMap[section.heading.label] = section.number || '?';
    for (const entry of section.entries) {
      if (entry.kind === 'subsection' && entry.heading.label) {
        refMap[entry.heading.label] = entry.number || '?';
      }
    }
  }
  orderedFigures.forEach((item) => {
    if (item.figure.label) refMap[item.figure.label] = String(item.number);
  });
  parsed.figures.forEach((env) => {
    if (!env.label) return;
    const match = orderedFigures.find((item) => item.figure.label === env.label);
    if (match) refMap[env.label] = String(match.number);
  });
  orderedTables.forEach((item) => {
    if (item.table.label) refMap[item.table.label] = String(item.number);
  });
  parsed.tables.forEach((env) => {
    if (!env.label) return;
    const match = orderedTables.find((item) => item.table.label === env.label);
    if (match) refMap[env.label] = String(match.number);
  });
  parsed.equations.forEach((eq) => {
    if (eq.label && eq.number !== null) refMap[eq.label] = String(eq.number);
  });

  const refLabel = (key: string): string => refMap[key] ?? '??';
  const citeNumber = (key: string): number | undefined => citeMap[key];

  const citeAuthorYear = (keys: string[]): string =>
    keys.map((key) => formatAuthorYear(refByKey.get(key), key)).join('; ');
  const citeTitle = (keys: string[]): string =>
    keys.map((key) => refByKey.get(key)?.title ?? key).join('; ');
  const paperCtx: InlineContext = {
    mode: 'paper',
    citeLabel: (keys) => '[' + keys.map((key) => citeMap[key] ?? '?').join(', ') + ']',
    citeTitle,
    refLabel,
  };
  const visualCtx: InlineContext = {
    mode: 'visual',
    citeLabel: citeAuthorYear,
    citeTitle,
    refLabel,
  };

  const titleHtml = parsed.title ? latexToHtml(parsed.title.raw, paperCtx) : '';
  const authorLines = parsed.author
    ? splitAuthorLines(parsed.author.raw).map((item) => ({ html: latexToHtml(item.line, paperCtx), small: item.small }))
    : [];
  const dateHtml = parsed.date ? latexToHtml(parsed.date.raw, paperCtx) : '';
  const abstractHtml = parsed.abstract ? latexToHtml(parsed.abstract.raw, paperCtx) : '';
  const keywordsHtml = parsed.keywords ? latexToHtml(parsed.keywords.raw, paperCtx) : '';

  const buildSectionViews = (sections: SectionNode[]): SectionView[] =>
    sections.map((section) => {
      const entries: ViewEntry[] = [];
      for (const entry of section.entries) {
        if (entry.kind === 'subsection') {
          entries.push({ kind: 'subsection', number: entry.number, titleHtml: latexToHtml(entry.heading.titleRaw, paperCtx) });
          continue;
        }
        const block = entry.block;
        if (block.kind === 'paragraph') {
          if (parsed.keywords === block) continue;
          const html = latexToHtml(block.raw, paperCtx);
          if (html.trim()) entries.push({ kind: 'paragraph', html });
        } else if (block.kind === 'itemize') {
          const items = block.items.map((item) => latexToHtml(item.raw, paperCtx)).filter((html) => html.trim());
          if (items.length) entries.push({ kind: 'itemize', items });
        } else if (block.kind === 'equation') {
          entries.push({ kind: 'equation', tex: block.tex, number: block.number, label: block.label });
        }
      }
      return {
        key: section.key,
        number: section.number,
        titleHtml: latexToHtml(section.heading.titleRaw, paperCtx),
        entries,
      };
    });

  const weights = parsed.sections.map(sectionWeight);
  const page1Count = choosePageSplit(weights, orderedFigures.length, orderedTables.length, references.length);
  const page1Weights = weights.slice(0, page1Count);
  const page2Weights = weights.slice(page1Count);
  const page1Split = splitUpperLower(parsed.sections.slice(0, page1Count), page1Weights);
  const page2Split = splitUpperLower(parsed.sections.slice(page1Count), page2Weights);

  const figureItems: ZoneItem[] = orderedFigures.map((item) => ({
    kind: 'figure',
    figure: item.figure,
    number: item.number,
    layout: item.layout,
  }));
  const tableItems: ZoneItem[] = orderedTables.map((item) => ({
    kind: 'table',
    table: item.table,
    number: item.number,
    span: item.table.placement === 'table' ? 'single' : 'double',
  }));
  const zoneFigures = (slot: FigureLayout['slot']): ZoneItem[] =>
    figureItems.filter((item) => item.kind === 'figure' && item.layout.slot === slot);

  const page1: PageView = {
    top: [],
    upper: buildSectionViews(page1Split.upper),
    middle: [],
    lower: buildSectionViews(page1Split.lower),
    bottom: [],
  };
  const page2: PageView = {
    top: zoneFigures('top'),
    upper: buildSectionViews(page2Split.upper),
    middle: [...tableItems, ...zoneFigures('middle')],
    lower: buildSectionViews(page2Split.lower),
    bottom: zoneFigures('bottom'),
  };

  const paragraphs: BilingualParagraph[] = [];
  if (parsed.abstract) {
    paragraphs.push({
      id: 'abstract',
      kind: 'abstract',
      sectionTitle: '',
      sectionNumber: '',
      subsectionTitle: '',
      index: 1,
      raw: parsed.abstract.editableRaw,
      contextKey: 'abstract',
    });
  }
  for (const section of parsed.sections) {
    const sectionTitle = plainLatex(section.heading.titleRaw) || 'Section';
    let subsectionTitle = '';
    let index = 0;
    for (const entry of section.entries) {
      if (entry.kind === 'subsection') {
        subsectionTitle = plainLatex(entry.heading.titleRaw);
        continue;
      }
      const block = entry.block;
      if (block.kind !== 'paragraph') continue;
      if (block === parsed.keywords) continue;
      index += 1;
      paragraphs.push({
        id: 'para-' + section.key + '-' + index,
        kind: 'paragraph',
        sectionTitle,
        sectionNumber: section.number,
        subsectionTitle,
        index,
        raw: block.raw,
        contextKey: sectionTitle + '|' + index,
      });
    }
  }

  const referenceEntries: ReferenceEntry[] = references.map((reference, index) => ({
    number: index + 1,
    text: formatReferenceText(reference),
  }));

  return {
    titleHtml,
    authorLines,
    dateHtml,
    abstractHtml,
    keywordsHtml,
    page1,
    page2,
    references: referenceEntries,
    figures: orderedFigures,
    tables: orderedTables,
    paragraphs,
    citeMap,
    refMap,
    citeNumber,
    refLabel,
  };
}

/** Metadata shared with the layout schematic (title, authors, abstract, sections). */
export function buildLayoutMeta(mainContent: string, figures: Figure[], tables: PaperTable[]): LayoutMeta {
  const parsed = parseDocument(mainContent);
  return {
    titlePlain: parsed.title ? plainLatex(parsed.title.raw) : '',
    authorsPlain: parsed.author ? plainLatex(parsed.author.raw) : '',
    abstractPlain: parsed.abstract ? plainLatex(parsed.abstract.raw) : '',
    sectionTitles: parsed.sections.map((section) => plainLatex(section.heading.titleRaw)).filter(Boolean),
    orderedFigures: orderProjectFigures(figures, parsed),
    orderedTables: orderProjectTables(tables, parsed),
  };
}

/** Build the paper context used by the visual editor for ref/cite chips. */
export function buildVisualInlineContext(
  mainContent: string,
  figures: Figure[],
  tables: PaperTable[],
  references: Reference[],
): InlineContext {
  const parsed = parseDocument(mainContent);
  const orderedFigures = orderProjectFigures(figures, parsed);
  const orderedTables = orderProjectTables(tables, parsed);
  const refMap: Record<string, string> = {};
  const refByKey = new Map<string, Reference>();
  for (const reference of references) {
    if (reference.key) refByKey.set(reference.key, reference);
  }
  for (const section of parsed.sections) {
    if (section.heading.label) refMap[section.heading.label] = section.number || '?';
    for (const entry of section.entries) {
      if (entry.kind === 'subsection' && entry.heading.label) refMap[entry.heading.label] = entry.number || '?';
    }
  }
  orderedFigures.forEach((item) => {
    if (item.figure.label) refMap[item.figure.label] = String(item.number);
  });
  parsed.figures.forEach((env) => {
    if (!env.label) return;
    const match = orderedFigures.find((item) => item.figure.label === env.label);
    if (match) refMap[env.label] = String(match.number);
  });
  orderedTables.forEach((item) => {
    if (item.table.label) refMap[item.table.label] = String(item.number);
  });
  parsed.tables.forEach((env) => {
    if (!env.label) return;
    const match = orderedTables.find((item) => item.table.label === env.label);
    if (match) refMap[env.label] = String(match.number);
  });
  parsed.equations.forEach((eq) => {
    if (eq.label && eq.number !== null) refMap[eq.label] = String(eq.number);
  });
  return {
    mode: 'visual',
    citeLabel: (keys) => keys.map((key) => formatAuthorYear(refByKey.get(key), key)).join('; '),
    citeTitle: (keys) => keys.map((key) => refByKey.get(key)?.title ?? key).join('; '),
    refLabel: (key) => refMap[key] ?? '??',
  };
}
