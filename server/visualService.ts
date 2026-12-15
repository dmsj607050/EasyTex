import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CompileArtifact,
  CompileLatestResponse,
  CompileRequest,
  CompileResult,
} from '../shared/contracts';
import type {
  ApplyPatchesRequest,
  ApplyPatchesResponse,
  DocumentObjectMap,
  LayoutIntent,
  LayoutValidationReport,
  SourcePatch,
  TableEditSummary,
  TrialRequest,
  TrialResult,
  TrialStreamEvent,
  UndoRedoResponse,
} from '../shared/visualContracts';
import { fileKindFromPath, isTextKind } from '../shared/fileTypes';
import { ApiError, assertProjectId, walkFiles } from './paths';
import { CompilerService } from './compiler';
import {
  buildArtifact,
  pruneBuilds,
  readLatestResult,
  writeJobMeta,
  writeLatestAttemptResult,
  writeLatestResult,
  type JobMeta,
} from './jobStore';
import { computeProjectFingerprint, listProjectFiles, readProjectTextFile } from './projectFiles';
import { resolveEffectiveTrust } from './projectMeta';
import {
  applySourcePatches,
  canUndoRedo,
  recordPromotedJob,
  redoSourceTransaction,
  undoSourceTransaction,
  validateSourcePatches,
} from './sourcePatches';
import {
  candidateDir,
  readCandidateMeta,
  removeCandidate,
  writeCandidateMeta,
} from './visualStore';
import { validateLayoutCandidateSafe } from './layoutValidation';
import { buildDocumentObjectMap, getOfficialObjectMap, StaleBuildError } from './objectMapping';
import { extractPdfGeometry } from './pdfGeometry';
import { validateIntentAgainstTemplate } from '../shared/layoutPatches';

function nowIso(): string {
  return new Date().toISOString();
}

function readJsonFile<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

function writeJsonAtomic(file: string, value: unknown): void {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

interface JobMetaLoose {
  jobId?: string;
  entryName?: string;
  jobname?: string;
  compileRel?: string;
  workRel?: string;
  pdfRel?: string;
  logRel?: string;
  synctexRel?: string;
  mainFile?: string;
  sourcePrefix?: string;
  engine?: string;
  kind?: string;
  [key: string]: unknown;
}

/* ----------------------------- official map helpers ----------------------------- */

async function loadOfficialMap(dataDir: string, projectId: string, jobId: string): Promise<DocumentObjectMap> {
  try {
    return await getOfficialObjectMap(dataDir, projectId, jobId);
  } catch (error) {
    if (error instanceof StaleBuildError) {
      const stale = error as StaleBuildError & { jobFingerprint?: string; currentFingerprint?: string };
      throw new ApiError(409, 'stale-build', stale.message || 'The PDF is stale: source files changed after this build. Recompile and try again.', {
        jobId,
        jobFingerprint: stale.jobFingerprint,
        currentFingerprint: stale.currentFingerprint,
      });
    }
    const message = error instanceof Error ? error.message : String(error);
    if (/synctex/i.test(message)) throw new ApiError(409, 'synctex-required', message);
    if (/not found|missing|no pdf/i.test(message)) throw new ApiError(404, 'map-unavailable', message);
    throw error;
  }
}

/** Baseline (official) map for the current source snapshot. */
export async function getVisualObjectMap(dataDir: string, projectIdInput: string, requestedJobId?: string): Promise<DocumentObjectMap> {
  const projectId = assertProjectId(projectIdInput);
  const latest = readLatestResult(dataDir, projectId);
  if (!latest) throw new ApiError(409, 'stale-build', 'No successful official build exists. Compile the manuscript first.');
  const jobId = requestedJobId || latest.jobId;
  if (jobId !== latest.jobId) {
    throw new ApiError(409, 'stale-build', 'Requested job is not the current official build. Reload the map.', { jobId, latestJobId: latest.jobId });
  }
  const current = computeProjectFingerprint(dataDir, projectId, { mainFile: latest.mainFile });
  if (current !== latest.fingerprint) {
    throw new ApiError(409, 'stale-build', 'The source files changed after this PDF was built. Recompile before editing layout.', {
      jobFingerprint: latest.fingerprint,
      currentFingerprint: current,
      jobId: latest.jobId,
    });
  }
  return loadOfficialMap(dataDir, projectId, jobId);
}

/* ============================== TRIAL PREPARATION ============================== */

export interface PreparedTrial {
  input: TrialRequest;
  projectId: string;
  mainFile: string;
  baselineResult: CompileResult;
  baselineMap: DocumentObjectMap;
  candidateFingerprint: string;
  patches: SourcePatch[];
  intent: LayoutIntent | null;
  tableEdit: TableEditSummary | null;
  engine: CompileRequest['engine'];
  bibliography: 'auto' | 'bibtex' | 'biber';
  effectiveBib: 'bibtex' | 'biber' | 'none';
  doSynctex: boolean;
  timeoutMs: number;
  trusted: boolean;
}

function clampTrialTimeout(requested: unknown, trusted: boolean): number {
  let timeout = Number(requested);
  if (!Number.isFinite(timeout)) timeout = 60_000;
  timeout = Math.max(5_000, Math.min(180_000, timeout));
  if (!trusted) timeout = Math.min(timeout, 30_000);
  return timeout;
}

function detectEffectiveBibliography(dataDir: string, projectId: string): 'bibtex' | 'biber' | 'none' {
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
    if (/\\bibliography\s*\{|\\addbibresource\s*\{|\\bibliographystyle\s*\{/.test(content)) hasBibtex = true;
    if (/\\addbibresource\s*\{|\\printbibliography|\\usepackage(?:\[[^\]]*\])?\{biblatex\}/.test(content)) hasBiber = true;
  }
  if (hasBiber) return 'biber';
  if (hasBibtex) return 'bibtex';
  return 'none';
}

export async function prepareTrial(dataDir: string, compiler: CompilerService, input: TrialRequest): Promise<PreparedTrial> {
  if (!input || typeof input !== 'object') throw new ApiError(400, 'invalid-trial', 'Trial request body is required.');
  const projectId = assertProjectId(input.projectId);
  if (!Array.isArray(input.patches) || input.patches.length === 0) {
    throw new ApiError(400, 'empty-patches', 'A trial needs at least one source patch.');
  }
  const latest = readLatestResult(dataDir, projectId);
  if (!latest) throw new ApiError(409, 'stale-base', 'No successful official build exists for this project. Compile the manuscript before using visual layout tools.');
  if (input.baseJobId && input.baseJobId !== latest.jobId) {
    throw new ApiError(409, 'stale-base', 'The baseline job is no longer the current official PDF. Reload the object map and try again.', {
      baseJobId: input.baseJobId,
      latestJobId: latest.jobId,
    });
  }
  const mainFile = latest.mainFile;
  const current = computeProjectFingerprint(dataDir, projectId, { mainFile });
  if (input.baseFingerprint && input.baseFingerprint !== current) {
    throw new ApiError(409, 'stale-base', 'The source files changed after the object map was loaded. Recompile and remap before a trial compile.', {
      baseFingerprint: input.baseFingerprint,
      currentFingerprint: current,
    });
  }
  if (latest.fingerprint !== current) {
    throw new ApiError(409, 'stale-base', 'The official PDF is stale relative to the current sources. Recompile before a trial compile.');
  }
  if (!latest.pdf?.hasSynctex) {
    throw new ApiError(409, 'synctex-required', 'Visual trial verification needs SyncTeX data. Enable SyncTeX in LaTeX settings and recompile.');
  }
  if (compiler.hasActiveOfficial(projectId)) {
    throw new ApiError(409, 'official-compile-running', 'An official compile is running for this project. Wait for it to finish before starting a trial compile.');
  }
  const validated = validateSourcePatches({ dataDir, projectId, mainFile, baseFingerprint: current, patches: input.patches });
  const baselineMap = await loadOfficialMap(dataDir, projectId, latest.jobId);
  const targetId = input.intent?.objectId ?? input.tableEdit?.tableObjectId;
  let normalizedTableEdit = input.tableEdit ?? null;
  // Accept table edit summaries addressed by label (e.g. "table:standard") as
  // well as the canonical POM object id ("tab:label:tab:standard"), and
  // normalize to the canonical id used by mapping + validation.
  if (input.tableEdit && targetId && !baselineMap.objects.some((obj) => obj.objectId === targetId)) {
    const byLabel = baselineMap.objects.find(
      (obj) => obj.type === 'table' && obj.label && (obj.label === input.tableEdit?.tableLabel || obj.label === input.tableEdit?.tableObjectId || 'table:' + obj.label.replace(/^tab:/, '') === input.tableEdit?.tableObjectId),
    );
    if (byLabel) normalizedTableEdit = { ...input.tableEdit, tableObjectId: byLabel.objectId };
  }
  const normalizedTargetId = input.intent?.objectId ?? normalizedTableEdit?.tableObjectId;
  if (normalizedTargetId && !baselineMap.objects.some((obj) => obj.objectId === normalizedTargetId)) {
    throw new ApiError(400, 'unknown-object', 'The target object is not part of the current paper object model: ' + normalizedTargetId);
  }
  // Template constraints are enforced server-side too (not only in the
  // browser): a non-compliant intent is rejected before any trial compile.
  if (input.intent && normalizedTargetId) {
    const pomObj = baselineMap.model?.objects?.find((obj) => obj.id === normalizedTargetId);
    if (pomObj) {
      const violations = validateIntentAgainstTemplate(input.intent, pomObj, baselineMap.template);
      if (violations.length) {
        throw new ApiError(400, 'template-violation', 'The requested layout change violates template constraints: ' + violations.join(' '), { violations });
      }
    }
  }
  if (normalizedTableEdit && !baselineMap.template.allowTableEdit) {
    throw new ApiError(400, 'template-violation', 'Template "' + baselineMap.template.name + '" does not allow table edits.', { violations: ['Table edits are not allowed by this template.'] });
  }
  const engineInput = input.engine;
  const engine: CompileRequest['engine'] = engineInput === 'pdflatex' || engineInput === 'xelatex' || engineInput === 'lualatex' ? engineInput : latest.engine;
  const bibliography: 'auto' | 'bibtex' | 'biber' = input.bibliography === 'bibtex' || input.bibliography === 'biber' ? input.bibliography : 'auto';
  const effectiveBib = detectEffectiveBibliography(dataDir, projectId);
  const trusted = resolveEffectiveTrust(dataDir, projectId, 'trusted') === 'trusted';
  const timeoutMs = clampTrialTimeout(input.timeoutMs, trusted);
  return {
    input,
    projectId,
    mainFile,
    baselineResult: latest,
    baselineMap,
    candidateFingerprint: validated.newFingerprint,
    patches: input.patches,
    intent: input.intent ?? null,
    tableEdit: normalizedTableEdit,
    engine,
    bibliography,
    effectiveBib,
    doSynctex: true,
    timeoutMs,
    trusted,
  };
}

/* ============================== TRIAL EXECUTION ============================== */

export interface StartedTrial {
  candidateId: string;
  done: Promise<CompileResult>;
}

/** Start the isolated candidate compile. May throw (409 busy) before SSE headers are sent. */
export function beginTrial(
  dataDir: string,
  compiler: CompilerService,
  prepared: PreparedTrial,
  emit: (event: TrialStreamEvent) => void,
): StartedTrial {
  const { projectId, mainFile, engine, bibliography, timeoutMs, trusted, patches, baselineMap } = prepared;
  void dataDir;
  const started = compiler.startCandidate(
    {
      projectId,
      mainFile,
      engine,
      bibliography,
      timeoutMs,
      trust: trusted ? 'trusted' : 'untrusted',
      patches,
      baseJobId: baselineMap.jobId,
      baseFingerprint: prepared.input.baseFingerprint,
      candidateFingerprint: prepared.candidateFingerprint,
    },
    (event) => {
      if (event.type === 'job') emit({ type: 'candidate', candidateId: event.jobId, projectId });
      else if (event.type === 'log') emit({ type: 'log', line: event.line });
    },
  );
  return started;
}

function candidateSourcesFromWorkRoot(workRoot: string): { path: string; content: string }[] {
  const files: { path: string; content: string }[] = [];
  for (const file of walkFiles(workRoot)) {
    if (!isTextKind(fileKindFromPath(file.rel))) continue;
    try {
      files.push({ path: file.rel, content: fs.readFileSync(file.abs, 'utf8') });
    } catch {
      /* ignore unreadable */
    }
  }
  return files;
}

function findPdfAbs(dir: string, meta: JobMetaLoose, compileDir: string, entryName: string): string | null {
  const candidates: string[] = [];
  if (meta.pdfRel) candidates.push(path.resolve(dir, ...meta.pdfRel.split('/')));
  const jobname = meta.jobname ?? entryName.replace(/\.tex$/i, '');
  candidates.push(path.join(compileDir, jobname + '.pdf'));
  for (const abs of candidates) {
    try {
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return abs;
    } catch {
      /* ignore */
    }
  }
  return null;
}

export async function finishTrial(
  dataDir: string,
  prepared: PreparedTrial,
  candidateId: string,
  compileResult: CompileResult,
): Promise<TrialResult> {
  const { projectId, mainFile, baselineMap, baselineResult } = prepared;
  const candDir = candidateDir(dataDir, projectId, candidateId);
  const jobMeta = readJsonFile<JobMetaLoose>(path.join(candDir, 'job.json')) ?? {};
  const workRoot = path.join(candDir, ...(jobMeta.workRel ?? 'work').split('/'));
  const compileDir = path.join(candDir, ...(jobMeta.compileRel ?? 'work').split('/'));
  const entryName = jobMeta.entryName ?? path.posix.basename(mainFile);
  const candidatePdfUrl = compileResult.pdf?.pdfUrl ?? null;
  const candidateLogUrl = compileResult.pdf?.logUrl;
  const compiledOk = (compileResult.status === 'success' || compileResult.status === 'warning') && Boolean(compileResult.pdf);
  const candidateFingerprint = compileResult.fingerprint ?? prepared.candidateFingerprint;
  let candidateMap: DocumentObjectMap | null = null;
  let candidatePdfText: string | undefined;
  let candidateTextItems: { str: string; fontName: string; page: number }[] | undefined;
  let mapError: string | undefined;

  if (compiledOk && candidatePdfUrl) {
    try {
      // POM must be parsed from the candidate work snapshot, not from project
      // files (the user may keep editing while the trial build runs).
      const sourceFiles = candidateSourcesFromWorkRoot(workRoot);
      candidateMap = await buildDocumentObjectMap({
        projectId,
        jobId: candidateId,
        jobDir: candDir,
        workRoot,
        compileDir,
        mainFile,
        fingerprint: candidateFingerprint,
        engine: prepared.engine,
        sourceFiles,
        dataDir,
        synctexPdfName: entryName.replace(/\.tex$/i, '') + '.pdf',
      });
      const pdfAbs = findPdfAbs(candDir, jobMeta, compileDir, entryName);
      if (pdfAbs) {
        try {
          const geom = await extractPdfGeometry(new Uint8Array(fs.readFileSync(pdfAbs)));
          candidatePdfText = geom.pages.map((page) => page.text).join('\n');
          candidateTextItems = geom.pages.flatMap((page) =>
            page.textItems.map((item) => ({ str: item.str, fontName: item.fontName, page: page.page })),
          );
        } catch {
          /* table text verification is best-effort */
        }
      }
      try {
        writeJsonAtomic(path.join(candDir, 'map.json'), candidateMap);
      } catch {
        /* ignore */
      }
    } catch (error) {
      mapError = error instanceof Error ? error.message : String(error);
    }
  }

  let validation: LayoutValidationReport;
  if (!compiledOk) {
    validation = validateLayoutCandidateSafe({
      projectId,
      baseJobId: baselineMap.jobId,
      baseFingerprint: prepared.input.baseFingerprint,
      candidateFingerprint,
      baselineMap,
      candidateMap: candidateMap ?? baselineMap,
      baselinePageCount: baselineMap.pageCount,
      candidatePageCount: 0,
      baselineDiagnostics: baselineResult.diagnostics ?? [],
      candidateDiagnostics: compileResult.diagnostics ?? [],
      candidateStatus: compileResult.status,
      intent: prepared.intent,
      tableEdit: prepared.tableEdit,
      generatedAt: nowIso(),
    });
  } else if (!candidateMap) {
    validation = validateLayoutCandidateSafe({
      projectId,
      baseJobId: baselineMap.jobId,
      baseFingerprint: prepared.input.baseFingerprint,
      candidateFingerprint,
      baselineMap,
      candidateMap: baselineMap,
      baselinePageCount: baselineMap.pageCount,
      candidatePageCount: compileResult.pages,
      baselineDiagnostics: baselineResult.diagnostics ?? [],
      candidateDiagnostics: compileResult.diagnostics ?? [],
      candidateStatus: compileResult.status,
      intent: prepared.intent,
      tableEdit: prepared.tableEdit,
      generatedAt: nowIso(),
    });
    validation = {
      ...validation,
      status: 'unverifiable',
      summary: '候选 PDF 已生成，但对象映射失败，无法可靠验证排版意图：' + (mapError ?? 'mapping error'),
      notes: [...validation.notes, mapError ?? 'mapping error'],
    };
  } else {
    validation = validateLayoutCandidateSafe({
      projectId,
      baseJobId: baselineMap.jobId,
      baseFingerprint: prepared.input.baseFingerprint,
      candidateFingerprint,
      baselineMap,
      candidateMap,
      baselinePageCount: baselineMap.pageCount,
      candidatePageCount: compileResult.pages || candidateMap.pageCount,
      baselineDiagnostics: baselineResult.diagnostics ?? [],
      candidateDiagnostics: compileResult.diagnostics ?? [],
      candidateStatus: compileResult.status,
      intent: prepared.intent,
      tableEdit: prepared.tableEdit,
      candidatePdfText,
      candidateTextItems,
      generatedAt: nowIso(),
    });
  }

  const trial: TrialResult = {
    ok: compiledOk,
    candidateId,
    projectId,
    status: compileResult.status,
    baseJobId: baselineMap.jobId,
    baseFingerprint: baselineMap.fingerprint,
    candidateFingerprint,
    patches: prepared.patches,
    intent: prepared.intent,
    tableEdit: prepared.tableEdit,
    logs: compileResult.logs ?? [],
    diagnostics: compileResult.diagnostics ?? [],
    errors: compileResult.errors ?? 0,
    warnings: compileResult.warnings ?? 0,
    exitCode: compileResult.exitCode ?? null,
    durationMs: compileResult.durationMs ?? 0,
    pages: compileResult.pages ?? 0,
    candidatePdfUrl,
    ...(candidateLogUrl ? { candidateLogUrl } : {}),
    candidateMap,
    validation,
    ...(compileResult.message ? { message: compileResult.message } : {}),
  };

  try {
    writeCandidateMeta(candDir, {
      candidateId,
      projectId,
      baseJobId: baselineMap.jobId,
      baseFingerprint: baselineMap.fingerprint,
      candidateFingerprint,
      mainFile,
      engine: prepared.engine,
      bibliography: prepared.bibliography,
      effectiveBib: prepared.effectiveBib,
      synctex: prepared.doSynctex,
      trusted: prepared.trusted,
      status: compileResult.status,
      ok: compiledOk,
      patches: prepared.patches,
      intent: prepared.intent,
      tableEdit: prepared.tableEdit,
      candidatePdfUrl,
      createdAt: nowIso(),
      finishedAt: nowIso(),
    });
  } catch {
    /* promotion is skipped when candidate.json is missing */
  }
  return trial;
}

/* ============================== APPLY / PROMOTION ============================== */

function makeCacheKeyFor(fingerprint: string, engine: string, synctex: boolean, bibliography: string, effectiveBib: string): string {
  return crypto.createHash('sha256').update([fingerprint, engine, synctex ? '1' : '0', bibliography + '|' + effectiveBib].join('|')).digest('hex');
}

/**
 * Promote a candidate build to the official latest build ONLY when the
 * candidate's source fingerprint exactly equals the final applied fingerprint.
 */
function promoteCandidate(
  dataDir: string,
  projectId: string,
  candidateId: string,
  expectedBaseFingerprint: string,
  newFingerprint: string,
  transactionId: string,
): { promoted: boolean; promotedJobId?: string } {
  const candDir = candidateDir(dataDir, projectId, candidateId);
  const meta = readCandidateMeta(candDir);
  if (!meta) return { promoted: false };
  const candidateFingerprint = String(meta.candidateFingerprint ?? '');
  const baseFingerprint = String(meta.baseFingerprint ?? '');
  const status = String(meta.status ?? '');
  const candidateOk = status === 'success' || status === 'warning';
  const candBuild = readJsonFile<CompileResult>(path.join(candDir, 'build.json'));
  const jobMeta = readJsonFile<JobMetaLoose>(path.join(candDir, 'job.json'));
  const compileDir = path.join(candDir, ...((jobMeta?.compileRel as string | undefined) ?? 'work').split('/'));
  const entryName = String(jobMeta?.entryName ?? 'main.tex');
  const oldPdfAbs = jobMeta ? findPdfAbs(candDir, jobMeta, compileDir, entryName) : null;
  if (!candidateOk || !candBuild || !candBuild.pdf || !oldPdfAbs || candidateFingerprint !== newFingerprint || baseFingerprint !== expectedBaseFingerprint) {
    return { promoted: false };
  }
  try {
    const buildsRoot = path.join(path.resolve(dataDir), 'builds', projectId);
    fs.mkdirSync(buildsRoot, { recursive: true });
    const counter = Math.floor(Math.random() * 1e9).toString(36);
    const newJobId = 'job-' + Date.now().toString(36) + '-p-' + counter;
    const newJobDir = path.join(buildsRoot, newJobId);
    if (fs.existsSync(newJobDir)) fs.rmSync(newJobDir, { recursive: true, force: true });
    // On Windows, renaming a directory can transiently fail with EPERM/EBUSY
    // (antivirus / a still-closing reader). Fall back to a recursive copy +
    // delete so candidate reuse does not silently degrade to a stale PDF.
    try {
      fs.renameSync(candDir, newJobDir);
    } catch (renameError) {
      const code = (renameError as NodeJS.ErrnoException)?.code;
      if (!['EPERM', 'EBUSY', 'EACCES', 'EXDEV', 'ENOTEMPTY'].includes(String(code))) throw renameError;
      fs.cpSync(candDir, newJobDir, { recursive: true, force: true });
      try {
        fs.rmSync(candDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
      } catch {
        /* leftover candidate dir is harmless; consider it removed for promotion */
      }
    }
    const relFromOld = path.relative(candDir, oldPdfAbs).replace(/\\/g, '/');
    const newPdfAbs = path.resolve(newJobDir, ...relFromOld.split('/'));
    const engine = String(meta.engine ?? 'xelatex');
    const doSynctex = Boolean(meta.synctex);
    const cacheKey = makeCacheKeyFor(newFingerprint, engine, doSynctex, String(meta.bibliography ?? 'auto'), String(meta.effectiveBib ?? 'none'));
    const metaNext: JobMeta & Record<string, unknown> = {
      ...(jobMeta as unknown as JobMeta),
      jobId: newJobId,
      projectId,
      kind: 'official',
      fingerprint: newFingerprint,
      cacheKey,
      trusted: Boolean(meta.trusted),
      promotedFromCandidate: candidateId,
      finishedAt: nowIso(),
      status: candBuild.status,
    };
    writeJobMeta(newJobDir, metaNext);
    const pdfSize = fs.existsSync(newPdfAbs) ? fs.statSync(newPdfAbs).size : candBuild.pdf.size;
    const artifact: CompileArtifact = buildArtifact(projectId, metaNext, candBuild.pages || 1, pdfSize, doSynctex, nowIso(), newJobId);
    const result: CompileResult = {
      ...candBuild,
      jobId: newJobId,
      pdf: artifact,
      currentPdf: artifact,
      stale: false,
      cached: false,
      fingerprint: newFingerprint,
      cacheKey,
      trusted: Boolean(meta.trusted),
      finishedAt: nowIso(),
    };
    fs.writeFileSync(path.join(newJobDir, 'build.json'), JSON.stringify(result, null, 2), 'utf8');
    try {
      const mapFile = path.join(newJobDir, 'map.json');
      if (fs.existsSync(mapFile)) {
        const map = JSON.parse(fs.readFileSync(mapFile, 'utf8')) as DocumentObjectMap;
        writeJsonAtomic(mapFile, { ...map, jobId: newJobId, fingerprint: newFingerprint });
      }
    } catch {
      /* mapping will be rebuilt lazily */
    }
    writeLatestResult(dataDir, projectId, result);
    writeLatestAttemptResult(dataDir, projectId, result);
    recordPromotedJob(dataDir, projectId, transactionId, newJobId);
    pruneBuilds(dataDir, projectId, [newJobId], 6);
    return { promoted: true, promotedJobId: newJobId };
  } catch (error) {
    console.warn('[EasyTex visual] candidate promotion failed:', error);
    return { promoted: false };
  }
}

export async function applyVisualPatches(
  dataDir: string,
  compiler: CompilerService,
  input: ApplyPatchesRequest,
): Promise<ApplyPatchesResponse> {
  const projectId = assertProjectId(input.projectId);
  if (!Array.isArray(input.patches) || input.patches.length === 0) throw new ApiError(400, 'empty-patches', 'At least one source patch is required.');
  if (compiler.hasActiveOfficial(projectId)) throw new ApiError(409, 'official-compile-running', 'Wait for the running official compile to finish before applying source changes.');
  if (compiler.activeCandidateId(projectId)) await compiler.cancelActiveCandidate(projectId);
  const latestBefore = readLatestResult(dataDir, projectId);
  const mainFile = latestBefore?.mainFile ?? 'main.tex';
  const applied = applySourcePatches({
    dataDir,
    projectId,
    mainFile,
    baseFingerprint: input.baseFingerprint,
    patches: input.patches,
    reason: input.reason ?? (input.intent ? input.intent.reason : input.tableEdit ? 'Smart Table source edit' : 'Visual layout edit'),
    objectId: input.objectId ?? input.intent?.objectId ?? input.tableEdit?.tableObjectId,
    candidateId: input.candidateId,
    intent: input.intent ?? null,
    tableEdit: input.tableEdit ?? null,
  });
  let promoted = false;
  let promotedJobId: string | undefined;
  if (input.candidateId) {
    const promo = promoteCandidate(dataDir, projectId, input.candidateId, applied.transaction.baseFingerprint, applied.fingerprint, applied.transactionId);
    promoted = promo.promoted;
    if (promo.promoted) promotedJobId = promo.promotedJobId;
    else removeCandidate(dataDir, projectId, input.candidateId);
  }
  const latest = compiler.latest(projectId);
  const stale = latest.available ? Boolean(latest.stale) : true;
  return {
    ok: true,
    transactionId: applied.transactionId,
    fingerprint: applied.fingerprint,
    files: applied.files,
    promoted,
    ...(promotedJobId ? { promotedJobId } : {}),
    latest,
    stale,
    message: promoted ? 'Source patches applied; the trial build matches the final source and was promoted to the official PDF.' : 'Source patches applied. The official PDF is stale until the project is recompiled.',
  };
}

export function undoVisualTransaction(dataDir: string, compiler: CompilerService, projectIdInput: string, mainFileHint?: string): UndoRedoResponse {
  const projectId = assertProjectId(projectIdInput);
  const latestBefore = readLatestResult(dataDir, projectId);
  const mainFile = mainFileHint || latestBefore?.mainFile || 'main.tex';
  const result = undoSourceTransaction(dataDir, projectId, mainFile);
  const latest = compiler.latest(projectId);
  const stale = latest.available ? Boolean(latest.stale) : true;
  return {
    ok: true,
    transactionId: result.transactionId,
    direction: 'undo',
    fingerprint: result.fingerprint,
    files: result.files,
    latest,
    stale,
    message: stale ? 'Undone. The official PDF no longer matches the source; recompile or redo to restore a matching build.' : 'Undone. The official PDF matches the restored source.',
  };
}

export function redoVisualTransaction(dataDir: string, compiler: CompilerService, projectIdInput: string, mainFileHint?: string): UndoRedoResponse {
  const projectId = assertProjectId(projectIdInput);
  const latestBefore = readLatestResult(dataDir, projectId);
  const mainFile = mainFileHint || latestBefore?.mainFile || 'main.tex';
  const result = redoSourceTransaction(dataDir, projectId, mainFile);
  const latest = compiler.latest(projectId);
  const stale = latest.available ? Boolean(latest.stale) : true;
  return {
    ok: true,
    transactionId: result.transactionId,
    direction: 'redo',
    fingerprint: result.fingerprint,
    files: result.files,
    latest,
    stale,
    message: stale ? 'Redone. Recompile to refresh the official PDF.' : 'Redone. The official PDF matches the source again.',
  };
}

export function visualHistoryState(dataDir: string, projectId: string): { undo: boolean; redo: boolean } {
  return canUndoRedo(dataDir, projectId);
}

/** Last-resort failed trial payload so the SSE client always receives a done event. */
export function failedTrialResult(prepared: PreparedTrial, candidateId: string, message: string): TrialResult {
  const validation = validateLayoutCandidateSafe({
    projectId: prepared.projectId,
    baseJobId: prepared.baselineMap.jobId,
    baseFingerprint: prepared.input.baseFingerprint,
    candidateFingerprint: prepared.candidateFingerprint,
    baselineMap: prepared.baselineMap,
    candidateMap: prepared.baselineMap,
    baselinePageCount: prepared.baselineMap.pageCount,
    candidatePageCount: 0,
    baselineDiagnostics: prepared.baselineResult.diagnostics ?? [],
    candidateDiagnostics: [],
    candidateStatus: 'error',
    intent: prepared.intent,
    tableEdit: prepared.tableEdit,
    generatedAt: nowIso(),
  });
  return {
    ok: false,
    candidateId,
    projectId: prepared.projectId,
    status: 'error',
    baseJobId: prepared.baselineMap.jobId,
    baseFingerprint: prepared.baselineMap.fingerprint,
    candidateFingerprint: prepared.candidateFingerprint,
    patches: prepared.patches,
    intent: prepared.intent,
    tableEdit: prepared.tableEdit,
    logs: [],
    diagnostics: [],
    errors: 1,
    warnings: 0,
    exitCode: null,
    durationMs: 0,
    pages: 0,
    candidatePdfUrl: null,
    candidateMap: null,
    validation: { ...validation, status: 'unverifiable', summary: '试编译编排出现内部错误：' + message, notes: [...validation.notes, message] },
    message,
  };
}

export { candidateDir };
