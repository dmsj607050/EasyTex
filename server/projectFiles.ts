import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { zipSync } from 'fflate';
import type {
  ImportFileInput,
  ImportFilesResult,
  ProjectFileEntry,
  ProjectFileKind,
  WriteFileRequest,
} from '../shared/contracts';
import {
  MAX_BINARY_FILE_BYTES,
  MAX_FILE_BYTES,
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
} from '../shared/fileTypes';
import { ApiError, getProjectRoot, removeEmptyParents, resolveProjectFilePath, toPosix, walkFiles } from './paths';

function nowIso(): string {
  return new Date().toISOString();
}

export function projectDirExists(dataDir: string, projectId: string): boolean {
  return fs.existsSync(getProjectRoot(dataDir, projectId));
}

export function ensureProjectDir(dataDir: string, projectId: string): string {
  const root = getProjectRoot(dataDir, projectId);
  fs.mkdirSync(root, { recursive: true });
  return root;
}

function entryFromDisk(root: string, abs: string, rel: string, includeText = false): ProjectFileEntry | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(abs);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  const kind: ProjectFileKind = fileKindFromPath(rel);
  const textKind = isTextKind(kind);
  const entry: ProjectFileEntry = {
    path: rel,
    kind,
    mime: mimeFromPath(rel),
    size: stat.size,
    encoding: textKind ? 'utf8' : 'base64',
    updatedAt: stat.mtime.toISOString(),
  };
  if (includeText && textKind && stat.size <= MAX_TEXT_FILE_BYTES) {
    try {
      entry.text = fs.readFileSync(abs, 'utf8');
    } catch {
      entry.text = undefined;
    }
  }
  return entry;
}

export function listProjectFiles(dataDir: string, projectId: string, includeText = false): ProjectFileEntry[] {
  const root = getProjectRoot(dataDir, projectId);
  if (!fs.existsSync(root)) return [];
  const files: ProjectFileEntry[] = [];
  for (const file of walkFiles(root)) {
    if (!isSupportedProjectPath(file.rel)) continue;
    const entry = entryFromDisk(root, file.abs, file.rel, includeText);
    if (entry) files.push(entry);
  }
  return files;
}

export function projectTotalBytes(dataDir: string, projectId: string): number {
  const root = getProjectRoot(dataDir, projectId);
  if (!fs.existsSync(root)) return 0;
  return walkFiles(root).reduce((sum, file) => sum + file.size, 0);
}

function decodeBase64Strict(base64: string): Buffer {
  const cleaned = base64.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 !== 0) {
    throw new ApiError(400, 'invalid-base64', 'Binary file payload is not valid base64.');
  }
  return Buffer.from(cleaned, 'base64');
}

export function writeProjectFile(dataDir: string, projectId: string, input: WriteFileRequest): ProjectFileEntry {
  const { rel, abs, root } = resolveProjectFilePath(dataDir, projectId, input.path);
  const kind = fileKindFromPath(rel);
  const textKind = isTextKind(kind);
  let data: Buffer;
  if (textKind) {
    if (typeof input.text !== 'string') {
      throw new ApiError(400, 'text-required', 'Text content is required for ' + rel + '.');
    }
    if (input.text.includes('\u0000')) throw new ApiError(400, 'invalid-text', 'Text content contains NUL bytes.');
    data = Buffer.from(input.text, 'utf8');
    if (data.length > MAX_TEXT_FILE_BYTES) {
      throw new ApiError(413, 'file-too-large', 'Text file exceeds ' + Math.round(MAX_TEXT_FILE_BYTES / 1024) + ' KiB limit.');
    }
  } else {
    if (typeof input.base64 !== 'string') {
      throw new ApiError(400, 'base64-required', 'Binary content is required for ' + rel + '.');
    }
    data = decodeBase64Strict(input.base64);
    const maxBytes = kind === 'image' || kind === 'pdf' || kind === 'svg' ? MAX_BINARY_FILE_BYTES : MAX_FILE_BYTES;
    if (data.length > maxBytes) {
      throw new ApiError(413, 'file-too-large', 'Binary file exceeds ' + Math.round(maxBytes / (1024 * 1024)) + ' MiB limit.');
    }
  }
  // Check project quota: current size minus the existing target + new payload.
  let existingSize = 0;
  try {
    const stat = fs.statSync(abs);
    if (stat.isFile()) existingSize = stat.size;
  } catch {
    /* new file */
  }
  if (projectTotalBytes(dataDir, projectId) - existingSize + data.length > MAX_PROJECT_BYTES) {
    throw new ApiError(413, 'project-too-large', 'Project exceeds the ' + Math.round(MAX_PROJECT_BYTES / (1024 * 1024)) + ' MiB storage limit.');
  }
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  // Re-validate symlinks after directory creation.
  const { abs: checkedAbs } = resolveProjectFilePath(dataDir, projectId, rel);
  const tmp = checkedAbs + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, checkedAbs);
  const entry = entryFromDisk(root, checkedAbs, rel, false);
  if (!entry) throw new ApiError(500, 'write-failed', 'File was written but could not be read back.');
  return entry;
}

export function readProjectFileBuffer(dataDir: string, projectId: string, inputPath: string): { buffer: Buffer; entry: ProjectFileEntry } {
  const { rel, abs, root } = resolveProjectFilePath(dataDir, projectId, inputPath);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(abs);
  } catch {
    throw new ApiError(404, 'file-not-found', 'File not found: ' + rel);
  }
  if (!stat.isFile()) throw new ApiError(400, 'not-a-file', 'Path is not a regular file: ' + rel);
  const entry = entryFromDisk(root, abs, rel, false);
  if (!entry) throw new ApiError(404, 'file-not-found', 'File not found: ' + rel);
  return { buffer: fs.readFileSync(abs), entry };
}

export function readProjectTextFile(dataDir: string, projectId: string, inputPath: string): string {
  const { rel, abs } = resolveProjectFilePath(dataDir, projectId, inputPath);
  if (!isTextKind(fileKindFromPath(rel))) {
    throw new ApiError(400, 'not-text', 'File is not a text file: ' + rel);
  }
  return fs.readFileSync(abs, 'utf8');
}

export function deleteProjectFile(dataDir: string, projectId: string, inputPath: string): { path: string } {
  const { rel, abs, root } = resolveProjectFilePath(dataDir, projectId, inputPath);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(abs);
  } catch {
    throw new ApiError(404, 'file-not-found', 'File not found: ' + rel);
  }
  if (!stat.isFile()) throw new ApiError(400, 'not-a-file', 'Path is not a regular file: ' + rel);
  fs.unlinkSync(abs);
  removeEmptyParents(path.dirname(abs), root);
  return { path: rel };
}

export function renameProjectFile(dataDir: string, projectId: string, fromInput: string, toInput: string): ProjectFileEntry {
  const from = resolveProjectFilePath(dataDir, projectId, fromInput);
  const to = resolveProjectFilePath(dataDir, projectId, toInput);
  if (from.rel === to.rel) {
    const entry = entryFromDisk(from.root, from.abs, from.rel, false);
    if (!entry) throw new ApiError(404, 'file-not-found', 'File not found: ' + from.rel);
    return entry;
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(from.abs);
  } catch {
    throw new ApiError(404, 'file-not-found', 'File not found: ' + from.rel);
  }
  if (!stat.isFile()) throw new ApiError(400, 'not-a-file', 'Only regular files can be renamed.');
  if (fs.existsSync(to.abs)) {
    // Windows paths are case-insensitive; allow a pure case rename.
    if (from.abs.toLowerCase() !== to.abs.toLowerCase()) {
      throw new ApiError(409, 'target-exists', 'Target path already exists: ' + to.rel);
    }
  }
  fs.mkdirSync(path.dirname(to.abs), { recursive: true });
  // Re-validate target after creating parent directories (symlink guard).
  const toChecked = resolveProjectFilePath(dataDir, projectId, to.rel);
  fs.renameSync(from.abs, toChecked.abs);
  removeEmptyParents(path.dirname(from.abs), from.root);
  const entry = entryFromDisk(toChecked.root, toChecked.abs, toChecked.rel, false);
  if (!entry) throw new ApiError(500, 'rename-failed', 'File was renamed but could not be read back.');
  return entry;
}

function isJunkPath(filePath: string): boolean {
  const segments = filePath.split('/');
  return segments.some((seg) => seg === '__MACOSX' || seg === '.DS_Store' || seg === 'Thumbs.db') || filePath.startsWith('.');
}

export function importProjectFiles(dataDir: string, projectId: string, files: ImportFileInput[]): ImportFilesResult {
  if (!Array.isArray(files)) throw new ApiError(400, 'invalid-files', 'files must be an array.');
  if (files.length > MAX_IMPORT_FILES) throw new ApiError(413, 'too-many-files', 'Too many files in import (max ' + MAX_IMPORT_FILES + ').');
  let totalPayload = 0;
  for (const file of files) {
    if (typeof file.path !== 'string') continue;
    totalPayload += typeof file.text === 'string' ? Buffer.byteLength(file.text, 'utf8') : typeof file.base64 === 'string' ? Math.floor(file.base64.length * 0.75) : 0;
  }
  if (totalPayload > MAX_IMPORT_BYTES) {
    throw new ApiError(413, 'import-too-large', 'Import payload exceeds ' + Math.round(MAX_IMPORT_BYTES / (1024 * 1024)) + ' MiB limit.');
  }
  ensureProjectDir(dataDir, projectId);
  const imported: ProjectFileEntry[] = [];
  const skipped: Array<{ path: string; reason: string }> = [];
  const seen = new Set<string>();
  let addedBytes = 0;
  const existingTotal = projectTotalBytes(dataDir, projectId);
  for (const raw of files) {
    const original = typeof raw.path === 'string' ? raw.path : '';
    const normalized = normalizeProjectPath(original);
    if (isJunkPath(normalized)) {
      skipped.push({ path: original, reason: 'junk' });
      continue;
    }
    const validation = validateProjectPath(original);
    if (!validation.ok || !validation.path) {
      skipped.push({ path: original, reason: validation.reason ?? 'invalid-path' });
      continue;
    }
    const rel = validation.path;
    const key = rel.toLowerCase();
    if (seen.has(key)) {
      skipped.push({ path: original, reason: 'duplicate' });
      continue;
    }
    if (isJunkPath(rel)) {
      skipped.push({ path: original, reason: 'junk' });
      continue;
    }
    let payloadSize = 0;
    let buffer: Buffer;
    try {
      const kind = fileKindFromPath(rel);
      if (isTextKind(kind)) {
        if (typeof raw.text !== 'string') {
          skipped.push({ path: original, reason: 'text-required' });
          continue;
        }
        buffer = Buffer.from(raw.text, 'utf8');
        if (buffer.length > MAX_TEXT_FILE_BYTES) {
          skipped.push({ path: original, reason: 'file-too-large' });
          continue;
        }
      } else {
        if (typeof raw.base64 !== 'string') {
          skipped.push({ path: original, reason: 'base64-required' });
          continue;
        }
        buffer = decodeBase64Strict(raw.base64);
        if (buffer.length > MAX_BINARY_FILE_BYTES) {
          skipped.push({ path: original, reason: 'file-too-large' });
          continue;
        }
      }
      payloadSize = buffer.length;
    } catch {
      skipped.push({ path: original, reason: 'invalid-content' });
      continue;
    }
    if (existingTotal + addedBytes + payloadSize > MAX_PROJECT_BYTES) {
      skipped.push({ path: original, reason: 'project-too-large' });
      continue;
    }
    try {
      // Use the validated path; writeProjectFile re-validates and writes atomically.
      const entry = writeProjectFile(dataDir, projectId, isTextKind(fileKindFromPath(rel)) ? { path: rel, text: buffer.toString('utf8') } : { path: rel, base64: buffer.toString('base64') });
      imported.push(entry);
      addedBytes += payloadSize;
      seen.add(key);
    } catch (error) {
      skipped.push({ path: original, reason: error instanceof ApiError ? error.code : 'write-failed' });
      seen.add(key);
    }
  }
  return { imported, skipped };
}

export function exportProjectZip(dataDir: string, projectId: string): { filename: string; buffer: Buffer; count: number } {
  const root = getProjectRoot(dataDir, projectId);
  const files: Record<string, Uint8Array> = {};
  let count = 0;
  if (fs.existsSync(root)) {
    for (const file of walkFiles(root)) {
      if (!isSupportedProjectPath(file.rel)) continue;
      try {
        files[file.rel] = new Uint8Array(fs.readFileSync(file.abs));
        count += 1;
      } catch {
        /* skip unreadable */
      }
    }
  }
  const zipped = zipSync(files, { level: 6 });
  return { filename: projectId + '.zip', buffer: Buffer.from(zipped), count };
}

export function deleteProjectDir(dataDir: string, projectId: string): void {
  const root = getProjectRoot(dataDir, projectId);
  if (fs.existsSync(root)) fs.rmSync(root, { recursive: true, force: true });
}

/* ----------------------------- source fingerprinting ----------------------------- */

const TABLE_MIRROR_MARKER_RE = /% >>> EasyTex table:([^\r\n]+)\r?\n([\s\S]*?)% <<< EasyTex table:\1/g;

/** Same mapping as src/lib/tableMirrors.ts: marker key -> generated mirror path. */
export function tableMirrorPathForKey(key: string): string {
  const clean = key.trim().replace(/^tab:/, '').replace(/[^a-zA-Z0-9_-]+/g, '-');
  if (clean === 'main-results') return 'tables/main_results.tex';
  return 'tables/' + (clean || 'table') + '.tex';
}

/**
 * Generated Smart Table mirrors are one-way snapshots derived from
 * `% >>> EasyTex table:<key>` marker blocks in .tex sources; they are never
 * \input-ed or compiled. Derive their paths so fingerprints can ignore them:
 * syncing a mirror must not invalidate a build or an undo/redo transaction.
 */
export function findGeneratedTableMirrorPaths(
  files: { path: string; bytes: Buffer | Uint8Array | string }[],
): Set<string> {
  const mirrors = new Set<string>();
  for (const file of files) {
    const rel = normalizeProjectPath(file.path);
    if (!rel.toLowerCase().endsWith('.tex')) continue;
    const text = typeof file.bytes === 'string' ? file.bytes : Buffer.from(file.bytes).toString('utf8');
    const re = new RegExp(TABLE_MIRROR_MARKER_RE.source, 'g');
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const mirror = tableMirrorPathForKey(match[1]);
      if (mirror !== rel) mirrors.add(mirror);
    }
  }
  return mirrors;
}

/**
 * Canonical source fingerprint shared by official builds, trial candidates,
 * object mapping and apply/undo/redo transactions.
 *
 * SHA-256 over {mainFile, v:3} followed by sorted supported project files as
 * \0FILE:<path>\0<bytes>. Generated EasyTex table mirrors are excluded (see
 * findGeneratedTableMirrorPaths); everything else — including the main file
 * and marker blocks — still invalidates the fingerprint when edited.
 */
export function fingerprintSourceFiles(
  mainFile: string,
  files: { path: string; bytes: Buffer | Uint8Array | string }[],
): string {
  const hash = crypto.createHash('sha256');
  hash.update(JSON.stringify({ mainFile, v: 3 }));
  const normalized = files
    .map((file) => ({ path: normalizeProjectPath(file.path), bytes: file.bytes }))
    .filter((file) => isSupportedProjectPath(file.path))
    .sort((a, b) => a.path.localeCompare(b.path));
  const mirrors = findGeneratedTableMirrorPaths(normalized);
  for (const file of normalized) {
    if (mirrors.has(file.path)) continue;
    hash.update('\u0000FILE:' + file.path + '\u0000');
    hash.update(file.bytes);
  }
  return hash.digest('hex');
}

export function computeProjectFingerprint(
  dataDir: string,
  projectId: string,
  options: { mainFile: string },
): string {
  const root = getProjectRoot(dataDir, projectId);
  const files: { path: string; bytes: Buffer | string }[] = [];
  if (fs.existsSync(root)) {
    for (const file of walkFiles(root)) {
      if (!isSupportedProjectPath(file.rel)) continue;
      try {
        files.push({ path: file.rel, bytes: fs.readFileSync(file.abs) });
      } catch {
        files.push({ path: file.rel, bytes: Buffer.from('unreadable') });
      }
    }
  }
  return fingerprintSourceFiles(options.mainFile, files);
}

/** Copy project files into a per-job build work directory. Never follows symlinks. */
export function copyProjectToWorkDir(dataDir: string, projectId: string, workDir: string): { mainAbs: string; files: number; bytes: number } {
  const root = getProjectRoot(dataDir, projectId);
  fs.mkdirSync(workDir, { recursive: true });
  let files = 0;
  let bytes = 0;
  for (const file of walkFiles(root)) {
    if (!isSupportedProjectPath(file.rel)) continue;
    const dest = path.resolve(workDir, ...file.rel.split('/'));
    const relative = path.relative(workDir, dest);
    if (relative.startsWith('..') || path.isAbsolute(relative)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(file.abs, dest);
    files += 1;
    bytes += file.size;
  }
  return { mainAbs: workDir, files, bytes };
}

export function artifactEntryToPosix(absPath: string, root: string): string {
  return toPosix(path.relative(root, absPath));
}

export function extensionOfProjectPath(p: string): string {
  return extensionOf(normalizeProjectPath(p));
}

export function makeCacheKey(fingerprint: string, engine: string, synctex: boolean, bibliography: string): string {
  return crypto.createHash('sha256').update([fingerprint, engine, synctex ? '1' : '0', bibliography].join('|')).digest('hex');
}
