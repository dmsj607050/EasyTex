import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { SyncForwardRequest, SyncForwardResult, SyncReverseRequest, SyncReverseResult } from '../shared/contracts';
import { resolveExecutable } from './environment';
import { getArtifactAbsolutePath, readJobFingerprint, readJobMeta, type JobMeta } from './jobStore';
import { ApiError, getProjectRoot } from './paths';
import { computeProjectFingerprint } from './projectFiles';
import { candidateDir } from './visualStore';

interface SyncRecord {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  raw: string;
}

interface ReverseHit {
  rawInput: string;
  line: number;
  column?: number;
}

function synctexBinary(): string {
  const exe = resolveExecutable('synctex');
  if (!exe) throw new ApiError(503, 'synctex-unavailable', 'SyncTeX utility was not found on PATH (install TeX Live / MiKTeX with synctex).');
  return exe;
}

function clean(ctx: JobMeta, dataDir: string, projectId: string): { meta: JobMeta; jobDir: string; compileDir: string; workRoot: string; pdfAbs: string } {
  const meta = readJobMeta(dataDir, projectId, ctx.jobId);
  if (!meta) throw new ApiError(404, 'job-not-found', 'Compile job not found.');
  const buildsRoot = path.resolve(dataDir, 'builds', projectId);
  const jobDir = path.resolve(buildsRoot, meta.jobId);
  const compileDir = path.resolve(jobDir, ...meta.compileRel.split('/'));
  const workRoot = path.resolve(jobDir, ...meta.workRel.split('/'));
  const pdfAbs = getArtifactAbsolutePath(dataDir, projectId, meta.jobId, 'pdf');
  if (!pdfAbs || !fs.existsSync(pdfAbs)) throw new ApiError(404, 'pdf-not-found', 'No PDF artifact exists for this job.');
  if (!meta.synctexRel) throw new ApiError(409, 'synctex-missing', 'This compile job was built without SyncTeX data.');
  const synctexAbs = getArtifactAbsolutePath(dataDir, projectId, meta.jobId, 'synctex');
  if (!synctexAbs || !fs.existsSync(synctexAbs)) throw new ApiError(404, 'synctex-missing', 'SyncTeX file is missing for this job.');
  return { meta, jobDir, compileDir, workRoot, pdfAbs };
}

function isWithin(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function mapSynctexInputToProject(ctx: { meta: JobMeta; workRoot: string; compileDir: string }, input: string, projectId: string, dataDir: string): string | null {
  let value = input.trim().replace(/\\/g, '/').replace(/^"|"$/g, '');
  if (!value) return null;
  let abs: string;
  if (/^[a-zA-Z]:\//.test(value) || value.startsWith('/')) {
    abs = path.resolve(value);
  } else {
    abs = path.resolve(ctx.compileDir, ...value.replace(/^\.\//, '').split('/'));
  }
  if (!isWithin(ctx.workRoot, abs)) {
    // A promoted trial was compiled before its directory moved into builds/.
    // Accept only paths under that specific candidate's original work tree.
    let relocated: string | null = null;
    if (ctx.meta.promotedFromCandidate && path.isAbsolute(abs)) {
      try {
        const oldWorkRoot = path.resolve(candidateDir(dataDir, projectId, ctx.meta.promotedFromCandidate), ...ctx.meta.workRel.split('/'));
        if (isWithin(oldWorkRoot, abs)) {
          relocated = path.resolve(ctx.workRoot, path.relative(oldWorkRoot, abs));
        }
      } catch {
        // Invalid historical metadata cannot be used as a mapping source.
      }
    }
    if (relocated && isWithin(ctx.workRoot, relocated)) {
      abs = relocated;
    } else if (!path.isAbsolute(value)) {
      // Some SyncTeX builds report paths relative to the project root.
      const alt = path.resolve(ctx.workRoot, ...value.replace(/^\.\//, '').split('/'));
      if (!isWithin(ctx.workRoot, alt)) return null;
      abs = alt;
    } else {
      return null;
    }
  }
  const projectRoot = getProjectRoot(dataDir, projectId);
  const rel = path.relative(ctx.workRoot, abs).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..')) return null;
  // Ensure the mapped file exists in the project and is not a symlink escape.
  const candidate = path.resolve(projectRoot, ...rel.split('/'));
  if (!isWithin(projectRoot, candidate)) return null;
  try {
    const stat = fs.lstatSync(candidate);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    return rel;
  } catch {
    return null;
  }
}

function parseViewOutput(stdout: string): SyncRecord[] {
  const records: SyncRecord[] = [];
  const blocks = stdout.split(/SyncTeX result begin|SyncTeX result end/).join('\n');
  // Records start with "Output:" and include "Page:"; split on lines starting with Output:.
  const chunks = blocks.split(/(?=^Output:)/m).filter((chunk) => /^Page:\s*\d+/m.test(chunk));
  for (const chunk of chunks) {
    const page = Number(chunk.match(/^Page:\s*(\d+)/m)?.[1] ?? 0);
    const x = Number(chunk.match(/^x:\s*([-\d.]+)/m)?.[1] ?? NaN);
    const y = Number(chunk.match(/^y:\s*([-\d.]+)/m)?.[1] ?? NaN);
    const width = Number(chunk.match(/^W:\s*([-\d.]+)/m)?.[1] ?? 0);
    const height = Number(chunk.match(/^H:\s*([-\d.]+)/m)?.[1] ?? 0);
    if (page > 0 && Number.isFinite(x) && Number.isFinite(y)) {
      records.push({ page, x, y, width: Number.isFinite(width) ? width : 0, height: Number.isFinite(height) ? height : 0, raw: chunk.trim() });
    }
  }
  return records;
}

function parseEditOutput(stdout: string): ReverseHit | null {
  const input = stdout.match(/^Input:(.+)$/m)?.[1]?.trim();
  const line = Number(stdout.match(/^Line:\s*(\d+)/m)?.[1] ?? NaN);
  if (!input || !Number.isFinite(line) || line <= 0) return null;
  const columnRaw = Number(stdout.match(/^Column:\s*(-?\d+)/m)?.[1] ?? -1);
  return { rawInput: input, line, column: columnRaw > 0 ? columnRaw : undefined };
}

function runSynctex(args: string[], cwd: string): { stdout: string; stderr: string; status: number | null } {
  const exe = synctexBinary();
  const result = spawnSync(exe, args, { cwd, encoding: 'utf8', timeout: 8000, windowsHide: true, shell: false });
  return { stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? ''), status: result.status };
}

function forwardFileArg(meta: JobMeta, workRoot: string, compileDir: string, projectFile: string, projectRoot: string): string {
  const candidate = path.resolve(projectRoot, ...projectFile.split('/'));
  if (!isWithin(projectRoot, candidate) || !fs.existsSync(candidate)) {
    throw new ApiError(404, 'source-file-not-found', 'Source file not found in project: ' + projectFile);
  }
  const workFile = path.resolve(workRoot, ...projectFile.split('/'));
  if (!isWithin(workRoot, workFile) || !fs.existsSync(workFile)) {
    throw new ApiError(404, 'source-file-not-in-build', 'Source file was not part of this compile job: ' + projectFile);
  }
  const rel = path.relative(compileDir, workFile).replace(/\\/g, '/');
  return rel || meta.entryName;
}

function reverseAt(meta: JobMeta, compileDir: string, workRoot: string, pdfName: string, dataDir: string, projectId: string, page: number, x: number, y: number): { file: string; line: number; column?: number; hit: ReverseHit } | null {
  const res = runSynctex(['edit', '-o', page + ':' + x + ':' + y + ':' + pdfName], compileDir);
  const hit = parseEditOutput(res.stdout + '\n' + res.stderr);
  if (!hit) return null;
  const file = mapSynctexInputToProject({ meta, workRoot, compileDir }, hit.rawInput, projectId, dataDir);
  if (!file) return null;
  return { file, line: hit.line, column: hit.column, hit };
}

interface SyncStaleInfo {
  stale: boolean;
  jobFingerprint?: string;
  currentFingerprint?: string;
  reason?: 'source-changed' | 'unverifiable-build';
  message?: string;
}

/**
 * SyncTeX positions are only meaningful for the exact source snapshot that
 * produced the PDF. Reject mapping when the project source changed after the
 * build (or when the build has no recorded fingerprint).
 */
function checkSyncFreshness(dataDir: string, projectId: string, meta: JobMeta): SyncStaleInfo {
  let currentFingerprint: string | undefined;
  try {
    currentFingerprint = computeProjectFingerprint(dataDir, projectId, { mainFile: meta.mainFile });
  } catch {
    currentFingerprint = undefined;
  }
  const jobFingerprint = readJobFingerprint(dataDir, projectId, meta.jobId) ?? undefined;
  if (!jobFingerprint) {
    return {
      stale: true,
      reason: 'unverifiable-build',
      currentFingerprint,
      message: 'This build has no recorded source fingerprint, so SyncTeX mapping cannot be trusted. Recompile the project.',
    };
  }
  if (!currentFingerprint || currentFingerprint !== jobFingerprint) {
    return {
      stale: true,
      reason: 'source-changed',
      jobFingerprint,
      currentFingerprint,
      message: 'The source files changed after this PDF was built. Recompile before using SyncTeX so the mapping cannot point at modified source.',
    };
  }
  return { stale: false, jobFingerprint, currentFingerprint };
}

export function synctexForward(dataDir: string, input: SyncForwardRequest): SyncForwardResult {
  const projectId = input.projectId;
  const meta = readJobMeta(dataDir, projectId, input.jobId);
  if (!meta) throw new ApiError(404, 'job-not-found', 'Compile job not found.');
  const freshness = checkSyncFreshness(dataDir, projectId, meta);
  if (freshness.stale) {
    return {
      ok: false,
      page: 0,
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      file: input.file,
      line: Math.max(1, Math.floor(Number(input.line) || 1)),
      approximate: true,
      stale: true,
      reason: freshness.reason,
      message: freshness.message,
      jobFingerprint: freshness.jobFingerprint,
      currentFingerprint: freshness.currentFingerprint,
    };
  }
  const ctx = clean(meta, dataDir, projectId);
  const projectRoot = getProjectRoot(dataDir, projectId);
  const line = Math.max(1, Math.floor(Number(input.line) || 1));
  const column = Math.max(1, Math.floor(Number(input.column) || 1));
  const fileArg = forwardFileArg(ctx.meta, ctx.workRoot, ctx.compileDir, input.file, projectRoot);
  const pdfName = path.basename(ctx.pdfAbs);
  const res = runSynctex(['view', '-i', line + ':' + column + ':' + fileArg, '-o', pdfName], ctx.compileDir);
  const records = parseViewOutput(res.stdout + '\n' + res.stderr);
  if (records.length === 0) {
    throw new ApiError(404, 'synctex-no-match', 'SyncTeX found no layout position for ' + input.file + ':' + line + '.');
  }
  const ordered = [...records].sort((a, b) => (a.page !== b.page ? a.page - b.page : a.y - b.y)).slice(0, 8);
  let chosen: SyncRecord | null = null;
  let approximate = true;
  for (const candidate of ordered) {
    // Confirm candidates by reversing from the centre of the box. This keeps
    // forward jumps aligned with the line that SyncTeX actually typeset.
    const cx = candidate.x + Math.max(0, candidate.width) / 2;
    const cy = candidate.y + Math.max(0, candidate.height) * 0.6;
    const check = reverseAt(ctx.meta, ctx.compileDir, ctx.workRoot, pdfName, dataDir, projectId, candidate.page, cx, cy);
    if (check && check.file === input.file && check.line === line) {
      chosen = candidate;
      approximate = false;
      break;
    }
  }
  if (!chosen) {
    // Choose the first record that maps back to the same source file, otherwise
    // fall back to the first record but mark the result as approximate.
    let fallback: SyncRecord | null = null;
    for (const candidate of ordered) {
      const cx = candidate.x + Math.max(0, candidate.width) / 2;
      const cy = candidate.y + Math.max(0, candidate.height) * 0.6;
      const check = reverseAt(ctx.meta, ctx.compileDir, ctx.workRoot, pdfName, dataDir, projectId, candidate.page, cx, cy);
      if (check && check.file === input.file) {
        fallback = candidate;
        break;
      }
    }
    chosen = fallback ?? ordered[0];
    approximate = true;
  }
  return {
    ok: true,
    page: chosen.page,
    x: Math.round(chosen.x * 1000) / 1000,
    y: Math.round(chosen.y * 1000) / 1000,
    width: Math.round(chosen.width * 1000) / 1000,
    height: Math.round(chosen.height * 1000) / 1000,
    file: input.file,
    line,
    approximate,
  };
}

export function synctexReverse(dataDir: string, input: SyncReverseRequest): SyncReverseResult {
  const projectId = input.projectId;
  const meta = readJobMeta(dataDir, projectId, input.jobId);
  if (!meta) throw new ApiError(404, 'job-not-found', 'Compile job not found.');
  const freshness = checkSyncFreshness(dataDir, projectId, meta);
  if (freshness.stale) {
    return {
      ok: false,
      file: '',
      line: 0,
      stale: true,
      reason: freshness.reason,
      message: freshness.message,
      jobFingerprint: freshness.jobFingerprint,
      currentFingerprint: freshness.currentFingerprint,
    };
  }
  const ctx = clean(meta, dataDir, projectId);
  const page = Math.max(1, Math.floor(Number(input.page) || 1));
  const x = Number(input.x);
  const y = Number(input.y);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
    throw new ApiError(400, 'invalid-coordinates', 'SyncTeX reverse lookup needs positive page coordinates.');
  }
  const pdfName = path.basename(ctx.pdfAbs);
  const hit = reverseAt(ctx.meta, ctx.compileDir, ctx.workRoot, pdfName, dataDir, projectId, page, Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000);
  if (!hit) {
    return { ok: false, file: '', line: 0 };
  }
  return { ok: true, file: hit.file, line: hit.line, ...(hit.column ? { column: hit.column } : {}) };
}
