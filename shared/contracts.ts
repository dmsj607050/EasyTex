/* ============================================================
 * EasyTex V0.2 — shared contracts between the web app and the
 * local LaTeX service. Keep this file framework-free so both
 * the browser bundle and Node server can import it.
 * ============================================================ */

export type LatexEngine = 'pdflatex' | 'xelatex' | 'lualatex';
export type BibliographySetting = 'auto' | 'bibtex' | 'biber' | 'none';
export type ProjectTrust = 'trusted' | 'untrusted';

/* ----------------------------- Filesystem ----------------------------- */

export type ProjectFileKind =
  | 'tex'
  | 'bib'
  | 'cls'
  | 'sty'
  | 'bst'
  | 'md'
  | 'txt'
  | 'image'
  | 'pdf'
  | 'svg'
  | 'other';

export type FileEncoding = 'utf8' | 'base64';

export interface ProjectFileEntry {
  /** POSIX-style path relative to the project root, e.g. sections/intro.tex */
  path: string;
  kind: ProjectFileKind;
  mime: string;
  size: number;
  encoding: FileEncoding;
  updatedAt: string;
  /** Present only when the list/read request explicitly asks for text. */
  text?: string;
}

export interface WriteFileRequest {
  path: string;
  /** UTF-8 text for text files. Mutually exclusive with base64. */
  text?: string;
  /** Base64 payload for binary files (images, PDF assets). */
  base64?: string;
  mime?: string;
}

export interface WriteFileResult {
  file: ProjectFileEntry;
}

export interface RenameFileRequest {
  from: string;
  to: string;
}

export interface ImportFileInput {
  path: string;
  text?: string;
  base64?: string;
  mime?: string;
}

export interface ImportFilesRequest {
  files: ImportFileInput[];
}

export interface ImportFilesResult {
  imported: ProjectFileEntry[];
  skipped: Array<{ path: string; reason: string }>;
}

export interface ProjectFileList {
  projectId: string;
  files: ProjectFileEntry[];
}

/* ----------------------------- Environment ----------------------------- */

export type LatexToolName =
  | 'latexmk'
  | 'pdflatex'
  | 'xelatex'
  | 'lualatex'
  | 'bibtex'
  | 'biber'
  | 'synctex'
  | 'kpsewhich';

export interface LatexToolInfo {
  name: LatexToolName;
  available: boolean;
  path?: string;
  version?: string;
}

export interface LatexEnvironment {
  ok: boolean;
  detectedAt: string;
  os: {
    platform: string;
    release: string;
    arch: string;
    label: string;
  };
  distribution?: string;
  tools: Record<LatexToolName, LatexToolInfo>;
  engines: LatexEngine[];
  bibliography: { bibtex: boolean; biber: boolean };
  canCompile: boolean;
  canSynctex: boolean;
  packages?: Record<string, { available: boolean; path?: string }>;
  service: {
    name: string;
    version: string;
    protocol: number;
    port: number;
    auth: 'token';
    allowedOrigins: string[];
    shellEscape: 'disabled';
    limits: {
      maxFileBytes: number;
      maxProjectBytes: number;
      maxImportBytes: number;
      maxImportFiles: number;
      maxTimeoutMs: number;
      defaultTimeoutMs: number;
      maxConcurrentJobs: number;
    };
  };
}

/* ----------------------------- Compilation ----------------------------- */

export type DiagnosticSeverity = 'error' | 'warning';

export type DiagnosticCategory =
  | 'syntax'
  | 'undefined-reference'
  | 'undefined-citation'
  | 'missing-file'
  | 'missing-package'
  | 'box'
  | 'font'
  | 'other';

/**
 * Structured compile diagnostic. A diagnostic is only allowed to carry a
 * file/line when the parser could map it reliably to a project source file;
 * otherwise `reliable` is false and the raw log line is retained.
 */
export interface LatexDiagnostic {
  id: string;
  severity: DiagnosticSeverity;
  category: DiagnosticCategory;
  message: string;
  raw: string;
  /** Project-relative POSIX path, when reliably mapped. */
  file?: string;
  /** 1-based source line, when reliably mapped. */
  line?: number;
  column?: number;
  reliable: boolean;
  source?: 'latex' | 'bibtex' | 'biber' | 'latexmk';
}

export type CompileStatus = 'success' | 'warning' | 'error' | 'cancelled' | 'timeout';

export interface CompileLogLine {
  time: string;
  level: 'info' | 'warn' | 'error' | 'success';
  text: string;
}

export interface CompileArtifact {
  jobId: string;
  /** API URL (requires the local service token header). */
  pdfUrl: string;
  logUrl: string;
  synctexUrl?: string;
  pages: number;
  size: number;
  hasSynctex: boolean;
  compiledAt: string;
}

export interface CompileRequest {
  projectId: string;
  /** Project-relative entry file, e.g. main.tex */
  mainFile: string;
  engine: LatexEngine;
  bibliography?: BibliographySetting;
  synctex?: boolean;
  trust?: ProjectTrust;
  timeoutMs?: number;
  /** Bypass the compilation cache. */
  force?: boolean;
}

export interface CompileResult {
  ok: boolean;
  status: CompileStatus;
  jobId: string;
  projectId: string;
  engine: LatexEngine;
  mainFile: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  pages: number;
  errors: number;
  warnings: number;
  exitCode: number | null;
  logs: CompileLogLine[];
  diagnostics: LatexDiagnostic[];
  /** Artifacts produced by THIS compile. Null when the compile failed. */
  pdf: CompileArtifact | null;
  /** Latest available PDF for the project (may be from an earlier success). */
  currentPdf: CompileArtifact | null;
  /** True when currentPdf does not correspond to the current source files. */
  stale: boolean;
  cached: boolean;
  bibliographyTool?: 'bibtex' | 'biber' | 'none';
  failedStep?: 'prepare' | 'latex' | 'bibliography' | 'unknown';
  message?: string;
  /** Hash of the project source files + main entry at compile time. */
  fingerprint?: string;
  /** Internal cache key (source hash + engine + synctex + bibliography). */
  cacheKey?: string;
  /** Effective trust mode enforced by the server for this build. */
  trusted?: boolean;
}

export interface CompileLatestResponse {
  /** True when a successful build exists for this project. */
  available: boolean;
  /** Latest successful build (its PDF is the official current PDF). */
  result?: CompileResult;
  /** True when the current sources no longer match the successful build. */
  stale?: boolean;
  /** Most recent build attempt, including failures/cancellations/timeouts. */
  attempt?: CompileResult | null;
  /** True when the most recent attempt did not produce its own PDF (result holds the previous official PDF). */
  attemptFailed?: boolean;
  /** Fingerprint of the current source files (when computable). */
  currentFingerprint?: string;
}

export interface CompileCacheCleanResult {
  ok: boolean;
  removed: number;
}

/* Streaming compile events (SSE: event: job|log|done). */
export type CompileStreamEvent =
  | {
      type: 'job';
      jobId: string;
      projectId: string;
      engine: LatexEngine;
      mainFile: string;
      startedAt: string;
      cached: boolean;
    }
  | { type: 'log'; line: CompileLogLine }
  | { type: 'done'; result: CompileResult };

/* ----------------------------- SyncTeX ----------------------------- */

/**
 * SyncTeX coordinates use PDF points (1/72 inch) with the origin at the
 * TOP-LEFT of the page, matching the coordinate space emitted by the
 * `synctex view` / `synctex edit` CLI. The PDF.js viewer converts between
 * this space and its own bottom-left PDF coordinate space.
 */
export interface SyncForwardRequest {
  projectId: string;
  jobId: string;
  file: string;
  line: number;
  column?: number;
}

export interface SyncForwardResult {
  ok: boolean;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  file: string;
  line: number;
  /** True when SyncTeX could only give an approximate position for the line. */
  approximate: boolean;
  /** True when the referenced build no longer matches the current source fingerprint. */
  stale?: boolean;
  /** Machine-readable reason when ok=false (e.g. "source-changed", "no-match"). */
  reason?: string;
  message?: string;
  jobFingerprint?: string;
  currentFingerprint?: string;
}

export interface SyncReverseRequest {
  projectId: string;
  jobId: string;
  page: number;
  x: number;
  y: number;
}

export interface SyncReverseResult {
  ok: boolean;
  file: string;
  line: number;
  column?: number;
  /** True when the referenced build no longer matches the current source fingerprint. */
  stale?: boolean;
  reason?: string;
  message?: string;
  jobFingerprint?: string;
  currentFingerprint?: string;
}

/* ----------------------------- Auth / errors ----------------------------- */

export interface AuthResponse {
  token: string;
  expiresAt: string;
  service: {
    name: string;
    version: string;
    protocol: number;
    port: number;
  };
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
  };
}
