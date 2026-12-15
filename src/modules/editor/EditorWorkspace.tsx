import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Info,
  Redo2,
  RefreshCw,
  SlidersHorizontal,
  Table2,
  Undo2,
  X,
  FileText,
} from 'lucide-react';
import { Button, EmptyState, Modal } from '@/components/ui';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useEditorStore } from '@/store/useEditorStore';
import { useRuntimeStore } from '@/store/useRuntimeStore';
import { toastError, toastSuccess, toastWarning } from '@/store/useToastStore';
import { useI18n } from '@/i18n';
import { isEditableTarget, matchesShortcut } from '@/lib/shortcuts';
import { ensureProjectEditorTabs, findMainDocument } from '@/lib/sourceInsert';
import { openDocumentTab, openEditorAtLine, openLayoutTab, openTableTab } from '@/lib/navigation';
import { saveAllWithToast } from '@/lib/editorActions';
import { runDemoCompile, type CompileInput } from '@/services/compiler';
import { getSourceMappingService } from '@/services/sourceMapping';
import { errorMessage } from '@/services/localServiceClient';
import { cn } from '@/lib/cn';
import { dispatchAiCopilot, dispatchAiWriting } from '@/lib/eventBridge';
import { cancelLocalCompile, loadLatestCompile, refreshCompileStaleness, runLocalCompile } from '@/lib/compileController';
import { getProjectTrust, hydrateProjectFiles, subscribeFileSync } from '@/lib/projectFiles';
import type { EditorUiState, LatexDiagnostic, WorkspaceTab } from '@/types';
import { EditorTabs } from './EditorTabs';
import { EditorToolbar } from './EditorToolbar';
import { SourceEditor } from './SourceEditor';
import { VisualEditor } from './VisualEditor';
import { SplitView } from './SplitView';
import { PreviewPane } from './PreviewPane';
import type { PdfSyncTarget } from './RealPdfPreview';
import { CompileLogPanel } from './CompileLogPanel';
import { FindReplaceBar } from './FindReplaceBar';
import { FormulaModal } from './FormulaModal';
import { BilingualModal } from './BilingualModal';
import { FigureLayoutStudio } from './FigureLayoutStudio';
import { SmartTable } from './smart-table/SmartTable';
import { SourceTableEditor } from './smart-table/SourceTableEditor';
import { useVisualLayout } from './visual/useVisualLayout';
import { PaperLayoutInspector } from './visual/PaperLayoutInspector';
import { TrialPanel } from './visual/TrialPanel';
import { VisualDiffModal } from './visual/VisualDiffModal';
import { LayoutConflictModal } from './visual/LayoutConflictModal';
import { AIWritingPanel, type AiWritingInitial, type AiWritingSelection } from './ai-writing/AIWritingPanel';
import {
  emitSourceCommand,
  subscribeEditorActions,
  type EditorActionName,
} from './editorBus';
import {
  endDocumentInsertionOffset,
  escapeProseForLatex,
  insertSnippetAtOffset,
  offsetFromLineColumn,
  replaceTableMarkerBlock,
  tableMarkerKeyFromLatex,
} from './editorUtils';
import './editor.css';
import './preview.css';
import './modals.css';
import './layout.css';
import './visual/visual.css';

type EditorMode = EditorUiState['mode'];

/**
 * EasyTex Editor workspace — the center pane of the Paper Editor module.
 *
 * Owns the document tab bar, toolbar, source/visual/split views, demo PDF
 * preview, compile log dock, find & replace, formula & bilingual modals and
 * the figure layout studio. The lead's left sidebar handles the file tree and
 * the global AI panel sits on the right; this component coordinates with both
 * through the shared stores and the editor command bus.
 */
export default function EditorWorkspace() {
  const { t } = useI18n();

  /* ----------------------------- Store state ----------------------------- */
  const activeProjectId = useAppStore((state) => state.activeProjectId);
  const activeModule = useAppStore((state) => state.activeModule);
  const editorTabs = useAppStore((state) => state.editorTabs);
  const editorActiveTab = useAppStore((state) => state.editorActiveTab);
  const editorUi = useAppStore((state) => state.editorUi);
  const setEditorUi = useAppStore((state) => state.setEditorUi);
  const openEditorTab = useAppStore((state) => state.openEditorTab);
  const closeEditorTab = useAppStore((state) => state.closeEditorTab);
  const setActiveEditorTab = useAppStore((state) => state.setActiveEditorTab);

  const projects = useProjectStore((state) => state.projects);
  const documents = useProjectStore((state) => state.documents);
  const tables = useProjectStore((state) => state.tables);
  const figures = useProjectStore((state) => state.figures);
  const references = useProjectStore((state) => state.references);
  const updateDocument = useProjectStore((state) => state.updateDocument);

  const insertRequest = useEditorStore((state) => state.insertRequest);
  const revealRequest = useEditorStore((state) => state.revealRequest);
  const compile = useEditorStore((state) => state.compile);
  const setCompile = useEditorStore((state) => state.setCompile);
  const appendCompileLog = useEditorStore((state) => state.appendCompileLog);
  const consumeInsert = useEditorStore((state) => state.consumeInsert);
  const consumeReveal = useEditorStore((state) => state.consumeReveal);

  const [formulaOpen, setFormulaOpen] = useState(false);
  const [bilingualOpen, setBilingualOpen] = useState(false);
  const [syncTarget, setSyncTarget] = useState<PdfSyncTarget | null>(null);
  const [reverseBusy, setReverseBusy] = useState(false);
  const [trustOpen, setTrustOpen] = useState(false);
  /** V0.3 pane maximize: split (none) / source only / PDF only. */
  const [maximize, setMaximize] = useState<'none' | 'source' | 'pdf'>('none');
  /** V0.4 AI writing drawer */
  const [aiWritingOpen, setAiWritingOpen] = useState(false);
  const [aiWritingInitial, setAiWritingInitial] = useState<AiWritingInitial | null>(null);
  const [aiSelection, setAiSelection] = useState<AiWritingSelection | null>(null);
  const pendingCompileRef = useRef<{ force: boolean } | null>(null);
  const autoCompileTimerRef = useRef<number | null>(null);
  const stalenessTimerRef = useRef<number | null>(null);
  const syncNonceRef = useRef(0);

  /* ----------------------------- Derived data ----------------------------- */
  const project = useMemo(() => projects.find((item) => item.id === activeProjectId) ?? null, [projects, activeProjectId]);
  const projectDocs = useMemo(() => documents.filter((doc) => doc.projectId === activeProjectId), [documents, activeProjectId]);
  const projectTables = useMemo(() => tables.filter((table) => table.projectId === activeProjectId), [tables, activeProjectId]);
  const projectFigures = useMemo(() => figures.filter((figure) => figure.projectId === activeProjectId), [figures, activeProjectId]);
  const projectReferences = useMemo(() => references.filter((ref) => ref.projectId === activeProjectId), [references, activeProjectId]);
  const mainDoc = useMemo(() => findMainDocument(activeProjectId, projectDocs), [activeProjectId, projectDocs]);

  const tabs = editorTabs[activeProjectId] ?? [];
  const activeTabId = editorActiveTab[activeProjectId] ?? '';
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const activeFileDoc = activeTab?.kind === 'file' ? projectDocs.find((doc) => doc.id === activeTab.fileId) ?? null : null;
  const activeTable = activeTab?.kind === 'table' ? projectTables.find((table) => table.id === activeTab.tableId) ?? null : null;

  const editorMode: EditorMode = editorUi.mode;
  const findOpen = editorUi.findOpen;
  const compileOpen = editorUi.compileOpen;
  const compiling = compile.status === 'compiling';
  const hasFileTab = Boolean(activeFileDoc);
  const tableActive = activeTab?.kind === 'table';
  const layoutActive = activeTab?.kind === 'layout';

  /* ----------------------------- Refs ----------------------------- */
  const processedInsertRef = useRef(0);
  const processedRevealRef = useRef(0);
  const compileRunRef = useRef(0);
  const suppressFindCloseRef = useRef(false);
  const prevFindOpenRef = useRef(false);
  const prevProjectRef = useRef(activeProjectId);
  const openFindRef = useRef<() => void>(() => undefined);
  const triggerCompileRef = useRef<(force?: boolean) => Promise<void>>(async () => undefined);
  const aiNonceRef = useRef(0);
  const aiAutoHiddenRef = useRef(false);
  const aiWritingOpenRef = useRef(false);
  aiWritingOpenRef.current = aiWritingOpen;
  const aiSelectionRef = useRef<AiWritingSelection | null>(null);
  aiSelectionRef.current = aiSelection;
  const activeProjectIdRef = useRef(activeProjectId);
  activeProjectIdRef.current = activeProjectId;
  const activeFileDocRef = useRef(activeFileDoc);
  activeFileDocRef.current = activeFileDoc;
  const maximizeRef = useRef(maximize);
  maximizeRef.current = maximize;
  const closeAiWritingRef = useRef<() => void>(() => undefined);
  const openAiWritingRef = useRef<(detail?: Partial<AiWritingInitial>) => void>(() => undefined);
  const handleAiAppliedRef = useRef<(detail: unknown) => void>(() => undefined);

  /* ----------------------------- Tab lifecycle ----------------------------- */

  useEffect(() => {
    ensureProjectEditorTabs(activeProjectId);
  }, [activeProjectId]);

  /* Validate the persisted active tab and fall back to main.tex. */
  useEffect(() => {
    if (tabs.length === 0) return;
    if (activeTabId && tabs.some((tab) => tab.id === activeTabId)) return;
    const main = findMainDocument(activeProjectId, projectDocs);
    const fallback =
      tabs.find((tab) => tab.kind === 'file' && (tab.fileId === main?.id || tab.closable === false)) ?? tabs[0];
    if (fallback) setActiveEditorTab(activeProjectId, fallback.id);
  }, [activeProjectId, activeTabId, projectDocs, setActiveEditorTab, tabs]);

  const handleOpenMain = useCallback(() => {
    if (!mainDoc) return;
    openDocumentTab(activeProjectId, mainDoc.id);
  }, [activeProjectId, mainDoc]);

  const handleCloseTab = useCallback(
    (tab: WorkspaceTab) => {
      if (tab.closable === false) return;
      const main = findMainDocument(activeProjectId, projectDocs);
      const fallbackTab: WorkspaceTab = main
        ? { id: 'file:' + main.id, kind: 'file', fileId: main.id, closable: false }
        : { id: 'layout', kind: 'layout', closable: true };
      closeEditorTab(activeProjectId, tab.id, fallbackTab);
    },
    [activeProjectId, closeEditorTab, projectDocs],
  );

  /* Close editor-local modals/find when switching projects. */
  useEffect(() => {
    if (prevProjectRef.current === activeProjectId) return;
    prevProjectRef.current = activeProjectId;
    setFormulaOpen(false);
    setBilingualOpen(false);
    setMaximize('none');
    if (aiWritingOpenRef.current) closeAiWritingRef.current();
    suppressFindCloseRef.current = false;
    setEditorUi({ findOpen: false });
  }, [activeProjectId, setEditorUi]);

  /** Reveal source on demand: restore from maximized PDF and ensure split mode. */
  const ensureSourceVisible = useCallback(() => {
    setMaximize((current) => (current === 'pdf' ? 'none' : current));
    if (useAppStore.getState().editorUi.mode !== 'split') setEditorUi({ mode: 'split' });
  }, [setEditorUi]);

  /* ----------------------------- Find & replace ----------------------------- */

  const closeFind = useCallback(() => {
    setEditorUi({ findOpen: false });
  }, [setEditorUi]);

  const openFind = useCallback(() => {
    const appNow = useAppStore.getState();
    const docsNow = useProjectStore.getState().documents.filter((doc) => doc.projectId === activeProjectId);
    const targetDoc = activeFileDoc ?? findMainDocument(activeProjectId, docsNow);
    if (!targetDoc) {
      toastWarning(t('editor.find.notAvailable'));
      return;
    }
    ensureProjectEditorTabs(activeProjectId);
    if (activeTab?.kind !== 'file' || activeFileDoc?.id !== targetDoc.id) {
      suppressFindCloseRef.current = true;
      openDocumentTab(activeProjectId, targetDoc.id);
    }
    const nextMode: EditorMode = appNow.editorUi.mode === 'visual' ? 'split' : appNow.editorUi.mode;
    setEditorUi({ findOpen: true, mode: nextMode });
  }, [activeFileDoc, activeProjectId, activeTab, setEditorUi, t]);

  /* External findOpen=true (menu / sidebar / status bar): open a file tab and
     switch visual → split so the find bar always has a source target. */
  useEffect(() => {
    const wasOpen = prevFindOpenRef.current;
    prevFindOpenRef.current = findOpen;
    if (!findOpen || activeModule !== 'editor') return;
    if (activeTab?.kind === 'file' && activeFileDoc) {
      suppressFindCloseRef.current = false;
      if (editorMode === 'visual') setEditorUi({ mode: 'split' });
      return;
    }
    if (wasOpen) return;
    const docsNow = useProjectStore.getState().documents.filter((doc) => doc.projectId === activeProjectId);
    const targetDoc = findMainDocument(activeProjectId, docsNow);
    if (!targetDoc) {
      setEditorUi({ findOpen: false });
      return;
    }
    ensureProjectEditorTabs(activeProjectId);
    suppressFindCloseRef.current = true;
    openDocumentTab(activeProjectId, targetDoc.id);
    if (useAppStore.getState().editorUi.mode === 'visual') setEditorUi({ mode: 'split' });
  }, [activeFileDoc, activeModule, activeProjectId, activeTab, editorMode, findOpen, setEditorUi]);

  /* If the user moves to a non-file tab while find is open, close the bar. */
  useEffect(() => {
    if (!findOpen) {
      suppressFindCloseRef.current = false;
      return;
    }
    if (!activeTab || activeTab.kind === 'file') {
      if (activeTab?.kind === 'file') suppressFindCloseRef.current = false;
      return;
    }
    if (suppressFindCloseRef.current) {
      suppressFindCloseRef.current = false;
      return;
    }
    setEditorUi({ findOpen: false });
  }, [activeTab, findOpen, setEditorUi]);

  /* ----------------------------- Mode, table, layout ----------------------------- */

  const handleModeChange = useCallback(
    (next: EditorMode) => {
      if (next === 'visual' && useAppStore.getState().editorUi.findOpen) {
        setEditorUi({ mode: next, findOpen: false });
      } else {
        setEditorUi({ mode: next });
      }
    },
    [setEditorUi],
  );

  const handleOpenTable = useCallback(() => {
    const tablesNow = useProjectStore.getState().tables.filter((table) => table.projectId === activeProjectId);
    const preferred = tablesNow.find((table) => table.id === useAppStore.getState().editorUi.selectedTableId) ?? tablesNow[0];
    if (!preferred) {
      toastWarning(t('editor.toolbar.tableUnavailable'));
      return;
    }
    openTableTab(activeProjectId, preferred.id);
  }, [activeProjectId, t]);

  const handleOpenLayout = useCallback(() => {
    openLayoutTab(activeProjectId);
  }, [activeProjectId]);

  /* ----------------------------- Save ----------------------------- */

  const handleSave = useCallback(() => {
    void (async () => {
      const ok = await saveAllWithToast();
      if (ok) {
        useProjectStore.getState().updateProject(activeProjectId, { updatedAt: new Date().toISOString() });
      }
    })();
  }, [activeProjectId]);

  /* ----------------------------- Compile flow ----------------------------- */

  const triggerCompile = useCallback(
    async (force = false) => {
      if (useEditorStore.getState().compile.status === 'compiling') return;
      const projectNow = useProjectStore.getState().projects.find((item) => item.id === activeProjectId);
      if (!projectNow) return;
      if (getProjectTrust(projectNow) === 'untrusted') {
        pendingCompileRef.current = { force };
        setTrustOpen(true);
        return;
      }
      await runLocalCompile(activeProjectId, { force, notify: true });
    },
    [activeProjectId],
  );
  triggerCompileRef.current = triggerCompile;
  openFindRef.current = openFind;

  /* ----------------------------- V0.3 visual layout controller ----------------------------- */

  const visual = useVisualLayout({
    projectId: activeProjectId,
    projectDocs,
    mainDocId: mainDoc?.id ?? null,
    activeTabKind: activeTab?.kind ?? null,
    editorMode,
    onEnsureSourceVisible: ensureSourceVisible,
    onRecompile: () => {
      void triggerCompileRef.current(false);
    },
  });

  const handleMaximizeSource = useCallback(() => {
    if (visual.interactionMode === 'layout') visual.exitLayout();
    setEditorUi({ mode: 'split' });
    setMaximize('source');
  }, [setEditorUi, visual]);

  const handleMaximizePdf = useCallback(() => {
    setEditorUi({ mode: 'split' });
    setMaximize('pdf');
  }, [setEditorUi]);

  const handleRestoreMaximize = useCallback(() => setMaximize('none'), []);

  /* Maximize only applies to an active file tab in split mode. */
  useEffect(() => {
    if (maximize === 'none') return;
    if (activeTab?.kind !== 'file' || editorMode !== 'split') setMaximize('none');
  }, [activeTab?.kind, editorMode, maximize]);

  /* Layout editing needs the PDF pane, so maximizing source exits layout mode. */
  useEffect(() => {
    if (visual.interactionMode === 'layout' && maximize === 'source') setMaximize('none');
  }, [maximize, visual.interactionMode]);

  /* ----------------------------- V0.4 AI writing & compile-fix ----------------------------- */

  const handleEditorSelection = useCallback(
    (selection: { documentId: string; file: string; start: number; end: number; text: string } | null) => {
      setAiSelection(
        selection
          ? { file: selection.file, start: selection.start, end: selection.end, text: selection.text }
          : null,
      );
    },
    [],
  );

  const locateAiSource = useCallback(
    (file: string, start: number, end: number) => {
      const pid = activeProjectIdRef.current;
      const docsNow = useProjectStore.getState().documents;
      const doc = docsNow.find((item) => item.projectId === pid && item.path === file);
      if (!doc) return;
      openDocumentTab(pid, doc.id);
      if (maximizeRef.current === 'pdf') setMaximize('none');
      if (useAppStore.getState().editorUi.mode === 'visual') setEditorUi({ mode: 'split' });
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          emitSourceCommand({ kind: 'select-range', documentId: doc.id, start, end, focus: true });
        });
      });
    },
    [setEditorUi],
  );

  const openAiWriting = useCallback(
    (detail?: Partial<AiWritingInitial>) => {
      const pid = activeProjectIdRef.current;
      if (visual.interactionMode === 'layout') visual.exitLayout();
      const docsNow = useProjectStore.getState().documents.filter((item) => item.projectId === pid);
      const initialFile = detail?.file ?? detail?.diagnostic?.file;
      let doc = activeFileDocRef.current;
      if (initialFile) {
        const found = docsNow.find((item) => item.path === initialFile);
        if (found) {
          doc = found;
          if (detail?.diagnostic?.line && detail.diagnostic.line > 0) {
            openEditorAtLine(pid, found.id, detail.diagnostic.line);
          } else {
            openDocumentTab(pid, found.id);
          }
        }
      }
      if (!doc) {
        const main = findMainDocument(pid, docsNow);
        if (main) {
          doc = main;
          openDocumentTab(pid, main.id);
        }
      }
      const app = useAppStore.getState();
      if (app.editorUi.mode === 'visual') app.setEditorUi({ mode: 'split' });
      if (maximizeRef.current === 'pdf') setMaximize('none');
      if (app.layout.aiOpen) {
        aiAutoHiddenRef.current = true;
        app.toggleAi(false);
      }
      aiNonceRef.current += 1;
      const nonce = aiNonceRef.current;
      const nextInitial: AiWritingInitial = {
        ...(detail ?? {}),
        nonce,
        ...(initialFile && !detail?.file ? { file: initialFile } : {}),
      };
      setAiWritingInitial(nextInitial);
      setAiWritingOpen(true);
      let sel: AiWritingSelection | null = null;
      if (detail?.file && typeof detail.start === 'number' && typeof detail.end === 'number' && typeof detail.text === 'string') {
        sel = {
          file: detail.file,
          start: detail.start,
          end: detail.end,
          text: detail.text,
          ...(detail.objectId ? { objectId: detail.objectId } : {}),
        };
      } else if (detail?.text && detail.file) {
        const start = detail.start ?? 0;
        sel = {
          file: detail.file,
          start,
          end: detail.end ?? start + detail.text.length,
          text: detail.text,
          ...(detail.objectId ? { objectId: detail.objectId } : {}),
        };
      }
      setAiSelection(sel);
      if (detail?.file && typeof detail.start === 'number' && typeof detail.end === 'number') {
        const targetDoc = docsNow.find((item) => item.path === detail.file);
        if (targetDoc) {
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
              emitSourceCommand({
                kind: 'select-range',
                documentId: targetDoc.id,
                start: detail.start as number,
                end: detail.end as number,
                focus: false,
              });
            });
          });
        }
      }
    },
    [visual],
  );
  openAiWritingRef.current = openAiWriting;

  const closeAiWriting = useCallback(() => {
    setAiWritingOpen(false);
    setAiWritingInitial(null);
    setAiSelection(null);
    if (aiAutoHiddenRef.current) {
      aiAutoHiddenRef.current = false;
      const app = useAppStore.getState();
      if (!app.layout.aiOpen) app.toggleAi(true);
    }
  }, []);
  closeAiWritingRef.current = closeAiWriting;

  const toggleAiWriting = useCallback(() => {
    if (aiWritingOpenRef.current) closeAiWriting();
    else openAiWriting();
  }, [closeAiWriting, openAiWriting]);

  const handleEditorAiAction = useCallback(
    (action: string, selection: { file: string; start: number; end: number; text: string }) => {
      openAiWriting({
        action,
        file: selection.file,
        start: selection.start,
        end: selection.end,
        text: selection.text,
        autoRun: false,
      });
    },
    [openAiWriting],
  );

  const handleAiApplied = useCallback(
    async (detail: unknown) => {
      const payload = (detail ?? {}) as { projectId?: string; planId?: string; response?: unknown; plan?: unknown };
      const pid = payload.projectId;
      if (!pid) return;
      const dirty = useRuntimeStore.getState().dirtyFiles;
      if (dirty > 0) {
        useEditorStore.getState().setCompile({ stale: true });
        toastWarning(
          t('editor.aiWriting.applied.localEditsTitle'),
          t('editor.aiWriting.applied.localEditsDesc'),
        );
        return;
      }
      try {
        await hydrateProjectFiles(pid);
        if (pid !== activeProjectIdRef.current) return;
        await refreshCompileStaleness(pid);
        await loadLatestCompile(pid);
      } catch (err) {
        toastWarning(t('editor.aiWriting.applied.refreshFailed'), errorMessage(err));
      }
    },
    [t],
  );
  handleAiAppliedRef.current = handleAiApplied;

  const handleProblemAiAssist = useCallback((diagnostic: LatexDiagnostic) => {
    /* ProblemsPanel/editor dispatch ONLY eastex:ai-writing (never ai-compile-assist,
       which AIAssistant owns) to avoid double-open. */
    dispatchAiWriting({
      ...(diagnostic.file ? { file: diagnostic.file } : {}),
      diagnostic: {
        message: diagnostic.message,
        ...(diagnostic.file ? { file: diagnostic.file } : {}),
        ...(typeof diagnostic.line === 'number' ? { line: diagnostic.line } : {}),
        ...(diagnostic.raw ? { raw: diagnostic.raw } : {}),
        severity: diagnostic.severity,
        category: diagnostic.category,
      },
      compileAssist: true,
      autoRun: true,
    });
  }, []);

  const handleAskCopilot = useCallback(
    (prompt: string, selection: AiWritingSelection | null) => {
      dispatchAiCopilot({
        ...(prompt ? { prompt } : {}),
        mode: 'agent',
        ...(selection
          ? {
              selection: {
                file: selection.file,
                start: selection.start,
                end: selection.end,
                text: selection.text,
                ...(selection.objectId ? { objectId: selection.objectId } : {}),
              },
            }
          : {}),
        autoSend: false,
      });
    },
    [],
  );

  /* Listen for cross-module AI writing requests and applied-plan notifications. */
  useEffect(() => {
    const onWriting = (event: Event) => {
      const detail = (event as CustomEvent).detail as Partial<AiWritingInitial> | undefined;
      if (!detail) return;
      if (useAppStore.getState().activeModule !== 'editor') return;
      openAiWritingRef.current(detail);
    };
    const onApplied = (event: Event) => {
      void handleAiAppliedRef.current((event as CustomEvent).detail);
    };
    window.addEventListener('eastex:ai-writing', onWriting);
    window.addEventListener('eastex:ai-applied', onApplied);
    return () => {
      window.removeEventListener('eastex:ai-writing', onWriting);
      window.removeEventListener('eastex:ai-applied', onApplied);
    };
  }, []);

  /* The drawing panel and visual layout editing are mutually exclusive; close the
     panel when the user enters layout mode or moves to a non-file tab. */
  useEffect(() => {
    if (!aiWritingOpen) return;
    if (visual.interactionMode === 'layout') {
      closeAiWriting();
      return;
    }
    if (activeTab && activeTab.kind !== 'file') closeAiWriting();
  }, [activeTab, aiWritingOpen, closeAiWriting, visual.interactionMode]);

  const handleConfirmTrust = useCallback(() => {
    setTrustOpen(false);
    useProjectStore.getState().updateProject(activeProjectId, { trust: 'trusted' });
    const pending = pendingCompileRef.current;
    pendingCompileRef.current = null;
    void triggerCompileRef.current(pending?.force ?? false);
  }, [activeProjectId]);

  const handleCancelTrust = useCallback(() => {
    setTrustOpen(false);
    pendingCompileRef.current = null;
  }, []);

  const handleCloseCompile = useCallback(() => {
    setEditorUi({ compileOpen: false });
  }, [setEditorUi]);

  const handleClearCompile = useCallback(() => {
    const current = useEditorStore.getState().compile;
    if (current.status === 'compiling') return;
    if (current.compileSource === 'local' && current.pdfJobId) {
      // Keep the real PDF + build status; only clear log/problem output.
      useEditorStore.getState().setCompile({
        logs: [],
        diagnostics: [],
        errors: 0,
        warnings: 0,
        cached: false,
        dockTab: 'log',
      });
    } else {
      useEditorStore.getState().resetCompile();
    }
  }, []);

  const handleCompileClick = useCallback(() => {
    void triggerCompileRef.current(false);
  }, []);

  const handleForceCompile = useCallback(() => {
    void triggerCompileRef.current(true);
  }, []);

  const handleCancelCompile = useCallback(() => {
    void cancelLocalCompile();
  }, []);

  /** Explicit demo compile fallback (clearly labelled as simulated). */
  const handleRunDemoCompile = useCallback(async () => {
    if (useEditorStore.getState().compile.status === 'compiling') return;
    const projectState = useProjectStore.getState();
    const appState = useAppStore.getState();
    const pDocs = projectState.documents.filter((doc) => doc.projectId === activeProjectId);
    const activeDocNow = activeFileDoc ?? findMainDocument(activeProjectId, pDocs);
    const projectNow = projectState.projects.find((item) => item.id === activeProjectId);
    const pTables = projectState.tables.filter((table) => table.projectId === activeProjectId);
    const pFigures = projectState.figures.filter((figure) => figure.projectId === activeProjectId);
    const pRefs = projectState.references.filter((ref) => ref.projectId === activeProjectId);
    const input: CompileInput = {
      projectId: activeProjectId,
      projectName: projectNow?.name ?? 'paper',
      title: projectNow?.title ?? activeDocNow?.name ?? 'Untitled manuscript',
      documentName: activeDocNow?.name ?? 'main.tex',
      engine: appState.settings.latex.engine,
      bibliography: appState.settings.latex.bibliography === 'auto' ? 'biber' : appState.settings.latex.bibliography,
      lineCount: (activeDocNow?.content ?? '').split('\n').length,
      tableCount: pTables.length,
      figureCount: pFigures.length,
      referenceCount: pRefs.length,
    };
    const runId = compileRunRef.current + 1;
    compileRunRef.current = runId;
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
      compileSource: 'demo',
      cancelRequested: false,
      lastCompiledAt: null,
      stale: before.stale,
      pages: 2,
      currentPage: 1,
    });
    setEditorUi({ compileOpen: true, previewMode: 'demo' });
    try {
      const result = await runDemoCompile(input, (line) => {
        if (compileRunRef.current === runId) useEditorStore.getState().appendCompileLog(line);
      });
      if (compileRunRef.current !== runId) return;
      useEditorStore.getState().setCompile({
        status: result.ok ? 'success' : 'error',
        logs: result.logs,
        diagnostics: [],
        lastCompiledAt: result.finishedAt,
        durationMs: result.durationMs,
        pages: result.pages,
        warnings: result.warnings,
        errors: result.errors,
        currentPage: 1,
        compileSource: 'demo',
        cached: false,
        exitCode: null,
        dockTab: 'log',
        message: null,
      });
      if (result.ok) {
        toastSuccess(
          t('editor.compile.toastSuccessTitle'),
          t('editor.compile.toastSuccessDesc', { pages: result.pages, warnings: result.warnings }),
        );
      } else {
        toastError(t('editor.compile.toastErrorTitle'), t('editor.compile.toastErrorDesc'));
      }
    } catch {
      if (compileRunRef.current !== runId) return;
      useEditorStore.getState().setCompile({ status: 'error', errors: 1, warnings: 0, durationMs: null, compileSource: 'demo' });
      toastError(t('editor.compile.toastErrorTitle'), t('editor.compile.toastErrorDesc'));
    }
  }, [activeFileDoc, activeProjectId, setEditorUi, t]);

  /* ----------------------------- SyncTeX ----------------------------- */

  const handleSyncForward = useCallback(async () => {
    const currentCompile = useEditorStore.getState().compile;
    if (visual.interactionMode === 'layout') {
      toastWarning(t('visual.sync.blockedLayoutTitle'), t('visual.sync.blockedLayout'));
      return;
    }
    if (currentCompile.stale) {
      toastWarning(t('visual.sync.staleTitle'), t('visual.sync.stale'));
      return;
    }
    if (!currentCompile.pdfJobId) {
      toastWarning(t('latex.sync.noPdf', undefined, 'Compile successfully with SyncTeX enabled first'));
      return;
    }
    if (!activeFileDoc) {
      toastWarning(t('latex.sync.visualOnly', undefined, 'Use source or split mode to jump from a source line'));
      return;
    }
    if (editorMode === 'visual') {
      toastWarning(t('latex.sync.visualOnly', undefined, 'Use source or split mode to jump from a source line'));
      return;
    }
    const cursor = useEditorStore.getState().cursor;
    const line = cursor && cursor.documentId === activeFileDoc.id ? cursor.line : 1;
    const column = cursor && cursor.documentId === activeFileDoc.id ? cursor.column : 1;
    try {
      const result = await getSourceMappingService().forward({
        projectId: activeProjectId,
        jobId: currentCompile.pdfJobId,
        file: activeFileDoc.path,
        line,
        column,
      });
      if (!result.ok) {
        if (result.stale) {
          toastWarning(t('visual.sync.staleTitle'), t('visual.sync.stale'));
          return;
        }
        toastWarning(t('latex.sync.forwardFailed', undefined, 'Could not find a PDF position'));
        return;
      }
      syncNonceRef.current += 1;
      setSyncTarget({ page: result.page, x: result.x, y: result.y, width: result.width, height: result.height, nonce: syncNonceRef.current });
      const appNow = useAppStore.getState();
      if (appNow.editorUi.mode === 'source') appNow.setEditorUi({ mode: 'split' });
      if ((appNow.editorUi.previewMode ?? 'auto') === 'demo') appNow.setEditorUi({ previewMode: 'real' });
      if (result.approximate) {
        toastWarning(
          t('latex.sync.forwardApprox', { page: result.page }, 'Jumped to PDF page {page} (approximate position)'),
        );
      } else {
        toastSuccess(t('latex.sync.forwardSuccess', { page: result.page }, 'Jumped to PDF page {page}'));
      }
    } catch (error) {
      toastWarning(t('latex.sync.forwardFailed', undefined, 'Could not find a PDF position'), errorMessage(error));
    }
  }, [activeFileDoc, activeProjectId, editorMode, t, visual.interactionMode]);

  const handleReverseSync = useCallback(
    async (page: number, x: number, y: number) => {
      const currentCompile = useEditorStore.getState().compile;
      if (!currentCompile.pdfJobId || reverseBusy || visual.interactionMode === 'layout') return;
      if (currentCompile.stale) {
        toastWarning(t('visual.sync.staleTitle'), t('visual.sync.stale'));
        return;
      }
      setReverseBusy(true);
      try {
        const result = await getSourceMappingService().reverse({ projectId: activeProjectId, jobId: currentCompile.pdfJobId, page, x, y });
        if (!result.ok) {
          if (result.stale) {
            toastWarning(t('visual.sync.staleTitle'), t('visual.sync.stale'));
            return;
          }
          toastWarning(t('latex.sync.reverseNoMatch', undefined, 'No source position maps to this PDF point; the raw log is preserved in Build Log.'));
          return;
        }
        const doc = useProjectStore
          .getState()
          .documents.find((item) => item.projectId === activeProjectId && item.path === result.file);
        if (!doc) {
          toastWarning(t('latex.sync.reverseFileMissing', { file: result.file }, 'SyncTeX points to a file outside the project: {file}'));
          return;
        }
        const appNow = useAppStore.getState();
        if (appNow.editorUi.mode === 'visual') appNow.setEditorUi({ mode: 'split' });
        openEditorAtLine(activeProjectId, doc.id, result.line);
        toastSuccess(t('latex.sync.reverseSuccess', { file: result.file, line: result.line }, 'Jumped to source {file}:{line}'));
      } catch (error) {
        toastWarning(t('latex.sync.reverseFailed', undefined, 'SyncTeX reverse lookup failed'), errorMessage(error));
      } finally {
        setReverseBusy(false);
      }
    },
    [activeProjectId, reverseBusy, t, visual.interactionMode],
  );

  const handleOpenDiagnostic = useCallback(
    (diagnostic: LatexDiagnostic) => {
      if (diagnostic.reliable && diagnostic.file && diagnostic.line) {
        const doc = useProjectStore
          .getState()
          .documents.find((item) => item.projectId === activeProjectId && item.path === diagnostic.file);
        if (doc) {
          openEditorAtLine(activeProjectId, doc.id, diagnostic.line);
          return;
        }
        toastWarning(t('latex.sync.reverseFileMissing', { file: diagnostic.file }, 'SyncTeX points to a file outside the project: {file}'));
        return;
      }
      // Never fabricate a location: show the preserved raw log instead.
      useEditorStore.getState().setCompile({ dockTab: 'log' });
      toastWarning(t('latex.panel.rawLogHint', undefined, 'The full raw log is preserved in Build Log.'));
    },
    [activeProjectId, t],
  );

  /* Restore the latest successful build when opening the editor / switching projects. */
  useEffect(() => {
    void loadLatestCompile(activeProjectId);
    setSyncTarget(null);
    setReverseBusy(false);
    setTrustOpen(false);
    pendingCompileRef.current = null;
  }, [activeProjectId]);

  /* Refresh stale state after saves and auto-compile when enabled. */
  useEffect(() => {
    const unsubscribe = subscribeFileSync((event) => {
      if (event.type === 'error') {
        if (event.projectId === activeProjectId) {
          toastError(t('latex.toast.saveErrorTitle', undefined, 'Saving project files failed'), event.error);
        }
        return;
      }
      if (event.projectId !== activeProjectId || event.reason === 'external') return;
      if (stalenessTimerRef.current) window.clearTimeout(stalenessTimerRef.current);
      stalenessTimerRef.current = window.setTimeout(() => {
        stalenessTimerRef.current = null;
        void refreshCompileStaleness(activeProjectId);
      }, 300);
      const appNow = useAppStore.getState();
      if (!appNow.settings.latex.autoCompile) return;
      const projectNow = useProjectStore.getState().projects.find((item) => item.id === activeProjectId);
      if (!projectNow || getProjectTrust(projectNow) !== 'trusted') return;
      if (useEditorStore.getState().compile.status === 'compiling') return;
      if (autoCompileTimerRef.current) window.clearTimeout(autoCompileTimerRef.current);
      const delay = Math.max(300, appNow.settings.latex.autoCompileDelay || 1500);
      autoCompileTimerRef.current = window.setTimeout(() => {
        autoCompileTimerRef.current = null;
        const latestApp = useAppStore.getState();
        if (latestApp.activeModule !== 'editor' || latestApp.activeProjectId !== activeProjectId) return;
        if (useEditorStore.getState().compile.status === 'compiling') return;
        void runLocalCompile(activeProjectId, { force: false, notify: false });
      }, delay);
    });
    return () => {
      unsubscribe();
      if (autoCompileTimerRef.current) window.clearTimeout(autoCompileTimerRef.current);
      if (stalenessTimerRef.current) window.clearTimeout(stalenessTimerRef.current);
    };
  }, [activeProjectId, t]);

  /* ----------------------------- Formula & bilingual ----------------------------- */

  const formulaTargetDoc = activeFileDoc ?? mainDoc ?? null;

  const handleFormulaInsert = useCallback(
    (snippet: string) => {
      const target = activeFileDoc ?? mainDoc;
      if (!target) {
        toastWarning(t('editor.formula.noTarget'));
        return;
      }
      setFormulaOpen(false);
      useEditorStore.getState().requestInsert({
        projectId: activeProjectId,
        documentId: target.id,
        code: snippet,
        mode: 'cursor',
      });
    },
    [activeFileDoc, activeProjectId, mainDoc, t],
  );

  const handleBilingualInsert = useCallback(
    (english: string) => {
      const target = mainDoc ?? activeFileDoc;
      if (!target) {
        toastWarning(t('editor.bilingual.noTargetNote'));
        return;
      }
      setBilingualOpen(false);
      useEditorStore.getState().requestInsert({
        projectId: activeProjectId,
        documentId: target.id,
        code: escapeProseForLatex(english),
        mode: 'cursor',
      });
    },
    [activeFileDoc, activeProjectId, mainDoc, t],
  );

  /* ----------------------------- Insertion bridge ----------------------------- */

  useEffect(() => {
    if (!insertRequest) return;
    if (insertRequest.projectId !== activeProjectId) return;
    if (processedInsertRef.current === insertRequest.token) return;
    processedInsertRef.current = insertRequest.token;
    const token = insertRequest.token;
    const projectState = useProjectStore.getState();
    const pDocs = projectState.documents.filter((doc) => doc.projectId === activeProjectId);
    const target =
      pDocs.find((doc) => doc.id === insertRequest.documentId) ?? findMainDocument(activeProjectId, pDocs);
    if (!target) {
      consumeInsert(token);
      toastError(t('editor.toast.insertFailed'));
      return;
    }

    ensureProjectEditorTabs(activeProjectId);
    const appNow = useAppStore.getState();
    if (appNow.activeModule !== 'editor') appNow.setActiveModule('editor');
    openEditorTab(
      activeProjectId,
      { id: 'file:' + target.id, kind: 'file', fileId: target.id, closable: target.path !== 'main.tex' },
      { activate: true },
    );
    if (useAppStore.getState().editorUi.mode === 'visual') {
      useAppStore.getState().setEditorUi({ mode: 'split' });
    }

    const currentContent = target.content;
    let nextContent = currentContent;
    let insertedStart = 0;
    let insertedEnd = 0;
    let toastKind: 'table' | 'cursor' | 'cursor-fallback' | 'append' = 'cursor';

    if (insertRequest.mode === 'replace-table-markers') {
      const key = tableMarkerKeyFromLatex(insertRequest.code);
      const result = replaceTableMarkerBlock(currentContent, insertRequest.code, key);
      nextContent = result.content;
      insertedStart = result.start;
      insertedEnd = result.end;
      toastKind = 'table';
    } else {
      const cursor = useEditorStore.getState().cursor;
      const hasCursor =
        insertRequest.mode === 'cursor' &&
        cursor !== null &&
        cursor.documentId === target.id &&
        !(cursor.line === 1 && cursor.column === 1);
      if (hasCursor && cursor) {
        const offset = offsetFromLineColumn(currentContent, cursor.line, cursor.column);
        const result = insertSnippetAtOffset(currentContent, offset, insertRequest.code);
        nextContent = result.content;
        insertedStart = result.start;
        insertedEnd = result.end;
        toastKind = 'cursor';
      } else {
        const offset = endDocumentInsertionOffset(currentContent);
        const result = insertSnippetAtOffset(currentContent, offset, insertRequest.code, { inline: false });
        nextContent = result.content;
        insertedStart = result.start;
        insertedEnd = result.end;
        toastKind = insertRequest.mode === 'append' ? 'append' : 'cursor-fallback';
      }
    }

    updateDocument(target.id, { content: nextContent });
    consumeInsert(token);

    const targetId = target.id;
    const targetName = target.name;
    const start = insertedStart;
    const end = insertedEnd;
    window.requestAnimationFrame(() => {
      emitSourceCommand({ kind: 'select-range', documentId: targetId, start, end, focus: true });
    });

    /* Smart Table owns the success toast for table-marker inserts (dedup). */
    if (toastKind === 'table') return;
    if (toastKind === 'append') {
      toastSuccess(t('editor.toast.appendTitle', { name: targetName }), t('editor.toast.appendDesc'));
    } else if (toastKind === 'cursor-fallback') {
      toastSuccess(t('editor.toast.insertedTitle', { name: targetName }), t('editor.toast.insertedAppendDesc'));
    } else {
      toastSuccess(t('editor.toast.insertedTitle', { name: targetName }), t('editor.toast.insertedCursorDesc'));
    }
  }, [activeProjectId, consumeInsert, insertRequest, openEditorTab, t, updateDocument]);

  /* ----------------------------- Reveal bridge (sidebar outline) ----------------------------- */

  useEffect(() => {
    if (!revealRequest) return;
    if (processedRevealRef.current === revealRequest.token) return;
    processedRevealRef.current = revealRequest.token;
    const token = revealRequest.token;
    const projectState = useProjectStore.getState();
    const doc = projectState.documents.find((item) => item.id === revealRequest.documentId);
    consumeReveal(token);
    if (!doc) {
      toastWarning(t('editor.toast.revealFailed'));
      return;
    }
    const targetProject = doc.projectId;
    ensureProjectEditorTabs(targetProject);
    openDocumentTab(targetProject, doc.id);
    if (useAppStore.getState().editorUi.mode === 'visual') {
      useAppStore.getState().setEditorUi({ mode: 'split' });
    }
    const line = revealRequest.line;
    const column = revealRequest.column ?? 1;
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        emitSourceCommand({ kind: 'reveal-line', documentId: doc.id, line, column, highlight: true });
      });
    });
  }, [consumeReveal, revealRequest, t]);

  /* ----------------------------- AppShell action events ----------------------------- */

  const handleAction = useCallback((action: EditorActionName) => {
    if (useAppStore.getState().activeModule !== 'editor') return;
    if (document.querySelector('[role="dialog"]')) return;
    if (action === 'find') openFindRef.current();
    else if (action === 'formula') setFormulaOpen(true);
    else if (action === 'bilingual') setBilingualOpen(true);
    else if (action === 'compile') void triggerCompileRef.current();
  }, []);

  useEffect(() => subscribeEditorActions(handleAction), [handleAction]);

  /* ----------------------------- Keyboard shortcuts ----------------------------- */

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const app = useAppStore.getState();
      if (app.activeModule !== 'editor') return;
      if (app.dialog || app.paletteOpen) return;
      if (document.querySelector('[role="dialog"]')) return;
      const target = event.target as HTMLElement | null;
      const editable = isEditableTarget(target);
      const inMonaco = Boolean(target?.closest('.monaco-editor'));
      const inFindBar = Boolean(target?.closest('.ed-find-bar'));
      const inVisual = Boolean(target?.closest('.ed-visual [contenteditable="true"]'));
      const allowEditable = inMonaco || inFindBar || inVisual;

      if (event.key === 'Escape') {
        if (app.editorUi.findOpen && (!editable || allowEditable)) {
          event.preventDefault();
          event.stopPropagation();
          app.setEditorUi({ findOpen: false });
          return;
        }
        if (visual.interactionMode === 'layout') {
          const inInspectorField = Boolean(
            target?.closest('input, textarea, select, [contenteditable="true"], .monaco-editor, [role="dialog"]'),
          );
          if (inInspectorField) return;
          if (visual.tableEditorOpen) {
            event.preventDefault();
            event.stopPropagation();
            visual.closeTableEditor();
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          if (visual.selectedObjectId) visual.clearSelection();
          else visual.exitLayout();
        }
        return;
      }

      if (!app.settings.shortcutsEnabled) return;
      const shortcuts = app.settings.shortcuts;

      /* Monaco swallows some AppShell shortcuts (Ctrl+K / Ctrl+Shift+L). While
         focus is inside the editor, honour them here (capture phase) and stop
         propagation so AppShell does not toggle twice. */
      if (inMonaco) {
        if (matchesShortcut(event, shortcuts.commandPalette)) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) app.setPaletteOpen(true);
          return;
        }
        if (matchesShortcut(event, shortcuts.save)) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) saveAllWithToast();
          return;
        }
        if (matchesShortcut(event, shortcuts.toggleTheme)) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) {
            const next = app.settings.theme === 'dark' ? 'light' : 'dark';
            app.setTheme(next);
            toastSuccess(
              t('toast.themeChanged'),
              next === 'dark' ? t('theme.dark') : t('theme.light'),
            );
          }
          return;
        }
        if (matchesShortcut(event, shortcuts.toggleSidebar)) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) app.toggleSidebar();
          return;
        }
        if (matchesShortcut(event, shortcuts.toggleAi)) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) app.toggleAi();
          return;
        }
      }

      let matched: 'find' | 'compile' | 'formula' | null = null;
      if (matchesShortcut(event, shortcuts.find)) matched = 'find';
      else if (matchesShortcut(event, shortcuts.compile)) matched = 'compile';
      else if (matchesShortcut(event, shortcuts.formula)) matched = 'formula';
      if (!matched) return;
      if (editable && !allowEditable) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (matched === 'find') {
        const existing = document.querySelector<HTMLInputElement>('[data-testid="find-input"]');
        if (app.editorUi.findOpen && existing) {
          existing.focus();
          existing.select();
          return;
        }
        openFindRef.current();
      } else if (matched === 'compile') {
        void triggerCompileRef.current();
      } else {
        setFormulaOpen(true);
      }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [t, visual]);

  /* ----------------------------- Render ----------------------------- */

  const previewNode = (
    <PreviewPane
      projectId={activeProjectId}
      onCompile={handleCompileClick}
      onReverseSync={handleReverseSync}
      reverseBusy={reverseBusy}
      syncTarget={syncTarget}
      interactionMode={visual.interactionMode}
      onInteractionModeChange={visual.handleInteractionModeChange}
      candidate={visual.candidate}
      layout={{
        map: visual.previewMap,
        selectedObjectId: visual.selectedObjectId,
        template: visual.template,
        busy:
          visual.applyBusy ||
          visual.historyBusy ||
          visual.mapState === 'loading' ||
          visual.trialPhase === 'preparing' ||
          visual.trialPhase === 'running',
        onSelectObject: (objectId) => {
          if (objectId) visual.selectObject(objectId);
          else visual.clearSelection();
        },
        onExitEdit: () => visual.exitLayout(),
        onLayoutDrop: visual.handleLayoutDrop,
        onLayoutBlocked: visual.handleLayoutBlocked,
      }}
    />
  );

  let content: ReactNode;
  if (!project) {
    content = (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <EmptyState
          icon={FileText}
          title={t('editor.workspace.missingProjectTitle')}
          description={t('editor.workspace.missingProjectDesc')}
          className="max-w-md"
        />
      </div>
    );
  } else if (activeTab?.kind === 'table') {
    content = activeTable ? (
      <div className="min-h-0 flex-1 overflow-hidden" data-testid="editor-table-host">
        <SmartTable tableId={activeTable.id} />
      </div>
    ) : (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <EmptyState
          icon={Table2}
          title={t('editor.workspace.missingTableTitle')}
          description={t('editor.workspace.missingTableDesc')}
          action={
            mainDoc ? (
              <Button size="sm" icon={FileText} onClick={handleOpenMain}>
                {t('editor.workspace.backToMain')}
              </Button>
            ) : undefined
          }
          className="max-w-md"
        />
      </div>
    );
  } else if (activeTab?.kind === 'layout') {
    content = <FigureLayoutStudio projectId={activeProjectId} />;
  } else if (activeTab?.kind === 'file') {
    if (!activeFileDoc) {
      content = (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <EmptyState
            icon={FileText}
            title={projectDocs.length === 0 ? t('editor.workspace.noDocTitle') : t('editor.workspace.missingDocTitle')}
            description={projectDocs.length === 0 ? t('editor.workspace.noDocDesc') : t('editor.workspace.missingDocDesc')}
            action={
              mainDoc ? (
                <Button size="sm" icon={FileText} onClick={handleOpenMain}>
                  {t('editor.workspace.backToMain')}
                </Button>
              ) : undefined
            }
            className="max-w-md"
          />
        </div>
      );
    } else if (editorMode === 'visual') {
      content = <VisualEditor key={activeFileDoc.id} projectId={activeProjectId} doc={activeFileDoc} />;
    } else if (editorMode === 'split') {
      if (maximize === 'source') {
        content = <SourceEditor
              projectId={activeProjectId}
              doc={activeFileDoc}
              onSelectionChange={handleEditorSelection}
              onAiAction={handleEditorAiAction}
            />;
      } else if (maximize === 'pdf') {
        content = previewNode;
      } else {
        content = (
          <SplitView
            left={<SourceEditor
              projectId={activeProjectId}
              doc={activeFileDoc}
              onSelectionChange={handleEditorSelection}
              onAiAction={handleEditorAiAction}
            />}
            right={previewNode}
          />
        );
      }
    } else {
      content = <SourceEditor
              projectId={activeProjectId}
              doc={activeFileDoc}
              onSelectionChange={handleEditorSelection}
              onAiAction={handleEditorAiAction}
            />;
    }
  } else {
    content = (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <EmptyState
          icon={FileText}
          title={t('editor.workspace.noTabsTitle')}
          description={t('editor.workspace.noTabsDesc')}
          action={
            mainDoc ? (
              <Button size="sm" icon={FileText} onClick={handleOpenMain}>
                {t('editor.workspace.openMain')}
              </Button>
            ) : undefined
          }
          className="max-w-md"
        />
      </div>
    );
  }

  return (
    <div
      data-testid="editor-workspace"
      aria-label={t('editor.workspace.aria')}
      className="ed-workspace relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-canvas"
    >
      <EditorTabs projectId={activeProjectId} onCloseTab={handleCloseTab} />
      <EditorToolbar
        mode={editorMode}
        onModeChange={handleModeChange}
        hasFileTab={hasFileTab}
        hasTable={projectTables.length > 0}
        findOpen={findOpen}
        tableActive={tableActive}
        layoutActive={layoutActive}
        compiling={compiling}
        onSave={handleSave}
        onFind={openFind}
        onFormula={() => setFormulaOpen(true)}
        onBilingual={() => setBilingualOpen(true)}
        onOpenTable={handleOpenTable}
        onOpenLayout={handleOpenLayout}
        onCompile={handleCompileClick}
        onSyncForward={() => void handleSyncForward()}
        syncAvailable={Boolean(compile.pdfJobId) && !compile.stale}
        interactionMode={visual.interactionMode}
        layoutEditAvailable={visual.layoutEditAvailable}
        layoutEditTitle={visual.layoutEditTitle}
        onToggleLayoutEdit={visual.toggleLayoutEdit}
        maximized={maximize}
        onMaximizeSource={handleMaximizeSource}
        onMaximizePdf={handleMaximizePdf}
        onRestoreMaximize={handleRestoreMaximize}
        aiWritingOpen={aiWritingOpen}
        aiWritingAvailable={hasFileTab || Boolean(mainDoc)}
        onToggleAiWriting={toggleAiWriting}
      />
      {findOpen && activeTab?.kind === 'file' && activeFileDoc ? (
        <FindReplaceBar doc={activeFileDoc} onClose={closeFind} />
      ) : null}
      {visual.mapBanner && !visual.pendingBarVisible ? (
        <div
          className={cn(
            'vis-map-banner',
            visual.mapBanner.kind === 'error' && 'is-error',
            visual.mapBanner.kind === 'info' && 'is-info',
          )}
          data-testid="layout-map-status"
          data-kind={visual.mapBanner.kind}
          role="status"
        >
          {visual.mapBanner.kind === 'error' ? (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-danger" aria-hidden="true" />
          ) : visual.mapBanner.kind === 'warn' ? (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
          ) : (
            <Info className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
          )}
          <span className="vis-map-banner-text">{visual.mapBanner.text}</span>
          {visual.mapBanner.action === 'retry' ? (
            <Button size="xs" variant="secondary" icon={RefreshCw} data-testid="layout-map-retry" onClick={visual.retryMap}>
              {t('visual.map.retry')}
            </Button>
          ) : visual.mapBanner.action === 'recompile' ? (
            <Button
              size="xs"
              variant="secondary"
              icon={RefreshCw}
              data-testid="layout-map-recompile"
              onClick={() => void triggerCompileRef.current(false)}
            >
              {t('visual.map.recompile')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {visual.pendingBarVisible ? (
        <div className="vis-pending-bar" data-testid="layout-pending-bar" role="status">
          <span className="vis-pending-text">
            <Info className="h-3.5 w-3.5 shrink-0 text-info" aria-hidden="true" />
            <span>{visual.pendingMessage ?? t('visual.trial.appliedNotPromotedDesc')}</span>
          </span>
          <Button
            size="xs"
            variant="ghost"
            icon={Undo2}
            data-testid="layout-undo"
            disabled={visual.historyBusy || visual.applyBusy}
            title={t('visual.inspector.undoTitle')}
            onClick={visual.handleUndo}
          >
            {t('visual.inspector.undo')}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            icon={Redo2}
            data-testid="layout-redo"
            disabled={visual.historyBusy || visual.applyBusy}
            title={t('visual.inspector.redoTitle')}
            onClick={visual.handleRedo}
          >
            {t('visual.inspector.redo')}
          </Button>
          <Button
            size="xs"
            variant="secondary"
            icon={RefreshCw}
            data-testid="layout-recompile"
            onClick={() => void triggerCompileRef.current(false)}
          >
            {t('visual.map.recompile')}
          </Button>
        </div>
      ) : null}
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden" data-testid="editor-main-row">
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {content}
            {visual.interactionMode === 'layout' && !visual.inspectorOpen && !visual.tableEditorOpen ? (
              <button
                type="button"
                className="vis-reopen-pill"
                data-testid="layout-inspector-open"
                onClick={visual.reopenInspector}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                {t('visual.inspector.reopen')}
              </button>
            ) : null}
          </div>
          {visual.trialVisible ? (
            <TrialPanel
              phase={visual.trialPhase}
              candidateId={visual.candidateId}
              candidateReady={visual.candidateReady}
              trialResult={visual.trialResult}
              trialError={visual.trialError}
              logs={visual.trialLogs}
              intentTitle={visual.trialSummary?.title ?? null}
              intentDetail={visual.trialSummary?.detail ?? null}
              tableEditSummary={visual.trialTableEditSummary}
              patchesCount={visual.trialPatchesCount}
              applying={visual.applyBusy}
              cancelling={visual.cancelling}
              historyVisible
              historyBusy={visual.historyBusy || visual.applyBusy}
              onCancel={() => void visual.cancelActiveTrial()}
              onRetry={visual.retryTrial}
              confirmOpen={visual.applyConfirmOpen}
              onRequestConfirm={visual.requestApplyConfirm}
              onCancelConfirm={visual.cancelApplyConfirm}
              onDiscard={() =>
                visual.discardTrial(
                  visual.trialKind === 'table'
                    ? { resetDraft: false, keepTableEditor: true }
                    : undefined,
                )
              }
              onApply={visual.confirmApply}
              onOpenDiff={visual.openDiff}
              onUndo={visual.handleUndo}
              onRedo={visual.handleRedo}
            />
          ) : null}
        </div>
        {visual.interactionMode === 'layout' && visual.inspectorVisible && visual.objectMap ? (
          <PaperLayoutInspector
            map={visual.objectMap}
            selectedObjectId={visual.selectedObjectId}
            selectedMapped={visual.selectedMapped}
            current={visual.currentValues}
            draft={visual.draft}
            plan={visual.plan}
            busy={
              visual.applyBusy ||
              visual.historyBusy ||
              visual.mapState === 'loading' ||
              visual.tableEditorOpen
            }
            trialPending={visual.trialPhase === 'preparing' || visual.trialPhase === 'running'}
            historyVisible={!visual.trialVisible}
            historyBusy={visual.historyBusy || visual.applyBusy || visual.trialPhase === 'preparing' || visual.trialPhase === 'running'}
            onSelectObject={(objectId) => visual.selectObject(objectId)}
            onClose={visual.closeInspector}
            onOpenSource={visual.locateSource}
            onOpenTable={visual.openTableEditor}
            onDraftChange={visual.updateDraft}
            onResetDraft={visual.resetDraft}
            onStartTrial={visual.startLayoutTrial}
            onClearTarget={visual.clearDraftTarget}
            onUndo={visual.handleUndo}
            onRedo={visual.handleRedo}
          />
        ) : null}
        {visual.interactionMode === 'layout' &&
        visual.tableEditorOpen &&
        visual.objectMap &&
        visual.selectedMapped ? (
          <aside
            className="vis-inspector is-table-editor"
            data-testid="layout-inspector"
            aria-label={t('visual.tableEditor.title')}
          >
            <div className="vis-table-drawer-head">
              <div className="vis-table-drawer-title">
                <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('visual.tableEditor.title')}</span>
              </div>
              <Button
                size="xs"
                variant="ghost"
                icon={ArrowLeft}
                data-testid="layout-table-editor-back"
                title={t('visual.tableEditor.close')}
                onClick={visual.closeTableEditor}
              >
                {t('visual.tableEditor.back')}
              </Button>
              <button
                type="button"
                className="vis-icon-btn"
                data-testid="layout-inspector-close"
                title={t('visual.inspector.close')}
                aria-label={t('visual.inspector.close')}
                onClick={visual.closeInspector}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
            <div className="vis-table-drawer-body" data-testid="layout-source-table-panel">
              <SourceTableEditor
                key={visual.selectedMapped.objectId}
                projectId={activeProjectId}
                object={visual.selectedMapped}
                files={visual.filesSnapshot}
                baseJobId={visual.objectMap.jobId}
                baseFingerprint={visual.objectMap.fingerprint}
                busy={visual.applyBusy || visual.historyBusy}
                trialPending={visual.trialPhase === 'preparing' || visual.trialPhase === 'running'}
                trialResult={visual.sourceTableTrialResult}
                onPlanChange={visual.handleTablePlanChange}
                onTrial={visual.handleTableTrial}
                onApply={visual.handleTableApply}
                onCancel={visual.handleTableCancel}
                onClose={visual.closeTableEditor}
                onOpenSource={visual.handleTableOpenSource}
                onUndo={visual.handleUndo}
                onRedo={visual.handleRedo}
              />
            </div>
          </aside>
        ) : null}
        {aiWritingOpen ? (
          <AIWritingPanel
            open={aiWritingOpen}
            projectId={activeProjectId}
            activeDoc={activeFileDoc}
            selection={aiSelection}
            initial={aiWritingInitial}
            mainFilePath={mainDoc?.path ?? 'main.tex'}
            onClose={closeAiWriting}
            onLocateSource={locateAiSource}
            onAskCopilot={handleAskCopilot}
          />
        ) : null}
      </div>
      {compileOpen ? (
        <CompileLogPanel
          onCompile={handleCompileClick}
          onForceCompile={handleForceCompile}
          onCancel={() => void handleCancelCompile()}
          onClose={handleCloseCompile}
          onClear={handleClearCompile}
          onRunDemo={() => void handleRunDemoCompile()}
          onOpenDiagnostic={handleOpenDiagnostic}
          onAiAssist={handleProblemAiAssist}
          onSwitchTab={(tab) => setCompile({ dockTab: tab })}
        />
      ) : null}
      <VisualDiffModal
        open={visual.diffOpen}
        onClose={visual.closeDiff}
        baseFiles={visual.diffBaseFiles}
        patches={visual.diffPatches}
        summary={visual.diffSummary}
      />
      <LayoutConflictModal
        open={Boolean(visual.conflict)}
        title={visual.conflict?.title ?? ''}
        message={visual.conflict?.message ?? ''}
        conflicts={visual.conflict?.conflicts}
        baseFingerprint={visual.conflict?.baseFingerprint ?? null}
        currentFingerprint={visual.conflict?.currentFingerprint ?? null}
        busy={visual.conflictBusy}
        onDismiss={() => void visual.dismissConflict()}
      />
      <FormulaModal
        open={formulaOpen}
        onClose={() => setFormulaOpen(false)}
        targetDoc={formulaTargetDoc}
        onInsert={handleFormulaInsert}
      />
      <BilingualModal
        open={bilingualOpen}
        onClose={() => setBilingualOpen(false)}
        projectId={activeProjectId}
        mainDoc={mainDoc ?? null}
        onInsertEnglish={handleBilingualInsert}
      />
      <Modal
        open={trustOpen}
        onClose={handleCancelTrust}
        title={t('latex.trust.title', undefined, 'Compile imported project?')}
        description={t('latex.trust.desc', undefined, 'This project was imported and has not been trusted yet.')}
        size="md"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={handleCancelTrust} data-testid="trust-compile-cancel">
              {t('latex.trust.cancel', undefined, 'Cancel')}
            </Button>
            <Button variant="primary" size="sm" onClick={handleConfirmTrust} data-testid="trust-compile-confirm">
              {t('latex.trust.confirm', undefined, 'Trust this project and compile')}
            </Button>
          </>
        }
      >
        <div data-testid="trust-compile-modal" className="space-y-2 text-[12px] leading-relaxed text-ink-2">
          <p>{t('latex.trust.desc')}</p>
          <p className="rounded-md border border-warn/25 bg-warn-soft/60 px-2.5 py-2 text-[11px] text-warn">
            {t('latex.trust.untrustedNotice')}
          </p>
        </div>
      </Modal>
    </div>
  );
}
