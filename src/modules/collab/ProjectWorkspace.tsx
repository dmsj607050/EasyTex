import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  Download,
  FileText,
  History,
  Lock,
  MessageSquare,
  ServerCog,
  ShieldAlert,
  UsersRound,
  WifiOff,
  X,
} from 'lucide-react';
import * as Y from 'yjs';
import type {
  CollabComment,
  CollabFileMeta,
  CollabPresenceUser,
  CollabRole,
  CollabServerEvent,
} from '@shared/collabContracts';
import { canComment as roleCanComment, canEdit as roleCanEdit, collabFileName, roleAtLeast } from '@shared/collabContracts';
import { Button } from '@/components/ui';
import { useCollabStore, COLLAB_PANELS, type CollabPanel } from '@/store/useCollabStore';
import { CollabApiError, collabProjectSocketUrl, type CollabClient } from '@/services/collabClient';
import { CollabEditor, type CollabEditorHandle, type CollabEditorSelection } from './CollabEditor';
import { CollabFileTree } from './CollabFileTree';
import { CommentsPanel } from './CommentsPanel';
import { MembersPanel } from './MembersPanel';
import { VersionsPanel } from './VersionsPanel';
import { CompilePanel } from './CompilePanel';
import { CollabAvatar, CollabEmpty, CollabErrorBanner, CollabNoticeBanner, CollabSpinner, RoleBadge } from './CollabUi';
import {
  activeFileMeta as selectActiveFileMeta,
  initialWorkspaceData,
  isActiveFileDeleted,
  workspaceDataReducer,
} from './projectState';
import type { CollabEventEnvelope, CollabSelectionInfo, CollabSelf } from './types';
import {
  basename,
  collabErrorMessage,
  copyTextToClipboard,
  dedupePresence,
  downloadBlob,
  downloadTextFile,
  fileSizeLabel,
  isImageFile,
  isPdfFile,
  sanitizeDownloadName,
  useCollabT,
} from './collabUtils';
import { useI18n } from '@/i18n';
import './collab.css';

interface ProjectWorkspaceProps {
  client: CollabClient;
  apiBase: string;
  token: string;
  projectId: string;
  profile: CollabSelf | null;
  onBack: () => void;
  onClose: () => void;
}

type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'offline';
type AccessLostKind = 'removed' | 'forbidden' | 'deleted' | 'expired';
type LoadMode = 'initial' | 'refresh' | 'quiet';

const FALLBACK_SELF: CollabSelf = { id: 'local-user', username: 'me', displayName: 'Me' };

function isPermanentSocketCode(code: number): boolean {
  return code === 4003 || code === 4004 || code === 4401 || code === 4403 || code === 4404;
}

function mapSocketCodeToAccessLost(code: number): AccessLostKind | null {
  if (code === 4003) return 'removed';
  if (code === 4004 || code === 4404) return 'deleted';
  if (code === 4401) return 'expired';
  if (code === 4403 || (code >= 4000 && code < 5000)) return 'forbidden';
  return null;
}

function presenceActivePath(user: CollabPresenceUser): string | null {
  return (user as CollabPresenceUser & { activeFilePath?: string | null }).activeFilePath ?? null;
}

export function ProjectWorkspace({ client, apiBase, token, projectId, profile, onBack, onClose }: ProjectWorkspaceProps) {
  const t = useCollabT();
  const { locale } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;

  const panel = useCollabStore((s) => s.panel);
  const setPanel = useCollabStore((s) => s.setPanel);

  const [data, dispatch] = useReducer(workspaceDataReducer, initialWorkspaceData);
  const { detail, openTabs, activeFileId, deletedFiles, reviveTick, loading, fatalError } = data;

  const [online, setOnline] = useState<CollabPresenceUser[]>([]);
  const [self, setSelf] = useState<CollabSelf | null>(profile);
  const [connection, setConnection] = useState<ConnectionState>(() =>
    typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'connecting',
  );
  const [accessLost, setAccessLost] = useState<AccessLostKind | null>(null);
  const [lastEvent, setLastEvent] = useState<CollabEventEnvelope | null>(null);
  const [activityTick, setActivityTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selection, setSelection] = useState<CollabSelectionInfo | null>(null);
  const [pendingSelection, setPendingSelection] = useState<{ fileId: string; start: number; end: number } | null>(null);
  const [editorReady, setEditorReady] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);

  const editorApiRef = useRef<CollabEditorHandle | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const docsRef = useRef<Map<string, Y.Doc>>(new Map());
  const activityTimerRef = useRef<number | null>(null);
  const connectionIdRef = useRef<string | null>(null);
  const loadDetailRef = useRef<((mode?: LoadMode) => Promise<void>) | null>(null);

  // Refs mirror state for use inside long-lived socket callbacks.
  const detailRef = useRef(detail);
  detailRef.current = detail;
  const selfRef = useRef(self);
  selfRef.current = self;
  const accessLostRef = useRef(accessLost);
  accessLostRef.current = accessLost;
  const activeFileIdRef = useRef(activeFileId);
  activeFileIdRef.current = activeFileId;
  const activeMeta = selectActiveFileMeta(data);
  const activeMetaRef = useRef(activeMeta);
  activeMetaRef.current = activeMeta;
  const isDeletedActive = isActiveFileDeleted(data);
  const isDeletedActiveRef = useRef(isDeletedActive);
  isDeletedActiveRef.current = isDeletedActive;

  const showNotice = useCallback((message: string) => setNotice(message), []);
  const loseAccess = useCallback((kind: AccessLostKind) => {
    setAccessLost((previous) => previous ?? kind);
    setOnline([]);
    setConnection('offline');
  }, []);

  /* --------------------------------- detail loading --------------------------------- */
  const loadDetail = useCallback(
    async (mode: LoadMode = 'refresh') => {
      if (mode === 'initial') dispatch({ type: 'load-start' });
      try {
        const project = await client.getProject(projectId);
        dispatch({ type: 'detail', project });
      } catch (err) {
        const message = collabErrorMessage(tRef.current, err);
        if (mode === 'initial') {
          const status = err instanceof CollabApiError ? err.status : 0;
          const code = err instanceof CollabApiError ? err.code : 'network-error';
          dispatch({ type: 'load-error', error: { status, code, message } });
        } else if (mode !== 'quiet') {
          setError(message);
        }
      }
    },
    [client, projectId],
  );
  loadDetailRef.current = loadDetail;

  useEffect(() => {
    void loadDetail('initial');
  }, [loadDetail]);

  // Reload detail (docVersion etc.) shortly after document edits, reconnects, and activity.
  useEffect(() => {
    if (activityTick === 0) return;
    void loadDetail('quiet');
  }, [activityTick, loadDetail]);

  // Debounced document-activity signal: local or remote Yjs changes.
  const bumpActivityDebounced = useCallback(() => {
    if (activityTimerRef.current !== null) return;
    activityTimerRef.current = window.setTimeout(() => {
      activityTimerRef.current = null;
      setActivityTick((v) => v + 1);
    }, 900);
  }, []);
  useEffect(
    () => () => {
      if (activityTimerRef.current !== null) {
        window.clearTimeout(activityTimerRef.current);
        activityTimerRef.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  /* --------------------------------- Y.Doc cache (per project session) --------------------------------- */
  const getDoc = useCallback((fileId: string): Y.Doc => {
    let doc = docsRef.current.get(fileId);
    if (!doc) {
      doc = new Y.Doc();
      docsRef.current.set(fileId, doc);
    }
    return doc;
  }, []);
  useEffect(
    () => () => {
      for (const doc of docsRef.current.values()) {
        try {
          doc.destroy();
        } catch {
          /* ignore */
        }
      }
      docsRef.current.clear();
    },
    [],
  );
  const activeDoc = useMemo(() => (activeFileId ? getDoc(activeFileId) : null), [activeFileId, getDoc]);

  /* --------------------------------- project websocket (events + presence) --------------------------------- */
  const socketEnabled = Boolean(detail) && !fatalError && !accessLost;

  useEffect(() => {
    if (!socketEnabled) return;
    let disposed = false;
    let ws: WebSocket | null = null;
    let retryTimer: number | null = null;
    let attempt = 0;
    let everOpened = false;

    const publishEvent = (event: CollabServerEvent) => {
      setLastEvent((prev) => ({ seq: (prev?.seq ?? 0) + 1, event }));
    };

    const adoptSelf = (user: CollabPresenceUser) => {
      const next: CollabSelf = { id: user.id, username: user.username, displayName: user.displayName };
      const current = selfRef.current;
      if (!current || current.id !== next.id || current.displayName !== next.displayName || current.username !== next.username) {
        selfRef.current = next;
        setSelf(next);
      }
    };

    const handleServerEvent = (event: CollabServerEvent) => {
      if (!event || typeof event !== 'object' || !('type' in event)) return;
      if (event.type === 'hello') {
        setOnline(event.online);
        connectionIdRef.current = event.you?.connectionId ?? null;
        const me = event.you ? event.online.find((u) => u.connectionId === event.you.connectionId) : undefined;
        if (me) adoptSelf(me);
        return;
      }
      if (event.type === 'presence') {
        setOnline(event.online);
        if (connectionIdRef.current) {
          const me = event.online.find((u) => u.connectionId === connectionIdRef.current);
          if (me) adoptSelf(me);
        }
        return;
      }

      publishEvent(event);

      switch (event.type) {
        case 'project-updated':
          dispatch({ type: 'detail', project: event.project });
          break;
        case 'file-created':
          dispatch({ type: 'file-created', file: event.file });
          break;
        case 'file-updated':
          dispatch({ type: 'file-updated', file: event.file });
          break;
        case 'file-deleted':
          dispatch({ type: 'file-deleted', fileId: event.fileId, path: event.path });
          if (event.by && selfRef.current && event.by.id !== selfRef.current.id) {
            showNotice(tRef.current('collab.files.deleted', { path: event.path }));
          }
          break;
        case 'file-restored':
          dispatch({ type: 'file-restored', file: event.file });
          break;
        case 'members-changed':
          dispatch({ type: 'members', members: event.members });
          if (selfRef.current && !event.members.some((m) => m.id === selfRef.current?.id)) {
            loseAccess('removed');
          }
          break;
        case 'role-changed': {
          const selfId = selfRef.current?.id ?? null;
          dispatch({ type: 'role', userId: event.userId, role: event.role, selfId });
          if (selfId && event.userId === selfId) {
            if (event.role === null) {
              loseAccess('forbidden');
            } else {
              showNotice(
                tRef.current('collab.role.changed', {
                  role: tRef.current('collab.role.' + event.role),
                }),
              );
            }
          }
          break;
        }
        case 'removed':
          loseAccess('removed');
          break;
        case 'project-deleted':
          loseAccess('deleted');
          break;
        case 'error':
          setError(event.message || tRef.current('collab.err.unknown'));
          break;
        default:
          break;
      }
    };

    const connect = () => {
      if (disposed) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setConnection('offline');
        return;
      }
      setConnection(everOpened || attempt > 0 ? 'reconnecting' : 'connecting');
      let socket: WebSocket;
      try {
        socket = new WebSocket(collabProjectSocketUrl(apiBase, token, projectId));
      } catch {
        attempt += 1;
        setConnection('reconnecting');
        retryTimer = window.setTimeout(() => {
          retryTimer = null;
          connect();
        }, Math.min(600 * Math.pow(2, Math.min(attempt - 1, 4)), 6000));
        return;
      }
      ws = socket;
      wsRef.current = socket;

      socket.onopen = () => {
        if (disposed || ws !== socket) return;
        const wasReconnect = everOpened;
        everOpened = true;
        attempt = 0;
        setConnection('connected');
        // Always refetch detail after (re)connect; on a reconnect also refresh panels.
        void loadDetailRef.current?.('refresh');
        if (wasReconnect) setActivityTick((v) => v + 1);
      };

      socket.onmessage = (messageEvent: MessageEvent) => {
        if (disposed || ws !== socket) return;
        let parsed: CollabServerEvent;
        try {
          parsed = JSON.parse(String(messageEvent.data)) as CollabServerEvent;
        } catch {
          return;
        }
        handleServerEvent(parsed);
      };

      socket.onclose = (closeEvent: CloseEvent) => {
        if (ws === socket) {
          ws = null;
          if (wsRef.current === socket) wsRef.current = null;
        }
        if (disposed) return;
        const code = Number(closeEvent.code || 0);
        if (isPermanentSocketCode(code) || mapSocketCodeToAccessLost(code) !== null) {
          const kind = mapSocketCodeToAccessLost(code);
          if (kind) loseAccess(kind);
          else loseAccess('forbidden');
          return;
        }
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          setConnection('offline');
          return;
        }
        attempt += 1;
        setConnection('reconnecting');
        const delay = Math.min(600 * Math.pow(2, Math.min(attempt - 1, 4)), 6000);
        retryTimer = window.setTimeout(() => {
          retryTimer = null;
          connect();
        }, delay);
      };

      socket.onerror = () => {
        /* Chrome always fires onclose afterwards; reconnect is handled there. */
      };
    };

    const handleOnline = () => {
      if (disposed) return;
      if (ws && ws.readyState <= WebSocket.OPEN) return;
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      attempt = 0;
      connect();
    };
    const handleOffline = () => {
      if (disposed) return;
      setConnection('offline');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    connect();

    return () => {
      disposed = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      retryTimer = null;
      if (ws) {
        try {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onclose = null;
          ws.onerror = null;
          ws.close();
        } catch {
          /* ignore */
        }
      }
      ws = null;
      if (wsRef.current) wsRef.current = null;
    };
  }, [socketEnabled, apiBase, token, projectId, loseAccess, showNotice]);

  // Send active-file presence whenever connected/active file changes.
  useEffect(() => {
    if (connection !== 'connected') return;
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(
        JSON.stringify({
          type: 'presence',
          activeFileId: activeFileId ?? null,
          activeFilePath: activeMeta?.path ?? null,
        }),
      );
    } catch {
      /* ignore transient socket errors; onclose handles reconnect */
    }
  }, [connection, activeFileId, activeMeta?.path]);

  /* --------------------------------- selections, tabs, locating comments --------------------------------- */
  useEffect(() => {
    setSelection(null);
  }, [activeFileId]);

  useEffect(() => {
    if (!pendingSelection) return;
    if (pendingSelection.fileId !== activeFileId) return;
    if (!editorReady) return;
    const api = editorApiRef.current;
    if (!api) return;
    api.setSelection(pendingSelection.start, pendingSelection.end);
    setPendingSelection(null);
  }, [pendingSelection, activeFileId, editorReady]);

  const handleEditorSelection = useCallback((next: CollabEditorSelection | null) => {
    if (next && activeFileIdRef.current) setSelection({ ...next, fileId: activeFileIdRef.current });
    else setSelection(null);
  }, []);
  const handleEditorReady = useCallback((ready: boolean) => setEditorReady(ready), []);
  const handleEditorActivity = bumpActivityDebounced;
  const handleEditorAccessLost = useCallback(
    (reason: 'removed' | 'forbidden' | 'expired') => {
      loseAccess(reason);
    },
    [loseAccess],
  );
  const handleEditorFileDeleted = useCallback(() => {
    const id = activeFileIdRef.current;
    if (!id) return;
    dispatch({ type: 'file-deleted', fileId: id, path: activeMetaRef.current?.path ?? '' });
  }, []);

  const handleOpenFile = useCallback((fileId: string) => {
    if (accessLostRef.current) return;
    dispatch({ type: 'open-file', fileId });
    setSelection(null);
    setPendingSelection(null);
  }, []);

  const handleCloseTab = useCallback((fileId: string) => {
    if (accessLostRef.current) return;
    dispatch({ type: 'close-tab', fileId });
    if (activeFileIdRef.current === fileId) {
      setSelection(null);
      setPendingSelection(null);
    }
  }, []);

  const handleLocateComment = useCallback(
    (comment: CollabComment) => {
      if (!comment.fileId) return;
      const start = comment.resolvedStart ?? comment.anchor?.start;
      const end = comment.resolvedEnd ?? comment.anchor?.end;
      if (start === undefined || end === undefined) {
        showNotice(t('collab.comments.jumpFailed'));
        return;
      }
      const file = detail?.files.find((f) => f.id === comment.fileId);
      if (!file || file.kind !== 'text') {
        showNotice(t('collab.comments.jumpFailed'));
        return;
      }
      setPendingSelection({ fileId: comment.fileId, start, end });
      if (activeFileId !== comment.fileId) {
        dispatch({ type: 'open-file', fileId: comment.fileId });
        setSelection(null);
      }
      // If the same file/editor is already mounted, the pending-selection effect handles it.
      if (activeFileId === comment.fileId && editorReady) {
        // Leave pendingSelection to the effect (state update triggers it).
      }
    },
    [activeFileId, detail, editorReady, showNotice, t],
  );

  /* --------------------------------- file callbacks --------------------------------- */
  const handleFileCreated = useCallback((file: CollabFileMeta, open: boolean) => {
    dispatch({ type: 'file-created', file, open });
    if (open) {
      setSelection(null);
      setPendingSelection(null);
    }
  }, []);
  const handleFileUpdated = useCallback((file: CollabFileMeta) => {
    dispatch({ type: 'file-updated', file });
  }, []);
  const handleFileDeleted = useCallback((fileId: string, path: string) => {
    dispatch({ type: 'file-deleted', fileId, path });
  }, []);
  const handleRefreshDetail = useCallback(async () => {
    await loadDetail('refresh');
  }, [loadDetail]);

  /* --------------------------------- export zip --------------------------------- */
  const handleExportZip = async () => {
    if (!detail || exportBusy) return;
    setExportBusy(true);
    setError(null);
    try {
      const blob = await client.exportProject(projectId);
      downloadBlob(blob, sanitizeDownloadName(detail.name, 'eastex-project') + '.zip');
      showNotice(t('collab.files.exportZipDone'));
    } catch (err) {
      setError(t('collab.files.exportZipFailed', { message: collabErrorMessage(t, err) }));
    } finally {
      setExportBusy(false);
    }
  };

  /* --------------------------------- local text preservation (deleted / lost access) --------------------------------- */
  const localTextReady = Boolean(activeMeta && activeMeta.kind === 'text' && editorReady);
  const handleCopyLocal = async () => {
    const text = editorApiRef.current?.getText() ?? '';
    const ok = await copyTextToClipboard(text);
    if (ok) showNotice(t('collab.localCopied'));
    else setError(t('collab.localCopyFailed'));
  };
  const handleDownloadLocal = () => {
    const text = editorApiRef.current?.getText() ?? '';
    const name = basename(activeMeta?.path ?? 'local.tex') || 'local.tex';
    downloadTextFile(text, name);
    showNotice(t('collab.localExportDone'));
  };

  const localActions = (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
      <button
        type="button"
        data-testid="collab-local-copy"
        onClick={() => void handleCopyLocal()}
        disabled={!localTextReady}
        className="inline-flex h-7 items-center gap-1 rounded-md border border-line-strong bg-surface px-2 text-[11px] font-medium text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink disabled:pointer-events-none disabled:opacity-45"
      >
        {t('collab.removedBanner.copy')}
      </button>
      <button
        type="button"
        data-testid="collab-local-export"
        onClick={handleDownloadLocal}
        disabled={!localTextReady}
        className="inline-flex h-7 items-center gap-1 rounded-md border border-line-strong bg-surface px-2 text-[11px] font-medium text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink disabled:pointer-events-none disabled:opacity-45"
      >
        <Download className="h-3 w-3" aria-hidden="true" />
        {t('collab.removedBanner.download')}
      </button>
    </div>
  );

  /* --------------------------------- counts / labels --------------------------------- */
  const onlineUsers = useMemo(() => {
    const unique = dedupePresence(online);
    const myId = self?.id ?? null;
    return [...unique].sort((a, b) => {
      if (a.id === myId && b.id !== myId) return -1;
      if (b.id === myId && a.id !== myId) return 1;
      return String(a.displayName || a.username).localeCompare(String(b.displayName || b.username));
    });
  }, [online, self?.id]);

  const connectionLabel =
    connection === 'connected' ? t('collab.conn.connected') : connection === 'offline' ? t('collab.conn.offline') : t('collab.conn.reconnecting');
  const roleForDisplay: CollabRole = detail?.role ?? 'viewer';
  const canEditRole = roleAtLeast(roleForDisplay, 'editor');
  const canCommentRole = roleCanComment(roleForDisplay);
  const editable = canEditRole && !accessLost;
  const editorReadOnly = accessLost !== null || isDeletedActive || !canEditRole;
  const editorDisconnected = accessLost !== null || isDeletedActive;
  const accessLostText =
    accessLost === 'deleted'
      ? t('collab.removedBanner.deleted')
      : accessLost === 'expired'
        ? t('collab.removedBanner.expired')
        : accessLost === 'forbidden'
          ? t('collab.removedBanner.role')
          : t('collab.removedBanner.content');
  const effectiveDetail = useMemo(() => {
    if (!detail) return null;
    if (!accessLost) return detail;
    return { ...detail, role: 'viewer' as CollabRole };
  }, [detail, accessLost]);
  const editorSelf: CollabSelf = self ?? profile ?? FALLBACK_SELF;
  const editorKey = activeFileId
    ? activeFileId + ':' + (isDeletedActive ? 'g' : 'l') + ':' + (accessLost ? 'x' : 'e') + ':' + reviveTick
    : 'none';

  /* --------------------------------- loading / fatal states --------------------------------- */
  if (!detail) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-canvas text-ink">
        <header className="collab-appbar flex shrink-0 items-center gap-2 px-3 py-2">
          <button
            type="button"
            data-testid="collab-back-to-list"
            onClick={onBack}
            className="inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium text-ink-2 hover:bg-surface-2 hover:text-ink"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            {t('collab.backToList')}
          </button>
          <span className="flex-1" />
          <button
            type="button"
            data-testid="collab-close"
            onClick={onClose}
            aria-label={t('collab.close')}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-line-strong bg-surface px-2.5 text-[12px] font-medium text-ink-2 hover:bg-surface-2 hover:text-ink"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            {t('collab.close')}
          </button>
        </header>
        <div className="flex flex-1 items-center justify-center p-6">
          {loading ? (
            <CollabSpinner label={t('collab.list.loading')} />
          ) : (
            <div className="collab-card flex max-w-[540px] flex-col items-center gap-3 p-6 text-center">
              <AlertTriangle className="h-5 w-5 text-danger" aria-hidden="true" />
              <div data-testid="collab-error" role="alert" className="max-w-[460px] whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-danger">
                {fatalError?.message || t('collab.err.unknown')}
              </div>
              <div className="flex items-center gap-2">
                <Button variant="secondary" size="md" icon={ChevronLeft} onClick={onBack}>
                  {t('collab.backToList')}
                </Button>
                <Button variant="primary" size="md" onClick={() => void loadDetail('initial')} data-testid="collab-retry">
                  {t('collab.retry')}
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  const tabItems = openTabs
    .map((id) => {
      const meta = detail.files.find((f) => f.id === id) ?? deletedFiles[id] ?? null;
      return meta ? { id, meta, deleted: Boolean(deletedFiles[id]) } : null;
    })
    .filter((item): item is { id: string; meta: CollabFileMeta; deleted: boolean } => Boolean(item));

  const tabsMarkup = (
    <div className="collab-tab-strip" role="tablist" aria-label={t('collab.files.title')}>
      {tabItems.length === 0 ? (
        <span className="flex items-center px-3 text-[10.5px] text-faint">{t('collab.files.noFileTitle')}</span>
      ) : (
        tabItems.map(({ id, meta, deleted }) => {
          const active = id === activeFileId;
          return (
            <div
              key={id}
              role="tab"
              aria-selected={active}
              tabIndex={0}
              data-testid="collab-file-tab"
              data-path={meta.path}
              data-active={active ? 'true' : 'false'}
              data-deleted={deleted ? 'true' : 'false'}
              onClick={() => {
                if (id !== activeFileId) handleOpenFile(id);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  if (id !== activeFileId) handleOpenFile(id);
                }
              }}
              className={'collab-tab ' + (active ? 'cursor-default' : accessLost ? 'cursor-not-allowed' : 'cursor-pointer')}
              title={meta.path}
            >
              <FileText className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="max-w-[170px] truncate font-mono text-[11px]">{meta.path}</span>
              {deleted ? (
                <span className="rounded-sm border border-warn/40 bg-warn-soft px-1 text-[9px] font-medium text-warn">{t('collab.files.deletedBadge')}</span>
              ) : null}
              <button
                type="button"
                data-testid="collab-file-tab-close"
                aria-label={t('collab.files.tabClose') + ': ' + meta.path}
                title={accessLost ? t('collab.accessLost.title') : t('collab.files.tabClose')}
                disabled={accessLost !== null}
                onClick={(e) => {
                  e.stopPropagation();
                  handleCloseTab(id);
                }}
                className="-mr-1 ml-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-faint transition-colors hover:bg-surface-3 hover:text-ink disabled:pointer-events-none disabled:opacity-30"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          );
        })
      )}
    </div>
  );

  const panelTabIcons: Record<CollabPanel, typeof MessageSquare> = {
    comments: MessageSquare,
    versions: History,
    members: UsersRound,
    compile: ServerCog,
  };

  return (
    <div className="collab-surface flex h-full min-h-0 flex-col text-ink">
      {/* workspace top bar */}
      <header className="collab-appbar flex shrink-0 flex-wrap items-center gap-2 px-3 py-2">
        <button
          type="button"
          data-testid="collab-back-to-list"
          onClick={onBack}
          className="inline-flex h-7 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-[12px] font-medium text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          {t('collab.backToList')}
        </button>
        <span className="h-4 w-px shrink-0 bg-line" aria-hidden="true" />
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-accent-line bg-accent-soft text-accent">
            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <h1 className="min-w-0 truncate text-[13.5px] font-semibold tracking-[-0.01em] text-ink" title={detail.name}>
            {detail.name}
          </h1>
        </div>

        <span
          data-testid="collab-connection-status"
          data-status={connection}
          title={connectionLabel}
          className={
            'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2 text-[10.5px] font-semibold ' +
            (connection === 'connected'
              ? 'border-ok/30 bg-ok-soft text-ok'
              : connection === 'offline'
                ? 'border-danger/30 bg-danger-soft text-danger'
                : 'border-warn/30 bg-warn-soft text-warn')
          }
        >
          <span
            className={'inline-block h-1.5 w-1.5 rounded-full ' + (connection === 'connected' ? 'bg-ok' : connection === 'offline' ? 'bg-danger' : 'bg-warn collab-pulse')}
            aria-hidden="true"
          />
          {connectionLabel}
        </span>

        <div className="flex shrink-0 items-center gap-1.5">
          <div className="flex min-h-6 shrink-0 items-center gap-1.5" data-testid="collab-member-avatars" data-count={onlineUsers.length}>
            {onlineUsers.slice(0, 5).map((user) => (
              <CollabAvatar
                key={user.id}
                id={user.id}
                name={user.displayName || user.username}
                size="sm"
                title={(user.displayName || user.username) + ' @' + user.username + ' · ' + t('collab.role.' + user.role) + (presenceActivePath(user) ? ' · ' + presenceActivePath(user) : '')}
                className="ring-2 ring-panel"
              />
            ))}
            {onlineUsers.length > 5 ? (
              <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full border border-line bg-surface-2 px-1 text-[9.5px] font-semibold text-muted">+{onlineUsers.length - 5}</span>
            ) : null}
          </div>
          <span data-testid="collab-online-count" className="text-[10.5px] text-muted" title={t('collab.list.onlineNow')}>
            {t('collab.onlineCount', { count: onlineUsers.length })}
          </span>
        </div>

        <RoleBadge role={detail.role} testId="collab-role" />

        <button
          type="button"
          data-testid="collab-export-zip"
          onClick={() => void handleExportZip()}
          disabled={exportBusy}
          title={t('collab.files.exportZipHint')}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-line-strong bg-surface px-2 text-[11px] font-medium text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-50"
        >
          <Download className="h-3 w-3" aria-hidden="true" />
          {t('collab.files.exportZip')}
        </button>

        <button
          type="button"
          data-testid="collab-close"
          onClick={onClose}
          aria-label={t('collab.close')}
          title={t('collab.close')}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-line-strong bg-surface px-2.5 text-[12px] font-medium text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
          {t('collab.close')}
        </button>
      </header>

      <CollabErrorBanner message={error} onDismiss={() => setError(null)} />
      <CollabNoticeBanner message={notice} onDismiss={() => setNotice(null)} />

      {!accessLost && (connection === 'offline' || connection === 'reconnecting') ? (
        <div
          data-testid="collab-offline-banner"
          data-state={connection}
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-warn/30 bg-warn-soft px-4 py-1.5 text-[11.5px] leading-snug text-warn"
        >
          <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{connection === 'offline' ? t('collab.ws.offlineBanner') : t('collab.ws.reconnectingBanner')}</span>
        </div>
      ) : null}

      {accessLost ? (
        <div
          data-testid="collab-removed-banner"
          role="alert"
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-danger/30 bg-danger-soft px-4 py-2 text-[11.5px] leading-snug text-danger"
        >
          <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="font-semibold">{t('collab.accessLost.title')}</div>
            <div>{accessLostText}</div>
          </div>
          {localActions}
        </div>
      ) : isDeletedActive ? (
        <div
          data-testid="collab-deleted-banner"
          role="alert"
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-warn/30 bg-warn-soft px-4 py-2 text-[11.5px] leading-snug text-warn"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{t('collab.files.deletedBanner', { path: activeMeta?.path ?? '' })}</span>
          {localActions}
        </div>
      ) : null}

      {!accessLost && !isDeletedActive && detail && !canEditRole ? (
        <div
          data-testid="collab-readonly-banner"
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-info/30 bg-info-soft px-4 py-1.5 text-[11.5px] leading-snug text-info"
        >
          <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{detail.role === 'commenter' ? t('collab.readonly.commenter') : t('collab.readonly.viewer')}</span>
        </div>
      ) : null}

      {/* main three-column layout */}
      <div className="flex min-h-0 flex-1">
        <CollabFileTree
          client={client}
          projectId={projectId}
          detail={detail}
          files={detail.files}
          activeFileId={activeFileId}
          deletedFiles={deletedFiles}
          canEdit={editable}
          accessLost={accessLost !== null}
          onOpenFile={handleOpenFile}
          onFileCreated={handleFileCreated}
          onFileUpdated={handleFileUpdated}
          onFileDeleted={handleFileDeleted}
          onNotice={showNotice}
          onError={setError}
          onRefreshDetail={handleRefreshDetail}
        />

        <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-center">
          {tabsMarkup}
          {!activeMeta ? (
            <div className="flex flex-1 items-center justify-center">
              <CollabEmpty
                icon={<FileText className="h-5 w-5" />}
                title={t('collab.files.noFileTitle')}
                description={t('collab.files.noFileDesc')}
              />
            </div>
          ) : activeMeta.kind !== 'text' ? (
            <BinaryFileView
              client={client}
              projectId={projectId}
              file={activeMeta}
              deleted={isDeletedActive || accessLost !== null}
              onNotice={showNotice}
              onError={setError}
            />
          ) : activeDoc ? (
            <CollabEditor
              key={editorKey}
              ref={editorApiRef}
              apiBase={apiBase}
              token={token}
              projectId={projectId}
              fileId={activeFileId ?? activeMeta.id}
              path={activeMeta.path}
              ydoc={activeDoc}
              self={editorSelf}
              readOnly={editorReadOnly}
              disconnected={editorDisconnected}
              onAccessLost={handleEditorAccessLost}
              onFileDeleted={handleEditorFileDeleted}
              onDocumentActivity={handleEditorActivity}
              onSelectionChange={handleEditorSelection}
              onReady={handleEditorReady}
            />
          ) : null}
        </main>

        <aside className="collab-col-panel flex min-h-0 flex-col" aria-label={t('collab.comments.tab')}>
          <div className="flex h-9 shrink-0 items-center gap-4 border-b border-line px-3" role="tablist">
            {COLLAB_PANELS.map((id) => {
              const Icon = panelTabIcons[id];
              const label =
                id === 'comments'
                  ? t('collab.comments.tab')
                  : id === 'versions'
                    ? t('collab.versions.tab')
                    : id === 'members'
                      ? t('collab.members.tab')
                      : t('collab.compile.tab');
              const count = id === 'comments' ? detail.openCommentCount : id === 'members' ? detail.memberCount : 0;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={panel === id}
                  data-testid={'collab-panel-' + id}
                  data-active={panel === id ? 'true' : 'false'}
                  onClick={() => setPanel(id)}
                  className="collab-panel-tab"
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  {label}
                  {count > 0 ? (
                    <span className={'rounded-full px-1.5 text-[9.5px] font-semibold ' + (panel === id ? 'bg-accent-soft text-accent' : 'bg-surface-2 text-muted')}>{count}</span>
                  ) : null}
                </button>
              );
            })}
          </div>

          <div className="relative min-h-0 flex-1">
            <div hidden={panel !== 'comments'} className="h-full min-h-0">
              <CommentsPanel
                client={client}
                projectId={projectId}
                files={detail.files}
                self={self}
                role={effectiveDetail?.role ?? 'viewer'}
                selection={selection}
                eventSeq={lastEvent?.seq ?? 0}
                activityTick={activityTick}
                onLocateComment={handleLocateComment}
                onNotice={showNotice}
                onError={setError}
              />
            </div>
            <div hidden={panel !== 'versions'} className="h-full min-h-0">
              <VersionsPanel
                client={client}
                projectId={projectId}
                detail={effectiveDetail ?? detail}
                self={self}
                lastEvent={lastEvent}
                activityTick={activityTick}
                onNotice={showNotice}
                onError={setError}
                onRefreshDetail={handleRefreshDetail}
              />
            </div>
            <div hidden={panel !== 'members'} className="h-full min-h-0">
              <MembersPanel
                client={client}
                projectId={projectId}
                detail={effectiveDetail ?? detail}
                self={self}
                onNotice={showNotice}
                onError={setError}
                onRefreshDetail={handleRefreshDetail}
              />
            </div>
            <div hidden={panel !== 'compile'} className="h-full min-h-0">
              <CompilePanel
                client={client}
                projectId={projectId}
                projectName={detail.name}
                detail={effectiveDetail ?? detail}
                self={self}
                lastEvent={lastEvent}
                activityTick={activityTick}
                onNotice={showNotice}
                onError={setError}
                onRefreshDetail={handleRefreshDetail}
              />
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

/* --------------------------------- binary file view --------------------------------- */

function BinaryFileView({
  client,
  projectId,
  file,
  deleted,
  onNotice,
  onError,
}: {
  client: CollabClient;
  projectId: string;
  file: CollabFileMeta;
  deleted: boolean;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}) {
  const t = useCollabT();
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [downloadBusy, setDownloadBusy] = useState(false);

  const image = isImageFile(file.path, file.mime);
  const pdf = isPdfFile(file.path, file.mime);
  const canPreview = image || pdf;

  useEffect(() => {
    if (!canPreview || deleted) {
      setUrl(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    setLoading(true);
    setPreviewError(null);
    client
      .downloadFile(projectId, file.id)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch((err) => {
        if (cancelled) return;
        setPreviewError(collabErrorMessage(t, err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      if (objectUrl) {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          /* ignore */
        }
      }
    };
  }, [client, projectId, file.id, canPreview, deleted, t]);

  const download = async () => {
    if (downloadBusy) return;
    setDownloadBusy(true);
    try {
      const blob = await client.downloadFile(projectId, file.id);
      downloadBlob(blob, basename(file.path));
      onNotice(t('collab.files.downloaded', { path: file.path }));
    } catch (err) {
      onError(t('collab.files.downloadFailed', { message: collabErrorMessage(t, err) }));
    } finally {
      setDownloadBusy(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto px-6 py-6 text-center" data-testid="collab-binary-view">
      <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-line bg-surface-2 text-muted">
        <FileText className="h-5 w-5" aria-hidden="true" />
      </div>
      <div className="max-w-[480px]">
        <div className="break-all font-mono text-[12.5px] text-ink">{file.path}</div>
        <div className="mt-1 text-[11px] text-muted">
          {t('collab.files.binaryTitle')} · {fileSizeLabel(file.size)}
        </div>
        <div className="mt-1 text-[11px] text-muted">{deleted ? t('collab.files.deletedBadge') : t('collab.files.binaryDesc')}</div>
      </div>
      {canPreview && !deleted ? (
        loading ? (
          <CollabSpinner label={t('collab.files.binaryPreview')} />
        ) : previewError ? (
          <div className="text-[11.5px] text-danger">{previewError}</div>
        ) : url ? (
          image ? (
            <img
              src={url}
              alt={basename(file.path)}
              data-testid="collab-binary-preview"
              className="max-h-[52vh] max-w-full rounded-md border border-line bg-white object-contain"
            />
          ) : (
            <iframe
              src={url}
              title={basename(file.path)}
              data-testid="collab-binary-preview"
              className="h-[55vh] w-full max-w-[820px] rounded-md border border-line bg-white"
            />
          )
        ) : null
      ) : canPreview && deleted ? null : (
        <div className="text-[11px] text-faint">{t('collab.files.binaryNoPreview')}</div>
      )}
      <button
        type="button"
        data-testid="collab-binary-download"
        onClick={() => void download()}
        disabled={downloadBusy || deleted}
        className="inline-flex h-7 items-center gap-1 rounded-md border border-line-strong bg-surface px-2.5 text-[11px] font-medium text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-45"
      >
        <Download className="h-3 w-3" aria-hidden="true" />
        {t('collab.files.download')}
      </button>
    </div>
  );
}
