import type { Document, ProjectFileAsset } from '@/types';
import {
  extensionOf,
  fileKindFromPath,
  isBinaryKind,
  isTextKind,
  validateProjectPath,
} from '@shared/fileTypes';

/* ============================================================
 * Pure helpers for the project file explorer: tree building,
 * path validation, path helpers, asset reference detection and
 * persisted folder collapse state. Kept free of React/store
 * imports so they can be unit-tested in isolation.
 * ============================================================ */

export type FileEntryIconKind = 'tex' | 'bib' | 'md' | 'code' | 'text' | 'image' | 'pdf' | 'svg';

export interface FileTreeLeaf {
  type: 'file';
  key: string;
  path: string;
  name: string;
  icon: FileEntryIconKind;
  doc?: Document;
  asset?: ProjectFileAsset;
  /** True when this document is the resolved main LaTeX entry. */
  main: boolean;
  /** True for generated Smart Table mirrors (doc.generated or under tables/). */
  generated: boolean;
  /** Source file shown in the generated tooltip (e.g. main.tex). */
  generatedFrom?: string;
}

export interface FileTreeFolder {
  type: 'folder';
  key: string;
  path: string;
  name: string;
  children: FileTreeNode[];
  /** Number of descendant files (documents + assets). */
  count: number;
}

export type FileTreeNode = FileTreeFolder | FileTreeLeaf;

export function fileNameOf(filePath: string): string {
  const parts = filePath.split('/');
  return parts[parts.length - 1] || filePath;
}

export function dirOfPath(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx >= 0 ? filePath.slice(0, idx) : '';
}

/** Ancestor folder paths of a file path, outermost first: a/b/c.tex -> [a, a/b]. */
export function ancestorFolders(filePath: string): string[] {
  const parts = filePath.split('/');
  parts.pop();
  const out: string[] = [];
  let acc = '';
  for (const part of parts) {
    if (!part) continue;
    acc = acc ? acc + '/' + part : part;
    out.push(acc);
  }
  return out;
}

export function iconKindForDoc(doc: Document): FileEntryIconKind {
  switch (doc.kind) {
    case 'bib':
      return 'bib';
    case 'markdown':
      return 'md';
    case 'cls':
    case 'sty':
      return 'code';
    case 'bst':
    case 'text':
      return 'text';
    case 'tex':
    case 'figure-tex':
    case 'table-tex':
    default:
      return 'tex';
  }
}

export function iconKindForAsset(asset: ProjectFileAsset): FileEntryIconKind {
  if (asset.kind === 'pdf') return 'pdf';
  if (asset.kind === 'svg') return 'svg';
  return 'image';
}

export function isGeneratedDoc(doc: Document): boolean {
  return Boolean(doc.generated) || doc.path.startsWith('tables/');
}

export function generatedFromSource(doc: Document): string | undefined {
  if (!isGeneratedDoc(doc)) return undefined;
  const from = doc.generatedFrom ?? '';
  const source = from.split('#')[0]?.trim();
  return source || 'main.tex';
}

export function isMainTexPath(filePath: string): boolean {
  return /\.tex$/i.test(filePath);
}

function compareNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

function compareLeaves(a: FileTreeLeaf, b: FileTreeLeaf): number {
  // Main entry first, then alphabetical by name, then by full path.
  if (a.main !== b.main) return a.main ? -1 : 1;
  const byName = compareNames(a.name, b.name);
  if (byName !== 0) return byName;
  return compareNames(a.path, b.path);
}

interface FolderBuilder {
  name: string;
  path: string;
  folders: Map<string, FolderBuilder>;
  files: FileTreeLeaf[];
}

function countLeaves(nodes: FileTreeNode[]): number {
  let total = 0;
  for (const node of nodes) {
    if (node.type === 'folder') total += node.count;
    else total += 1;
  }
  return total;
}

function finalizeFolder(builder: FolderBuilder): FileTreeNode[] {
  const folders: FileTreeFolder[] = Array.from(builder.folders.values())
    .sort((a, b) => compareNames(a.name, b.name))
    .map((folder) => {
      const children = finalizeFolder(folder);
      return {
        type: 'folder' as const,
        key: 'dir:' + folder.path,
        path: folder.path,
        name: folder.name,
        children,
        count: countLeaves(children),
      };
    });
  const files = [...builder.files].sort(compareLeaves);
  return [...folders, ...files];
}

/**
 * Build a nested tree from documents (text files) and binary file assets.
 * Folders sort before files; folder counts include nested descendants.
 * @param mainDocId id of the resolved main entry document (shows the Main badge).
 */
export function buildFileTree(
  docs: Document[],
  assets: ProjectFileAsset[],
  mainDocId?: string | null,
): FileTreeNode[] {
  const root: FolderBuilder = { name: '', path: '', folders: new Map(), files: [] };

  const insert = (leaf: FileTreeLeaf) => {
    const segments = leaf.path.split('/').filter(Boolean);
    segments.pop();
    let current = root;
    let acc = '';
    for (const segment of segments) {
      acc = acc ? acc + '/' + segment : segment;
      let next = current.folders.get(segment);
      if (!next) {
        next = { name: segment, path: acc, folders: new Map(), files: [] };
        current.folders.set(segment, next);
      }
      current = next;
    }
    current.files.push(leaf);
  };

  for (const doc of docs) {
    insert({
      type: 'file',
      key: 'doc:' + doc.id,
      path: doc.path,
      name: doc.name || fileNameOf(doc.path),
      icon: iconKindForDoc(doc),
      doc,
      main: Boolean(mainDocId) && doc.id === mainDocId && isMainTexPath(doc.path),
      generated: isGeneratedDoc(doc),
      generatedFrom: generatedFromSource(doc),
    });
  }
  for (const asset of assets) {
    insert({
      type: 'file',
      key: 'asset:' + asset.path,
      path: asset.path,
      name: fileNameOf(asset.path),
      icon: iconKindForAsset(asset),
      asset,
      main: false,
      generated: false,
    });
  }
  return finalizeFolder(root);
}

/* ----------------------------- validation ----------------------------- */

export type FilePathErrorKey =
  | 'empty'
  | 'too-long'
  | 'invalid-chars'
  | 'absolute'
  | 'drive'
  | 'unsafe-segment'
  | 'unsafe-chars'
  | 'unsupported-ext'
  | 'text-only'
  | 'asset-only'
  | 'main-must-tex'
  | 'exists'
  | 'same';

const REASON_TO_ERROR: Record<string, FilePathErrorKey> = {
  'empty-path': 'empty',
  'path-too-long': 'too-long',
  'invalid-characters': 'invalid-chars',
  'absolute-path': 'absolute',
  'drive-letter': 'drive',
  'unsafe-segment': 'unsafe-segment',
  'unsafe-characters': 'unsafe-chars',
  'unsupported-extension': 'unsupported-ext',
};

export type FilePathMode = 'create' | 'rename-doc' | 'rename-asset';

export interface ValidateFilePathOptions {
  mode: FilePathMode;
  /** Existing project paths (documents + assets); compared case-insensitively. */
  existingPaths?: Iterable<string>;
  /** Current path for rename modes (excluded from duplicate detection). */
  currentPath?: string;
  /** True when renaming the main entry document. */
  isMain?: boolean;
}

export interface ValidateFilePathResult {
  ok: boolean;
  path?: string;
  errorKey?: FilePathErrorKey;
  existingPath?: string;
}

/**
 * Validate a project-relative path for create/rename using the shared
 * validateProjectPath rules plus mode-specific constraints (text vs asset,
 * main entry must stay .tex, duplicates, unchanged path).
 */
export function validateFilePath(input: string, options: ValidateFilePathOptions): ValidateFilePathResult {
  const base = validateProjectPath(input);
  if (!base.ok || !base.path) {
    return { ok: false, errorKey: REASON_TO_ERROR[base.reason ?? ''] ?? 'unsupported-ext' };
  }
  const path = base.path;
  const kind = fileKindFromPath(path);
  if (options.mode === 'create' || options.mode === 'rename-doc') {
    if (!isTextKind(kind)) return { ok: false, path, errorKey: 'text-only' };
    if (options.mode === 'rename-doc' && options.isMain && !isMainTexPath(path)) {
      return { ok: false, path, errorKey: 'main-must-tex' };
    }
  } else if (!isBinaryKind(kind)) {
    return { ok: false, path, errorKey: 'asset-only' };
  }
  if ((options.mode === 'rename-doc' || options.mode === 'rename-asset') && options.currentPath && path === options.currentPath) {
    return { ok: false, path, errorKey: 'same' };
  }
  if (options.existingPaths) {
    const lower = path.toLowerCase();
    const currentLower = options.currentPath?.toLowerCase();
    for (const existing of options.existingPaths) {
      if (existing.toLowerCase() === lower && existing.toLowerCase() !== currentLower) {
        return { ok: false, path, errorKey: 'exists', existingPath: existing };
      }
    }
  }
  return { ok: true, path };
}

/** Best-effort folder preview for the create/rename hint (never trusted for writes). */
export function previewFolders(input: string): string[] {
  const normalized = String(input ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized || normalized.includes('..')) return [];
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length <= 1) return [];
  parts.pop();
  const folders: string[] = [];
  let acc = '';
  for (const part of parts) {
    acc = acc ? acc + '/' + part : part;
    folders.push(acc);
  }
  return folders;
}

/* ----------------------------- misc helpers ----------------------------- */

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return (kb < 10 ? kb.toFixed(1) : Math.round(kb).toString()) + ' KB';
  }
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

/**
 * Find text documents that appear to reference a binary asset. Used for the
 * delete confirmation warning. Matches the full path or file name with its
 * extension anywhere, and extension-less references (e.g. \includegraphics{figures/architecture})
 * only inside LaTeX file-argument commands, to avoid false positives on short
 * basenames such as doc.pdf / fig.pdf.
 */
export function findAssetReferences(docs: Document[], assetPath: string): Document[] {
  const base = fileNameOf(assetPath);
  const noExtPath = assetPath.replace(/\.[^./]+$/, '');
  const noExtBase = base.replace(/\.[^.]+$/, '');
  const fileArgRe = /\\(?:includegraphics|includepdf|input|include|bibliography|addbibresource|usepackage|documentclass)\*?(?:\[[^\]]*\])?\{([^}]+)\}/g;
  return docs.filter((doc) => {
    const content = doc.content;
    if (!content) return false;
    if (content.includes(assetPath)) return true;
    // Basename with an extension is specific enough to match anywhere (e.g. 'chart.png').
    if (base.includes('.') && content.includes(base)) return true;
    fileArgRe.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = fileArgRe.exec(content)) !== null) {
      for (const rawArg of match[1].split(',')) {
        const arg = rawArg.trim().replace(/^"|"$/g, '');
        if (!arg) continue;
        if (arg === assetPath || arg === base) return true;
        if (arg === noExtPath || arg === noExtBase || arg.endsWith('/' + noExtBase)) return true;
      }
    }
    return false;
  });
}

export function skipReasonKey(reason: string): string {
  switch (reason) {
    case 'junk':
      return 'files.skip.junk';
    case 'unsupported-extension':
      return 'files.skip.unsupported';
    case 'duplicate':
      return 'files.skip.duplicate';
    case 'file-too-large':
    case 'project-too-large':
      return 'files.skip.tooLarge';
    case 'invalid-path':
    case 'unsafe-segment':
    case 'absolute-path':
    case 'drive-letter':
    case 'unsafe-characters':
    case 'invalid-characters':
    case 'path-too-long':
      return 'files.skip.invalid';
    default:
      return 'files.skip.other';
  }
}

/* ----------------------------- folder collapse persistence ----------------------------- */

const COLLAPSED_PREFIX = 'eastex.files.collapsed.';

export function loadCollapsedFolders(projectId: string): string[] {
  try {
    const raw = localStorage.getItem(COLLAPSED_PREFIX + projectId);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    /* localStorage unavailable or corrupted -> default expanded */
  }
  return [];
}

export function saveCollapsedFolders(projectId: string, paths: Iterable<string>): void {
  try {
    localStorage.setItem(COLLAPSED_PREFIX + projectId, JSON.stringify(Array.from(paths)));
  } catch {
    /* ignore persistence errors */
  }
}

export function extensionForPath(filePath: string): string {
  return extensionOf(filePath);
}
