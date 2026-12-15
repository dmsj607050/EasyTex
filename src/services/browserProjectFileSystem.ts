import { strToU8, unzipSync, zipSync, strFromU8 } from 'fflate';
import type {
  ImportFileInput,
  ImportFilesResult,
  ProjectFileEntry,
  WriteFileRequest,
} from '@shared/contracts';
import {
  MAX_BINARY_FILE_BYTES,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_FILES,
  MAX_PROJECT_BYTES,
  MAX_TEXT_FILE_BYTES,
  extensionOf,
  fileKindFromPath,
  isSupportedProjectPath,
  isTextKind,
  mimeFromPath,
  normalizeProjectPath,
  validateProjectPath,
} from '@shared/fileTypes';
import type { ProjectFileSystem } from './projectFileSystem';
import { FALLBACK_MARKER_KEY, FALLBACK_PROJECT_KEY_PREFIX } from '@/lib/fallbackReconcile';

interface StoredFile {
  path: string;
  text?: string;
  base64?: string;
  updatedAt: string;
  /** True when the file was auto-written from a seed asset (ensureSeedAssets). */
  seeded?: boolean;
}

interface StoredProject {
  version: 1;
  files: Record<string, StoredFile>;
}

/**
 * Marker for an offline/fallback session (local service unavailable). It records
 * when the earliest browser-fallback session started so the next local boot can
 * tell whether disk files were untouched while offline edits were made.
 */
export interface FallbackSessionMarker {
  version: 1;
  startedAt: string;
  sessionId: string;
  build: string;
}

/** Snapshot of one browser-fallback file used by the reconciliation executor. */
export interface BrowserFallbackFileRecord {
  path: string;
  updatedAt: string;
  text?: string;
  base64?: string;
  seeded?: boolean;
}

export interface BrowserFallbackProjectRecord {
  projectId: string;
  files: BrowserFallbackFileRecord[];
}

function storage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    /* storage blocked */
  }
  return null;
}

function storageKey(projectId: string): string {
  return FALLBACK_PROJECT_KEY_PREFIX + projectId;
}

function readProject(projectId: string): StoredProject {
  try {
    const ls = storage();
    const raw = ls ? ls.getItem(storageKey(projectId)) : null;
    if (!raw) return { version: 1, files: {} };
    const parsed = JSON.parse(raw) as StoredProject;
    if (parsed?.version === 1 && parsed.files && typeof parsed.files === 'object') return parsed;
  } catch {
    /* corrupted -> empty */
  }
  return { version: 1, files: {} };
}

function writeProject(projectId: string, project: StoredProject): void {
  try {
    const ls = storage();
    if (!ls) throw new Error('Browser storage is unavailable.');
    ls.setItem(storageKey(projectId), JSON.stringify(project));
  } catch {
    throw new Error('Browser storage is full. Export the project or connect the local service for real files.');
  }
}

/* ----------------------------- fallback session marker + helpers ----------------------------- */

function appBuildLabel(): string {
  try {
    const env = (import.meta as unknown as { env?: Record<string, unknown> }).env;
    const value = env?.VITE_APP_BUILD ?? env?.VITE_APP_VERSION;
    if (typeof value === 'string' && value.trim()) return value.trim();
  } catch {
    /* ignore */
  }
  return 'v0.3';
}

function randomSessionId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID().replace(/-/g, '').slice(0, 8);
    }
  } catch {
    /* ignore */
  }
  return Math.random().toString(36).slice(2, 10).padEnd(8, '0');
}

/** Read the persisted fallback-session marker (null when none/invalid). */
export function readFallbackMarker(): FallbackSessionMarker | null {
  try {
    const ls = storage();
    if (!ls) return null;
    const raw = ls.getItem(FALLBACK_MARKER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<FallbackSessionMarker>;
    if (parsed && parsed.version === 1 && typeof parsed.startedAt === 'string' && Number.isFinite(Date.parse(parsed.startedAt))) {
      return {
        version: 1,
        startedAt: parsed.startedAt,
        sessionId: typeof parsed.sessionId === 'string' && parsed.sessionId ? parsed.sessionId : 'session',
        build: typeof parsed.build === 'string' && parsed.build ? parsed.build : 'unknown',
      };
    }
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * Ensure a fallback-session marker exists. The first offline activation fixes
 * `startedAt`; later activations keep the earliest start so disk-untouched
 * detection keeps working across multiple offline sessions.
 */
export function markFallbackSession(): FallbackSessionMarker | null {
  const existing = readFallbackMarker();
  if (existing) return existing;
  const marker: FallbackSessionMarker = {
    version: 1,
    startedAt: new Date().toISOString(),
    sessionId: randomSessionId(),
    build: appBuildLabel(),
  };
  try {
    const ls = storage();
    if (!ls) return null;
    ls.setItem(FALLBACK_MARKER_KEY, JSON.stringify(marker));
    return marker;
  } catch {
    return null;
  }
}

export function clearFallbackMarker(): void {
  try {
    storage()?.removeItem(FALLBACK_MARKER_KEY);
  } catch {
    /* ignore */
  }
}

/** Project ids that currently have a key in browser fallback storage (sorted). */
export function listFallbackProjects(): string[] {
  const ls = storage();
  if (!ls) return [];
  const ids: string[] = [];
  try {
    for (let i = 0; i < ls.length; i += 1) {
      const key = ls.key(i);
      if (!key || !key.startsWith(FALLBACK_PROJECT_KEY_PREFIX)) continue;
      const projectId = key.slice(FALLBACK_PROJECT_KEY_PREFIX.length);
      if (projectId) ids.push(projectId);
    }
  } catch {
    /* ignore */
  }
  return ids.sort();
}

/** Browser-fallback files for one project (unsorted storage order -> sorted by path). */
export function listFallbackFiles(projectId: string): BrowserFallbackFileRecord[] {
  const project = readProject(projectId);
  return Object.values(project.files)
    .filter((file) => file && typeof file.path === 'string')
    .map((file) => ({
      path: file.path,
      updatedAt: typeof file.updatedAt === 'string' ? file.updatedAt : '',
      ...(typeof file.text === 'string' ? { text: file.text } : {}),
      ...(typeof file.base64 === 'string' ? { base64: file.base64 } : {}),
      ...(file.seeded ? { seeded: true } : {}),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** All non-empty browser-fallback projects. */
export function listFallbackData(): BrowserFallbackProjectRecord[] {
  const out: BrowserFallbackProjectRecord[] = [];
  for (const projectId of listFallbackProjects()) {
    const files = listFallbackFiles(projectId);
    if (files.length > 0) out.push({ projectId, files });
  }
  return out;
}

export function hasFallbackData(): boolean {
  return listFallbackProjects().some((projectId) => Object.keys(readProject(projectId).files).length > 0);
}

/** Remove a single reconciled browser file copy; drops the project key when empty. */
export function removeFallbackFile(projectId: string, filePath: string): boolean {
  try {
    const ls = storage();
    if (!ls) return false;
    const project = readProject(projectId);
    if (!Object.prototype.hasOwnProperty.call(project.files, filePath)) return true;
    delete project.files[filePath];
    if (Object.keys(project.files).length === 0) ls.removeItem(storageKey(projectId));
    else ls.setItem(storageKey(projectId), JSON.stringify(project));
    return true;
  } catch {
    return false;
  }
}

/** Drop all browser-fallback copies for one project (used by purge/delete). */
export function clearFallbackProject(projectId: string): void {
  try {
    storage()?.removeItem(storageKey(projectId));
  } catch {
    /* ignore */
  }
}

/** Drop every browser-fallback project copy and the session marker (used by demo reset). */
export function clearFallbackData(): void {
  const ls = storage();
  if (ls) {
    for (const projectId of listFallbackProjects()) {
      try {
        ls.removeItem(storageKey(projectId));
      } catch {
        /* ignore */
      }
    }
  }
  clearFallbackMarker();
}

/** Mark a file as an auto-seeded asset copy so reconciliation never treats it as an offline edit. */
export function markFallbackSeedFile(projectId: string, filePath: string): void {
  try {
    const project = readProject(projectId);
    const file = project.files[filePath];
    if (!file || file.seeded) return;
    file.seeded = true;
    writeProject(projectId, project);
  } catch {
    /* ignore */
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
  }
  return btoa(binary);
}

function fromBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toEntry(file: StoredFile, includeText = false): ProjectFileEntry {
  const kind = fileKindFromPath(file.path);
  const textKind = isTextKind(kind);
  const binarySize = file.base64 ? Math.floor(file.base64.length * 0.75) : 0;
  return {
    path: file.path,
    kind,
    mime: mimeFromPath(file.path),
    size: textKind ? new TextEncoder().encode(file.text ?? '').length : binarySize,
    encoding: textKind ? 'utf8' : 'base64',
    updatedAt: file.updatedAt,
    ...(includeText && textKind ? { text: file.text ?? '' } : {}),
  };
}

function estimateSize(project: StoredProject): number {
  let total = 0;
  for (const file of Object.values(project.files)) {
    total += file.text ? new TextEncoder().encode(file.text).length : file.base64 ? Math.floor(file.base64.length * 0.75) : 0;
  }
  return total;
}

export const browserProjectFileSystem: ProjectFileSystem = {
  id: 'browser',
  label: 'Browser storage (fallback)',
  persistent: true,
  supportsCompile: false,

  async listFiles(projectId, options) {
    const project = readProject(projectId);
    return Object.values(project.files)
      .filter((file) => isSupportedProjectPath(file.path))
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((file) => toEntry(file, options?.includeText));
  },

  async readTextFile(projectId, filePath) {
    const project = readProject(projectId);
    const file = project.files[filePath];
    if (!file) throw new Error('File not found: ' + filePath);
    if (typeof file.text !== 'string') throw new Error('File is not a text file: ' + filePath);
    return file.text;
  },

  async readAssetBlob(projectId, filePath) {
    const project = readProject(projectId);
    const file = project.files[filePath];
    if (!file) throw new Error('File not found: ' + filePath);
    if (file.base64) return new Blob([fromBase64(file.base64) as unknown as BlobPart], { type: mimeFromPath(filePath) });
    return new Blob([file.text ?? ''], { type: mimeFromPath(filePath) });
  },

  async writeFile(projectId, input: WriteFileRequest) {
    markFallbackSession();
    const validation = validateProjectPath(input.path);
    if (!validation.ok || !validation.path) throw new Error('Invalid path or unsupported file type.');
    const rel = validation.path;
    const kind = fileKindFromPath(rel);
    const textKind = isTextKind(kind);
    const project = readProject(projectId);
    const now = new Date().toISOString();
    let nextFile: StoredFile;
    if (textKind) {
      if (typeof input.text !== 'string') throw new Error('Text content is required for ' + rel);
      if (new TextEncoder().encode(input.text).length > MAX_TEXT_FILE_BYTES) throw new Error('Text file is too large.');
      nextFile = { path: rel, text: input.text, updatedAt: now };
    } else {
      if (typeof input.base64 !== 'string') throw new Error('Binary content is required for ' + rel);
      const bytes = fromBase64(input.base64);
      if (bytes.length > MAX_BINARY_FILE_BYTES) throw new Error('Binary file is too large.');
      nextFile = { path: rel, base64: input.base64, updatedAt: now };
    }
    const previous = project.files[rel];
    const prevSize = previous ? (previous.text ? new TextEncoder().encode(previous.text).length : previous.base64 ? Math.floor(previous.base64.length * 0.75) : 0) : 0;
    const nextSize = nextFile.text ? new TextEncoder().encode(nextFile.text).length : Math.floor((nextFile.base64 ?? '').length * 0.75);
    if (estimateSize(project) - prevSize + nextSize > MAX_PROJECT_BYTES) throw new Error('Project exceeds browser storage limit. Export or use the local service.');
    project.files[rel] = nextFile;
    writeProject(projectId, project);
    return toEntry(nextFile, false);
  },

  async deleteFile(projectId, filePath) {
    const project = readProject(projectId);
    if (!project.files[filePath]) throw new Error('File not found: ' + filePath);
    delete project.files[filePath];
    writeProject(projectId, project);
  },

  async renameFile(projectId, from, to) {
    markFallbackSession();
    const targetValidation = validateProjectPath(to);
    if (!targetValidation.ok || !targetValidation.path) throw new Error('Invalid target path or unsupported file type.');
    const target = targetValidation.path;
    const project = readProject(projectId);
    const source = project.files[from];
    if (!source) throw new Error('File not found: ' + from);
    if (from === target) return toEntry(source, false);
    if (project.files[target]) throw new Error('Target path already exists: ' + target);
    delete project.files[from];
    const next: StoredFile = { ...source, path: target, updatedAt: new Date().toISOString() };
    project.files[target] = next;
    writeProject(projectId, project);
    return toEntry(next, false);
  },

  async importFiles(projectId, files: ImportFileInput[]) {
    markFallbackSession();
    if (files.length > MAX_IMPORT_FILES) throw new Error('Too many files to import.');
    let totalPayload = 0;
    for (const file of files) {
      totalPayload += file.text ? new TextEncoder().encode(file.text).length : file.base64 ? Math.floor(file.base64.length * 0.75) : 0;
    }
    if (totalPayload > MAX_IMPORT_BYTES) throw new Error('Import payload is too large.');
    const project = readProject(projectId);
    const imported: ProjectFileEntry[] = [];
    const skipped: Array<{ path: string; reason: string }> = [];
    const seen = new Set<string>();
    const now = new Date().toISOString();
    for (const raw of files) {
      const normalized = normalizeProjectPath(raw.path || '');
      if (normalized.startsWith('.') || normalized.includes('__MACOSX') || normalized.includes('.DS_Store')) {
        skipped.push({ path: raw.path, reason: 'junk' });
        continue;
      }
      const validation = validateProjectPath(raw.path || '');
      if (!validation.ok || !validation.path) {
        skipped.push({ path: raw.path, reason: validation.reason ?? 'invalid-path' });
        continue;
      }
      const rel = validation.path;
      if (seen.has(rel.toLowerCase())) {
        skipped.push({ path: raw.path, reason: 'duplicate' });
        continue;
      }
      seen.add(rel.toLowerCase());
      const kind = fileKindFromPath(rel);
      if (isTextKind(kind)) {
        if (typeof raw.text !== 'string') {
          skipped.push({ path: raw.path, reason: 'text-required' });
          continue;
        }
        project.files[rel] = { path: rel, text: raw.text, updatedAt: now };
      } else {
        if (typeof raw.base64 !== 'string') {
          skipped.push({ path: raw.path, reason: 'base64-required' });
          continue;
        }
        let bytes: Uint8Array;
        try {
          bytes = fromBase64(raw.base64);
        } catch {
          skipped.push({ path: raw.path, reason: 'invalid-content' });
          continue;
        }
        if (bytes.length > MAX_BINARY_FILE_BYTES) {
          skipped.push({ path: raw.path, reason: 'file-too-large' });
          continue;
        }
        project.files[rel] = { path: rel, base64: raw.base64, updatedAt: now };
      }
      imported.push(toEntry(project.files[rel], false));
    }
    if (estimateSize(project) > MAX_PROJECT_BYTES) {
      throw new Error('Project exceeds browser storage limit. Connect the local service for larger projects.');
    }
    writeProject(projectId, project);
    return { imported, skipped };
  },

  async exportZip(projectId, filename) {
    const project = readProject(projectId);
    const entries: Record<string, Uint8Array> = {};
    for (const file of Object.values(project.files)) {
      if (!isSupportedProjectPath(file.path)) continue;
      entries[file.path] = file.base64 ? fromBase64(file.base64) : strToU8(file.text ?? '');
    }
    const zipped = zipSync(entries, { level: 6 });
    const safeName = (filename || projectId).replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 80) || 'eastex-project';
    return {
      filename: safeName.endsWith('.zip') ? safeName : safeName + '.zip',
      blob: new Blob([zipped], { type: 'application/zip' }),
      count: Object.keys(entries).length,
    };
  },

  async deleteProject(projectId) {
    clearFallbackProject(projectId);
  },
};

/** Helpers used by the import dialog to unpack .zip files in the browser. */
export function unzipProjectArchive(bytes: Uint8Array): ImportFileInput[] {
  const entries = unzipSync(bytes);
  const files: ImportFileInput[] = [];
  for (const [rawPath, data] of Object.entries(entries)) {
    if (rawPath.endsWith('/')) continue;
    const path = normalizeProjectPath(rawPath);
    if (!validateProjectPath(path).ok) continue;
    const kind = fileKindFromPath(path);
    if (isTextKind(kind)) {
      files.push({ path, text: strFromU8(data) });
    } else {
      files.push({ path, base64: toBase64(data) });
    }
  }
  return files;
}

export function extensionOfPath(path: string): string {
  return extensionOf(path);
}
