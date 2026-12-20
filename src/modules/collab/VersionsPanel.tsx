import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { diffLines } from 'diff';
import {
  ArrowRight,
  GitCompare,
  History,
  Plus,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react';
import type {
  CollabDiffFile,
  CollabProjectDetail,
  CollabVersionCompare,
  CollabVersionSummary,
} from '@shared/collabContracts';
import { roleAtLeast } from '@shared/collabContracts';
import { Button } from '@/components/ui';
import type { CollabClient } from '@/services/collabClient';
import { CollabConfirmDialog, CollabEmpty, CollabInfoBanner, CollabSpinner } from './CollabUi';
import type { CollabEventEnvelope, CollabSelf } from './types';
import { collabErrorMessage, formatDateTime, truncate, useCollabT } from './collabUtils';
import { useI18n } from '@/i18n';

interface VersionsPanelProps {
  client: CollabClient;
  projectId: string;
  detail: CollabProjectDetail;
  self: CollabSelf | null;
  lastEvent: CollabEventEnvelope | null;
  activityTick: number;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  onRefreshDetail: () => Promise<void> | void;
}

interface DiffLine {
  kind: 'added' | 'removed' | 'equal';
  text: string;
}

/** Line-level diff using the bundled diff library. */
export function buildDiffLines(oldText: string, newText: string): DiffLine[] {
  const parts = diffLines(oldText || '', newText || '');
  const out: DiffLine[] = [];
  for (const part of parts) {
    const lines = part.value.split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    const kind: DiffLine['kind'] = part.added ? 'added' : part.removed ? 'removed' : 'equal';
    for (const line of lines) out.push({ kind, text: line });
  }
  return out;
}

function statusLabel(t: ReturnType<typeof useCollabT>, status: CollabDiffFile['status']): string {
  switch (status) {
    case 'added':
      return t('collab.versions.diffAdded');
    case 'removed':
      return t('collab.versions.diffRemoved');
    case 'changed':
      return t('collab.versions.diffChanged');
    case 'binary-changed':
      return t('collab.versions.diffBinary');
    default:
      return t('collab.versions.diffSame');
  }
}

function statusStyle(status: CollabDiffFile['status']): string {
  switch (status) {
    case 'added':
      return 'border-ok/30 bg-ok-soft text-ok';
    case 'removed':
      return 'border-danger/30 bg-danger-soft text-danger';
    case 'changed':
      return 'border-warn/30 bg-warn-soft text-warn';
    case 'binary-changed':
      return 'border-info/30 bg-info-soft text-info';
    default:
      return 'border-line bg-surface-2 text-muted';
  }
}

function DiffFileBlock({ file }: { file: CollabDiffFile }) {
  const t = useCollabT();
  const lines = useMemo(() => {
    if (file.status === 'binary-changed') return [];
    return buildDiffLines(file.oldText ?? '', file.newText ?? '');
  }, [file]);
  const added = lines.filter((l) => l.kind === 'added').length;
  const removed = lines.filter((l) => l.kind === 'removed').length;

  return (
    <div className="overflow-hidden rounded-md border border-line bg-surface">
      <div className="flex flex-wrap items-center gap-1.5 border-b border-line bg-surface-2/70 px-2 py-1.5">
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] font-medium text-ink" title={file.path}>
          {file.path}
        </span>
        <span className={'rounded-full border px-1.5 text-[9.5px] font-semibold ' + statusStyle(file.status)}>{statusLabel(t, file.status)}</span>
        {file.status !== 'binary-changed' ? (
          <span className="text-[9.5px] text-faint">
            <span className="text-ok">+{added}</span> <span className="text-danger">−{removed}</span>
          </span>
        ) : null}
      </div>
      {file.status === 'binary-changed' ? (
        <div className="px-2.5 py-2 text-[11px] text-muted">{t('collab.versions.diffBinary')}</div>
      ) : lines.length === 0 ? (
        <div className="px-2.5 py-2 text-[11px] text-faint">{t('collab.versions.diffEmptyText')}</div>
      ) : (
        <div className="collab-scroll max-h-[280px] overflow-x-auto py-1">
          <pre className="collab-diff-code">
            {lines.map((line, index) => (
              <span key={index} className="collab-diff-line" data-kind={line.kind}>
                <span className="collab-diff-prefix" aria-hidden="true">
                  {line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '}
                </span>
                {line.text || ' '}
              </span>
            ))}
          </pre>
        </div>
      )}
    </div>
  );
}

export function VersionDiffView({ compare }: { compare: CollabVersionCompare }) {
  const t = useCollabT();
  const changed = compare.files.filter((file) => file.status !== 'same');
  const sameCount = compare.files.length - changed.length;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
        <span className="font-mono text-ink-2">#{compare.from.seq}</span>
        <ArrowRight className="h-3 w-3" aria-hidden="true" />
        <span className="font-mono text-ink-2">#{compare.to.seq}</span>
        <span>· {t('collab.versions.diffFilesCount', { count: changed.length })}</span>
        {sameCount > 0 ? <span>· {t('collab.versions.diffUnchanged', { count: sameCount })}</span> : null}
      </div>
      {changed.length === 0 ? (
        <div className="rounded-md border border-dashed border-line px-3 py-4 text-center text-[11.5px] text-muted">{t('collab.versions.diffNoChanges')}</div>
      ) : (
        changed.map((file) => <DiffFileBlock key={file.path} file={file} />)
      )}
    </div>
  );
}

function versionTitle(t: ReturnType<typeof useCollabT>, version: CollabVersionSummary): string {
  return version.name || t('collab.versions.kind.' + version.kind) || t('collab.versions.untitled');
}

export function VersionsPanel({
  client,
  projectId,
  detail,
  self,
  lastEvent,
  activityTick,
  onNotice,
  onError,
  onRefreshDetail,
}: VersionsPanelProps) {
  const t = useCollabT();
  const { locale } = useI18n();
  const canEdit = roleAtLeast(detail.role, 'editor');

  const [versions, setVersions] = useState<CollabVersionSummary[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadSeq = useRef(0);

  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [selectA, setSelectA] = useState<string | null>(null);
  const [selectB, setSelectB] = useState<string | null>(null);
  const [compare, setCompare] = useState<CollabVersionCompare | null>(null);
  const [comparing, setComparing] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);

  const [restoreTarget, setRestoreTarget] = useState<CollabVersionSummary | null>(null);
  const [restorePreview, setRestorePreview] = useState<CollabVersionCompare | null>(null);
  const [restorePreviewLoading, setRestorePreviewLoading] = useState(false);
  const [restorePreviewError, setRestorePreviewError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const restoreSeq = useRef(0);
  const selfRestoreIds = useRef<Set<string>>(new Set());
  const handledEventSeq = useRef(0);
  const versionsRef = useRef<CollabVersionSummary[] | null>(null);
  versionsRef.current = versions;
  const selfIdRef = useRef<string | null>(self?.id ?? null);
  selfIdRef.current = self?.id ?? null;

  const loadVersions = useCallback(
    async (mode: 'initial' | 'refresh' = 'refresh') => {
      const seq = ++loadSeq.current;
      if (mode === 'initial') setLoading(true);
      try {
        const list = await client.listVersions(projectId);
        if (seq !== loadSeq.current) return;
        setVersions(list);
        setLoadError(null);
      } catch (err) {
        if (seq !== loadSeq.current) return;
        setLoadError(collabErrorMessage(t, err));
        setVersions((prev) => prev ?? []);
      } finally {
        if (seq === loadSeq.current) setLoading(false);
      }
    },
    [client, projectId, t],
  );

  useEffect(() => {
    void loadVersions('initial');
  }, [loadVersions]);

  const eventSeq = lastEvent?.seq ?? 0;
  useEffect(() => {
    if (eventSeq === 0 && activityTick === 0) return;
    void loadVersions('refresh');
  }, [eventSeq, activityTick, loadVersions]);

  useEffect(() => {
    if (!lastEvent) return;
    if (handledEventSeq.current === lastEvent.seq) return;
    handledEventSeq.current = lastEvent.seq;
    const ev = lastEvent.event;
    if (ev.type === 'version-restored') {
      const bySelf = Boolean(selfIdRef.current && ev.by.id === selfIdRef.current);
      if (bySelf || selfRestoreIds.current.has(ev.versionId)) {
        selfRestoreIds.current.delete(ev.versionId);
        return;
      }
      const seq = versionsRef.current?.find((v) => v.id === ev.versionId)?.seq;
      const byName = ev.by.displayName || ev.by.username;
      onNotice(t('collab.versions.restoredOther', { name: byName, seq: seq !== undefined ? '#' + seq : '' }));
    }
  }, [lastEvent, onNotice, t]);

  // Keep A/B selections valid when the version list changes.
  useEffect(() => {
    if (!versions) return;
    setSelectA((prev) => (prev && versions.some((v) => v.id === prev) ? prev : null));
    setSelectB((prev) => (prev && versions.some((v) => v.id === prev) ? prev : null));
  }, [versions]);

  const refresh = () => void loadVersions('refresh');

  /* --------------------------------- create --------------------------------- */
  const createVersion = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setCreateError(t('collab.versions.nameRequired'));
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const version = await client.createVersion(projectId, trimmed, note.trim() || undefined);
      setVersions((prev) => {
        const list = prev ?? [];
        return list.some((v) => v.id === version.id) ? list : [version, ...list];
      });
      setName('');
      setNote('');
      onNotice(t('collab.versions.created', { name: trimmed }));
      await loadVersions('refresh');
    } catch (err) {
      setCreateError(collabErrorMessage(t, err));
    } finally {
      setCreating(false);
    }
  };

  /* --------------------------------- compare --------------------------------- */
  const pickA = (version: CollabVersionSummary) => {
    setSelectA((prev) => (prev === version.id ? null : version.id));
    if (selectB === version.id) setSelectB(null);
    setCompare(null);
    setCompareError(null);
  };
  const pickB = (version: CollabVersionSummary) => {
    setSelectB((prev) => (prev === version.id ? null : version.id));
    if (selectA === version.id) setSelectA(null);
    setCompare(null);
    setCompareError(null);
  };

  const runCompare = async () => {
    if (!selectA || !selectB) {
      setCompareError(t('collab.versions.needTwo'));
      return;
    }
    setComparing(true);
    setCompareError(null);
    try {
      const result = await client.compareVersions(projectId, selectA, selectB);
      setCompare(result);
    } catch (err) {
      setCompare(null);
      setCompareError(t('collab.versions.compareError', { message: collabErrorMessage(t, err) }));
    } finally {
      setComparing(false);
    }
  };

  /* --------------------------------- restore --------------------------------- */
  const openRestore = async (version: CollabVersionSummary) => {
    setRestoreTarget(version);
    setRestoreError(null);
    setRestorePreview(null);
    setRestorePreviewError(null);
    setRestorePreviewLoading(true);
    const seq = ++restoreSeq.current;
    const latest = versions?.[0] ?? null;
    try {
      if (!latest || latest.id === version.id) {
        setRestorePreview(null);
      } else {
        const diff = await client.compareVersions(projectId, latest.id, version.id);
        if (seq === restoreSeq.current) setRestorePreview(diff);
      }
    } catch (err) {
      if (seq === restoreSeq.current) setRestorePreviewError(t('collab.versions.compareError', { message: collabErrorMessage(t, err) }));
    } finally {
      if (seq === restoreSeq.current) setRestorePreviewLoading(false);
    }
  };

  const closeRestore = () => {
    if (restoring) return;
    restoreSeq.current += 1;
    setRestoreTarget(null);
    setRestorePreview(null);
    setRestorePreviewError(null);
    setRestoreError(null);
    setRestorePreviewLoading(false);
  };

  const confirmRestore = async () => {
    if (!restoreTarget) return;
    const target = restoreTarget;
    setRestoring(true);
    setRestoreError(null);
    selfRestoreIds.current.add(target.id);
    try {
      await client.restoreVersion(projectId, target.id);
      setRestoreTarget(null);
      setRestorePreview(null);
      setCompare(null);
      onNotice(t('collab.versions.restored', { seq: target.seq }));
      await loadVersions('refresh');
      await onRefreshDetail();
    } catch (err) {
      selfRestoreIds.current.delete(target.id);
      setRestoreError(t('collab.versions.restoreFailed', { message: collabErrorMessage(t, err) }));
    } finally {
      setRestoring(false);
    }
  };

  const selectAObj = versions?.find((v) => v.id === selectA) ?? null;
  const selectBObj = versions?.find((v) => v.id === selectB) ?? null;

  return (
    <div className="collab-scroll h-full min-h-0 px-3 py-3">
      <div className="flex items-center gap-1.5">
        <History className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
        <h3 className="text-[12.5px] font-semibold text-ink">{t('collab.versions.title')}</h3>
        <button
          type="button"
          onClick={refresh}
          title={t('collab.versions.refresh')}
          aria-label={t('collab.versions.refresh')}
          className="ml-auto inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted hover:bg-surface-2 hover:text-ink"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <div className="mt-2">
        <CollabInfoBanner>{t('collab.versions.autoNote')}</CollabInfoBanner>
      </div>

      {canEdit ? (
        <section className="mt-2.5 rounded-lg border border-line bg-surface p-2.5">
          <div className="mb-1.5 flex items-center gap-1.5">
            <Plus className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <h4 className="text-[12px] font-semibold text-ink">{t('collab.versions.createTitle')}</h4>
          </div>
          <input
            data-testid="collab-version-name"
            className="collab-input"
            value={name}
            maxLength={80}
            placeholder={t('collab.versions.namePlaceholder')}
            onChange={(e) => {
              setName(e.target.value);
              if (createError) setCreateError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !creating) void createVersion();
            }}
          />
          <input
            data-testid="collab-version-note"
            className="collab-input mt-1.5"
            value={note}
            maxLength={400}
            placeholder={t('collab.versions.notePlaceholder')}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="mt-2 flex items-center gap-2">
            <Button variant="primary" size="sm" icon={Plus} loading={creating} onClick={() => void createVersion()} data-testid="collab-version-create">
              {creating ? t('collab.versions.creating') : t('collab.versions.create')}
            </Button>
            {createError ? <span className="min-w-0 flex-1 text-[10.5px] leading-snug text-danger">{createError}</span> : null}
          </div>
        </section>
      ) : null}

      {loadError ? (
        <div className="mt-2 rounded-md border border-danger/30 bg-danger-soft px-2.5 py-2 text-[11px] leading-snug text-danger" data-testid="collab-versions-error">
          {loadError}
        </div>
      ) : null}

      {/* compare controls */}
      <section className="mt-3 rounded-lg border border-line bg-surface p-2.5">
        <div className="flex items-center gap-1.5">
          <GitCompare className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
          <h4 className="text-[12px] font-semibold text-ink">{t('collab.versions.compare')}</h4>
          <span className="ml-auto text-[10px] text-faint">{t('collab.versions.selectHint')}</span>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <span className="inline-flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-line bg-surface-2 px-2 py-1 text-[10.5px] text-muted">
            <span className="inline-flex h-4 w-4 items-center justify-center rounded-sm bg-accent-soft text-[9px] font-bold text-accent">A</span>
            <span className="truncate">{selectAObj ? '#' + selectAObj.seq + ' ' + versionTitle(t, selectAObj) : '—'}</span>
          </span>
          <ArrowRight className="h-3 w-3 shrink-0 text-faint" aria-hidden="true" />
          <span className="inline-flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-line bg-surface-2 px-2 py-1 text-[10.5px] text-muted">
            <span className="inline-flex h-4 w-4 items-center justify-center rounded-sm bg-accent-soft text-[9px] font-bold text-accent">B</span>
            <span className="truncate">{selectBObj ? '#' + selectBObj.seq + ' ' + versionTitle(t, selectBObj) : '—'}</span>
          </span>
        </div>
        <div className="mt-2 flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            icon={GitCompare}
            loading={comparing}
            disabled={!selectA || !selectB}
            onClick={() => void runCompare()}
            data-testid="collab-version-compare"
          >
            {comparing ? t('collab.versions.comparing') : t('collab.versions.compare')}
          </Button>
          {compare ? (
            <button
              type="button"
              onClick={() => setCompare(null)}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[10.5px] text-muted hover:bg-surface-2 hover:text-ink"
            >
              <X className="h-3 w-3" aria-hidden="true" />
              {t('collab.versions.closeDiff')}
            </button>
          ) : null}
          {compareError ? <span className="min-w-0 flex-1 text-[10.5px] leading-snug text-danger">{compareError}</span> : null}
        </div>
        {compare ? (
          <div className="mt-2.5 border-t border-line pt-2.5" data-testid="collab-diff-panel" data-from={compare.from.id} data-to={compare.to.id}>
            <div className="mb-1.5 text-[11px] font-semibold text-ink">
              {t('collab.versions.diffTitle', {
                from: '#' + compare.from.seq + ' ' + versionTitle(t, compare.from),
                to: '#' + compare.to.seq + ' ' + versionTitle(t, compare.to),
              })}
            </div>
            <VersionDiffView compare={compare} />
          </div>
        ) : null}
      </section>

      {/* version list */}
      {loading && versions === null ? (
        <div className="flex justify-center py-8">
          <CollabSpinner label={t('collab.versions.loading')} />
        </div>
      ) : versions !== null && versions.length === 0 ? (
        <CollabEmpty icon={<History className="h-4 w-4" />} title={t('collab.versions.empty')} />
      ) : (
        <ul className="mt-2.5 flex flex-col gap-1.5" data-testid="collab-version-list">
          {(versions ?? []).map((version) => {
            const isA = version.id === selectA;
            const isB = version.id === selectB;
            const title = versionTitle(t, version);
            return (
              <li
                key={version.id}
                data-testid="collab-version-item"
                data-version-id={version.id}
                data-seq={version.seq}
                className={
                  'rounded-lg border bg-surface px-2.5 py-2 ' +
                  (isA ? 'border-accent/60 bg-accent-softer' : isB ? 'border-info/50 bg-info-soft/30' : 'border-line')
                }
              >
                <div className="flex items-start gap-1.5">
                  <span className="shrink-0 rounded-md border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ink-2">
                    #{version.seq}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="min-w-0 truncate text-[12px] font-semibold text-ink">{title}</span>
                      <span className="rounded-full border border-line bg-surface-2 px-1.5 text-[9.5px] font-medium text-muted">
                        {t('collab.versions.kind.' + version.kind)}
                      </span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-faint">
                      <span>{version.createdBy?.displayName || version.createdBy?.username || '—'}</span>
                      <span>{formatDateTime(version.createdAt, locale)}</span>
                      <span>{t('collab.versions.fileCount', { count: version.fileCount })}</span>
                    </div>
                    {version.note ? <div className="mt-1 whitespace-pre-wrap break-words text-[10.5px] leading-snug text-muted">{truncate(version.note, 300)}</div> : null}
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[9.5px] text-faint" title={version.hash}>
                        {t('collab.versions.hash', { hash: version.hash.slice(0, 10) })}
                      </span>
                      <span className="flex-1" />
                      <button
                        type="button"
                        data-testid="collab-version-select-a"
                        aria-pressed={isA}
                        data-selected={isA}
                        title={t('collab.versions.selectA')}
                        aria-label={t('collab.versions.selectA') + ': #' + version.seq}
                        onClick={() => pickA(version)}
                        className={
                          'inline-flex h-5 min-w-[22px] items-center justify-center rounded-sm border px-1 text-[10px] font-bold transition-colors ' +
                          (isA ? 'border-accent bg-accent text-accent-ink' : 'border-line bg-surface text-muted hover:border-accent-line hover:text-accent')
                        }
                      >
                        A
                      </button>
                      <button
                        type="button"
                        data-testid="collab-version-select-b"
                        aria-pressed={isB}
                        data-selected={isB}
                        title={t('collab.versions.selectB')}
                        aria-label={t('collab.versions.selectB') + ': #' + version.seq}
                        onClick={() => pickB(version)}
                        className={
                          'inline-flex h-5 min-w-[22px] items-center justify-center rounded-sm border px-1 text-[10px] font-bold transition-colors ' +
                          (isB ? 'border-info bg-info text-accent-ink' : 'border-line bg-surface text-muted hover:border-info/50 hover:text-info')
                        }
                      >
                        B
                      </button>
                      {canEdit ? (
                        <button
                          type="button"
                          data-testid="collab-version-restore"
                          onClick={() => void openRestore(version)}
                          title={t('collab.versions.restore')}
                          className="inline-flex h-5 items-center gap-1 rounded-sm border border-line bg-surface px-1.5 text-[9.5px] font-medium text-muted transition-colors hover:border-warn/50 hover:bg-warn-soft hover:text-warn"
                        >
                          <RotateCcw className="h-2.5 w-2.5" aria-hidden="true" />
                          {t('collab.versions.restore')}
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <CollabConfirmDialog
        open={Boolean(restoreTarget)}
        onClose={closeRestore}
        title={
          restoreTarget
            ? t('collab.versions.restoreTitle', { seq: restoreTarget.seq })
            : t('collab.versions.restore')
        }
        description={
          restoreTarget
            ? t('collab.versions.restoreDesc', { name: versionTitle(t, restoreTarget), seq: restoreTarget.seq })
            : undefined
        }
        confirmLabel={restoring ? t('collab.versions.restoring') : t('collab.versions.restoreConfirm')}
        cancelLabel={t('collab.cancel')}
        busy={restoring}
        confirmDisabled={restorePreviewLoading}
        confirmTestId="collab-confirm-restore"
        onConfirm={() => void confirmRestore()}
        size="xl"
      >
        {restorePreviewLoading ? (
          <div className="flex justify-center py-6">
            <CollabSpinner label={t('collab.versions.restoreComputing')} />
          </div>
        ) : restorePreviewError ? (
          <div className="rounded-md border border-warn/30 bg-warn-soft px-2.5 py-2 text-[11px] text-warn">{restorePreviewError}</div>
        ) : restorePreview ? (
          <div className="flex flex-col gap-2" data-testid="collab-restore-diff">
            <div className="text-[11px] font-semibold text-ink">
              {t('collab.versions.diffTitle', {
                from: '#' + restorePreview.from.seq + ' ' + versionTitle(t, restorePreview.from),
                to: '#' + restorePreview.to.seq + ' ' + versionTitle(t, restorePreview.to),
              })}
            </div>
            <VersionDiffView compare={restorePreview} />
          </div>
        ) : (
          <div className="rounded-md border border-dashed border-line px-3 py-4 text-center text-[11.5px] text-muted">{t('collab.versions.restoreNoDiff')}</div>
        )}
        {restoreError ? <div className="mt-2 text-[11.5px] leading-relaxed text-danger">{restoreError}</div> : null}
      </CollabConfirmDialog>
    </div>
  );
}

/** Shared helper: readable version label for titles and selects. */
export function versionSummaryLabel(t: ReturnType<typeof useCollabT>, version: CollabVersionSummary): string {
  return '#' + version.seq + ' ' + (version.name || t('collab.versions.kind.' + version.kind) || t('collab.versions.untitled'));
}
