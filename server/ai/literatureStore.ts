/**
 * EasyTex V0.4 — Project-scoped literature PDF storage.
 *
 * Layout: `<dataDir>/ai/projects/<projectId>/literature/<docId>/` with
 *   - `paper.pdf`   the original PDF bytes (never modified)
 *   - `meta.json`   `{ schemaVersion: 1, document: LiteratureDocument }`
 *   - `pages.json`  `{ schemaVersion: 1, literatureId, projectId, pdfSha256, indexVersion, pages }`
 *   - `chunks.json` `{ schemaVersion: 1, literatureId, projectId, pdfSha256, indexVersion, chunks }`
 *
 * Invariants:
 * - Every operation validates the project id and resolves paths strictly under
 *   `<dataDir>/ai/projects/<projectId>/literature/`; another project's files are
 *   never read. Symlinks are rejected.
 * - PDFs are capped at 30 MB. The SHA-256 of the bytes dedupes uploads within a
 *   project: the same bytes return the existing document with `deduped: true`.
 * - Writes go to a temp directory and are renamed into place; metadata updates
 *   are temp-file + rename. Extraction never fabricates text: scans are stored
 *   as `needs-ocr` with zero chunks; unparseable PDFs as `unavailable`.
 * - Text from PDFs is untrusted data; nothing here executes or interprets it.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  DocumentChunk,
  DocumentPageText,
  LiteratureDocument,
  LiteratureExtractionStats,
  LiteratureReadPosition,
  LiteratureTextStatus,
  LiteratureUploadResponse,
} from '../../shared/aiContracts';
import { ApiError, assertNoSymlink, assertProjectId, removeEmptyParents } from '../paths';
import { extractLiteraturePdf, PDF_INDEX_VERSION, type PdfExtractionResult } from './pdfText';

/* ------------------------------------------------------------------ */
/* Constants and public types                                          */
/* ------------------------------------------------------------------ */

/** Maximum accepted PDF size (30 MB). */
export const LITERATURE_MAX_BYTES = 30 * 1024 * 1024;
/** Version stored on documents and chunks; bump when extraction changes. */
export const LITERATURE_INDEX_VERSION = PDF_INDEX_VERSION;
const META_SCHEMA_VERSION = 1;
const LITERATURE_ID_RE = /^lit-[a-zA-Z0-9][a-zA-Z0-9_-]{5,63}$/;
const DEFAULT_MAX_TITLE = 300;
const MAX_TAGS = 20;

export interface SaveLiteraturePdfInput {
  /** Original file name for display (sanitised, never used as a path). */
  fileName: string;
  bytes: Uint8Array | Buffer;
  title?: string;
  authors?: string[];
  year?: number;
  venue?: string;
  doi?: string;
  tags?: string[];
  linkedReferenceId?: string | null;
  readPosition?: LiteratureReadPosition | null;
}

export interface LiteratureMetadataPatch {
  title?: string;
  authors?: string[];
  year?: number;
  venue?: string;
  doi?: string;
  tags?: string[];
  /** Set a reference link, or null to clear it. */
  linkedReferenceId?: string | null;
}

export interface SaveLiteratureExtractionInput {
  fileName: string;
  bytes: Uint8Array | Buffer;
  pages: DocumentPageText[];
  /** Chunks to index. projectId/literatureId/pdfSha256/indexVersion are normalised to the saved document. */
  chunks: DocumentChunk[];
  textStatus: LiteratureTextStatus;
  stats: LiteratureExtractionStats;
  title?: string;
  authors?: string[];
  year?: number;
  venue?: string;
  doi?: string;
  tags?: string[];
  linkedReferenceId?: string | null;
  readPosition?: LiteratureReadPosition | null;
  warnings?: string[];
}

export interface DeleteLiteratureResult {
  deleted: boolean;
  literatureId: string;
  /** File names removed from the document directory (for reporting/tests). */
  removedFiles: string[];
}

export interface LiteraturePagesFile {
  schemaVersion: number;
  projectId: string;
  literatureId: string;
  pdfSha256: string;
  indexVersion: number;
  pages: DocumentPageText[];
}

/* ------------------------------------------------------------------ */
/* Path helpers (project-scoped, symlink-safe)                         */
/* ------------------------------------------------------------------ */

function aiRoot(dataDir: string): string {
  return path.resolve(dataDir, 'ai');
}

/** `<dataDir>/ai/projects` — root of all AI project data. */
export function aiProjectsRoot(dataDir: string): string {
  return path.join(aiRoot(dataDir), 'projects');
}

function assertSafeUnder(root: string, target: string, code: string): string {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(target);
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
    throw new ApiError(400, code, 'Resolved literature path escapes its project root.');
  }
  return resolved;
}

/** `<dataDir>/ai/projects/<projectId>/literature` (created lazily). */
export function projectLiteratureRoot(dataDir: string, projectId: string): string {
  const id = assertProjectId(projectId);
  return assertSafeUnder(aiRoot(dataDir), path.join(aiProjectsRoot(dataDir), id, 'literature'), 'invalid-project-id');
}

export function isValidLiteratureId(literatureId: string): boolean {
  return typeof literatureId === 'string' && LITERATURE_ID_RE.test(literatureId);
}

export function assertLiteratureId(literatureId: string): string {
  if (!isValidLiteratureId(literatureId)) {
    throw new ApiError(400, 'invalid-literature-id', 'Invalid literature id.');
  }
  return literatureId;
}

/** Resolve and validate the directory for one literature document. */
export function literatureDir(dataDir: string, projectId: string, literatureId: string): string {
  const root = projectLiteratureRoot(dataDir, projectId);
  const id = assertLiteratureId(literatureId);
  const dir = assertSafeUnder(root, path.join(root, id), 'invalid-literature-id');
  assertNoSymlink(aiRoot(dataDir), dir);
  return dir;
}

export function getLiteraturePdfPath(dataDir: string, projectId: string, literatureId: string): string {
  const dir = literatureDir(dataDir, projectId, literatureId);
  const pdfPath = path.join(dir, 'paper.pdf');
  assertNoSymlink(aiRoot(dataDir), pdfPath);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(pdfPath);
  } catch {
    if (!fs.existsSync(path.join(dir, 'meta.json'))) {
      throw new ApiError(404, 'literature-not-found', 'Literature document not found in this project.');
    }
    throw new ApiError(404, 'literature-pdf-missing', 'Stored PDF file is missing.');
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new ApiError(404, 'literature-pdf-missing', 'Stored PDF file is not a regular file.');
  }
  return pdfPath;
}

/* ------------------------------------------------------------------ */
/* Low-level JSON / file helpers                                       */
/* ------------------------------------------------------------------ */

function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function readJsonFile<T>(file: string): T | null {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

interface StoredMeta {
  schemaVersion: number;
  document: LiteratureDocument;
}

function metaPath(dir: string): string {
  return path.join(dir, 'meta.json');
}

function readDocumentFromDir(dataDir: string, projectId: string, dir: string): LiteratureDocument | null {
  assertNoSymlink(aiRoot(dataDir), dir);
  const stored = readJsonFile<StoredMeta>(metaPath(dir));
  const doc = stored?.document;
  if (!doc || typeof doc !== 'object') return null;
  if (doc.projectId !== projectId) return null;
  if (typeof doc.id !== 'string' || !isValidLiteratureId(doc.id)) return null;
  if (typeof doc.sha256 !== 'string' || typeof doc.fileName !== 'string') return null;
  if (!Number.isFinite(doc.pageCount) || !Number.isFinite(doc.chunkCount)) return null;
  return doc;
}

function readDocument(dataDir: string, projectId: string, literatureId: string): LiteratureDocument | null {
  const dir = literatureDir(dataDir, projectId, literatureId);
  return readDocumentFromDir(dataDir, projectId, dir);
}

function requireDocument(dataDir: string, projectId: string, literatureId: string): { document: LiteratureDocument; dir: string } {
  const dir = literatureDir(dataDir, projectId, literatureId);
  const document = readDocumentFromDir(dataDir, projectId, dir);
  if (!document) throw new ApiError(404, 'literature-not-found', 'Literature document not found in this project.');
  return { document, dir };
}

function writeDocument(dir: string, document: LiteratureDocument): void {
  const stored: StoredMeta = { schemaVersion: META_SCHEMA_VERSION, document };
  writeJsonAtomic(metaPath(dir), stored);
}

/* ------------------------------------------------------------------ */
/* Normalisation helpers                                               */
/* ------------------------------------------------------------------ */

function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function sanitizeFileName(input: string): string {
  if (typeof input !== 'string') throw new ApiError(400, 'invalid-file-name', 'File name is required.');
  // Strip any directory component (POSIX or Windows) and control characters.
  let name = input.replace(/\\/g, '/').split('/').pop() ?? '';
  name = name.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!name) throw new ApiError(400, 'invalid-file-name', 'File name is empty.');
  if (!/\.pdf$/i.test(name)) name += '.pdf';
  if (name.length > 180) {
    const ext = name.slice(-4);
    name = name.slice(0, 176) + ext;
  }
  return name;
}

function sanitizeTitle(input: string | undefined): string | undefined {
  if (typeof input !== 'string') return undefined;
  const t = input.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, DEFAULT_MAX_TITLE) : undefined;
}

function titleFromFileName(fileName: string): string {
  const base = fileName.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (base || 'Untitled document').slice(0, DEFAULT_MAX_TITLE);
}

function sanitizeAuthors(input: string[] | undefined): string[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const authors = Array.from(new Set(input.map((a) => (typeof a === 'string' ? a.replace(/\s+/g, ' ').trim() : '')).filter(Boolean))).slice(0, 50);
  return authors.length ? authors : undefined;
}

function sanitizeText(input: string | undefined, max = 300): string | undefined {
  if (typeof input !== 'string') return undefined;
  const t = input.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : undefined;
}

function sanitizeTags(input: string[] | undefined): string[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const tags = Array.from(
    new Set(
      input
        .map((t) => (typeof t === 'string' ? t.replace(/\s+/g, ' ').trim() : ''))
        .filter((t) => t.length > 0 && t.length <= 40),
    ),
  ).slice(0, MAX_TAGS);
  return tags.length ? tags : undefined;
}

function sanitizeYear(input: number | undefined): number | undefined {
  if (typeof input !== 'number' || !Number.isFinite(input)) return undefined;
  const y = Math.round(input);
  return y >= 1000 && y <= 2999 ? y : undefined;
}

function normalizeReadPosition(input: LiteratureReadPosition | null | undefined, pageCount: number): LiteratureReadPosition | null {
  if (input === null || input === undefined) return null;
  if (typeof input !== 'object' || typeof input.page !== 'number' || !Number.isInteger(input.page) || input.page < 1) {
    throw new ApiError(400, 'invalid-read-position', 'Read position page must be a positive integer.');
  }
  if (pageCount > 0 && input.page > pageCount) {
    throw new ApiError(400, 'invalid-read-position', 'Read position page ' + input.page + ' exceeds page count ' + pageCount + '.');
  }
  const out: LiteratureReadPosition = { page: input.page };
  if (input.offset !== undefined) {
    if (typeof input.offset !== 'number' || !Number.isFinite(input.offset) || input.offset < 0) {
      throw new ApiError(400, 'invalid-read-position', 'Read position offset must be a non-negative number.');
    }
    out.offset = Math.round(input.offset);
  }
  return out;
}

function validateProjectAndBytes(projectId: string, bytesInput: Uint8Array | Buffer): { projectId: string; bytes: Buffer; sha256: string } {
  const project = assertProjectId(projectId);
  if (!(bytesInput instanceof Uint8Array)) {
    throw new ApiError(400, 'invalid-pdf', 'PDF bytes are required.');
  }
  const bytes = Buffer.isBuffer(bytesInput) ? bytesInput : Buffer.from(bytesInput);
  if (!bytes.length) throw new ApiError(400, 'empty-pdf', 'The uploaded PDF is empty.');
  if (bytes.length > LITERATURE_MAX_BYTES) {
    throw new ApiError(413, 'literature-too-large', 'PDF exceeds the ' + Math.round(LITERATURE_MAX_BYTES / (1024 * 1024)) + ' MB literature limit.');
  }
  if (bytes.length < 8 || bytes.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new ApiError(400, 'invalid-pdf', 'File does not look like a PDF (missing %PDF- header).');
  }
  return { projectId: project, bytes, sha256: sha256Hex(bytes) };
}

function newLiteratureId(): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = 'lit-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
    if (isValidLiteratureId(id)) return id;
  }
  throw new ApiError(500, 'literature-id-generation-failed', 'Could not allocate a literature id.');
}

function existingBySha(dataDir: string, projectId: string, sha256: string): LiteratureDocument | null {
  for (const doc of listLiterature(dataDir, projectId)) {
    if (doc.sha256 === sha256) return doc;
  }
  return null;
}

/** Monotonic import timestamp so upload order == importedAt order even within one millisecond. */
function nextImportTimestamp(dataDir: string, projectId: string): string {
  let max = 0;
  for (const doc of listLiterature(dataDir, projectId)) {
    const t = Date.parse(doc.importedAt);
    if (Number.isFinite(t) && t > max) max = t;
  }
  return new Date(Math.max(Date.now(), max + 1)).toISOString();
}

function dedupeResponse(doc: LiteratureDocument): LiteratureUploadResponse {
  return {
    document: doc,
    deduped: true,
    chunks: doc.chunkCount,
    message: 'Document already exists in this project (identical PDF content); existing record reused.',
  };
}

function relativeFilesIn(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

function commitDocumentDir(
  dataDir: string,
  projectId: string,
  docId: string,
  document: LiteratureDocument,
  pages: DocumentPageText[],
  chunks: DocumentChunk[],
  bytes: Buffer,
): LiteratureUploadResponse {
  const root = projectLiteratureRoot(dataDir, projectId);
  fs.mkdirSync(root, { recursive: true });
  const finalDir = literatureDir(dataDir, projectId, docId);
  if (fs.existsSync(finalDir)) {
    throw new ApiError(409, 'literature-id-conflict', 'Literature document id already exists.');
  }
  const tmpDir = path.join(root, 'tmp-' + docId + '-' + crypto.randomBytes(4).toString('hex'));
  assertSafeUnder(root, tmpDir, 'invalid-literature-id');
  try {
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'paper.pdf'), bytes);
    writeJsonAtomic(path.join(tmpDir, 'pages.json'), {
      schemaVersion: META_SCHEMA_VERSION,
      projectId,
      literatureId: docId,
      pdfSha256: document.sha256,
      indexVersion: document.indexVersion,
      pages,
    } satisfies LiteraturePagesFile);
    writeJsonAtomic(path.join(tmpDir, 'chunks.json'), {
      schemaVersion: META_SCHEMA_VERSION,
      projectId,
      literatureId: docId,
      pdfSha256: document.sha256,
      indexVersion: document.indexVersion,
      chunks,
    });
    writeDocument(tmpDir, document);
    assertNoSymlink(aiRoot(dataDir), tmpDir);
    fs.renameSync(tmpDir, finalDir);
  } catch (error) {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore cleanup failure */
    }
    if (error instanceof ApiError) throw error;
    throw new ApiError(500, 'literature-write-failed', 'Could not store literature document: ' + (error instanceof Error ? error.message : String(error)));
  }
  return {
    document,
    deduped: false,
    chunks: chunks.length,
    message:
      document.textStatus === 'ok'
        ? 'Stored ' + document.fileName + ' (' + document.pageCount + ' page(s), ' + chunks.length + ' chunk(s)).'
        : document.textStatus === 'needs-ocr'
          ? 'Stored ' + document.fileName + '; no extractable text was found, so OCR is required and no chunks were indexed.'
          : 'Stored ' + document.fileName + '; the PDF could not be parsed, so no text was indexed.',
  };
}

/* ------------------------------------------------------------------ */
/* Public CRUD                                                         */
/* ------------------------------------------------------------------ */

/** List literature documents of one project, newest import first. */
export function listLiterature(dataDir: string, projectId: string): LiteratureDocument[] {
  const id = assertProjectId(projectId);
  const root = projectLiteratureRoot(dataDir, id);
  assertNoSymlink(aiRoot(dataDir), root);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const docs: LiteratureDocument[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isValidLiteratureId(entry.name)) continue;
    const doc = readDocumentFromDir(dataDir, id, path.join(root, entry.name));
    if (doc) docs.push(doc);
  }
  docs.sort((a, b) => (a.importedAt < b.importedAt ? 1 : a.importedAt > b.importedAt ? -1 : a.id.localeCompare(b.id)));
  return docs;
}

/** Read one project-scoped literature document, or null when absent. */
export function getLiterature(dataDir: string, projectId: string, literatureId: string): LiteratureDocument | null {
  const project = assertProjectId(projectId);
  return readDocument(dataDir, project, assertLiteratureId(literatureId));
}

/** Read stored page texts; [] when the document or pages file is absent. */
export function getLiteraturePages(dataDir: string, projectId: string, literatureId: string): DocumentPageText[] {
  const project = assertProjectId(projectId);
  const dir = literatureDir(dataDir, project, assertLiteratureId(literatureId));
  const file = readJsonFile<LiteraturePagesFile>(path.join(dir, 'pages.json'));
  if (!file || file.projectId !== project || file.literatureId !== literatureId || !Array.isArray(file.pages)) return [];
  return file.pages;
}

/**
 * Read stored chunks for one document. Returns [] when the document, chunks
 * file, or project scope does not match (never reads another project's data).
 */
export function getLiteratureChunks(dataDir: string, projectId: string, literatureId: string): DocumentChunk[] {
  const project = assertProjectId(projectId);
  const id = assertLiteratureId(literatureId);
  const dir = literatureDir(dataDir, project, id);
  const doc = readDocumentFromDir(dataDir, project, dir);
  if (!doc) return [];
  const file = readJsonFile<{ schemaVersion: number; projectId: string; literatureId: string; chunks: DocumentChunk[] }>(path.join(dir, 'chunks.json'));
  if (!file || file.projectId !== project || file.literatureId !== id || !Array.isArray(file.chunks)) return [];
  return file.chunks.filter((chunk) => chunk && chunk.projectId === project && chunk.literatureId === id && typeof chunk.text === 'string');
}

/**
 * Upload and extract a PDF. Re-uploading identical bytes in the same project
 * returns the existing document with `deduped: true` and does not re-extract.
 */
export async function saveLiteraturePdf(dataDir: string, projectId: string, input: SaveLiteraturePdfInput): Promise<LiteratureUploadResponse> {
  const { projectId: project, bytes, sha256 } = validateProjectAndBytes(projectId, input.bytes);
  const fileName = sanitizeFileName(input.fileName);
  const existing = existingBySha(dataDir, project, sha256);
  if (existing) return dedupeResponse(existing);

  const docId = newLiteratureId();
  let extraction: PdfExtractionResult;
  try {
    extraction = await extractLiteraturePdf(bytes, { projectId: project, literatureId: docId, pdfSha256: sha256, indexVersion: LITERATURE_INDEX_VERSION });
  } catch (error) {
    extraction = {
      pageCount: 0,
      textStatus: 'unavailable',
      pages: [],
      chunks: [],
      stats: { pages: 0, pagesWithText: 0, pagesWithoutText: 0, columns: 0, removedHeaderFooterLines: 0, hyphenJoins: 0, chars: 0, warnings: ['extraction-failed'] },
      metadata: {},
      warnings: ['extraction-failed: ' + (error instanceof Error ? error.message : String(error))],
      textChars: 0,
    };
  }
  const title = sanitizeTitle(input.title) ?? sanitizeTitle(extraction.metadata.title) ?? titleFromFileName(fileName);
  const authors = sanitizeAuthors(input.authors) ?? sanitizeAuthors(extraction.metadata.authors);
  const year = sanitizeYear(input.year) ?? sanitizeYear(extraction.metadata.year);
  const venue = sanitizeText(input.venue, 200);
  const doi = sanitizeText(input.doi, 200);
  const tags = sanitizeTags(input.tags);
  const now = nextImportTimestamp(dataDir, project);
  const readPosition = normalizeReadPosition(input.readPosition ?? null, extraction.pageCount);
  const document: LiteratureDocument = {
    id: docId,
    projectId: project,
    title,
    ...(authors ? { authors } : {}),
    ...(year ? { year } : {}),
    ...(venue ? { venue } : {}),
    ...(doi ? { doi } : {}),
    fileName,
    sha256,
    sizeBytes: bytes.length,
    pageCount: extraction.pageCount,
    textStatus: extraction.textStatus,
    textChars: extraction.textChars,
    chunkCount: extraction.chunks.length,
    indexVersion: LITERATURE_INDEX_VERSION,
    importedAt: now,
    updatedAt: now,
    readPosition,
    linkedReferenceId: input.linkedReferenceId ?? null,
    ...(tags ? { tags } : {}),
    extraction: { ...extraction.stats, warnings: [...extraction.warnings] },
  };
  return commitDocumentDir(dataDir, project, docId, document, extraction.pages, extraction.chunks, bytes);
}

/**
 * Low-level persistence for an already-extracted document (used by
 * saveLiteraturePdf and by tests/importers that bring their own pages/chunks).
 * Applies the same validation, SHA-256 dedupe, and atomic directory commit.
 */
export async function saveLiteratureExtraction(
  dataDir: string,
  projectId: string,
  input: SaveLiteratureExtractionInput,
): Promise<LiteratureUploadResponse> {
  const { projectId: project, bytes, sha256 } = validateProjectAndBytes(projectId, input.bytes);
  const fileName = sanitizeFileName(input.fileName);
  if (!Array.isArray(input.pages) || !Array.isArray(input.chunks)) {
    throw new ApiError(400, 'invalid-extraction', 'pages and chunks arrays are required.');
  }
  const status: LiteratureTextStatus = input.textStatus === 'ok' || input.textStatus === 'needs-ocr' || input.textStatus === 'unavailable' ? input.textStatus : 'unavailable';
  if (status !== 'ok' && input.chunks.length > 0) {
    throw new ApiError(400, 'invalid-extraction', 'Chunks are only allowed for documents with textStatus "ok".');
  }
  const existing = existingBySha(dataDir, project, sha256);
  if (existing) return dedupeResponse(existing);

  const docId = newLiteratureId();
  const pageCount = Math.max(input.pages.length, Number.isFinite(input.stats?.pages) ? input.stats.pages : 0);
  const pages: DocumentPageText[] = status === 'ok' ? input.pages : [];
  const pagesWithText = pages.filter((p) => typeof p.text === 'string' && p.text.trim().length > 0).length;
  const textChars = pages.reduce((sum, p) => sum + (typeof p.text === 'string' ? p.text.length : 0), 0);
  for (const page of pages) {
    if (!Number.isInteger(page.page) || page.page < 1) throw new ApiError(400, 'invalid-extraction', 'Page numbers must be positive integers.');
    if (pageCount > 0 && page.page > pageCount) throw new ApiError(400, 'invalid-extraction', 'Page ' + page.page + ' exceeds pageCount ' + pageCount + '.');
  }
  // Normalise caller-supplied chunks to the stored document; sort by order and assign ids.
  const seenOrders = new Set<number>();
  const chunks: DocumentChunk[] = input.chunks
    .map((chunk, i) => {
      if (!chunk || typeof chunk !== 'object' || typeof chunk.text !== 'string' || !chunk.text.trim()) {
        throw new ApiError(400, 'invalid-extraction', 'Chunk ' + i + ' has no text.');
      }
      const page = Number.isInteger(chunk.page) && chunk.page >= 1 ? chunk.page : 1;
      const order = Number.isFinite(chunk.order) ? Math.trunc(chunk.order) : i;
      if (seenOrders.has(order)) throw new ApiError(400, 'invalid-extraction', 'Duplicate chunk order ' + order + '.');
      seenOrders.add(order);
      return {
        id: typeof chunk.id === 'string' && chunk.id ? chunk.id : 'ch-' + docId + '-' + String(order).padStart(4, '0'),
        literatureId: docId,
        projectId: project,
        pdfSha256: sha256,
        page,
        ...(typeof chunk.section === 'string' && chunk.section ? { section: chunk.section } : {}),
        text: chunk.text,
        charStart: Number.isFinite(chunk.charStart) ? Math.max(0, Math.trunc(chunk.charStart)) : 0,
        charEnd: Number.isFinite(chunk.charEnd) ? Math.max(0, Math.trunc(chunk.charEnd)) : chunk.text.length,
        contentType: chunk.contentType,
        indexVersion: LITERATURE_INDEX_VERSION,
        order,
      };
    })
    .sort((a, b) => a.order - b.order);
  const warnings = Array.from(new Set([...(input.warnings ?? []), ...(input.stats?.warnings ?? [])])).filter((w) => typeof w === 'string');
  const stats: LiteratureExtractionStats = {
    pages: pageCount,
    pagesWithText: status === 'ok' ? pagesWithText : 0,
    pagesWithoutText: status === 'ok' ? Math.max(0, pageCount - pagesWithText) : pageCount,
    columns: status === 'ok' ? (input.stats?.columns === 1 || input.stats?.columns === 2 ? input.stats.columns : 0) : 0,
    removedHeaderFooterLines: Number.isFinite(input.stats?.removedHeaderFooterLines) ? input.stats.removedHeaderFooterLines : 0,
    hyphenJoins: Number.isFinite(input.stats?.hyphenJoins) ? input.stats.hyphenJoins : 0,
    chars: status === 'ok' ? textChars : 0,
    warnings,
  };
  const title = sanitizeTitle(input.title) ?? titleFromFileName(fileName);
  const authors = sanitizeAuthors(input.authors);
  const year = sanitizeYear(input.year);
  const venue = sanitizeText(input.venue, 200);
  const doi = sanitizeText(input.doi, 200);
  const tags = sanitizeTags(input.tags);
  const now = nextImportTimestamp(dataDir, project);
  const readPosition = normalizeReadPosition(input.readPosition ?? null, pageCount);
  const document: LiteratureDocument = {
    id: docId,
    projectId: project,
    title,
    ...(authors ? { authors } : {}),
    ...(year ? { year } : {}),
    ...(venue ? { venue } : {}),
    ...(doi ? { doi } : {}),
    fileName,
    sha256,
    sizeBytes: bytes.length,
    pageCount,
    textStatus: status,
    textChars,
    chunkCount: chunks.length,
    indexVersion: LITERATURE_INDEX_VERSION,
    importedAt: now,
    updatedAt: now,
    readPosition,
    linkedReferenceId: input.linkedReferenceId ?? null,
    ...(tags ? { tags } : {}),
    extraction: stats,
  };
  return commitDocumentDir(dataDir, project, docId, document, pages, chunks, bytes);
}

/** Update editable metadata and/or the linked reference. Only provided keys change. */
export function updateLiterature(dataDir: string, projectId: string, literatureId: string, patch: LiteratureMetadataPatch): LiteratureDocument {
  const { document, dir } = requireDocument(dataDir, projectId, literatureId);
  if (!patch || typeof patch !== 'object') throw new ApiError(400, 'invalid-update', 'Metadata patch is required.');
  const next: LiteratureDocument = { ...document };
  if (patch.title !== undefined) {
    const title = sanitizeTitle(patch.title);
    if (!title) throw new ApiError(400, 'invalid-title', 'Title must not be empty.');
    next.title = title;
  }
  if (patch.authors !== undefined) {
    const authors = sanitizeAuthors(patch.authors);
    if (authors) next.authors = authors;
    else delete next.authors;
  }
  if (patch.year !== undefined) {
    const year = sanitizeYear(patch.year);
    if (year === undefined) throw new ApiError(400, 'invalid-year', 'Year must be an integer between 1000 and 2999.');
    next.year = year;
  }
  if (patch.venue !== undefined) {
    const venue = sanitizeText(patch.venue, 200);
    if (venue) next.venue = venue;
    else delete next.venue;
  }
  if (patch.doi !== undefined) {
    const doi = sanitizeText(patch.doi, 200);
    if (doi) next.doi = doi;
    else delete next.doi;
  }
  if (patch.tags !== undefined) {
    const tags = sanitizeTags(patch.tags);
    if (tags) next.tags = tags;
    else delete next.tags;
  }
  if (patch.linkedReferenceId !== undefined) {
    if (patch.linkedReferenceId === null || patch.linkedReferenceId === '') next.linkedReferenceId = null;
    else {
      const ref = sanitizeText(patch.linkedReferenceId, 120);
      if (!ref) throw new ApiError(400, 'invalid-reference-id', 'linkedReferenceId must be a non-empty string or null.');
      next.linkedReferenceId = ref;
    }
  }
  next.updatedAt = new Date().toISOString();
  writeDocument(dir, next);
  return next;
}

/** Persist the reader position (page, optional char offset). Pass null to clear. */
export function updateReadingPosition(
  dataDir: string,
  projectId: string,
  literatureId: string,
  position: LiteratureReadPosition | null,
): LiteratureDocument {
  const { document, dir } = requireDocument(dataDir, projectId, literatureId);
  const readPosition = normalizeReadPosition(position, document.pageCount);
  const next: LiteratureDocument = { ...document, readPosition };
  writeDocument(dir, next);
  return next;
}

/** Delete a literature document and all of its files (PDF, metadata, pages, chunks). */
export function deleteLiterature(dataDir: string, projectId: string, literatureId: string): DeleteLiteratureResult {
  const project = assertProjectId(projectId);
  const id = assertLiteratureId(literatureId);
  const root = projectLiteratureRoot(dataDir, project);
  const dir = literatureDir(dataDir, project, id);
  if (!fs.existsSync(dir)) return { deleted: false, literatureId: id, removedFiles: [] };
  assertNoSymlink(aiRoot(dataDir), dir);
  const removedFiles = relativeFilesIn(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  try {
    removeEmptyParents(root, root);
    if (fs.existsSync(root) && fs.readdirSync(root).length === 0) fs.rmdirSync(root);
  } catch {
    /* empty-dir cleanup is best effort */
  }
  return { deleted: true, literatureId: id, removedFiles };
}

/** Remove all literature data for a project (used when the project is deleted). */
export function cleanProjectLiteratureData(dataDir: string, projectId: string): number {
  const project = assertProjectId(projectId);
  const root = projectLiteratureRoot(dataDir, project);
  if (!fs.existsSync(root)) return 0;
  let count = 0;
  try {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory() && isValidLiteratureId(entry.name)) count += 1;
      fs.rmSync(path.join(root, entry.name), { recursive: true, force: true });
    }
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
  return count;
}

