import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PatchedFileInfo } from '../shared/visualContracts';
import type { SourcePatch } from '../shared/visualContracts';
import { fileKindFromPath, isSupportedProjectPath, isTextKind, validateProjectPath } from '../shared/fileTypes';
import { ApiError, getProjectRoot, resolveProjectFilePath, walkFiles } from './paths';
import { computeProjectFingerprint, fingerprintSourceFiles } from './projectFiles';
import {
  newCandidateId,
  readTransactionBook,
  writeTransactionBook,
  type SourceTransaction,
  type TransactionFile,
} from './visualStore';

/* ----------------------------- source fingerprinting ----------------------------- */

export interface SourceFileBuffer {
  path: string;
  bytes: Buffer;
}

export function listSourceFileBuffers(dataDir: string, projectId: string): SourceFileBuffer[] {
  const root = getProjectRoot(dataDir, projectId);
  const files: SourceFileBuffer[] = [];
  for (const file of walkFiles(root)) {
    if (!isSupportedProjectPath(file.rel)) continue;
    try {
      files.push({ path: file.rel, bytes: fs.readFileSync(file.abs) });
    } catch {
      files.push({ path: file.rel, bytes: Buffer.from('unreadable') });
    }
  }
  return files;
}

/**
 * Fingerprint candidate sources with the exact same algorithm as
 * computeProjectFingerprint (shared fingerprintSourceFiles: v3, generated
 * Smart Table mirrors excluded). Kept as a wrapper so candidate snapshots can
 * be fingerprinted without writing them into the project directory.
 */
export function fingerprintFromSources(mainFile: string, files: SourceFileBuffer[]): string {
  return fingerprintSourceFiles(mainFile, files);
}

export function sha256Hex(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/* ----------------------------- patch validation ----------------------------- */

export interface ValidatedPatchFile {
  path: string;
  baseContent: string;
  afterContent: string;
}

export interface ValidatedPatchSet {
  projectId: string;
  mainFile: string;
  baseFingerprint: string;
  newFingerprint: string;
  files: ValidatedPatchFile[];
}

const MAX_PATCHES = 250;
const MAX_PATCH_BYTES = 2 * 1024 * 1024;

function conflict(status: number, code: string, message: string, details?: Record<string, unknown>): ApiError {
  return new ApiError(status, code, message, details);
}

export function validateSourcePatches(input: {
  dataDir: string;
  projectId: string;
  mainFile: string;
  baseFingerprint: string;
  patches: SourcePatch[];
}): ValidatedPatchSet {
  const { dataDir, projectId, mainFile, baseFingerprint, patches } = input;
  if (!Array.isArray(patches) || patches.length === 0) {
    throw conflict(400, 'empty-patches', 'At least one source patch is required.');
  }
  if (patches.length > MAX_PATCHES) {
    throw conflict(400, 'too-many-patches', 'Too many source patches in one transaction (max ' + MAX_PATCHES + ').');
  }
  let currentFingerprint: string;
  try {
    currentFingerprint = computeProjectFingerprint(dataDir, projectId, { mainFile });
  } catch {
    throw conflict(404, 'project-not-found', 'Project source files are not available.');
  }
  if (baseFingerprint && currentFingerprint !== baseFingerprint) {
    throw conflict(409, 'base-fingerprint-mismatch', 'The source files changed after this edit was prepared. Nothing was applied; reload the map and try again.', {
      baseFingerprint,
      currentFingerprint,
    });
  }

  const byFile = new Map<string, SourcePatch[]>();
  for (const patch of patches) {
    if (!patch || typeof patch.file !== 'string') throw conflict(400, 'invalid-patch', 'A patch is missing its file path.');
    const validation = validateProjectPath(patch.file);
    if (!validation.ok || !validation.path) {
      throw conflict(400, 'invalid-patch-path', 'Unsafe patch path: ' + patch.file);
    }
    const file = validation.path;
    const kind = fileKindFromPath(file);
    if (!isTextKind(kind)) {
      throw conflict(400, 'patch-not-text', 'Only text files can be edited through source patches: ' + file);
    }
    const list = byFile.get(file) ?? [];
    list.push(patch);
    byFile.set(file, list);
  }

  const allFiles = listSourceFileBuffers(dataDir, projectId);
  const bytesByPath = new Map(allFiles.map((item) => [item.path, item.bytes]));
  const mainDir = mainFile.includes('/') ? mainFile.slice(0, mainFile.lastIndexOf('/')) : '';
  const validated: ValidatedPatchFile[] = [];
  let totalNewBytes = 0;

  for (const [file, list] of byFile) {
    const resolved = resolveProjectFilePath(dataDir, projectId, file);
    let baseContent: string;
    try {
      baseContent = fs.readFileSync(resolved.abs, 'utf8');
    } catch {
      throw conflict(404, 'file-missing', 'Patched file does not exist: ' + file);
    }
    const sorted = [...list].sort((a, b) => b.start - a.start || b.end - a.end);
    let text = baseContent;
    let lastStart = Number.POSITIVE_INFINITY;
    for (const patch of sorted) {
      if (
        !Number.isInteger(patch.start) ||
        !Number.isInteger(patch.end) ||
        patch.start < 0 ||
        patch.end < patch.start ||
        patch.end > baseContent.length
      ) {
        throw conflict(409, 'invalid-range', 'Patch range is outside the file: ' + file, { file, start: patch.start, end: patch.end });
      }
      if (patch.end > lastStart) {
        throw conflict(409, 'overlap', 'Patches overlap in ' + file + '.', { file });
      }
      if (typeof patch.originalText !== 'string' || typeof patch.newText !== 'string') {
        throw conflict(400, 'invalid-patch', 'Patch originalText/newText must be strings.');
      }
      const current = text.slice(patch.start, patch.end);
      if (current !== patch.originalText) {
        throw conflict(409, 'base-text-mismatch', 'Patch base text no longer matches ' + file + ' at offset ' + patch.start + '.', {
          file,
          start: patch.start,
          expected: patch.originalText.slice(0, 120),
          actual: current.slice(0, 120),
        });
      }
      text = text.slice(0, patch.start) + patch.newText + text.slice(patch.end);
      lastStart = patch.start;
    }
    totalNewBytes += Buffer.byteLength(text, 'utf8');
    if (totalNewBytes > MAX_PATCH_BYTES) throw conflict(400, 'patch-too-large', 'Patched source is too large.');
    validated.push({ path: file, baseContent, afterContent: text });
    bytesByPath.set(file, Buffer.from(text, 'utf8'));
  }

  const afterFiles: SourceFileBuffer[] = allFiles.map((item) => ({
    path: item.path,
    bytes: bytesByPath.get(item.path) ?? item.bytes,
  }));
  // Ensure newly patched files that were not part of the walk (defensive) are included.
  const known = new Set(afterFiles.map((item) => item.path));
  for (const item of validated) {
    if (!known.has(item.path)) afterFiles.push({ path: item.path, bytes: Buffer.from(item.afterContent, 'utf8') });
  }
  const newFingerprint = fingerprintFromSources(mainFile, afterFiles);
  return {
    projectId,
    mainFile,
    baseFingerprint: currentFingerprint,
    newFingerprint,
    files: validated,
  };
}

/* ----------------------------- atomic writes ----------------------------- */

function writeFilesAtomically(
  dataDir: string,
  projectId: string,
  writes: { path: string; content: string; previous: string }[],
): void {
  const staged: { abs: string; tmp: string }[] = [];
  const done: { abs: string; previous: string }[] = [];
  try {
    for (const item of writes) {
      const resolved = resolveProjectFilePath(dataDir, projectId, item.path);
      fs.mkdirSync(path.dirname(resolved.abs), { recursive: true });
      const tmp = resolved.abs + '.easytmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
      fs.writeFileSync(tmp, item.content, 'utf8');
      staged.push({ abs: resolved.abs, tmp });
    }
    for (let i = 0; i < staged.length; i += 1) {
      const item = staged[i];
      const write = writes[i];
      fs.renameSync(item.tmp, item.abs);
      done.push({ abs: item.abs, previous: write.previous });
    }
  } catch (error) {
    for (const item of staged) {
      try {
        if (fs.existsSync(item.tmp)) fs.rmSync(item.tmp, { force: true });
      } catch {
        /* ignore */
      }
    }
    for (const item of done.reverse()) {
      try {
        fs.writeFileSync(item.abs, item.previous, 'utf8');
      } catch {
        /* ignore */
      }
    }
    throw new ApiError(500, 'patch-apply-failed', 'Could not write patched source files; original contents were restored.');
  }
}

function fileInfo(file: ValidatedPatchFile): PatchedFileInfo {
  return { path: file.path, version: sha256Hex(file.afterContent), content: file.afterContent };
}

/* ----------------------------- apply ----------------------------- */

export interface ApplyResult {
  transactionId: string;
  fingerprint: string;
  files: PatchedFileInfo[];
  transaction: SourceTransaction;
}

export function applySourcePatches(input: {
  dataDir: string;
  projectId: string;
  mainFile: string;
  baseFingerprint: string;
  patches: SourcePatch[];
  reason?: string;
  objectId?: string;
  candidateId?: string;
  intent?: SourceTransaction['intent'];
  tableEdit?: SourceTransaction['tableEdit'];
  textEdit?: SourceTransaction['textEdit'];
}): ApplyResult {
  const { dataDir, projectId, mainFile } = input;
  const validated = validateSourcePatches({
    dataDir,
    projectId,
    mainFile,
    baseFingerprint: input.baseFingerprint,
    patches: input.patches,
  });
  writeFilesAtomically(
    dataDir,
    projectId,
    validated.files.map((file) => ({ path: file.path, content: file.afterContent, previous: file.baseContent })),
  );
  // Recompute fingerprint from disk so any write normalization is captured.
  const actualFingerprint = computeProjectFingerprint(dataDir, projectId, { mainFile });
  const now = new Date().toISOString();
  const transaction: SourceTransaction = {
    id: 'txn-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex'),
    createdAt: now,
    reason: input.reason ?? 'Visual layout edit',
    ...(input.objectId ? { objectId: input.objectId } : {}),
    baseFingerprint: validated.baseFingerprint,
    afterFingerprint: actualFingerprint,
    files: validated.files.map((file) => ({ path: file.path, before: file.baseContent, after: file.afterContent })),
    patches: input.patches,
    ...(input.candidateId ? { candidateId: input.candidateId } : {}),
    ...(input.intent ? { intent: input.intent } : {}),
    ...(input.tableEdit ? { tableEdit: input.tableEdit } : {}),
    ...(input.textEdit ? { textEdit: input.textEdit } : {}),
  };
  const book = readTransactionBook(dataDir, projectId);
  book.entries.push(transaction);
  book.redo = [];
  writeTransactionBook(dataDir, projectId, book);
  return {
    transactionId: transaction.id,
    fingerprint: actualFingerprint,
    files: validated.files.map(fileInfo),
    transaction,
  };
}

export function recordPromotedJob(dataDir: string, projectId: string, transactionId: string, promotedJobId: string): void {
  try {
    const book = readTransactionBook(dataDir, projectId);
    const entry = book.entries.find((item) => item.id === transactionId);
    if (entry) entry.promotedJobId = promotedJobId;
    writeTransactionBook(dataDir, projectId, book);
  } catch {
    /* ignore */
  }
}

/* ----------------------------- undo / redo ----------------------------- */

export interface UndoRedoResult {
  transactionId: string;
  direction: 'undo' | 'redo';
  fingerprint: string;
  files: PatchedFileInfo[];
  beforeFingerprint: string;
}

function assertCurrentFilesMatch(dataDir: string, projectId: string, expected: { path: string; content: string }[]): void {
  for (const item of expected) {
    const resolved = resolveProjectFilePath(dataDir, projectId, item.path);
    let current = '';
    try {
      current = fs.readFileSync(resolved.abs, 'utf8');
    } catch {
      throw conflict(409, 'undo-conflict', 'File is missing and cannot be restored: ' + item.path);
    }
    if (current !== item.content) {
      throw conflict(409, 'undo-conflict', 'The source changed after this transaction; undo/redo cannot be applied safely. Recompile and remap.', {
        file: item.path,
      });
    }
  }
}

export function undoSourceTransaction(dataDir: string, projectId: string, mainFile: string): UndoRedoResult {
  const book = readTransactionBook(dataDir, projectId);
  const entry = book.entries[book.entries.length - 1];
  if (!entry) throw conflict(409, 'nothing-to-undo', 'There is no visual source edit to undo.');
  const currentFingerprint = computeProjectFingerprint(dataDir, projectId, { mainFile });
  if (currentFingerprint !== entry.afterFingerprint) {
    throw conflict(409, 'undo-conflict', 'The source files changed after this edit was applied; undo cannot overwrite newer edits. Recompile and remap first.', {
      expectedFingerprint: entry.afterFingerprint,
      currentFingerprint,
    });
  }
  assertCurrentFilesMatch(dataDir, projectId, entry.files.map((file) => ({ path: file.path, content: file.after })));
  writeFilesAtomically(
    dataDir,
    projectId,
    entry.files.map((file) => ({ path: file.path, content: file.before, previous: file.after })),
  );
  const newFingerprint = computeProjectFingerprint(dataDir, projectId, { mainFile });
  book.entries.pop();
  book.redo.push(entry);
  writeTransactionBook(dataDir, projectId, book);
  return {
    transactionId: entry.id,
    direction: 'undo',
    fingerprint: newFingerprint,
    beforeFingerprint: entry.afterFingerprint,
    files: entry.files.map((file) => ({ path: file.path, version: sha256Hex(file.before), content: file.before })),
  };
}

export function redoSourceTransaction(dataDir: string, projectId: string, mainFile: string): UndoRedoResult {
  const book = readTransactionBook(dataDir, projectId);
  const entry = book.redo[book.redo.length - 1];
  if (!entry) throw conflict(409, 'nothing-to-redo', 'There is no undone visual source edit to redo.');
  const currentFingerprint = computeProjectFingerprint(dataDir, projectId, { mainFile });
  if (currentFingerprint !== entry.baseFingerprint) {
    throw conflict(409, 'undo-conflict', 'The source files changed after undo; redo cannot overwrite newer edits. Recompile and remap first.', {
      expectedFingerprint: entry.baseFingerprint,
      currentFingerprint,
    });
  }
  assertCurrentFilesMatch(dataDir, projectId, entry.files.map((file) => ({ path: file.path, content: file.before })));
  writeFilesAtomically(
    dataDir,
    projectId,
    entry.files.map((file) => ({ path: file.path, content: file.after, previous: file.before })),
  );
  const newFingerprint = computeProjectFingerprint(dataDir, projectId, { mainFile });
  book.redo.pop();
  book.entries.push(entry);
  writeTransactionBook(dataDir, projectId, book);
  return {
    transactionId: entry.id,
    direction: 'redo',
    fingerprint: newFingerprint,
    beforeFingerprint: entry.baseFingerprint,
    files: entry.files.map((file) => ({ path: file.path, version: sha256Hex(file.after), content: file.after })),
  };
}

export function canUndoRedo(dataDir: string, projectId: string): { undo: boolean; redo: boolean; lastTransactionId?: string } {
  const book = readTransactionBook(dataDir, projectId);
  return {
    undo: book.entries.length > 0,
    redo: book.redo.length > 0,
    ...(book.entries.length ? { lastTransactionId: book.entries[book.entries.length - 1].id } : {}),
  };
}
