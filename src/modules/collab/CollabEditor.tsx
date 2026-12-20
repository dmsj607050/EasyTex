import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as Y from 'yjs';
import { MonacoBinding } from 'y-monaco';
import type { WebsocketProvider } from 'y-websocket';
import { Redo2, Undo2 } from 'lucide-react';
import { monaco } from '@/modules/editor/monacoSetup';
import { useAppStore } from '@/store/useAppStore';
import { collabUserColor } from '@shared/collabContracts';
import { createCollabYjsProvider } from '@/services/collabClient';
import {
  collabLanguageForPath,
  cssQuoted,
  hexToRgba,
  normalizeHexColor,
  useCollabT,
} from './collabUtils';
import './collab.css';

export interface CollabEditorSelection {
  start: number;
  end: number;
  quote: string;
}

export interface CollabEditorHandle {
  getSelection: () => CollabEditorSelection | null;
  setSelection: (start: number, end: number) => void;
  getText: () => string;
  focus: () => void;
}

export interface CollabEditorSelf {
  id: string;
  username: string;
  displayName: string;
}

interface CollabEditorProps {
  apiBase: string;
  token: string;
  projectId: string;
  fileId: string;
  path: string;
  /** Parent-owned cached Y.Doc for this file (destroyed when the project closes). */
  ydoc: Y.Doc;
  self: CollabEditorSelf;
  /** Editor is read-only for this role / due to deletion or lost access. */
  readOnly: boolean;
  /** True when no live Yjs socket should be used (deleted file, lost access). */
  disconnected?: boolean;
  onAccessLost?: (reason: 'removed' | 'forbidden' | 'expired') => void;
  onFileDeleted?: () => void;
  /** Debounced by the parent: any local or remote doc change. */
  onDocumentActivity?: () => void;
  onSelectionChange?: (selection: CollabEditorSelection | null) => void;
  onReady?: (ready: boolean) => void;
}

type ConnState = 'connecting' | 'connected' | 'disconnected';

function awarenessUser(self: CollabEditorSelf) {
  return {
    id: self.id,
    name: self.displayName || self.username,
    username: self.username,
    displayName: self.displayName || self.username,
    color: collabUserColor(self.id),
  };
}

/**
 * Monaco + Yjs collaborative editor for one text file.
 *
 * Lifecycle: the Y.Doc is cached by the parent (so offline edits survive tab
 * switches), while the Yjs provider, MonacoBinding, Y.UndoManager, Monaco
 * editor and model are created on mount and ALWAYS destroyed on unmount/file
 * switch. The binding is the only path that writes text; Monaco's setValue is
 * never called after the binding exists.
 */
export const CollabEditor = forwardRef<CollabEditorHandle, CollabEditorProps>(function CollabEditor(
  {
    apiBase,
    token,
    projectId,
    fileId,
    path,
    ydoc,
    self,
    readOnly,
    disconnected = false,
    onAccessLost,
    onFileDeleted,
    onDocumentActivity,
    onSelectionChange,
    onReady,
  },
  ref,
) {
  const t = useCollabT();
  const theme = useAppStore((s) => s.settings.theme);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const modelRef = useRef<monaco.editor.ITextModel | null>(null);
  const ytextRef = useRef<Y.Text | null>(null);
  const undoRef = useRef<Y.UndoManager | null>(null);
  const providerRef = useRef<WebsocketProvider | null>(null);

  const [connState, setConnState] = useState<ConnState>(disconnected ? 'disconnected' : 'connecting');
  const [synced, setSynced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [historyTick, setHistoryTick] = useState(0);

  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const disconnectedRef = useRef(disconnected);
  disconnectedRef.current = disconnected;
  const pathRef = useRef(path);
  pathRef.current = path;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const selfRef = useRef(self);
  selfRef.current = self;
  const apiBaseRef = useRef(apiBase);
  apiBaseRef.current = apiBase;
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const fileIdRef = useRef(fileId);
  fileIdRef.current = fileId;

  const onAccessLostRef = useRef(onAccessLost);
  onAccessLostRef.current = onAccessLost;
  const onFileDeletedRef = useRef(onFileDeleted);
  onFileDeletedRef.current = onFileDeleted;
  const onDocumentActivityRef = useRef(onDocumentActivity);
  onDocumentActivityRef.current = onDocumentActivity;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  const readSelection = useCallback((): CollabEditorSelection | null => {
    const editor = editorRef.current;
    const model = modelRef.current;
    if (!editor || !model || model.isDisposed()) return null;
    const selection = editor.getSelection();
    if (!selection || selection.isEmpty()) return null;
    const start = model.getOffsetAt(selection.getStartPosition());
    const end = model.getOffsetAt(selection.getEndPosition());
    return { start, end, quote: model.getValueInRange(selection) };
  }, []);

  const emitSelection = useCallback(() => {
    onSelectionChangeRef.current?.(readSelection());
  }, [readSelection]);

  useImperativeHandle(
    ref,
    () => ({
      getSelection: () => readSelection(),
      setSelection: (start: number, end: number) => {
        const editor = editorRef.current;
        const model = modelRef.current;
        if (!editor || !model || model.isDisposed()) return;
        const length = model.getValueLength();
        const from = Math.max(0, Math.min(length, Math.floor(start)));
        const to = Math.max(from, Math.min(length, Math.floor(end)));
        const a = model.getPositionAt(from);
        const b = model.getPositionAt(to);
        const selection = new monaco.Selection(a.lineNumber, a.column, b.lineNumber, b.column);
        editor.setSelection(selection);
        editor.revealRangeInCenter(selection);
        editor.focus();
      },
      getText: () => {
        const model = modelRef.current;
        if (model && !model.isDisposed()) return model.getValue();
        return ytextRef.current?.toString() ?? '';
      },
      focus: () => {
        editorRef.current?.focus();
      },
    }),
    [readSelection],
  );

  /* ------------------------------ mount / unmount: provider + binding + model ------------------------------ */
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let destroyed = false;
    const doc = ydoc;
    const ytext = doc.getText('content');
    ytextRef.current = ytext;

    monaco.editor.setTheme(themeRef.current === 'dark' ? 'eastex-dark' : 'eastex-light');

    let model: monaco.editor.ITextModel;
    try {
      model = monaco.editor.createModel('', collabLanguageForPath(pathRef.current));
    } catch {
      model = monaco.editor.createModel('', 'plaintext');
    }
    // CRITICAL (Windows): Monaco defaults models to CRLF, while Yjs text uses LF.
    // Offset-based y-monaco changes would otherwise land at the wrong position.
    // Force LF so model offsets === Y.Text offsets on every platform.
    model.pushEOL(monaco.editor.EndOfLineSequence.LF);
    modelRef.current = model;

    const editor = monaco.editor.create(host, {
      model,
      automaticLayout: true,
      readOnly: readOnlyRef.current,
      minimap: { enabled: false },
      fontSize: 13,
      fontFamily: '"Geist Mono Variable", "JetBrains Mono", "Cascadia Code", Consolas, monospace',
      lineHeight: 20,
      tabSize: 2,
      insertSpaces: true,
      wordWrap: 'on',
      wrappingIndent: 'same',
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      cursorBlinking: 'smooth',
      renderWhitespace: 'selection',
      renderLineHighlight: 'line',
      padding: { top: 10, bottom: 28 },
      scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      overviewRulerBorder: false,
      fixedOverflowWidgets: true,
      contextmenu: true,
      quickSuggestions: false,
      wordBasedSuggestions: 'off',
      parameterHints: { enabled: false },
      stickyScroll: { enabled: false },
      guides: { indentation: false, bracketPairs: false },
      bracketPairColorization: { enabled: false },
    });
    editorRef.current = editor;

    let provider: WebsocketProvider | null = null;
    let binding: MonacoBinding | null = null;
    let undoManager: Y.UndoManager | null = null;
    let styleEl: HTMLStyleElement | null = null;
    let saveTimer: number | null = null;
    let selectionDisposable: monaco.IDisposable | null = null;
    const handledCodes = new Set<number>();

    const handlePermanentClose = (code: number) => {
      if (destroyed || handledCodes.has(code)) return;
      handledCodes.add(code);
      if (code === 4003 || code === 4403) {
        onAccessLostRef.current?.(code === 4003 ? 'removed' : 'forbidden');
      } else if (code === 4004 || code === 4404) {
        onFileDeletedRef.current?.();
      } else if (code === 4401) {
        onAccessLostRef.current?.('expired');
      }
    };

    const refreshAwarenessCss = () => {
      if (!styleEl || !provider) return;
      let css = '';
      const prefix = '.collab-editor-surface .monaco-editor ';
      provider.awareness.getStates().forEach((rawState, clientId) => {
        if (clientId === doc.clientID) return;
        const state = rawState as { user?: { id?: string; name?: string; displayName?: string; username?: string; color?: string } };
        const user = state?.user;
        if (!user || typeof user !== 'object') return;
        const color = normalizeHexColor(user.color, collabUserColor(String(user.id || clientId)));
        const name = String(user.name || user.displayName || user.username || ('User ' + clientId)).slice(0, 64);
        css += prefix + '.yRemoteSelection-' + clientId + ' { background-color: ' + hexToRgba(color, 0.24) + ' !important; }\n';
        css += prefix + '.yRemoteSelectionHead-' + clientId + ' { border-left-color: ' + color + ' !important; }\n';
        css += prefix + '.yRemoteSelectionHead-' + clientId + '::after { content: ' + cssQuoted(name) + '; background: ' + color + '; }\n';
      });
      styleEl.textContent = css;
    };

    if (!disconnectedRef.current) {
      provider = createCollabYjsProvider(apiBaseRef.current, tokenRef.current, projectIdRef.current, fileIdRef.current, doc);
      providerRef.current = provider;
      provider.awareness.setLocalStateField('user', awarenessUser(selfRef.current));

      styleEl = document.createElement('style');
      styleEl.setAttribute('data-collab-awareness', projectIdRef.current + ':' + fileIdRef.current);
      document.head.appendChild(styleEl);

      binding = new MonacoBinding(ytext, model, new Set([editor]), provider.awareness);

      // y-monaco's local transactions use the binding instance as origin. Add it
      // (plus null, for any plain local transactions) to trackedOrigins so undo
      // works, while remote provider transactions stay untracked.
      undoManager = new Y.UndoManager(ytext, {
        trackedOrigins: new Set<unknown>([null, binding]),
        captureTimeout: 500,
      });
      undoRef.current = undoManager;
      setHistoryTick((value) => (value + 1) | 0);

      const bumpHistory = () => {
        if (!destroyed) setHistoryTick((value) => (value + 1) | 0);
      };
      undoManager.on('stack-item-added', bumpHistory);
      undoManager.on('stack-item-popped', bumpHistory);
      undoManager.on('stack-cleared', bumpHistory);

      provider.on('status', (event: { status: 'connected' | 'disconnected' | 'connecting' }) => {
        if (destroyed) return;
        if (event.status === 'connected') {
          setConnState('connected');
        } else if (event.status === 'connecting') {
          setConnState('connecting');
        } else {
          setConnState('disconnected');
          setSynced(false);
        }
      });
      provider.on('sync', (isSynced: boolean) => {
        if (destroyed) return;
        setSynced(Boolean(isSynced));
      });
      provider.on('connection-close', (event: CloseEvent | null) => {
        if (destroyed || !event) return;
        handlePermanentClose(Number(event.code || 0));
      });
      provider.on('closed', (event: { code: number; reason: string }) => {
        handlePermanentClose(Number(event?.code || 0));
      });

      provider.awareness.on('change', refreshAwarenessCss);
      refreshAwarenessCss();
      setConnState(provider.wsconnected ? 'connected' : 'connecting');
    } else {
      // Disconnected local copy: show the cached Y.Doc text in a plain,
      // read-only model. No provider/binding is created for this file until a
      // live session is requested again (e.g. file restored → remount).
      const initial = ytext.toString();
      if (initial && model.getValue() !== initial) model.setValue(initial);
      setConnState('disconnected');
      setSynced(false);
    }

    const handleYText = (event: Y.YTextEvent) => {
      if (destroyed) return;
      const isRemote = provider !== null && event.transaction.origin === provider;
      onDocumentActivityRef.current?.();
      if (!isRemote && !readOnlyRef.current) {
        setSaving(true);
        if (saveTimer !== null) window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(() => {
          saveTimer = null;
          if (!destroyed) setSaving(false);
        }, 550);
      }
      emitSelection();
    };
    ytext.observe(handleYText);

    selectionDisposable = editor.onDidChangeCursorSelection(() => {
      if (!destroyed) emitSelection();
    });

    // Intercept undo/redo keyboard shortcuts before Monaco's built-in undo
    // touches the model directly (which would bypass the Y.UndoManager).
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const mod = event.ctrlKey || event.metaKey;
      if (!mod || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'z') {
        event.preventDefault();
        event.stopPropagation();
        if (readOnlyRef.current) return;
        const manager = undoRef.current;
        if (!manager) return;
        if (event.shiftKey) {
          if (manager.canRedo()) manager.redo();
        } else if (manager.canUndo()) {
          manager.undo();
        }
      } else if (key === 'y' && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        if (readOnlyRef.current) return;
        const manager = undoRef.current;
        if (manager && manager.canRedo()) manager.redo();
      }
    };
    host.addEventListener('keydown', onKeyDown, true);

    onReadyRef.current?.(true);
    emitSelection();

    return () => {
      destroyed = true;
      onReadyRef.current?.(false);
      onSelectionChangeRef.current?.(null);
      host.removeEventListener('keydown', onKeyDown);
      if (saveTimer !== null) window.clearTimeout(saveTimer);
      try {
        selectionDisposable?.dispose();
      } catch {
        /* ignore */
      }
      try {
        ytext.unobserve(handleYText);
      } catch {
        /* ignore */
      }
      try {
        if (undoManager) undoManager.destroy();
      } catch {
        /* ignore */
      }
      undoRef.current = null;
      try {
        binding?.destroy();
      } catch {
        /* ignore */
      }
      if (provider) {
        try {
          provider.awareness.off('change', refreshAwarenessCss);
        } catch {
          /* ignore */
        }
        try {
          provider.destroy();
        } catch {
          /* ignore */
        }
        try {
          provider.awareness.destroy();
        } catch {
          /* ignore */
        }
      }
      providerRef.current = null;
      if (styleEl) {
        styleEl.remove();
        styleEl = null;
      }
      try {
        editor.dispose();
      } catch {
        /* ignore */
      }
      try {
        if (!model.isDisposed()) model.dispose();
      } catch {
        /* ignore */
      }
      if (editorRef.current === editor) editorRef.current = null;
      if (modelRef.current === model) modelRef.current = null;
      ytextRef.current = null;
    };
    // The editor session is keyed by project/file path; identity/readOnly/theme changes are handled by effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBase, token, projectId, fileId, ydoc]);

  /* ------------------------------ prop-driven updates (no remount) ------------------------------ */

  useEffect(() => {
    readOnlyRef.current = readOnly;
    const editor = editorRef.current;
    if (editor) editor.updateOptions({ readOnly });
  }, [readOnly]);

  useEffect(() => {
    disconnectedRef.current = disconnected;
    const provider = providerRef.current;
    if (!provider) return;
    try {
      if (disconnected) provider.disconnect();
      else provider.connect();
    } catch {
      /* ignore */
    }
  }, [disconnected]);

  useEffect(() => {
    const provider = providerRef.current;
    if (!provider) return;
    try {
      provider.awareness.setLocalStateField('user', awarenessUser(self));
    } catch {
      /* ignore */
    }
  }, [self.id, self.username, self.displayName]);

  useEffect(() => {
    monaco.editor.setTheme(theme === 'dark' ? 'eastex-dark' : 'eastex-light');
  }, [theme]);

  useEffect(() => {
    const model = modelRef.current;
    if (model && !model.isDisposed()) {
      try {
        monaco.editor.setModelLanguage(model, collabLanguageForPath(path));
      } catch {
        /* ignore */
      }
    }
  }, [path]);

  /* ------------------------------ actions + render ------------------------------ */

  const undo = useCallback(() => {
    if (readOnlyRef.current) return;
    const manager = undoRef.current;
    if (manager && manager.canUndo()) manager.undo();
  }, []);

  const redo = useCallback(() => {
    if (readOnlyRef.current) return;
    const manager = undoRef.current;
    if (manager && manager.canRedo()) manager.redo();
  }, []);

  const manager = undoRef.current;
  const canUndo = Boolean(manager && manager.canUndo()) && !readOnly;
  const canRedo = Boolean(manager && manager.canRedo()) && !readOnly;

  const connected = connState === 'connected';
  const connLabel = disconnected
    ? t('collab.editor.disconnected')
    : connected
      ? t('collab.editor.connected')
      : connState === 'connecting'
        ? t('collab.editor.reconnecting')
        : t('collab.editor.disconnected');
  const saveLabel = readOnly
    ? t('collab.editor.readonly')
    : disconnected || !connected
      ? t('collab.editor.offlineKeep')
      : !synced
        ? t('collab.editor.syncing')
        : saving
          ? t('collab.editor.saving')
          : t('collab.editor.saved');
  const editorStatus = readOnly ? connLabel + ' · ' + t('collab.editor.readonly') : connLabel;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-line bg-panel-2 px-2">
        <button
          type="button"
          data-testid="collab-undo"
          onClick={undo}
          disabled={!canUndo}
          title={t('collab.editor.undoHint')}
          aria-label={t('collab.editor.undo')}
          className="inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-[11px] font-medium text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink disabled:pointer-events-none disabled:opacity-35"
        >
          <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden xl:inline">{t('collab.editor.undo')}</span>
        </button>
        <button
          type="button"
          data-testid="collab-redo"
          onClick={redo}
          disabled={!canRedo}
          title={t('collab.editor.redoHint')}
          aria-label={t('collab.editor.redo')}
          className="inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-[11px] font-medium text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink disabled:pointer-events-none disabled:opacity-35"
        >
          <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden xl:inline">{t('collab.editor.redo')}</span>
        </button>
        <span className="ml-1 hidden min-w-0 truncate font-mono text-[10.5px] text-faint sm:inline">{path}</span>
        <span className="flex-1" />
      </div>

      <div className="relative min-h-0 min-w-0 flex-1">
        <div ref={hostRef} data-testid="collab-editor" className="collab-editor-surface collab-monaco-host" />
      </div>

      <footer className="flex h-[26px] shrink-0 items-center gap-3 border-t border-line bg-panel-2 px-3 text-[10.5px] text-muted">
        <span className="inline-flex items-center gap-1.5" data-testid="collab-editor-status" data-status={disconnected ? 'disconnected' : connState}>
          <span
            className={
              'inline-block h-1.5 w-1.5 rounded-full ' +
              (disconnected ? 'bg-danger' : connected ? 'bg-ok' : 'bg-warn collab-pulse')
            }
            aria-hidden="true"
          />
          {editorStatus}
        </span>
        <span className="flex-1" />
        <span
          className={readOnly ? 'text-warn' : connected && synced && !saving ? 'text-ok' : 'text-muted'}
          data-testid="collab-save-status"
          data-status={readOnly ? 'readonly' : disconnected || !connected ? 'offline' : !synced ? 'syncing' : saving ? 'saving' : 'saved'}
        >
          {saveLabel}
        </span>
      </footer>
    </div>
  );
});
