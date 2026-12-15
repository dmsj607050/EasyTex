/**
 * EasyTex V0.3 — Layout intent validation and minimal source patch builder.
 *
 * Pure and browser-safe: this module performs NO LaTeX parsing and imports no
 * parser/runtime dependencies. It works from the source ranges recorded in the
 * Paper Object Model (`shared/paperObjects.ts`) and edits the ORIGINAL project
 * files with the smallest possible local patches.
 *
 * Guarantees:
 * - Every `SourcePatch` offset is relative to the ORIGINAL file content and
 *   `originalText === fileContent.slice(start, end)`.
 * - Property-only edits patch only the relevant token/range (env name in
 *   \begin/\end, placement optional argument, width option, caption argument
 *   content, \centering insertion/removal). The float is never regenerated.
 * - Moves delete the original env (plus a trailing blank line when safe) and
 *   insert the (locally edited) original raw text at the anchor offset;
 *   same-file and cross-file moves are supported.
 * - The builder never emits \clearpage, \newpage, \usepackage, [H] or margin
 *   changes and never edits template files.
 * - Anything the builder cannot do losslessly becomes a `violations` entry and
 *   NO patches are returned (fail closed).
 */
import type {
  LayoutAnchorRef,
  LayoutIntent,
  LayoutIntentSummary,
  PaperDocumentModel,
  ParsedFloatObject,
  ParsedParagraph,
  ParsedSection,
  SourcePatch,
  SourceRange,
  TemplateProfile,
} from './visualContracts';
import {
  createDefaultTemplateProfile,
  normalizePlacementForCompare,
  normalizePlacementTokens,
  normalizedAllowedPlacements,
} from './templateProfile';

/* ========================================================================== */
/* Public contracts                                                           */
/* ========================================================================== */

export interface BuildLayoutPatchesInput {
  model: PaperDocumentModel;
  /** Current project files (must match the model snapshot; base text is verified). */
  files: { path: string; content: string }[];
  objectId: string;
  intent: LayoutIntent;
}

export interface BuildLayoutPatchesResult {
  patches: SourcePatch[];
  summary: string;
  intentSummary: LayoutIntentSummary;
  violations: string[];
  warnings: string[];
  /** True when no source change is needed (either a no-op or blocked by violations). */
  noop: boolean;
}

type FloatEnvName = 'figure' | 'figure*' | 'table' | 'table*';

interface LocalEdit {
  /** Offsets relative to object.raw (= object.range.start). */
  relStart: number;
  relEnd: number;
  newText: string;
  reason: string;
}

interface ResolvedAnchor {
  range: SourceRange;
  section?: ParsedSection;
  paragraph?: ParsedParagraph;
  label?: string;
}

/* ========================================================================== */
/* Small helpers                                                              */
/* ========================================================================== */

function normPath(path: string | null | undefined): string {
  return String(path ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/');
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function shorten(text: string, max: number): string {
  const clean = collapseWhitespace(text);
  if (clean.length <= max) return clean;
  return clean.slice(0, Math.max(0, max - 1)) + '…';
}

function formatPlacement(placement: string): string {
  return placement ? '[' + placement + ']' : 'none';
}

function lineAtOffset(source: string, offset: number): number {
  const limit = Math.max(0, Math.min(offset, source.length));
  let line = 1;
  for (let i = 0; i < limit; i++) {
    if (source.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function sourceRangeInBounds(source: string, range: SourceRange): boolean {
  return range.start >= 0 && range.end <= source.length && range.start <= range.end;
}

function sourceRangeMatches(source: string, range: SourceRange, expected: string): boolean {
  return sourceRangeInBounds(source, range) && source.slice(range.start, range.end) === expected;
}

function skipHorizontalSpace(text: string, index: number): number {
  let i = index;
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i += 1;
  return i;
}

function detectLineEnding(source: string, offset: number): string {
  if (source.startsWith('\r\n', offset)) return '\r\n';
  if (source[offset] === '\n') return '\n';
  if (source[offset] === '\r') return '\r';
  return '';
}

/* ========================================================================== */
/* Intent summary                                                             */
/* ========================================================================== */

function fallbackIntentSummary(intent: LayoutIntent, objectId: string): LayoutIntentSummary {
  const target = intent?.target;
  let targetLabel = 'in place';
  if (target?.kind === 'page-top') targetLabel = 'to the top of page ' + (typeof target.page === 'number' ? target.page : '?');
  else if (target?.kind === 'page-bottom') targetLabel = 'to the bottom of page ' + (typeof target.page === 'number' ? target.page : '?');
  else if (target?.kind === 'paragraph') targetLabel = 'near a paragraph';
  else if (target?.kind === 'section') targetLabel = 'near a section';
  let placement = 'preserve';
  if (intent?.placement !== null && intent?.placement !== undefined) {
    const norm = normalizePlacementTokens(intent.placement);
    placement = norm.ok ? (norm.placement === '' ? 'remove' : norm.placement) : String(intent.placement).trim();
  }
  return {
    title: 'Layout edit for ' + (objectId || 'unknown object'),
    detail: 'The selected object is not available in the paper model.',
    placement,
    layout: intent?.layout === 'double' ? 'double' : 'single',
    targetLabel,
  };
}

/**
 * Build the human-readable summary for a layout intent. Pure; safe to call from
 * the UI before planning patches. `mapAnchorLabel` can resolve an anchor id to a
 * friendly title (e.g. section title or paragraph preview); when absent the
 * anchor id itself is used.
 */
export function summarizeIntent(
  intent: LayoutIntent,
  object: ParsedFloatObject,
  mapAnchorLabel?: (anchor: LayoutAnchorRef) => string | undefined,
): LayoutIntentSummary {
  const target = intent?.target ?? { kind: 'keep' as const };
  const anchor = target.kind === 'keep' ? undefined : target.anchor;
  const anchorLabel = anchor ? mapAnchorLabel?.(anchor) ?? anchor.id : undefined;
  const objectLabel = object.label?.name ?? object.id;
  const typeLabel = object.type;

  let targetLabel: string;
  switch (target.kind) {
    case 'page-top':
      targetLabel = 'to the top of page ' + (typeof target.page === 'number' ? target.page : '?');
      break;
    case 'page-bottom':
      targetLabel = 'to the bottom of page ' + (typeof target.page === 'number' ? target.page : '?');
      break;
    case 'paragraph':
      targetLabel = (anchor?.position === 'before' ? 'before' : 'after') + ' paragraph' + (anchorLabel ? ' "' + anchorLabel + '"' : '');
      break;
    case 'section':
      targetLabel = (anchor?.position === 'before' ? 'before' : 'after') + ' section' + (anchorLabel ? ' "' + anchorLabel + '"' : '');
      break;
    default:
      targetLabel = 'in place';
  }

  let placement = 'preserve';
  if (intent?.placement !== null && intent?.placement !== undefined) {
    const norm = normalizePlacementTokens(intent.placement);
    placement = norm.ok ? (norm.placement === '' ? 'remove' : norm.placement) : String(intent.placement).trim();
  }

  const layout: 'single' | 'double' = intent?.layout === 'single' || intent?.layout === 'double' ? intent.layout : object.columns;
  const widthText = intent?.widthExpression === null || intent?.widthExpression === undefined ? null : intent.widthExpression.trim();
  const widthLabel = widthText !== null ? 'width=' + widthText : object.widthExpression ? 'width=' + object.widthExpression.value : undefined;

  const changes: string[] = [];
  if ((intent?.layout === 'single' || intent?.layout === 'double') && intent.layout !== object.columns) {
    changes.push('columns: ' + object.columns + ' → ' + layout);
  }
  if (intent?.placement !== null && intent?.placement !== undefined && placement !== 'preserve') {
    const desired = placement === 'remove' ? '' : placement;
    const current = normalizePlacementForCompare(object.placement);
    if (desired !== current) changes.push('placement: ' + formatPlacement(current) + ' → ' + formatPlacement(desired));
  }
  if (widthText !== null) {
    const currentWidth = object.widthExpression ? object.widthExpression.value.trim() : null;
    if (currentWidth !== widthText) changes.push('width: ' + (currentWidth ?? 'unset') + ' → ' + widthText);
  }
  if (intent?.caption !== null && intent?.caption !== undefined) {
    if (!object.caption) changes.push('caption requested (no \\caption found in source)');
    else if (intent.caption !== object.caption.text) changes.push('caption updated');
  }
  if (intent?.centering !== null && intent?.centering !== undefined && intent.centering !== object.centering) {
    changes.push(intent.centering ? 'centering added' : 'centering removed');
  }

  const title = target.kind === 'keep'
    ? 'Update ' + typeLabel + ' ' + objectLabel
    : 'Move ' + typeLabel + ' ' + objectLabel + ' ' + targetLabel;
  const detail = changes.length > 0
    ? changes.join('; ')
    : target.kind !== 'keep'
      ? 'Only the float position changes; no property edits are needed.'
      : 'No effective changes; source already matches the requested layout.';

  const summary: LayoutIntentSummary = { title, detail, placement, layout, targetLabel };
  if (anchorLabel !== undefined) summary.anchorLabel = anchorLabel;
  if (widthLabel !== undefined) summary.widthLabel = widthLabel;
  return summary;
}

/* ========================================================================== */
/* Template validation                                                        */
/* ========================================================================== */

/**
 * Validate a layout intent against the template profile (and placement syntax).
 * Returns human-readable violations; an empty array means the template allows
 * the requested changes. Structural problems (missing anchor, no caption,
 * multi-includegraphics, invalid width) are reported by buildLayoutPatches.
 */
export function validateIntentAgainstTemplate(
  intent: LayoutIntent,
  object: ParsedFloatObject,
  template: TemplateProfile,
): string[] {
  const violations: string[] = [];
  const profile = template ?? createDefaultTemplateProfile();
  const templateName = profile.name || 'template';

  // Placement token list / template allow-list.
  if (intent?.placement !== null && intent?.placement !== undefined) {
    const norm = normalizePlacementTokens(intent.placement);
    if (!norm.ok) {
      violations.push(norm.error);
    } else {
      const current = normalizePlacementForCompare(object.placement);
      const hasCurrent = object.placementRaw !== null && object.placement !== '';
      if (norm.placement === '') {
        if (hasCurrent && current !== '') {
          if (!profile.allowPlacementChange) {
            violations.push('Template "' + templateName + '" does not allow changing the placement of floats.');
          }
        }
      } else if (norm.placement !== current) {
        if (!profile.allowPlacementChange) {
          violations.push('Template "' + templateName + '" does not allow changing the placement of floats.');
        } else {
          const allowed = normalizedAllowedPlacements(profile);
          if (!allowed.includes(norm.placement)) {
            violations.push(
              'Placement [' + norm.placement + '] is not allowed by template "' + templateName + '" (allowed: ' +
                (allowed.length ? allowed.map((entry) => '[' + entry + ']').join(', ') : 'none') + ').',
            );
          }
        }
      }
    }
  }

  // Starred (full-width) floats.
  if (intent?.layout === 'double' && object.columns === 'single' && !profile.allowStar) {
    violations.push('Template "' + templateName + '" does not allow starred (full-width) floats; a figure*/table* environment would be required.');
  }

  // Anchor moves.
  if (intent?.target && intent.target.kind !== 'keep' && !profile.allowAnchorMove) {
    violations.push('Template "' + templateName + '" does not allow moving floats; anchor moves are disabled.');
  }

  // Centering.
  if (intent?.centering !== null && intent?.centering !== undefined && intent.centering !== object.centering && !profile.allowCenteringChange) {
    violations.push('Template "' + templateName + '" does not allow changing centering (\\centering).');
  }

  // Width.
  if (intent?.widthExpression !== null && intent?.widthExpression !== undefined && !profile.allowWidthChange) {
    const desired = intent.widthExpression.trim();
    const current = object.widthExpression ? object.widthExpression.value.trim() : null;
    if (desired !== current) {
      violations.push('Template "' + templateName + '" does not allow changing figure width.');
    }
  }

  return violations;
}

/* ========================================================================== */
/* Locators on exact AST slices                                               */
/* ========================================================================== */

function validateWidthExpression(expr: string): string | null {
  if (expr === '') return 'Width expression must not be empty.';
  if (/[\r\n]/.test(expr)) return 'Width expression must be a single line.';
  let brace = 0;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === '\\') { i += 1; continue; }
    if (ch === '{') brace += 1;
    else if (ch === '}') {
      brace -= 1;
      if (brace < 0) return 'Width expression has unbalanced braces.';
    } else if (ch === ']' && brace === 0) {
      return 'Width expression must not contain an unbraced "]".';
    } else if (ch === '[' && brace === 0) {
      return 'Width expression must not contain an unbraced "[".';
    } else if (ch === ',' && brace === 0) {
      return 'Width expression must not contain an unbraced ",".';
    }
  }
  if (brace !== 0) return 'Width expression has unbalanced braces.';
  return null;
}

function validateCaptionText(text: string): string | null {
  let brace = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') {
      if (/^\\end\s*\{/.test(text.slice(i))) {
        return 'Caption must not contain \\end{...}; it would close the float environment.';
      }
      i += 1;
      continue;
    }
    if (ch === '%') return 'Caption contains an unescaped "%"; write \\% for a percent sign.';
    if (ch === '{') brace += 1;
    else if (ch === '}') {
      brace -= 1;
      if (brace < 0) return 'Caption has unbalanced braces.';
    }
  }
  if (brace !== 0) return 'Caption has unbalanced braces.';
  return null;
}

/** Locate the required `{...}` argument content inside an exact \caption command slice. */
function locateCaptionContent(raw: string): { start: number; end: number } | null {
  if (!raw.startsWith('\\caption')) return null;
  let i = '\\caption'.length;
  if (raw[i] === '*') i += 1;
  i = skipHorizontalSpace(raw, i);
  if (raw[i] === '[') {
    let j = i + 1;
    let depth = 0;
    for (; j < raw.length; j++) {
      const ch = raw[j];
      if (ch === '\\') { j += 1; continue; }
      if (ch === '%') { while (j < raw.length && raw[j] !== '\n') j += 1; continue; }
      if (ch === '{') depth += 1;
      else if (ch === '}') depth = Math.max(0, depth - 1);
      else if (ch === ']' && depth === 0) break;
    }
    if (j >= raw.length) return null;
    i = skipHorizontalSpace(raw, j + 1);
  }
  if (raw[i] !== '{') return null;
  const contentStart = i + 1;
  let depth = 1;
  let j = contentStart;
  for (; j < raw.length; j++) {
    const ch = raw[j];
    if (ch === '\\') { j += 1; continue; }
    if (ch === '%') { while (j < raw.length && raw[j] !== '\n') j += 1; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  if (depth !== 0 || j >= raw.length) return null;
  return { start: contentStart, end: j };
}

/** Remove \centering together with its line (or trailing spaces/newline when inline). */
function centeringRemovalRange(source: string, start: number, end: number): { start: number; end: number } {
  const lineStart = source.lastIndexOf('\n', start - 1) + 1;
  const lineEndNl = source.indexOf('\n', end);
  const lineEnd = lineEndNl === -1 ? source.length : lineEndNl;
  const before = source.slice(lineStart, start);
  const after = source.slice(end, lineEnd);
  if (before.trim() === '' && after.trim() === '') {
    return { start: lineStart, end: lineEndNl === -1 ? source.length : lineEndNl + 1 };
  }
  let removeEnd = end;
  while (removeEnd < source.length && (source[removeEnd] === ' ' || source[removeEnd] === '\t')) removeEnd += 1;
  if (source.startsWith('\r\n', removeEnd)) removeEnd += 2;
  else if (source[removeEnd] === '\n') removeEnd += 1;
  return { start, end: removeEnd };
}

/** Consume up to one blank line (two line breaks) after a removed float env. */
function trailingDeleteEnd(source: string, end: number): number {
  let p = end;
  let lines = 0;
  while (lines < 2) {
    if (source.startsWith('\r\n', p)) { p += 2; lines += 1; }
    else if (source[p] === '\n') { p += 1; lines += 1; }
    else if (source[p] === '\r') { p += 1; lines += 1; }
    else break;
  }
  return p;
}

function prefixBefore(source: string, offset: number): string {
  if (offset <= 0) return '';
  const prev = source[offset - 1];
  if (prev === '\n') {
    if (offset >= 2) {
      const prev2 = source[offset - 2];
      if (prev2 === '\n') return '';
      if (prev2 === '\r' && offset >= 3 && source[offset - 3] === '\n') return '';
    }
    return '\n';
  }
  if (prev === '\r') return '\n';
  return '\n\n';
}

function suffixAfter(source: string, offset: number): string {
  if (offset >= source.length) return '';
  const rest = source.slice(offset);
  if (/^(?:\r?\n){2}/.test(rest)) return '';
  if (/^(?:\r?\n)/.test(rest)) return '\n';
  return '\n\n';
}

function isSpaceOrComments(text: string): boolean {
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { i += 1; continue; }
    if (ch === '%') { while (i < text.length && text[i] !== '\n') i += 1; continue; }
    return false;
  }
  return true;
}

/** Include \label commands immediately attached to a section when inserting after it. */
function includeAttachedSectionLabels(
  model: PaperDocumentModel,
  source: string,
  section: ParsedSection,
  startOffset: number,
): number {
  let offset = startOffset;
  const labels = (model.labels ?? [])
    .filter((label) => label.parentId === section.id && normPath(label.file) === normPath(section.file) && label.range.start >= section.range.end)
    .sort((a, b) => a.range.start - b.range.start);
  for (const label of labels) {
    if (label.range.start < offset) continue;
    if (label.range.end > source.length) break;
    if (source.slice(label.range.start, label.range.start + 6) !== '\\label') break;
    if (!isSpaceOrComments(source.slice(offset, label.range.start))) break;
    offset = label.range.end;
  }
  return offset;
}

/** Skip leading \label commands inside a paragraph so a float inserted 'before' it cannot capture the label. */
function skipLeadingLabels(source: string, start: number, limit: number): number {
  let offset = start;
  let moved = false;
  for (;;) {
    let i = offset;
    while (i < limit && (source[i] === ' ' || source[i] === '\t')) i += 1;
    if (i >= limit) break;
    if (!source.startsWith('\\label', i)) break;
    let j = i + '\\label'.length;
    while (j < limit && (source[j] === ' ' || source[j] === '\t')) j += 1;
    if (source[j] !== '{') break;
    let depth = 1;
    j += 1;
    while (j < limit && depth > 0) {
      const ch = source[j];
      if (ch === '\\') { j += 2; continue; }
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      j += 1;
    }
    if (depth !== 0) break;
    offset = j;
    moved = true;
    while (offset < limit && (source[offset] === ' ' || source[offset] === '\t' || source[offset] === '\r' || source[offset] === '\n')) offset += 1;
    if (offset >= limit) break;
  }
  return moved ? offset : start;
}

function isInsideSmartTableMarkers(source: string, start: number, end: number): boolean {
  const before = source.slice(Math.max(0, start - 400), start);
  const after = source.slice(end, Math.min(source.length, end + 400));
  const beforeHit = /%[^\n]*>>>[^\n]*EasyTex table:[^\n]*\n[ \t]*$/.test(before) || /%[^\n]*EasyTex table:[^\n]*\n[ \t]*$/.test(before);
  const afterHit = /^\s*%[^\n]*<<<[^\n]*EasyTex table/.test(after) || /^\s*%[^\n]*EasyTex table:[^\n]*<<</.test(after);
  return beforeHit && afterHit;
}

/* ========================================================================== */
/* Anchor resolution                                                          */
/* ========================================================================== */

function resolveAnchorLabel(model: PaperDocumentModel, anchor: LayoutAnchorRef | undefined): string | undefined {
  if (!anchor) return undefined;
  if (anchor.kind === 'section') {
    const section = (model.sections ?? []).find((item) => item.id === anchor.id);
    if (section) return section.title || section.id;
  } else if (anchor.kind === 'paragraph') {
    const paragraph = (model.paragraphs ?? []).find((item) => item.id === anchor.id);
    if (paragraph) return shorten(paragraph.preview || paragraph.id, 56);
  }
  return undefined;
}

function resolveAnchor(model: PaperDocumentModel, anchor: LayoutAnchorRef, anchorFile: string): { resolved?: ResolvedAnchor; error?: string } {
  if (anchor.kind !== 'section' && anchor.kind !== 'paragraph') {
    return { error: 'Unsupported anchor kind "' + String(anchor.kind) + '"; use "section" or "paragraph".' };
  }
  if (anchor.kind === 'section') {
    const section = (model.sections ?? []).find((item) => item.id === anchor.id);
    if (!section) return { error: 'Anchor section "' + anchor.id + '" was not found in the paper model; re-parse before moving the float.' };
    if (normPath(section.file) !== anchorFile) {
      return { error: 'Anchor section "' + anchor.id + '" belongs to ' + section.file + ', not ' + anchorFile + '; re-parse before moving the float.' };
    }
    const titleLineMin = Math.min(section.range.startLine, section.titleRange.startLine);
    const titleLineMax = Math.max(section.range.endLine, section.titleRange.endLine);
    if (anchor.line < titleLineMin || anchor.line > titleLineMax) {
      return { error: 'Anchor section "' + anchor.id + '" line ' + anchor.line + ' does not match parsed line ' + section.range.startLine + '; re-parse before moving the float.' };
    }
    return { resolved: { range: section.range, section, label: section.title || section.id } };
  }
  const paragraph = (model.paragraphs ?? []).find((item) => item.id === anchor.id);
  if (!paragraph) return { error: 'Anchor paragraph "' + anchor.id + '" was not found in the paper model; re-parse before moving the float.' };
  if (normPath(paragraph.file) !== anchorFile) {
    return { error: 'Anchor paragraph "' + anchor.id + '" belongs to ' + paragraph.file + ', not ' + anchorFile + '; re-parse before moving the float.' };
  }
  if (anchor.line !== paragraph.range.startLine) {
    return { error: 'Anchor paragraph "' + anchor.id + '" line ' + anchor.line + ' does not match parsed line ' + paragraph.range.startLine + '; re-parse before moving the float.' };
  }
  return { resolved: { range: paragraph.range, paragraph, label: shorten(paragraph.preview || paragraph.id, 56) } };
}

/* ========================================================================== */
/* Patch builder                                                              */
/* ========================================================================== */

function noPatchResult(
  violations: string[],
  warnings: string[],
  intentSummary: LayoutIntentSummary,
): BuildLayoutPatchesResult {
  const summary = violations.length > 0
    ? 'No patches: ' + violations.join(' ')
    : 'No changes: source already matches the requested layout.';
  return { patches: [], summary, intentSummary, violations, warnings, noop: true };
}

/**
 * Build minimal local source patches for a layout intent.
 *
 * Returns `patches: []` with `violations` non-empty whenever the intent cannot
 * be fulfilled losslessly (template restriction, stale model/anchor, anchor
 * inside the float, multiple \includegraphics, missing caption, invalid
 * expression, ...). `noop` is true exactly when no patches are returned.
 */
export function buildLayoutPatches(input: BuildLayoutPatchesInput): BuildLayoutPatchesResult {
  const model = input?.model;
  const files = Array.isArray(input?.files) ? input.files : [];
  const objectId = typeof input?.objectId === 'string' ? input.objectId : '';
  const intent = (input?.intent ?? ({} as LayoutIntent));
  const violations: string[] = [];
  const warnings: string[] = [];

  const object = (model?.objects ?? []).find((item) => item.id === objectId) ?? null;
  if (!model || !object) {
    const intentSummary = fallbackIntentSummary(intent, objectId);
    return {
      patches: [],
      summary: 'No patches: the selected object was not found in the paper model.',
      intentSummary,
      violations: ['Unknown object id "' + objectId + '"; re-parse the paper model before planning layout edits.'],
      warnings,
      noop: true,
    };
  }

  const anchorLabelLookup = (anchor: LayoutAnchorRef): string | undefined => resolveAnchorLabel(model, anchor);
  const intentSummary = summarizeIntent(intent, object, anchorLabelLookup);
  const fileMap = new Map<string, string>();
  for (const file of files) {
    const path = normPath(file?.path);
    if (path) fileMap.set(path, typeof file.content === 'string' ? file.content : '');
  }

  // Identity and freshness checks.
  if (intent.projectId && model.projectId && intent.projectId !== model.projectId) {
    violations.push('Layout intent belongs to project "' + intent.projectId + '" but the paper model is for project "' + model.projectId + '".');
  }
  if (intent.objectId && intent.objectId !== objectId) {
    violations.push('Layout intent targets object "' + intent.objectId + '" but patches were requested for "' + objectId + '".');
  }
  if (intent.objectType && intent.objectType !== object.type) {
    violations.push('Layout intent says object type "' + intent.objectType + '" but object "' + objectId + '" is a ' + object.type + '.');
  }
  if (intent.baseFingerprint && model.fingerprint && intent.baseFingerprint !== model.fingerprint) {
    violations.push('Stale layout intent: baseFingerprint "' + intent.baseFingerprint + '" does not match the paper model fingerprint "' + model.fingerprint + '"; re-parse before planning.');
  }

  const templateViolations = validateIntentAgainstTemplate(intent, object, model.template ?? createDefaultTemplateProfile());
  violations.push(...templateViolations);

  const objectSource = fileMap.get(normPath(object.file));
  if (objectSource === undefined) {
    violations.push('Source file "' + object.file + '" for object "' + objectId + '" is missing from the supplied project files.');
    return noPatchResult(violations, warnings, intentSummary);
  }
  if (!sourceRangeMatches(objectSource, object.range, object.raw)) {
    violations.push('Stale paper model: object "' + objectId + '" no longer matches ' + object.file + '; re-parse before planning.');
    return noPatchResult(violations, warnings, intentSummary);
  }

  const objStart = object.range.start;
  const objEnd = object.range.end;
  const raw = object.raw;
  const beginPrefix = '\\begin{' + object.envName + '}';
  const endSuffix = '\\end{' + object.envName + '}';
  const envStructureOk = raw.startsWith(beginPrefix) && raw.endsWith(endSuffix);
  if (!envStructureOk) {
    violations.push('Unable to locate the \\begin{' + object.envName + '}/\\end{' + object.envName + '} markers at the object range; re-parse the paper model.');
  }
  const beginNameStartRel = '\\begin{'.length;
  const beginNameEndRel = beginNameStartRel + object.envName.length;
  const endNameStartRel = raw.length - endSuffix.length + '\\end{'.length;
  const endNameEndRel = endNameStartRel + object.envName.length;
  const placementRangeRel = object.placementRange ? { start: object.placementRange.start - objStart, end: object.placementRange.end - objStart } : null;
  if (object.placementRaw !== null) {
    if (!placementRangeRel || !object.placementRange || !sourceRangeMatches(objectSource, object.placementRange, object.placementRaw)) {
      violations.push('Stale paper model: placement range for "' + objectId + '" does not match ' + object.file + '; re-parse before planning.');
    }
  }
  // Offset of the end of the \begin{env}[placement] header (after the closing brace).
  const headerEndRel = placementRangeRel ? Math.max(beginNameEndRel + 1, placementRangeRel.end) : beginNameEndRel + 1;

  const target = intent.target ?? { kind: 'keep' as const };
  const effectiveLayout: 'single' | 'double' = intent.layout === 'single' || intent.layout === 'double' ? intent.layout : object.columns;
  if (target.column && target.column !== 'auto' && target.column !== effectiveLayout) {
    warnings.push(
      'target.column "' + target.column + '" is informational and does not change the float environment; set layout to "' + target.column + '" to request that column layout.',
    );
  }
  if (target.kind === 'keep' && target.anchor) {
    warnings.push('target.anchor is ignored when target.kind is "keep".');
  }
  if (typeof target.page === 'number' && target.kind !== 'page-top' && target.kind !== 'page-bottom') {
    warnings.push('target.page is ignored for target kind "' + String(target.kind) + '".');
  }
  const isMoveKind = target.kind === 'page-top' || target.kind === 'page-bottom' || target.kind === 'paragraph' || target.kind === 'section';
  if (target.kind !== 'keep' && !isMoveKind) {
    violations.push('Unsupported layout target kind "' + String(target.kind) + '"; use keep, page-top, page-bottom, paragraph or section.');
  }
  // A page-top/page-bottom drop on a page without mapped anchors cannot move
  // the float in source, but it can still express the placement request
  // (e.g. [t]/[b]). LaTeX may move the float elsewhere; validation reports the
  // real resulting page/zone. Anchor-based drags still move the source.
  const anchorlessEdge = (target.kind === 'page-top' || target.kind === 'page-bottom') && !target.anchor;
  let placementIntent: string | null | undefined = intent.placement;
  if (anchorlessEdge) {
    const edgeToken = target.kind === 'page-top' ? 't' : 'b';
    const requested = placementIntent === null || placementIntent === undefined ? '' : String(placementIntent).trim();
    placementIntent = requested || edgeToken;
    warnings.push(
      'No source anchor was supplied for the "' + target.kind + '" target: only the placement option is requested (' + placementIntent + '); LaTeX may keep the float on another page. Drag onto a section/paragraph anchor to move it in the source.',
    );
  }

  const localEdits: LocalEdit[] = [];
  const addEdit = (relStart: number, relEnd: number, newText: string, reason: string): void => {
    if (relStart < 0 || relEnd > raw.length || relStart > relEnd) {
      violations.push('Internal range error while planning "' + reason + '"; no patches were generated.');
      return;
    }
    localEdits.push({ relStart, relEnd, newText, reason });
  };

  // 1. Environment name (columns): figure/table <-> figure*/table*.
  let targetEnvName: FloatEnvName = object.envName;
  if (intent.layout === 'single') targetEnvName = object.type;
  else if (intent.layout === 'double') targetEnvName = (object.type + '*') as FloatEnvName;
  else if (intent.layout !== 'preserve' && intent.layout !== undefined) {
    violations.push('Unsupported layout value "' + String(intent.layout) + '"; use "preserve", "single" or "double".');
  }
  if (targetEnvName !== object.envName && envStructureOk) {
    addEdit(beginNameStartRel, beginNameEndRel, targetEnvName, 'Change \\begin{' + object.envName + '} to \\begin{' + targetEnvName + '}');
    addEdit(endNameStartRel, endNameEndRel, targetEnvName, 'Change \\end{' + object.envName + '} to \\end{' + targetEnvName + '}');
  }

  // 2. Placement optional argument.
  let placementPlan: { kind: 'none' } | { kind: 'remove' } | { kind: 'replace'; text: string } | { kind: 'insert'; text: string } = { kind: 'none' };
  if (placementIntent !== null && placementIntent !== undefined) {
    const norm = normalizePlacementTokens(placementIntent);
    if (norm.ok) {
      const current = normalizePlacementForCompare(object.placement);
      if (norm.placement !== current) {
        if (norm.placement === '') {
          if (object.placementRaw !== null && placementRangeRel) {
            placementPlan = { kind: 'remove' };
          }
        } else if (object.placementRaw !== null && placementRangeRel) {
          placementPlan = { kind: 'replace', text: '[' + norm.placement + ']' };
        } else if (object.placementRaw === null && !object.placementRange) {
          placementPlan = { kind: 'insert', text: '[' + norm.placement + ']' };
        } else {
          violations.push('Stale paper model: placement information for "' + objectId + '" is inconsistent; re-parse before planning.');
        }
      }
    }
  }

  // 3. Centering.
  let centeringPlan: { kind: 'none' } | { kind: 'add'; text: string } | { kind: 'remove'; relStart: number; relEnd: number } = { kind: 'none' };
  if (intent.centering !== null && intent.centering !== undefined && intent.centering !== object.centering) {
    if (intent.centering) {
      const eol = detectLineEnding(objectSource, objStart + headerEndRel);
      centeringPlan = { kind: 'add', text: eol ? eol + '\\centering' : '\n\\centering\n' };
    } else {
      const cRange = object.centeringRange;
      if (!cRange || !sourceRangeMatches(objectSource, cRange, '\\centering') || cRange.start < objStart || cRange.end > objEnd) {
        violations.push('Stale paper model: \\centering range for "' + objectId + '" does not match ' + object.file + '; re-parse before planning.');
      } else {
        const removal = centeringRemovalRange(objectSource, cRange.start, cRange.end);
        if (removal.start < objStart || removal.end > objEnd) {
          violations.push('Cannot remove \\centering for "' + objectId + '": the command shares a line with content outside the float; edit in source.');
        } else {
          centeringPlan = { kind: 'remove', relStart: removal.start - objStart, relEnd: removal.end - objStart };
        }
      }
    }
  }

  // 4. Figure width (\includegraphics options).
  const widthText = intent.widthExpression === null || intent.widthExpression === undefined ? null : intent.widthExpression.trim();
  if (widthText !== null) {
    if (object.type !== 'figure') {
      violations.push('Width edits are only supported for figures; tables have no figure width to change (edit table width in source).');
    } else if (!object.image) {
      violations.push('Figure has no \\includegraphics; edit the width in source.');
    } else if (!object.capabilities.includes('width')) {
      violations.push('multiple includegraphics: edit in source');
    } else {
      const expressionError = validateWidthExpression(widthText);
      if (expressionError) {
        violations.push(expressionError);
      } else {
        const currentValue = object.widthExpression ? object.widthExpression.value.trim() : null;
        if (currentValue !== widthText) {
          const image = object.image;
          const imageOk = image.range.file === object.file && image.range.start >= objStart && image.range.end <= objEnd && sourceRangeMatches(objectSource, image.range, image.raw);
          if (!imageOk) {
            violations.push('Stale paper model: \\includegraphics range for "' + objectId + '" does not match ' + object.file + '; re-parse before planning.');
          } else if (object.widthExpression) {
            const widthRange = object.widthExpression;
            const widthOk = widthRange.range.file === object.file && widthRange.range.start >= objStart && widthRange.range.end <= objEnd && sourceRangeMatches(objectSource, widthRange.range, widthRange.raw);
            if (widthOk) {
              addEdit(widthRange.range.start - objStart, widthRange.range.end - objStart, 'width=' + widthText, 'Set figure width to ' + widthText + ' (was ' + widthRange.value + ')');
            } else {
              violations.push('Stale paper model: width range for "' + objectId + '" does not match ' + object.file + '; re-parse before planning.');
            }
          } else {
            let commandLength = 0;
            if (image.raw.startsWith('\\includegraphics*')) commandLength = '\\includegraphics*'.length;
            else if (image.raw.startsWith('\\includegraphics')) commandLength = '\\includegraphics'.length;
            if (commandLength === 0) {
              violations.push('Stale paper model: \\includegraphics command for "' + objectId + '" is not recognized; re-parse before planning.');
            } else if (image.options !== undefined) {
              const bracketIndex = image.raw.indexOf('[', commandLength);
              if (bracketIndex === -1 || image.raw.slice(bracketIndex + 1, bracketIndex + 1 + image.options.length) !== image.options) {
                violations.push('Stale paper model: \\includegraphics options for "' + objectId + '" do not match the source; re-parse before planning.');
              } else {
                const insertRel = image.range.start - objStart + bracketIndex + 1;
                const hasExisting = image.options.trim() !== '';
                addEdit(insertRel, insertRel, hasExisting ? 'width=' + widthText + ', ' : 'width=' + widthText, 'Add width=' + widthText + ' to \\includegraphics options');
              }
            } else {
              const insertRel = image.range.start - objStart + commandLength;
              addEdit(insertRel, insertRel, '[width=' + widthText + ']', 'Add [width=' + widthText + '] option to \\includegraphics');
            }
          }
        }
      }
    }
  }

  // 5. Caption (required braced argument; optional short caption is preserved).
  const captionText = intent.caption === null || intent.caption === undefined ? null : intent.caption;
  if (captionText !== null) {
    const caption = object.caption;
    if (!caption) {
      violations.push('Cannot change caption: no \\caption command was found in this float; add or edit it in source.');
    } else if (caption.range.file !== object.file || caption.range.start < objStart || caption.range.end > objEnd || !sourceRangeMatches(objectSource, caption.range, caption.raw)) {
      violations.push('Stale paper model: caption range for "' + objectId + '" does not match ' + object.file + '; re-parse before planning.');
    } else if (captionText !== caption.text) {
      const captionError = validateCaptionText(captionText);
      if (captionError) {
        violations.push(captionError);
      } else {
        const content = locateCaptionContent(caption.raw);
        if (!content || caption.raw.slice(content.start, content.end) !== caption.text) {
          violations.push('Stale paper model: caption argument for "' + objectId + '" does not match the source; re-parse before planning.');
        } else {
          const relStart = caption.range.start - objStart + content.start;
          const relEnd = caption.range.start - objStart + content.end;
          addEdit(relStart, relEnd, captionText, captionText === '' ? 'Clear caption text (keep empty \\caption{})' : 'Update caption text');
        }
      }
    }
  }

  // 6. Commit placement/centering header edits (merge insertions at the same offset).
  if (placementPlan.kind === 'insert') {
    if (centeringPlan.kind === 'add') {
      addEdit(headerEndRel, headerEndRel, placementPlan.text + centeringPlan.text, 'Add placement ' + placementPlan.text + ' and \\centering');
      placementPlan = { kind: 'none' };
      centeringPlan = { kind: 'none' };
    } else {
      addEdit(headerEndRel, headerEndRel, placementPlan.text, 'Add placement ' + placementPlan.text);
      placementPlan = { kind: 'none' };
    }
  }
  if (placementPlan.kind === 'replace' && placementRangeRel) {
    addEdit(placementRangeRel.start, placementRangeRel.end, placementPlan.text, 'Set placement ' + placementPlan.text + ' (was ' + (object.placementRaw ?? '') + ')');
  } else if (placementPlan.kind === 'remove' && placementRangeRel) {
    addEdit(placementRangeRel.start, placementRangeRel.end, '', 'Remove placement argument ' + (object.placementRaw ?? ''));
  }
  if (centeringPlan.kind === 'add') {
    addEdit(headerEndRel, headerEndRel, centeringPlan.text, 'Add \\centering');
  } else if (centeringPlan.kind === 'remove') {
    addEdit(centeringPlan.relStart, centeringPlan.relEnd, '', 'Remove \\centering');
  }

  // 7. Move plan (anchor resolution + insertion offset).
  let movePlan: { anchorFile: string; anchorOffset: number; anchorSource: string } | null = null;
  if (isMoveKind) {
    const anchor = target.anchor;
    if (!anchor) {
      if (!anchorlessEdge) {
        violations.push('A "' + target.kind + '" target requires target.anchor (a paragraph or section anchor from the current paper model).');
      }
    } else {
      let compatible = true;
      if (anchor.kind !== 'section' && anchor.kind !== 'paragraph') {
        violations.push('Unsupported anchor kind "' + String(anchor.kind) + '"; use "section" or "paragraph".');
        compatible = false;
      }
      if (target.kind === 'paragraph' && anchor.kind !== 'paragraph') {
        violations.push('A paragraph target requires a paragraph anchor; got section "' + anchor.id + '".');
        compatible = false;
      }
      if (target.kind === 'section' && anchor.kind !== 'section') {
        violations.push('A section target requires a section anchor; got paragraph "' + anchor.id + '".');
        compatible = false;
      }
      if (anchor.position !== 'before' && anchor.position !== 'after') {
        violations.push('Anchor "' + anchor.id + '" has an invalid position "' + String(anchor.position) + '"; use "before" or "after".');
        compatible = false;
      }
      if (compatible) {
        const anchorFile = normPath(anchor.file);
        const anchorSource = fileMap.get(anchorFile);
        const resolution = resolveAnchor(model, anchor, anchorFile);
        if (resolution.error) {
          violations.push(resolution.error);
        } else if (anchorSource === undefined) {
          violations.push('Source file "' + anchorFile + '" for anchor "' + anchor.id + '" is missing from the supplied project files.');
        } else if (resolution.resolved) {
            const resolved = resolution.resolved;
            const anchorRange = resolved.range;
            let sourceOk = anchorRange.file === anchorFile && anchorRange.start >= 0 && anchorRange.end <= anchorSource.length && anchorRange.start < anchorRange.end;
            if (sourceOk) {
              if (anchor.kind === 'section') {
                const anchorSlice = anchorSource.slice(anchorRange.start, anchorRange.end);
                sourceOk = /^\\(?:sub){0,2}section\*?(?:\[[^\]]*\])?\s*\{/.test(anchorSlice) && anchorSlice.trimEnd().endsWith('}');
              } else {
                sourceOk = lineAtOffset(anchorSource, anchorRange.start) === anchorRange.startLine && anchorSource.slice(anchorRange.start, anchorRange.end).trim() !== '';
              }
            }
            if (!sourceOk) {
              violations.push('Stale anchor "' + anchor.id + '": it no longer matches ' + anchorFile + '; re-parse the paper model before moving the float.');
            } else {
              let insertionOffset = anchor.position === 'before' ? anchorRange.start : anchorRange.end;
              if (anchor.kind === 'paragraph' && anchor.position === 'before') {
                insertionOffset = skipLeadingLabels(anchorSource, insertionOffset, anchorRange.end);
              }
              if (anchor.kind === 'section' && anchor.position === 'after' && resolved.section) {
                insertionOffset = includeAttachedSectionLabels(model, anchorSource, resolved.section, insertionOffset);
              }
              if (anchorFile === normPath(object.file) && insertionOffset > objStart && insertionOffset < objEnd) {
                violations.push('Anchor offset falls inside the selected float "' + objectId + '"; choose a target outside the object.');
              } else {
                movePlan = { anchorFile, anchorOffset: insertionOffset, anchorSource };
              }
            }
        }
      }
    }
  }

  // 8. Validate local edits and compute the (possibly edited) raw env text.
  const sortedEdits = [...localEdits].sort((a, b) => a.relStart - b.relStart || a.relEnd - b.relEnd);
  for (let i = 1; i < sortedEdits.length; i++) {
    if (sortedEdits[i - 1].relEnd > sortedEdits[i].relStart) {
      violations.push('Internal error: overlapping local edits were planned for "' + objectId + '"; no patches were generated.');
      break;
    }
  }
  const applyEditsToRaw = (source: string, edits: LocalEdit[]): string => {
    let out = source;
    const descending = [...edits].sort((a, b) => b.relStart - a.relStart || b.relEnd - a.relEnd);
    for (const edit of descending) {
      out = out.slice(0, edit.relStart) + edit.newText + out.slice(edit.relEnd);
    }
    return out;
  };
  const modifiedEnv = applyEditsToRaw(raw, sortedEdits);

  if (violations.length > 0) return noPatchResult(violations, warnings, intentSummary);

  // 9. Emit patches: minimal local edits, or delete+insert for moves.
  const patches: SourcePatch[] = [];
  const objectLabel = object.label?.name ?? object.id;
  const targetPhrase = intentSummary.targetLabel;
  if (movePlan) {
    const anchorFile = movePlan.anchorFile;
    const anchorOffset = movePlan.anchorOffset;
    const anchorSource = movePlan.anchorSource;
    const sameFile = anchorFile === normPath(object.file);
    const deleteEnd = trailingDeleteEnd(objectSource, objEnd);
    if (sameFile && (anchorOffset === objStart || anchorOffset === objEnd)) {
      let newText: string;
      if (anchorOffset === objStart) {
        newText = modifiedEnv + objectSource.slice(objEnd, deleteEnd);
      } else {
        const rest = objectSource.slice(deleteEnd);
        newText = modifiedEnv + (rest === '' ? '' : '\n\n');
      }
      patches.push({
        file: object.file,
        start: objStart,
        end: deleteEnd,
        originalText: objectSource.slice(objStart, deleteEnd),
        newText,
        reason: 'Move ' + objectLabel + ' ' + targetPhrase + ' (reposition ' + object.envName + ' in place)',
        objectId,
      });
    } else {
      let deletionEnd = deleteEnd;
      if (sameFile && anchorOffset > objEnd && anchorOffset < deletionEnd) deletionEnd = anchorOffset;
      if (sameFile && anchorOffset >= objStart && anchorOffset < deletionEnd) {
        // Defensive: never delete through the insertion point.
        return noPatchResult(['Anchor offset for "' + objectId + '" collides with the removed float range; choose another target.'], warnings, intentSummary);
      }
      const inserted = prefixBefore(anchorSource, anchorOffset) + modifiedEnv + suffixAfter(anchorSource, anchorOffset);
      patches.push({
        file: object.file,
        start: objStart,
        end: deletionEnd,
        originalText: objectSource.slice(objStart, deletionEnd),
        newText: '',
        reason: 'Move ' + objectLabel + ': remove original ' + object.envName + ' environment',
        objectId,
      });
      patches.push({
        file: anchorFile,
        start: anchorOffset,
        end: anchorOffset,
        originalText: '',
        newText: inserted,
        reason: 'Move ' + objectLabel + ' ' + targetPhrase + ': insert ' + object.envName + ' environment',
        objectId,
      });
    }
    if (isInsideSmartTableMarkers(objectSource, objStart, objEnd)) {
      warnings.push('The selected float sits between EasyTex Smart Table markers; marker comments are never modified and stay in place when the float moves.');
    }
  } else {
    for (const edit of sortedEdits) {
      patches.push({
        file: object.file,
        start: objStart + edit.relStart,
        end: objStart + edit.relEnd,
        originalText: raw.slice(edit.relStart, edit.relEnd),
        newText: edit.newText,
        reason: edit.reason,
        objectId,
      });
    }
  }

  // 10. Deterministic order + final verification (originalText, bounds, overlap).
  const fileOrder = new Map<string, number>();
  (model.files ?? []).forEach((file, index) => {
    const path = normPath(file.path);
    if (path && !fileOrder.has(path)) fileOrder.set(path, index);
  });
  patches.sort((a, b) => {
    const orderA = fileOrder.has(a.file) ? fileOrder.get(a.file)! : Number.MAX_SAFE_INTEGER;
    const orderB = fileOrder.has(b.file) ? fileOrder.get(b.file)! : Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) return orderA - orderB;
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    if (a.start !== b.start) return a.start - b.start;
    if (a.end !== b.end) return a.end - b.end;
    return 0;
  });
  const verificationErrors: string[] = [];
  for (const patch of patches) {
    const source = fileMap.get(normPath(patch.file));
    if (source === undefined || patch.start < 0 || patch.end > source.length || patch.start > patch.end || source.slice(patch.start, patch.end) !== patch.originalText) {
      verificationErrors.push('Internal patch verification failed for ' + patch.file + ' [' + patch.start + ',' + patch.end + ').');
      break;
    }
  }
  if (verificationErrors.length === 0) {
    const byFile = new Map<string, SourcePatch[]>();
    for (const patch of patches) {
      const list = byFile.get(patch.file) ?? [];
      list.push(patch);
      byFile.set(patch.file, list);
    }
    for (const [file, list] of byFile) {
      for (let i = 1; i < list.length; i++) {
        if (list[i - 1].end > list[i].start) {
          verificationErrors.push('Internal patch overlap detected in ' + file + '; no patches were generated.');
          break;
        }
      }
      if (verificationErrors.length > 0) break;
    }
  }
  if (verificationErrors.length > 0) return noPatchResult(verificationErrors, warnings, intentSummary);

  const noop = patches.length === 0;
  let summary: string;
  if (noop) {
    summary = 'No changes: source already matches the requested layout.';
  } else if (intentSummary.detail && !intentSummary.detail.startsWith('No effective')) {
    summary = intentSummary.title + ' — ' + intentSummary.detail;
  } else {
    summary = intentSummary.title;
  }
  return { patches, summary, intentSummary, violations, warnings, noop };
}
