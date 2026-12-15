/* ============================================================
 * EasyTex — shared domain model
 * Project is the organizing unit for all research modules.
 * IDs link every entity back to a project.
 * ============================================================ */

export type ModuleId =
  | 'dashboard'
  | 'editor'
  | 'literature'
  | 'experiment'
  | 'figure'
  | 'venue'
  | 'review'
  | 'settings';

export type Theme = 'dark' | 'light';
export type Locale = 'zh' | 'en';

/* ----------------------------- Project ----------------------------- */

export type ProjectStatus = 'writing' | 'experiments' | 'submission' | 'revision';

export interface Collaborator {
  id: string;
  name: string;
  initials: string;
  color: string;
  role?: string;
}

export interface Project {
  id: string;
  name: string;
  title: string;
  description: string;
  field: string;
  targetVenue: string;
  targetVenueId?: string;
  status: ProjectStatus;
  progress: number;
  wordCount: number;
  targetWords: number;
  color: string;
  createdAt: string;
  updatedAt: string;
  deadline?: string;
  tags: string[];
  collaborators: Collaborator[];
  template?: string;
  pinned?: boolean;
  lastOpenedAt?: string;
  /** Project-relative path of the main LaTeX entry file (defaults to main.tex). */
  mainFile?: string;
  /** Where the project came from; imported projects start as untrusted. */
  origin?: 'seed' | 'created' | 'imported';
  trust?: 'trusted' | 'untrusted';
}

/* ----------------------------- Documents ----------------------------- */

export type DocumentKind =
  | 'tex'
  | 'bib'
  | 'markdown'
  | 'figure-tex'
  | 'table-tex'
  | 'cls'
  | 'sty'
  | 'bst'
  | 'text';

export interface Document {
  id: string;
  projectId: string;
  name: string;
  path: string;
  kind: DocumentKind;
  language: 'latex' | 'bibtex' | 'markdown' | 'text';
  content: string;
  updatedAt: string;
  wordCount?: number;
  /** True for files derived from canonical sources (e.g. Smart Table mirrors). */
  generated?: boolean;
  generatedFrom?: string;
}

/** Binary project assets (images / PDF figures) stored in the project filesystem. */
export interface ProjectFileAsset {
  projectId: string;
  path: string;
  kind: 'image' | 'pdf' | 'svg';
  mime: string;
  size: number;
  updatedAt: string;
}

/* ----------------------------- Figures ----------------------------- */

export type FigureKind = 'diagram' | 'qualitative' | 'chart' | 'image' | 'plot';

export interface FigureLayout {
  /** Vertical zone on the typeset page */
  slot: 'top' | 'middle' | 'bottom';
  /** Single-column or full-width placement */
  span: 'single' | 'double';
  /** Preferred column when span is single */
  column: 'left' | 'right';
  /** Fraction of text width, 30–100 */
  widthPct: number;
}

export interface ChartPoint {
  x: string | number;
  y: number;
  label?: string;
}

export interface ChartSeries {
  id: string;
  name: string;
  color?: string;
  data: ChartPoint[];
}

export interface ChartSubplot {
  id: string;
  title: string;
  chartType: 'bar' | 'line' | 'scatter';
  series: ChartSeries[];
  xLabel?: string;
  yLabel?: string;
}

export interface ChartConfig {
  chartType: 'bar' | 'line' | 'scatter' | 'multi';
  title: string;
  subtitle?: string;
  xLabel: string;
  yLabel: string;
  series: ChartSeries[];
  subplots?: ChartSubplot[];
  showLegend: boolean;
  showGrid: boolean;
  palette?: string[];
  stacked?: boolean;
}

export interface Figure {
  id: string;
  projectId: string;
  name: string;
  assetUrl?: string;
  kind: FigureKind;
  caption: string;
  label: string;
  widthPct: number;
  columns: 'single' | 'double';
  placement: 't' | 'htbp' | 'b' | 'h' | 'H';
  section?: string;
  layout?: FigureLayout;
  tags: string[];
  updatedAt: string;
  createdAt?: string;
  sourceExperimentId?: string;
  chartConfig?: ChartConfig;
  width?: number;
  height?: number;
}

/* ----------------------------- Tables ----------------------------- */

export type OptimizationDirection = 'higher' | 'lower' | 'none';

export interface TableColumn {
  id: string;
  label: string;
  direction: OptimizationDirection;
  align?: 'left' | 'center' | 'right';
}

export interface TableRow {
  id: string;
  cells: Record<string, string>;
}

export interface PaperTable {
  id: string;
  projectId: string;
  label: string;
  caption: string;
  columns: TableColumn[];
  rows: TableRow[];
  placement: 'table' | 'table*';
  style: 'booktabs' | 'grid';
  autoHighlight: boolean;
  markSecondBest: boolean;
  updatedAt: string;
  sourceExperimentId?: string;
  note?: string;
}

/* ----------------------------- Literature ----------------------------- */

export type ReadingStatus = 'unread' | 'reading' | 'read' | 'cited';
export type ReferenceType = 'conference' | 'journal' | 'preprint' | 'workshop' | 'book';

export interface Reference {
  id: string;
  projectId: string;
  key: string;
  title: string;
  authors: string[];
  year: number;
  venue: string;
  venueShort: string;
  type: ReferenceType;
  abstract: string;
  tags: string[];
  notes: string;
  summary?: string;
  status: ReadingStatus;
  bibtex: string;
  doi?: string;
  url?: string;
  pdfName?: string;
  /** V0.4: id of the persisted AI literature document (PDF + chunks) linked to this reference. */
  literatureId?: string;
  addedAt: string;
  lastReadAt?: string;
  rating?: number;
  citedIn?: string[];
  citationCount?: number;
  isMock?: boolean;
}

export type TermStatus = 'approved' | 'pending' | 'needs_review';

export interface Term {
  id: string;
  projectId: string;
  zh: string;
  en: string;
  abbr?: string;
  sourcePaper: string;
  sourceRefId?: string;
  note?: string;
  status: TermStatus;
  updatedAt: string;
}

/* ----------------------------- Experiments ----------------------------- */

export type ExperimentStatus = 'completed' | 'running' | 'queued' | 'failed';

export interface ExperimentMetric {
  name: string;
  value: number;
  unit?: string;
  direction?: 'higher' | 'lower';
}

export interface ExperimentParam {
  key: string;
  value: string;
}

export interface Experiment {
  id: string;
  projectId: string;
  name: string;
  runId: string;
  status: ExperimentStatus;
  dataset: string;
  backbone?: string;
  createdAt: string;
  updatedAt: string;
  duration?: string;
  seed?: number;
  progress?: number;
  notes?: string;
  metrics: ExperimentMetric[];
  params: ExperimentParam[];
  tags: string[];
  color?: string;
  isMock?: boolean;
  loggedBy?: string;
  tableId?: string;
}

/* ----------------------------- Venues ----------------------------- */

export type VenueKind = 'conference' | 'journal';
export type CcfRank = 'A' | 'B' | 'C' | 'N/A';
export type OpenAccessType = 'full' | 'hybrid' | 'optional' | 'none';

export interface Venue {
  id: string;
  kind: VenueKind;
  name: string;
  shortName: string;
  year?: number;
  fields: string[];
  ccf: CcfRank;
  website: string;
  description: string;
  descriptionZh?: string;
  location?: string;
  publisher?: string;

  /* Conference fields */
  abstractDeadline?: string;
  submissionDeadline?: string;
  notificationDate?: string;
  cameraReadyDate?: string;
  conferenceDate?: string;
  timezone?: string;

  /* Journal fields */
  quartile?: string;
  casZone?: string;
  impactFactor?: number;
  firstDecisionDays?: number;
  reviewCycleWeeks?: number;
  acceptanceRate?: number;
  openAccess?: OpenAccessType;
  apc?: string;
  issn?: string;

  /* Provenance + prototype flags */
  source: string;
  lastUpdated: string;
  isMock: boolean;
  favorite?: boolean;
  reminder?: boolean;
  reminderDays?: number;
  tags?: string[];
}

/* ----------------------------- Submissions & review ----------------------------- */

export type SubmissionStatus =
  | 'draft'
  | 'submitted'
  | 'under_review'
  | 'major_revision'
  | 'minor_revision'
  | 'accepted'
  | 'rejected';

export interface SubmissionEvent {
  id: string;
  label: string;
  date: string;
  note?: string;
  done?: boolean;
}

export interface RevisionLogEntry {
  id: string;
  date: string;
  summary: string;
  detail?: string;
  author?: string;
  files?: string[];
}

export interface Submission {
  id: string;
  projectId: string;
  venueId: string;
  venueName: string;
  venueShort: string;
  venueKind?: VenueKind;
  paperTitle: string;
  track?: string;
  status: SubmissionStatus;
  submittedAt?: string;
  decisionDue?: string;
  decisionDate?: string;
  submissionId?: string;
  isMock?: boolean;
  isPrimary?: boolean;
  rebuttal?: string;
  coverLetter?: string;
  notes?: string;
  metaReview?: string;
  decisionNote?: string;
  history: SubmissionEvent[];
  revisionLog?: RevisionLogEntry[];
}

export type ReviewCategory =
  | 'novelty'
  | 'method'
  | 'experiment'
  | 'clarity'
  | 'reproducibility'
  | 'writing';

export type ReviewSeverity = 'major' | 'minor' | 'question';
export type ReviewStatus = 'open' | 'in_progress' | 'addressed' | 'deferred';

export interface ReviewComment {
  id: string;
  projectId: string;
  submissionId: string;
  reviewer: string;
  reviewerRole?: string;
  confidence?: number;
  category: ReviewCategory;
  severity: ReviewSeverity;
  quote?: string;
  content: string;
  contentZh?: string;
  suggestion?: string;
  status: ReviewStatus;
  response?: string;
  createdAt: string;
  section?: string;
}

/* ----------------------------- Tasks ----------------------------- */

export type TaskStatus = 'todo' | 'in_progress' | 'done';
export type TaskPriority = 'high' | 'medium' | 'low';
export type TaskCategory =
  | 'writing'
  | 'experiment'
  | 'review'
  | 'submission'
  | 'literature'
  | 'figure';

export interface Task {
  id: string;
  projectId: string;
  title: string;
  titleZh?: string;
  description?: string;
  descriptionZh?: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate?: string;
  category: TaskCategory;
  relatedId?: string;
  submissionId?: string;
  reviewCommentId?: string;
  createdAt: string;
  completedAt?: string;
}

/* ----------------------------- Workspace / UI ----------------------------- */

export interface WorkspaceTab {
  id: string;
  kind: 'file' | 'table' | 'layout';
  fileId?: string;
  tableId?: string;
  closable?: boolean;
}

export interface EditorUiState {
  mode: 'source' | 'visual' | 'split';
  previewZoom: number;
  /** auto: real PDF when available, otherwise demo; real/demo are explicit choices. */
  previewMode: 'auto' | 'real' | 'demo';
  compileOpen: boolean;
  findOpen: boolean;
  selectedFigureId: string | null;
  selectedTableId: string | null;
}

export interface ToastMessage {
  id: string;
  kind: 'success' | 'info' | 'warning' | 'error';
  title: string;
  description?: string;
}

/* ----------------------------- Settings ----------------------------- */

export type ShortcutAction =
  | 'commandPalette'
  | 'save'
  | 'toggleSidebar'
  | 'toggleAi'
  | 'compile'
  | 'find'
  | 'toggleTheme'
  | 'formula';

export interface EditorSettings {
  fontSize: number;
  fontFamily: string;
  tabSize: number;
  wordWrap: boolean;
  lineNumbers: boolean;
  minimap: boolean;
  autoSave: boolean;
  autoSaveDelay: number;
  highlightActiveLine: boolean;
}

export interface LatexSettings {
  engine: 'xelatex' | 'pdflatex' | 'lualatex';
  /** auto detects BibTeX vs Biber from the project sources; the source format is authoritative. */
  bibliography: 'auto' | 'bibtex' | 'biber';
  synctex: boolean;
  /** V0.2 forces shell escape off for every local compile; kept for compatibility only. */
  shellEscape: boolean;
  outputDir: string;
  installStatus: 'missing' | 'detected' | 'demo';
  texliveVersion?: string;
  /** Compile after a project save (debounced). */
  autoCompile: boolean;
  autoCompileDelay: number;
  timeoutSec: number;
}

export interface AiSettings {
  /** Legacy UI provider marker. V0.4 real model configs live in the local AI service; 'eastex-demo' keeps the offline demo assistant. */
  provider: 'eastex-demo' | 'openai' | 'anthropic' | 'deepseek' | 'ollama' | 'custom';
  model: string;
  /**
   * @deprecated V0.4 never persists API keys in localStorage. Kept only for
   * type compatibility; always '' and stripped on rehydrate/backup.
   */
  apiKey: string;
  endpoint: string;
  temperature: number;
  contextScope: 'project' | 'document' | 'selection';
  stream: boolean;
  /** V0.4 default context scope sent to the local AI service. */
  sendScope?: 'selection' | 'paragraph' | 'document' | 'project';
  /** V0.4 realtime translation toggle (explicit opt-in). */
  realtimeTranslate?: boolean;
}

export interface LiteratureSettings {
  sources: {
    crossref: boolean;
    arxiv: boolean;
    semanticScholar: boolean;
    localPdf: boolean;
  };
  autoFetchMetadata: boolean;
  defaultCitationStyle: 'ieee' | 'acm' | 'apa' | 'gb-t-7714';
  pdfStorage: string;
}

export interface StorageSettings {
  location: 'local' | 'indexeddb' | 'custom';
  path: string;
  autoBackup: boolean;
  backupInterval: 'daily' | 'weekly' | 'manual';
  lastBackupAt?: string;
}

export interface AppSettings {
  theme: Theme;
  locale: Locale;
  editor: EditorSettings;
  latex: LatexSettings;
  ai: AiSettings;
  literature: LiteratureSettings;
  storage: StorageSettings;
  shortcuts: Record<ShortcutAction, string>;
  shortcutsEnabled: boolean;
  reduceMotion: boolean;
  compactMode: boolean;
}

/* ----------------------------- Services / AI ----------------------------- */

/* V0.2 real compile contracts are shared with the local service. */
export type {
  BibliographySetting,
  CompileArtifact,
  CompileCacheCleanResult,
  CompileLatestResponse,
  CompileLogLine,
  CompileRequest,
  CompileResult,
  CompileStatus,
  DiagnosticCategory,
  DiagnosticSeverity,
  ImportFileInput,
  ImportFilesResult,
  LatexDiagnostic,
  LatexEngine,
  LatexEnvironment,
  LatexToolInfo,
  LatexToolName,
  ProjectFileEntry,
  ProjectTrust,
  WriteFileRequest,
  SyncForwardRequest,
  SyncForwardResult,
  SyncReverseRequest,
  SyncReverseResult,
} from '@shared/contracts';

export interface InsertRequest {
  token: number;
  projectId: string;
  documentId: string;
  code: string;
  mode: 'cursor' | 'replace-table-markers' | 'append';
}

export interface RevealRequest {
  token: number;
  documentId: string;
  line: number;
  column?: number;
}

export interface AiCitation {
  kind:
    | 'file'
    | 'paragraph'
    | 'reference'
    | 'table'
    | 'figure'
    | 'experiment'
    | 'venue'
    | 'literature'
    | 'term'
    | 'diagnostic'
    | 'section';
  id: string;
  label: string;
  detail?: string;
  /** V0.4: source verification for literature/evidence citations. */
  verified?: boolean;
  literatureId?: string;
  literatureTitle?: string;
  page?: number;
  chunkId?: string;
  snippet?: string;
  file?: string;
  objectId?: string;
  note?: string;
}

export interface AiAction {
  id: string;
  labelKey?: string;
  label?: string;
  kind: 'insert-latex' | 'navigate' | 'copy';
  payload?: string;
  module?: ModuleId;
  tabKind?: 'file' | 'table' | 'layout';
  targetId?: string;
}

export interface AiToolStep {
  id: string;
  name: string;
  title: string;
  permission?: string;
  status: 'running' | 'done' | 'error';
  argsPreview?: string;
  summary?: string;
}

export interface AiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  citations?: AiCitation[];
  actions?: AiAction[];
  pending?: boolean;
  error?: boolean;
  /** V0.4: project-scoped history bucket (never leak across projects). */
  projectId?: string;
  /** V0.4: tool-call timeline shown as human-readable steps. */
  toolSteps?: AiToolStep[];
  /** V0.4: model provenance badge (demo vs test vs real). */
  model?: { provider: string; model: string; isTest: boolean; simulated: boolean };
  /** V0.4: edit plans produced by this turn (diff/trial/apply). */
  plans?: import('@shared/aiContracts').AiEditPlan[];
  /** V0.4: streamed context/usage metadata. */
  contextSources?: import('@shared/aiContracts').ResearchContextSource[];
  usage?: import('@shared/aiContracts').Usage;
  /** V0.4: retry source text for failed generations. */
  retryText?: string;
}

export interface AiChatRequest {
  message: string;
  projectId: string;
  citations: AiCitation[];
  history: AiMessage[];
  quickActionId?: string;
  locale: Locale;
}

export interface AiChatResponse {
  content: string;
  citations?: AiCitation[];
  actions?: AiAction[];
}

/* ----------------------------- Services / venues ----------------------------- */

export interface VenueDataSnapshot {
  venues: Venue[];
  source: string;
  fetchedAt: string;
  isMock: boolean;
}
