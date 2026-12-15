import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { LayoutIntent, SourcePatch, TableEditSummary, TextEditSummary } from '../shared/visualContracts';
import { ApiError, assertProjectId } from './paths';

/* ----------------------------- paths ----------------------------- */

export function visualRoot(dataDir: string): string {
  return path.join(path.resolve(dataDir), 'visual');
}

export function candidatesRoot(dataDir: string, projectId: string): string {
  const id = assertProjectId(projectId);
  return path.join(visualRoot(dataDir), 'candidates', id);
}

export function candidateDir(dataDir: string, projectId: string, candidateId: string): string {
  const id = assertProjectId(projectId);
  const root = candidatesRoot(dataDir, id);
  if (!/^cand-[a-zA-Z0-9-]{6,80}$/.test(candidateId)) {
    throw new ApiError(400, 'invalid-candidate-id', 'Invalid candidate id.');
  }
  const dir = path.resolve(root, candidateId);
  if (!dir.startsWith(root + path.sep)) throw new ApiError(400, 'invalid-candidate-id', 'Candidate directory escapes its root.');
  return dir;
}

export function transactionsPath(dataDir: string, projectId: string): string {
  const id = assertProjectId(projectId);
  return path.join(visualRoot(dataDir), 'transactions', id + '.json');
}

/* ----------------------------- candidate builds ----------------------------- */

export function candidateMetaPath(dir: string): string {
  return path.join(dir, 'candidate.json');
}

export function writeCandidateMeta(dir: string, meta: Record<string, unknown>): void {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = candidateMetaPath(dir) + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), 'utf8');
  fs.renameSync(tmp, candidateMetaPath(dir));
}

export function readCandidateMeta(dir: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(candidateMetaPath(dir), 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function listCandidateIds(dataDir: string, projectId: string): string[] {
  try {
    const root = candidatesRoot(dataDir, projectId);
    if (!fs.existsSync(root)) return [];
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('cand-'))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** Keep the newest N candidate directories (default 4); protect listed IDs. */
export function pruneCandidates(dataDir: string, projectId: string, protect: string[] = [], keep = 4): number {
  const root = candidatesRoot(dataDir, projectId);
  if (!fs.existsSync(root)) return 0;
  const protectSet = new Set(protect);
  const dirs = listCandidateIds(dataDir, projectId)
    .map((name) => {
      const abs = path.join(root, name);
      let mtime = 0;
      try {
        mtime = fs.statSync(abs).mtimeMs;
      } catch {
        /* ignore */
      }
      return { name, abs, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime);
  let removed = 0;
  const kept: string[] = [];
  for (const dir of dirs) {
    if (protectSet.has(dir.name) || kept.length < keep) {
      kept.push(dir.name);
      continue;
    }
    try {
      fs.rmSync(dir.abs, { recursive: true, force: true });
      removed += 1;
    } catch {
      /* ignore */
    }
  }
  return removed;
}

export function cleanCandidates(dataDir: string, projectId: string): number {
  const root = candidatesRoot(dataDir, projectId);
  if (!fs.existsSync(root)) return 0;
  let count = 0;
  try {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      count += 1;
      fs.rmSync(path.join(root, entry.name), { recursive: true, force: true });
    }
  } catch {
    /* ignore */
  }
  return count;
}

export function removeCandidate(dataDir: string, projectId: string, candidateId: string): void {
  try {
    fs.rmSync(candidateDir(dataDir, projectId, candidateId), { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

export function newCandidateId(): string {
  return 'cand-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex');
}

/* ----------------------------- transactions (undo / redo) ----------------------------- */

export interface TransactionFile {
  path: string;
  before: string;
  after: string;
}

export interface SourceTransaction {
  id: string;
  createdAt: string;
  reason: string;
  objectId?: string;
  baseFingerprint: string;
  afterFingerprint: string;
  files: TransactionFile[];
  patches: SourcePatch[];
  candidateId?: string;
  promotedJobId?: string;
  intent?: LayoutIntent | null;
  tableEdit?: TableEditSummary | null;
  textEdit?: TextEditSummary | null;
}

interface TransactionBook {
  version: 1;
  entries: SourceTransaction[];
  redo: SourceTransaction[];
}

const EMPTY_BOOK: TransactionBook = { version: 1, entries: [], redo: [] };
const MAX_TRANSACTIONS = 20;

export function readTransactionBook(dataDir: string, projectId: string): TransactionBook {
  try {
    const file = transactionsPath(dataDir, projectId);
    if (!fs.existsSync(file)) return { ...EMPTY_BOOK, entries: [], redo: [] };
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<TransactionBook>;
    if (parsed?.version !== 1 || !Array.isArray(parsed.entries)) return { ...EMPTY_BOOK, entries: [], redo: [] };
    return {
      version: 1,
      entries: parsed.entries as SourceTransaction[],
      redo: Array.isArray(parsed.redo) ? (parsed.redo as SourceTransaction[]) : [],
    };
  } catch {
    return { ...EMPTY_BOOK, entries: [], redo: [] };
  }
}

export function writeTransactionBook(dataDir: string, projectId: string, book: TransactionBook): void {
  const file = transactionsPath(dataDir, projectId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const trimmed: TransactionBook = {
    version: 1,
    entries: book.entries.slice(-MAX_TRANSACTIONS),
    redo: book.redo.slice(-MAX_TRANSACTIONS),
  };
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(trimmed, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export function clearTransactions(dataDir: string, projectId: string): void {
  try {
    fs.rmSync(transactionsPath(dataDir, projectId), { force: true });
  } catch {
    /* ignore */
  }
}

/** Remove all visual-engine runtime data for a deleted project. */
export function cleanProjectVisualData(dataDir: string, projectId: string): void {
  try {
    fs.rmSync(candidatesRoot(dataDir, projectId), { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  clearTransactions(dataDir, projectId);
}
