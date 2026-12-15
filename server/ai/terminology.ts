/**
 * EasyTex V0.4 — Project terminology service.
 *
 * Owns the project-scoped terminology bank:
 *  - validated, atomic persistence at <dataDir>/ai/projects/<projectId>/terms.json
 *  - deterministic term candidate extraction from literature chunks (+ optional AI enrichment)
 *  - review / merge workflow, conflict detection, preferred-translation resolution
 *  - prompt glossary export (confirmed terms + clearly separated pending suggestions)
 *  - LaTeX consistency checks (first-use full form, undefined abbreviations, translation/alias variants)
 *  - RFC4180-ish CSV and JSON import/export
 *
 * Security / honesty invariants:
 *  - Every entry point validates projectId and never reads/writes another project's data.
 *  - Source quotes are only ever created from exact substrings of the cited chunk/text.
 *  - AI-supplied Chinese translations are stored with origin='ai' and reviewStatus='pending';
 *    when an existing English-only approved term receives an AI translation it is re-opened
 *    as pending so AI text can never be mistaken for source-provided data.
 *  - Extracted candidates without a verified quote are dropped; AI suggestions can never
 *    invent terms or sources (only enrich extracted candidates with verified quotes).
 *
 * Public API (all project-scoped, dataDir-first, projectId validated with assertProjectId):
 *  - listTerms / getTerm / saveTerm / saveTerms / deleteTerm — management + optimistic concurrency
 *    (listTerms includes merged history by default; pass includeMerged:false to hide it)
 *  - reviewTerm / mergeTerms — approve, reject, reopen, merge (source → merged, aliases/evidence moved)
 *  - detectTermConflicts / detectProjectTermConflicts — abbreviation-conflict + alias-conflict
 *  - resolveTermTranslation — preferredTranslation > approved chinese > AI suggestion
 *  - extractTermCandidates — deterministic heuristics + optional AI callback; persists pending candidates
 *    by default (persist:false for preview); reads server/ai/knowledgeBase lazily unless chunks/texts injected
 *  - checkTermConsistency — first-use full form, undefined abbreviations, translation/alias variants, conflicts
 *  - promptTerms — confirmed approved glossary + clearly separated pending suggestions (bounded by maxChars)
 *  - exportTerms / importTerms — CSV (RFC4180-ish, BOM, CRLF) + JSON (lossless round-trip); importTerms
 *    accepts (dataDir, projectId, {format?, content}) or the facade form (dataDir, projectId, format, content)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  DocumentChunk,
  DocumentContentType,
  LiteratureDocument,
  TermConsistencyIssue,
  TermConsistencyReport,
  TermExtractionResult,
  TermImportResult,
  TermOrigin,
  TermRecord,
  TermReviewStatus,
  TermSourceReference,
} from '../../shared/aiContracts';
import { detectMainFile, extensionOf, validateProjectPath } from '../../shared/fileTypes';
import { ApiError, assertProjectId } from '../paths';
import { listProjectFiles, readProjectTextFile } from '../projectFiles';

/* ========================================================================== */
/* Constants                                                                  */
/* ========================================================================== */

export const TERMS_STORE_VERSION = 1;
export const TERMS_DIR_NAME = 'ai';
const TERM_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,79}$/;
const ABBREVIATION_RE = /^[A-Za-z0-9][A-Za-z0-9.\-+/]{0,31}$/;
const MAX_ENGLISH_CHARS = 300;
const MAX_TRANSLATION_CHARS = 300;
const MAX_ALIAS_CHARS = 200;
const MAX_ALIASES = 24;
const MAX_DEFINITION_CHARS = 1000;
const MAX_NOTES_CHARS = 2000;
const MAX_QUOTE_CHARS = 4000;
const MAX_SOURCE_REFS = 24;
const MAX_IMPORT_ROWS = 5000;
const MAX_CONSISTENCY_CHARS = 400_000;
const DEFAULT_PROMPT_MAX_CHARS = 4000;
const MAX_EXTRACTION_SEGMENTS = 2000;
const MAX_SEGMENT_CHARS = 24_000;
const MAX_EXTRACTED_CANDIDATES = 400;

const REVIEW_STATUSES: TermReviewStatus[] = ['pending', 'approved', 'rejected', 'merged'];
const ORIGINS: TermOrigin[] = ['ai', 'user', 'imported', 'literature'];
const STATUS_ORDER: Record<TermReviewStatus, number> = { approved: 0, pending: 1, rejected: 2, merged: 3 };

/* ========================================================================== */
/* Public types                                                               */
/* ========================================================================== */

export interface TermListOptions {
  /** Only return terms with this review status. */
  status?: TermReviewStatus | 'all';
  /** Include merged history records (default true; pass false to hide merged history). */
  includeMerged?: boolean;
  /** Include rejected records (default true). */
  includeRejected?: boolean;
  /** Case-insensitive substring filter over english/chinese/abbreviation/aliases/definition. */
  query?: string;
}

/** Upsert payload for a manual/user term. Omitted fields keep existing values on update. */
export interface TermInput {
  termId?: string;
  projectId?: string;
  english?: string;
  chinese?: string;
  abbreviation?: string;
  aliases?: string[] | string;
  definition?: string;
  sourceReferences?: TermSourceReference[];
  confidence?: number;
  reviewStatus?: TermReviewStatus;
  preferredTranslation?: string;
  notes?: string;
  origin?: TermOrigin;
  /** Optimistic concurrency: when set, update fails with 409 if the stored version differs. */
  expectedVersion?: number;
}

export interface TermSaveSummary {
  terms: TermRecord[];
  created: number;
  updated: number;
}

export type TermReviewAction = 'approve' | 'reject' | 'pending' | 'merge';

export interface TermReviewInput {
  action: TermReviewAction;
  /** Required when action === 'merge'. */
  targetTermId?: string;
  preferredTranslation?: string;
  chinese?: string;
  notes?: string;
  /** Aliases to add while reviewing (same as addAliases; facade-compatible name). */
  aliases?: string[] | string;
  addAliases?: string[] | string;
  expectedVersion?: number;
}

export interface TermReviewResult {
  term: TermRecord;
  target?: TermRecord;
  merged?: boolean;
  movedAliases?: string[];
  /** All project terms after the action (fresh conflict annotations attached). */
  terms?: TermRecord[];
  /** Project conflicts after the action (abbreviation-conflict / alias-conflict). */
  conflicts?: TermConflict[];
}

export interface TermMergeResult {
  source: TermRecord;
  target: TermRecord;
  movedAliases: string[];
  movedTranslation: boolean;
  /** All project terms after the merge (fresh conflict annotations attached). */
  terms?: TermRecord[];
  /** Project conflicts after the merge. */
  conflicts?: TermConflict[];
}

export interface TermConflict {
  kind: 'abbreviation-conflict' | 'alias-conflict';
  message: string;
  termIds: string[];
  /** Shared abbreviation (abbreviation-conflict) or conflicting value (alias-conflict). */
  value?: string;
  abbreviation?: string;
  severity: 'warn' | 'error';
}

export type TermTranslationSource = 'preferred' | 'approved' | 'ai-suggestion' | 'pending' | 'none';

export interface ResolvedTermTranslation {
  translation: string;
  /** Priority: user preferredTranslation > approved chinese > AI suggestion. */
  source: TermTranslationSource;
  /** True only for an approved term with a confirmed translation. */
  confirmed: boolean;
}

export interface TermExtractionText {
  text: string;
  literatureId?: string;
  literatureTitle?: string;
  page?: number;
  chunkId?: string;
  section?: string;
  contentType?: DocumentContentType;
  order?: number;
}

/** A document chunk with optional literature title metadata (as returned by knowledgeBase.listChunks). */
export interface TermExtractionChunk extends DocumentChunk {
  literatureTitle?: string;
}

export interface TermModelSuggestionRequest {
  projectId: string;
  locale: 'zh' | 'en';
  candidates: Array<{
    termId: string;
    english: string;
    abbreviation: string;
    definition: string;
    quote: string;
    chunkId?: string;
    literatureId?: string;
    literatureTitle?: string;
    page?: number;
  }>;
  /** Existing confirmed translations, so the model can stay consistent with the project. */
  existingTranslations: Array<{ english: string; abbreviation: string; chinese: string; preferredTranslation: string }>;
}

export interface TermModelSuggestion {
  /** Match an extracted candidate by termId, english, or (unique) abbreviation. */
  termId?: string;
  english?: string;
  abbreviation?: string;
  /** Chinese translation suggestion for the candidate (stored as AI suggestion, pending). */
  chinese?: string;
  /** Definition suggestion; accepted only together with a verified exact quote. */
  definition?: string;
  /** Exact quote from a real chunk; required for definition/source enrichment. */
  quote?: string;
  chunkId?: string;
  literatureId?: string;
  page?: number;
  confidence?: number;
}

export type TermModelSuggestionFn = (
  request: TermModelSuggestionRequest,
) => Promise<{ suggestions: TermModelSuggestion[] }> | { suggestions: TermModelSuggestion[] };

export interface TermExtractionOptions {
  /** Restrict extraction to these literature documents (disk path or injected chunks). */
  literatureIds?: string[];
  /** Injected plain texts (bypasses the literature store; useful for previews and tests). */
  texts?: TermExtractionText[];
  /** Injected chunks (bypasses the literature store). */
  chunks?: TermExtractionChunk[];
  /** Optional literature metadata to resolve titles / result literatureIds. */
  literature?: LiteratureDocument[];
  /** Optional title overrides keyed by literatureId. */
  literatureTitles?: Record<string, string>;
  /** Persist candidates into the project term bank (default true). */
  persist?: boolean;
  /** Optional AI enrichment callback. Deterministic extraction never depends on it. */
  model?: TermModelSuggestionFn;
  locale?: 'zh' | 'en';
  maxCandidates?: number;
}

export interface TermExtractionServiceResult extends TermExtractionResult {
  created: number;
  updated: number;
  skipped: number;
  persisted: boolean;
  warnings: string[];
}

export interface TermConsistencyFile {
  path: string;
  content: string;
  objectId?: string;
}

export interface TermConsistencyOptions {
  /** Injected files win over disk reads (used for deterministic tests and snippet checks). */
  files?: TermConsistencyFile[];
  /** Project-relative files to check when reading from disk (default: main.tex + all .tex files). */
  selectedFiles?: string[];
  /** Main entry file used for ordering; defaults to 'main.tex' (fallback: detectMainFile). */
  mainFile?: string;
  /** Extensions to inspect when reading project files from disk (default ['tex']). */
  extensions?: string[];
  maxTotalChars?: number;
  /** Also flag unknown all-caps abbreviations that are never defined (default false; noisy). */
  detectUnregisteredAbbreviations?: boolean;
}

export interface TermImportOptions {
  format?: 'csv' | 'json';
  /** Default review status for rows without an explicit status (default pending). */
  defaultReviewStatus?: 'pending' | 'approved';
  /** Validate + count without writing the store. */
  dryRun?: boolean;
}

export interface TermImportInput extends TermImportOptions {
  content: string;
}

export interface TermImportServiceResult extends TermImportResult {
  dryRun: boolean;
}

export interface TermExportOptions {
  /** Which review statuses to include (default ['approved', 'pending']). */
  statuses?: TermReviewStatus[];
  includeRejected?: boolean;
  includeMerged?: boolean;
  /** CSV only: prefix UTF-8 BOM for Excel compatibility (default true). */
  bom?: boolean;
}

export interface TermExportResult {
  format: 'csv' | 'json';
  content: string;
  filename: string;
  count: number;
}

export interface PromptTermEntry {
  termId: string;
  english: string;
  abbreviation: string;
  /** Resolved translation: preferredTranslation > approved chinese > pending suggestion. */
  chinese: string;
  translationSource: TermTranslationSource;
  confirmed: boolean;
  reviewStatus: TermReviewStatus;
  origin: TermOrigin;
  definition?: string;
  aliases?: string[];
}

export interface PromptTermsOptions {
  maxTerms?: number;
  maxPending?: number;
  /** Alias for maxPending (used by the research-context builder). */
  pendingLimit?: number;
  maxChars?: number;
  /** Include pending translation suggestions in a clearly separated section (default true). */
  includePending?: boolean;
  includeDefinitions?: boolean;
  locale?: 'zh' | 'en';
  /** Optional current writing context; terms mentioned in it are prioritized. */
  focusText?: string;
}

export interface PromptTermsResult {
  projectId: string;
  confirmed: PromptTermEntry[];
  pending: PromptTermEntry[];
  /** Prompt-ready glossary text; empty when no terms are available. */
  text: string;
  stats: {
    total: number;
    confirmed: number;
    pending: number;
    omittedConfirmed: number;
    omittedPending: number;
    chars: number;
    truncated: boolean;
  };
  generatedAt: string;
}

/* ========================================================================== */
/* Small helpers                                                              */
/* ========================================================================== */

function nowIso(): string {
  return new Date().toISOString();
}

function cmpStr(a: string, b: string): number {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  if (x < y) return -1;
  if (x > y) return 1;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function badRequest(message: string, code = 'invalid-term', details?: unknown): never {
  throw new ApiError(400, code, message, details);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cloneTerm(term: TermRecord): TermRecord {
  return {
    ...term,
    aliases: [...term.aliases],
    sourceReferences: term.sourceReferences.map((ref) => ({ ...ref })),
    ...(term.mergedInto !== undefined ? { mergedInto: term.mergedInto } : {}),
    ...(term.conflict ? { conflict: { ...term.conflict, ...(term.conflict.terms ? { terms: [...term.conflict.terms] } : {}), ...(term.conflict.abbreviation ? { abbreviation: [...term.conflict.abbreviation] } : {}) } } : {}),
  };
}

function stripComputed(term: TermRecord): TermRecord {
  const { conflict: _conflict, ...rest } = cloneTerm(term);
  return rest as TermRecord;
}

function assertDataDir(dataDir: string): string {
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    throw new ApiError(400, 'invalid-data-dir', 'dataDir must be a non-empty string.');
  }
  return path.resolve(dataDir);
}

/* ========================================================================== */
/* Storage                                                                    */
/* ========================================================================== */

/** Absolute path of the project's terminology store: <dataDir>/ai/projects/<projectId>/terms.json. */
export function getTermsFilePath(dataDir: string, projectId: string): string {
  const id = assertProjectId(projectId);
  const base = assertDataDir(dataDir);
  const root = path.resolve(base, TERMS_DIR_NAME, 'projects');
  const dir = path.resolve(root, id);
  if (dir !== root && !dir.startsWith(root + path.sep)) {
    throw new ApiError(400, 'invalid-project-id', 'Resolved terminology directory escapes the data directory.');
  }
  const file = path.join(dir, 'terms.json');
  if (!file.startsWith(root + path.sep)) {
    throw new ApiError(400, 'invalid-project-id', 'Resolved terminology file escapes the data directory.');
  }
  return file;
}

interface TermsStore {
  version: number;
  projectId: string;
  updatedAt: string;
  terms: TermRecord[];
}

function corruptStore(message: string): never {
  throw new ApiError(500, 'terms-store-corrupt', 'Terminology store is corrupt: ' + message);
}

function coerceStoredTerm(raw: unknown, projectId: string): TermRecord | null {
  if (!isPlainObject(raw)) return null;
  const termId = typeof raw.termId === 'string' && TERM_ID_RE.test(raw.termId) ? raw.termId : '';
  const english = typeof raw.english === 'string' ? raw.english.replace(/\s+/g, ' ').trim() : '';
  if (!termId || !english) return null;
  const reviewStatus = REVIEW_STATUSES.includes(raw.reviewStatus as TermReviewStatus) ? (raw.reviewStatus as TermReviewStatus) : 'pending';
  const origin = ORIGINS.includes(raw.origin as TermOrigin) ? (raw.origin as TermOrigin) : 'imported';
  const aliases = Array.isArray(raw.aliases)
    ? raw.aliases.filter((a): a is string => typeof a === 'string' && a.trim().length > 0).map((a) => a.trim()).slice(0, MAX_ALIASES)
    : [];
  const refs: TermSourceReference[] = [];
  if (Array.isArray(raw.sourceReferences)) {
    for (const item of raw.sourceReferences) {
      if (!isPlainObject(item)) continue;
      if (typeof item.quote !== 'string' || !item.quote.trim()) continue;
      const ref: TermSourceReference = { quote: item.quote };
      if (typeof item.literatureId === 'string' && item.literatureId) ref.literatureId = item.literatureId;
      if (typeof item.literatureTitle === 'string' && item.literatureTitle) ref.literatureTitle = item.literatureTitle;
      if (typeof item.page === 'number' && Number.isInteger(item.page) && item.page >= 1) ref.page = item.page;
      if (typeof item.chunkId === 'string' && item.chunkId) ref.chunkId = item.chunkId;
      if (typeof item.file === 'string' && item.file) ref.file = item.file;
      if (typeof item.line === 'number' && Number.isInteger(item.line) && item.line >= 1) ref.line = item.line;
      refs.push(ref);
      if (refs.length >= MAX_SOURCE_REFS) break;
    }
  }
  const createdAt = typeof raw.createdAt === 'string' && !Number.isNaN(Date.parse(raw.createdAt)) ? raw.createdAt : nowIso();
  const updatedAt = typeof raw.updatedAt === 'string' && !Number.isNaN(Date.parse(raw.updatedAt)) ? raw.updatedAt : createdAt;
  const term: TermRecord = {
    termId,
    projectId,
    english,
    chinese: typeof raw.chinese === 'string' ? raw.chinese.trim() : '',
    abbreviation: typeof raw.abbreviation === 'string' ? raw.abbreviation.trim() : '',
    aliases,
    definition: typeof raw.definition === 'string' ? raw.definition : '',
    sourceReferences: refs,
    confidence: typeof raw.confidence === 'number' && Number.isFinite(raw.confidence) ? clamp(raw.confidence, 0, 1) : 0.8,
    reviewStatus,
    preferredTranslation: typeof raw.preferredTranslation === 'string' ? raw.preferredTranslation.trim() : '',
    notes: typeof raw.notes === 'string' ? raw.notes : '',
    version: typeof raw.version === 'number' && Number.isInteger(raw.version) && raw.version >= 1 ? raw.version : 1,
    origin,
    createdAt,
    updatedAt,
  };
  if (typeof raw.mergedInto === 'string' && TERM_ID_RE.test(raw.mergedInto)) term.mergedInto = raw.mergedInto;
  return term;
}

interface ReadStoreResult {
  terms: TermRecord[];
  exists: boolean;
}

function readTermsStore(dataDir: string, projectId: string): ReadStoreResult {
  const file = getTermsFilePath(dataDir, projectId);
  if (!fs.existsSync(file)) return { terms: [], exists: false };
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    throw new ApiError(500, 'terms-read-failed', 'Terminology store could not be read.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    corruptStore('file is not valid JSON.');
  }
  if (!isPlainObject(parsed)) corruptStore('top-level value must be an object.');
  if (parsed.version !== TERMS_STORE_VERSION) corruptStore('unsupported version ' + String(parsed.version) + '.');
  if (parsed.projectId !== projectId) {
    throw new ApiError(500, 'terms-project-mismatch', 'Terminology store belongs to a different project.');
  }
  if (!Array.isArray(parsed.terms)) corruptStore('terms must be an array.');
  const seen = new Set<string>();
  const terms: TermRecord[] = [];
  for (const item of parsed.terms) {
    const rec = coerceStoredTerm(item, projectId);
    if (!rec || seen.has(rec.termId)) continue;
    seen.add(rec.termId);
    terms.push(rec);
  }
  return { terms, exists: true };
}

function writeTermsStore(dataDir: string, projectId: string, terms: TermRecord[]): void {
  const file = getTermsFilePath(dataDir, projectId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload: TermsStore = {
    version: TERMS_STORE_VERSION,
    projectId,
    updatedAt: nowIso(),
    terms: terms.map((term) => stripComputed(term)),
  };
  const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmp, 'w');
    fs.writeFileSync(fd, JSON.stringify(payload, null, 2), 'utf8');
    try {
      fs.fsyncSync(fd);
    } catch {
      /* fsync is best-effort on some filesystems */
    }
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, file);
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    throw error instanceof ApiError ? error : new ApiError(500, 'terms-write-failed', 'Terminology store could not be written.');
  }
}

/* ========================================================================== */
/* Validation / normalisation                                                 */
/* ========================================================================== */

function normalizeTermId(value: unknown): string {
  if (typeof value !== 'string' || !TERM_ID_RE.test(value.trim())) {
    badRequest('termId must match [A-Za-z0-9_-] and be 2-80 characters long.', 'invalid-term-id');
  }
  return value.trim();
}

function generateTermId(existingIds?: Set<string>): string {
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = 'term-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
    if (!existingIds || !existingIds.has(candidate)) return candidate;
  }
  return 'term-' + crypto.randomBytes(10).toString('hex');
}

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function normalizeEnglish(value: unknown, field = 'english'): string {
  if (typeof value !== 'string') badRequest(field + ' must be a string.');
  const cleaned = value.replace(/\s+/g, ' ').trim();
  if (!cleaned) badRequest(field + ' must not be empty.');
  if (cleaned.length > MAX_ENGLISH_CHARS) badRequest(field + ' must be at most ' + MAX_ENGLISH_CHARS + ' characters.');
  if (/[\u0000-\u001f\u007f]/.test(cleaned)) badRequest(field + ' contains control characters.');
  return cleaned;
}

function normalizeShortText(value: unknown, field: string, max: number, opts?: { allowNewlines?: boolean }): string {
  if (typeof value !== 'string') badRequest(field + ' must be a string.');
  const cleaned = value.replace(/\r\n?/g, '\n').trim();
  if (cleaned.length > max) badRequest(field + ' must be at most ' + max + ' characters.');
  if (CONTROL_CHARS_RE.test(cleaned)) badRequest(field + ' contains control characters.');
  if (!opts?.allowNewlines && /\n/.test(cleaned)) {
    return cleaned.replace(/\s+/g, ' ').trim();
  }
  return opts?.allowNewlines ? cleaned : cleaned.replace(/[ \t]+/g, ' ');
}

function normalizeAbbreviation(value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') badRequest('abbreviation must be a string.');
  const cleaned = value.trim();
  if (!cleaned) return '';
  if (cleaned.length > 32) badRequest('abbreviation must be at most 32 characters.');
  if (!ABBREVIATION_RE.test(cleaned) || !/[A-Za-z]/.test(cleaned)) {
    badRequest('abbreviation must contain letters (and optionally digits) and only letters, digits, . - + / (no spaces).');
  }
  return cleaned;
}

/** Normalized comparison key: lowercase, hyphens/punctuation collapsed to spaces, CJK preserved. */
function normKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[^a-z0-9\u3400-\u9fff]+/g, ' ')
    .trim();
}

function normalizeAliasesInput(value: unknown, english: string, abbreviation: string): string[] {
  let rawList: string[];
  if (value === undefined || value === null || value === '') {
    rawList = [];
  } else if (typeof value === 'string') {
    rawList = value.split(/[;|\n]/);
  } else if (Array.isArray(value)) {
    rawList = [];
    for (const item of value) {
      if (typeof item !== 'string') badRequest('aliases must be an array of strings.');
      rawList.push(item);
    }
  } else {
    badRequest('aliases must be a string or an array of strings.');
  }
  const englishKey = normKey(english);
  const abbrKey = abbreviation ? abbreviation.toLowerCase() : '';
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawList) {
    const alias = item.replace(/\s+/g, ' ').trim();
    if (!alias) continue;
    if (alias.length > MAX_ALIAS_CHARS) badRequest('alias must be at most ' + MAX_ALIAS_CHARS + ' characters.');
    if (CONTROL_CHARS_RE.test(alias)) badRequest('alias contains control characters.');
    const key = normKey(alias);
    if (!key || key === englishKey) continue;
    if (abbrKey && alias.toLowerCase() === abbrKey) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(alias);
    if (out.length >= MAX_ALIASES) break;
  }
  return out;
}

function normalizeSourceReferences(value: unknown): TermSourceReference[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) badRequest('sourceReferences must be an array.');
  const refs: TermSourceReference[] = [];
  for (const item of value) {
    if (!isPlainObject(item)) badRequest('each source reference must be an object.');
    if (typeof item.quote !== 'string' || !item.quote.trim()) badRequest('source reference quote must be a non-empty string.');
    if (item.quote.length > MAX_QUOTE_CHARS) badRequest('source reference quote must be at most ' + MAX_QUOTE_CHARS + ' characters.');
    const ref: TermSourceReference = { quote: item.quote };
    if (item.literatureId !== undefined && item.literatureId !== '') {
      if (typeof item.literatureId !== 'string' || item.literatureId.length > 200) badRequest('source reference literatureId is invalid.');
      ref.literatureId = item.literatureId;
    }
    if (item.literatureTitle !== undefined && item.literatureTitle !== '') {
      if (typeof item.literatureTitle !== 'string' || item.literatureTitle.length > 300) badRequest('source reference literatureTitle is invalid.');
      ref.literatureTitle = item.literatureTitle;
    }
    if (item.page !== undefined && item.page !== null) {
      if (typeof item.page !== 'number' || !Number.isInteger(item.page) || item.page < 1) badRequest('source reference page must be a positive integer.');
      ref.page = item.page;
    }
    if (item.chunkId !== undefined && item.chunkId !== '') {
      if (typeof item.chunkId !== 'string' || item.chunkId.length > 200) badRequest('source reference chunkId is invalid.');
      ref.chunkId = item.chunkId;
    }
    if (item.file !== undefined && item.file !== '') {
      if (typeof item.file !== 'string' || item.file.length > 240) badRequest('source reference file is invalid.');
      ref.file = item.file;
    }
    if (item.line !== undefined && item.line !== null) {
      if (typeof item.line !== 'number' || !Number.isInteger(item.line) || item.line < 1) badRequest('source reference line must be a positive integer.');
      ref.line = item.line;
    }
    refs.push(ref);
    if (refs.length >= MAX_SOURCE_REFS) break;
  }
  return refs;
}

function normalizeConfidence(value: unknown, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) badRequest('confidence must be a number between 0 and 1.');
  if (value < 0 || value > 1) badRequest('confidence must be between 0 and 1.');
  return value;
}

function defaultConfidenceForOrigin(origin: TermOrigin): number {
  switch (origin) {
    case 'user':
      return 1;
    case 'imported':
      return 0.9;
    case 'literature':
      return 0.7;
    case 'ai':
    default:
      return 0.6;
  }
}

function normalizeReviewStatus(value: unknown): TermReviewStatus {
  if (typeof value !== 'string' || !REVIEW_STATUSES.includes(value as TermReviewStatus)) {
    badRequest('reviewStatus must be one of ' + REVIEW_STATUSES.join(', ') + '.');
  }
  return value as TermReviewStatus;
}

function normalizeOrigin(value: unknown): TermOrigin {
  if (typeof value !== 'string' || !ORIGINS.includes(value as TermOrigin)) {
    badRequest('origin must be one of ' + ORIGINS.join(', ') + '.');
  }
  return value as TermOrigin;
}

function refKey(ref: TermSourceReference): string {
  return [ref.literatureId ?? '', ref.chunkId ?? '', ref.page ?? '', ref.file ?? '', ref.line ?? '', ref.quote].join('\u0001');
}

function mergeSourceRefs(base: TermSourceReference[], incoming: TermSourceReference[]): TermSourceReference[] {
  const seen = new Set(base.map(refKey));
  const out = base.map((ref) => ({ ...ref }));
  for (const ref of incoming) {
    const key = refKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...ref });
    if (out.length >= MAX_SOURCE_REFS) break;
  }
  return out;
}

function mergeAliases(base: string[], incoming: string[], english: string, abbreviation: string): { aliases: string[]; added: string[] } {
  const englishKey = normKey(english);
  const abbrKey = abbreviation.toLowerCase();
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of [...base, ...incoming]) {
    const alias = item.replace(/\s+/g, ' ').trim();
    if (!alias) continue;
    const key = normKey(alias);
    if (!key || key === englishKey) continue;
    if (abbrKey && alias.toLowerCase() === abbrKey) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(alias);
  }
  const baseKeys = new Set(base.map(normKey));
  const added = out.filter((alias) => !baseKeys.has(normKey(alias)));
  return { aliases: out.slice(0, MAX_ALIASES), added };
}

/* ========================================================================== */
/* Conflict detection, listing and translation priority                       */
/* ========================================================================== */

/**
 * Detect abbreviation conflicts (same abbreviation mapped to different full forms)
 * and alias conflicts (an alias/canonical name owned by two different terms).
 * Rejected and merged records do not participate.
 */
export function detectTermConflicts(terms: TermRecord[]): TermConflict[] {
  const active = terms.filter((t) => t.reviewStatus !== 'merged' && t.reviewStatus !== 'rejected');
  const conflicts: TermConflict[] = [];

  // --- abbreviation conflicts: same abbreviation, different full forms ---
  const byAbbr = new Map<string, TermRecord[]>();
  for (const term of active) {
    const raw = term.abbreviation.trim();
    if (!raw) continue;
    const key = raw.toUpperCase();
    const list = byAbbr.get(key);
    if (list) list.push(term);
    else byAbbr.set(key, [term]);
  }
  for (const key of [...byAbbr.keys()].sort(cmpStr)) {
    const group = byAbbr.get(key) as TermRecord[];
    const forms = new Map<string, TermRecord>();
    for (const term of group) {
      const formKey = normKey(term.english);
      if (!forms.has(formKey)) forms.set(formKey, term);
    }
    if (forms.size > 1) {
      const termIds = [...new Set(group.map((t) => t.termId))].sort(cmpStr);
      const fullForms = [...forms.values()].map((t) => t.english);
      const display = group[0].abbreviation;
      conflicts.push({
        kind: 'abbreviation-conflict',
        message: 'Abbreviation "' + display + '" is defined by multiple full forms: ' + fullForms.map((f) => '"' + f + '"').join(', ') + '.',
        termIds,
        value: display,
        abbreviation: display,
        severity: 'error',
      });
    }
  }

  // --- alias conflicts: alias == other term's canonical english or shared alias ---
  const seen = new Set<string>();
  for (const term of active) {
    const ownEnglishKey = normKey(term.english);
    for (const alias of term.aliases) {
      const key = normKey(alias);
      if (!key || key === ownEnglishKey) continue;
      const others = active.filter((other) => {
        if (other.termId === term.termId) return false;
        const otherEnglishKey = normKey(other.english);
        if (otherEnglishKey === ownEnglishKey) return false;
        if (otherEnglishKey === key) return true;
        return other.aliases.some((a) => normKey(a) === key);
      });
      if (others.length === 0) continue;
      const involved = [term, ...others];
      const termIds = [...new Set(involved.map((t) => t.termId))].sort(cmpStr);
      const dedupeKey = key + '|' + termIds.join(',');
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      let message: string;
      if (others.length === 1 && normKey(others[0].english) === key) {
        message = 'Alias "' + alias + '" of term "' + term.english + '" conflicts with the canonical term "' + others[0].english + '".';
      } else {
        message = 'Alias "' + alias + '" is shared by multiple terms: ' + involved.map((t) => '"' + t.english + '"').join(', ') + '.';
      }
      conflicts.push({ kind: 'alias-conflict', message, termIds, value: alias, severity: 'warn' });
    }
  }
  return conflicts;
}

function buildConflictMap(terms: TermRecord[]): Map<string, { abbreviation?: string[]; terms: string[] }> {
  const map = new Map<string, { abbreviation?: string[]; terms: string[] }>();
  for (const conflict of detectTermConflicts(terms)) {
    for (const termId of conflict.termIds) {
      const entry = map.get(termId) ?? { terms: [] as string[] };
      if (conflict.kind === 'abbreviation-conflict' && conflict.abbreviation) {
        const list = entry.abbreviation ?? [];
        if (!list.includes(conflict.abbreviation)) list.push(conflict.abbreviation);
        entry.abbreviation = list;
      }
      for (const other of conflict.termIds) {
        if (other !== termId && !entry.terms.includes(other)) entry.terms.push(other);
      }
      map.set(termId, entry);
    }
  }
  for (const entry of map.values()) entry.terms.sort(cmpStr);
  return map;
}

function annotateTerms(terms: TermRecord[], allTerms: TermRecord[]): TermRecord[] {
  const conflictMap = buildConflictMap(allTerms);
  return terms.map((term) => {
    const base = stripComputed(term);
    const conflict = conflictMap.get(base.termId);
    if (!conflict) return base;
    const annotated: TermRecord = { ...base, conflict: { terms: [...conflict.terms] } };
    if (conflict.abbreviation && conflict.abbreviation.length) annotated.conflict!.abbreviation = [...conflict.abbreviation];
    return annotated;
  });
}

/** Detect conflicts in the project's stored term bank (rejected/merged excluded). */
export function detectProjectTermConflicts(dataDir: string, projectId: string): TermConflict[] {
  const id = assertProjectId(projectId);
  return detectTermConflicts(readTermsStore(dataDir, id).terms);
}

function selectTerms(terms: TermRecord[], options: TermListOptions): TermRecord[] {
  const statusFilter = options.status && options.status !== 'all' ? options.status : undefined;
  const includeMerged = options.includeMerged !== false;
  const includeRejected = options.includeRejected !== false;
  const query = typeof options.query === 'string' ? options.query.trim().toLowerCase() : '';
  let list = terms.filter((term) => {
    if (statusFilter) return term.reviewStatus === statusFilter;
    if (term.reviewStatus === 'merged') return includeMerged;
    if (term.reviewStatus === 'rejected') return includeRejected;
    return true;
  });
  if (query) {
    list = list.filter((term) => {
      const haystack = [term.english, term.chinese, term.abbreviation, term.preferredTranslation, term.definition, term.notes, ...term.aliases]
        .join('\n')
        .toLowerCase();
      return haystack.includes(query);
    });
  }
  return list.sort(
    (a, b) =>
      STATUS_ORDER[a.reviewStatus] - STATUS_ORDER[b.reviewStatus] ||
      cmpStr(a.english, b.english) ||
      cmpStr(a.termId, b.termId),
  );
}

/**
 * List the project's terms (default: all non-merged records, sorted approved → pending → rejected).
 * Conflict annotations are computed fresh and attached to participating records.
 */
export function listTerms(dataDir: string, projectId: string, options: TermListOptions = {}): TermRecord[] {
  const id = assertProjectId(projectId);
  if (options !== undefined && options !== null && !isPlainObject(options)) badRequest('list options must be an object.');
  const store = readTermsStore(dataDir, id);
  return annotateTerms(selectTerms(store.terms, options ?? {}), store.terms);
}

/** Read one term, or null when it does not exist. Conflict annotations are attached. */
export function getTerm(dataDir: string, projectId: string, termId: string): TermRecord | null {
  const id = assertProjectId(projectId);
  if (typeof termId !== 'string' || !TERM_ID_RE.test(termId.trim())) return null;
  const store = readTermsStore(dataDir, id);
  const term = store.terms.find((t) => t.termId === termId.trim());
  if (!term) return null;
  return annotateTerms([term], store.terms)[0];
}

/**
 * Preferred translation priority used by prompts and consistency checks:
 *   approved/user preferredTranslation > approved chinese > AI suggestion.
 * Pending AI suggestions are never `confirmed`. Approved terms with no translation
 * return {source:'none', confirmed:true} (the term itself is confirmed, translation unknown).
 */
export function resolveTermTranslation(
  term: Pick<TermRecord, 'chinese' | 'preferredTranslation' | 'reviewStatus' | 'origin' | 'mergedInto'>,
): ResolvedTermTranslation {
  const preferred = (term.preferredTranslation ?? '').trim();
  const chinese = (term.chinese ?? '').trim();
  if (term.reviewStatus === 'merged' || term.reviewStatus === 'rejected') {
    return { translation: '', source: 'none', confirmed: false };
  }
  if (term.reviewStatus === 'approved') {
    if (preferred) return { translation: preferred, source: 'preferred', confirmed: true };
    if (chinese) return { translation: chinese, source: 'approved', confirmed: true };
    return { translation: '', source: 'none', confirmed: true };
  }
  // pending: preferredTranslation (if the user set one) outranks the chinese candidate
  if (preferred) return { translation: preferred, source: 'preferred', confirmed: false };
  if (chinese) return { translation: chinese, source: term.origin === 'ai' ? 'ai-suggestion' : 'pending', confirmed: false };
  return { translation: '', source: 'none', confirmed: false };
}

/* ========================================================================== */
/* Manual create / update                                                     */
/* ========================================================================== */

function comparableKey(term: TermRecord): string {
  return JSON.stringify({
    english: term.english,
    chinese: term.chinese,
    abbreviation: term.abbreviation,
    aliases: term.aliases,
    definition: term.definition,
    sourceReferences: term.sourceReferences,
    confidence: term.confidence,
    reviewStatus: term.reviewStatus,
    preferredTranslation: term.preferredTranslation,
    notes: term.notes,
    origin: term.origin,
    mergedInto: term.mergedInto ?? null,
  });
}

function duplicateEnglishConflict(terms: TermRecord[], english: string, selfTermId?: string): TermRecord | null {
  const key = normKey(english);
  for (const term of terms) {
    if (selfTermId && term.termId === selfTermId) continue;
    if (term.reviewStatus === 'merged' || term.reviewStatus === 'rejected') continue;
    if (normKey(term.english) === key) return term;
  }
  return null;
}

interface SaveComputation {
  term: TermRecord;
  created: boolean;
  changed: boolean;
}

function computeSaveTerm(terms: TermRecord[], projectId: string, input: TermInput, now: string): SaveComputation {
  if (!isPlainObject(input)) badRequest('term input must be an object.');
  if (input.projectId !== undefined && input.projectId !== projectId) {
    throw new ApiError(400, 'project-mismatch', 'Term projectId does not match the target project.');
  }
  let inputTermId: string | undefined;
  let existingIndex = -1;
  if (input.termId !== undefined && input.termId !== null && input.termId !== '') {
    inputTermId = normalizeTermId(input.termId);
    existingIndex = terms.findIndex((t) => t.termId === inputTermId);
  }
  if (existingIndex >= 0) {
    const existing = terms[existingIndex];
    const expectedVersion = input.expectedVersion;
    if (expectedVersion !== undefined) {
      if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion) || expectedVersion < 1) badRequest('expectedVersion must be a positive integer.');
      if (expectedVersion !== existing.version) {
        throw new ApiError(409, 'term-version-conflict', 'Term was modified by another request.', { currentVersion: existing.version, expectedVersion });
      }
    }
    if (existing.reviewStatus === 'merged') {
      const canRestore = input.reviewStatus === 'pending' || input.reviewStatus === 'approved' || input.reviewStatus === 'rejected';
      if (!canRestore) {
        throw new ApiError(409, 'term-merged', 'Term was merged into another term; update the target term or pass reviewStatus to restore it.');
      }
    }
    const next = cloneTerm(existing);
    if (input.english !== undefined) next.english = normalizeEnglish(input.english);
    if (input.chinese !== undefined) next.chinese = normalizeShortText(input.chinese, 'chinese', MAX_TRANSLATION_CHARS);
    if (input.abbreviation !== undefined) next.abbreviation = normalizeAbbreviation(input.abbreviation);
    if (input.aliases !== undefined) next.aliases = normalizeAliasesInput(input.aliases, next.english, next.abbreviation);
    if (input.definition !== undefined) next.definition = normalizeShortText(input.definition, 'definition', MAX_DEFINITION_CHARS, { allowNewlines: true });
    if (input.sourceReferences !== undefined) next.sourceReferences = normalizeSourceReferences(input.sourceReferences);
    if (input.confidence !== undefined) next.confidence = normalizeConfidence(input.confidence, next.confidence);
    if (input.preferredTranslation !== undefined) next.preferredTranslation = normalizeShortText(input.preferredTranslation, 'preferredTranslation', MAX_TRANSLATION_CHARS);
    if (input.notes !== undefined) next.notes = normalizeShortText(input.notes, 'notes', MAX_NOTES_CHARS, { allowNewlines: true });
    if (input.origin !== undefined) next.origin = normalizeOrigin(input.origin);
    if (input.reviewStatus !== undefined) {
      const status = normalizeReviewStatus(input.reviewStatus);
      if (status === 'merged') badRequest('reviewStatus "merged" is managed by mergeTerms; use reviewTerm/mergeTerms instead.', 'invalid-review-status');
      next.reviewStatus = status;
      delete next.mergedInto;
    }
    const duplicate = duplicateEnglishConflict(terms, next.english, next.termId);
    if (duplicate) {
      throw new ApiError(409, 'duplicate-term', 'A term with this English name already exists: ' + duplicate.english, { existingTermId: duplicate.termId });
    }
    // aliases may now collide with the new english/abbreviation; re-normalize against final values
    next.aliases = normalizeAliasesInput(next.aliases, next.english, next.abbreviation);
    const changed = comparableKey(next) !== comparableKey(existing);
    if (!changed) return { term: existing, created: false, changed: false };
    next.version = existing.version + 1;
    next.updatedAt = now;
    return { term: next, created: false, changed: true };
  }

  // --- create ---
  if (input.expectedVersion !== undefined) {
    throw new ApiError(404, 'term-not-found', 'Term not found: ' + (inputTermId ?? ''));
  }
  if (input.english === undefined) badRequest('english is required to create a term.');
  const english = normalizeEnglish(input.english);
  const duplicate = duplicateEnglishConflict(terms, english);
  if (duplicate) {
    throw new ApiError(409, 'duplicate-term', 'A term with this English name already exists: ' + duplicate.english, { existingTermId: duplicate.termId });
  }
  const abbreviation = input.abbreviation !== undefined ? normalizeAbbreviation(input.abbreviation) : '';
  const origin = input.origin !== undefined ? normalizeOrigin(input.origin) : 'user';
  let reviewStatus: TermReviewStatus = origin === 'user' ? 'approved' : 'pending';
  if (input.reviewStatus !== undefined) {
    reviewStatus = normalizeReviewStatus(input.reviewStatus);
    if (reviewStatus === 'merged') badRequest('reviewStatus "merged" is managed by mergeTerms; use reviewTerm/mergeTerms instead.', 'invalid-review-status');
  }
  const ids = new Set(terms.map((t) => t.termId));
  const termId = inputTermId ?? generateTermId(ids);
  const term: TermRecord = {
    termId,
    projectId,
    english,
    chinese: input.chinese !== undefined ? normalizeShortText(input.chinese, 'chinese', MAX_TRANSLATION_CHARS) : '',
    abbreviation,
    aliases: normalizeAliasesInput(input.aliases, english, abbreviation),
    definition: input.definition !== undefined ? normalizeShortText(input.definition, 'definition', MAX_DEFINITION_CHARS, { allowNewlines: true }) : '',
    sourceReferences: normalizeSourceReferences(input.sourceReferences),
    confidence: normalizeConfidence(input.confidence, defaultConfidenceForOrigin(origin)),
    reviewStatus,
    preferredTranslation: input.preferredTranslation !== undefined ? normalizeShortText(input.preferredTranslation, 'preferredTranslation', MAX_TRANSLATION_CHARS) : '',
    notes: input.notes !== undefined ? normalizeShortText(input.notes, 'notes', MAX_NOTES_CHARS, { allowNewlines: true }) : '',
    version: 1,
    origin,
    createdAt: now,
    updatedAt: now,
  };
  return { term, created: true, changed: true };
}

/**
 * Create or update a manual/project term. On update, omitted fields keep existing values.
 * Manual (origin 'user') creates default to approved; AI/literature/imported creates default to pending.
 * Optimistic concurrency: pass expectedVersion for updates; mismatch → 409.
 */
export function saveTerm(dataDir: string, projectId: string, input: TermInput): TermRecord {
  const id = assertProjectId(projectId);
  const store = readTermsStore(dataDir, id);
  const now = nowIso();
  const result = computeSaveTerm(store.terms, id, input, now);
  let terms = store.terms;
  if (result.created) terms = [...store.terms, result.term];
  else if (result.changed) terms = store.terms.map((t) => (t.termId === result.term.termId ? result.term : t));
  if (result.created || result.changed) writeTermsStore(dataDir, id, terms);
  return annotateTerms([terms.find((t) => t.termId === result.term.termId) as TermRecord], terms)[0];
}

/**
 * Batch upsert (all-or-nothing: validated in memory, written once atomically).
 * Inputs without termId match an existing active term by English name (duplicate → 409).
 */
export function saveTerms(dataDir: string, projectId: string, inputs: TermInput[]): TermSaveSummary {
  const id = assertProjectId(projectId);
  if (!Array.isArray(inputs)) badRequest('terms must be an array.');
  const store = readTermsStore(dataDir, id);
  const now = nowIso();
  let terms = [...store.terms];
  let created = 0;
  let updated = 0;
  const savedIds: string[] = [];
  for (const input of inputs) {
    const result = computeSaveTerm(terms, id, input, now);
    if (result.created) {
      terms = [...terms, result.term];
      created += 1;
    } else if (result.changed) {
      terms = terms.map((t) => (t.termId === result.term.termId ? result.term : t));
      updated += 1;
    }
    if (!savedIds.includes(result.term.termId)) savedIds.push(result.term.termId);
  }
  if (created > 0 || updated > 0) writeTermsStore(dataDir, id, terms);
  const byId = new Map(terms.map((t) => [t.termId, t]));
  const saved = annotateTerms(savedIds.map((tid) => byId.get(tid)).filter((t): t is TermRecord => Boolean(t)), terms);
  return { terms: saved, created, updated };
}

/** Remove a term from the project bank (hard delete; merge is preferred for duplicates). */
export function deleteTerm(dataDir: string, projectId: string, termId: string): { termId: string; deleted: boolean } {
  const id = assertProjectId(projectId);
  const tid = normalizeTermId(termId);
  const store = readTermsStore(dataDir, id);
  const exists = store.terms.some((t) => t.termId === tid);
  if (!exists) return { termId: tid, deleted: false };
  writeTermsStore(dataDir, id, store.terms.filter((t) => t.termId !== tid));
  return { termId: tid, deleted: true };
}

/* ========================================================================== */
/* Review actions and merge                                                   */
/* ========================================================================== */

function requireTerm(terms: TermRecord[], termId: string): TermRecord {
  const tid = normalizeTermId(termId);
  const term = terms.find((t) => t.termId === tid);
  if (!term) throw new ApiError(404, 'term-not-found', 'Term not found: ' + tid);
  return term;
}

function checkExpectedVersion(term: TermRecord, expectedVersion: unknown): void {
  if (expectedVersion === undefined || expectedVersion === null) return;
  if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
    badRequest('expectedVersion must be a positive integer.');
  }
  if (term.version !== expectedVersion) {
    throw new ApiError(409, 'term-version-conflict', 'Term was modified by another request.', { currentVersion: term.version, expectedVersion });
  }
}

/**
 * Apply a review action to a term: approve / reject / reopen as pending / merge.
 * `chinese`/`preferredTranslation`/`notes`/`addAliases` may be supplied with the action.
 * Merge delegates to mergeTerms (source becomes merged, target receives aliases/evidence).
 */
export function reviewTerm(
  dataDir: string,
  projectId: string,
  termId: string,
  review: TermReviewInput | TermReviewAction,
  extra?: Omit<TermReviewInput, 'action'>,
): TermReviewResult {
  const id = assertProjectId(projectId);
  const req: TermReviewInput = typeof review === 'string' ? { ...(extra ?? {}), action: review } : review;
  if (!isPlainObject(req)) badRequest('review input must be an object or action string.');
  if (!['approve', 'reject', 'pending', 'merge'].includes(req.action)) {
    badRequest('review action must be one of approve, reject, pending, merge.');
  }
  if (req.action === 'merge') {
    if (!req.targetTermId) badRequest('targetTermId is required for merge.');
    const merged = mergeTerms(dataDir, id, termId, req.targetTermId, { expectedVersion: req.expectedVersion });
    return {
      term: merged.source,
      target: merged.target,
      merged: true,
      movedAliases: merged.movedAliases,
      terms: merged.terms,
      conflicts: merged.conflicts,
    };
  }
  const store = readTermsStore(dataDir, id);
  const existing = requireTerm(store.terms, termId);
  if (existing.reviewStatus === 'merged') {
    throw new ApiError(409, 'term-merged', 'Term was merged into another term; review the target term instead.');
  }
  checkExpectedVersion(existing, req.expectedVersion);
  const now = nowIso();
  const next = cloneTerm(existing);
  next.reviewStatus = req.action === 'approve' ? 'approved' : req.action === 'reject' ? 'rejected' : 'pending';
  delete next.mergedInto;
  if (req.preferredTranslation !== undefined) next.preferredTranslation = normalizeShortText(req.preferredTranslation, 'preferredTranslation', MAX_TRANSLATION_CHARS);
  if (req.chinese !== undefined) next.chinese = normalizeShortText(req.chinese, 'chinese', MAX_TRANSLATION_CHARS);
  if (req.notes !== undefined) next.notes = normalizeShortText(req.notes, 'notes', MAX_NOTES_CHARS, { allowNewlines: true });
  const incomingAliases = [...(req.addAliases !== undefined ? normalizeAliasesInput(req.addAliases, next.english, next.abbreviation) : []), ...(req.aliases !== undefined ? normalizeAliasesInput(req.aliases, next.english, next.abbreviation) : [])];
  if (incomingAliases.length) {
    next.aliases = mergeAliases(next.aliases, incomingAliases, next.english, next.abbreviation).aliases;
  }
  let terms = store.terms;
  if (comparableKey(next) !== comparableKey(existing)) {
    next.version = existing.version + 1;
    next.updatedAt = now;
    terms = store.terms.map((t) => (t.termId === next.termId ? next : t));
    writeTermsStore(dataDir, id, terms);
  }
  const annotatedAll = annotateTerms(terms, terms);
  return {
    term: annotatedAll.find((t) => t.termId === next.termId) as TermRecord,
    terms: annotatedAll,
    conflicts: detectTermConflicts(terms),
  };
}

/**
 * Merge sourceTermId into targetTermId:
 *  - target receives source aliases (and source English if different), evidence, empty fields;
 *  - source and aliases are deduped against target;
 *  - source is marked reviewStatus='merged' + mergedInto=target;
 *  - if target has no translation, source's preferredTranslation/chinese moves to target.
 * Merging an already-merged source into the same target is idempotent.
 */
export function mergeTerms(
  dataDir: string,
  projectId: string,
  sourceTermId: string,
  targetTermId: string,
  options: { expectedVersion?: number } = {},
): TermMergeResult {
  const id = assertProjectId(projectId);
  const sourceId = normalizeTermId(sourceTermId);
  const targetId = normalizeTermId(targetTermId);
  if (sourceId === targetId) badRequest('A term cannot be merged into itself.', 'invalid-merge');
  const store = readTermsStore(dataDir, id);
  const source = requireTerm(store.terms, sourceId);
  const target = requireTerm(store.terms, targetId);
  checkExpectedVersion(source, options.expectedVersion);
  if (source.reviewStatus === 'merged') {
    if (source.mergedInto === targetId) {
      const annotated = annotateTerms([source, target], store.terms);
      const annotatedAll = annotateTerms(store.terms, store.terms);
      return { source: annotated[0], target: annotated[1], movedAliases: [], movedTranslation: false, terms: annotatedAll, conflicts: detectTermConflicts(store.terms) };
    }
    throw new ApiError(409, 'term-already-merged', 'Source term was already merged into another term.');
  }
  if (target.reviewStatus === 'merged') {
    throw new ApiError(409, 'target-merged', 'Target term is merged into another term and cannot receive merges.');
  }
  if (target.reviewStatus === 'rejected') {
    throw new ApiError(409, 'target-rejected', 'Target term is rejected; approve or reopen it before merging into it.');
  }
  const now = nowIso();
  const nextTarget = cloneTerm(target);
  const nextSource = cloneTerm(source);
  let movedTranslation = false;
  // abbreviation: keep target's; if target has none, adopt source's; if both differ, keep source's as an alias
  const candidateAliases: string[] = [source.english, ...source.aliases];
  if (source.abbreviation) {
    if (!nextTarget.abbreviation) {
      nextTarget.abbreviation = source.abbreviation;
    } else if (source.abbreviation.toLowerCase() !== nextTarget.abbreviation.toLowerCase()) {
      candidateAliases.push(source.abbreviation);
    }
  }
  const aliasResult = mergeAliases(nextTarget.aliases, candidateAliases, nextTarget.english, nextTarget.abbreviation);
  nextTarget.aliases = aliasResult.aliases;
  // translation moves only when target has none at all
  if (!nextTarget.preferredTranslation && !nextTarget.chinese) {
    if (source.preferredTranslation) {
      nextTarget.preferredTranslation = source.preferredTranslation;
      movedTranslation = true;
    }
    if (source.chinese) {
      nextTarget.chinese = source.chinese;
      movedTranslation = true;
    }
  }
  if (!nextTarget.definition && source.definition) nextTarget.definition = source.definition;
  if (!nextTarget.notes && source.notes) nextTarget.notes = source.notes;
  nextTarget.sourceReferences = mergeSourceRefs(nextTarget.sourceReferences, source.sourceReferences);
  nextTarget.confidence = Math.max(nextTarget.confidence, source.confidence);
  nextTarget.version = target.version + 1;
  nextTarget.updatedAt = now;
  nextSource.reviewStatus = 'merged';
  nextSource.mergedInto = nextTarget.termId;
  nextSource.version = source.version + 1;
  nextSource.updatedAt = now;
  const terms = store.terms.map((t) => {
    if (t.termId === nextTarget.termId) return nextTarget;
    if (t.termId === nextSource.termId) return nextSource;
    return t;
  });
  writeTermsStore(dataDir, id, terms);
  const annotated = annotateTerms([nextSource, nextTarget], terms);
  return {
    source: annotated[0],
    target: annotated[1],
    movedAliases: aliasResult.added,
    movedTranslation,
    terms: annotateTerms(terms, terms),
    conflicts: detectTermConflicts(terms),
  };
}

/* ========================================================================== */
/* Extraction — shared text heuristics                                        */
/* ========================================================================== */

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const STOPWORDS = new Set([
  'the', 'a', 'an', 'this', 'that', 'these', 'those', 'we', 'our', 'us', 'its', 'their', 'his', 'her', 'it', 'they', 'them', 'i', 'you', 'your',
  'in', 'on', 'at', 'for', 'to', 'from', 'by', 'with', 'as', 'of', 'and', 'or', 'but', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am',
  'using', 'use', 'used', 'uses', 'via', 'such', 'than', 'then', 'also', 'which', 'who', 'whom', 'whose', 'where', 'when', 'while', 'into', 'onto',
  'over', 'under', 'between', 'among', 'through', 'during', 'before', 'after', 'above', 'below', 'about', 'against', 'along', 'across', 'behind',
  'beyond', 'around', 'per', 'vs', 'versus', 'called', 'termed', 'named', 'known', 'denoted', 'abbreviated', 'referred', 'so', 'thus', 'hence',
  'therefore', 'here', 'there', 'can', 'could', 'may', 'might', 'will', 'would', 'should', 'do', 'does', 'did', 'have', 'has', 'had', 'not', 'no',
  'more', 'most', 'less', 'least', 'very', 'much', 'many', 'some', 'any', 'each', 'every', 'all', 'both', 'other', 'another', 'new', 'novel',
  'proposed', 'existing', 'recent', 'previous', 'prior', 'current', 'traditional', 'standard', 'typical', 'general', 'common', 'such', 'same',
  'both', 'either', 'neither', 'whether', 'if', 'unless', 'although', 'though', 'because', 'since', 'whereas', 'unlike', 'compared', 'like',
]);

const DOC_STRUCTURE_WORDS = new Set([
  'figure', 'fig', 'figs', 'table', 'tab', 'tables', 'section', 'sec', 'sections', 'equation', 'eq', 'eqs', 'algorithm', 'alg', 'algorithms',
  'appendix', 'theorem', 'lemma', 'definition', 'proposition', 'corollary', 'remark', 'example', 'step', 'phase', 'stage', 'chapter', 'part',
  'list', 'item', 'footnote', 'caption', 'abstract', 'introduction', 'conclusion', 'conclusions', 'references', 'acknowledgments', 'acknowledgements',
  'supplementary', 'supplement',
]);

const STARTER_WORDS = new Set([
  ...STOPWORDS,
  'however', 'moreover', 'furthermore', 'additionally', 'meanwhile', 'conversely', 'instead', 'otherwise', 'besides', 'lastly', 'finally',
  'eventually', 'ultimately', 'first', 'firstly', 'second', 'secondly', 'third', 'thirdly', 'specifically', 'notably', 'importantly', 'overall',
  'together', 'recently', 'currently', 'traditionally', 'typically', 'generally', 'commonly', 'usually', 'often', 'sometimes', 'always', 'never',
  'this', 'these', 'those', 'there', 'here', 'we', 'our', 'it', 'its', 'they', 'their', 'he', 'she', 'his', 'her', 'you', 'your',
  'figure', 'fig', 'figs', 'table', 'tab', 'tables', 'section', 'sec', 'sections', 'equation', 'eq', 'eqs', 'algorithm', 'alg', 'algorithms',
  'appendix', 'theorem', 'lemma', 'definition', 'proposition', 'corollary', 'remark', 'example', 'step', 'phase', 'stage', 'chapter', 'part',
  'abstract', 'introduction', 'conclusion', 'conclusions', 'results', 'discussion', 'experiments', 'experiment', 'methods', 'method', 'related',
  'background', 'references', 'acknowledgments', 'supplementary',
]);

const COMMON_PHRASE_WORDS = new Set([
  ...STARTER_WORDS,
  'paper', 'papers', 'study', 'studies', 'work', 'works', 'research', 'task', 'tasks', 'problem', 'problems', 'setting', 'settings', 'setup',
  'approach', 'approaches', 'method', 'methods', 'methodology', 'framework', 'frameworks', 'model', 'models', 'network', 'networks', 'module', 'modules',
  'result', 'results', 'experiment', 'experiments', 'evaluation', 'evaluations', 'performance', 'accuracy', 'baseline', 'baselines', 'dataset', 'datasets',
  'training', 'testing', 'validation', 'benchmark', 'benchmarks', 'analysis', 'review', 'survey', 'overview', 'summary', 'pipeline', 'procedure',
  'process', 'scheme', 'strategy', 'technique', 'techniques', 'implementation', 'detail', 'details', 'contribution', 'contributions', 'limitation',
  'limitations', 'future', 'motivation', 'background', 'introduction', 'conclusion', 'conclusions', 'discussion', 'section', 'table', 'tables',
  'figure', 'figures', 'equation', 'equations', 'algorithm', 'algorithms', 'appendix', 'experimental', 'empirical', 'quantitative', 'qualitative',
  'extensive', 'comprehensive', 'overall', 'final', 'main', 'primary', 'key', 'important', 'significant', 'effective', 'efficient', 'robust',
  'strong', 'better', 'best', 'higher', 'lower', 'improved', 'competitive', 'superior', 'promising', 'reasonable', 'acceptable', 'good', 'poor',
  'simple', 'recent', 'existing', 'previous', 'prior', 'current', 'traditional', 'standard', 'typical', 'general', 'common', 'new', 'novel',
  'proposed', 'different', 'various', 'several', 'multiple', 'many', 'few', 'additional', 'further', 'state', 'art',
]);

const TRAILING_GENERIC_WORDS = new Set([
  'method', 'methods', 'approach', 'approaches', 'framework', 'frameworks', 'result', 'results', 'experiment', 'experiments', 'evaluation',
  'evaluations', 'performance', 'accuracy', 'baseline', 'baselines', 'dataset', 'datasets', 'training', 'testing', 'validation', 'task', 'tasks',
  'benchmark', 'benchmarks', 'analysis', 'study', 'studies', 'paper', 'papers', 'section', 'table', 'figure', 'equation', 'algorithm',
  'appendix', 'conclusion', 'conclusions', 'discussion', 'introduction', 'background', 'review', 'survey', 'problem', 'setting', 'setup',
  'implementation', 'detail', 'details', 'contribution', 'contributions', 'limitation', 'limitations', 'overview', 'summary', 'pipeline',
  'procedure', 'process', 'scheme', 'strategy', 'technique', 'techniques',
]);

const CAP_CONNECTORS = new Set(['of', 'for', 'and', 'in', 'on', 'with', 'the', 'via', 'using', 'to', 'by', 'from', 'or', 'as']);

function wordsOfPhrase(phrase: string): string[] {
  return phrase.match(/[\p{L}\p{N}]+/gu) ?? [];
}

function isSubsequence(short: string, long: string): boolean {
  if (!short) return false;
  let i = 0;
  for (const ch of long) {
    if (i < short.length && short[i] === ch) i += 1;
  }
  return i === short.length;
}

function abbrCompact(raw: string): { core: string; rawLetters: string } {
  let rawLetters = raw.replace(/[^A-Za-z0-9]/g, '');
  rawLetters = rawLetters.replace(/[0-9]+$/, '');
  let core = rawLetters.toLowerCase();
  // Only strip a lowercase plural suffix (LLMs -> LLM); all-caps OVS/SAB keep their final letter.
  if (core.length > 2 && rawLetters.endsWith('s') && !rawLetters.endsWith('ss')) {
    core = core.slice(0, -1);
    rawLetters = rawLetters.slice(0, -1);
  }
  return { core, rawLetters };
}

/** First letters of each whitespace/hyphen/slash separated component; "3D" contributes "3d". */
function fullFormInitials(fullForm: string): string {
  const parts = fullForm.split(/[\s\-\u2013\u2014/]+/u).filter(Boolean);
  let out = '';
  for (const part of parts) {
    const m = part.match(/^(\d+)([\p{L}])/u);
    if (m) {
      out += (m[1] + m[2]).toLowerCase();
      continue;
    }
    const first = part.match(/[\p{L}\p{N}]/u);
    if (first) out += first[0].toLowerCase();
  }
  return out;
}

function extraAbbrLettersLowercase(rawLetters: string, initials: string): boolean {
  if (!initials || !rawLetters || rawLetters.length < initials.length) return false;
  const lower = rawLetters.toLowerCase();
  if (lower[0] !== initials[0]) return false;
  let matched = 0;
  const extras: number[] = [];
  for (let j = 0; j < lower.length; j++) {
    if (matched < initials.length && lower[j] === initials[matched]) matched += 1;
    else extras.push(j);
  }
  if (matched !== initials.length) return false;
  return extras.every((idx) => /[a-z]/.test(rawLetters[idx] ?? ''));
}

interface CamelInfo {
  letters: string;
  rawIndices: number[];
  segmentCount: number;
}

function camelInfo(rawLetters: string): CamelInfo {
  const segs = rawLetters.match(/[A-Z][a-z0-9]*|[a-z0-9]+/g) ?? [];
  const rawIndices: number[] = [];
  const letters: string[] = [];
  let cursor = 0;
  for (const seg of segs) {
    const idx = rawLetters.indexOf(seg, cursor);
    rawIndices.push(idx >= 0 ? idx : cursor);
    cursor = (idx >= 0 ? idx : cursor) + seg.length;
    letters.push(seg[0].toLowerCase());
  }
  // drop trailing all-lowercase segment(s) (plural/inflection marker such as the 'a' in RoBERTa)
  while (segs.length > 1 && /^[a-z0-9]/.test(segs[segs.length - 1])) {
    segs.pop();
    rawIndices.pop();
    letters.pop();
  }
  return { letters: letters.join(''), rawIndices, segmentCount: segs.length };
}

function prefixBlends(fullForm: string): Set<string> {
  const words = fullForm.split(/\s+/u).map((w) => w.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean);
  const out = new Set<string>();
  if (words.length < 2 || words.length > 4) return out;
  let product = 1;
  for (const w of words) product *= Math.min(w.length, 12);
  if (product > 5000) return out;
  const lower = words.map((w) => w.toLowerCase());
  const walk = (idx: number, acc: string) => {
    if (idx === lower.length) {
      out.add(acc);
      return;
    }
    const w = lower[idx];
    const maxLen = Math.min(w.length, 12);
    for (let len = 1; len <= maxLen; len++) {
      if (acc.length + len > 16) break;
      walk(idx + 1, acc + w.slice(0, len));
    }
  };
  walk(0, '');
  return out;
}

/**
 * Conservative abbreviation/full-form compatibility check. Accepts:
 *  - exact initials (SAB ← Semantic Anchor Bank),
 *  - abbreviation as a subsequence of initials (BERT, RLHF),
 *  - initials as a subsequence of abbreviation where extra letters are lowercase (LoRA, ViT, ResNet, mIoU),
 *  - camel-case segment initials (DenseNet, MobileNet),
 *  - prefix blends (ResNet ← Residual Network).
 * Rejects mismatched pairs such as "Statistical Analysis (SAB)" or "the proposed method (Ours)".
 */
export function abbrMatchesFullForm(abbrRaw: string, fullForm: string): boolean {
  const { core, rawLetters } = abbrCompact(abbrRaw);
  if (core.length < 2 || !/[a-z]/.test(core)) return false;
  const fullWords = fullForm.split(/\s+/u).filter(Boolean);
  const components = fullForm.split(/[\s\-\u2013\u2014/]+/u).filter(Boolean);
  if (fullWords.length < 1 || components.length < 2) return false;
  const initials = fullFormInitials(fullForm);
  if (!initials) return false;
  if (core === initials) return true;
  if (core.length <= initials.length && initials.length - core.length <= 4 && core[0] === initials[0] && isSubsequence(core, initials)) {
    return true;
  }
  if (initials.length <= core.length && core.length - initials.length <= 2 && core[0] === initials[0] && isSubsequence(initials, core)) {
    if (extraAbbrLettersLowercase(rawLetters, initials)) return true;
  }
  const camel = camelInfo(rawLetters);
  if (camel.segmentCount >= 2 && camel.letters.length >= 2 && camel.letters[0] === initials[0]) {
    if (camel.letters === initials) return true;
    if (camel.letters.length <= initials.length && initials.length - camel.letters.length <= 3 && isSubsequence(camel.letters, initials)) {
      return true;
    }
    if (initials.length < camel.letters.length && camel.letters.length - initials.length <= 2 && isSubsequence(initials, camel.letters)) {
      // extra camel segment initials must be lowercase in the raw abbreviation (e.g. DenseNet: 'Dense' + 'Net')
      const matched = new Set<number>();
      let mi = 0;
      for (let ci = 0; ci < camel.letters.length && mi < initials.length; ci++) {
        if (camel.letters[ci] === initials[mi]) {
          matched.add(ci);
          mi += 1;
        }
      }
      if (mi !== initials.length) return false;
      const extrasOk = camel.letters.split('').every((_ch, ci) => {
        if (matched.has(ci)) return true;
        const rawChar = rawLetters[camel.rawIndices[ci]] ?? '';
        return /[a-z]/.test(rawChar);
      });
      if (extrasOk) return true;
    }
  }
  if (fullWords.length <= 4) {
    const blends = prefixBlends(fullForm);
    if (blends.has(core)) return true;
  }
  return false;
}

const ABBREV_DOT_WORDS = new Set(['e.g', 'i.e', 'et al', 'al', 'fig', 'figs', 'eq', 'eqs', 'sec', 'no', 'vs', 'cf', 'dr', 'mr', 'mrs', 'ms', 'prof', 'ref', 'refs', 'vol', 'pp', 'approx', 'resp', 'st', 'mt', 'inc', 'ltd', 'etc']);

function isAbbreviationDot(text: string, dotIndex: number): boolean {
  if (/\d/.test(text[dotIndex - 1] ?? '') && /\d/.test(text[dotIndex + 1] ?? '')) return true;
  const before = text.slice(Math.max(0, dotIndex - 14), dotIndex);
  const m = before.match(/([A-Za-z][A-Za-z.]*)\s*$/);
  if (!m) return false;
  const raw = m[1].toLowerCase();
  const word = raw.replace(/\.+$/g, '');
  if (ABBREV_DOT_WORDS.has(raw) || ABBREV_DOT_WORDS.has(word)) return true;
  if (/^[a-z]$/.test(word) && /[A-Z]/.test(m[1])) return true;
  return false;
}

/** Bounds of the sentence containing [start, end) — comments/newlines break sentences too. */
function sentenceBounds(text: string, start: number, end: number, maxScan = 480): { start: number; end: number } {
  let s = Math.max(0, start - maxScan);
  let foundStart = false;
  for (let i = start - 1; i >= s; i--) {
    const ch = text[i];
    if (ch === '\n') {
      s = i + 1;
      foundStart = true;
      break;
    }
    if ((ch === '.' || ch === '!' || ch === '?') && i < start - 1) {
      const next = text[i + 1];
      if (next === undefined || /\s/.test(next)) {
        if (ch === '.' && isAbbreviationDot(text, i)) continue;
        s = i + 1;
        foundStart = true;
        break;
      }
    }
  }
  if (!foundStart) s = Math.max(0, start - maxScan);
  let e = Math.min(text.length, end + maxScan);
  for (let j = end; j < e; j++) {
    const ch = text[j];
    if (ch === '\n') {
      e = j;
      break;
    }
    if (ch === '.' || ch === '!' || ch === '?') {
      const next = text[j + 1];
      if (next === undefined || /\s/.test(next)) {
        if (ch === '.' && isAbbreviationDot(text, j)) continue;
        e = j + 1;
        break;
      }
    }
  }
  return { start: s, end: e };
}

/** Exact-substring sentence quote around a match, bounded to maxLen characters. */
function sentenceQuote(text: string, matchStart: number, matchEnd: number, maxLen = 420): string | null {
  const { start, end } = sentenceBounds(text, matchStart, matchEnd);
  const raw = text.slice(start, end);
  let quote = raw.trim();
  if (quote.length > maxLen) {
    const relStart = Math.max(0, matchStart - start);
    const relEnd = Math.max(relStart, matchEnd - start);
    let ws = Math.max(0, relStart - 120);
    let we = Math.min(raw.length, relEnd + 160);
    while (ws > 0 && !/\s/.test(raw[ws - 1])) ws -= 1;
    while (we < raw.length && !/\s/.test(raw[we])) we += 1;
    quote = raw.slice(ws, we).trim();
  }
  if (!quote) return null;
  // Never fabricate a source: the quote must be an exact substring of the chunk text.
  if (!text.includes(quote)) return null;
  return quote;
}

function truncateWords(value: string, max: number): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trim();
}

const WORD_TOKEN_RE = /[\p{L}][\p{L}\p{N}]*(?:-[\p{L}][\p{L}\p{N}]*)*/gu;
const FULL_FORM_TOKEN_RE = /^[\p{L}][\p{L}\p{N}'\-]*$/u;
const ABBR_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9.\-]{1,11}$/;

function looksLikeAbbreviationToken(token: string): boolean {
  if (!ABBR_TOKEN_RE.test(token)) return false;
  if (!/[A-Za-z]/.test(token) || !/[A-Z]/.test(token)) return false;
  if (STOPWORDS.has(token.toLowerCase()) || DOC_STRUCTURE_WORDS.has(token.toLowerCase())) return false;
  return true;
}

function looksLikeAcronymWord(token: string): boolean {
  // All-caps token (>= 2 letters) that should not join a capitalized multiword phrase.
  return /^[A-Z0-9][A-Z0-9.\-]{1,11}$/.test(token) && /[A-Z]/.test(token);
}

interface BeforeToken {
  text: string;
  start: number;
  end: number;
}

function tokensBeforeParen(text: string, openIdx: number, maxTokens = 12): BeforeToken[] {
  const windowStart = Math.max(0, openIdx - 260);
  const slice = text.slice(windowStart, openIdx);
  const re = new RegExp(WORD_TOKEN_RE.source, 'gu');
  let m: RegExpExecArray | null;
  const tokens: BeforeToken[] = [];
  while ((m = re.exec(slice))) {
    const absStart = windowStart + m.index;
    tokens.push({ text: m[0], start: absStart, end: absStart + m[0].length });
  }
  const kept: BeforeToken[] = [];
  let cursor = openIdx;
  for (let i = tokens.length - 1; i >= 0 && kept.length < maxTokens; i--) {
    const tok = tokens[i];
    const gap = text.slice(tok.end, cursor);
    if (!/^[\s~]*$/.test(gap)) break;
    kept.unshift(tok);
    cursor = tok.start;
  }
  return kept;
}

function trimLeadingStopwords(tokens: BeforeToken[]): BeforeToken[] {
  let start = 0;
  while (start < tokens.length - 1 && STOPWORDS.has(tokens[start].text.toLowerCase())) start += 1;
  return tokens.slice(start);
}

interface RawCandidate {
  english: string;
  abbreviation: string;
  aliases: string[];
  definition: string;
  chinese: string;
  confidence: number;
  kind: 'explicit' | 'acronym-first' | 'capitalized';
  sourceRefs: TermSourceReference[];
  sourceSegments: Set<number>;
  firstSegIndex: number;
  firstPos: number;
  count: number;
  exactInitials: boolean;
}

function kindRank(kind: RawCandidate['kind']): number {
  return kind === 'explicit' ? 3 : kind === 'acronym-first' ? 2 : 1;
}

function makeSourceRef(segment: ExtractionSegment, quote: string): TermSourceReference | null {
  if (!quote || !segment.text.includes(quote)) return null;
  const ref: TermSourceReference = { quote };
  if (segment.literatureId) ref.literatureId = segment.literatureId;
  if (segment.literatureTitle) ref.literatureTitle = segment.literatureTitle;
  if (segment.page !== undefined) ref.page = segment.page;
  if (segment.chunkId) ref.chunkId = segment.chunkId;
  return ref;
}

function baseRawCandidate(partial: Omit<RawCandidate, 'aliases' | 'chinese' | 'sourceRefs' | 'sourceSegments' | 'count'>): RawCandidate {
  return { ...partial, aliases: [], chinese: '', sourceRefs: [], sourceSegments: new Set([partial.firstSegIndex]), count: 1 };
}

function addRawSource(candidate: RawCandidate, segment: ExtractionSegment, quote: string, maxRefs = 8): void {
  const ref = makeSourceRef(segment, quote);
  if (!ref) return;
  const key = refKey(ref);
  if (candidate.sourceRefs.some((r) => refKey(r) === key)) return;
  if (candidate.sourceRefs.length >= maxRefs) return;
  candidate.sourceRefs.push(ref);
  candidate.sourceSegments.add(segment.index);
}

/* --------------------------- explicit definitions --------------------------- */

function extractExplicitCandidates(segments: ExtractionSegment[]): RawCandidate[] {
  const out: RawCandidate[] = [];
  for (const segment of segments) {
    const text = segment.text;
    const seenInSegment = new Set<string>();
    const parenRe = /\(([^()]{1,160})\)/g;
    let m: RegExpExecArray | null;
    while ((m = parenRe.exec(text))) {
      const openIdx = m.index;
      const innerRaw = m[1];
      const inner = innerRaw.trim();
      const closeIdx = openIdx + m[0].length;
      if (!inner) continue;

      // --- Pattern A: Full Form (ABBR) ---
      if (looksLikeAbbreviationToken(inner)) {
        const tokens = tokensBeforeParen(text, openIdx, 12);
        if (tokens.length >= 2) {
          let found: { fullForm: string; start: number } | null = null;
          const maxK = Math.min(8, tokens.length);
          for (let k = maxK; k >= 2; k--) {
            const slice = trimLeadingStopwords(tokens.slice(tokens.length - k));
            if (slice.length < 2 || slice.length > 8) continue;
            const firstLower = slice[0].text.toLowerCase();
            if (DOC_STRUCTURE_WORDS.has(firstLower)) continue;
            if (!slice.every((t) => FULL_FORM_TOKEN_RE.test(t.text))) continue;
            const fullForm = slice.map((t) => t.text).join(' ');
            if (abbrMatchesFullForm(inner, fullForm)) {
              found = { fullForm, start: slice[0].start };
              break;
            }
          }
          if (found) {
            const quote = sentenceQuote(text, found.start, closeIdx);
            if (quote) {
              const key = 'explicit|' + normKey(found.fullForm) + '|' + inner.toLowerCase();
              if (!seenInSegment.has(key)) {
                seenInSegment.add(key);
                const { core } = abbrCompact(inner);
                const initials = fullFormInitials(found.fullForm);
                const exact = core === initials;
                const cand = baseRawCandidate({
                  english: found.fullForm,
                  abbreviation: inner,
                  definition: truncateWords(quote, 400),
                  confidence: exact ? 0.9 : 0.84,
                  kind: 'explicit',
                  firstSegIndex: segment.index,
                  firstPos: found.start,
                  exactInitials: exact,
                });
                addRawSource(cand, segment, quote);
                out.push(cand);
              } else {
                // same definition repeated in one chunk: still record another verified quote if distinct.
                const existing = out.find((c) => c.firstSegIndex === segment.index && normKey(c.english) === normKey(found!.fullForm) && c.abbreviation.toLowerCase() === inner.toLowerCase());
                if (existing) addRawSource(existing, segment, quote);
              }
            }
          }
        }
        continue;
      }

      // --- Pattern B: ABBR (Full Form) ---
      let content = inner.replace(/[.;:]+$/g, '').trim();
      if (content.includes(',')) {
        const head = content.split(',')[0].trim();
        if ((head.match(/\s+/g) ?? []).length >= 1) content = head;
        else continue;
      }
      const contentTokens = content.split(/\s+/).filter(Boolean);
      if (contentTokens.length < 2 || contentTokens.length > 8) continue;
      if (!contentTokens.every((tok) => FULL_FORM_TOKEN_RE.test(tok))) continue;
      const prefixWindowStart = Math.max(0, openIdx - 32);
      const beforeSlice = text.slice(prefixWindowStart, openIdx);
      const abbrMatch = beforeSlice.match(/([A-Za-z0-9][A-Za-z0-9.\-]{1,11})\s*$/);
      if (!abbrMatch) continue;
      const abbrRaw = abbrMatch[1];
      const abbrAbsStart = prefixWindowStart + (abbrMatch.index ?? 0);
      if (abbrAbsStart > 0 && /[A-Za-z0-9.\-]/.test(text[abbrAbsStart - 1] ?? '')) continue;
      if (!looksLikeAbbreviationToken(abbrRaw)) continue;
      const abbrLower = abbrRaw.toLowerCase();
      if (STOPWORDS.has(abbrLower) || DOC_STRUCTURE_WORDS.has(abbrLower)) continue;
      const trimmed = trimLeadingStopwords(contentTokens.map((tok, idx) => ({ text: tok, start: openIdx + 1 + idx, end: openIdx + 1 + idx + tok.length })));
      if (trimmed.length < 2 || trimmed.length > 8) continue;
      if (DOC_STRUCTURE_WORDS.has(trimmed[0].text.toLowerCase())) continue;
      const fullForm = trimmed.map((t) => t.text).join(' ');
      if (!abbrMatchesFullForm(abbrRaw, fullForm)) continue;
      const quote = sentenceQuote(text, abbrAbsStart, closeIdx);
      if (!quote) continue;
      const key = 'acronym|' + normKey(fullForm) + '|' + abbrRaw.toLowerCase();
      if (seenInSegment.has(key)) continue;
      seenInSegment.add(key);
      const { core } = abbrCompact(abbrRaw);
      const exact = core === fullFormInitials(fullForm);
      const cand = baseRawCandidate({
        english: fullForm,
        abbreviation: abbrRaw,
        definition: truncateWords(quote, 400),
        confidence: exact ? 0.88 : 0.82,
        kind: 'acronym-first',
        firstSegIndex: segment.index,
        firstPos: abbrAbsStart,
        exactInitials: exact,
      });
      addRawSource(cand, segment, quote);
      out.push(cand);
    }
  }
  return out;
}

/* ------------------------- capitalized multiword terms ---------------------- */

function trimPhraseTokens(tokens: BeforeToken[]): BeforeToken[] {
  let start = 0;
  let end = tokens.length;
  const isTrimLeading = (t: string) => {
    const low = t.toLowerCase();
    return STARTER_WORDS.has(low) || COMMON_PHRASE_WORDS.has(low) || CAP_CONNECTORS.has(low) || t.length === 1;
  };
  const isTrimTrailing = (t: string) => {
    const low = t.toLowerCase();
    return TRAILING_GENERIC_WORDS.has(low) || CAP_CONNECTORS.has(low) || t.length === 1;
  };
  while (start < end && isTrimLeading(tokens[start].text)) start += 1;
  while (end > start && isTrimTrailing(tokens[end - 1].text)) end -= 1;
  return tokens.slice(start, end);
}

function extractCapitalizedCandidates(segments: ExtractionSegment[]): RawCandidate[] {
  interface PhraseOccurrence {
    raw: string;
    segIndex: number;
    start: number;
    end: number;
    quote: string;
  }
  interface PhraseGroup {
    key: string;
    canonical: string;
    occurrences: PhraseOccurrence[];
    variants: Map<string, number>;
    seenTitle: boolean;
    seenAbstract: boolean;
    segmentIndexes: Set<number>;
  }
  const groups = new Map<string, PhraseGroup>();
  const rawList: Array<{ english: string; raw: string; segIndex: number; start: number; end: number; quote: string; contentType?: string }> = [];

  for (const segment of segments) {
    const text = segment.text;
    const tokenRe = new RegExp(WORD_TOKEN_RE.source, 'gu');
    let m: RegExpExecArray | null;
    let run: BeforeToken[] = [];
    let prevEnd = -1;
    const flush = () => {
      if (run.length === 0) return;
      const trimmed = trimPhraseTokens(run);
      const contentWords = trimmed.filter((t) => !CAP_CONNECTORS.has(t.text.toLowerCase()));
      if (trimmed.length >= 2 && contentWords.length >= 2 && !trimmed.every((t) => COMMON_PHRASE_WORDS.has(t.text.toLowerCase()))) {
        const english = trimmed.map((t) => t.text).join(' ');
        const start = trimmed[0].start;
        const end = trimmed[trimmed.length - 1].end;
        const quote = sentenceQuote(text, start, end);
        if (quote) rawList.push({ english, raw: english, segIndex: segment.index, start, end, quote, contentType: segment.contentType });
      }
      run = [];
    };
    while ((m = tokenRe.exec(text))) {
      const tokText = m[0];
      const start = m.index;
      const end = start + tokText.length;
      const gap = prevEnd < 0 ? '' : text.slice(prevEnd, start);
      const adjacent = prevEnd >= 0 && /^[\s~]*$/.test(gap);
      if (prevEnd >= 0 && !adjacent) flush();
      prevEnd = end;
      const lower = tokText.toLowerCase();
      const firstChar = tokText[0] ?? '';
      const capitalized = /\p{Lu}/u.test(firstChar);
      const connector = CAP_CONNECTORS.has(lower);
      if (tokText.length === 1 || looksLikeAcronymWord(tokText)) {
        flush();
        continue;
      }
      if (capitalized) {
        if (run.length === 0) {
          if (!STARTER_WORDS.has(lower) && !DOC_STRUCTURE_WORDS.has(lower)) run.push({ text: tokText, start, end });
        } else {
          run.push({ text: tokText, start, end });
        }
        if (run.length > 8) {
          // split very long title-case runs: keep only the trailing 5 tokens
          run = run.slice(-5);
        }
      } else if (connector && run.length > 0) {
        run.push({ text: tokText, start, end });
      } else {
        flush();
      }
    }
    flush();
  }

  for (const occ of rawList) {
    const key = normKey(occ.english);
    if (!key) continue;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        canonical: occ.raw,
        occurrences: [],
        variants: new Map(),
        seenTitle: false,
        seenAbstract: false,
        segmentIndexes: new Set(),
      };
      groups.set(key, group);
    }
    group.occurrences.push({ raw: occ.raw, segIndex: occ.segIndex, start: occ.start, end: occ.end, quote: occ.quote });
    group.variants.set(occ.raw, (group.variants.get(occ.raw) ?? 0) + 1);
    group.segmentIndexes.add(occ.segIndex);
    if (occ.contentType === 'title') group.seenTitle = true;
    if (occ.contentType === 'abstract') group.seenAbstract = true;
  }

  const out: RawCandidate[] = [];
  for (const group of [...groups.values()].sort((a, b) => a.key.localeCompare(b.key))) {
    const count = group.occurrences.length;
    if (count < 2 && !group.seenTitle && !group.seenAbstract) continue;
    // canonical surface = most frequent raw variant (ties → first occurrence)
    let canonical = group.canonical;
    let bestCount = -1;
    for (const [raw, cnt] of group.variants) {
      if (cnt > bestCount) {
        bestCount = cnt;
        canonical = raw;
      }
    }
    const first = group.occurrences[0];
    let confidence = 0.5;
    if (group.seenTitle) confidence = count >= 2 ? 0.65 : 0.55;
    else if (group.seenAbstract) confidence = count >= 2 ? 0.6 : 0.45;
    else confidence = count >= 3 ? 0.58 : 0.5;
    const cand = baseRawCandidate({
      english: canonical,
      abbreviation: '',
      definition: truncateWords(first.quote, 400),
      confidence,
      kind: 'capitalized',
      firstSegIndex: first.segIndex,
      firstPos: first.start,
      exactInitials: false,
    });
    cand.count = count;
    for (const [raw] of group.variants) {
      if (raw !== canonical) cand.aliases.push(raw);
    }
    const seenChunks = new Set<number>();
    for (const occ of group.occurrences) {
      if (seenChunks.has(occ.segIndex)) continue;
      seenChunks.add(occ.segIndex);
      const seg = segments.find((s) => s.index === occ.segIndex);
      if (seg) addRawSource(cand, seg, occ.quote, 4);
      if (seenChunks.size >= 4) break;
    }
    out.push(cand);
  }
  return out;
}

/* ========================================================================== */
/* Extraction — segments, AI enrichment, persistence and public entry point   */
/* ========================================================================== */

interface ExtractionSegment {
  index: number;
  text: string;
  literatureId?: string;
  literatureTitle?: string;
  page?: number;
  chunkId?: string;
  section?: string;
  contentType?: DocumentContentType;
  order: number;
}

function normalizeLiteratureIds(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) badRequest('literatureIds must be an array of strings.');
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) badRequest('literatureIds must contain non-empty strings.');
    const id = item.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function titleLookup(options: TermExtractionOptions): Map<string, string> {
  const map = new Map<string, string>();
  for (const doc of options.literature ?? []) {
    if (doc && typeof doc.id === 'string' && typeof doc.title === 'string' && doc.title.trim()) map.set(doc.id, doc.title.trim());
  }
  if (options.literatureTitles && typeof options.literatureTitles === 'object') {
    for (const [key, value] of Object.entries(options.literatureTitles)) {
      if (typeof value === 'string' && value.trim()) map.set(key, value.trim());
    }
  }
  return map;
}

function pushSegment(
  segments: ExtractionSegment[],
  input: { text: string; literatureId?: string; literatureTitle?: string; page?: number; chunkId?: string; section?: string; contentType?: DocumentContentType; order?: number },
): void {
  if (segments.length >= MAX_EXTRACTION_SEGMENTS) return;
  if (typeof input.text !== 'string') return;
  const rawText = input.text;
  if (!rawText.trim()) return;
  if (input.contentType === 'reference') return;
  const text = rawText.length > MAX_SEGMENT_CHARS ? rawText.slice(0, MAX_SEGMENT_CHARS) : rawText;
  const segment: ExtractionSegment = { index: segments.length, text, order: input.order ?? segments.length };
  if (input.literatureId) segment.literatureId = input.literatureId;
  if (input.literatureTitle) segment.literatureTitle = input.literatureTitle;
  if (typeof input.page === 'number' && Number.isInteger(input.page) && input.page >= 1) segment.page = input.page;
  if (input.chunkId) segment.chunkId = input.chunkId;
  if (input.section) segment.section = input.section;
  if (input.contentType) segment.contentType = input.contentType;
  segments.push(segment);
}

async function loadLiteratureChunksFromDisk(
  dataDir: string,
  projectId: string,
  literatureIds: string[] | undefined,
  warnings: string[],
): Promise<{ available: boolean; chunks: TermExtractionChunk[] }> {
  const specifiers = ['./knowledgeBase', './knowledgeBase.ts', './literatureStore', './literatureStore.ts'];
  let mod: Record<string, unknown> | null = null;
  for (const spec of specifiers) {
    try {
      const imported = (await import(/* @vite-ignore */ spec)) as Record<string, unknown>;
      if (imported && (typeof imported.listChunks === 'function' || typeof imported.getChunks === 'function' || typeof imported.getLiteratureChunks === 'function' || typeof imported.listLiterature === 'function')) {
        mod = imported;
        break;
      }
    } catch {
      /* try the next module candidate */
    }
  }
  if (!mod) {
    warnings.push('knowledge-base-unavailable: could not load server/ai/knowledgeBase; pass injected chunks/texts or upload literature first.');
    return { available: false, chunks: [] };
  }
  const titles = new Map<string, string>();
  try {
    const listLiterature = mod.listLiterature as ((d: string, p: string) => LiteratureDocument[]) | undefined;
    if (typeof listLiterature === 'function') {
      const docs = listLiterature(dataDir, projectId);
      if (Array.isArray(docs)) {
        for (const doc of docs) {
          if (doc && typeof doc.id === 'string' && typeof doc.title === 'string') titles.set(doc.id, doc.title);
        }
      }
    }
  } catch {
    /* titles are optional metadata */
  }
  const filter = literatureIds && literatureIds.length ? { literatureIds } : undefined;
  let chunks: TermExtractionChunk[] = [];
  try {
    const listChunks = (mod.listChunks ?? mod.getChunks) as ((d: string, p: string, o?: { literatureIds?: string[] }) => Array<DocumentChunk & { literatureTitle?: string }>) | undefined;
    if (typeof listChunks === 'function') {
      const result = listChunks(dataDir, projectId, filter);
      if (Array.isArray(result)) chunks = result as TermExtractionChunk[];
    } else if (typeof mod.listLiterature === 'function' && typeof mod.getLiteratureChunks === 'function') {
      const listLiterature = mod.listLiterature as (d: string, p: string) => LiteratureDocument[];
      const getChunks = mod.getLiteratureChunks as (d: string, p: string, litId: string) => DocumentChunk[];
      const docs = listLiterature(dataDir, projectId) ?? [];
      const wanted = literatureIds && literatureIds.length ? new Set(literatureIds) : null;
      for (const doc of docs) {
        if (wanted && !wanted.has(doc.id)) continue;
        if (!titles.has(doc.id)) titles.set(doc.id, doc.title);
        const docChunks = getChunks(dataDir, projectId, doc.id) ?? [];
        for (const chunk of docChunks) chunks.push({ ...chunk, literatureTitle: doc.title });
      }
    }
  } catch (error) {
    warnings.push('knowledge-base-read-failed: ' + (error instanceof Error ? error.message : String(error)));
    return { available: false, chunks: [] };
  }
  if (!chunks.length) {
    return { available: true, chunks: [] };
  }
  chunks = chunks.map((chunk) => {
    const title = chunk.literatureTitle ?? titles.get(chunk.literatureId);
    return title ? { ...chunk, literatureTitle: title } : { ...chunk };
  });
  return { available: true, chunks };
}

async function resolveExtractionSegments(
  dataDir: string,
  projectId: string,
  options: TermExtractionOptions,
  warnings: string[],
): Promise<{ segments: ExtractionSegment[]; literatureIds: string[] }> {
  const requestedIds = normalizeLiteratureIds(options.literatureIds);
  const requestedSet = requestedIds.length ? new Set(requestedIds) : null;
  const titleMap = titleLookup(options);
  const segments: ExtractionSegment[] = [];
  const injectedChunks = Array.isArray(options.chunks) ? options.chunks : undefined;
  const injectedTexts = Array.isArray(options.texts) ? options.texts : undefined;
  if (injectedChunks || injectedTexts) {
    for (const chunk of injectedChunks ?? []) {
      if (!chunk || typeof chunk !== 'object') continue;
      if (requestedSet && chunk.literatureId && !requestedSet.has(chunk.literatureId)) continue;
      const title = chunk.literatureTitle ?? (chunk.literatureId ? titleMap.get(chunk.literatureId) : undefined);
      pushSegment(segments, {
        text: chunk.text,
        literatureId: chunk.literatureId,
        literatureTitle: title,
        page: chunk.page,
        chunkId: chunk.id,
        section: chunk.section,
        contentType: chunk.contentType,
        order: typeof chunk.order === 'number' ? chunk.order : undefined,
      });
    }
    for (const text of injectedTexts ?? []) {
      if (!text || typeof text !== 'object') continue;
      if (requestedSet && text.literatureId && !requestedSet.has(text.literatureId)) continue;
      const title = text.literatureTitle ?? (text.literatureId ? titleMap.get(text.literatureId) : undefined);
      pushSegment(segments, {
        text: text.text,
        literatureId: text.literatureId,
        literatureTitle: title,
        page: text.page,
        chunkId: text.chunkId,
        section: text.section,
        contentType: text.contentType,
        order: text.order,
      });
    }
  } else {
    const disk = await loadLiteratureChunksFromDisk(dataDir, projectId, requestedIds.length ? requestedIds : undefined, warnings);
    for (const chunk of disk.chunks) {
      const title = chunk.literatureTitle ?? titleMap.get(chunk.literatureId);
      pushSegment(segments, {
        text: chunk.text,
        literatureId: chunk.literatureId,
        literatureTitle: title,
        page: chunk.page,
        chunkId: chunk.id,
        section: chunk.section,
        contentType: chunk.contentType,
        order: chunk.order,
      });
    }
    if (disk.available && disk.chunks.length === 0) warnings.push('no-literature-chunks: no readable literature chunks were found for this project.');
  }
  const literatureIds: string[] = [];
  const seenIds = new Set<string>();
  for (const segment of segments) {
    if (segment.literatureId && !seenIds.has(segment.literatureId)) {
      seenIds.add(segment.literatureId);
      literatureIds.push(segment.literatureId);
    }
  }
  if (!literatureIds.length && requestedIds.length) return { segments, literatureIds: requestedIds };
  return { segments, literatureIds };
}

function mergeRawCandidate(target: RawCandidate, incoming: RawCandidate): void {
  const incomingRank = kindRank(incoming.kind);
  const targetRank = kindRank(target.kind);
  const incomingWins = incomingRank > targetRank;
  if (incomingWins) {
    const oldEnglish = target.english;
    target.english = incoming.english;
    if (oldEnglish !== incoming.english) target.aliases.push(oldEnglish);
    if (incoming.definition) target.definition = incoming.definition;
    target.kind = incoming.kind;
    target.exactInitials = incoming.exactInitials;
  } else if (incoming.english !== target.english) {
    target.aliases.push(incoming.english);
  }
  if (!target.abbreviation && incoming.abbreviation) target.abbreviation = incoming.abbreviation;
  else if (incoming.abbreviation && target.abbreviation && incoming.abbreviation.toLowerCase() !== target.abbreviation.toLowerCase()) {
    target.aliases.push(incoming.abbreviation);
  }
  for (const alias of incoming.aliases) target.aliases.push(alias);
  if (!target.definition && incoming.definition) target.definition = incoming.definition;
  target.confidence = Math.max(target.confidence, incoming.confidence);
  target.count += incoming.count;
  target.firstSegIndex = Math.min(target.firstSegIndex, incoming.firstSegIndex);
  if (incoming.firstSegIndex === target.firstSegIndex && incoming.firstPos < target.firstPos) target.firstPos = incoming.firstPos;
  for (const seg of incoming.sourceSegments) target.sourceSegments.add(seg);
  const mergedRefs: TermSourceReference[] = [];
  const pushRef = (ref: TermSourceReference) => {
    if (mergedRefs.length >= 8) return;
    if (mergedRefs.some((r) => refKey(r) === refKey(ref))) return;
    mergedRefs.push({ ...ref });
  };
  // the higher-ranked candidate's quote should lead (it owns the definition)
  if (incomingWins) {
    for (const ref of incoming.sourceRefs) pushRef(ref);
    for (const ref of target.sourceRefs) pushRef(ref);
  } else {
    for (const ref of target.sourceRefs) pushRef(ref);
    for (const ref of incoming.sourceRefs) pushRef(ref);
  }
  target.sourceRefs = mergedRefs;
}

function dedupeRawCandidates(raw: RawCandidate[]): RawCandidate[] {
  const sorted = [...raw].sort(
    (a, b) => a.firstSegIndex - b.firstSegIndex || a.firstPos - b.firstPos || kindRank(b.kind) - kindRank(a.kind) || cmpStr(a.english, b.english),
  );
  const groups: RawCandidate[] = [];
  const byKey = new Map<string, RawCandidate>();
  const byAbbr = new Map<string, RawCandidate[]>();
  for (const cand of sorted) {
    const key = normKey(cand.english);
    let target = byKey.get(key);
    if (!target && cand.abbreviation) {
      const list = byAbbr.get(cand.abbreviation.toLowerCase()) ?? [];
      for (const group of list) {
        const groupKey = normKey(group.english);
        if (groupKey === key || group.aliases.some((a) => normKey(a) === key) || cand.aliases.some((a) => normKey(a) === groupKey)) {
          target = group;
          break;
        }
      }
    }
    if (!target) {
      for (const alias of cand.aliases) {
        const found = byKey.get(normKey(alias));
        if (found) {
          target = found;
          break;
        }
      }
    }
    if (target) {
      mergeRawCandidate(target, cand);
    } else {
      const clone: RawCandidate = {
        ...cand,
        aliases: [...cand.aliases],
        sourceRefs: cand.sourceRefs.map((r) => ({ ...r })),
        sourceSegments: new Set(cand.sourceSegments),
      };
      groups.push(clone);
      byKey.set(key, clone);
      if (clone.abbreviation) {
        const ak = clone.abbreviation.toLowerCase();
        const list = byAbbr.get(ak) ?? [];
        list.push(clone);
        byAbbr.set(ak, list);
      }
      for (const alias of clone.aliases) {
        const aliasKey = normKey(alias);
        if (aliasKey && !byKey.has(aliasKey)) byKey.set(aliasKey, clone);
      }
    }
  }
  for (const group of groups) {
    const { aliases } = mergeAliases([], group.aliases, group.english, group.abbreviation);
    group.aliases = aliases;
    group.sourceRefs = group.sourceRefs.slice(0, 8);
  }
  return groups.sort(
    (a, b) => a.firstSegIndex - b.firstSegIndex || a.firstPos - b.firstPos || cmpStr(a.english, b.english),
  );
}

function rawToRecord(raw: RawCandidate, projectId: string, termId: string, now: string): TermRecord {
  return {
    termId,
    projectId,
    english: raw.english,
    chinese: raw.chinese,
    abbreviation: raw.abbreviation,
    aliases: [...raw.aliases],
    definition: raw.definition,
    sourceReferences: raw.sourceRefs.map((ref) => ({ ...ref })),
    confidence: clamp(raw.confidence, 0, 1),
    reviewStatus: 'pending',
    preferredTranslation: '',
    notes: '',
    version: 1,
    origin: 'literature',
    createdAt: now,
    updatedAt: now,
  };
}

/* ------------------------------- AI enrichment ------------------------------ */

function verifyAiQuote(
  suggestion: TermModelSuggestion,
  segments: ExtractionSegment[],
  candidateSegmentIndexes: Set<number>,
  segmentsByChunkId: Map<string, ExtractionSegment>,
): { segment: ExtractionSegment; quote: string } | null {
  if (typeof suggestion.quote !== 'string') return null;
  const quote = suggestion.quote.trim();
  if (!quote || quote.length > MAX_QUOTE_CHARS) return null;
  const matches = (seg: ExtractionSegment) => seg.text.includes(quote);
  if (suggestion.chunkId) {
    const seg = segmentsByChunkId.get(suggestion.chunkId);
    if (seg && matches(seg)) return { segment: seg, quote };
    return null;
  }
  const byIndex = segments.filter((seg) => candidateSegmentIndexes.has(seg.index));
  const ordered = [...byIndex].sort((a, b) => {
    const aLit = suggestion.literatureId && a.literatureId === suggestion.literatureId ? 1 : 0;
    const bLit = suggestion.literatureId && b.literatureId === suggestion.literatureId ? 1 : 0;
    const aPage = suggestion.page !== undefined && a.page === suggestion.page ? 1 : 0;
    const bPage = suggestion.page !== undefined && b.page === suggestion.page ? 1 : 0;
    return bLit - aLit || bPage - aPage;
  });
  for (const seg of ordered) {
    if (suggestion.literatureId && seg.literatureId && seg.literatureId !== suggestion.literatureId) continue;
    if (suggestion.page !== undefined && seg.page !== undefined && seg.page !== suggestion.page) continue;
    if (matches(seg)) return { segment: seg, quote };
  }
  // fall back to any scanned segment matching explicit literatureId/page constraints
  for (const seg of segments) {
    if (suggestion.literatureId && seg.literatureId !== suggestion.literatureId) continue;
    if (suggestion.page !== undefined && seg.page !== suggestion.page) continue;
    if (matches(seg)) return { segment: seg, quote };
  }
  return null;
}

function addRecordSourceRef(record: TermRecord, segment: ExtractionSegment, quote: string): boolean {
  const ref = makeSourceRef(segment, quote);
  if (!ref) return false;
  if (record.sourceReferences.some((r) => refKey(r) === refKey(ref))) return false;
  if (record.sourceReferences.length >= MAX_SOURCE_REFS) return false;
  record.sourceReferences.push(ref);
  return true;
}

const CJK_RE = /[\u3400-\u9fff]/;

/** Tracks which fields of a candidate actually came from the AI callback (vs deterministic extraction). */
interface AiFieldFlags {
  chinese: boolean;
  definition: boolean;
  sources: boolean;
}

function markAiField(flags: Map<string, AiFieldFlags>, termId: string, field: keyof AiFieldFlags): void {
  const entry = flags.get(termId) ?? { chinese: false, definition: false, sources: false };
  entry[field] = true;
  flags.set(termId, entry);
}

async function enrichCandidatesWithModel(
  model: TermModelSuggestionFn,
  projectId: string,
  locale: 'zh' | 'en',
  candidates: TermRecord[],
  candidateSegmentIndexes: Map<string, Set<number>>,
  segments: ExtractionSegment[],
  existingTranslations: Array<{ english: string; abbreviation: string; chinese: string; preferredTranslation: string }>,
  warnings: string[],
  aiFields: Map<string, AiFieldFlags>,
): Promise<void> {
  if (!candidates.length) return;
  const segmentsByChunkId = new Map<string, ExtractionSegment>();
  for (const seg of segments) if (seg.chunkId && !segmentsByChunkId.has(seg.chunkId)) segmentsByChunkId.set(seg.chunkId, seg);
  const request: TermModelSuggestionRequest = {
    projectId,
    locale,
    candidates: candidates.map((cand) => {
      const metaRef = cand.sourceReferences[0];
      return {
        termId: cand.termId,
        english: cand.english,
        abbreviation: cand.abbreviation,
        definition: cand.definition,
        quote: metaRef?.quote ?? '',
        ...(metaRef?.chunkId ? { chunkId: metaRef.chunkId } : {}),
        ...(metaRef?.literatureId ? { literatureId: metaRef.literatureId } : {}),
        ...(metaRef?.literatureTitle ? { literatureTitle: metaRef.literatureTitle } : {}),
        ...(metaRef?.page !== undefined ? { page: metaRef.page } : {}),
      };
    }),
    existingTranslations,
  };
  let response: { suggestions?: unknown } | undefined;
  try {
    response = await model(request);
  } catch (error) {
    warnings.push('model-suggestion-failed: ' + (error instanceof Error ? error.message : String(error)) + ' (deterministic candidates kept).');
    return;
  }
  if (!response || !Array.isArray(response.suggestions)) {
    warnings.push('model-suggestion-failed: provider returned no suggestions array (deterministic candidates kept).');
    return;
  }
  const byTermId = new Map(candidates.map((c) => [c.termId, c]));
  const byEnglish = new Map<string, TermRecord[]>();
  const byAbbr = new Map<string, TermRecord[]>();
  for (const cand of candidates) {
    const ek = normKey(cand.english);
    byEnglish.set(ek, [...(byEnglish.get(ek) ?? []), cand]);
    if (cand.abbreviation) {
      const ak = cand.abbreviation.toLowerCase();
      byAbbr.set(ak, [...(byAbbr.get(ak) ?? []), cand]);
    }
  }
  for (const rawSuggestion of response.suggestions) {
    if (!rawSuggestion || typeof rawSuggestion !== 'object') {
      warnings.push('ai-suggestion-ignored: malformed suggestion item.');
      continue;
    }
    const suggestion = rawSuggestion as TermModelSuggestion;
    let candidate: TermRecord | undefined;
    if (typeof suggestion.termId === 'string' && byTermId.has(suggestion.termId)) {
      candidate = byTermId.get(suggestion.termId);
    } else if (typeof suggestion.english === 'string') {
      const matches = byEnglish.get(normKey(suggestion.english)) ?? [];
      if (matches.length === 1) candidate = matches[0];
      else if (matches.length > 1) {
        warnings.push('ai-suggestion-ignored: ambiguous english "' + suggestion.english + '".');
        continue;
      }
    }
    if (!candidate && typeof suggestion.abbreviation === 'string' && suggestion.abbreviation.trim()) {
      const matches = byAbbr.get(suggestion.abbreviation.trim().toLowerCase()) ?? [];
      if (matches.length === 1) candidate = matches[0];
    }
    if (!candidate) {
      warnings.push('ai-suggestion-ignored: no extracted candidate matches "' + String(suggestion.english ?? suggestion.abbreviation ?? suggestion.termId ?? '?') + '" (AI cannot invent new terms).');
      continue;
    }
    const confidence = typeof suggestion.confidence === 'number' && Number.isFinite(suggestion.confidence) ? clamp(suggestion.confidence, 0, 1) : undefined;
    let aiApplied = false;
    // --- Chinese translation suggestion: always an unconfirmed AI suggestion, never source-provided ---
    if (typeof suggestion.chinese === 'string' && suggestion.chinese.trim()) {
      const chinese = suggestion.chinese.replace(/\s+/g, ' ').trim();
      if (chinese.length > MAX_TRANSLATION_CHARS || CONTROL_CHARS_RE.test(chinese) || !CJK_RE.test(chinese)) {
        warnings.push('ai-suggestion-invalid-chinese: ignored invalid Chinese suggestion for "' + candidate.english + '".');
      } else if (candidate.chinese) {
        warnings.push('ai-suggestion-ignored: candidate "' + candidate.english + '" already has a Chinese value.');
      } else {
        candidate.chinese = chinese;
        candidate.origin = 'ai';
        candidate.reviewStatus = 'pending';
        candidate.confidence = clamp(Math.max(candidate.confidence, confidence ?? 0.75), 0, 1);
        markAiField(aiFields, candidate.termId, 'chinese');
        aiApplied = true;
      }
    }
    // --- Quote-backed definition/source enrichment ---
    const quoteProvided = typeof suggestion.quote === 'string' && suggestion.quote.trim().length > 0;
    const definitionProvided = typeof suggestion.definition === 'string' && suggestion.definition.trim().length > 0;
    if (quoteProvided || definitionProvided) {
      const verified = verifyAiQuote(suggestion, segments, candidateSegmentIndexes.get(candidate.termId) ?? new Set(), segmentsByChunkId);
      if (!verified) {
        warnings.push('ai-quote-unverified: ignored ' + (definitionProvided ? 'definition/' : '') + 'source suggestion for "' + candidate.english + '" (quote not found in the cited chunk).');
      } else {
        if (definitionProvided) {
          const definition = truncateWords(suggestion.definition as string, 500);
          if (definition) {
            candidate.definition = definition;
            addRecordSourceRef(candidate, verified.segment, verified.quote);
            markAiField(aiFields, candidate.termId, 'definition');
            markAiField(aiFields, candidate.termId, 'sources');
            aiApplied = true;
          }
        } else {
          if (addRecordSourceRef(candidate, verified.segment, verified.quote)) {
            markAiField(aiFields, candidate.termId, 'sources');
            aiApplied = true;
          }
        }
        if (aiApplied) {
          candidate.origin = 'ai';
          if (candidate.reviewStatus !== 'approved') candidate.reviewStatus = 'pending';
          if (confidence !== undefined) candidate.confidence = clamp(Math.max(candidate.confidence, confidence), 0, 1);
        }
      }
    }
    if (aiApplied && candidate.reviewStatus !== 'pending') {
      // AI enrichment never confirms a candidate
      candidate.reviewStatus = 'pending';
    }
  }
}

/* ------------------------------- persistence -------------------------------- */

function statusPriorityForMatch(term: TermRecord): number {
  return term.reviewStatus === 'approved' ? 0 : term.reviewStatus === 'pending' ? 1 : term.reviewStatus === 'rejected' ? 2 : 3;
}

function resolveMergedTarget(term: TermRecord, terms: TermRecord[]): TermRecord | null {
  let current: TermRecord | undefined = term;
  const guard = new Set<string>();
  while (current && current.reviewStatus === 'merged') {
    if (guard.has(current.termId)) return null;
    guard.add(current.termId);
    const nextId: string | undefined = current.mergedInto;
    current = nextId ? terms.find((t) => t.termId === nextId) : undefined;
  }
  return current ?? null;
}

function findExistingForCandidate(terms: TermRecord[], candidate: Pick<TermRecord, 'english' | 'abbreviation' | 'aliases'>): TermRecord | undefined {
  const candidateKey = normKey(candidate.english);
  const candidateAliasKeys = new Set(candidate.aliases.map(normKey).filter(Boolean));
  const matches: TermRecord[] = [];
  for (const term of terms) {
    const termKey = normKey(term.english);
    const termAliasKeys = term.aliases.map(normKey).filter(Boolean);
    const hit =
      termKey === candidateKey ||
      candidateAliasKeys.has(termKey) ||
      termAliasKeys.includes(candidateKey) ||
      termAliasKeys.some((k) => candidateAliasKeys.has(k));
    if (!hit) continue;
    const resolved = resolveMergedTarget(term, terms);
    if (resolved) matches.push(resolved);
  }
  const unique = [...new Map(matches.map((t) => [t.termId, t])).values()];
  if (!unique.length) return undefined;
  unique.sort((a, b) => statusPriorityForMatch(a) - statusPriorityForMatch(b) || cmpStr(b.updatedAt, a.updatedAt) || cmpStr(a.termId, b.termId));
  return unique[0];
}

interface PersistOutcome {
  nextTerms: TermRecord[];
  candidateIds: string[];
  touchedIds: Set<string>;
  /** Existing term ids matched by candidates (even when unchanged), used for conflict reporting. */
  matchedIds: Set<string>;
  created: number;
  updated: number;
  skipped: number;
  changed: boolean;
}

function persistExtractedCandidates(
  storeTerms: TermRecord[],
  projectId: string,
  candidates: TermRecord[],
  now: string,
  warnings: string[],
  aiFields: Map<string, AiFieldFlags>,
): PersistOutcome {
  let terms = storeTerms.map((t) => cloneTerm(t));
  const usedIds = new Set(terms.map((t) => t.termId));
  const candidateIds: string[] = [];
  const touchedIds = new Set<string>();
  const matchedIds = new Set<string>();
  let created = 0;
  let updated = 0;
  let skipped = 0;
  let changed = false;

  for (const candidate of candidates) {
    const existing = findExistingForCandidate(terms, candidate);
    if (!existing) {
      const termId = generateTermId(usedIds);
      usedIds.add(termId);
      const record: TermRecord = {
        ...stripComputed(candidate),
        termId,
        projectId,
        aliases: [...candidate.aliases],
        sourceReferences: candidate.sourceReferences.map((ref) => ({ ...ref })),
        reviewStatus: 'pending',
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      delete record.mergedInto;
      delete record.conflict;
      terms.push(record);
      usedIds.add(termId);
      created += 1;
      changed = true;
      touchedIds.add(termId);
      candidateIds.push(termId);
      continue;
    }
    const target = existing;
    matchedIds.add(target.termId);
    if (target.reviewStatus === 'rejected') {
      skipped += 1;
      warnings.push('skipped-rejected: candidate "' + candidate.english + '" matches rejected term ' + target.termId + '.');
      continue;
    }
    if (target.reviewStatus === 'merged') {
      skipped += 1;
      continue;
    }
    const index = terms.findIndex((t) => t.termId === target.termId);
    if (index < 0) {
      skipped += 1;
      continue;
    }
    const current = terms[index];
    const next = cloneTerm(current);
    const flags = aiFields.get(candidate.termId);
    const aiChinese = flags ? flags.chinese : candidate.origin === 'ai' && Boolean(candidate.chinese);
    let aiContribution = false;
    let reopened = false;

    // aliases + variant english (merge without changing the existing canonical English)
    const incomingAliases: string[] = [...candidate.aliases];
    if (candidate.english !== current.english && normKey(candidate.english) !== normKey(current.english)) {
      incomingAliases.push(candidate.english);
    }
    if (candidate.abbreviation && current.abbreviation && candidate.abbreviation.toLowerCase() !== current.abbreviation.toLowerCase()) {
      incomingAliases.push(candidate.abbreviation);
    }
    const aliasResult = mergeAliases(current.aliases, incomingAliases, current.english, current.abbreviation);
    next.aliases = aliasResult.aliases;
    if (!current.abbreviation && candidate.abbreviation) next.abbreviation = candidate.abbreviation;
    if (!current.definition && candidate.definition) {
      next.definition = candidate.definition;
      if (flags?.definition === true) aiContribution = true;
    }
    const refsBefore = next.sourceReferences.length;
    next.sourceReferences = mergeSourceRefs(next.sourceReferences, candidate.sourceReferences);
    if (flags?.sources === true && next.sourceReferences.length > refsBefore) aiContribution = true;
    if (current.reviewStatus !== 'approved') {
      next.confidence = Math.max(current.confidence, candidate.confidence);
    }
    // Chinese: never overwrite an existing translation; AI translations become pending AI suggestions.
    if (candidate.chinese) {
      if (!aiChinese) {
        // deterministic extraction never produces Chinese; treat non-AI Chinese as an unconfirmed suggestion only if empty
        if (!next.chinese && !next.preferredTranslation) {
          next.chinese = candidate.chinese;
          aiContribution = true;
        }
      } else if (!next.chinese && !next.preferredTranslation) {
        next.chinese = candidate.chinese;
        next.origin = 'ai';
        next.reviewStatus = 'pending';
        delete next.mergedInto;
        next.confidence = Math.max(next.confidence, candidate.confidence);
        aiContribution = true;
        reopened = true;
      } else {
        warnings.push('ai-translation-not-applied: term "' + next.english + '" (' + next.termId + ') already has a translation; existing value kept.');
      }
    }
    if (aiContribution) {
      next.origin = 'ai';
      if (reopened) next.reviewStatus = 'pending';
      else if (next.reviewStatus !== 'approved' && next.reviewStatus !== 'pending') next.reviewStatus = 'pending';
    }
    if (comparableKey(next) === comparableKey(current)) {
      skipped += 1;
      continue;
    }
    next.version = current.version + 1;
    next.updatedAt = now;
    terms[index] = next;
    updated += 1;
    changed = true;
    touchedIds.add(next.termId);
    if (next.reviewStatus === 'pending') candidateIds.push(next.termId);
  }

  // filter candidateIds: unique, preserve extraction order, only pending records
  const byId = new Map(terms.map((t) => [t.termId, t]));
  const uniqueCandidateIds: string[] = [];
  for (const tid of candidateIds) {
    if (!uniqueCandidateIds.includes(tid) && byId.get(tid)?.reviewStatus === 'pending') uniqueCandidateIds.push(tid);
  }
  return { nextTerms: terms, candidateIds: uniqueCandidateIds, touchedIds, matchedIds, created, updated, skipped, changed };
}

function attachConflictAnnotations(records: TermRecord[], allTerms: TermRecord[]): TermRecord[] {
  const map = buildConflictMap(allTerms);
  return records.map((record) => {
    const base = stripComputed(record);
    const conflict = map.get(base.termId);
    if (!conflict) return base;
    const annotated: TermRecord = { ...base, conflict: { terms: [...conflict.terms] } };
    if (conflict.abbreviation && conflict.abbreviation.length) annotated.conflict!.abbreviation = [...conflict.abbreviation];
    return annotated;
  });
}

function contractConflicts(conflicts: TermConflict[], involvedIds?: Set<string>): Array<{ kind: 'abbreviation-conflict' | 'alias-conflict'; message: string; termIds: string[] }> {
  const filtered = involvedIds ? conflicts.filter((c) => c.termIds.some((id) => involvedIds.has(id))) : conflicts;
  return filtered.map((c) => ({ kind: c.kind, message: c.message, termIds: [...c.termIds] }));
}

/**
 * Extract pending term candidates from literature chunks/texts.
 *
 * Deterministic baseline:
 *  - explicit definitions "Full Form (ABBR)" and acronym-first "ABBR (Full Form)";
 *  - capitalized multiword terms (repeated in the body, or seen in title/abstract);
 *  - exact-substring source quotes (chunkId/literatureId/page/literatureTitle) — never fabricated;
 *  - source quotes are verified against the chunk text before a candidate is created.
 * Optional `model` callback may fill Chinese translations (origin 'ai', pending) and
 * quote-backed definitions/sources (verified against a real chunk; fabricated quotes rejected).
 *
 * By default (`persist: true`) candidates are upserted into the project bank as pending records;
 * existing non-empty translations are never overwritten and AI Chinese is always origin 'ai'.
 */
export async function extractTermCandidates(
  dataDir: string,
  projectId: string,
  options: TermExtractionOptions = {},
): Promise<TermExtractionServiceResult> {
  const id = assertProjectId(projectId);
  if (options !== undefined && options !== null && !isPlainObject(options)) badRequest('extraction options must be an object.');
  const opts: TermExtractionOptions = options ?? {};
  const now = nowIso();
  const warnings: string[] = [];
  if (opts.model !== undefined && typeof opts.model !== 'function') badRequest('model must be a function.');
  if (opts.texts !== undefined && !Array.isArray(opts.texts)) badRequest('texts must be an array.');
  if (opts.chunks !== undefined && !Array.isArray(opts.chunks)) badRequest('chunks must be an array.');
  const locale: 'zh' | 'en' = opts.locale === 'en' ? 'en' : 'zh';
  const persist = opts.persist !== false;
  const maxCandidates = typeof opts.maxCandidates === 'number' && Number.isFinite(opts.maxCandidates) ? clamp(Math.floor(opts.maxCandidates), 1, MAX_EXTRACTED_CANDIDATES) : MAX_EXTRACTED_CANDIDATES;

  const store = readTermsStore(dataDir, id);
  const { segments, literatureIds } = await resolveExtractionSegments(dataDir, id, opts, warnings);
  const rawCandidates = dedupeRawCandidates([...extractExplicitCandidates(segments), ...extractCapitalizedCandidates(segments)]).slice(0, maxCandidates);

  const candidateSegmentIndexes = new Map<string, Set<number>>();
  const candidates: TermRecord[] = rawCandidates.map((raw) => {
    const termId = generateTermId();
    const record = rawToRecord(raw, id, termId, now);
    candidateSegmentIndexes.set(termId, new Set(raw.sourceSegments));
    return record;
  });

  const aiFields = new Map<string, AiFieldFlags>();
  if (typeof opts.model === 'function' && candidates.length > 0) {
    const existingTranslations = store.terms
      .filter((t) => t.reviewStatus !== 'merged' && t.reviewStatus !== 'rejected' && (t.chinese || t.preferredTranslation))
      .slice(0, 60)
      .map((t) => ({ english: t.english, abbreviation: t.abbreviation, chinese: t.chinese, preferredTranslation: t.preferredTranslation }));
    await enrichCandidatesWithModel(opts.model, id, locale, candidates, candidateSegmentIndexes, segments, existingTranslations, warnings, aiFields);
  }

  // Re-read after the optional async model call so concurrent writes made while the model
  // was running are not lost when we persist (mutations below are synchronous + atomic).
  const latestStore = readTermsStore(dataDir, id);

  if (!persist) {
    // preview: no disk write; conflicts are computed against existing active terms + non-matching candidates
    const activeExisting = latestStore.terms.filter((t) => t.reviewStatus !== 'merged' && t.reviewStatus !== 'rejected');
    const previewIds = new Set(candidates.map((c) => c.termId));
    const unmatched = candidates.filter((c) => !findExistingForCandidate(latestStore.terms, c));
    const conflicts = detectTermConflicts([...activeExisting, ...unmatched]).filter((c) => c.termIds.some((tid) => previewIds.has(tid)));
    const annotated = attachConflictAnnotations(candidates, [...activeExisting, ...candidates]);
    return {
      projectId: id,
      literatureIds,
      candidates: annotated,
      conflicts: contractConflicts(conflicts),
      generatedAt: now,
      created: 0,
      updated: 0,
      skipped: 0,
      persisted: false,
      warnings,
    };
  }

  const outcome = persistExtractedCandidates(latestStore.terms, id, candidates, now, warnings, aiFields);
  if (outcome.changed) writeTermsStore(dataDir, id, outcome.nextTerms);
  const involvedIds = new Set<string>([...outcome.touchedIds, ...outcome.candidateIds, ...outcome.matchedIds]);
  const conflicts = detectTermConflicts(outcome.nextTerms);
  const byId = new Map(outcome.nextTerms.map((t) => [t.termId, t]));
  const saved = outcome.candidateIds.map((tid) => byId.get(tid)).filter((t): t is TermRecord => Boolean(t));
  const annotated = attachConflictAnnotations(saved, outcome.nextTerms);
  return {
    projectId: id,
    literatureIds,
    candidates: annotated,
    conflicts: contractConflicts(conflicts, involvedIds),
    generatedAt: now,
    created: outcome.created,
    updated: outcome.updated,
    skipped: outcome.skipped,
    persisted: true,
    warnings,
  };
}

/* ========================================================================== */
/* Consistency checks over project LaTeX sources                              */
/* ========================================================================== */

/** Replace LaTeX comments, verbatim, math and non-prose command arguments with spaces (length-preserving). */
function maskLatex(input: string): string {
  const chars = input.split('');
  const maskRange = (start: number, end: number) => {
    const from = Math.max(0, start);
    const to = Math.min(chars.length, end);
    for (let i = from; i < to; i++) {
      if (chars[i] !== '\n' && chars[i] !== '\r') chars[i] = ' ';
    }
  };
  // comments: unescaped % to end of line
  for (let i = 0; i < input.length; i++) {
    if (input[i] !== '%') continue;
    let backslashes = 0;
    for (let j = i - 1; j >= 0 && input[j] === '\\'; j--) backslashes += 1;
    if (backslashes % 2 === 1) continue;
    let end = input.indexOf('\n', i);
    if (end < 0) end = input.length;
    maskRange(i, end);
    i = end;
  }
  const current = () => chars.join('');
  const maskMatches = (re: RegExp) => {
    const text = current();
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      maskRange(m.index, m.index + m[0].length);
      if (m[0].length === 0) re.lastIndex += 1;
    }
  };
  // \verb|...|
  maskMatches(/\\verb\*?([^A-Za-z\s*])([\s\S]*?)\1/g);
  // display/alignment math environments
  maskMatches(/\\begin\{(equation\*?|align\*?|alignat\*?|gather\*?|multline\*?|eqnarray\*?|displaymath|math)\}[\s\S]*?\\end\{\1\}/g);
  // display math delimiters
  maskMatches(/\$\$[\s\S]*?\$\$/g);
  maskMatches(/\\\[[\s\S]*?\\\]/g);
  // command arguments that are identifiers/paths/environments, not prose
  maskMatches(/\\(?:label|ref|eqref|pageref|autoref|cref|Cref|cite|citep|citet|citealp|citeauthor|citeyear|nocite|url|path|includegraphics|bibliography|bibliographystyle|usepackage|documentclass|input|include|includeonly|graphicspath|hypersetup|definecolor|newcommand|renewcommand|providecommand|setlength|addtolength|setcounter|vspace|hspace|begin|end)\*?(?:\[[^\]]*\])?\{[^}]*\}/g);
  maskMatches(/\\href\{[^}]*\}/g);
  // inline math
  maskMatches(/\\\([\s\S]*?\\\)/g);
  maskMatches(/(?<!\\)\$(?!\$)(?:\\.|[^$\\])+?\$/g);
  return current();
}

function lineStartsOf(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return starts;
}

function lineAt(starts: number[], index: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (starts[mid] <= index) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function phraseRegexSource(phrase: string): string | null {
  const words = wordsOfPhrase(phrase);
  if (!words.length) return null;
  return words.map((w) => escapeRegex(w)).join('[\\s~\\-]+');
}

function fullFormRegex(phrase: string): RegExp | null {
  const src = phraseRegexSource(phrase);
  if (!src) return null;
  try {
    return new RegExp('(?<![\\p{L}\\p{N}])' + src + '(?![\\p{L}\\p{N}])', 'giu');
  } catch {
    return null;
  }
}

function abbreviationOccurrenceRegex(abbr: string): RegExp | null {
  if (!abbr) return null;
  try {
    return new RegExp('(?<![\\p{L}\\p{N}\\\\])' + escapeRegex(abbr) + '(?![\\p{L}\\p{N}])', 'gu');
  } catch {
    return null;
  }
}

interface MaskedFile {
  path: string;
  content: string;
  masked: string;
  starts: number[];
  objectId?: string;
  index: number;
  hasCJK: boolean;
}

function normalizeRelPath(input: string): string {
  return input.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/{2,}/g, '/').replace(/^\/+/, '');
}

function resolveIncludeCandidates(target: string, fromPath: string, knownPaths: Set<string>): string[] {
  let cleaned = normalizeRelPath(target.trim());
  if (!cleaned) return [];
  const withExt = extensionOf(cleaned) ? [cleaned] : [cleaned + '.tex', cleaned];
  const dir = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : '';
  const out: string[] = [];
  const push = (p: string) => {
    const norm = normalizeRelPath(p);
    if (!norm || norm.includes('..')) return;
    if (!knownPaths.has(norm)) return;
    if (!out.includes(norm)) out.push(norm);
  };
  for (const candidate of withExt) {
    push(candidate);
    if (dir) push(dir + '/' + candidate);
  }
  return out;
}

function orderConsistencyFiles(entries: Array<{ path: string; content: string }>, mainFileOption?: string): Array<{ path: string; content: string }> {
  if (entries.length <= 1) return [...entries];
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const known = new Set(byPath.keys());
  let mainPath: string | null = null;
  if (mainFileOption) {
    const requested = normalizeRelPath(mainFileOption);
    if (known.has(requested)) mainPath = requested;
  }
  if (!mainPath && known.has('main.tex')) mainPath = 'main.tex';
  if (!mainPath) mainPath = detectMainFile(entries.map((e) => e.path));
  if (!mainPath || !known.has(mainPath)) mainPath = [...known].sort(cmpStr)[0] ?? null;
  const ordered: Array<{ path: string; content: string }> = [];
  const visited = new Set<string>();
  const visit = (p: string) => {
    if (visited.has(p)) return;
    const entry = byPath.get(p);
    if (!entry) return;
    visited.add(p);
    ordered.push(entry);
    const re = /\\(?:input|include)\s*\{([^}]+)\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(entry.content))) {
      for (const candidate of resolveIncludeCandidates(m[1], p, known)) visit(candidate);
    }
  };
  if (mainPath) visit(mainPath);
  for (const entry of [...entries].sort((a, b) => cmpStr(a.path, b.path))) visit(entry.path);
  return ordered;
}

function applyConsistencyCharCap(entries: Array<{ path: string; content: string }>, rawCap: unknown): Array<{ path: string; content: string }> {
  const cap = typeof rawCap === 'number' && Number.isFinite(rawCap) && rawCap > 0 ? Math.floor(rawCap) : MAX_CONSISTENCY_CHARS;
  const out: Array<{ path: string; content: string }> = [];
  let total = 0;
  for (const entry of entries) {
    if (total >= cap) break;
    const remaining = cap - total;
    if (entry.content.length <= remaining) {
      out.push(entry);
      total += entry.content.length;
    } else {
      out.push({ path: entry.path, content: entry.content.slice(0, remaining) });
      total = cap;
      break;
    }
  }
  return out;
}

function loadConsistencyFiles(dataDir: string, projectId: string, options: TermConsistencyOptions): TermConsistencyFile[] {
  const injected = options.files;
  if (injected !== undefined) {
    if (!Array.isArray(injected)) badRequest('files must be an array of {path, content}.');
    const seen = new Set<string>();
    const files: TermConsistencyFile[] = [];
    for (const item of injected) {
      if (!isPlainObject(item) || typeof item.path !== 'string' || typeof item.content !== 'string') {
        badRequest('files must contain {path, content} entries.');
      }
      const validation = validateProjectPath(item.path, { allowUnsupported: true });
      if (!validation.ok || !validation.path) badRequest('Invalid path in files: ' + item.path, 'invalid-path');
      if (seen.has(validation.path)) continue;
      seen.add(validation.path);
      const file: TermConsistencyFile = { path: validation.path, content: item.content };
      if (typeof item.objectId === 'string' && item.objectId) file.objectId = item.objectId;
      files.push(file);
    }
    return applyConsistencyCharCap(files, options.maxTotalChars);
  }
  let entries: Array<{ path: string; content: string; objectId?: string }> = [];
  if (Array.isArray(options.selectedFiles) && options.selectedFiles.length > 0) {
    for (const raw of options.selectedFiles) {
      if (typeof raw !== 'string' || !raw.trim()) badRequest('selectedFiles must contain non-empty project paths.');
      const content = readProjectTextFile(dataDir, projectId, raw);
      const normalized = validateProjectPath(raw, { allowUnsupported: true });
      entries.push({ path: normalized.path ?? normalizeRelPath(raw), content });
    }
  } else {
    const extensions = (Array.isArray(options.extensions) && options.extensions.length > 0 ? options.extensions : ['tex'])
      .map((ext) => String(ext).replace(/^\./, '').toLowerCase())
      .filter(Boolean);
    const allowed = new Set(extensions.length ? extensions : ['tex']);
    const listed = listProjectFiles(dataDir, projectId, true);
    for (const entry of listed) {
      if (!allowed.has(extensionOf(entry.path))) continue;
      let content = entry.text;
      if (content === undefined) {
        try {
          content = readProjectTextFile(dataDir, projectId, entry.path);
        } catch {
          continue;
        }
      }
      entries.push({ path: entry.path, content });
    }
    entries = orderConsistencyFiles(entries, options.mainFile);
  }
  return applyConsistencyCharCap(entries, options.maxTotalChars);
}

const UNREGISTERED_ABBR_ALLOWLIST = new Set([
  'AI', 'ML', 'DL', 'NLP', 'CV', 'PR', 'RL', 'GPU', 'CPU', 'TPU', 'RAM', 'ROM', 'API', 'SDK', 'CLI', 'GUI', 'UI', 'UX', 'URL', 'URI',
  'DOI', 'ISBN', 'ISSN', 'PDF', 'HTML', 'CSS', 'JSON', 'XML', 'CSV', 'YAML', 'HTTP', 'HTTPS', 'TCP', 'UDP', 'DNS', 'SSH', 'SQL', 'OS', 'IO', 'ID', 'IDS',
  'FIG', 'FIGS', 'EQ', 'TAB', 'SEC', 'VS', 'ET', 'AL', 'IEEE', 'ACM', 'ACL', 'EMNLP', 'NAACL', 'CVPR', 'ICCV', 'ECCV', 'NEURIPS', 'ICML', 'ICLR', 'AAAI',
  'IJCAI', 'SIGIR', 'KDD', 'WWW', 'WSDM', 'CIKM', 'ARXIV', 'LATEX', 'TEX', 'BIBTEX', 'RGB', 'BGR', 'HSV', 'FPS', 'MB', 'GB', 'KB', 'TB', 'MS', 'US', 'UK',
  'EU', 'UTC', 'GMT', 'AM', 'PM', 'OK', 'ASAP', 'SOTA', 'TODO', 'NOTE', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X',
]);

interface ConfirmedTermPlan {
  term: TermRecord;
  abbr: string;
  fullForm: string;
  fullRe: RegExp | null;
  abbrRe: RegExp | null;
  defReA: RegExp | null;
  defReB: RegExp | null;
  canonicalTranslation: string;
  translationVariants: string[];
}

function buildTermPlan(term: TermRecord): ConfirmedTermPlan {
  const abbr = term.abbreviation.trim();
  const fullForm = term.english.trim();
  const fullRe = fullFormRegex(fullForm);
  const abbrRe = abbreviationOccurrenceRegex(abbr);
  const fullSrc = phraseRegexSource(fullForm);
  let defReA: RegExp | null = null;
  let defReB: RegExp | null = null;
  if (abbr && fullSrc && normKey(abbr) !== normKey(fullForm)) {
    try {
      defReA = new RegExp('(?<![\\p{L}\\p{N}])' + fullSrc + '[\\s~]*\\([\\s~]*' + escapeRegex(abbr) + '[\\s~]*\\)', 'giu');
      defReB = new RegExp('(?<![\\p{L}\\p{N}])' + escapeRegex(abbr) + '[\\s~]*\\([\\s~]*' + fullSrc + '[\\s~]*\\)', 'giu');
    } catch {
      defReA = null;
      defReB = null;
    }
  }
  const canonicalTranslation = (term.preferredTranslation || term.chinese || '').trim();
  const variants: string[] = [];
  const addVariant = (value: string) => {
    const clean = value.trim();
    if (!clean || clean === canonicalTranslation) return;
    if (!variants.includes(clean)) variants.push(clean);
  };
  if (term.preferredTranslation && term.chinese) addVariant(term.chinese);
  for (const alias of term.aliases) if (CJK_RE.test(alias)) addVariant(alias);
  return { term, abbr, fullForm, fullRe, abbrRe, defReA, defReB, canonicalTranslation, translationVariants: variants };
}

function findAbbrOccurrences(re: RegExp | null, text: string): number[] {
  if (!re) return [];
  re.lastIndex = 0;
  const out: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    out.push(m.index);
    if (m[0].length === 0) re.lastIndex += 1;
  }
  return out;
}

function findDefinitionSpans(plan: ConfirmedTermPlan, masked: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  for (const re of [plan.defReA, plan.defReB]) {
    if (!re) continue;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked))) {
      spans.push({ start: m.index, end: m.index + m[0].length });
      if (m[0].length === 0) re.lastIndex += 1;
    }
  }
  return spans;
}

function findSubstringSpans(text: string, needle: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  if (!needle) return spans;
  let from = 0;
  while (from <= text.length - needle.length) {
    const idx = text.indexOf(needle, from);
    if (idx < 0) break;
    spans.push({ start: idx, end: idx + needle.length });
    from = idx + 1;
    if (spans.length > 500) break;
  }
  return spans;
}

function findRegexSpans(re: RegExp | null, text: string): Array<{ start: number; end: number }> {
  if (!re) return [];
  // Always iterate with a global regex so every canonical occurrence is found (non-global exec would loop on match 0).
  const basis = re.global ? re : new RegExp(re.source, re.flags + 'g');
  basis.lastIndex = 0;
  const spans: Array<{ start: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = basis.exec(text))) {
    spans.push({ start: m.index, end: m.index + m[0].length });
    if (m[0].length === 0) basis.lastIndex += 1;
    if (spans.length > 500) break;
  }
  return spans;
}

function spanOverlaps(span: { start: number; end: number }, others: Array<{ start: number; end: number }>): boolean {
  return others.some((other) => span.start < other.end && span.end > other.start);
}

/**
 * Check a project's LaTeX files (or injected files) for terminology consistency:
 *  - first-use full form for confirmed terms with abbreviations ("Full Form (ABBR)" at first use),
 *  - abbreviations used but never defined,
 *  - non-preferred Chinese translations (chinese differing from preferredTranslation, or CJK aliases),
 *  - preferred translations that are never used in Chinese text,
 *  - English alias variants used instead of the canonical term,
 *  - abbreviation / alias conflicts inside the term bank.
 *
 * Confirmed = approved terms only. `ok` is true when no warn/error issue is present.
 * Injected `files` win over disk reads; disk reads inspect main.tex first, then `\input`/`\include`
 * order, then remaining .tex files, capped at 400k chars by default.
 */
export function checkTermConsistency(dataDir: string, projectId: string, options: TermConsistencyOptions = {}): TermConsistencyReport {
  const id = assertProjectId(projectId);
  if (options !== undefined && options !== null && !isPlainObject(options)) badRequest('consistency options must be an object.');
  const opts: TermConsistencyOptions = options ?? {};
  if (opts.files !== undefined && !Array.isArray(opts.files)) badRequest('files must be an array.');
  if (opts.selectedFiles !== undefined && !Array.isArray(opts.selectedFiles)) badRequest('selectedFiles must be an array.');
  const generatedAt = nowIso();
  const store = readTermsStore(dataDir, id);
  const rawFiles = loadConsistencyFiles(dataDir, id, opts);
  const maskedFiles: MaskedFile[] = rawFiles.map((file, index) => ({
    path: file.path,
    content: file.content,
    masked: maskLatex(file.content),
    starts: lineStartsOf(file.content),
    ...(file.objectId ? { objectId: file.objectId } : {}),
    index,
    hasCJK: CJK_RE.test(file.content),
  }));
  const fileIndexByPath = new Map(maskedFiles.map((f) => [f.path, f.index]));
  const checkedFiles = maskedFiles.map((f) => f.path);
  const issues: TermConsistencyIssue[] = [];
  const addIssue = (issue: TermConsistencyIssue) => {
    issues.push(issue);
  };
  const fileOrder = (path?: string) => (path ? fileIndexByPath.get(path) ?? 999 : -1);

  // --- 1. conflicts inside the term bank ---
  for (const conflict of detectTermConflicts(store.terms)) {
    if (conflict.kind === 'abbreviation-conflict') {
      addIssue({
        kind: 'abbreviation-conflict',
        severity: 'error',
        message: conflict.message,
        termId: conflict.termIds[0],
        suggestion: 'Resolve the abbreviation conflict (same abbreviation, different full forms) before using it in the manuscript.',
      });
    } else {
      addIssue({
        kind: 'alias-variant',
        severity: 'warn',
        message: 'Term bank alias conflict: ' + conflict.message,
        termId: conflict.termIds[0],
        suggestion: 'Remove the conflicting alias or merge the duplicate terms.',
      });
    }
  }

  const confirmed = store.terms.filter((term) => term.reviewStatus === 'approved');
  const plans = confirmed.map((term) => buildTermPlan(term));
  const anyCJK = maskedFiles.some((file) => file.hasCJK);

  // --- 2. abbreviation first-use / undefined checks + English first occurrence ---
  const englishFirst = new Map<string, { fileIndex: number; index: number }>();
  for (const plan of plans) {
    const { term, abbr, fullForm } = plan;
    let firstEnglish: { fileIndex: number; index: number } | null = null;
    for (const file of maskedFiles) {
      const positions: number[] = [];
      if (plan.fullRe) {
        const m = findRegexSpans(plan.fullRe, file.masked);
        if (m.length) positions.push(m[0].start);
      }
      if (plan.abbrRe) {
        const occ = findAbbrOccurrences(plan.abbrRe, file.masked);
        if (occ.length) positions.push(occ[0]);
      }
      if (positions.length) {
        firstEnglish = { fileIndex: file.index, index: Math.min(...positions) };
        break;
      }
    }
    if (firstEnglish) englishFirst.set(term.termId, firstEnglish);
    if (!abbr || normKey(abbr) === normKey(fullForm)) continue;
    let firstAbbr: { file: MaskedFile; index: number } | null = null;
    let fullFormExists = false;
    const definitions: Array<{ file: MaskedFile; start: number; end: number }> = [];
    for (const file of maskedFiles) {
      for (const span of findDefinitionSpans(plan, file.masked)) definitions.push({ file, ...span });
      if (plan.fullRe && findRegexSpans(plan.fullRe, file.masked).length > 0) fullFormExists = true;
      if (!firstAbbr) {
        const occ = findAbbrOccurrences(plan.abbrRe, file.masked);
        if (occ.length) firstAbbr = { file, index: occ[0] };
      }
    }
    if (!firstAbbr) continue;
    const covered = definitions.some(
      (def) => def.file.index === firstAbbr!.file.index && firstAbbr!.index >= def.start && firstAbbr!.index < def.end,
    );
    if (covered) continue;
    const line = lineAt(firstAbbr.file.starts, firstAbbr.index);
    const fileFields = { file: firstAbbr.file.path, line, termId: term.termId, ...(firstAbbr.file.objectId ? { objectId: firstAbbr.file.objectId } : {}) };
    if (fullFormExists) {
      addIssue({
        kind: 'first-use-full-form',
        severity: 'warn',
        message: 'Abbreviation "' + abbr + '" is first used on line ' + line + ' of ' + firstAbbr.file.path + ' without its full form "' + fullForm + '" defined at that point.',
        suggestion: 'Introduce it at first use as "' + fullForm + ' (' + abbr + ')".',
        ...fileFields,
      });
    } else {
      addIssue({
        kind: 'abbreviation-undefined',
        severity: 'warn',
        message: 'Abbreviation "' + abbr + '" is used on line ' + line + ' of ' + firstAbbr.file.path + ' but its full form "' + fullForm + '" never appears in the checked files.',
        suggestion: 'Define "' + fullForm + ' (' + abbr + ')" at first use or remove the abbreviation.',
        ...fileFields,
      });
    }
  }

  // --- 3. alias variants and translation consistency ---
  for (const plan of plans) {
    const { term, abbr } = plan;
    const abbrSuffix = abbr && normKey(abbr) !== normKey(term.english) ? ' (' + abbr + ')' : abbr ? ' (' + abbr + ')' : '';
    const objectField = (file: MaskedFile) => (file.objectId ? { objectId: file.objectId } : {});

    // English alias variants (checked on masked prose; overlaps with canonical forms are ignored)
    for (const rawAlias of term.aliases) {
      const alias = rawAlias.trim();
      if (!alias || CJK_RE.test(alias)) continue;
      if (normKey(alias) === normKey(term.english)) continue;
      if (abbr && (alias.toLowerCase() === abbr.toLowerCase() || normKey(alias) === normKey(abbr))) continue;
      const aliasSrc = phraseRegexSource(alias);
      if (!aliasSrc) continue;
      let aliasRe: RegExp;
      try {
        aliasRe = new RegExp('(?<![\\p{L}\\p{N}])' + aliasSrc + '(?![\\p{L}\\p{N}])', 'giu');
      } catch {
        continue;
      }
      for (const file of maskedFiles) {
        const canonicalSpans = [...findRegexSpans(plan.fullRe, file.masked), ...findRegexSpans(plan.abbrRe, file.masked)];
        aliasRe.lastIndex = 0;
        let m: RegExpExecArray | null;
        let hit: RegExpExecArray | null = null;
        while ((m = aliasRe.exec(file.masked))) {
          const span = { start: m.index, end: m.index + m[0].length };
          if (spanOverlaps(span, canonicalSpans)) continue;
          hit = m;
          break;
        }
        if (!hit) continue;
        const line = lineAt(file.starts, hit.index);
        addIssue({
          kind: 'alias-variant',
          severity: 'warn',
          message: 'Alias variant "' + hit[0] + '" is used for term "' + term.english + '"' + abbrSuffix + ' on line ' + line + ' of ' + file.path + '; prefer the canonical form "' + term.english + '".',
          file: file.path,
          line,
          termId: term.termId,
          suggestion: 'Replace "' + hit[0] + '" with "' + term.english + '".',
          ...objectField(file),
        });
      }
    }

    // Chinese translation usage: preferredTranslation (or chinese when no preferred) vs variants
    const canonical = plan.canonicalTranslation;
    if (!canonical) continue;
    let canonicalUsed = false;
    let variantUsed = false;
    for (const file of maskedFiles) {
      const canonicalSpans = findSubstringSpans(file.content, canonical);
      const variantSpansMap = new Map<string, Array<{ start: number; end: number }>>();
      const allVariantSpans: Array<{ start: number; end: number }> = [];
      for (const variant of plan.translationVariants) {
        const spans = findSubstringSpans(file.content, variant);
        variantSpansMap.set(variant, spans);
        allVariantSpans.push(...spans);
      }
      if (canonicalSpans.some((cs) => !allVariantSpans.some((vs) => vs.start <= cs.start && vs.end >= cs.end))) canonicalUsed = true;
      for (const variant of plan.translationVariants) {
        const spans = variantSpansMap.get(variant) ?? [];
        // a variant that is a substring of a canonical occurrence is not a separate usage
        const hit = spans.find((vs) => !canonicalSpans.some((cs) => cs.start <= vs.start && cs.end >= vs.end));
        if (!hit) continue;
        variantUsed = true;
        const line = lineAt(file.starts, hit.start);
        addIssue({
          kind: 'inconsistent-translation',
          severity: 'warn',
          message: 'Term "' + term.english + '"' + abbrSuffix + ' uses the non-preferred Chinese translation "' + variant + '" on line ' + line + ' of ' + file.path + '; preferred translation is "' + canonical + '".',
          file: file.path,
          line,
          termId: term.termId,
          suggestion: 'Replace "' + variant + '" with "' + canonical + '".',
          ...objectField(file),
        });
      }
    }
    if (anyCJK && !canonicalUsed && !variantUsed) {
      const first = englishFirst.get(term.termId);
      if (first) {
        const file = maskedFiles[first.fileIndex];
        if (file) {
          const line = lineAt(file.starts, first.index);
          addIssue({
            kind: 'preferred-term-unused',
            severity: 'info',
            message: 'Preferred translation "' + canonical + '" for term "' + term.english + '"' + abbrSuffix + ' is never used in the checked Chinese text (English term found on line ' + line + ' of ' + file.path + ').',
            file: file.path,
            line,
            termId: term.termId,
            suggestion: 'Use "' + canonical + '" when referring to "' + term.english + '" in Chinese text.',
            ...objectField(file),
          });
        }
      }
    }
  }

  // --- 4. optional: unregistered all-caps abbreviations never defined ---
  if (opts.detectUnregisteredAbbreviations === true) {
    const active = store.terms.filter((t) => t.reviewStatus !== 'merged' && t.reviewStatus !== 'rejected');
    const known = new Set<string>();
    for (const term of active) {
      if (term.abbreviation) {
        known.add(term.abbreviation.toUpperCase());
        const compact = term.abbreviation.replace(/[^A-Za-z0-9]/g, '').toUpperCase().replace(/S$/, '');
        known.add(compact);
      }
      for (const alias of term.aliases) {
        if (/^[A-Z][A-Z0-9.\-]{1,11}$/.test(alias)) known.add(alias.toUpperCase());
      }
    }
    const occurrenceMap = new Map<string, Array<{ file: MaskedFile; index: number }>>();
    const tokenRe = /(?<![\p{L}\p{N}\\])[A-Z][A-Z0-9]{1,5}s?(?![A-Za-z0-9])/gu;
    for (const file of maskedFiles) {
      tokenRe.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = tokenRe.exec(file.masked))) {
        const raw = m[0];
        const key = raw.length > 2 && /s$/.test(raw) ? raw.slice(0, -1) : raw;
        if (/^[IVX]+$/.test(key)) continue;
        if (UNREGISTERED_ABBR_ALLOWLIST.has(key) || known.has(key)) continue;
        const list = occurrenceMap.get(key) ?? [];
        list.push({ file, index: m.index });
        occurrenceMap.set(key, list);
      }
    }
    for (const key of [...occurrenceMap.keys()].sort(cmpStr)) {
      const occurrences = occurrenceMap.get(key) as Array<{ file: MaskedFile; index: number }>;
      if (occurrences.length < 2) continue;
      let defined = false;
      for (const file of maskedFiles) {
        const after = new RegExp('(?<![\\p{L}\\p{N}])' + escapeRegex(key) + '\\s*\\(\\s*[\\p{L}][\\p{L}\\p{N}\\-]*(?:\\s+[\\p{L}][\\p{L}\\p{N}\\-]*){1,7}\\s*\\)', 'u');
        const before = new RegExp('(?<![\\p{L}\\p{N}])[\\p{L}][\\p{L}\\p{N}\\-]*(?:\\s+[\\p{L}][\\p{L}\\p{N}\\-]*){1,7}\\s*\\(\\s*' + escapeRegex(key) + '\\s*\\)', 'u');
        if (after.test(file.masked) || before.test(file.masked)) {
          defined = true;
          break;
        }
      }
      if (defined) continue;
      const first = occurrences[0];
      const line = lineAt(first.file.starts, first.index);
      const firstPath = first.file.path;
      addIssue({
        kind: 'abbreviation-undefined',
        severity: 'warn',
        message: 'Abbreviation "' + key + '" is used ' + occurrences.length + ' times but has no definition in the checked files and no matching term in the term bank.',
        file: firstPath,
        line,
        suggestion: 'Define "' + key + '" at first use as "Full Form (' + key + ')" or add it to the term bank.',
        ...(first.file.objectId ? { objectId: first.file.objectId } : {}),
      });
    }
  }

  const kindOrder: Record<TermConsistencyIssue['kind'], number> = {
    'abbreviation-conflict': 0,
    'abbreviation-undefined': 1,
    'first-use-full-form': 2,
    'inconsistent-translation': 3,
    'alias-variant': 4,
    'preferred-term-unused': 5,
  };
  issues.sort(
    (a, b) =>
      fileOrder(a.file) - fileOrder(b.file) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      kindOrder[a.kind] - kindOrder[b.kind] ||
      cmpStr(a.termId ?? '', b.termId ?? '') ||
      cmpStr(a.message, b.message),
  );
  const ok = !issues.some((issue) => issue.severity === 'warn' || issue.severity === 'error');
  return { projectId: id, checkedFiles, issues, ok, generatedAt };
}

/* ========================================================================== */
/* Prompt glossary export                                                     */
/* ========================================================================== */

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return clamp(Math.floor(value), min, max);
}

function focusMentionScore(term: TermRecord, focusLower: string): number {
  if (!focusLower) return 0;
  let score = 0;
  if (term.english && focusLower.includes(term.english.toLowerCase())) score += 2;
  if (term.abbreviation) {
    const abbrLower = term.abbreviation.toLowerCase();
    try {
      if (new RegExp('(?<![a-z0-9])' + escapeRegex(abbrLower) + '(?![a-z0-9])').test(focusLower)) score += 2;
    } catch {
      /* ignore malformed pattern */
    }
  }
  for (const alias of term.aliases) {
    if (alias && focusLower.includes(alias.toLowerCase())) score += 1;
  }
  return score;
}

function translationRank(resolved: ResolvedTermTranslation): number {
  if (resolved.source === 'preferred') return 3;
  if (resolved.source === 'approved') return 2;
  if (resolved.source === 'ai-suggestion') return 1;
  return resolved.translation ? 1 : 0;
}

function promptEntryFrom(term: TermRecord, resolved: ResolvedTermTranslation, includeDefinitions: boolean): PromptTermEntry {
  const entry: PromptTermEntry = {
    termId: term.termId,
    english: term.english,
    abbreviation: term.abbreviation,
    chinese: resolved.translation,
    translationSource: resolved.source,
    confirmed: resolved.confirmed && term.reviewStatus === 'approved',
    reviewStatus: term.reviewStatus,
    origin: term.origin,
  };
  if (includeDefinitions && term.definition) entry.definition = term.definition;
  if (term.aliases.length) entry.aliases = [...term.aliases];
  return entry;
}

/**
 * Export prompt-ready terminology:
 *  - confirmed = approved terms only, prioritized (focusText mentions → preferred/approved translation → confidence → name);
 *  - pending = unconfirmed translation suggestions in a clearly separated section, marked AI suggestion / pending;
 *  - Never places pending suggestions in the confirmed block and never presents AI suggestions as source-provided.
 *  - Respects maxTerms / maxPending (alias pendingLimit) / maxChars; `text` is always ≤ maxChars.
 */
export function promptTerms(dataDir: string, projectId: string, options: PromptTermsOptions = {}): PromptTermsResult {
  const id = assertProjectId(projectId);
  if (options !== undefined && options !== null && !isPlainObject(options)) badRequest('prompt options must be an object.');
  const opts: PromptTermsOptions = options ?? {};
  const locale: 'zh' | 'en' = opts.locale === 'en' ? 'en' : 'zh';
  const maxTerms = clampInt(opts.maxTerms, 60, 1, 300);
  const maxPending = clampInt(opts.pendingLimit ?? opts.maxPending, 20, 0, 200);
  const maxChars = clampInt(opts.maxChars, DEFAULT_PROMPT_MAX_CHARS, 20, 200_000);
  const includePending = opts.includePending !== false;
  const includeDefinitions = opts.includeDefinitions === true;
  const focusLower = typeof opts.focusText === 'string' ? opts.focusText.toLowerCase() : '';
  const generatedAt = nowIso();
  const store = readTermsStore(dataDir, id);
  const active = store.terms.filter((t) => t.reviewStatus === 'approved' || t.reviewStatus === 'pending');
  const approved = active.filter((t) => t.reviewStatus === 'approved');
  const pending = active.filter((t) => t.reviewStatus === 'pending');

  const decorate = (term: TermRecord) => ({ term, resolved: resolveTermTranslation(term), focus: focusMentionScore(term, focusLower) });
  const orderedApproved = approved
    .map(decorate)
    .sort(
      (a, b) =>
        b.focus - a.focus ||
        translationRank(b.resolved) - translationRank(a.resolved) ||
        b.term.confidence - a.term.confidence ||
        cmpStr(a.term.english, b.term.english) ||
        cmpStr(a.term.termId, b.term.termId),
    );
  // pending suggestions are only useful when they carry a translation (chinese or preferredTranslation)
  const pendingCandidates = pending
    .map(decorate)
    .filter((item) => item.resolved.translation.length > 0)
    .sort(
      (a, b) =>
        b.focus - a.focus ||
        translationRank(b.resolved) - translationRank(a.resolved) ||
        b.term.confidence - a.term.confidence ||
        cmpStr(a.term.english, b.term.english) ||
        cmpStr(a.term.termId, b.term.termId),
    );
  const limitedConfirmed = orderedApproved.slice(0, maxTerms);
  const limitedPending = includePending ? pendingCandidates.slice(0, maxPending) : [];

  let text = '';
  let budgetTruncated = false;
  const appendLine = (line: string, separator: '\n' | '\n\n' = '\n'): boolean => {
    const candidate = text ? text + separator + line : line;
    if (candidate.length > maxChars) {
      budgetTruncated = true;
      return false;
    }
    text = candidate;
    return true;
  };
  const includedConfirmed: PromptTermEntry[] = [];
  const includedPending: PromptTermEntry[] = [];

  const confirmedHeader = locale === 'zh' ? '[已确认术语 — 请统一使用以下译法]' : '[Confirmed terminology — use these translations consistently]';
  const pendingHeader =
    locale === 'zh'
      ? '[待确认翻译建议 — 尚未确认，仅供建议，请勿当作已确认术语或来源事实]'
      : '[Pending translation suggestions — unconfirmed; do not treat as confirmed or source-provided]';
  const noTranslationLabel = locale === 'zh' ? '（暂无已确认译名）' : '(no confirmed translation)';
  const pendingLabel = (source: TermTranslationSource): string => {
    if (locale === 'zh') {
      if (source === 'ai-suggestion') return 'AI 建议，待确认';
      if (source === 'preferred') return '用户指定译法，待确认';
      return '待确认建议';
    }
    if (source === 'ai-suggestion') return 'AI suggestion, pending review';
    if (source === 'preferred') return 'user-preferred, pending review';
    return 'pending suggestion';
  };

  if (limitedConfirmed.length > 0) {
    if (appendLine(confirmedHeader)) {
      for (const item of limitedConfirmed) {
        const { term, resolved } = item;
        const abbrPart = term.abbreviation ? ' (' + term.abbreviation + ')' : '';
        let line = '- ' + term.english + abbrPart + ' => ' + (resolved.translation || noTranslationLabel);
        if (includeDefinitions && term.definition) line += ' — ' + truncateWords(term.definition, 160);
        if (!appendLine(line)) break;
        includedConfirmed.push(promptEntryFrom(term, resolved, includeDefinitions));
      }
    }
  }
  if (limitedPending.length > 0) {
    if (appendLine(pendingHeader, text ? '\n\n' : '\n')) {
      for (const item of limitedPending) {
        const { term, resolved } = item;
        const abbrPart = term.abbreviation ? ' (' + term.abbreviation + ')' : '';
        let line = '- ' + term.english + abbrPart + ' => ' + resolved.translation + ' [' + pendingLabel(resolved.source) + ']';
        if (includeDefinitions && term.definition) line += ' — ' + truncateWords(term.definition, 160);
        if (!appendLine(line)) break;
        includedPending.push(promptEntryFrom(term, resolved, includeDefinitions));
      }
    }
  }

  const omittedConfirmed = orderedApproved.length - includedConfirmed.length;
  const omittedPending = pendingCandidates.length - includedPending.length;
  return {
    projectId: id,
    confirmed: includedConfirmed,
    pending: includedPending,
    text,
    stats: {
      total: active.length,
      confirmed: includedConfirmed.length,
      pending: includedPending.length,
      omittedConfirmed,
      omittedPending,
      chars: text.length,
      truncated: budgetTruncated,
    },
    generatedAt,
  };
}

/* ========================================================================== */
/* CSV / JSON import and export                                               */
/* ========================================================================== */

const CSV_COLUMNS = ['english', 'chinese', 'abbreviation', 'aliases', 'definition', 'preferredTranslation', 'reviewStatus', 'notes', 'source', 'origin'] as const;
const MAX_IMPORT_SOURCE_CHARS = MAX_QUOTE_CHARS;

const CSV_HEADER_MAP: Record<string, string> = {
  english: 'english',
  en: 'english',
  term: 'english',
  chinese: 'chinese',
  zh: 'chinese',
  translation: 'chinese',
  abbreviation: 'abbreviation',
  abbr: 'abbreviation',
  acronym: 'abbreviation',
  aliases: 'aliases',
  alias: 'aliases',
  definition: 'definition',
  preferredtranslation: 'preferredTranslation',
  reviewstatus: 'reviewStatus',
  status: 'reviewStatus',
  notes: 'notes',
  note: 'notes',
  source: 'source',
  sources: 'source',
  provenance: 'source',
  origin: 'origin',
};

function normalizeCsvHeader(header: string): string {
  return header.trim().toLowerCase().replace(/[\s_-]+/g, '');
}

/** Human-readable provenance summary used for the CSV `source` column (JSON keeps full sourceReferences). */
function formatSourceSummary(refs: TermSourceReference[]): string {
  return refs
    .map((ref) => {
      const prefix: string[] = [];
      if (ref.literatureTitle) prefix.push(ref.literatureTitle);
      if (ref.page !== undefined) prefix.push('p.' + ref.page);
      if (ref.file) prefix.push(ref.file + (ref.line !== undefined ? ':' + ref.line : ''));
      return prefix.length ? prefix.join(', ') + ': ' + ref.quote : ref.quote;
    })
    .join(' | ');
}

function csvEscapeField(value: string): string {
  if (/[",\r\n]/.test(value) || /^\s|\s$/.test(value)) {
    return '"' + value.replace(/"/g, '""') + '"';
  }
  return value;
}

interface CsvRow {
  line: number;
  fields: string[];
  error?: string;
}

interface CsvParseResult {
  rows: CsvRow[];
  errors: string[];
}

/** RFC4180-ish CSV parser: quoted fields, doubled quotes, embedded commas/newlines/CRLF, BOM tolerant. */
function parseCsvContent(input: string): CsvParseResult {
  const text = input.replace(/^\uFEFF/, '');
  const rows: CsvRow[] = [];
  const errors: string[] = [];
  let i = 0;
  let line = 1;
  let recordStartLine = 1;
  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let atFieldStart = true;
  let afterQuote = false;
  let rowError: string | undefined;

  const endField = () => {
    fields.push(field);
    field = '';
    atFieldStart = true;
    afterQuote = false;
  };
  const endRecord = () => {
    endField();
    const hasContent = fields.some((f) => f.trim() !== '');
    if (rowError) {
      errors.push('Row ' + recordStartLine + ': ' + rowError + '.');
      rows.push({ line: recordStartLine, fields, error: rowError });
    } else if (hasContent) {
      rows.push({ line: recordStartLine, fields });
    }
    fields = [];
    rowError = undefined;
  };

  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        afterQuote = true;
        i += 1;
        continue;
      }
      if (ch === '\r') {
        if (text[i + 1] === '\n') {
          field += '\r\n';
          i += 2;
          line += 1;
          continue;
        }
        field += '\r';
        i += 1;
        line += 1;
        continue;
      }
      if (ch === '\n') {
        field += '\n';
        i += 1;
        line += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && atFieldStart) {
      inQuotes = true;
      atFieldStart = false;
      afterQuote = false;
      i += 1;
      continue;
    }
    if (ch === ',') {
      endField();
      i += 1;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      endRecord();
      i += 1;
      line += 1;
      recordStartLine = line;
      continue;
    }
    if (afterQuote) {
      if (ch === ' ' || ch === '\t') {
        i += 1;
        continue;
      }
      rowError = rowError ?? 'unexpected character after closing quote';
      afterQuote = false;
    }
    field += ch;
    atFieldStart = false;
    i += 1;
  }
  if (inQuotes) {
    const message = 'unterminated quoted field';
    errors.push('Row ' + recordStartLine + ': ' + message + '.');
    rows.push({ line: recordStartLine, fields: [...fields, field], error: message });
  } else if (field !== '' || fields.length > 0 || afterQuote || rowError) {
    endRecord();
  }
  return { rows, errors };
}

interface DraftFields {
  english?: unknown;
  chinese?: unknown;
  abbreviation?: unknown;
  aliases?: unknown;
  definition?: unknown;
  preferredTranslation?: unknown;
  reviewStatus?: unknown;
  notes?: unknown;
  origin?: unknown;
  sourceReferences?: unknown;
  sourceText?: unknown;
  confidence?: unknown;
  termId?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  version?: unknown;
}

interface ImportDraft {
  label: string;
  english: string;
  chinese: string;
  abbreviation: string;
  aliases: string[];
  definition: string;
  preferredTranslation: string;
  notes: string;
  reviewStatus?: TermReviewStatus;
  origin?: TermOrigin;
  sourceReferences?: TermSourceReference[];
  sourceText?: string;
  confidence?: number;
  termId?: string;
  createdAt?: string;
  updatedAt?: string;
  version?: number;
}

function parseIsoTimestamp(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) badRequest(field + ' must be an ISO timestamp string.');
  return new Date(value).toISOString();
}

function buildImportDraft(fields: DraftFields, label: string): ImportDraft {
  if (fields.english === undefined || fields.english === null) badRequest('english is required.');
  if (typeof fields.english === 'string' && !fields.english.trim()) badRequest('english is required.');
  const english = normalizeEnglish(fields.english);
  const chinese = fields.chinese === undefined || fields.chinese === null ? '' : normalizeShortText(fields.chinese, 'chinese', MAX_TRANSLATION_CHARS);
  const abbreviation = fields.abbreviation === undefined || fields.abbreviation === null ? '' : normalizeAbbreviation(fields.abbreviation);
  const aliases = fields.aliases === undefined || fields.aliases === null ? [] : normalizeAliasesInput(fields.aliases, english, abbreviation);
  const definition =
    fields.definition === undefined || fields.definition === null ? '' : normalizeShortText(fields.definition, 'definition', MAX_DEFINITION_CHARS, { allowNewlines: true });
  const preferredTranslation =
    fields.preferredTranslation === undefined || fields.preferredTranslation === null
      ? ''
      : normalizeShortText(fields.preferredTranslation, 'preferredTranslation', MAX_TRANSLATION_CHARS);
  const notes = fields.notes === undefined || fields.notes === null ? '' : normalizeShortText(fields.notes, 'notes', MAX_NOTES_CHARS, { allowNewlines: true });

  let reviewStatus: TermReviewStatus | undefined;
  if (fields.reviewStatus !== undefined && fields.reviewStatus !== null && String(fields.reviewStatus).trim() !== '') {
    const raw = String(fields.reviewStatus).trim().toLowerCase();
    if (!REVIEW_STATUSES.includes(raw as TermReviewStatus)) {
      badRequest('invalid reviewStatus "' + String(fields.reviewStatus) + '" (expected pending, approved, rejected, or merged).');
    }
    if (raw === 'merged') badRequest('merged terms cannot be imported; import the target term instead.');
    reviewStatus = raw as TermReviewStatus;
  }
  let origin: TermOrigin | undefined;
  if (fields.origin !== undefined && fields.origin !== null && String(fields.origin).trim() !== '') {
    const raw = String(fields.origin).trim().toLowerCase();
    if (!ORIGINS.includes(raw as TermOrigin)) badRequest('invalid origin "' + String(fields.origin) + '" (expected ai, user, imported, or literature).');
    origin = raw as TermOrigin;
  }
  let sourceReferences: TermSourceReference[] | undefined;
  if (fields.sourceReferences !== undefined && fields.sourceReferences !== null) {
    sourceReferences = normalizeSourceReferences(fields.sourceReferences);
  }
  let sourceText: string | undefined;
  if (typeof fields.sourceText === 'string' && fields.sourceText.trim()) {
    const raw = fields.sourceText.trim();
    if (raw.length > MAX_IMPORT_SOURCE_CHARS) badRequest('source must be at most ' + MAX_IMPORT_SOURCE_CHARS + ' characters.');
    if (CONTROL_CHARS_RE.test(raw)) badRequest('source contains control characters.');
    sourceText = raw;
  }
  let confidence: number | undefined;
  if (fields.confidence !== undefined && fields.confidence !== null && fields.confidence !== '') {
    if (typeof fields.confidence !== 'number') badRequest('confidence must be a number between 0 and 1.');
    confidence = normalizeConfidence(fields.confidence, 0.9);
  }
  let termId: string | undefined;
  if (fields.termId !== undefined && fields.termId !== null && fields.termId !== '') termId = normalizeTermId(fields.termId);
  let version: number | undefined;
  if (fields.version !== undefined && fields.version !== null && fields.version !== '') {
    if (typeof fields.version !== 'number' || !Number.isInteger(fields.version) || fields.version < 1) badRequest('version must be a positive integer.');
    version = fields.version;
  }
  const createdAt = parseIsoTimestamp(fields.createdAt, 'createdAt');
  const updatedAt = parseIsoTimestamp(fields.updatedAt, 'updatedAt');
  const draft: ImportDraft = {
    label,
    english,
    chinese,
    abbreviation,
    aliases,
    definition,
    preferredTranslation,
    notes,
  };
  if (reviewStatus) draft.reviewStatus = reviewStatus;
  if (origin) draft.origin = origin;
  if (sourceReferences !== undefined) draft.sourceReferences = sourceReferences;
  if (sourceText) draft.sourceText = sourceText;
  if (confidence !== undefined) draft.confidence = confidence;
  if (termId) draft.termId = termId;
  if (createdAt) draft.createdAt = createdAt;
  if (updatedAt) draft.updatedAt = updatedAt;
  if (version !== undefined) draft.version = version;
  return draft;
}

function parseCsvDrafts(content: string): { drafts: ImportDraft[]; errors: string[]; skipped: number } {
  const parsed = parseCsvContent(content);
  const errors: string[] = [...parsed.errors];
  let skipped = 0;
  if (parsed.rows.length === 0) {
    throw new ApiError(400, 'invalid-csv-header', 'CSV is empty; a header row with an "english" column is required.');
  }
  const headerRow = parsed.rows[0];
  if (headerRow.error) throw new ApiError(400, 'invalid-csv-header', 'CSV header row is malformed: ' + headerRow.error + '.');
  const colMap = new Map<string, number>();
  headerRow.fields.forEach((raw, idx) => {
    const mapped = CSV_HEADER_MAP[normalizeCsvHeader(raw)];
    if (mapped && !colMap.has(mapped)) colMap.set(mapped, idx);
  });
  if (!colMap.has('english')) {
    throw new ApiError(400, 'invalid-csv-header', 'CSV header must include an "english" column (found: ' + headerRow.fields.join(', ') + ').');
  }
  const drafts: ImportDraft[] = [];
  const headerLen = headerRow.fields.length;
  for (const row of parsed.rows.slice(1)) {
    const label = 'Row ' + row.line;
    if (row.error) {
      skipped += 1;
      continue;
    }
    if (row.fields.length > headerLen) {
      const extra = row.fields.slice(headerLen);
      if (extra.some((v) => v.trim() !== '')) {
        errors.push(label + ': too many columns (expected ' + headerLen + ', got ' + row.fields.length + ').');
        skipped += 1;
        continue;
      }
    }
    const rawAt = (name: string): string => {
      const idx = colMap.get(name);
      if (idx === undefined) return '';
      return row.fields[idx] ?? '';
    };
    const englishRaw = rawAt('english').trim();
    if (!englishRaw) {
      errors.push(label + ': english is required.');
      skipped += 1;
      continue;
    }
    const fields: DraftFields = {
      english: englishRaw,
      chinese: rawAt('chinese').trim(),
      abbreviation: rawAt('abbreviation').trim(),
      aliases: rawAt('aliases'),
      definition: rawAt('definition'),
      preferredTranslation: rawAt('preferredTranslation').trim(),
      reviewStatus: rawAt('reviewStatus').trim(),
      notes: rawAt('notes'),
      origin: rawAt('origin').trim(),
      sourceText: rawAt('source'),
    };
    try {
      drafts.push(buildImportDraft(fields, label));
    } catch (error) {
      errors.push(label + ': ' + (error instanceof Error ? error.message : String(error)));
      skipped += 1;
    }
  }
  return { drafts, errors, skipped };
}

function parseJsonDrafts(content: string): { drafts: ImportDraft[]; errors: string[]; skipped: number } {
  const clean = content.replace(/^\uFEFF/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(clean);
  } catch (error) {
    throw new ApiError(400, 'invalid-import', 'Import JSON is not valid JSON: ' + (error instanceof Error ? error.message : String(error)));
  }
  let items: unknown[];
  if (Array.isArray(parsed)) items = parsed;
  else if (isPlainObject(parsed) && Array.isArray(parsed.terms)) items = parsed.terms;
  else throw new ApiError(400, 'invalid-import', 'Import JSON must be an array of terms or an object with a "terms" array.');
  if (items.length > MAX_IMPORT_ROWS) {
    throw new ApiError(413, 'import-too-large', 'Import contains more than ' + MAX_IMPORT_ROWS + ' rows.');
  }
  const drafts: ImportDraft[] = [];
  const errors: string[] = [];
  let skipped = 0;
  items.forEach((item, index) => {
    const label = 'Item ' + (index + 1);
    if (!isPlainObject(item)) {
      errors.push(label + ': term must be an object.');
      skipped += 1;
      return;
    }
    const fields: DraftFields = {
      english: item.english,
      chinese: item.chinese,
      abbreviation: item.abbreviation,
      aliases: item.aliases,
      definition: item.definition,
      preferredTranslation: item.preferredTranslation,
      reviewStatus: item.reviewStatus,
      notes: item.notes,
      origin: item.origin,
      sourceReferences: item.sourceReferences,
      sourceText: typeof item.source === 'string' ? item.source : undefined,
      confidence: item.confidence,
      termId: item.termId,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      version: item.version,
    };
    try {
      drafts.push(buildImportDraft(fields, label));
    } catch (error) {
      errors.push(label + ': ' + (error instanceof Error ? error.message : String(error)));
      skipped += 1;
    }
  });
  return { drafts, errors, skipped };
}

/* ------------------------------- export ----------------------------------- */

/**
 * Export project terms. CSV: RFC4180-ish quoting, CRLF, UTF-8 BOM (disable with bom:false),
 * columns: english,chinese,abbreviation,aliases,definition,preferredTranslation,reviewStatus,notes,source,origin.
 * `source` is a human-readable provenance summary; JSON keeps full sourceReferences (lossless round-trip).
 * Default selection: approved + pending (rejected/merged excluded unless requested).
 */
export function exportTerms(
  dataDir: string,
  projectId: string,
  format: 'csv' | 'json' = 'csv',
  options: TermExportOptions = {},
): TermExportResult {
  const id = assertProjectId(projectId);
  if (format !== 'csv' && format !== 'json') throw new ApiError(400, 'invalid-format', 'Export format must be "csv" or "json".');
  if (options !== undefined && options !== null && !isPlainObject(options)) badRequest('export options must be an object.');
  const opts: TermExportOptions = options ?? {};
  const store = readTermsStore(dataDir, id);
  const selected = new Set<TermReviewStatus>(['approved', 'pending']);
  if (Array.isArray(opts.statuses)) {
    selected.clear();
    for (const status of opts.statuses) if (REVIEW_STATUSES.includes(status)) selected.add(status);
  }
  if (opts.includeRejected === true) selected.add('rejected');
  if (opts.includeMerged === true) selected.add('merged');
  const chosen = selectTerms(store.terms, { includeMerged: selected.has('merged'), includeRejected: selected.has('rejected') })
    .filter((term) => selected.has(term.reviewStatus))
    .map((term) => stripComputed(term));
  const baseName = 'terms-' + id;
  if (format === 'json') {
    const exported = chosen.map((term) => ({ ...term, source: formatSourceSummary(term.sourceReferences) }));
    const payload = { formatVersion: 1, projectId: id, exportedAt: nowIso(), terms: exported };
    return { format: 'json', content: JSON.stringify(payload, null, 2) + '\n', filename: baseName + '.json', count: exported.length };
  }
  const lines: string[] = [CSV_COLUMNS.join(',')];
  for (const term of chosen) {
    const values = [
      term.english,
      term.chinese,
      term.abbreviation,
      term.aliases.join('; '),
      term.definition,
      term.preferredTranslation,
      term.reviewStatus,
      term.notes,
      formatSourceSummary(term.sourceReferences),
      term.origin,
    ];
    lines.push(values.map((value) => csvEscapeField(value)).join(','));
  }
  const bom = opts.bom === false ? '' : '\uFEFF';
  const content = bom + lines.join('\r\n') + '\r\n';
  return { format: 'csv', content, filename: baseName + '.csv', count: chosen.length };
}

/* ------------------------------- import ----------------------------------- */

function mergeImportSources(next: TermRecord, draft: ImportDraft): void {
  if (draft.sourceReferences && draft.sourceReferences.length > 0) {
    next.sourceReferences = draft.sourceReferences.map((ref) => ({ ...ref }));
    return;
  }
  if (!draft.sourceText) return;
  const rendered = formatSourceSummary(next.sourceReferences);
  if (next.sourceReferences.length === 0) {
    next.sourceReferences = [{ quote: draft.sourceText }];
  } else if (rendered !== draft.sourceText) {
    next.sourceReferences = [{ quote: draft.sourceText }];
  }
}

interface ImportApplyOutcome {
  terms: TermRecord[];
  imported: number;
  updated: number;
  skipped: number;
  changed: boolean;
}

function applyImportDrafts(
  storeTerms: TermRecord[],
  projectId: string,
  drafts: ImportDraft[],
  now: string,
  defaultReviewStatus: 'pending' | 'approved',
): ImportApplyOutcome {
  const working = storeTerms.map((term) => cloneTerm(term));
  const usedIds = new Set(working.map((term) => term.termId));
  let imported = 0;
  let updated = 0;
  let skipped = 0;
  let changed = false;

  for (const draft of drafts) {
    const isAi = draft.origin === 'ai';
    let rowStatus: TermReviewStatus = 'pending';
    if (!isAi) {
      if (draft.reviewStatus === 'approved') rowStatus = 'approved';
      else if (draft.reviewStatus === undefined && defaultReviewStatus === 'approved') rowStatus = 'approved';
      else rowStatus = 'pending';
    }

    // --- locate existing term: explicit termId, then English/alias match ---
    let existingIndex = -1;
    if (draft.termId) {
      const direct = working.findIndex((t) => t.termId === draft.termId);
      if (direct >= 0) {
        const resolved = resolveMergedTarget(working[direct], working);
        if (resolved) existingIndex = working.findIndex((t) => t.termId === resolved.termId);
      }
    }
    if (existingIndex < 0) {
      const match = findExistingForCandidate(working, { english: draft.english, abbreviation: draft.abbreviation, aliases: draft.aliases });
      if (match) existingIndex = working.findIndex((t) => t.termId === match.termId);
    }

    // --- new term ---
    if (existingIndex < 0) {
      let termId = draft.termId;
      if (!termId || usedIds.has(termId)) termId = generateTermId(usedIds);
      usedIds.add(termId);
      const origin: TermOrigin = isAi ? 'ai' : draft.origin ?? 'imported';
      const refs: TermSourceReference[] = draft.sourceReferences && draft.sourceReferences.length
        ? draft.sourceReferences.map((ref) => ({ ...ref }))
        : draft.sourceText
          ? [{ quote: draft.sourceText }]
          : [];
      const createdAt = draft.createdAt ?? now;
      const updatedAt = draft.updatedAt ?? createdAt;
      const record: TermRecord = {
        termId,
        projectId,
        english: draft.english,
        chinese: draft.chinese,
        abbreviation: draft.abbreviation,
        aliases: [...draft.aliases],
        definition: draft.definition,
        sourceReferences: refs,
        confidence: draft.confidence ?? (origin === 'user' ? 1 : 0.9),
        reviewStatus: isAi ? 'pending' : rowStatus,
        preferredTranslation: draft.preferredTranslation,
        notes: draft.notes,
        version: draft.version ?? 1,
        origin,
        createdAt,
        updatedAt,
      };
      working.push(record);
      imported += 1;
      changed = true;
      continue;
    }

    const current = working[existingIndex];
    // Rejected terms are only restored by an explicit non-AI approved import.
    if (current.reviewStatus === 'rejected' && (isAi || rowStatus !== 'approved')) {
      skipped += 1;
      continue;
    }
    const next = cloneTerm(current);
    let touched = false;
    let aiApplied = false;
    let reopened = false;

    // abbreviation (non-AI rows may overwrite; AI rows only fill an empty slot)
    if (draft.abbreviation && (!current.abbreviation || !isAi) && draft.abbreviation !== current.abbreviation) {
      next.abbreviation = draft.abbreviation;
      touched = true;
    }
    // aliases: merge (never lose existing aliases); keep existing canonical English
    {
      const incoming = [...draft.aliases];
      if (draft.english !== current.english && normKey(draft.english) !== normKey(current.english)) incoming.push(draft.english);
      if (draft.abbreviation && next.abbreviation && draft.abbreviation.toLowerCase() !== next.abbreviation.toLowerCase()) incoming.push(draft.abbreviation);
      const merged = mergeAliases(current.aliases, incoming, current.english, next.abbreviation).aliases;
      if (JSON.stringify(merged) !== JSON.stringify(current.aliases)) {
        next.aliases = merged;
        touched = true;
      }
    }

    if (!isAi) {
      // --- imported user/literature row: explicit values are authoritative, never downgrade approved ---
      if (draft.definition && next.definition !== draft.definition) {
        next.definition = draft.definition;
        touched = true;
      }
      if (draft.notes && next.notes !== draft.notes) {
        next.notes = draft.notes;
        touched = true;
      }
      if (draft.preferredTranslation && next.preferredTranslation !== draft.preferredTranslation) {
        next.preferredTranslation = draft.preferredTranslation;
        touched = true;
      }
      if (draft.chinese) {
        if (next.chinese !== draft.chinese) {
          next.chinese = draft.chinese;
          touched = true;
        }
        const newOrigin = draft.origin ?? 'imported';
        if (next.origin !== newOrigin) {
          next.origin = newOrigin;
          touched = true;
        }
      }
      const refsBefore = JSON.stringify(next.sourceReferences);
      mergeImportSources(next, draft);
      if (JSON.stringify(next.sourceReferences) !== refsBefore) touched = true;
      if (draft.confidence !== undefined && next.confidence !== draft.confidence) {
        next.confidence = draft.confidence;
        touched = true;
      }
      if (current.reviewStatus === 'approved') {
        next.reviewStatus = 'approved';
      } else if (current.reviewStatus === 'rejected') {
        // Restoring a rejected term still must not confirm an AI-sourced Chinese translation.
        const aiChineseProtected = current.origin === 'ai' && current.chinese.trim().length > 0 && !draft.chinese;
        next.reviewStatus = aiChineseProtected ? 'pending' : 'approved';
      } else if (rowStatus === 'approved') {
        // English-only import rows must never confirm an AI-sourced Chinese translation.
        const aiChineseProtected = current.origin === 'ai' && current.chinese.trim().length > 0 && !draft.chinese;
        next.reviewStatus = aiChineseProtected ? 'pending' : 'approved';
      } else {
        next.reviewStatus = 'pending';
      }
      if (next.reviewStatus !== current.reviewStatus) touched = true;
    } else {
      // --- AI-derived row: Chinese/definition remain pending AI suggestions; confirmed values are never overwritten ---
      if (current.reviewStatus !== 'approved') {
        if (draft.chinese && !next.chinese && !next.preferredTranslation) {
          next.chinese = draft.chinese;
          next.reviewStatus = 'pending';
          touched = true;
          aiApplied = true;
          reopened = true;
        }
        if (draft.preferredTranslation && next.preferredTranslation !== draft.preferredTranslation) {
          next.preferredTranslation = draft.preferredTranslation;
          touched = true;
        }
        if (draft.definition && next.definition !== draft.definition) {
          next.definition = draft.definition;
          touched = true;
          aiApplied = true;
        }
        if (draft.notes && !next.notes) {
          next.notes = draft.notes;
          touched = true;
        }
        if (draft.confidence !== undefined && draft.confidence > next.confidence) {
          next.confidence = draft.confidence;
          touched = true;
        }
        const refsBefore = JSON.stringify(next.sourceReferences);
        mergeImportSources(next, draft);
        if (JSON.stringify(next.sourceReferences) !== refsBefore) {
          touched = true;
          aiApplied = true;
        }
        if (aiApplied) {
          if (next.origin !== 'ai') {
            next.origin = 'ai';
            touched = true;
          }
          if (next.reviewStatus !== 'pending') {
            next.reviewStatus = 'pending';
            touched = true;
          }
        }
      } else {
        // approved target: safe metadata only; AI Chinese is only written into an English-only term and reopens it
        if (!current.definition && draft.definition) {
          next.definition = draft.definition;
          touched = true;
          aiApplied = true;
        }
        if (!current.notes && draft.notes) {
          next.notes = draft.notes;
          touched = true;
        }
        if (draft.chinese && !current.chinese && !current.preferredTranslation) {
          next.chinese = draft.chinese;
          next.origin = 'ai';
          next.reviewStatus = 'pending';
          touched = true;
          aiApplied = true;
          reopened = true;
        }
        const refsBefore = JSON.stringify(next.sourceReferences);
        mergeImportSources(next, draft);
        if (JSON.stringify(next.sourceReferences) !== refsBefore) {
          touched = true;
          aiApplied = true;
        }
        if (aiApplied && !reopened && next.origin !== 'ai') {
          next.origin = 'ai';
          touched = true;
        }
      }
    }

    if (!touched) {
      skipped += 1;
      continue;
    }
    next.version = current.version + 1;
    next.updatedAt = now;
    working[existingIndex] = next;
    updated += 1;
    changed = true;
  }
  return { terms: working, imported, updated, skipped, changed };
}

/**
 * Import terms from CSV or JSON into the project bank.
 *
 * Rules:
 *  - invalid rows are reported in `errors` and counted in `skipped`; valid rows are still imported;
 *  - new rows default to reviewStatus 'pending'; explicit `reviewStatus=approved` is honored for
 *    non-AI rows (origin imported/user/literature) and NEVER for AI-derived rows (origin ai → pending);
 *  - English-only rows never fabricate Chinese; an existing AI-sourced Chinese suggestion is never
 *    promoted to confirmed by an English-only approved row;
 *  - import is a merge/upsert: non-empty fields update, aliases merge, existing approved terms are
 *    never downgraded, rejected terms require an explicit non-AI approved row to be restored;
 *  - rows are matched by termId (JSON), then English/alias; duplicates inside one import update each other;
 *  - invalid rows are rejected individually; malformed CSV header / invalid JSON throw ApiError(400).
 */
export function importTerms(
  dataDir: string,
  projectId: string,
  input: TermImportInput | string,
  options: TermImportOptions | string = {},
): TermImportServiceResult {
  const id = assertProjectId(projectId);
  let content: string | undefined;
  let formatOpt: 'csv' | 'json' | undefined;
  let defaultReviewStatus: 'pending' | 'approved' | undefined;
  let dryRun = false;
  if (typeof input === 'string' && (input === 'csv' || input === 'json') && typeof options === 'string') {
    // Facade-style call: importTerms(dataDir, projectId, format, content)
    formatOpt = input;
    content = options;
    options = {};
  } else if (typeof input === 'string') {
    content = input;
  } else if (isPlainObject(input) && typeof input.content === 'string') {
    content = input.content;
    if (input.format !== undefined) formatOpt = input.format as 'csv' | 'json';
    if (input.defaultReviewStatus !== undefined) defaultReviewStatus = input.defaultReviewStatus as 'pending' | 'approved';
    if (input.dryRun === true) dryRun = true;
  } else {
    badRequest('import input must be a CSV/JSON string or an object with { format?, content }.');
  }
  if (options !== undefined && options !== null) {
    if (typeof options !== 'object') badRequest('import options must be an object.');
    const opts: TermImportOptions = options;
    if (opts.format !== undefined) formatOpt = opts.format;
    if (opts.defaultReviewStatus !== undefined) defaultReviewStatus = opts.defaultReviewStatus;
    if (opts.dryRun === true) dryRun = true;
  }
  if (typeof content !== 'string') badRequest('import content must be a string.');
  if (formatOpt !== undefined && formatOpt !== 'csv' && formatOpt !== 'json') {
    throw new ApiError(400, 'invalid-format', 'Import format must be "csv" or "json".');
  }
  if (defaultReviewStatus !== undefined && defaultReviewStatus !== 'pending' && defaultReviewStatus !== 'approved') {
    badRequest('defaultReviewStatus must be "pending" or "approved".');
  }
  let format: 'csv' | 'json';
  if (formatOpt) {
    format = formatOpt;
  } else {
    const trimmed = content.replace(/^\uFEFF/, '').trimStart();
    format = trimmed.startsWith('{') || trimmed.startsWith('[') ? 'json' : 'csv';
  }
  const parsed = format === 'json' ? parseJsonDrafts(content) : parseCsvDrafts(content);
  const store = readTermsStore(dataDir, id);
  const now = nowIso();
  const outcome = applyImportDrafts(store.terms, id, parsed.drafts, now, defaultReviewStatus ?? 'pending');
  if (!dryRun && outcome.changed) writeTermsStore(dataDir, id, outcome.terms);
  return {
    imported: outcome.imported,
    updated: outcome.updated,
    skipped: outcome.skipped + parsed.skipped,
    errors: [...parsed.errors],
    dryRun: dryRun === true,
  };
}
