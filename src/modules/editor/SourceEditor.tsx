import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor, { type BeforeMount, type OnMount } from '@monaco-editor/react';
import { LoaderCircle } from 'lucide-react';
import type { Document } from '@/types';
import { useAppStore } from '@/store/useAppStore';
import { useEditorStore } from '@/store/useEditorStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { clamp } from '@/lib/format';
import { applyMonacoSetup, monaco } from './monacoSetup';
import {
  clearPendingSourceCommand,
  peekPendingSourceCommand,
  subscribeSourceCommand,
  type SourceCommand,
} from './editorBus';
import { monacoLanguageFor } from './editorUtils';
import { LiveTranslationCard } from './ai-writing/LiveTranslationCard';

interface SourceEditorProps {
  projectId: string;
  doc: Document;
  className?: string;
  /** Reports the current non-empty selection (V0.4 AI writing panel / realtime translate). */
  onSelectionChange?: (selection: { documentId: string; file: string; start: number; end: number; text: string } | null) => void;
  /** V0.6.1 floating Chinese live translation card. */
  liveTranslationEnabled?: boolean;
  /** Context-menu AI writing action on the selected text. */
  onAiAction?: (
    action: string,
    selection: { file: string; start: number; end: number; text: string },
  ) => void;
}

/** Model URI namespaced by project so two projects can both open main.tex. */
function modelPathFor(projectId: string, doc: Document): string {
  return 'inmemory://eastex/' + projectId + '/' + (doc.path || doc.id);
}

/**
 * Source mode: local Monaco editor bound to the active document.
 *
 * - Uses `path` + `keepCurrentModel` so every file keeps its own model, cursor
 *   and view state across tab switches.
 * - Content is synced from the store with a minimal diff (`executeEdits`),
 *   never `setValue`, so typing and external edits (visual write-back, table
 *   insertion, formula insertion) do not jump the cursor.
 * - Receives reveal/select commands from the internal editor bus.
 */
export function SourceEditor({ projectId, doc, className, onSelectionChange, onAiAction, liveTranslationEnabled = false }: SourceEditorProps) {
  const { t } = useI18n();
  const theme = useAppStore((state) => state.settings.theme);
  const editorSettings = useAppStore((state) => state.settings.editor);
  const updateDocument = useProjectStore((state) => state.updateDocument);
  const setCursor = useEditorStore((state) => state.setCursor);
  const cursor = useEditorStore((state) => state.cursor);
  const sourceHighlight = useEditorStore((state) => state.sourceHighlight);
  const diagnostics = useEditorStore((state) => state.compile.diagnostics);

  const [ready, setReady] = useState(false);
  const [liveSelection, setLiveSelection] = useState<{ start: number; end: number; text: string } | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const docRef = useRef(doc);
  const projectIdRef = useRef(projectId);
  docRef.current = doc;
  projectIdRef.current = projectId;
  const syncingRef = useRef(false);
  const pendingCommandRef = useRef<SourceCommand | null>(null);
  const highlightRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const insertHighlightRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const layoutHighlightRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const timersRef = useRef<number[]>([]);
  const cursorDisposableRef = useRef<monaco.IDisposable | null>(null);
  const modelDisposableRef = useRef<monaco.IDisposable | null>(null);
  const selectionDisposableRef = useRef<monaco.IDisposable | null>(null);
  const aiActionDisposablesRef = useRef<monaco.IDisposable[]>([]);
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  const onAiActionRef = useRef(onAiAction);
  onAiActionRef.current = onAiAction;

  const pathKey = modelPathFor(projectId, doc);
  const language = monacoLanguageFor(doc.language);
  const themeName = theme === 'dark' ? 'eastex-dark' : 'eastex-light';

  useEffect(() => {
    setLiveSelection(null);
  }, [doc.id]);

  const clearTimer = useCallback((timer: number) => {
    window.clearTimeout(timer);
    timersRef.current = timersRef.current.filter((item) => item !== timer);
  }, []);

  /* ----------------------------- Content sync ----------------------------- */

  const syncModelContent = useCallback((editor: monaco.editor.IStandaloneCodeEditor, content: string) => {
    const model = editor.getModel();
    if (!model) return;
    const current = model.getValue();
    if (current === content) return;
    let prefix = 0;
    const maxPrefix = Math.min(current.length, content.length);
    while (prefix < maxPrefix && current.charCodeAt(prefix) === content.charCodeAt(prefix)) prefix += 1;
    let suffix = 0;
    const maxSuffix = Math.min(current.length - prefix, content.length - prefix);
    while (
      suffix < maxSuffix &&
      current.charCodeAt(current.length - 1 - suffix) === content.charCodeAt(content.length - 1 - suffix)
    ) {
      suffix += 1;
    }
    const start = model.getPositionAt(prefix);
    const end = model.getPositionAt(current.length - suffix);
    const text = content.slice(prefix, content.length - suffix);
    syncingRef.current = true;
    try {
      editor.executeEdits('eastex-external', [
        {
          range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
          text,
          forceMoveMarkers: true,
        },
      ]);
      editor.pushUndoStop();
    } finally {
      syncingRef.current = false;
    }
  }, []);

  /* ----------------------------- Cursor tracking ----------------------------- */

  const updateCursorFromEditor = useCallback(() => {
    const editor = editorRef.current;
    const currentDoc = docRef.current;
    if (!editor || !currentDoc) return;
    const position = editor.getPosition();
    if (!position) return;
    setCursor({ documentId: currentDoc.id, line: position.lineNumber, column: position.column });
  }, [setCursor]);
  const updateCursorRef = useRef(updateCursorFromEditor);
  updateCursorRef.current = updateCursorFromEditor;

  /* ----------------------------- Bus commands ----------------------------- */

  const applyCommand = useCallback(
    (editor: monaco.editor.IStandaloneCodeEditor, model: monaco.editor.ITextModel, command: SourceCommand) => {
      if (command.kind === 'reveal-line') {
        const line = clamp(Math.floor(command.line || 1), 1, model.getLineCount());
        const column = clamp(Math.floor(command.column ?? 1), 1, model.getLineMaxColumn(line));
        editor.setPosition(new monaco.Position(line, column));
        editor.revealLineInCenter(line, monaco.editor.ScrollType.Smooth);
        editor.focus();
        highlightRef.current?.clear();
        const range = new monaco.Range(line, 1, line, Math.max(1, model.getLineMaxColumn(line)));
        highlightRef.current = editor.createDecorationsCollection([
          { range, options: { isWholeLine: true, className: 'ed-line-highlight' } },
        ]);
        const timer = window.setTimeout(() => {
          highlightRef.current?.clear();
          highlightRef.current = null;
          clearTimer(timer);
        }, 2600);
        timersRef.current.push(timer);
        return;
      }
      const length = model.getValueLength();
      const startOffset = clamp(Math.floor(command.start), 0, length);
      const endOffset = clamp(Math.floor(command.end), startOffset, length);
      const startPos = model.getPositionAt(startOffset);
      const endPos = model.getPositionAt(endOffset);
      const selection = new monaco.Selection(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column);
      editor.setSelection(selection);
      editor.revealRangeInCenterIfOutsideViewport(selection, monaco.editor.ScrollType.Smooth);
      if (command.focus !== false) {
        editor.focus();
        insertHighlightRef.current?.clear();
        insertHighlightRef.current = editor.createDecorationsCollection([
          {
            range: new monaco.Range(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column),
            options: { inlineClassName: 'ed-inserted-range' },
          },
        ]);
        const timer = window.setTimeout(() => {
          insertHighlightRef.current?.clear();
          insertHighlightRef.current = null;
          clearTimer(timer);
        }, 2200);
        timersRef.current.push(timer);
      }
    },
    [clearTimer],
  );

  const flushPendingCommand = useCallback(() => {
    const editor = editorRef.current;
    const currentDoc = docRef.current;
    if (!editor || !currentDoc) return;
    const command = pendingCommandRef.current ?? peekPendingSourceCommand(currentDoc.id);
    if (!command || command.documentId !== currentDoc.id) return;
    const model = editor.getModel();
    if (!model) return;
    const expected = monaco.Uri.parse(modelPathFor(projectIdRef.current, currentDoc)).toString();
    if (model.uri.toString() !== expected) return;
    if (model.getValue() !== currentDoc.content) return;
    pendingCommandRef.current = command;
    applyCommand(editor, model, command);
    pendingCommandRef.current = null;
    clearPendingSourceCommand(command.token);
  }, [applyCommand]);
  const flushPendingCommandRef = useRef(flushPendingCommand);
  flushPendingCommandRef.current = flushPendingCommand;

  /* ----------------------------- Layout object highlight ----------------------------- */
  /* Persistent range decoration for the object selected in Layout edit mode. Cleared
     when the store highlight is null, the active document differs, or on unmount. */
  const applyLayoutHighlight = useCallback(() => {
    const editor = editorRef.current;
    const currentDoc = docRef.current;
    layoutHighlightRef.current?.clear();
    layoutHighlightRef.current = null;
    if (!editor || !currentDoc) return;
    const highlight = useEditorStore.getState().sourceHighlight;
    if (!highlight || highlight.documentId !== currentDoc.id) return;
    const model = editor.getModel();
    if (!model) return;
    const expected = monaco.Uri.parse(modelPathFor(projectIdRef.current, currentDoc)).toString();
    if (model.uri.toString() !== expected) return;
    const length = model.getValueLength();
    const start = clamp(Math.floor(highlight.start), 0, length);
    const end = clamp(Math.floor(highlight.end), start, length);
    if (end <= start) return;
    const startPos = model.getPositionAt(start);
    const endPos = model.getPositionAt(end);
    const range = new monaco.Range(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column);
    layoutHighlightRef.current = editor.createDecorationsCollection([
      { range, options: { inlineClassName: 'ed-layout-range' } },
    ]);
    editor.revealRangeInCenterIfOutsideViewport(range, monaco.editor.ScrollType.Smooth);
  }, []);
  const applyLayoutHighlightRef = useRef(applyLayoutHighlight);
  applyLayoutHighlightRef.current = applyLayoutHighlight;

  /* ----------------------------- Selection / AI context menu ----------------------------- */

  const emitSelection = useCallback((editor: monaco.editor.IStandaloneCodeEditor) => {
    const currentDoc = docRef.current;
    const callback = onSelectionChangeRef.current;
    if (!currentDoc) return;
    const model = editor.getModel();
    const selection = editor.getSelection();
    if (!model || !selection || selection.isEmpty()) {
      setLiveSelection(null);
      callback?.(null);
      return;
    }
    const expected = monaco.Uri.parse(modelPathFor(projectIdRef.current, currentDoc)).toString();
    if (model.uri.toString() !== expected) {
      setLiveSelection(null);
      return;
    }
    const start = model.getOffsetAt(selection.getStartPosition());
    const end = model.getOffsetAt(selection.getEndPosition());
    if (end <= start) {
      setLiveSelection(null);
      callback?.(null);
      return;
    }
    const text = model.getValueInRange(selection);
    setLiveSelection({ start, end, text });
    callback?.({
      documentId: currentDoc.id,
      file: currentDoc.path,
      start,
      end,
      text,
    });
  }, []);
  const emitSelectionRef = useRef(emitSelection);
  emitSelectionRef.current = emitSelection;

  /* ----------------------------- Editor events ----------------------------- */

  const handleChange = useCallback(
    (value: string | undefined) => {
      if (syncingRef.current) return;
      const currentDoc = docRef.current;
      if (!currentDoc || value === undefined) return;
      if (value === currentDoc.content) return;
      updateDocument(currentDoc.id, { content: value });
    },
    [updateDocument],
  );

  const handleMount: OnMount = useCallback(
    (editor) => {
      editorRef.current = editor;
      setReady(true);
      cursorDisposableRef.current?.dispose();
      modelDisposableRef.current?.dispose();
      cursorDisposableRef.current = editor.onDidChangeCursorPosition((event) => {
        const currentDoc = docRef.current;
        if (!currentDoc) return;
        setCursor({ documentId: currentDoc.id, line: event.position.lineNumber, column: event.position.column });
      });
      selectionDisposableRef.current?.dispose();
      selectionDisposableRef.current = editor.onDidChangeCursorSelection(() => {
        emitSelectionRef.current(editor);
      });
      for (const disposable of aiActionDisposablesRef.current) {
        try {
          disposable.dispose();
        } catch {
          /* ignore */
        }
      }
      const aiActions = ['translate', 'polish', 'grammar', 'concise', 'expand', 'terminology', 'abstract', 'logic', 'tone', 'compare', 'explain'];
      aiActionDisposablesRef.current = aiActions.map((action, index) =>
        editor.addAction({
          id: 'eastex.ai-writing.' + action,
          label: t('editor.aiWriting.action.' + action),
          contextMenuGroupId: '1_modification',
          contextMenuOrder: 30 + index,
          precondition: 'editorHasSelection',
          run: (ed) => {
            const model = ed.getModel();
            const selection = ed.getSelection();
            const currentDoc = docRef.current;
            if (!model || !selection || selection.isEmpty() || !currentDoc) return;
            const start = model.getOffsetAt(selection.getStartPosition());
            const end = model.getOffsetAt(selection.getEndPosition());
            if (end <= start) return;
            onAiActionRef.current?.(action, {
              file: currentDoc.path,
              start,
              end,
              text: model.getValueInRange(selection),
            });
          },
        }),
      );
      modelDisposableRef.current = editor.onDidChangeModel(() => {
        const timer = window.setTimeout(() => {
          clearTimer(timer);
          updateCursorRef.current();
          flushPendingCommandRef.current();
          applyLayoutHighlightRef.current();
          emitSelectionRef.current(editor);
        }, 0);
        timersRef.current.push(timer);
      });
      const active = editor.getModel();
      if (active) syncModelContent(editor, docRef.current.content);
      const timer = window.setTimeout(() => {
        clearTimer(timer);
        flushPendingCommandRef.current();
        applyLayoutHighlightRef.current();
        emitSelectionRef.current(editor);
      }, 0);
      timersRef.current.push(timer);
    },
    [clearTimer, setCursor, syncModelContent, t],
  );

  const handleBeforeMount: BeforeMount = useCallback(() => {
    applyMonacoSetup();
  }, []);

  /* Subscribe to reveal/select commands from the workspace. */
  useEffect(() => {
    const unsubscribe = subscribeSourceCommand((command) => {
      const currentDoc = docRef.current;
      if (!currentDoc || command.documentId !== currentDoc.id) return;
      pendingCommandRef.current = command;
      flushPendingCommandRef.current();
    });
    return unsubscribe;
  }, []);

  /* Sync external store updates into the active Monaco model (minimal diff). */
  useEffect(() => {
    if (!ready) return;
    const editor = editorRef.current;
    if (!editor) return;
    const model = editor.getModel();
    if (!model) return;
    const expected = monaco.Uri.parse(pathKey).toString();
    if (model.uri.toString() !== expected) return;
    syncModelContent(editor, doc.content);
    flushPendingCommandRef.current();
    emitSelectionRef.current(editor);
  }, [doc.content, doc.id, pathKey, ready, syncModelContent]);

  /* Re-apply (or clear) the layout object highlight when selection, file or content changes. */
  useEffect(() => {
    if (!ready) return;
    applyLayoutHighlightRef.current();
  }, [sourceHighlight, doc.id, doc.content, pathKey, ready]);

  /* After a path switch settles, sync content / cursor / pending commands. */
  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => {
      clearTimer(timer);
      const editor = editorRef.current;
      if (!editor) return;
      const model = editor.getModel();
      if (model && model.uri.toString() === monaco.Uri.parse(pathKey).toString()) {
        syncModelContent(editor, docRef.current.content);
        updateCursorRef.current();
        flushPendingCommandRef.current();
        applyLayoutHighlightRef.current();
      }
    }, 0);
    timersRef.current.push(timer);
    return () => clearTimer(timer);
  }, [doc.id, pathKey, ready, clearTimer, syncModelContent]);

  /* Monaco diagnostics markers for the active document (reliable locations only). */
  useEffect(() => {
    if (!ready) return;
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!model) return;
    if (model.uri.toString() !== monaco.Uri.parse(pathKey).toString()) return;
    const markers: monaco.editor.IMarkerData[] = [];
    for (const diagnostic of diagnostics) {
      if (!diagnostic.reliable || !diagnostic.file || !diagnostic.line) continue;
      if (diagnostic.file !== doc.path) continue;
      const line = clamp(Math.floor(diagnostic.line), 1, model.getLineCount());
      markers.push({
        severity: diagnostic.severity === 'error' ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
        startLineNumber: line,
        startColumn: 1,
        endLineNumber: line,
        endColumn: Math.max(1, model.getLineMaxColumn(line)),
        message: diagnostic.message,
        source: 'EasyTex LaTeX',
        code: diagnostic.category,
      });
    }
    monaco.editor.setModelMarkers(model, 'eastex-latex', markers);
  }, [diagnostics, doc.path, ready, pathKey]);

  /* Cleanup on unmount. */
  useEffect(() => {
    return () => {
      try {
        const model = editorRef.current?.getModel();
        if (model) monaco.editor.setModelMarkers(model, 'eastex-latex', []);
      } catch {
        /* ignore */
      }
      cursorDisposableRef.current?.dispose();
      modelDisposableRef.current?.dispose();
      selectionDisposableRef.current?.dispose();
      selectionDisposableRef.current = null;
      for (const disposable of aiActionDisposablesRef.current) {
        try {
          disposable.dispose();
        } catch {
          /* ignore */
        }
      }
      aiActionDisposablesRef.current = [];
      try {
        onSelectionChangeRef.current?.(null);
      } catch {
        /* ignore */
      }
      highlightRef.current?.clear();
      insertHighlightRef.current?.clear();
      layoutHighlightRef.current?.clear();
      layoutHighlightRef.current = null;
      for (const timer of timersRef.current) window.clearTimeout(timer);
      timersRef.current = [];
      editorRef.current = null;
      setReady(false);
    };
  }, []);

  const options = useMemo<monaco.editor.IStandaloneEditorConstructionOptions>(
    () => ({
      fontSize: editorSettings.fontSize,
      fontFamily: editorSettings.fontFamily,
      fontLigatures: true,
      tabSize: editorSettings.tabSize,
      insertSpaces: true,
      wordWrap: editorSettings.wordWrap ? 'on' : 'off',
      lineNumbers: editorSettings.lineNumbers ? 'on' : 'off',
      minimap: { enabled: editorSettings.minimap },
      highlightActiveLine: editorSettings.highlightActiveLine,
      highlightActiveLineGutter: editorSettings.highlightActiveLine,
      automaticLayout: true,
      scrollBeyondLastLine: false,
      scrollBeyondLastColumn: 4,
      smoothScrolling: true,
      cursorBlinking: 'smooth',
      cursorSmoothCaretAnimation: 'on',
      renderLineHighlight: 'line',
      padding: { top: 10, bottom: 20 },
      scrollbar: { verticalScrollbarSize: 9, horizontalScrollbarSize: 9, useShadows: false },
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      glyphMargin: false,
      folding: true,
      lineNumbersMinChars: 3,
      renderWhitespace: 'selection',
      guides: { indentation: false, bracketPairs: false },
      bracketPairColorization: { enabled: false },
      stickyScroll: { enabled: false },
      fixedOverflowWidgets: true,
      quickSuggestions: false,
      suggestOnTriggerCharacters: false,
      acceptSuggestionOnEnter: 'off',
      occurrencesHighlight: 'off',
      selectionHighlight: false,
      matchBrackets: 'near',
      contextmenu: true,
      mouseWheelZoom: false,
      roundedSelection: false,
      autoClosingBrackets: 'languageDefined',
      autoClosingQuotes: 'languageDefined',
      autoSurround: 'languageDefined',
      tabCompletion: 'off',
      wordBasedSuggestions: 'off',
    }),
    [editorSettings],
  );

  return (
    <div
      data-testid="source-editor"
      data-document-id={doc.id}
      className={cn('ed-source relative h-full min-h-0 min-w-0 flex-1 overflow-hidden', className)}
    >
      <Editor
        height="100%"
        width="100%"
        path={pathKey}
        defaultPath={pathKey}
        defaultValue={doc.content}
        defaultLanguage={language}
        language={language}
        theme={themeName}
        keepCurrentModel
        saveViewState
        options={options}
        beforeMount={handleBeforeMount}
        onMount={handleMount}
        onChange={handleChange}
        loading={
          <div className="flex h-full items-center justify-center gap-2 text-[12px] text-muted">
            <LoaderCircle className="h-4 w-4 animate-spin-slow" aria-hidden="true" />
            {t('editor.source.loading')}
          </div>
        }
      />
      {liveTranslationEnabled ? (
        <LiveTranslationCard
          projectId={projectId}
          file={doc.path}
          content={doc.content}
          selection={liveSelection}
          cursor={cursor && cursor.documentId === doc.id ? { line: cursor.line, column: cursor.column } : null}
          onClose={() => useAppStore.getState().updateSettings({ ai: { realtimeTranslate: false } })}
        />
      ) : null}
    </div>
  );
}
