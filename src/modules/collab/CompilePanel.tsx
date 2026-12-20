import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Clock3,
  Download,
  FileText,
  History,
  Play,
  RefreshCw,
  ServerCog,
  XCircle,
} from 'lucide-react';
import type {
  CollabCompileJob,
  CollabCompileResultInput,
  CollabCompileSnapshot,
  CollabProjectDetail,
  CollabRole,
} from '@shared/collabContracts';
import { roleAtLeast } from '@shared/collabContracts';
import { Button } from '@/components/ui';
import type { CollabClient, CollabLocalCompileOutcome } from '@/services/collabClient';
import { CollabApiError, isCollabAbortError, runLocalCollabCompile } from '@/services/collabClient';
import { CollabEmpty, CollabInfoBanner, CollabSpinner } from './CollabUi';
import type { CollabEventEnvelope, CollabSelf } from './types';
import {
  collabErrorMessage,
  formatDateTime,
  formatDuration,
  isAbortError,
  sanitizeDownloadName,
  useCollabT,
} from './collabUtils';
import { useI18n } from '@/i18n';

interface CompilePanelProps {
  client: CollabClient;
  projectId: string;
  projectName: string;
  detail: CollabProjectDetail;
  self: CollabSelf | null;
  lastEvent: CollabEventEnvelope | null;
  activityTick: number;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  onRefreshDetail: () => Promise<void> | void;
}

const ENGINES = ['pdflatex', 'xelatex', 'lualatex'] as const;
type Engine = (typeof ENGINES)[number];
type LocalPhase = null | 'starting' | 'compiling' | 'uploading';
type LoadMode = 'initial' | 'refresh' | 'quiet';

function sortJobs(jobs: CollabCompileJob[]): CollabCompileJob[] {
  return [...jobs].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function upsertJob(prev: CollabCompileJob[] | null, job: CollabCompileJob): CollabCompileJob[] {
  return sortJobs([job, ...(prev ?? []).filter((j) => j.id !== job.id)]);
}

function compileStatusLabel(t: ReturnType<typeof useCollabT>, status: CollabCompileJob['status']): string {
  const key = 'collab.compile.status.' + status;
  return t(key, undefined, status);
}

function compileStatusStyle(status: CollabCompileJob['status']): string {
  switch (status) {
    case 'success':
      return 'border-ok/30 bg-ok-soft text-ok';
    case 'error':
      return 'border-danger/30 bg-danger-soft text-danger';
    case 'running':
      return 'border-info/30 bg-info-soft text-info';
    case 'cancelled':
    case 'timeout':
      return 'border-warn/30 bg-warn-soft text-warn';
    default:
      return 'border-line bg-surface-2 text-muted';
  }
}

/**
 * Shared compile: the server snapshots the project (creating a compile
 * version), then the initiator's local TeX runs through the local service.
 * The result (success or failure) is always PUT back; failures leave the
 * previous successful PDF intact.
 */
export function CompilePanel({
  client,
  projectId,
  projectName,
  detail,
  self,
  lastEvent,
  activityTick,
  onNotice,
  onError,
  onRefreshDetail,
}: CompilePanelProps) {
  const t = useCollabT();
  const { locale } = useI18n();
  const canEdit = roleAtLeast(detail.role, 'editor');

  const [jobs, setJobs] = useState<CollabCompileJob[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadSeq = useRef(0);
  const jobsRef = useRef<CollabCompileJob[] | null>(null);
  jobsRef.current = jobs;

  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);

  const [engine, setEngine] = useState<Engine>('pdflatex');
  const [mainFile, setMainFile] = useState('');
  const [localPhase, setLocalPhase] = useState<LocalPhase>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [cancelBusyId, setCancelBusyId] = useState<string | null>(null);
  const [refreshBusy, setRefreshBusy] = useState(false);

  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const pdfUrlRef = useRef<string | null>(null);
  const pdfSeq = useRef(0);

  const localControllerRef = useRef<AbortController | null>(null);
  const activeJobRef = useRef<string | null>(null);
  const handledEventSeq = useRef(0);
  const mountedRef = useRef(true);

  const texFiles = useMemo(
    () => detail.files.filter((f) => f.kind === 'text' && /\.tex$/i.test(f.path)).sort((a, b) => a.path.localeCompare(b.path)),
    [detail.files],
  );
  const hasRunning = Boolean(jobs?.some((j) => j.status === 'running'));

  useEffect(() => {
    if (mainFile && texFiles.some((f) => f.path === mainFile)) return;
    const preferred = detail.mainFilePath && texFiles.some((f) => f.path === detail.mainFilePath) ? detail.mainFilePath : texFiles[0]?.path ?? '';
    setMainFile(preferred);
  }, [mainFile, texFiles, detail.mainFilePath]);

  /* --------------------------------- load jobs --------------------------------- */
  const loadCompiles = useCallback(
    async (mode: LoadMode = 'refresh') => {
      const seq = ++loadSeq.current;
      if (mode === 'initial') setLoading(true);
      if (mode === 'refresh') setRefreshBusy(true);
      try {
        const list = sortJobs(await client.listCompiles(projectId));
        if (seq !== loadSeq.current) return;
        setJobs(list);
        setLoadError(null);
      } catch (err) {
        if (seq !== loadSeq.current) return;
        if (mode !== 'quiet') setLoadError(collabErrorMessage(t, err));
      } finally {
        if (seq === loadSeq.current) {
          if (mode === 'initial') setLoading(false);
          if (mode === 'refresh') setRefreshBusy(false);
        }
      }
    },
    [client, projectId, t],
  );

  useEffect(() => {
    void loadCompiles('initial');
  }, [loadCompiles]);

  const eventSeq = lastEvent?.seq ?? 0;
  useEffect(() => {
    if (eventSeq === 0 && activityTick === 0) return;
    void loadCompiles('quiet');
  }, [eventSeq, activityTick, loadCompiles]);

  // Choose a job whenever the list changes and the current selection is gone.
  useEffect(() => {
    if (!jobs) return;
    if (selectedJobId && jobs.some((j) => j.id === selectedJobId)) return;
    setSelectedJobId(jobs[0]?.id ?? null);
  }, [jobs, selectedJobId]);

  // Poll while something is running (WS is primary; polling covers missed events).
  useEffect(() => {
    if (!hasRunning) return;
    const timer = window.setInterval(() => {
      void loadCompiles('quiet');
    }, 4000);
    return () => window.clearInterval(timer);
  }, [hasRunning, loadCompiles]);

  // Apply WS compile updates immediately and abort a local compile cancelled elsewhere.
  useEffect(() => {
    if (!lastEvent) return;
    if (handledEventSeq.current === lastEvent.seq) return;
    handledEventSeq.current = lastEvent.seq;
    const ev = lastEvent.event;
    if (ev.type === 'compile-updated') {
      const existed = jobsRef.current?.some((j) => j.id === ev.job.id) ?? false;
      setJobs((prev) => upsertJob(prev, ev.job));
      if (!existed) setSelectedJobId(ev.job.id);
      if (activeJobRef.current === ev.job.id && ev.job.status !== 'running') {
        const controller = localControllerRef.current;
        if (controller && !controller.signal.aborted) controller.abort();
      }
    }
  }, [lastEvent]);

  /* --------------------------------- PDF loading --------------------------------- */
  const selectedJob = jobs?.find((j) => j.id === selectedJobId) ?? null;
  const latestSuccess = jobs?.find((j) => j.status === 'success' && j.pdfSha256) ?? null;
  const pdfJob = selectedJob && selectedJob.status === 'success' && selectedJob.pdfSha256 ? selectedJob : latestSuccess;
  const pdfJobId = pdfJob?.id ?? null;

  const storePdfUrl = useCallback((url: string | null) => {
    if (pdfUrlRef.current && pdfUrlRef.current !== url) {
      try {
        URL.revokeObjectURL(pdfUrlRef.current);
      } catch {
        /* ignore */
      }
    }
    pdfUrlRef.current = url;
    setPdfUrl(url);
  }, []);

  useEffect(() => {
    if (!pdfJobId) {
      pdfSeq.current += 1;
      storePdfUrl(null);
      setPdfError(null);
      setPdfLoading(false);
      return;
    }
    const seq = ++pdfSeq.current;
    let cancelled = false;
    storePdfUrl(null);
    setPdfError(null);
    setPdfLoading(true);
    client
      .fetchCompilePdf(projectId, pdfJobId)
      .then((blob) => {
        if (cancelled || seq !== pdfSeq.current) return;
        storePdfUrl(URL.createObjectURL(blob));
      })
      .catch((err) => {
        if (cancelled || seq !== pdfSeq.current) return;
        setPdfError(t('collab.compile.pdfError', { message: collabErrorMessage(t, err) }));
      })
      .finally(() => {
        if (!cancelled && seq === pdfSeq.current) setPdfLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client, projectId, pdfJobId, storePdfUrl, t]);

  // Revoke the blob URL and abort/cancel any in-flight local compile on unmount.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pdfUrlRef.current) {
        try {
          URL.revokeObjectURL(pdfUrlRef.current);
        } catch {
          /* ignore */
        }
        pdfUrlRef.current = null;
      }
      const controller = localControllerRef.current;
      if (controller && !controller.signal.aborted) controller.abort();
      const jobId = activeJobRef.current;
      if (jobId) {
        activeJobRef.current = null;
        void client.cancelCompile(projectId, jobId).catch(() => undefined);
      }
    };
  }, [client, projectId]);

  /* --------------------------------- start shared compile --------------------------------- */
  const startCompile = async () => {
    if (!canEdit || localPhase || hasRunning) return;
    if (!mainFile) {
      setActionError(t('collab.compile.needMain'));
      return;
    }
    setActionError(null);
    setLoadError(null);
    setLocalPhase('starting');
    const controller = new AbortController();
    localControllerRef.current = controller;
    let jobId: string | null = null;

    try {
      let started: { job: CollabCompileJob; snapshot: CollabCompileSnapshot };
      try {
        started = await client.startCompile(projectId, { engine, mainFile });
      } catch (err) {
        setActionError(t('collab.compile.startFailed', { message: collabErrorMessage(t, err) }));
        void loadCompiles('quiet');
        return;
      }
      if (controller.signal.aborted) return;
      jobId = started.job.id;
      activeJobRef.current = jobId;
      setJobs((prev) => upsertJob(prev, started.job));
      setSelectedJobId(jobId);
      setLocalPhase('compiling');

      let outcome: CollabLocalCompileOutcome | null = null;
      let localErrorText: string | null = null;
      try {
        outcome = await runLocalCollabCompile(started.snapshot, controller.signal);
      } catch (err) {
        if (isAbortError(err) || isCollabAbortError(err)) {
          // Cancelled locally: the server job is already cancelled by the cancel call / WS.
          return;
        }
        localErrorText = err instanceof Error ? err.message : String(err);
      }
      if (controller.signal.aborted) return;
      setLocalPhase('uploading');

      const result: CollabCompileResultInput = localErrorText
        ? { success: false, error: localErrorText, log: localErrorText, engine: started.snapshot.engine }
        : outcome && outcome.success && outcome.pdfBase64
          ? {
              success: true,
              log: outcome.log ?? '',
              pdfBase64: outcome.pdfBase64,
              durationMs: outcome.durationMs,
              exitCode: outcome.exitCode ?? null,
              engine: outcome.engine || started.snapshot.engine,
            }
          : {
              success: false,
              error: outcome?.error || t('collab.compile.failed'),
              log: outcome?.log ?? '',
              durationMs: outcome?.durationMs,
              exitCode: outcome?.exitCode ?? null,
              engine: outcome?.engine || started.snapshot.engine,
            };

      try {
        const updated = await client.submitCompileResult(projectId, jobId, result);
        setJobs((prev) => upsertJob(prev, updated));
        setSelectedJobId(updated.id);
        if (updated.status === 'success') onNotice(t('collab.compile.done'));
        else onNotice(t('collab.compile.failed'));
      } catch (err) {
        if (err instanceof CollabApiError && err.code === 'compile-not-running') {
          const details = err.details as { job?: CollabCompileJob } | undefined;
          if (details?.job) setJobs((prev) => upsertJob(prev, details.job as CollabCompileJob));
          setActionError(t('collab.compile.aborted'));
        } else {
          setActionError(t('collab.compile.submitFailed', { message: collabErrorMessage(t, err) }));
        }
        void loadCompiles('quiet');
      }
      void onRefreshDetail();
    } finally {
      if (activeJobRef.current === jobId) activeJobRef.current = null;
      if (localControllerRef.current === controller) localControllerRef.current = null;
      if (mountedRef.current) setLocalPhase(null);
    }
  };

  const cancelJob = async (job: CollabCompileJob) => {
    if (cancelBusyId) return;
    setCancelBusyId(job.id);
    setActionError(null);
    try {
      const updated = await client.cancelCompile(projectId, job.id);
      setJobs((prev) => upsertJob(prev, updated));
      if (activeJobRef.current === job.id) {
        const controller = localControllerRef.current;
        if (controller && !controller.signal.aborted) controller.abort();
      }
      onNotice(t('collab.compile.cancelled'));
    } catch (err) {
      setActionError(t('collab.compile.cancelFailed', { message: collabErrorMessage(t, err) }));
      void loadCompiles('quiet');
    } finally {
      setCancelBusyId(null);
    }
  };

  /* --------------------------------- derived UI --------------------------------- */
  const displayedError =
    actionError ||
    loadError ||
    (selectedJob && (selectedJob.status === 'error' || selectedJob.status === 'timeout' || selectedJob.status === 'cancelled') && selectedJob.error
      ? selectedJob.error
      : null);

  const phaseLabel =
    localPhase === 'starting'
      ? t('collab.compile.starting')
      : localPhase === 'compiling'
        ? t('collab.compile.runningLocal')
        : localPhase === 'uploading'
          ? t('collab.compile.uploading')
          : t('collab.compile.start');

  const pdfFilename = sanitizeDownloadName(projectName + '-v' + (pdfJob?.snapshotSeq ?? 0) + '.pdf', 'eastex.pdf');
  const selectedIsFailedWithFallback = Boolean(selectedJob && selectedJob.status !== 'success' && selectedJob.status !== 'running' && latestSuccess);
  const startDisabled = !canEdit || localPhase !== null || hasRunning || !mainFile;

  return (
    <div className="collab-scroll h-full min-h-0 px-3 py-3">
      <div className="flex items-center gap-1.5">
        <ServerCog className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
        <h3 className="text-[12.5px] font-semibold text-ink">{t('collab.compile.title')}</h3>
        <button
          type="button"
          onClick={() => void loadCompiles('refresh')}
          title={t('collab.compile.refresh')}
          aria-label={t('collab.compile.refresh')}
          className="ml-auto inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted hover:bg-surface-2 hover:text-ink"
        >
          <RefreshCw className={'h-3.5 w-3.5 ' + (refreshBusy ? 'animate-spin-slow' : '')} aria-hidden="true" />
        </button>
      </div>

      <div className="mt-2">
        <CollabInfoBanner>{t('collab.compile.intro')}</CollabInfoBanner>
      </div>

      <section className="mt-2.5 rounded-lg border border-line bg-surface p-2.5">
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-[10.5px] font-medium text-muted">{t('collab.compile.engine')}</span>
            <select
              data-testid="collab-compile-engine"
              className="collab-select h-7 w-full text-[11px]"
              value={engine}
              onChange={(e) => setEngine(e.target.value as Engine)}
              disabled={localPhase !== null}
            >
              <option value="pdflatex">pdfLaTeX (pdflatex)</option>
              <option value="xelatex">XeLaTeX (xelatex)</option>
              <option value="lualatex">LuaLaTeX (lualatex)</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[10.5px] font-medium text-muted">{t('collab.compile.mainFile')}</span>
            <select
              data-testid="collab-compile-mainfile"
              className="collab-select h-7 w-full font-mono text-[11px]"
              value={mainFile}
              onChange={(e) => setMainFile(e.target.value)}
              disabled={localPhase !== null || texFiles.length === 0}
            >
              {texFiles.length === 0 ? <option value="">—</option> : null}
              {texFiles.map((file) => (
                <option key={file.id} value={file.path}>
                  {file.path}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            icon={Play}
            loading={localPhase !== null}
            disabled={startDisabled && localPhase === null}
            onClick={() => void startCompile()}
            data-testid="collab-compile-button"
            title={!canEdit ? t('collab.compile.needEditor') : !mainFile ? t('collab.compile.needMain') : hasRunning ? t('collab.compile.onlyOne') : undefined}
          >
            {phaseLabel}
          </Button>
          {hasRunning ? (
            <span className="text-[10.5px] leading-snug text-warn">{t('collab.compile.onlyOne')}</span>
          ) : !canEdit ? (
            <span className="text-[10.5px] leading-snug text-faint">{t('collab.compile.needEditor')}</span>
          ) : !mainFile ? (
            <span className="text-[10.5px] leading-snug text-warn">{t('collab.compile.needMain')}</span>
          ) : null}
        </div>
        {displayedError ? (
          <div className="mt-2 flex items-start gap-1.5 rounded-md border border-danger/30 bg-danger-soft px-2 py-1.5 text-[11px] leading-snug text-danger" role="alert" data-testid="collab-compile-error">
            <XCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{displayedError}</span>
          </div>
        ) : null}
      </section>

      <section className="mt-3">
        <div className="mb-1.5 flex items-center gap-1.5">
          <History className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
          <h4 className="text-[12px] font-semibold text-ink">{t('collab.compile.listTitle')}</h4>
          {jobs ? <span className="rounded-full bg-surface-2 px-1.5 text-[10px] text-muted">{jobs.length}</span> : null}
        </div>

        {loading && jobs === null ? (
          <div className="flex justify-center py-6">
            <CollabSpinner label={t('collab.compile.loading')} />
          </div>
        ) : jobs !== null && jobs.length === 0 ? (
          <CollabEmpty icon={<ServerCog className="h-4 w-4" />} title={t('collab.compile.empty')} />
        ) : (
          <ul className="flex flex-col gap-1.5" data-testid="collab-compile-list">
            {(jobs ?? []).map((job) => {
              const active = job.id === selectedJobId;
              const initiator = job.initiator?.displayName || job.initiator?.username || '—';
              return (
                <li key={job.id}>
                  <div
                    data-testid="collab-compile-item"
                    data-job-id={job.id}
                    data-status={job.status}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedJobId(job.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedJobId(job.id);
                      }
                    }}
                    className={
                      'cursor-pointer rounded-lg border px-2.5 py-2 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ' +
                      (active ? 'border-accent-line bg-accent-softer' : 'border-line bg-surface hover:bg-surface-2')
                    }
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        data-testid="collab-compile-status"
                        data-status={job.status}
                        className={'inline-flex h-[19px] items-center rounded-full border px-1.5 text-[9.5px] font-semibold ' + compileStatusStyle(job.status)}
                      >
                        {job.status === 'running' ? <span className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-info collab-pulse" aria-hidden="true" /> : null}
                        {compileStatusLabel(t, job.status)}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[10.5px] font-medium text-ink-2" title={initiator + ' · ' + job.engine + ' · ' + job.mainFile}>
                        {initiator}
                      </span>
                      <span className="shrink-0 text-[9.5px] text-faint">{formatDateTime(job.createdAt, locale)}</span>
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-faint">
                      <span className="rounded-sm border border-line bg-surface-2 px-1 font-mono text-[9.5px] text-ink-2">{job.engine}</span>
                      <span className="font-mono">{t('collab.compile.snapshot', { seq: job.snapshotSeq })}</span>
                      <span>{t('collab.compile.docVersion', { version: job.baseDocVersion })}</span>
                      {job.durationMs !== null && job.durationMs !== undefined ? <span>{t('collab.compile.duration')} {formatDuration(job.durationMs)}</span> : null}
                      {job.exitCode !== null && job.exitCode !== undefined ? <span>exit {job.exitCode}</span> : null}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate font-mono text-[9.5px] text-faint" title={job.mainFile}>
                        <FileText className="mr-1 inline h-2.5 w-2.5" aria-hidden="true" />
                        {job.mainFile}
                      </span>
                      {job.stale ? (
                        <span
                          data-testid="collab-compile-stale"
                          title={t('collab.compile.staleHint')}
                          className="inline-flex h-[18px] shrink-0 items-center gap-1 rounded-full border border-warn/30 bg-warn-soft px-1.5 text-[9.5px] font-semibold text-warn"
                        >
                          <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
                          {t('collab.compile.stale')}
                        </span>
                      ) : null}
                      {canEdit && job.status === 'running' ? (
                        <button
                          type="button"
                          data-testid="collab-compile-cancel"
                          disabled={cancelBusyId === job.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            void cancelJob(job);
                          }}
                          className="inline-flex h-[22px] shrink-0 items-center rounded-sm border border-line bg-surface px-1.5 text-[9.5px] font-medium text-muted hover:border-warn/40 hover:bg-warn-soft hover:text-warn disabled:opacity-40"
                        >
                          {cancelBusyId === job.id ? t('collab.compile.cancelling') : t('collab.compile.cancel')}
                        </button>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {selectedJob ? (
        <section className="mt-3 rounded-lg border border-line bg-surface p-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <h4 className="text-[12px] font-semibold text-ink">{t('collab.compile.logTitle')}</h4>
            <span className="text-[10px] text-faint">
              {t('collab.compile.snapshot', { seq: selectedJob.snapshotSeq })} · {selectedJob.engine} · {selectedJob.mainFile}
            </span>
            {selectedJob.stale ? <span className="text-[10px] text-warn">· {t('collab.compile.stale')}</span> : null}
            <span className="flex-1" />
            <span className="text-[10px] text-faint">
              {selectedJob.durationMs !== null && selectedJob.durationMs !== undefined ? formatDuration(selectedJob.durationMs) : ''}
              {selectedJob.exitCode !== null && selectedJob.exitCode !== undefined ? ' · exit ' + selectedJob.exitCode : ''}
            </span>
          </div>
          {selectedJob.status === 'running' ? (
            <div className="mt-1.5 flex items-center gap-2 text-[10.5px] text-info">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-info collab-pulse" aria-hidden="true" />
              {t('collab.compile.status.running')}
            </div>
          ) : null}
          <pre
            data-testid="collab-compile-log"
            className="collab-scroll collab-mono mt-1.5 max-h-[220px] overflow-auto whitespace-pre-wrap break-words rounded-md border border-line bg-canvas/70 p-2 text-[10.5px] leading-relaxed text-ink-2"
          >
            {selectedJob.log && selectedJob.log.trim() ? selectedJob.log : t('collab.compile.noLog')}
          </pre>
        </section>
      ) : null}

      <section className="mt-3 rounded-lg border border-line bg-surface p-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <h4 className="text-[12px] font-semibold text-ink">{t('collab.compile.pdfTitle')}</h4>
          {pdfJob ? (
            <span className="text-[10px] text-faint">{t('collab.compile.pdfLatest', { seq: pdfJob.snapshotSeq })}</span>
          ) : null}
          <span className="flex-1" />
          {pdfUrl ? (
            <a
              data-testid="collab-compile-download"
              href={pdfUrl}
              download={pdfFilename}
              onClick={() => onNotice(t('collab.compile.downloaded'))}
              className="inline-flex h-6 items-center gap-1 rounded-sm border border-line-strong bg-surface px-2 text-[10.5px] font-medium text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
            >
              <Download className="h-3 w-3" aria-hidden="true" />
              {t('collab.compile.downloadPdf')}
            </a>
          ) : null}
        </div>

        {selectedIsFailedWithFallback && pdfJob ? (
          <div className="mt-1.5 rounded-md border border-warn/30 bg-warn-soft px-2 py-1.5 text-[10.5px] leading-relaxed text-warn">
            {t('collab.compile.pdfFailedKeep')}
          </div>
        ) : null}

        {pdfError ? (
          <div className="mt-1.5 text-[11px] leading-relaxed text-danger">{pdfError}</div>
        ) : null}

        {pdfLoading ? (
          <div className="flex justify-center py-6">
            <CollabSpinner label={t('collab.compile.pdfLoading')} />
          </div>
        ) : pdfUrl ? (
          <iframe
            data-testid="collab-compile-pdf"
            title={t('collab.compile.pdfTitle')}
            src={pdfUrl}
            className="mt-1.5 h-[360px] w-full rounded-md border border-line bg-white"
          />
        ) : !pdfError ? (
          <div className="mt-1.5 rounded-md border border-dashed border-line px-3 py-5 text-center text-[11px] leading-relaxed text-faint">
            {t('collab.compile.pdfNone')}
          </div>
        ) : null}
      </section>
    </div>
  );
}
