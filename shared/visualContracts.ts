/**
 * EasyTex V0.3 — Visual LaTeX Engine shared contracts.
 *
 * These types sit between the paper object model (shared/paperObjects.ts),
 * the PDF mapping / validation / patch services on the local server and the
 * layout editing UI. They are intentionally free of runtime dependencies so
 * both Node and the browser can import them.
 */
import type {
  CompileLatestResponse,
  CompileLogLine,
  CompileStatus,
  LatexDiagnostic,
  LatexEngine,
  ProjectTrust,
} from './contracts';

/* ----------------------------- Project metadata ----------------------------- */

export type ProjectOrigin = 'seed' | 'created' | 'template' | 'imported';

/** Server-authoritative project metadata (stored outside the project folder). */
export interface ProjectMeta {
  projectId: string;
  trust: ProjectTrust;
  origin: ProjectOrigin;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectTrustRequest {
  trust: ProjectTrust;
  origin?: ProjectOrigin;
}

/* ----------------------------- Source locations ----------------------------- */

/** 1-based line/column, 0-based JS string offsets (UTF-16 code units). */
export interface SourcePoint {
  offset: number;
  line: number;
  column: number;
}

export interface SourceRange {
  file: string;
  start: number;
  end: number;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

export type SourceVersion = string;

export type PaperObjectType =
  | 'section'
  | 'subsection'
  | 'paragraph'
  | 'figure'
  | 'table'
  | 'equation'
  | 'caption'
  | 'label'
  | 'reference';

export type FloatEditCapability =
  | 'move'
  | 'placement'
  | 'columns'
  | 'width'
  | 'caption'
  | 'centering'
  | 'table-data'
  | 'source-only';

export type Confidence = 'high' | 'medium' | 'low';

/* ----------------------------- Paper object model ----------------------------- */

export interface ParsedCaption {
  id: string;
  type: 'caption';
  projectId: string;
  file: string;
  range: SourceRange;
  sourceVersion: SourceVersion;
  raw: string;
  /** Caption argument raw LaTeX (inside the braces). */
  text: string;
  /** Best-effort plain text used for PDF caption matching. */
  plain: string;
  parentId?: string;
  confidence: Confidence;
}

export interface ParsedLabel {
  id: string;
  type: 'label';
  projectId: string;
  file: string;
  range: SourceRange;
  sourceVersion: SourceVersion;
  raw: string;
  name: string;
  parentId?: string;
  confidence: Confidence;
}

export interface ParsedReference {
  id: string;
  type: 'reference';
  projectId: string;
  file: string;
  range: SourceRange;
  sourceVersion: SourceVersion;
  raw: string;
  command: string;
  key: string;
  parentId?: string;
  confidence: Confidence;
}

export interface ParsedEquation {
  id: string;
  type: 'equation';
  projectId: string;
  file: string;
  range: SourceRange;
  sourceVersion: SourceVersion;
  raw: string;
  envName: string;
  label?: string;
  confidence: Confidence;
}

export interface ParsedSection {
  id: string;
  type: 'section' | 'subsection';
  projectId: string;
  file: string;
  range: SourceRange;
  titleRange: SourceRange;
  sourceVersion: SourceVersion;
  title: string;
  level: 1 | 2 | 3;
  parentId?: string;
  ordinal: number;
  confidence: Confidence;
}

export interface ParsedParagraph {
  id: string;
  type: 'paragraph';
  projectId: string;
  file: string;
  range: SourceRange;
  sourceVersion: SourceVersion;
  startLine: number;
  endLine: number;
  preview: string;
  sectionId?: string;
  confidence: Confidence;
}

/** Summary of the tabular environment inside a parsed table float. */
export interface ParsedTabularSummary {
  range: SourceRange;
  envRange: SourceRange;
  colSpec: string;
  raw: string;
  rowCount: number;
  cellCount: number;
  /** True when the table uses constructs outside the lossless editable subset. */
  complex: boolean;
  complexReasons: string[];
}

export interface ParsedFloatObject {
  id: string;
  type: 'figure' | 'table';
  projectId: string;
  file: string;
  range: SourceRange;
  sourceVersion: SourceVersion;
  /** Exact original slice of the environment (begin ... end). */
  raw: string;
  envName: 'figure' | 'figure*' | 'table' | 'table*';
  environment: 'figure' | 'figure*' | 'table' | 'table*';
  columns: 'single' | 'double';
  /** Optional placement argument without brackets, e.g. "htbp". Empty string when absent. */
  placement: string;
  placementRaw: string | null;
  placementRange?: SourceRange;
  caption: ParsedCaption | null;
  label: ParsedLabel | null;
  centering: boolean;
  centeringRange?: SourceRange;
  widthExpression?: { raw: string; value: string; range: SourceRange };
  image?: { path: string; raw: string; range: SourceRange; options?: string };
  tabular?: ParsedTabularSummary;
  /** True when all inspected fields are inside the reliably editable subset. */
  confidence: Confidence;
  capabilities: FloatEditCapability[];
  ordinal: number;
  warnings: string[];
}

/** Project template constraints, optionally declared in eastex-template.md. */
export interface TemplateProfile {
  name: string;
  source: 'default' | 'eastex-template.md';
  /** Placement tokens allowed inside [..], e.g. ["t", "b"]. Empty array = no change allowed. */
  allowedPlacements: string[];
  allowPlacementChange: boolean;
  allowStar: boolean;
  allowAnchorMove: boolean;
  allowCenteringChange: boolean;
  allowWidthChange: boolean;
  allowTableEdit: boolean;
  notes: string[];
  raw?: string;
}

export interface PaperIncludeEdge {
  from: string;
  target: string;
  resolved: string | null;
  line: number;
}

export interface PaperDocumentModel {
  projectId: string;
  mainFile: string;
  fingerprint: SourceVersion;
  files: { path: string; version: SourceVersion; bytes: number }[];
  includes: PaperIncludeEdge[];
  objects: ParsedFloatObject[];
  sections: ParsedSection[];
  paragraphs: ParsedParagraph[];
  equations: ParsedEquation[];
  captions: ParsedCaption[];
  labels: ParsedLabel[];
  references: ParsedReference[];
  template: TemplateProfile;
  warnings: string[];
  parsedAt: string;
}

/* ----------------------------- PDF mapping ----------------------------- */

/** PDF points (1/72 inch) with the origin at the TOP-LEFT of the page. */
export interface PdfRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PdfPageSize {
  page: number;
  width: number;
  height: number;
}

export interface PdfColumnLayout {
  pageWidth: number;
  pageHeight: number;
  /** Estimated text area in top-left PDF points. */
  textLeft: number;
  textRight: number;
  textTop: number;
  textBottom: number;
  columns: 1 | 2;
  /** Width of a single column (equal to text width for one-column pages). */
  columnWidth: number;
  gutter: number;
  /** Horizontal extents of each column for two-column documents. */
  columnBounds: { x: number; width: number }[];
  pageLayout: 'one-column' | 'two-column';
}

export type ObjectMappingMethod =
  | 'image+caption+sync'
  | 'form+caption+sync'
  | 'table+sync'
  | 'caption+sync'
  | 'sync-only'
  | 'manual';

export interface MappedFloatGeometry {
  objectId: string;
  type: 'figure' | 'table';
  /** False when the POM object exists but no reliable PDF geometry could be derived. */
  mapped: boolean;
  label?: string;
  captionText?: string;
  captionRaw?: string;
  captionRange?: SourceRange;
  envName: string;
  placementRaw: string | null;
  centering: boolean;
  widthExpression?: string;
  imagePath?: string;
  /** Summary of the table's tabular body for the source table editor. */
  tabular?: { complex: boolean; complexReasons: string[]; rowCount: number; cellCount: number; colSpec: string; range: SourceRange };
  sourceFile: string;
  sourceRange: SourceRange;
  page: number;
  pages: number[];
  /** Full object box (body + caption). */
  rect: PdfRect;
  bodyRect?: PdfRect;
  captionRect?: PdfRect;
  /** Per-page fragments for floats that split across pages. */
  fragments: { page: number; rect: PdfRect; kind: 'body' | 'caption' | 'full' }[];
  column: 'single' | 'double' | 'unknown';
  /** Source-requested column layout (single-column env vs starred double-column env). */
  sourceColumns: 'single' | 'double';
  measured: {
    fullWidth: number;
    fullHeight: number;
    bodyWidth?: number;
    bodyHeight?: number;
    captionWidth?: number;
    /** Ratio of the measured width to the full text width of the page. */
    widthRatio?: number;
    columnSpanRatio?: number;
  };
  placement: string;
  confidence: Confidence;
  confidenceScore: number;
  ambiguous: boolean;
  method: ObjectMappingMethod;
  warnings: string[];
}

export interface MappedAnchor {
  id: string;
  kind: 'section' | 'subsection' | 'paragraph';
  file: string;
  line: number;
  title?: string;
  page: number;
  x: number;
  y: number;
  sectionId?: string;
}

export interface DocumentObjectMap {
  projectId: string;
  jobId: string;
  fingerprint: SourceVersion;
  mainFile: string;
  engine?: LatexEngine;
  /** Full paper object model snapshot used for this map (source model at fingerprint). */
  model: PaperDocumentModel;
  pageCount: number;
  pages: PdfPageSize[];
  layout: PdfColumnLayout;
  objects: MappedFloatGeometry[];
  anchors: MappedAnchor[];
  /** Template constraints parsed from eastex-template.md (or safe defaults). */
  template: TemplateProfile;
  modelSummary: {
    objects: number;
    sections: number;
    paragraphs: number;
    template: string;
  };
  generatedAt: string;
  warnings: string[];
}

/* ----------------------------- Layout intents ----------------------------- */

export type LayoutTargetKind = 'keep' | 'page-top' | 'page-bottom' | 'paragraph' | 'section';

export interface LayoutAnchorRef {
  kind: 'section' | 'paragraph';
  id: string;
  file: string;
  line: number;
  position: 'before' | 'after';
}

export interface LayoutIntent {
  projectId: string;
  objectId: string;
  objectType: 'figure' | 'table';
  baseJobId: string;
  baseFingerprint: SourceVersion;
  target: {
    kind: LayoutTargetKind;
    page?: number;
    anchor?: LayoutAnchorRef;
    column?: 'auto' | 'single' | 'double';
  };
  /** Desired column layout; preserve keeps the current environment. */
  layout: 'preserve' | 'single' | 'double';
  /** null = preserve, empty string = remove optional argument, otherwise placement token list e.g. "t". */
  placement: string | null;
  widthExpression: string | null;
  caption: string | null;
  centering: boolean | null;
  reason: string;
}

/** Human-readable summary of what the user is trying to achieve. */
export interface LayoutIntentSummary {
  title: string;
  detail: string;
  placement: string;
  layout: 'single' | 'double';
  targetLabel: string;
  anchorLabel?: string;
  widthLabel?: string;
}

/* ----------------------------- Source patches ----------------------------- */

export interface SourcePatch {
  file: string;
  /** Offsets in the ORIGINAL file content (0-based, end exclusive). */
  start: number;
  end: number;
  originalText: string;
  newText: string;
  reason: string;
  objectId?: string;
}

export interface TableCellEdit {
  row: number;
  column: number;
  before: string;
  after: string;
  rendered: string;
  highlight: 'none' | 'best' | 'second';
}

export interface TableHighlightChange {
  row: number;
  column: number;
  before: 'none' | 'best' | 'second';
  after: 'none' | 'best' | 'second';
  rendered: string;
}

export interface TableEditSummary {
  tableObjectId: string;
  sourceFile: string;
  tableLabel?: string;
  changedCells: TableCellEdit[];
  highlightChanges: TableHighlightChange[];
}

export interface PatchPlan {
  projectId: string;
  baseFingerprint: SourceVersion;
  baseJobId?: string;
  patches: SourcePatch[];
  intent?: LayoutIntent | null;
  tableEdit?: TableEditSummary | null;
  summary: string;
}

export interface FulfilledPreview {
  files: { path: string; content: string; changed: boolean }[];
  patches: SourcePatch[];
  summary: string;
  diffs: SourceDiffFile[];
}

export interface SourceDiffFile {
  file: string;
  diff: string;
  additions: number;
  deletions: number;
}

/* ----------------------------- Trial & validation ----------------------------- */

export interface TextEditSummary {
  /** What kind of AI/deterministic text edit produced this patch set. */
  kind: 'paragraph' | 'selection' | 'compile-fix' | 'writing' | 'other';
  /** Optional POM paragraph id (e.g. para:main.tex#3) for target validation. */
  objectId?: string;
  file: string;
  /** Offsets in the ORIGINAL file content (0-based, end exclusive). */
  start: number;
  end: number;
  originalText: string;
  newText: string;
  action?: string;
  /** Compile-fix: diagnostic that authorized narrow changes (cite/ref/label/graphic only). */
  diagnostic?: { message?: string; category?: string; raw?: string; severity?: string };
}

export interface TrialRequest {
  projectId: string;
  baseFingerprint: SourceVersion;
  baseJobId: string;
  patches: SourcePatch[];
  intent?: LayoutIntent | null;
  tableEdit?: TableEditSummary | null;
  /** V0.4: AI text edits reuse the same isolated trial + validation pipeline. */
  textEdit?: TextEditSummary | null;
  label?: string;
  engine?: LatexEngine;
  bibliography?: 'auto' | 'bibtex' | 'biber';
  synctex?: boolean;
  timeoutMs?: number;
}

export type TrialCompileStatus = CompileStatus;

export type ValidationStatus = 'satisfied' | 'partial' | 'unsatisfied' | 'compile-failed' | 'unverifiable';

export interface ValidationCheck {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail' | 'unknown';
  detail: string;
  before?: string | number | null;
  after?: string | number | null;
}

export interface ObjectGeometrySummary {
  objectId: string;
  label?: string;
  type: 'figure' | 'table';
  envName: string;
  placement: string;
  page: number;
  rect: PdfRect;
  bodyWidth?: number;
  bodyHeight?: number;
  captionWidth?: number;
  /** Measured full-box width as a ratio of the page text width. */
  widthRatio?: number;
  column: 'single' | 'double' | 'unknown';
  sourceFile: string;
  sourceLine: number;
  confidence: Confidence;
  pageCount: number;
}

export interface LayoutValidationReport {
  status: ValidationStatus;
  summary: string;
  checks: ValidationCheck[];
  before: ObjectGeometrySummary | null;
  after: ObjectGeometrySummary | null;
  baselineJobId: string;
  baseFingerprint: SourceVersion;
  candidateFingerprint: SourceVersion;
  pageCountBefore: number;
  pageCountAfter: number;
  newErrors: LatexDiagnostic[];
  newWarnings: LatexDiagnostic[];
  newOverfull: LatexDiagnostic[];
  newUndefinedRefs: LatexDiagnostic[];
  movedObjects: {
    objectId: string;
    label?: string;
    type: 'figure' | 'table';
    beforePage: number;
    afterPage: number;
    beforeY?: number;
    afterY?: number;
  }[];
  templateViolations: string[];
  notes: string[];
  generatedAt: string;
}

export interface TrialResult {
  ok: boolean;
  candidateId: string;
  projectId: string;
  status: TrialCompileStatus;
  baseJobId: string;
  baseFingerprint: SourceVersion;
  candidateFingerprint: SourceVersion;
  patches: SourcePatch[];
  intent?: LayoutIntent | null;
  tableEdit?: TableEditSummary | null;
  textEdit?: TextEditSummary | null;
  logs: CompileLogLine[];
  diagnostics: LatexDiagnostic[];
  errors: number;
  warnings: number;
  exitCode: number | null;
  durationMs: number;
  pages: number;
  candidatePdfUrl: string | null;
  candidateLogUrl?: string;
  candidateMap: DocumentObjectMap | null;
  validation: LayoutValidationReport;
  message?: string;
}

export type TrialStreamEvent =
  | { type: 'candidate'; candidateId: string; projectId: string }
  | { type: 'log'; line: CompileLogLine }
  | { type: 'done'; trial: TrialResult };

/* ----------------------------- Apply / undo / redo ----------------------------- */

export interface ApplyPatchesRequest {
  projectId: string;
  baseFingerprint: SourceVersion;
  patches: SourcePatch[];
  candidateId?: string;
  intent?: LayoutIntent | null;
  tableEdit?: TableEditSummary | null;
  textEdit?: TextEditSummary | null;
  reason?: string;
  objectId?: string;
}

export interface PatchedFileInfo {
  path: string;
  version: SourceVersion;
  /** New text content (patches only edit text files). */
  content: string;
}

export interface ApplyPatchesResponse {
  ok: true;
  transactionId: string;
  fingerprint: SourceVersion;
  files: PatchedFileInfo[];
  promoted: boolean;
  promotedJobId?: string;
  latest: CompileLatestResponse | null;
  stale: boolean;
  message?: string;
}

export interface UndoRedoResponse {
  ok: true;
  transactionId: string;
  direction: 'undo' | 'redo';
  fingerprint: SourceVersion;
  files: PatchedFileInfo[];
  latest: CompileLatestResponse | null;
  stale: boolean;
  message?: string;
}

/* ----------------------------- API error payloads ----------------------------- */

export interface PatchConflictDetail {
  file?: string;
  path?: string;
  reason: 'fingerprint-changed' | 'base-text-mismatch' | 'overlap' | 'invalid-range' | 'file-missing' | 'unsupported';
  message: string;
}

export interface PatchConflictBody {
  error: {
    code: string;
    message: string;
    details?: { conflicts?: PatchConflictDetail[]; currentFingerprint?: string; baseFingerprint?: string };
  };
}

/* ----------------------------- Manual binding ----------------------------- */

export interface ManualObjectBinding {
  objectId: string;
  jobId: string;
  fingerprint: SourceVersion;
  boundAt: string;
  note?: string;
}
