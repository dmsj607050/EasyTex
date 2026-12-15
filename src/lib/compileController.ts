import type { CompileRequest, CompileResult, LatexDiagnostic, LatexEngine } from '@/types';
import { translate } from '@/i18n';
import { useAppStore } from '@/store/useAppStore';
import { useEditorStore } from '@/store/useEditorStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useToastStore } from '@/store/useToastStore';
import {
  cancelCompile,
  cleanCompileCache,
  compileStream,
  errorMessage,
  getLatestCompile,
  isServiceUnavailable,
} from '@/services/localServiceClient';
import { ensureProjectFilesReady, flushProjectFiles } from '@/lib/projectFiles';
import { ensureProjectTrustSynced } from '@/lib/projectTrust';
import { findMainDocument } from '@/lib/sourceInsert';
import { getProjectTrust } from '@/lib/projectFiles';

interface ActiveRun {
  runId: number;
  projectId: string;
  jobId: string | null;
  abort: AbortController | null;
}

let runCounter = 0;
let activeRun: ActiveRun | null = null;
const latestLoadTokens = new Map<string, number>();

function t(key: string, vars?: Record<string, string | number>, fallback?: string): string {
  const locale = useAppStore.getState().settings.locale;
  return translate(locale, key, vars, fallback);
}

function toast(kind: 'success' | 'info' | 'warning' | 'error', title: string, description?: string): void {
  useToastStore.getState().push({ kind, title, description });
}

export function getActiveCompileJobId(): string | null {
  return activeRun?.jobId ?? null;
}

export function isCompileActive(): boolean {
  return activeRun !== null;
}

/** Derive the compile request settings for a project from app settings + project metadata. */
export function buildCompileRequest(projectId: string, options?: { force?: boolean }): CompileRequest | null {
  const project = useProjectStore.getState().projects.find((item) => item.id === projectId);
  if (!project) return null;
  const docs = useProjectStore.getState().documents.filter((doc) => doc.projectId === projectId);
  const main = (project.mainFile ? docs.find((doc) => doc.path === project.mainFile) : undefined) ?? findMainDocument(projectId, docs);
  if (!main) return null;
  const latex = useAppStore.getState().settings.latex;
  const timeoutSec = Number.isFinite(latex.timeoutSec) ? latex.timeoutSec : 60;
  return {
    projectId,
    mainFile: main.path,
    engine: latex.engine as LatexEngine,
    bibliography: latex.bibliography ?? 'auto',
    synctex: latex.synctex !== false,
    trust: getProjectTrust(project),
    timeoutMs: Math.round(timeoutSec * 1000),
    force: Boolean(options?.force),
  };
}

function buildSyntheticDiagnostics(message: string): LatexDiagnostic[] {
  return [
    {
      id: 'diag-1',
      severity: 'error',
      category: 'other',
      message,
      raw: message,
      reliable: false,
      source: 'latexmk',
    },
  ];
}

export interface RunCompileOptions {
  force?: boolean;
  /** Show success/error toasts (manual compile); auto compiles stay quiet. */
  notify?: boolean;
}

/**
 * Run a real local LaTeX compile for a project and update the editor's compile
 * state. Logs stream over SSE; stale results from superseded runs are ignored
 * by comparing run ids. Returns the final result (or null when the compile
 * could not start / lost a newer race).
 */
export async function runLocalCompile(projectId: string, options: RunCompileOptions = {}): Promise<CompileResult | null> {
  const editorStore = useEditorStore.getState();
  if (editorStore.compile.status === 'compiling') return null;
  const notify = options.notify !== false;
  const requestBase = buildCompileRequest(projectId, { force: options.force });
  if (!requestBase) {
    if (notify) toast('error', t('latex.toast.noMainTitle', undefined, 'No main entry file'), t('latex.toast.noMainDesc', undefined, 'Open or create a .tex main file before compiling.'));
    return null;
  }
  const runId = ++runCounter;
  const abort = new AbortController();
  activeRun = { runId, projectId, jobId: null, abort };

  const before = useEditorStore.getState().compile;
  useEditorStore.getState().setCompile({
    status: 'compiling',
    logs: [],
    diagnostics: [],
    errors: 0,
    warnings: 0,
    durationMs: null,
    jobId: null,
    cached: false,
    exitCode: null,
    dockTab: 'log',
    message: null,
    startedAt: new Date().toISOString(),
    compileSource: 'local',
    cancelRequested: false,
    mainFile: requestBase.mainFile,
    pages: before.pdfJobId ? before.pdfPages || before.pages : before.pages,
    currentPage: before.currentPage || 1,
  });
  useAppStore.getState().setEditorUi({ compileOpen: true });

  try {
    await ensureProjectFilesReady();
    // Push the project's trust state to the server BEFORE compiling so the
    // server-authoritative trust check sees the confirmed state (an imported
    // project remains restricted until the user confirms). Best effort: a sync
    // failure must not block a compile attempt; the server will stay restrictive.
    try {
      await ensureProjectTrustSynced(projectId);
    } catch {
      /* server keeps its previous metadata */
    }
    // Flush pending document edits so the compiler reads the latest sources.
    const flushed = await flushProjectFiles(projectId, 'external');
    if (!flushed) {
      throw new Error('Failed to save project files before compiling.');
    }
    // Rebuild the request after flushing in case mainFile detection changed.
    const request = buildCompileRequest(projectId, { force: options.force }) ?? requestBase;
    const result = await compileStream(
      request,
      {
        onJob: (job) => {
          if (!activeRun || activeRun.runId !== runId) return;
          activeRun.jobId = job.jobId;
          useEditorStore.getState().setCompile({ jobId: job.jobId, cached: job.cached, startedAt: job.startedAt, mainFile: job.mainFile });
        },
        onLog: (line) => {
          if (!activeRun || activeRun.runId !== runId) return;
          useEditorStore.getState().appendCompileLog(line);
        },
      },
      { signal: abort.signal },
    );
    if (!activeRun || activeRun.runId !== runId) return null;

    const prev = useEditorStore.getState().compile;
    const pdfArtifact = result.ok ? result.pdf : null;
    const fallbackPdf = result.currentPdf ?? null;
    const pdfJobId = pdfArtifact?.jobId ?? fallbackPdf?.jobId ?? prev.pdfJobId;
    const pdfPages = pdfArtifact?.pages ?? (fallbackPdf ? fallbackPdf.pages : prev.pdfPages);
    const pdfCompiledAt = pdfArtifact?.compiledAt ?? fallbackPdf?.compiledAt ?? prev.pdfCompiledAt;
    const isFailure = result.status === 'error' || result.status === 'timeout';
    useEditorStore.getState().setCompile({
      status: result.status,
      logs: result.logs,
      diagnostics: result.diagnostics,
      errors: result.errors,
      warnings: result.warnings,
      lastCompiledAt: result.finishedAt,
      durationMs: result.durationMs,
      pages: pdfPages || result.pages || prev.pages,
      currentPage: prev.currentPage || 1,
      jobId: result.jobId,
      pdfJobId: pdfJobId ?? null,
      pdfPages,
      pdfCompiledAt: pdfCompiledAt ?? null,
      pdfEngine: result.engine,
      stale: result.stale,
      cached: result.cached,
      exitCode: result.exitCode,
      dockTab: isFailure && result.diagnostics.length > 0 ? 'problems' : 'log',
      mainFile: result.mainFile,
      message: result.message ?? null,
      compileSource: 'local',
      cancelRequested: false,
    });

    if (notify) {
      if (result.ok) {
        const title = result.status === 'warning' ? t('latex.toast.warningTitle', undefined, 'Compiled with warnings') : t('latex.toast.successTitle', undefined, 'Compiled successfully');
        const desc = t(
          'latex.toast.successDesc',
          { pages: result.pages, warnings: result.warnings, seconds: (result.durationMs / 1000).toFixed(1) },
          result.pages + ' page(s), ' + result.warnings + ' warning(s) · ' + (result.durationMs / 1000).toFixed(1) + 's',
        );
        toast(result.status === 'warning' ? 'warning' : 'success', title, desc + (result.cached ? ' · ' + t('latex.toast.cached', undefined, 'cache reused') : ''));
      } else if (result.status === 'cancelled') {
        toast('info', t('latex.toast.cancelledTitle', undefined, 'Compile cancelled'), t('latex.toast.cancelledDesc', undefined, 'The previous PDF was kept if available.'));
      } else if (result.status === 'timeout') {
        toast('error', t('latex.toast.timeoutTitle', undefined, 'Compile timed out'), result.message ?? '');
      } else {
        toast('error', t('latex.toast.errorTitle', undefined, 'Compile failed'), result.message ?? t('latex.toast.errorDesc', undefined, 'See Problems and Build Log for details.'));
      }
    }
    return result;
  } catch (error) {
    if (!activeRun || activeRun.runId !== runId) return null;
    if ((error as Error)?.name === 'AbortError') return null;
    const message = errorMessage(error);
    const unavailable = isServiceUnavailable(error);
    const prev = useEditorStore.getState().compile;
    const diag = buildSyntheticDiagnostics(message);
    useEditorStore.getState().setCompile({
      status: 'error',
      logs: [...prev.logs, { time: '00:00', level: 'error', text: message }],
      diagnostics: diag,
      errors: 1,
      warnings: 0,
      durationMs: null,
      lastCompiledAt: new Date().toISOString(),
      jobId: null,
      stale: Boolean(prev.pdfJobId),
      message,
      dockTab: 'problems',
      compileSource: 'local',
      cancelRequested: false,
    });
    if (notify) {
      toast(
        'error',
        unavailable ? t('latex.toast.serviceDownTitle', undefined, 'Local LaTeX service unavailable') : t('latex.toast.errorTitle', undefined, 'Compile failed'),
        unavailable
          ? t('latex.toast.serviceDownDesc', undefined, 'Start EasyTex with npm run dev or npm run preview so the loopback service is running. Demo compile remains available from the log panel.')
          : message,
      );
    }
    return null;
  } finally {
    if (activeRun && activeRun.runId === runId) activeRun = null;
  }
}

/** Request cancellation of the currently running local compile (if any). */
export async function cancelLocalCompile(): Promise<boolean> {
  const run = activeRun;
  if (!run) return false;
  useEditorStore.getState().setCompile({ cancelRequested: true });
  useEditorStore.getState().appendCompileLog({ time: '00:00', level: 'warn', text: 'Cancellation requested; stopping the TeX process tree…' });
  if (run.jobId) {
    try {
      const res = await cancelCompile(run.projectId, run.jobId);
      return res.cancelled;
    } catch {
      return false;
    }
  }
  try {
    run.abort?.abort();
  } catch {
    /* ignore */
  }
  return true;
}

/**
 * Restore the latest successful compile (PDF + diagnostics + logs) from the
 * local service, e.g. after reloading the page or switching projects.
 */
export async function loadLatestCompile(projectId: string): Promise<CompileResult | null> {
  if (activeRun?.projectId === projectId) return null;
  const token = (latestLoadTokens.get(projectId) ?? 0) + 1;
  latestLoadTokens.set(projectId, token);
  try {
    await ensureProjectFilesReady();
    if (useEditorStore.getState().compile.status === 'compiling') return null;
    await flushProjectFiles(projectId, 'external');
    const latest = await getLatestCompile(projectId);
    if (latestLoadTokens.get(projectId) !== token) return null;
    if (activeRun?.projectId === projectId || useEditorStore.getState().compile.status === 'compiling') return null;
    const attempt = latest.attempt ?? null;
    const attemptFailed = Boolean(latest.attemptFailed && attempt && (attempt.status === 'error' || attempt.status === 'cancelled' || attempt.status === 'timeout'));
    if (!latest.available || !latest.result) {
      if (attempt && attemptFailed) {
        // The project has never built successfully, but the last attempt failed:
        // show its diagnostics/logs instead of silently resetting to idle.
        const diagnostics = attempt.diagnostics ?? [];
        useEditorStore.getState().setCompile({
          status: attempt.status,
          logs: attempt.logs ?? [],
          diagnostics,
          errors: attempt.errors ?? 0,
          warnings: attempt.warnings ?? 0,
          lastCompiledAt: attempt.finishedAt,
          durationMs: attempt.durationMs,
          pages: 0,
          currentPage: 1,
          jobId: attempt.jobId,
          pdfJobId: null,
          pdfPages: 0,
          pdfCompiledAt: null,
          pdfEngine: attempt.engine,
          stale: true,
          cached: false,
          exitCode: attempt.exitCode,
          dockTab: diagnostics.some((d) => d.severity === 'error') ? 'problems' : 'log',
          mainFile: attempt.mainFile,
          message: attempt.message ?? null,
          compileSource: 'local',
          cancelRequested: false,
        });
        return attempt;
      }
      // No compiled PDF for this project: reset to a clean idle state so the
      // preview falls back to demo mode.
      useEditorStore.getState().resetCompile();
      return null;
    }
    const result = latest.result;
    const pdf = result.pdf ?? result.currentPdf ?? null;
    // When the most recent attempt failed, keep the official PDF but surface
    // that attempt's diagnostics/status and mark the PDF stale.
    const effective = attemptFailed && attempt ? attempt : result;
    const diagnostics = effective.diagnostics ?? [];
    useEditorStore.getState().setCompile({
      status: attemptFailed ? effective.status : result.status === 'warning' ? 'warning' : 'success',
      logs: effective.logs ?? [],
      diagnostics,
      errors: effective.errors ?? 0,
      warnings: effective.warnings ?? 0,
      lastCompiledAt: effective.finishedAt,
      durationMs: effective.durationMs,
      pages: pdf?.pages ?? result.pages ?? 2,
      currentPage: 1,
      jobId: effective.jobId,
      pdfJobId: pdf?.jobId ?? null,
      pdfPages: pdf?.pages ?? 0,
      pdfCompiledAt: pdf?.compiledAt ?? null,
      pdfEngine: result.engine,
      stale: attemptFailed ? true : Boolean(latest.stale ?? result.stale),
      cached: false,
      exitCode: effective.exitCode,
      dockTab: diagnostics.some((d) => d.severity === 'error') ? 'problems' : 'log',
      mainFile: result.mainFile,
      message: effective.message ?? null,
      compileSource: 'local',
      cancelRequested: false,
    });
    return result;
  } catch {
    // Service unavailable / project has no local files: keep demo mode.
    return null;
  }
}

/**
 * Recompute whether the currently previewed PDF matches the latest sources
 * (called after files are saved so the stale banner appears immediately).
 */
export async function refreshCompileStaleness(projectId: string): Promise<void> {
  const state = useEditorStore.getState().compile;
  if (state.status === 'compiling' || !state.pdfJobId) return;
  try {
    await flushProjectFiles(projectId, 'external');
    const latest = await getLatestCompile(projectId);
    const current = useEditorStore.getState().compile;
    if (current.status === 'compiling' || current.pdfJobId !== state.pdfJobId) return;
    if (!latest.available || !latest.result) {
      if (latest.attemptFailed && latest.attempt && latest.attempt.jobId !== current.jobId) {
        const attempt = latest.attempt;
        useEditorStore.getState().setCompile({
          status: attempt.status === 'error' || attempt.status === 'cancelled' || attempt.status === 'timeout' ? attempt.status : current.status,
          logs: attempt.logs ?? current.logs,
          diagnostics: attempt.diagnostics ?? current.diagnostics,
          errors: attempt.errors ?? 0,
          warnings: attempt.warnings ?? 0,
          jobId: attempt.jobId,
          stale: true,
          message: attempt.message ?? null,
          dockTab: (attempt.diagnostics ?? []).some((d) => d.severity === 'error') ? 'problems' : 'log',
        });
      } else {
        useEditorStore.getState().setCompile({ stale: true });
      }
      return;
    }
    const attempt = latest.attempt;
    const attemptFailed = Boolean(latest.attemptFailed && attempt && (attempt.status === 'error' || attempt.status === 'cancelled' || attempt.status === 'timeout'));
    if (latest.result.jobId !== state.pdfJobId) {
      // A newer official build exists (e.g. from another tab): keep it in sync
      // rather than showing an outdated artifact.
      const pdf = latest.result.pdf ?? latest.result.currentPdf ?? null;
      const effective = attemptFailed && attempt ? attempt : latest.result;
      const diagnostics = effective.diagnostics ?? latest.result.diagnostics ?? current.diagnostics;
      useEditorStore.getState().setCompile({
        status: attemptFailed ? effective.status : latest.result.status === 'warning' ? 'warning' : 'success',
        pdfJobId: pdf?.jobId ?? state.pdfJobId,
        pdfPages: pdf?.pages ?? state.pdfPages,
        pdfCompiledAt: pdf?.compiledAt ?? state.pdfCompiledAt,
        logs: effective.logs ?? current.logs,
        diagnostics,
        errors: effective.errors ?? 0,
        warnings: effective.warnings ?? 0,
        jobId: effective.jobId,
        stale: attemptFailed ? true : Boolean(latest.stale),
        lastCompiledAt: effective.finishedAt,
        durationMs: effective.durationMs,
        message: effective.message ?? null,
        dockTab: diagnostics.some((d) => d.severity === 'error') ? 'problems' : 'log',
      });
      return;
    }
    if (attemptFailed && attempt && attempt.jobId !== current.jobId) {
      const diagnostics = attempt.diagnostics ?? [];
      useEditorStore.getState().setCompile({
        status: attempt.status,
        logs: attempt.logs ?? current.logs,
        diagnostics,
        errors: attempt.errors ?? 0,
        warnings: attempt.warnings ?? 0,
        jobId: attempt.jobId,
        stale: true,
        lastCompiledAt: attempt.finishedAt,
        durationMs: attempt.durationMs,
        message: attempt.message ?? null,
        dockTab: diagnostics.some((d) => d.severity === 'error') ? 'problems' : 'log',
      });
      return;
    }
    useEditorStore.getState().setCompile({ stale: Boolean(latest.stale) });
  } catch {
    /* service unavailable: keep current state */
  }
}

/** Clean build cache + artifacts for a project (Settings / debug). */
export async function cleanProjectCompileCache(projectId: string): Promise<{ ok: boolean; removed: number }> {
  if (useEditorStore.getState().compile.status === 'compiling') {
    await cancelLocalCompile();
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  const res = await cleanCompileCache(projectId);
  useEditorStore.getState().resetCompile();
  return res;
}
