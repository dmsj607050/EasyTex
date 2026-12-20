import fs from 'node:fs';
import path from 'node:path';
import type { CompileArtifact, CompileResult } from '../shared/contracts';
import { ApiError, getProjectBuildsRoot } from './paths';

export interface JobMeta {
  jobId: string;
  projectId: string;
  engine: 'pdflatex' | 'xelatex' | 'lualatex';
  mainFile: string;
  entryName: string;
  jobname: string;
  /** Paths relative to the job directory (POSIX). */
  workRel: string;
  compileRel: string;
  sourcePrefix: string;
  pdfRel?: string;
  logRel?: string;
  synctexRel?: string;
  startedAt: string;
  finishedAt?: string;
  status?: string;
  /** Source fingerprint at compile time (binds artifacts + SyncTeX to sources). */
  fingerprint?: string;
  cacheKey?: string;
  trusted?: boolean;
  /** Build kind; candidates live under .eastex/candidates and never update latest. */
  kind?: 'official' | 'candidate';
  baseJobId?: string;
  baseFingerprint?: string;
  /** Original candidate directory before promotion, for SyncTeX source paths. */
  promotedFromCandidate?: string;
}

const JOB_ID_RE = /^job-[a-zA-Z0-9-]{6,80}$/;

export function assertJobId(jobId: string): string {
  if (typeof jobId !== 'string' || !JOB_ID_RE.test(jobId)) {
    throw new ApiError(400, 'invalid-job-id', 'Invalid compile job id.');
  }
  return jobId;
}

export function getJobDir(dataDir: string, projectId: string, jobId: string): string {
  const builds = getProjectBuildsRoot(dataDir, projectId);
  const id = assertJobId(jobId);
  const dir = path.resolve(builds, id);
  if (!dir.startsWith(builds + path.sep)) throw new ApiError(400, 'invalid-job-id', 'Job directory escapes the build root.');
  return dir;
}

export function getJobMetaPath(dir: string): string {
  return path.join(dir, 'job.json');
}

export function writeJobMeta(dir: string, meta: JobMeta): void {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, 'job.json.tmp-' + process.pid);
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), 'utf8');
  fs.renameSync(tmp, getJobMetaPath(dir));
}

export function readJobMeta(dataDir: string, projectId: string, jobId: string): JobMeta | null {
  try {
    const dir = getJobDir(dataDir, projectId, jobId);
    const raw = fs.readFileSync(getJobMetaPath(dir), 'utf8');
    const meta = JSON.parse(raw) as JobMeta;
    if (!meta || meta.jobId !== jobId || meta.projectId !== projectId) return null;
    return meta;
  } catch {
    return null;
  }
}

export function latestManifestPath(dataDir: string, projectId: string): string {
  return path.join(getProjectBuildsRoot(dataDir, projectId), 'latest.json');
}

export function latestAttemptPath(dataDir: string, projectId: string): string {
  return path.join(getProjectBuildsRoot(dataDir, projectId), 'latest-attempt.json');
}

/** Most recent build attempt of any status (failure/cancel/timeout included). */
export function readLatestAttemptResult(dataDir: string, projectId: string): CompileResult | null {
  try {
    const file = latestAttemptPath(dataDir, projectId);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { result?: CompileResult };
    if (!parsed?.result?.jobId) return null;
    return parsed.result;
  } catch {
    return null;
  }
}

export function writeLatestAttemptResult(dataDir: string, projectId: string, result: CompileResult): void {
  const file = latestAttemptPath(dataDir, projectId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify({ result }, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export function clearLatestAttemptResult(dataDir: string, projectId: string): void {
  try {
    fs.rmSync(latestAttemptPath(dataDir, projectId), { force: true });
  } catch {
    /* ignore */
  }
}

/** Fingerprint recorded for a job (job.json, falling back to build.json). */
export function readJobFingerprint(dataDir: string, projectId: string, jobId: string): string | null {
  try {
    const meta = readJobMeta(dataDir, projectId, jobId);
    if (meta?.fingerprint) return meta.fingerprint;
    const dir = getJobDir(dataDir, projectId, jobId);
    const buildFile = path.join(dir, 'build.json');
    if (!fs.existsSync(buildFile)) return null;
    const parsed = JSON.parse(fs.readFileSync(buildFile, 'utf8')) as Partial<CompileResult>;
    return typeof parsed.fingerprint === 'string' && parsed.fingerprint ? parsed.fingerprint : null;
  } catch {
    return null;
  }
}

export function readLatestResult(dataDir: string, projectId: string): CompileResult | null {
  try {
    const file = latestManifestPath(dataDir, projectId);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { result?: CompileResult };
    if (!parsed?.result?.jobId) return null;
    // Ensure artifacts still exist.
    const meta = readJobMeta(dataDir, projectId, parsed.result.jobId);
    if (!meta) return null;
    const pdf = getArtifactAbsolutePath(dataDir, projectId, parsed.result.jobId, 'pdf');
    if (!pdf || !fs.existsSync(pdf)) return null;
    return parsed.result;
  } catch {
    return null;
  }
}

export function writeLatestResult(dataDir: string, projectId: string, result: CompileResult): void {
  const file = latestManifestPath(dataDir, projectId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify({ result }, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export function clearLatestResult(dataDir: string, projectId: string): void {
  try {
    fs.rmSync(latestManifestPath(dataDir, projectId), { force: true });
  } catch {
    /* ignore */
  }
}

export function getArtifactAbsolutePath(
  dataDir: string,
  projectId: string,
  jobId: string,
  kind: 'pdf' | 'log' | 'synctex',
): string | null {
  const meta = readJobMeta(dataDir, projectId, jobId);
  if (!meta) return null;
  const rel = kind === 'pdf' ? meta.pdfRel : kind === 'log' ? meta.logRel : meta.synctexRel;
  if (!rel) return null;
  const dir = getJobDir(dataDir, projectId, jobId);
  const abs = path.resolve(dir, ...rel.split('/'));
  if (!abs.startsWith(dir + path.sep)) return null;
  return abs;
}

export function artifactUrls(projectId: string, jobId: string): { pdfUrl: string; logUrl: string; synctexUrl?: string } {
  const base = '/api/compile/projects/' + encodeURIComponent(projectId) + '/jobs/' + encodeURIComponent(jobId);
  return { pdfUrl: base + '/pdf', logUrl: base + '/log', synctexUrl: base + '/synctex' };
}

export function buildArtifact(projectId: string, meta: JobMeta, pages: number, pdfSize: number, hasSynctex: boolean, compiledAt: string, jobIdOverride?: string): CompileArtifact {
  const jobId = jobIdOverride ?? meta.jobId;
  const urls = artifactUrls(projectId, jobId);
  return {
    jobId,
    pdfUrl: urls.pdfUrl,
    logUrl: urls.logUrl,
    ...(hasSynctex ? { synctexUrl: urls.synctexUrl } : {}),
    pages,
    size: pdfSize,
    hasSynctex,
    compiledAt,
  };
}

/** Remove old build directories, always keeping the latest successful job and protected jobs. */
export function pruneBuilds(dataDir: string, projectId: string, protectedJobIds: string[], keep = 6): number {
  const root = getProjectBuildsRoot(dataDir, projectId);
  if (!fs.existsSync(root)) return 0;
  const protect = new Set(protectedJobIds);
  const dirs = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('job-'))
    .map((entry) => {
      const abs = path.join(root, entry.name);
      let mtime = 0;
      try {
        mtime = fs.statSync(abs).mtimeMs;
      } catch {
        /* ignore */
      }
      return { name: entry.name, abs, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime);
  let removed = 0;
  const kept: string[] = [];
  for (const dir of dirs) {
    if (protect.has(dir.name) || kept.length < keep) {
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

/** Remove all builds and cache metadata for a project. */
export function cleanBuilds(dataDir: string, projectId: string): number {
  const root = getProjectBuildsRoot(dataDir, projectId);
  if (!fs.existsSync(root)) return 0;
  let removed = 0;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.name.startsWith('job-') && entry.isDirectory()) removed += 1;
    try {
      fs.rmSync(path.join(root, entry.name), { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
  clearLatestAttemptResult(dataDir, projectId);
  return removed;
}
