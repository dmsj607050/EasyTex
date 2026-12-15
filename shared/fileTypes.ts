import type { DiagnosticCategory, LatexEngine, ProjectFileKind } from './contracts';

/* Allowed project file extensions, shared by import validation and the UI. */
export const TEXT_EXTENSIONS = ['tex', 'bib', 'cls', 'sty', 'bst', 'md', 'txt'] as const;
export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg'] as const;
export const ASSET_EXTENSIONS = ['pdf', 'svg'] as const;
export const SUPPORTED_EXTENSIONS = [...TEXT_EXTENSIONS, ...IMAGE_EXTENSIONS, ...ASSET_EXTENSIONS] as const;

export const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_BINARY_FILE_BYTES = 15 * 1024 * 1024;
export const MAX_FILE_BYTES = 15 * 1024 * 1024;
export const MAX_PROJECT_BYTES = 60 * 1024 * 1024;
export const MAX_IMPORT_BYTES = 50 * 1024 * 1024;
export const MAX_IMPORT_FILES = 200;
export const DEFAULT_TIMEOUT_MS = 60_000;
export const MIN_TIMEOUT_MS = 5_000;
export const MAX_TIMEOUT_MS = 180_000;
export const MAX_CONCURRENT_JOBS = 2;

export function extensionOf(filePath: string): string {
  const base = filePath.split('/').pop() ?? '';
  const idx = base.lastIndexOf('.');
  return idx >= 0 ? base.slice(idx + 1).toLowerCase() : '';
}

export function isSupportedProjectPath(filePath: string): boolean {
  return (SUPPORTED_EXTENSIONS as readonly string[]).includes(extensionOf(filePath));
}

export function fileKindFromPath(filePath: string): ProjectFileKind {
  const ext = extensionOf(filePath);
  if (ext === 'tex') return 'tex';
  if (ext === 'bib') return 'bib';
  if (ext === 'cls') return 'cls';
  if (ext === 'sty') return 'sty';
  if (ext === 'bst') return 'bst';
  if (ext === 'md') return 'md';
  if (ext === 'txt') return 'txt';
  if (ext === 'png' || ext === 'jpg' || ext === 'jpeg') return 'image';
  if (ext === 'pdf') return 'pdf';
  if (ext === 'svg') return 'svg';
  return 'other';
}

export function mimeFromPath(filePath: string): string {
  const ext = extensionOf(filePath);
  switch (ext) {
    case 'pdf':
      return 'application/pdf';
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'svg':
      return 'image/svg+xml';
    case 'md':
      return 'text/markdown; charset=utf-8';
    case 'bib':
      return 'text/x-bibtex; charset=utf-8';
    case 'tex':
    case 'cls':
    case 'sty':
    case 'bst':
    case 'txt':
      return 'text/plain; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

export function isTextKind(kind: ProjectFileKind): boolean {
  return kind === 'tex' || kind === 'bib' || kind === 'cls' || kind === 'sty' || kind === 'bst' || kind === 'md' || kind === 'txt';
}

export function isBinaryKind(kind: ProjectFileKind): boolean {
  return kind === 'image' || kind === 'pdf' || kind === 'svg';
}

/** Normalize a user/zip supplied path to POSIX form and strip leading ./ */
export function normalizeProjectPath(input: string): string {
  return input.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/g, '');
}

export interface PathValidationResult {
  ok: boolean;
  path?: string;
  reason?: string;
}

/**
 * Validate a project-relative path. Rejects absolute paths, drive letters,
 * traversal segments, NUL/control characters, and unsupported extensions.
 */
export function validateProjectPath(input: string, options?: { allowUnsupported?: boolean }): PathValidationResult {
  const raw = String(input ?? '');
  if (!raw.trim()) return { ok: false, reason: 'empty-path' };
  if (raw.length > 240) return { ok: false, reason: 'path-too-long' };
  if (/[\u0000-\u001f\u007f]/.test(raw)) return { ok: false, reason: 'invalid-characters' };
  const normalized = normalizeProjectPath(raw);
  if (!normalized) return { ok: false, reason: 'empty-path' };
  if (normalized.startsWith('/')) return { ok: false, reason: 'absolute-path' };
  if (/^[a-zA-Z]:/.test(normalized)) return { ok: false, reason: 'drive-letter' };
  const segments = normalized.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) return { ok: false, reason: 'unsafe-segment' };
  if (segments.some((seg) => seg.startsWith('~') || seg.includes('\\'))) return { ok: false, reason: 'unsafe-segment' };
  if (segments.some((seg) => /[<>:"|?*]/.test(seg))) return { ok: false, reason: 'unsafe-characters' };
  if (segments.some((seg) => seg.endsWith('.') || seg.endsWith(' ') || seg.startsWith(' '))) return { ok: false, reason: 'unsafe-characters' };
  if (!options?.allowUnsupported && !isSupportedProjectPath(normalized)) return { ok: false, reason: 'unsupported-extension' };
  return { ok: true, path: normalized };
}

/** Detect the most likely main LaTeX entry from project file paths (+ optional contents). */
export function detectMainFile(
  paths: string[],
  contents?: Record<string, string> | Map<string, string>,
): string | null {
  const texPaths = paths.filter((p) => extensionOf(p) === 'tex');
  if (texPaths.length === 0) return null;
  const getContent = (p: string): string => {
    if (!contents) return '';
    if (contents instanceof Map) return contents.get(p) ?? '';
    return contents[p] ?? '';
  };
  const withDocumentClass = texPaths.filter((p) => {
    const content = getContent(p);
    return content ? /\\documentclass\b/.test(content) : false;
  });
  const preferredNames = ['main.tex', 'paper.tex', 'ms.tex', 'manuscript.tex', 'article.tex'];
  const rootPreferred = preferredNames
    .map((name) => texPaths.find((p) => p === name))
    .filter((p): p is string => Boolean(p));
  if (rootPreferred.length) {
    // If a root main.tex exists, prefer it; otherwise prefer a root entry with \documentclass.
    const main = rootPreferred[0];
    if (main === 'main.tex') return main;
    if (withDocumentClass.includes(main) || !getContent(main)) return main;
  }
  const candidates = withDocumentClass.length ? withDocumentClass : texPaths;
  const sorted = [...candidates].sort((a, b) => {
    const da = a.split('/').length;
    const db = b.split('/').length;
    if (da !== db) return da - db;
    return a.localeCompare(b);
  });
  const rootEntry = sorted.find((p) => !p.includes('/'));
  return rootEntry ?? sorted[0] ?? null;
}

export function engineLabel(engine: LatexEngine): string {
  switch (engine) {
    case 'pdflatex':
      return 'pdfLaTeX';
    case 'xelatex':
      return 'XeLaTeX';
    case 'lualatex':
      return 'LuaLaTeX';
  }
}

export function categoryLabelKey(category: DiagnosticCategory): string {
  return 'latex.diag.category.' + category;
}
