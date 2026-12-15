/**
 * EasyTex V0.3 — layout intent draft helpers.
 *
 * Pure browser-safe logic that turns editable inspector fields (and PDF drag
 * drops) into a `LayoutIntent` and human-readable summaries. The actual
 * source patch planning / template validation lives in shared/layoutPatches.ts.
 */
import type {
  Confidence,
  DocumentObjectMap,
  LayoutIntent,
  LayoutIntentSummary,
  LayoutTargetKind,
  MappedAnchor,
  MappedFloatGeometry,
  ParsedFloatObject,
  TemplateProfile,
} from '@shared/visualContracts';
import type { VisualTranslate } from './files';

export type DraftField = 'caption' | 'width' | 'layout' | 'placement' | 'centering' | 'target';

export interface LayoutDraft {
  /** Canonical POM object id (the object id used for patches and selection). */
  objectId: string;
  objectType: 'figure' | 'table';
  target: LayoutIntent['target'];
  /** Desired column layout; 'preserve' keeps the current environment. */
  layout: 'preserve' | 'single' | 'double';
  /** null = preserve, '' = remove optional argument, otherwise placement token list. */
  placement: string | null;
  /** Desired width expression; null = preserve. Ignored for tables. */
  widthExpression: string | null;
  /** Desired raw LaTeX caption; null = preserve. */
  caption: string | null;
  /** Desired centering flag; null = preserve. */
  centering: boolean | null;
  /** Human reason used for the trial/apply transaction. */
  reason: string;
  reasonKind: 'properties' | 'drop';
}

/** Values currently present in the source/PDF for the selected object. */
export interface ObjectCurrentValues {
  mapped: MappedFloatGeometry;
  pom: ParsedFloatObject | null;
  objectId: string;
  label: string;
  captionPlain: string;
  currentCaption: string;
  currentWidthExpression: string;
  currentLayout: 'single' | 'double';
  currentPlacement: string;
  currentCentering: boolean;
  sourceFile: string;
  sourceLine: number;
}

export interface WidthPreset {
  id: string;
  expression: string;
}

export const WIDTH_PRESETS: WidthPreset[] = [
  { id: '42', expression: '0.42\\linewidth' },
  { id: '62', expression: '0.62\\linewidth' },
  { id: '80', expression: '0.8\\linewidth' },
  { id: 'line', expression: '\\linewidth' },
  { id: 'text', expression: '\\textwidth' },
];

/** Make an arbitrary object id safe for data-testid / DOM attributes. */
export function safeTestId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'object';
}

/** Best-effort plain-text preview of raw LaTeX (no parser import in the browser bundle). */
export function plainLatexPreview(raw: string): string {
  return raw
    .replace(/\\(?:cite|ref|eqref|autoref|cref|Cref|url|href)\{([^}]*)\}/g, '$1')
    .replace(/\\\\(?:textbf|textit|emph|texttt|textrm|textsc|mathrm|mathbf|mathit)\{([^{}]*)\}/g, '$1')
    .replace(/\\(?:label|vspace|hspace|noindent|centering)\b(?:\{[^{}]*\})?/g, '')
    .replace(/\\\$/g, '$')
    .replace(/\$[^$]*\$/g, '⟨math⟩')
    .replace(/\\[a-zA-Z@]+\*?(?:\[[^\]]*\])?/g, '')
    .replace(/[{}]/g, '')
    .replace(/~/g, ' ')
    .replace(/\\s+/g, ' ')
    .trim();
}

/** Strip a surrounding optional argument bracket pair from a placement value. */
export function normalizePlacement(raw: string | null | undefined): string {
  if (!raw) return '';
  let text = raw.trim();
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1).trim();
  return text;
}

export function findMappedObject(map: DocumentObjectMap | null, objectId: string | null): MappedFloatGeometry | null {
  if (!map || !objectId) return null;
  return map.objects.find((item) => item.objectId === objectId) ?? null;
}

/** Resolve the POM float for a mapped object (id first, then label/source range fallbacks). */
export function resolvePomObject(map: DocumentObjectMap | null, mapped: MappedFloatGeometry | null): ParsedFloatObject | null {
  if (!map || !mapped) return null;
  const floats = map.model?.objects ?? [];
  const byId = floats.find((item) => item.id === mapped.objectId);
  if (byId) return byId;
  if (mapped.label) {
    const byLabel = floats.find((item) => item.label?.name === mapped.label);
    if (byLabel) return byLabel;
  }
  const byRange = floats.find(
    (item) =>
      item.file === mapped.sourceFile &&
      Math.max(item.range.start, mapped.sourceRange.start) <= Math.min(item.range.end, mapped.sourceRange.end),
  );
  return byRange ?? null;
}

export function getObjectCurrentValues(map: DocumentObjectMap, mapped: MappedFloatGeometry): ObjectCurrentValues {
  const pom = resolvePomObject(map, mapped);
  const envName = pom?.envName ?? mapped.envName ?? '';
  const currentLayout: 'single' | 'double' =
    pom?.columns ?? mapped.sourceColumns ?? (envName.endsWith('*') ? 'double' : 'single');
  const currentPlacement = normalizePlacement(
    pom?.placementRaw ?? mapped.placementRaw ?? pom?.placement ?? mapped.placement ?? '',
  );
  const currentCaption = pom?.caption?.text ?? mapped.captionRaw ?? '';
  const rawWidthExpression =
    pom?.widthExpression?.value ?? pom?.widthExpression?.raw ?? mapped.widthExpression ?? '';
  const currentWidthExpression = rawWidthExpression.replace(/^width\s*=\s*/i, '').trim();
  const currentCentering = pom ? pom.centering : mapped.centering;
  const label = pom?.label?.name ?? mapped.label ?? '';
  const captionPlain = pom?.caption?.plain ?? mapped.captionText ?? '';
  return {
    mapped,
    pom,
    objectId: pom?.id ?? mapped.objectId,
    label,
    captionPlain,
    currentCaption,
    currentWidthExpression,
    currentLayout,
    currentPlacement,
    currentCentering,
    sourceFile: mapped.sourceFile,
    sourceLine: mapped.sourceRange.startLine,
  };
}

export function createDraftForObject(current: ObjectCurrentValues): LayoutDraft {
  return {
    objectId: current.objectId,
    objectType: current.mapped.type,
    target: { kind: 'keep' },
    layout: 'preserve',
    placement: null,
    widthExpression: null,
    caption: null,
    centering: null,
    reason: '',
    reasonKind: 'properties',
  };
}

export function isLowConfidence(mapped: MappedFloatGeometry | null | undefined): boolean {
  if (!mapped) return false;
  return !mapped.mapped || mapped.ambiguous || mapped.confidence === 'low';
}

export type ManualWarningKind = 'unmapped' | 'ambiguous' | 'low';
export function manualWarningKind(mapped: MappedFloatGeometry | null | undefined): ManualWarningKind | null {
  if (!mapped) return null;
  if (!mapped.mapped) return 'unmapped';
  if (mapped.ambiguous) return 'ambiguous';
  if (mapped.confidence === 'low') return 'low';
  return null;
}

/* ----------------------------- Capability checks ----------------------------- */

export function canEditCaption(current: ObjectCurrentValues): boolean {
  const caps = current.pom?.capabilities;
  if (!caps || caps.length === 0) return true;
  return caps.includes('caption') || Boolean(current.pom?.caption);
}

export function canEditCentering(current: ObjectCurrentValues, template: TemplateProfile): boolean {
  if (!template.allowCenteringChange) return false;
  const caps = current.pom?.capabilities;
  if (!caps || caps.length === 0) return true;
  return caps.includes('centering') || caps.includes('move');
}

export function canEditPlacement(current: ObjectCurrentValues, template: TemplateProfile): boolean {
  if (!template.allowPlacementChange) return false;
  const caps = current.pom?.capabilities;
  if (!caps || caps.length === 0) return true;
  return caps.includes('placement') || caps.includes('move');
}

export function canEditLayout(current: ObjectCurrentValues): boolean {
  const caps = current.pom?.capabilities;
  if (!caps || caps.length === 0) return true;
  return caps.includes('columns') || caps.includes('move');
}

export interface WidthCapability {
  editable: boolean;
  reasonKey?: 'visual.inspector.widthDisabledTable' | 'visual.inspector.widthDisabledTemplate' | 'visual.inspector.widthDisabledComplex' | 'visual.inspector.widthDisabledMulti';
}

export function getWidthCapability(current: ObjectCurrentValues, template: TemplateProfile): WidthCapability {
  if (current.mapped.type !== 'figure' || current.objectId === '' || current.pom?.type === 'table') {
    return { editable: false, reasonKey: 'visual.inspector.widthDisabledTable' };
  }
  if (!template.allowWidthChange) return { editable: false, reasonKey: 'visual.inspector.widthDisabledTemplate' };
  const caps = current.pom?.capabilities;
  if (caps && caps.length > 0 && !caps.includes('width')) {
    return { editable: false, reasonKey: 'visual.inspector.widthDisabledComplex' };
  }
  const raw = current.pom?.raw ?? '';
  const includeCount = (raw.match(/\\includegraphics\b/g) ?? []).length;
  if (includeCount > 1) return { editable: false, reasonKey: 'visual.inspector.widthDisabledMulti' };
  if (!current.pom?.image && !current.mapped.imagePath) {
    return { editable: false, reasonKey: 'visual.inspector.widthDisabledComplex' };
  }
  return { editable: true };
}

export interface PlacementOption {
  value: string;
  token: string;
}

/**
 * Placement selector options: preserve, optional remove, template-allowed tokens
 * and the current value (even when the template would not allow changing to it).
 */
export function placementOptions(current: ObjectCurrentValues, template: TemplateProfile): PlacementOption[] {
  const tokens: string[] = [];
  for (const token of template.allowedPlacements ?? []) {
    if (token && !tokens.includes(token)) tokens.push(token);
  }
  if (current.currentPlacement) {
    for (const ch of current.currentPlacement) {
      if (ch !== '!' && !tokens.includes(ch)) tokens.push(ch);
    }
  }
  return tokens.map((token) => ({ value: token, token }));
}

export type PlacementSelectValue = '__preserve__' | '__remove__' | string;

export function placementToSelectValue(draft: LayoutDraft, current: ObjectCurrentValues): PlacementSelectValue {
  if (draft.placement === null) return '__preserve__';
  if (draft.placement === '') return '__remove__';
  return draft.placement;
}

export function selectValueToPlacement(value: string, current: ObjectCurrentValues): string | null {
  if (value === '__preserve__') return null;
  if (value === '__remove__') return '';
  return value === current.currentPlacement ? null : value;
}

/* ----------------------------- Draft mutations ----------------------------- */

export function draftWithCaption(draft: LayoutDraft, current: ObjectCurrentValues, value: string): LayoutDraft {
  return { ...draft, caption: value === current.currentCaption ? null : value, reasonKind: 'properties' };
}

export function draftWithWidth(draft: LayoutDraft, current: ObjectCurrentValues, value: string): LayoutDraft {
  const normalized = value.trim();
  return {
    ...draft,
    widthExpression: normalized === current.currentWidthExpression ? null : normalized,
    reasonKind: 'properties',
  };
}

export function draftWithLayout(draft: LayoutDraft, current: ObjectCurrentValues, value: 'single' | 'double'): LayoutDraft {
  return { ...draft, layout: value === current.currentLayout ? 'preserve' : value, reasonKind: 'properties' };
}

export function draftWithCentering(draft: LayoutDraft, current: ObjectCurrentValues, value: boolean): LayoutDraft {
  return { ...draft, centering: value === current.currentCentering ? null : value, reasonKind: 'properties' };
}

export function draftWithPlacement(draft: LayoutDraft, current: ObjectCurrentValues, selectValue: string): LayoutDraft {
  return { ...draft, placement: selectValueToPlacement(selectValue, current), reasonKind: 'properties' };
}

/* ----------------------------- Drop → draft ----------------------------- */

export interface VisualLayoutDropInput {
  objectId: string;
  page: number;
  x: number;
  y: number;
  column: 'single' | 'double';
  target: {
    kind: 'page-top' | 'page-bottom' | 'paragraph' | 'section';
    page: number;
    anchor?: { kind: 'section' | 'paragraph'; id: string; file: string; line: number; position: 'before' | 'after' };
    column: 'auto' | 'single' | 'double';
  };
  zoneLabel: string;
}

/**
 * Build a fresh draft from a PDF drag drop. Property edits are reset (per V0.3
 * contract: a drag expresses a layout intent only): target, column layout and
 * placement are derived from the drop; width/caption/centering stay untouched.
 */
export function draftFromDrop(
  current: ObjectCurrentValues,
  drop: VisualLayoutDropInput,
  template: TemplateProfile,
): LayoutDraft {
  const desiredLayout: 'single' | 'double' = drop.column === 'double' ? 'double' : 'single';
  const layout: 'preserve' | 'single' | 'double' =
    desiredLayout === current.currentLayout ? 'preserve' : desiredLayout;

  let placement: string | null = null;
  if (template.allowPlacementChange) {
    if (drop.target.kind === 'page-top') placement = 't';
    else if (drop.target.kind === 'page-bottom') placement = 'b';
    if (placement !== null && placement === current.currentPlacement) placement = null;
  }

  const target: LayoutIntent['target'] = {
    kind: drop.target.kind as LayoutTargetKind,
    page: drop.target.page ?? drop.page,
    ...(drop.target.anchor
      ? {
          anchor: {
            kind: drop.target.anchor.kind,
            id: drop.target.anchor.id,
            file: drop.target.anchor.file,
            line: drop.target.anchor.line,
            position: drop.target.anchor.position,
          },
        }
      : {}),
    column: drop.target.column,
  };

  return {
    objectId: current.objectId,
    objectType: current.mapped.type,
    target,
    layout,
    placement,
    widthExpression: null,
    caption: null,
    centering: null,
    reason: drop.zoneLabel,
    reasonKind: 'drop',
  };
}

/* ----------------------------- Intent details ----------------------------- */

export function changedDraftFields(draft: LayoutDraft, current: ObjectCurrentValues): DraftField[] {
  const fields: DraftField[] = [];
  if (draft.caption !== null) fields.push('caption');
  if (draft.widthExpression !== null) fields.push('width');
  if (draft.layout !== 'preserve') fields.push('layout');
  if (draft.placement !== null) fields.push('placement');
  if (draft.centering !== null) fields.push('centering');
  if (draft.target.kind !== 'keep') fields.push('target');
  return fields;
}

export const FIELD_LABEL_KEYS: Record<DraftField, string> = {
  caption: 'visual.inspector.fieldCaption',
  width: 'visual.inspector.fieldWidth',
  layout: 'visual.inspector.fieldLayout',
  placement: 'visual.inspector.fieldPlacement',
  centering: 'visual.inspector.fieldCentering',
  target: 'visual.inspector.fieldTarget',
};

export function draftReason(draft: LayoutDraft, current: ObjectCurrentValues, t: VisualTranslate): string {
  if (draft.reasonKind === 'drop' && draft.reason) return draft.reason;
  const fields = changedDraftFields(draft, current);
  if (fields.length === 0) return t('visual.inspector.reasonEmpty');
  return t('visual.inspector.reasonProperties', {
    fields: fields.map((field) => t(FIELD_LABEL_KEYS[field])).join(', '),
  });
}

export function draftToIntent(
  draft: LayoutDraft,
  map: DocumentObjectMap,
  current: ObjectCurrentValues,
  t: VisualTranslate,
): LayoutIntent {
  return {
    projectId: map.projectId,
    objectId: draft.objectId,
    objectType: draft.objectType,
    baseJobId: map.jobId,
    baseFingerprint: map.fingerprint,
    target: draft.target,
    layout: draft.layout,
    placement: draft.placement,
    widthExpression: draft.objectType === 'figure' ? draft.widthExpression : null,
    caption: draft.caption,
    centering: draft.centering,
    reason: draftReason(draft, current, t),
  };
}

function anchorRefLabel(anchor: { kind: 'section' | 'paragraph'; id: string; file: string; line: number; position: 'before' | 'after' }, map: DocumentObjectMap, t: VisualTranslate): string {
  const found: MappedAnchor | undefined = map.anchors?.find((item) => item.id === anchor.id);
  const position = anchor.position === 'before' ? t('visual.inspector.before') : t('visual.inspector.after');
  const kind = anchor.kind === 'section' ? t('visual.inspector.anchorSection') : t('visual.inspector.anchorParagraph');
  const label = found?.title?.trim() || anchor.id || anchor.file + ':' + anchor.line;
  return t('visual.inspector.targetAnchor', { position, kind, label });
}

/** Localized intent summary used by the inspector + trial panel. */
export function describeIntent(
  intent: LayoutIntent,
  current: ObjectCurrentValues,
  map: DocumentObjectMap,
  t: VisualTranslate,
): LayoutIntentSummary {
  const objectName = objectDisplayName(current.mapped, current.pom, t);
  const desiredLayout: 'single' | 'double' = intent.layout === 'preserve' ? current.currentLayout : intent.layout;
  const layoutLabel = desiredLayout === 'double' ? t('visual.inspector.columnDouble') : t('visual.inspector.columnSingle');
  const placement = intent.placement === null
    ? current.currentPlacement || t('visual.inspector.placementNone')
    : intent.placement === ''
      ? t('visual.inspector.placementRemoved')
      : intent.placement;
  const parts: string[] = [];
  parts.push(layoutLabel);
  if (intent.placement !== null) parts.push(t('visual.inspector.detailPlacement', { value: placement }));
  if (intent.widthExpression !== null) parts.push(t('visual.inspector.detailWidth', { value: intent.widthExpression || '—' }));
  if (intent.caption !== null) parts.push(t('visual.inspector.detailCaption'));
  if (intent.centering !== null) {
    parts.push(intent.centering ? t('visual.inspector.detailCenteringOn') : t('visual.inspector.detailCenteringOff'));
  }
  if (intent.target.kind !== 'keep') parts.push(t('visual.inspector.detailTarget'));
  if (parts.length === 0) parts.push(t('visual.inspector.keepCurrent'));

  let targetLabel = t('visual.inspector.targetKeep');
  let anchorLabel: string | undefined;
  if (intent.target.kind === 'page-top') targetLabel = t('visual.inspector.targetPageTop', { page: intent.target.page ?? '—' });
  else if (intent.target.kind === 'page-bottom') targetLabel = t('visual.inspector.targetPageBottom', { page: intent.target.page ?? '—' });
  else if (intent.target.kind === 'paragraph' || intent.target.kind === 'section') {
    if (intent.target.anchor) {
      anchorLabel = anchorRefLabel(intent.target.anchor, map, t);
      targetLabel = anchorLabel;
    } else targetLabel = intent.target.kind === 'section' ? t('visual.inspector.anchorSection') : t('visual.inspector.anchorParagraph');
  }

  return {
    title: objectName,
    detail: parts.join(' · '),
    placement,
    layout: desiredLayout,
    targetLabel,
    anchorLabel,
    widthLabel: intent.widthExpression ?? undefined,
  };
}

export function objectDisplayName(
  mapped: MappedFloatGeometry,
  pom: ParsedFloatObject | null,
  t: VisualTranslate,
): string {
  const typeLabel = mapped.type === 'table' ? t('visual.object.table') : t('visual.object.figure');
  const label = pom?.label?.name ?? mapped.label;
  if (label) return typeLabel + ' · ' + label;
  const caption = (pom?.caption?.plain ?? mapped.captionText ?? '').trim();
  if (caption) return typeLabel + ' · ' + (caption.length > 28 ? caption.slice(0, 27) + '…' : caption);
  return typeLabel + ' · ' + t('visual.object.untitled');
}

export function describeTarget(
  target: LayoutIntent['target'],
  map: DocumentObjectMap,
  t: VisualTranslate,
): string {
  if (target.kind === 'keep') return t('visual.inspector.targetKeep');
  if (target.kind === 'page-top') return t('visual.inspector.targetPageTop', { page: target.page ?? '—' });
  if (target.kind === 'page-bottom') return t('visual.inspector.targetPageBottom', { page: target.page ?? '—' });
  if (target.anchor) return anchorRefLabel(target.anchor, map, t);
  return target.kind === 'section' ? t('visual.inspector.anchorSection') : t('visual.inspector.anchorParagraph');
}

export function confidenceLabel(confidence: Confidence, t: VisualTranslate): string {
  if (confidence === 'high') return t('visual.inspector.confidenceHigh');
  if (confidence === 'medium') return t('visual.inspector.confidenceMedium');
  return t('visual.inspector.confidenceLow');
}

export function columnLabel(column: 'single' | 'double' | 'unknown', t: VisualTranslate): string {
  if (column === 'double') return t('visual.inspector.columnDouble');
  if (column === 'single') return t('visual.inspector.columnSingle');
  return t('visual.inspector.columnUnknown');
}

export function layoutModeLabel(layout: 'single' | 'double', t: VisualTranslate): string {
  return layout === 'double' ? t('visual.inspector.columnDouble') : t('visual.inspector.columnSingle');
}

/** Build the compact template note list shown in the inspector. */
export function templateNotes(template: TemplateProfile, t: VisualTranslate): string[] {
  const notes: string[] = [];
  const allowed = template.allowedPlacements?.length
    ? template.allowedPlacements.join(' ')
    : t('visual.inspector.templateNoPlacements');
  notes.push(t('visual.inspector.templateAllowedPlacements', { list: allowed }));
  const yes = t('visual.inspector.yes');
  const no = t('visual.inspector.no');
  notes.push(
    t('visual.inspector.templateFlags', {
      star: template.allowStar ? yes : no,
      move: template.allowAnchorMove ? yes : no,
      center: template.allowCenteringChange ? yes : no,
      width: template.allowWidthChange ? yes : no,
      table: template.allowTableEdit ? yes : no,
    }),
  );
  for (const note of template.notes ?? []) {
    if (note && !notes.includes(note)) notes.push(note);
  }
  return notes;
}

/** Basic client-side width expression sanity check (server/buildLayoutPatches is authoritative). */
export function isPlausibleWidthExpression(value: string): boolean {
  const text = value.trim();
  if (!text) return false;
  if (/[\r\n]/.test(text)) return false;
  if (/[{}]/.test(text)) {
    let depth = 0;
    for (const ch of text) {
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      if (depth < 0) return false;
    }
    if (depth !== 0) return false;
  }
  if (/\\\\/.test(text.replace(/\\[a-zA-Z@]+/g, ''))) return false;
  return true;
}
