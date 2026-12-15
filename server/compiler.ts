import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type {
  BibliographySetting,
  CompileArtifact,
  CompileCacheCleanResult,
  CompileLatestResponse,
  CompileLogLine,
  CompileRequest,
  CompileResult,
  CompileStatus,
  CompileStreamEvent,
  LatexDiagnostic,
  LatexEngine,
} from '../shared/contracts';
import { parseLatexLog } from '../shared/latexDiagnostics';
import { engineLabel, isSupportedProjectPath } from '../shared/fileTypes';
import { SERVICE_LIMITS } from './config';
import { getToolCapabilities, resolveExecutable } from './environment';
import {
  buildArtifact,
  cleanBuilds,
  getJobDir,
  pruneBuilds,
  readLatestAttemptResult,
  readLatestResult,
  writeJobMeta,
  writeLatestAttemptResult,
  writeLatestResult,
  type JobMeta,
} from './jobStore';
import { resolveEffectiveTrust } from './projectMeta';
import { cleanCandidates, candidateDir, newCandidateId, pruneCandidates } from './visualStore';
import { validateSourcePatches } from './sourcePatches';
import type { SourcePatch } from '../shared/visualContracts';
import { ApiError, assertProjectId, getProjectBuildsRoot, getProjectRoot, resolveProjectFilePath } from './paths';
import {
  computeProjectFingerprint,
  copyProjectToWorkDir,
  listProjectFiles,
  makeCacheKey,
  projectDirExists,
  readProjectTextFile,
} from './projectFiles';

const LATEXMK_FLAGS: Record<LatexEngine, string> = {
  pdflatex: '-pdf',
  xelatex: '-xelatex',
  lualatex: '-lualatex',
};

interface ActiveJob {
  jobId: string;
  projectId: string;
  generation: number;
  startedAt: string;
  cancelRequested: boolean;
  timedOut: boolean;
  cancelReason?: 'cancel' | 'timeout' | 'superseded' | 'shutdown';
  child: ReturnType<typeof spawn> | null;
  timer: NodeJS.Timeout | null;
  done: Promise<CompileResult>;
  fingerprint?: string;
  cacheKey?: string;
  trusted?: boolean;
  engine?: LatexEngine;
  mainFile?: string;
  candidate?: {
    candidateId: string;
    baseJobId: string;
    baseFingerprint: string;
    candidateFingerprint: string;
    patches: SourcePatch[];
  };
}

interface ServiceDeps {
  dataDir: string;
  serviceMeta: { port: number; allowedOrigins: string[] };
}

function nowIso(): string {
  return new Date().toISOString();
}

function clock(offsetMs: number): string {
  const total = Math.max(0, Math.round(offsetMs / 1000));
  const m = String(Math.floor(total / 60)).padStart(2, '0');
  const s = String(total % 60).padStart(2, '0');
  return m + ':' + s;
}

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, '');
}

function isNoiseLine(line: string): boolean {
  return /^(?:Reverting Windows console CPs|I changed them all to CP|\s*$)/.test(line);
}

function logLevelFor(line: string): CompileLogLine['level'] {
  if (/^(?:!|Emergency stop|Fatal error)|(?:^|\s)(?:error|Error):|gave return code|Errors, so I did not complete|^ERROR\s+-/.test(line)) return 'error';
  if (/Warning|Overfull|Underfull|undefined|Latex failed to resolve|not found/i.test(line)) return 'warn';
  if (/Output written|All targets .* up-to-date|Build finished|SyncTeX written/.test(line)) return 'success';
  return 'info';
}

function pickJobName(entryName: string): string {
  const base = entryName.replace(/\\/g, '/').split('/').pop() ?? entryName;
  return base.replace(/\.tex$/i, '') || 'main';
}

function buildChildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^EASYTEX_/i.test(key)) continue;
    if (key === 'NODE_OPTIONS' || key === 'ELECTRON_RUN_AS_NODE') continue;
    env[key] = value;
  }
  // Defense in depth: no shell escape at the TeX level, write only inside the
  // job work directory, and avoid hard log wrapping so diagnostics can parse.
  env.shell_escape = 'f';
  env.openout_any = 'p';
  env.max_print_line = '1000';
  env.error_line = '254';
  env.half_error_line = '238';
  return env;
}

function readEffectiveBibliography(dataDir: string, projectId: string): 'bibtex' | 'biber' | 'none' {
  const files = listProjectFiles(dataDir, projectId, false).filter((file) => file.kind === 'tex');
  let hasBibtex = false;
  let hasBiber = false;
  for (const file of files) {
    let content = '';
    try {
      content = readProjectTextFile(dataDir, projectId, file.path);
    } catch {
      continue;
    }
    if (/\\addbibresource\b|\\printbibliography\b|\\usepackage(?:\[[^\]]*\])?\{biblatex\}/.test(content)) hasBiber = true;
    if (/\\bibliography\s*\{|\\bibliographystyle\s*\{/.test(content)) hasBibtex = true;
  }
  if (hasBiber) return 'biber';
  if (hasBibtex) return 'bibtex';
  return 'none';
}

function readLogFileSafe(filePath: string): string {
  try {
    if (fs.existsSync(filePath)) return fs.readFileSync(filePath, 'utf8');
  } catch {
    /* ignore */
  }
  return '';
}

function extractPages(logText: string): number {
  let pages = 0;
  const regex = /Output written on .*?\((\d+)\s+pages?[^)]*\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(logText)) !== null) {
    pages = Math.max(pages, Number(match[1]) || 0);
  }
  return pages;
}

function isPdfFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 8) return false;
    const fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(5);
    fs.readSync(fd, header, 0, 5, 0);
    fs.closeSync(fd);
    return header.toString('ascii') === '%PDF-';
  } catch {
    return false;
  }
}

function killTree(job: ActiveJob): void {
  const child = job.child;
  if (!child || child.exitCode !== null || !child.pid) return;
  try {
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', shell: false });
      killer.on('error', () => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      });
    } else {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }
  } catch {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }
}

export class CompilerService {
  private deps: ServiceDeps;
  private active = new Map<string, ActiveJob>();
  private activeByProject = new Map<string, string>();
  private candidateJobs = new Map<string, ActiveJob>();
  private candidateByProject = new Map<string, string>();
  private generations = new Map<string, number>();
  private counter = 0;

  constructor(deps: ServiceDeps) {
    this.deps = deps;
  }

  private nextGeneration(projectId: string): number {
    const next = (this.generations.get(projectId) ?? 0) + 1;
    this.generations.set(projectId, next);
    return next;
  }

  private currentGeneration(projectId: string): number {
    return this.generations.get(projectId) ?? 0;
  }

  private newJobId(): string {
    this.counter += 1;
    return 'job-' + Date.now().toString(36) + '-' + this.counter.toString(36) + '-' + crypto.randomBytes(3).toString('hex');
  }

  private runningCount(): number {
    let count = 0;
    for (const job of [...this.active.values(), ...this.candidateJobs.values()]) {
      if (!job.cancelRequested && !job.timedOut) count += 1;
    }
    return count;
  }

  /** True when an official (non-trial) compile is running for this project. */
  hasActiveOfficial(projectIdInput: string): boolean {
    const projectId = assertProjectId(projectIdInput);
    const id = this.activeByProject.get(projectId);
    return Boolean(id && this.active.get(id));
  }

  /** Candidate currently compiling for a project (if any). */
  activeCandidateId(projectIdInput: string): string | null {
    const projectId = assertProjectId(projectIdInput);
    return this.candidateByProject.get(projectId) ?? null;
  }

  /** Cancel a running candidate (trial) compile. */
  async cancelCandidate(projectIdInput: string, candidateId: string): Promise<{ cancelled: boolean }> {
    const projectId = assertProjectId(projectIdInput);
    const job = this.candidateJobs.get(candidateId);
    if (!job || job.projectId !== projectId) return { cancelled: false };
    job.cancelRequested = true;
    job.cancelReason = 'cancel';
    if (job.timer) {
      clearTimeout(job.timer);
      job.timer = null;
    }
    killTree(job);
    return { cancelled: true };
  }

  /** Abort any running trial compile for a project (used before apply/undo/clean). */
  async cancelActiveCandidate(projectIdInput: string): Promise<boolean> {
    const projectId = assertProjectId(projectIdInput);
    const candidateId = this.candidateByProject.get(projectId);
    if (!candidateId) return false;
    const res = await this.cancelCandidate(projectId, candidateId);
    return res.cancelled;
  }

  private cancelActiveForProject(projectId: string, reason: ActiveJob['cancelReason'] = 'superseded'): void {
    const activeId = this.activeByProject.get(projectId);
    if (!activeId) return;
    const job = this.active.get(activeId);
    if (!job) return;
    job.cancelRequested = true;
    job.cancelReason = job.cancelReason ?? reason;
    if (job.timer) {
      clearTimeout(job.timer);
      job.timer = null;
    }
    killTree(job);
  }

  latest(projectIdInput: string): CompileLatestResponse {
    const projectId = assertProjectId(projectIdInput);
    const dataDir = this.deps.dataDir;
    const latest = readLatestResult(dataDir, projectId);
    const attempt = readLatestAttemptResult(dataDir, projectId);
    let currentFingerprint: string | undefined;
    try {
      currentFingerprint = computeProjectFingerprint(dataDir, projectId, { mainFile: latest?.mainFile ?? attempt?.mainFile ?? 'main.tex' });
    } catch {
      currentFingerprint = undefined;
    }
    const isFailure = (item: CompileResult | null): boolean => Boolean(item && item.status !== 'success' && item.status !== 'warning');
    let attemptOut: CompileResult | null = null;
    if (attempt) {
      if (!latest) {
        // A project that has never compiled successfully still exposes its last failure.
        attemptOut = attempt;
      } else if (attempt.jobId !== latest.jobId) {
        if (isFailure(attempt)) {
          attemptOut = {
            ...attempt,
            currentPdf: latest.pdf ?? latest.currentPdf ?? null,
            stale: true,
          };
        } else if (attempt.fingerprint !== latest.fingerprint) {
          attemptOut = attempt;
        }
      }
    }
    if (!latest) {
      return {
        available: false,
        ...(attemptOut ? { attempt: attemptOut, attemptFailed: isFailure(attemptOut) } : {}),
        ...(currentFingerprint ? { currentFingerprint } : {}),
      };
    }
    let stale = false;
    try {
      const current = currentFingerprint ?? computeProjectFingerprint(dataDir, projectId, { mainFile: latest.mainFile });
      stale = current !== latest.fingerprint;
    } catch {
      stale = true;
    }
    const pdf = latest.pdf ?? latest.currentPdf ?? null;
    const result: CompileResult = {
      ...latest,
      pdf,
      currentPdf: pdf,
      stale,
      cached: false,
      ok: true,
      status: latest.status === 'warning' ? 'warning' : 'success',
    };
    return {
      available: true,
      result,
      stale,
      attempt: attemptOut,
      attemptFailed: Boolean(attemptOut && isFailure(attemptOut)),
      ...(currentFingerprint ? { currentFingerprint } : {}),
    };
  }

  async cancel(projectIdInput: string, jobId: string): Promise<{ cancelled: boolean }> {
    const projectId = assertProjectId(projectIdInput);
    const job = this.active.get(jobId);
    if (!job || job.projectId !== projectId) return { cancelled: false };
    job.cancelRequested = true;
    job.cancelReason = 'cancel';
    if (job.timer) {
      clearTimeout(job.timer);
      job.timer = null;
    }
    killTree(job);
    return { cancelled: true };
  }

  async cancelAll(): Promise<void> {
    const waits: Array<Promise<unknown>> = [];
    for (const job of [...this.active.values(), ...this.candidateJobs.values()]) {
      job.cancelRequested = true;
      job.cancelReason = 'shutdown';
      if (job.timer) clearTimeout(job.timer);
      killTree(job);
      waits.push(job.done.catch(() => undefined));
    }
    await Promise.race([Promise.all(waits), new Promise((resolve) => setTimeout(resolve, 3000))]);
  }

  async clean(projectIdInput: string): Promise<CompileCacheCleanResult> {
    const projectId = assertProjectId(projectIdInput);
    const activeId = this.activeByProject.get(projectId);
    if (activeId) {
      const job = this.active.get(activeId);
      if (job) {
        job.cancelRequested = true;
        job.cancelReason = 'cancel';
        if (job.timer) clearTimeout(job.timer);
        killTree(job);
        await Promise.race([job.done.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 2500))]);
      }
    }
    const candidateId = this.candidateByProject.get(projectId);
    if (candidateId) {
      const candidateJob = this.candidateJobs.get(candidateId);
      if (candidateJob) {
        candidateJob.cancelRequested = true;
        candidateJob.cancelReason = 'cancel';
        if (candidateJob.timer) clearTimeout(candidateJob.timer);
        killTree(candidateJob);
        await Promise.race([candidateJob.done.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 2500))]);
      }
    }
    const removed = cleanBuilds(this.deps.dataDir, projectId);
    cleanCandidates(this.deps.dataDir, projectId);
    return { ok: true, removed };
  }

  private validateRequest(input: CompileRequest): {
    projectId: string;
    mainFile: string;
    engine: LatexEngine;
    bibSetting: BibliographySetting;
    timeoutMs: number;
    trusted: boolean;
    doSynctex: boolean;
  } {
    const projectId = assertProjectId(input.projectId);
    const validation = resolveProjectFilePath(this.deps.dataDir, projectId, input.mainFile);
    const mainFile = validation.rel;
    if (!/\.tex$/i.test(mainFile)) throw new ApiError(400, 'main-not-tex', 'Main entry file must be a .tex file.');
    if (!fs.existsSync(validation.abs)) throw new ApiError(404, 'main-not-found', 'Main entry file not found: ' + mainFile);
    if (!projectDirExists(this.deps.dataDir, projectId)) throw new ApiError(404, 'project-not-found', 'Project has no files on the local filesystem yet.');
    const engine = input.engine;
    if (engine !== 'pdflatex' && engine !== 'xelatex' && engine !== 'lualatex') throw new ApiError(400, 'invalid-engine', 'Unsupported LaTeX engine.');
    const capabilities = getToolCapabilities();
    if (!capabilities.engines.includes(engine)) {
      throw new ApiError(503, 'engine-unavailable', engineLabel(engine) + ' is not installed on this machine.');
    }
    const trusted = resolveEffectiveTrust(this.deps.dataDir, projectId, input.trust) === 'trusted';
    const requestedTimeout = Number(input.timeoutMs);
    let timeoutMs = Number.isFinite(requestedTimeout) ? requestedTimeout : SERVICE_LIMITS.defaultTimeoutMs;
    timeoutMs = Math.max(SERVICE_LIMITS.minTimeoutMs, Math.min(timeoutMs, SERVICE_LIMITS.maxTimeoutMs));
    if (!trusted) timeoutMs = Math.min(timeoutMs, 30_000);
    const doSynctex = input.synctex !== false && capabilities.canSynctex;
    const bibSetting: BibliographySetting = input.bibliography ?? 'auto';
    return { projectId, mainFile, engine, bibSetting, timeoutMs, trusted, doSynctex };
  }

  start(input: CompileRequest, emit: (event: CompileStreamEvent) => void): { jobId: string; done: Promise<CompileResult> } {
    const validated = this.validateRequest(input);
    const { projectId, mainFile, engine, bibSetting, timeoutMs, trusted, doSynctex } = validated;
    const dataDir = this.deps.dataDir;
    const sourceFingerprint = computeProjectFingerprint(dataDir, projectId, { mainFile });
    const effectiveBib = readEffectiveBibliography(dataDir, projectId);
    const cacheKey = makeCacheKey(sourceFingerprint, engine, doSynctex, bibSetting + '|' + effectiveBib);
    const existingId = this.activeByProject.get(projectId);

    // Cache hit: reuse the last successful build when sources + settings match.
    if (!input.force && !existingId) {
      const latest = readLatestResult(dataDir, projectId);
      if (latest && latest.pdf && latest.cacheKey === cacheKey && latest.fingerprint === sourceFingerprint) {
        if (this.active.size >= SERVICE_LIMITS.maxConcurrentJobs) {
          throw new ApiError(429, 'too-many-jobs', 'The local compiler is busy. Wait for the running build to finish.');
        }
        this.nextGeneration(projectId);
        try {
          resolveProjectFilePath(dataDir, projectId, mainFile);
        } catch {
          /* validated above */
        }
        const startedAt = nowIso();
        const jobId = latest.jobId;
        emit({
          type: 'job',
          jobId,
          projectId,
          engine,
          mainFile,
          startedAt,
          cached: true,
        });
        const cachedLog: CompileLogLine = {
          time: '00:00',
          level: 'info',
          text: 'EasyTex cache hit: source files, engine and SyncTeX options match the previous successful build (' + jobId + '). Use force rebuild to compile again.',
        };
        emit({ type: 'log', line: cachedLog });
        const cachedResult: CompileResult = {
          ...latest,
          ok: true,
          status: latest.status === 'warning' ? 'warning' : 'success',
          jobId,
          engine,
          mainFile,
          startedAt,
          finishedAt: nowIso(),
          durationMs: 0,
          cached: true,
          stale: false,
          pdf: latest.pdf,
          currentPdf: latest.pdf,
          fingerprint: sourceFingerprint,
          cacheKey,
          logs: [...latest.logs, cachedLog],
        };
        emit({ type: 'done', result: cachedResult });
        try {
          writeLatestAttemptResult(dataDir, projectId, cachedResult);
        } catch {
          /* best effort */
        }
        return { jobId, done: Promise.resolve(cachedResult) };
      }
    }

    if (this.runningCount() >= SERVICE_LIMITS.maxConcurrentJobs && !existingId) {
      throw new ApiError(429, 'too-many-jobs', 'The local compiler is busy (' + SERVICE_LIMITS.maxConcurrentJobs + ' concurrent jobs max). Wait for the running build to finish.');
    }
    if (existingId) this.cancelActiveForProject(projectId, 'superseded');
    const generation = this.nextGeneration(projectId);
    const jobId = this.newJobId();
    const startedAt = nowIso();
    const job: ActiveJob = {
      jobId,
      projectId,
      generation,
      startedAt,
      cancelRequested: false,
      timedOut: false,
      child: null,
      timer: null,
      done: Promise.resolve(null as unknown as CompileResult),
      fingerprint: sourceFingerprint,
      cacheKey,
      trusted,
      engine,
      mainFile,
    };
    this.active.set(jobId, job);
    this.activeByProject.set(projectId, jobId);
    emit({ type: 'job', jobId, projectId, engine, mainFile, startedAt, cached: false });

    const done = this.runJob(job, {
      projectId,
      mainFile,
      engine,
      bibSetting,
      effectiveBib,
      timeoutMs,
      trusted,
      doSynctex,
      sourceFingerprint,
      cacheKey,
      emit,
    })
      .catch((error) => this.buildUnexpectedFailure(job, error, emit))
      .finally(() => {
        if (job.timer) clearTimeout(job.timer);
        this.active.delete(jobId);
        if (this.activeByProject.get(projectId) === jobId) this.activeByProject.delete(projectId);
      });
    job.done = done;
    return { jobId, done };
  }

  private buildUnexpectedFailure(job: ActiveJob, error: unknown, emit: (event: CompileStreamEvent) => void): CompileResult {
    const message = error instanceof Error ? error.message : String(error);
    const log: CompileLogLine = { time: clock(Date.now() - Date.parse(job.startedAt)), level: 'error', text: 'Internal compiler error: ' + message };
    emit({ type: 'log', line: log });
    let currentPdf: CompileArtifact | null = null;
    if (!job.candidate) {
      try {
        const latest = readLatestResult(this.deps.dataDir, job.projectId);
        currentPdf = latest?.pdf ?? latest?.currentPdf ?? null;
      } catch {
        /* ignore */
      }
    }
    const result: CompileResult = {
      ok: false,
      status: 'error',
      jobId: job.jobId,
      projectId: job.projectId,
      engine: job.engine ?? 'pdflatex',
      mainFile: job.mainFile ?? 'main.tex',
      startedAt: job.startedAt,
      finishedAt: nowIso(),
      durationMs: Math.max(0, Date.now() - Date.parse(job.startedAt)),
      pages: 0,
      errors: 1,
      warnings: 0,
      exitCode: null,
      logs: [log],
      diagnostics: [
        {
          id: 'diag-1',
          severity: 'error',
          category: 'other',
          message,
          raw: message,
          reliable: false,
          source: 'latexmk',
        },
      ],
      pdf: null,
      currentPdf,
      stale: Boolean(currentPdf),
      cached: false,
      failedStep: 'unknown',
      message,
      ...(job.fingerprint ? { fingerprint: job.fingerprint } : {}),
      ...(job.cacheKey ? { cacheKey: job.cacheKey } : {}),
      ...(job.trusted !== undefined ? { trusted: job.trusted } : {}),
    };
    if (!job.candidate) {
      try {
        writeLatestAttemptResult(this.deps.dataDir, job.projectId, result);
      } catch {
        /* ignore */
      }
    }
    emit({ type: 'done', result });
    return result;
  }

  /**
   * Start a trial (candidate) compile over source patches. The candidate is
   * built in an isolated copy under .eastex/visual/candidates and never writes
   * project sources or latest.json. The caller (trial service) validates the
   * base fingerprint and wraps the result with mapping + layout validation.
   */
  startCandidate(
    input: {
      projectId: string;
      mainFile: string;
      engine: LatexEngine;
      bibliography?: BibliographySetting;
      timeoutMs?: number;
      trust?: 'trusted' | 'untrusted';
      patches: SourcePatch[];
      baseJobId: string;
      baseFingerprint: string;
      candidateFingerprint: string;
    },
    emit: (event: CompileStreamEvent) => void,
  ): { candidateId: string; done: Promise<CompileResult> } {
    const validated = this.validateRequest({
      projectId: input.projectId,
      mainFile: input.mainFile,
      engine: input.engine,
      bibliography: input.bibliography,
      synctex: true,
      trust: input.trust,
      timeoutMs: input.timeoutMs,
    });
    const { projectId, mainFile, engine, bibSetting, timeoutMs, trusted } = validated;
    if (this.hasActiveOfficial(projectId)) {
      throw new ApiError(409, 'official-compile-running', 'An official compile is running for this project. Wait for it to finish before starting a trial compile.');
    }
    const runningCandidate = this.candidateByProject.get(projectId);
    if (runningCandidate && this.candidateJobs.get(runningCandidate)) {
      throw new ApiError(409, 'trial-running', 'A trial compile is already running for this project. Cancel it or wait for it to finish.');
    }
    if (this.runningCount() >= SERVICE_LIMITS.maxConcurrentJobs) {
      throw new ApiError(429, 'too-many-jobs', 'The local compiler is busy (' + SERVICE_LIMITS.maxConcurrentJobs + ' concurrent jobs max). Wait for the running build to finish.');
    }
    const dataDir = this.deps.dataDir;
    const effectiveBib = readEffectiveBibliography(dataDir, projectId);
    // Mapping always needs SyncTeX; candidate builds force it on regardless of
    // the user's official compile preference.
    const doSynctex = getToolCapabilities().canSynctex;
    const cacheKey = makeCacheKey(input.candidateFingerprint, engine, doSynctex, bibSetting + '|' + effectiveBib);
    const candidateId = newCandidateId();
    const startedAt = nowIso();
    const candidateInfo = {
      candidateId,
      baseJobId: input.baseJobId,
      baseFingerprint: input.baseFingerprint,
      candidateFingerprint: input.candidateFingerprint,
      patches: input.patches,
    };
    const job: ActiveJob = {
      jobId: candidateId,
      projectId,
      generation: 0,
      startedAt,
      cancelRequested: false,
      timedOut: false,
      child: null,
      timer: null,
      done: Promise.resolve(null as unknown as CompileResult),
      fingerprint: input.candidateFingerprint,
      cacheKey,
      trusted,
      engine,
      mainFile,
      candidate: candidateInfo,
    };
    this.candidateJobs.set(candidateId, job);
    this.candidateByProject.set(projectId, candidateId);
    emit({ type: 'job', jobId: candidateId, projectId, engine, mainFile, startedAt, cached: false });
    const done = this.runJob(job, {
      projectId,
      mainFile,
      engine,
      bibSetting,
      effectiveBib,
      timeoutMs,
      trusted,
      doSynctex,
      sourceFingerprint: input.candidateFingerprint,
      cacheKey,
      candidate: candidateInfo,
      emit,
    })
      .catch((error) => this.buildUnexpectedFailure(job, error, emit))
      .finally(() => {
        if (job.timer) clearTimeout(job.timer);
        this.candidateJobs.delete(candidateId);
        if (this.candidateByProject.get(projectId) === candidateId) this.candidateByProject.delete(projectId);
      });
    job.done = done;
    return { candidateId, done };
  }

  private async runJob(
    job: ActiveJob,
    ctx: {
      projectId: string;
      mainFile: string;
      engine: LatexEngine;
      bibSetting: BibliographySetting;
      effectiveBib: 'bibtex' | 'biber' | 'none';
      timeoutMs: number;
      trusted: boolean;
      doSynctex: boolean;
      sourceFingerprint: string;
      cacheKey: string;
      emit: (event: CompileStreamEvent) => void;
      candidate?: {
        candidateId: string;
        baseJobId: string;
        baseFingerprint: string;
        candidateFingerprint: string;
        patches: SourcePatch[];
      };
    },
  ): Promise<CompileResult> {
    const { projectId, mainFile, engine, timeoutMs, trusted, doSynctex, emit } = ctx;
    const candidate = ctx.candidate;
    const isCandidate = Boolean(candidate);
    const effectiveJobId = candidate ? candidate.candidateId : job.jobId;
    const dataDir = this.deps.dataDir;
    const startedMs = Date.parse(job.startedAt);
    const logs: CompileLogLine[] = [];
    const outputLines: string[] = [];
    let emittedLogs = 0;
    const addLog = (level: CompileLogLine['level'], text: string): void => {
      const line: CompileLogLine = { time: clock(Date.now() - startedMs), level, text };
      logs.push(line);
      emittedLogs += 1;
      emit({ type: 'log', line });
    };

    if (isCandidate) {
      addLog('info', 'EasyTex trial build ' + effectiveJobId + ' — ' + engineLabel(engine) + ' · entry ' + mainFile + ' · isolated candidate copy (project sources untouched)');
    } else {
      addLog('info', 'EasyTex local LaTeX build ' + effectiveJobId + ' — ' + engineLabel(engine) + ' · entry ' + mainFile + ' · ' + (trusted ? 'trusted local project' : 'untrusted imported project (restricted mode)'));
    }
    addLog('info', 'Shell escape: disabled (forced) · Bibliography: ' + (ctx.effectiveBib === 'none' ? 'none detected' : ctx.effectiveBib + ' (auto-detected)') + ' · SyncTeX: ' + (doSynctex ? 'on' : 'off'));
    if (!trusted) addLog('warn', 'Restricted mode: imported project trust is unverified. shell_escape=f, openout_any=p and a 30s timeout cap are enforced. TeX is not OS-sandboxed — only compile projects you trust.');
    if (ctx.bibSetting !== 'auto' && ctx.bibSetting !== ctx.effectiveBib && ctx.effectiveBib !== 'none') {
      addLog('warn', 'Bibliography setting "' + ctx.bibSetting + '" differs from the source-detected tool "' + ctx.effectiveBib + '"; the source format is authoritative.');
    }

    const latestBefore = isCandidate ? null : readLatestResult(dataDir, projectId);
    const jobDir = isCandidate ? candidateDir(dataDir, projectId, candidate!.candidateId) : getJobDir(dataDir, projectId, job.jobId);
    const workRoot = path.join(jobDir, 'work');
    const mainDirPosix = path.posix.dirname(mainFile) === '.' ? '' : path.posix.dirname(mainFile);
    const compileDir = path.resolve(workRoot, ...(mainDirPosix ? mainDirPosix.split('/') : []));
    const entryName = path.posix.basename(mainFile);
    const jobname = pickJobName(entryName);
    const sourcePrefix = mainDirPosix;
    const baseMeta: JobMeta = {
      jobId: effectiveJobId,
      projectId,
      engine,
      mainFile,
      entryName,
      jobname,
      workRel: 'work',
      compileRel: path.relative(jobDir, compileDir).replace(/\\/g, '/') || '.',
      sourcePrefix,
      startedAt: job.startedAt,
      status: 'running',
      fingerprint: candidate ? candidate.candidateFingerprint : ctx.sourceFingerprint,
      cacheKey: ctx.cacheKey,
      trusted: ctx.trusted,
      kind: isCandidate ? 'candidate' : 'official',
      ...(candidate ? { baseJobId: candidate.baseJobId, baseFingerprint: candidate.baseFingerprint } : {}),
    };
    let meta = baseMeta;
    try {
      writeJobMeta(jobDir, meta);
    } catch {
      /* ignore */
    }

    let exitCode: number | null = null;
    let launchError: string | undefined;

    const logAbs = path.join(compileDir, jobname + '.log');
    const auxAbs = path.join(compileDir, jobname + '.aux');
    const projectFilesForLog = listProjectFiles(dataDir, projectId, false).map((file) => file.path);
    const recordLine = (line: string): void => {
      const clean = line.trim();
      if (!clean || isNoiseLine(clean)) return;
      outputLines.push(clean);
      addLog(logLevelFor(clean), clean);
    };
    const remainingMs = (): number => timeoutMs - (Date.now() - startedMs);
    const engineErrors = (): number =>
      parseLatexLog(readLogFileSafe(logAbs), { projectFiles: projectFilesForLog, workDir: compileDir, sourcePrefix, mainFile }).filter(
        (item) => item.severity === 'error',
      ).length;

    try {
      copyProjectToWorkDir(dataDir, projectId, workRoot);
      if (candidate) {
        // Apply candidate source patches ONLY to the isolated work copy. The
        // validation re-checks base ranges/fingerprint and the candidate
        // fingerprint before TeX runs.
        const validated = validateSourcePatches({
          dataDir,
          projectId,
          mainFile,
          baseFingerprint: candidate.baseFingerprint,
          patches: candidate.patches,
        });
        if (validated.newFingerprint !== candidate.candidateFingerprint) {
          throw new Error('Candidate source snapshot no longer matches the expected fingerprint.');
        }
        for (const file of validated.files) {
          const dest = path.resolve(workRoot, ...file.path.split('/'));
          if (!dest.startsWith(path.resolve(workRoot) + path.sep)) throw new Error('Candidate patch path escapes the work directory.');
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, file.afterContent, 'utf8');
        }
      }
      if (!fs.existsSync(path.join(compileDir, entryName))) throw new Error('Main entry missing after copying project files.');
      const useLatexmk = process.env.EASYTEX_USE_LATEXMK === '1' && getToolCapabilities().latexmk;
      if (useLatexmk) {
        // Optional advanced path: latexmk handles reruns/bibliography itself.
        const latexmk = resolveExecutable('latexmk');
        if (!latexmk) throw new Error('latexmk disappeared from PATH.');
        const args = [LATEXMK_FLAGS[engine], '-interaction=nonstopmode', '-file-line-error', '-no-shell-escape'];
        if (doSynctex) args.push('-synctex=1');
        args.push(entryName);
        addLog('info', '[EasyTex] latexmk — ' + engineLabel(engine) + ' ' + entryName + ' (EASYTEX_USE_LATEXMK=1)');
        const run = await this.runProcess(job, latexmk, args, compileDir, recordLine, timeoutMs);
        exitCode = run.code;
        launchError = run.error;
      } else {
        // Direct multi-pass orchestration: engine pass → BibTeX/Biber → rerun
        // passes as needed. Output streams live (latexmk buffers child output).
        const engineExe = resolveExecutable(engine);
        if (!engineExe) throw new Error(engineLabel(engine) + ' executable not found.');
        const engineArgs = ['-interaction=nonstopmode', '-file-line-error', '-no-shell-escape'];
        if (doSynctex) engineArgs.push('-synctex=1');
        engineArgs.push(entryName);

        const runEnginePass = async (label: string): Promise<number | null | undefined> => {
          if (job.timedOut || job.cancelRequested) return undefined;
          const budget = remainingMs();
          if (budget <= 500) {
            job.timedOut = true;
            return undefined;
          }
          addLog('info', '[EasyTex] ' + label + ' — ' + engineLabel(engine) + ' ' + entryName);
          const res = await this.runProcess(job, engineExe, engineArgs, compileDir, recordLine, budget);
          if (res.error) launchError = res.error;
          return res.code;
        };

        const first = await runEnginePass('Pass 1/3');
        if (first !== undefined) exitCode = first;
        if (!job.cancelRequested && !job.timedOut && !launchError && engineErrors() === 0) {
          const aux1 = readLogFileSafe(auxAbs);
          let usedBib = false;
          const runBib = async (kind: 'bibtex' | 'biber'): Promise<void> => {
            const exe = resolveExecutable(kind === 'bibtex' ? 'bibtex' : 'biber');
            if (!exe) {
              addLog('warn', '[EasyTex] ' + kind + ' executable not found; citations may stay unresolved.');
              return;
            }
            const budget = remainingMs();
            if (budget <= 500) {
              job.timedOut = true;
              return;
            }
            addLog('info', '[EasyTex] Bibliography — ' + kind + ' ' + jobname);
            const res = await this.runProcess(job, exe, [jobname], compileDir, recordLine, budget);
            usedBib = true;
            if (res.code !== 0 && res.code !== null) exitCode = res.code;
            if (res.error) launchError = res.error;
          };

          if (ctx.effectiveBib === 'bibtex' && /\\bibdata|\\citation/.test(aux1)) {
            await runBib('bibtex');
          } else if (ctx.effectiveBib === 'biber' && fs.existsSync(path.join(compileDir, jobname + '.bcf'))) {
            await runBib('biber');
          }

          if (!job.cancelRequested && !job.timedOut && !launchError && engineErrors() === 0) {
            const second = await runEnginePass('Pass 2/3');
            if (second !== undefined) exitCode = second;
            if (!job.cancelRequested && !job.timedOut && !launchError && engineErrors() === 0) {
              const log2 = readLogFileSafe(logAbs);
              const aux2 = readLogFileSafe(auxAbs);
              const auxChanged = aux2 !== aux1;
              const rerunHint = /Rerun to get|Label\(s\) may have changed|There were undefined references|There were undefined citations|Please rerun/i.test(log2);
              if (usedBib || auxChanged || rerunHint) {
                const third = await runEnginePass('Pass 3/3');
                if (third !== undefined) exitCode = third;
              }
            }
          }
        } else if (!launchError && !job.cancelRequested && !job.timedOut) {
          addLog('warn', '[EasyTex] TeX reported errors in pass 1; skipping bibliography and reruns.');
        }
      }
    } catch (error) {
      launchError = error instanceof Error ? error.message : String(error);
      addLog('error', 'Failed to launch compiler: ' + launchError);
    }


    let logText = readLogFileSafe(logAbs);
    if (!logText) logText = outputLines.join('\n');
    // Include BibTeX/Biber errors from process output that TeX does not copy into .log.
    const bibExtra = outputLines
      .filter((line) => /^(?:Warning--|I couldn't open (?:database|style) file|ERROR\s+-|error message|.*bibtex.*(?:error|warning)|.*biber.*(?:error|warn))/i.test(line))
      .join('\n');
    const diagnostics = parseLatexLog(logText + (bibExtra ? '\n' + bibExtra : ''), {
      projectFiles: projectFilesForLog,
      workDir: compileDir,
      sourcePrefix,
      mainFile,
    });

    const pdfAbs = path.join(compileDir, jobname + '.pdf');
    const pdfExists = isPdfFile(pdfAbs);
    const pdfSize = pdfExists ? fs.statSync(pdfAbs).size : 0;
    const pages = extractPages(logText);
    const synctexGz = path.join(compileDir, jobname + '.synctex.gz');
    const synctexPlain = path.join(compileDir, jobname + '.synctex');
    const synctexAbs = fs.existsSync(synctexGz) ? synctexGz : fs.existsSync(synctexPlain) ? synctexPlain : null;
    const hasSynctex = Boolean(synctexAbs);
    const unsafeRel = (abs: string): string => path.relative(jobDir, abs).replace(/\\/g, '/');

    // Always keep a raw log of streamed output for debugging / the log endpoint.
    try {
      fs.writeFileSync(path.join(jobDir, 'build.log'), outputLines.join('\n') + '\n', 'utf8');
    } catch {
      /* ignore */
    }

    let status: CompileStatus;
    const rawErrors = diagnostics.filter((d) => d.severity === 'error');
    const rawWarnings = diagnostics.filter((d) => d.severity === 'warning');
    if (launchError) {
      status = 'error';
      if (!diagnostics.some((d) => d.severity === 'error')) {
        diagnostics.unshift({
          id: 'diag-0',
          severity: 'error',
          category: 'other',
          message: launchError,
          raw: launchError,
          reliable: false,
          source: 'latexmk',
        });
      }
    } else if (job.timedOut) {
      status = 'timeout';
      diagnostics.unshift({
        id: 'diag-0',
        severity: 'error',
        category: 'other',
        message: 'Compile timed out after ' + Math.round(timeoutMs / 1000) + 's and was terminated.',
        raw: 'Timeout: ' + timeoutMs + 'ms',
        reliable: false,
        source: 'latexmk',
      });
    } else if (job.cancelRequested) {
      status = 'cancelled';
    } else if (pdfExists && rawErrors.length === 0) {
      status = rawWarnings.length > 0 || exitCode !== 0 ? 'warning' : 'success';
    } else {
      status = 'error';
      if (rawErrors.length === 0) {
        const lastOutput = [...outputLines].reverse().find((line) => line && !isNoiseLine(line)) ?? '';
        const message = exitCode !== null ? 'Compile failed (exit code ' + exitCode + ') without producing a valid PDF.' + (lastOutput ? ' Last output: ' + lastOutput : '') : 'Compile failed without producing a valid PDF.';
        diagnostics.unshift({
          id: 'diag-0',
          severity: 'error',
          category: 'syntax',
          message,
          raw: lastOutput || message,
          reliable: false,
          source: 'latexmk',
        });
      }
    }

    const errors = diagnostics.filter((d) => d.severity === 'error').length;
    const warnings = diagnostics.filter((d) => d.severity === 'warning').length;
    const finishedAt = nowIso();
    const durationMs = Math.max(0, Date.now() - startedMs);
    const ok = status === 'success' || status === 'warning';
    const staleOld = isCandidate ? null : (latestBefore?.pdf ?? latestBefore?.currentPdf ?? null);

    let pdfArtifact: CompileArtifact | null = null;
    if (ok && pdfExists) {
      meta = {
        ...baseMeta,
        finishedAt,
        status,
        pdfRel: unsafeRel(pdfAbs),
        logRel: fs.existsSync(logAbs) ? unsafeRel(logAbs) : 'build.log',
        synctexRel: synctexAbs ? unsafeRel(synctexAbs) : undefined,
      };
      writeJobMeta(jobDir, meta);
      pdfArtifact = buildArtifact(projectId, meta, Math.max(1, pages), pdfSize, hasSynctex, finishedAt, effectiveJobId);
      if (candidate) {
        const baseUrl = '/api/visual/candidates/' + encodeURIComponent(projectId) + '/' + encodeURIComponent(candidate.candidateId);
        pdfArtifact = {
          ...pdfArtifact,
          jobId: candidate.candidateId,
          pdfUrl: baseUrl + '/pdf',
          logUrl: baseUrl + '/log',
          ...(hasSynctex ? { synctexUrl: baseUrl + '/synctex' } : {}),
        };
      }
      addLog('success', 'Build finished in ' + (durationMs / 1000).toFixed(1) + 's — ' + Math.max(1, pages) + ' page(s), ' + warnings + ' warning(s) (real ' + engineLabel(engine) + ' output).');
      emit({ type: 'log', line: logs[logs.length - 1] });
    } else if (ok && !pdfExists) {
      status = 'error';
    }

    if (status === 'timeout') addLog('error', 'Compile timed out after ' + Math.round(timeoutMs / 1000) + 's; previous PDF kept if available.');
    else if (status === 'cancelled') addLog('warn', 'Compile cancelled by user; previous PDF kept if available.');
    else if (status === 'error') addLog('error', 'Build failed' + (exitCode !== null ? ' (exit code ' + exitCode + ')' : '') + '; previous PDF kept if available.');
    else if (status === 'warning') addLog('warn', 'Build completed with ' + warnings + ' warning(s) and exit code ' + exitCode + '.');

    const currentPdf = isCandidate ? null : ok && pdfArtifact ? pdfArtifact : staleOld;
    const result: CompileResult = {
      ok,
      status,
      jobId: effectiveJobId,
      projectId,
      engine,
      mainFile,
      startedAt: job.startedAt,
      finishedAt,
      durationMs,
      pages: ok ? Math.max(1, pages) : 0,
      errors,
      warnings,
      exitCode,
      logs: [...logs],
      diagnostics,
      pdf: pdfArtifact,
      currentPdf,
      stale: isCandidate ? false : ok ? false : Boolean(currentPdf),
      cached: false,
      bibliographyTool: ctx.effectiveBib,
      ...(status === 'error' ? { failedStep: launchError ? 'prepare' : 'latex' } : {}),
      ...(status === 'timeout' ? { message: 'Compile timed out after ' + Math.round(timeoutMs / 1000) + 's.' } : {}),
      ...(status === 'cancelled' ? { message: 'Compile cancelled.' } : {}),
      ...(status === 'error' ? { message: diagnostics.find((d) => d.severity === 'error')?.message ?? 'Compile failed.' } : {}),
      fingerprint: candidate ? candidate.candidateFingerprint : ctx.sourceFingerprint,
      cacheKey: ctx.cacheKey,
      trusted: ctx.trusted,
    };

    try {
      fs.writeFileSync(path.join(jobDir, 'build.json'), JSON.stringify(result, null, 2), 'utf8');
    } catch {
      /* ignore */
    }
    if (isCandidate) {
      // Candidate builds never touch latest.json / latest-attempt.json and are
      // never pruned together with official builds.
      try {
        pruneCandidates(dataDir, projectId, [candidate!.candidateId], 4);
      } catch {
        /* ignore */
      }
      emit({ type: 'done', result });
      return result;
    }
    // Latest success updates the official PDF; every finished attempt is also
    // recorded so failures/cancellations stay visible after reload. A failed
    // attempt never overwrites latest.json, so the previous official PDF and
    // its job directory remain protected from pruning.
    try {
      writeLatestAttemptResult(dataDir, projectId, result);
    } catch {
      /* ignore */
    }
    if (ok && pdfArtifact && job.generation === this.currentGeneration(projectId)) {
      writeLatestResult(dataDir, projectId, result);
    }
    const latestForPrune = readLatestResult(dataDir, projectId);
    const attemptForPrune = readLatestAttemptResult(dataDir, projectId);
    const protect = new Set<string>([
      latestForPrune?.jobId ?? '',
      latestForPrune?.pdf?.jobId ?? '',
      latestForPrune?.currentPdf?.jobId ?? '',
      attemptForPrune?.currentPdf?.jobId ?? '',
      job.jobId,
      ...this.activeByProject.values(),
    ]);
    pruneBuilds(dataDir, projectId, Array.from(protect), 6);
    emit({ type: 'done', result });
    return result;
  }

  private runProcess(
    job: ActiveJob,
    exe: string,
    args: string[],
    cwd: string,
    onLine: (line: string) => void,
    timeoutMs: number,
  ): Promise<{ code: number | null; error?: string }> {
    return new Promise((resolve) => {
      let settled = false;
      let stdoutBuf = '';
      let stderrBuf = '';
      const finish = (value: { code: number | null; error?: string }) => {
        if (settled) return;
        settled = true;
        if (job.timer) {
          clearTimeout(job.timer);
          job.timer = null;
        }
        resolve(value);
      };
      const flushLines = (chunk: string, which: 'stdout' | 'stderr'): void => {
        if (which === 'stdout') {
          stdoutBuf += chunk;
          const parts = stdoutBuf.split(/\r?\n/);
          stdoutBuf = parts.pop() ?? '';
          for (const part of parts) onLine(stripAnsi(part));
        } else {
          stderrBuf += chunk;
          const parts = stderrBuf.split(/\r?\n/);
          stderrBuf = parts.pop() ?? '';
          for (const part of parts) onLine(stripAnsi(part));
        }
      };
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(exe, args, {
          cwd,
          env: buildChildEnv(),
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: process.platform !== 'win32',
        });
      } catch (error) {
        finish({ code: null, error: error instanceof Error ? error.message : String(error) });
        return;
      }
      job.child = child;
      child.stdout?.on('data', (data: Buffer) => flushLines(String(data), 'stdout'));
      child.stderr?.on('data', (data: Buffer) => flushLines(String(data), 'stderr'));
      job.timer = setTimeout(() => {
        if (settled) return;
        job.timedOut = true;
        killTree(job);
      }, timeoutMs);
      child.on('error', (error) => {
        finish({ code: null, error: error.message || 'Failed to start ' + exe });
      });
      child.on('close', (code) => {
        if (stdoutBuf.trim()) onLine(stripAnsi(stdoutBuf));
        if (stderrBuf.trim()) onLine(stripAnsi(stderrBuf));
        job.child = null;
        finish({ code });
      });
    });
  }
}