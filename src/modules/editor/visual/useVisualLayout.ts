import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CompileLogLine } from '@shared/contracts';
import type { Document } from '@/types';
import type {
  DocumentObjectMap,
  LayoutIntent,
  LayoutIntentSummary,
  MappedFloatGeometry,
  ObjectGeometrySummary,
  PatchConflictDetail,
  SourcePatch,
  SourceRange,
  TableEditSummary,
  TemplateProfile,
  TrialRequest,
  TrialResult,
} from '@shared/visualContracts';
import type { SourceTablePlan } from '@shared/latexTables';
import { useAppStore } from '@/store/useAppStore';
import { useEditorStore } from '@/store/useEditorStore';
import { useProjectStore } from '@/store/useProjectStore';
import { toastError, toastSuccess, toastWarning } from '@/store/useToastStore';
import { useI18n } from '@/i18n';
import { openDocumentTab } from '@/lib/navigation';
import { emitSourceCommand } from '../editorBus';
import { buildCompileRequest, refreshCompileStaleness } from '@/lib/compileController';
import { flushProjectFiles, hydrateProjectFiles, syncDerivedTableMirrors } from '@/lib/projectFiles';
import {
  LocalServiceError,
  errorMessage,
} from '@/services/localServiceClient';
import {
  applyVisualPatches,
  candidatePdfUrl,
  cancelTrial,
  getObjectMap,
  redoVisualPatch,
  runTrial,
  undoVisualPatch,
} from '@/services/visualService';
import {
  createDraftForObject,
  describeIntent,
  draftFromDrop,
  draftToIntent,
  findMappedObject,
  getObjectCurrentValues,
  objectDisplayName,
  resolvePomObject,
  type LayoutDraft,
  type ObjectCurrentValues,
} from '@/lib/visual/intent';
import { planLayoutPatches, type LayoutPlan } from '@/lib/visual/patches';
import { snapshotProjectFiles } from '@/lib/visual/files';
import type { PreviewCandidate } from '../PreviewPane';
import type { PdfInteractionMode, PdfLayoutBlockedInfo, PdfLayoutDrop } from '../RealPdfPreview';
import type { TrialPhase } from './TrialPanel';

export type VisualInteractionMode = PdfInteractionMode;

export interface MapErrorInfo {
  kind: 'stale' | 'synctex' | 'job' | 'error';
  message: string;
}

export interface MapBannerInfo {
  kind: 'error' | 'warn' | 'info';
  text: string;
  action: 'retry' | 'recompile' | null;
}

export interface VisualConflictState {
  kind: 'apply' | 'undo' | 'redo' | 'trial';
  title: string;
  message: string;
  conflicts?: PatchConflictDetail[];
  baseFingerprint?: string | null;
  currentFingerprint?: string | null;
}

export interface UseVisualLayoutOptions {
  projectId: string;
  projectDocs: Document[];
  mainDocId: string | null;
  activeTabKind: 'file' | 'table' | 'layout' | null;
  editorMode: 'source' | 'visual' | 'split';
  /** Called when the user asks to locate/reveal source (un-maximize PDF, ensure split). */
  onEnsureSourceVisible: () => void;
  /** Reprompt official compile (stale map banner / pending-recompile bar). */
  onRecompile: () => void;
}

interface VisualSummary {
  title: string;
  detail: string;
  targetLabel?: string;
}

function isPendingPhase(phase: TrialPhase): boolean {
  return phase === 'preparing' || phase === 'running';
}

function isStaleError(error: unknown): boolean {
  return (
    error instanceof LocalServiceError &&
    ['stale-base', 'base-fingerprint-mismatch', 'patch-conflict', 'source-conflict', 'stale-build'].includes(error.code)
  );
}

function isConflictCode(code: string): boolean {
  return ['patch-conflict', 'stale-base', 'base-fingerprint-mismatch', 'source-conflict'].includes(code);
}

/** Best-effort localized display of the known 4xx error codes from /api/visual/*. */
function visualErrorText(error: unknown, t: (key: string, vars?: Record<string, string | number>) => string): string {
  if (error instanceof LocalServiceError) {
    switch (error.code) {
      case 'stale-base':
      case 'stale-build':
        return t('visual.trial.conflictStale');
      case 'base-fingerprint-mismatch':
      case 'patch-conflict':
      case 'source-conflict':
        return t('visual.trial.conflictSource');
      case 'official-compile-running':
        return t('visual.trial.officialRunning');
      case 'synctex-required':
        return t('visual.map.synctexRequired');
      case 'empty-patches':
        return t('visual.trial.emptyPatches');
      case 'candidate-not-found':
        return t('visual.trial.candidateNotFound');
      case 'nothing-to-undo':
        return t('visual.conflict.nothingToUndo');
      case 'nothing-to-redo':
        return t('visual.conflict.nothingToRedo');
      case 'undo-conflict':
      case 'redo-conflict':
        return t('visual.conflict.undoConflict');
      case 'unknown-object':
        return t('visual.trial.unknownObject');
      default:
        return error.message || errorMessage(error);
    }
  }
  return error instanceof Error ? error.message : String(error);
}

function conflictTitle(kind: VisualConflictState['kind'], t: (key: string) => string): string {
  if (kind === 'undo') return t('visual.conflict.undoTitle');
  if (kind === 'redo') return t('visual.conflict.redoTitle');
  if (kind === 'trial') return t('visual.conflict.trialTitle');
  return t('visual.conflict.title');
}

/**
 * V0.3 visual layout controller: layout edit mode, object map lifecycle,
 * selection + source highlight, live draft/plan, trial candidate flow and
 * apply/undo/redo history. Kept outside EditorWorkspace so the V0.2
 * source/visual/compile flows stay untouched.
 */
export function useVisualLayout(options: UseVisualLayoutOptions) {
  const { projectId, projectDocs, mainDocId, activeTabKind, editorMode, onEnsureSourceVisible, onRecompile } = options;
  const { t } = useI18n();
  const compile = useEditorStore((state) => state.compile);

  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const projectDocsRef = useRef(projectDocs);
  projectDocsRef.current = projectDocs;
  const onEnsureSourceVisibleRef = useRef(onEnsureSourceVisible);
  onEnsureSourceVisibleRef.current = onEnsureSourceVisible;
  const onRecompileRef = useRef(onRecompile);
  onRecompileRef.current = onRecompile;

  /* ----------------------------- State ----------------------------- */

  const [interactionMode, setInteractionMode] = useState<VisualInteractionMode>('browse');
  const [objectMap, setObjectMap] = useState<DocumentObjectMap | null>(null);
  const [mapState, setMapState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [mapError, setMapError] = useState<MapErrorInfo | null>(null);
  const [selectedObjectId, setSelectedObjectId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [draft, setDraft] = useState<LayoutDraft | null>(null);
  const [tableEditorOpen, setTableEditorOpen] = useState(false);
  const [tablePlan, setTablePlan] = useState<SourceTablePlan | null>(null);
  const [trialPhase, setTrialPhase] = useState<TrialPhase>('idle');
  const [candidateId, setCandidateId] = useState<string | null>(null);
  const [candidate, setCandidate] = useState<PreviewCandidate | null>(null);
  const [trialResult, setTrialResult] = useState<TrialResult | null>(null);
  const [trialError, setTrialError] = useState<string | null>(null);
  const [trialLogs, setTrialLogs] = useState<CompileLogLine[]>([]);
  const [trialPatches, setTrialPatches] = useState<SourcePatch[]>([]);
  const [trialBaseFiles, setTrialBaseFiles] = useState<{ path: string; content: string }[]>([]);
  const [trialSummary, setTrialSummary] = useState<VisualSummary | null>(null);
  const [trialKind, setTrialKind] = useState<'layout' | 'table' | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [applyBusy, setApplyBusy] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [applyConfirmOpen, setApplyConfirmOpen] = useState(false);
  const [conflict, setConflict] = useState<VisualConflictState | null>(null);
  const [conflictBusy, setConflictBusy] = useState(false);
  const [pendingRecompile, setPendingRecompileState] = useState(false);
  const [pendingMessage, setPendingMessage] = useState<string | null>(null);

  /* ----------------------------- Refs ----------------------------- */

  const mountedRef = useRef(true);
  const interactionModeRef = useRef<VisualInteractionMode>('browse');
  const objectMapRef = useRef<DocumentObjectMap | null>(null);
  const mapStateRef = useRef<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const selectedRef = useRef<string | null>(null);
  const draftRef = useRef<LayoutDraft | null>(null);
  const trialPhaseRef = useRef<TrialPhase>('idle');
  const trialKindRef = useRef<'layout' | 'table' | null>(null);
  const trialPatchesRef = useRef<SourcePatch[]>([]);
  const trialBaseFilesRef = useRef<{ path: string; content: string }[]>([]);
  const trialSummaryRef = useRef<VisualSummary | null>(null);
  const trialResultRef = useRef<TrialResult | null>(null);
  const candidateIdRef = useRef<string | null>(null);
  const trialAbortRef = useRef<AbortController | null>(null);
  const trialRunRef = useRef(0);
  const applyRunRef = useRef(0);
  const applyBusyRef = useRef(false);
  const historyBusyRef = useRef(false);
  const mapRequestRef = useRef(0);
  const mapJobKeyRef = useRef<string | null>(null);
  const autoHiddenAiRef = useRef(false);
  const pendingRecompileRef = useRef(false);
  const cancelRequestedRef = useRef(false);
  const cancelSentRef = useRef<string | null>(null);
  const tablePlanRef = useRef<SourceTablePlan | null>(null);
  const conflictRef = useRef<VisualConflictState | null>(null);
  const prevProjectRef = useRef(projectId);
  const exitLayoutRef = useRef<(reason: string, opts?: { silent?: boolean }) => void>(() => undefined);
  const retryTrialRef = useRef<() => void>(() => undefined);

  const syncDraft = useCallback((next: LayoutDraft | null) => {
    draftRef.current = next;
    setDraft(next);
  }, []);
  const syncTablePlan = useCallback((next: SourceTablePlan | null) => {
    tablePlanRef.current = next;
    setTablePlan(next);
  }, []);
  const setPending = useCallback((value: boolean, message?: string | null) => {
    pendingRecompileRef.current = value;
    setPendingRecompileState(value);
    setPendingMessage(value ? message ?? null : null);
  }, []);
  const setMapStateBoth = useCallback((state: 'idle' | 'loading' | 'ready' | 'error') => {
    mapStateRef.current = state;
    setMapState(state);
  }, []);
  const setPhase = useCallback((phase: TrialPhase) => {
    trialPhaseRef.current = phase;
    setTrialPhase(phase);
  }, []);
  const setSelectedBoth = useCallback((id: string | null) => {
    selectedRef.current = id;
    setSelectedObjectId(id);
  }, []);
  const setModeBoth = useCallback((mode: VisualInteractionMode) => {
    interactionModeRef.current = mode;
    setInteractionMode(mode);
  }, []);
  const setApplyBusyBoth = useCallback((value: boolean) => {
    applyBusyRef.current = value;
    setApplyBusy(value);
  }, []);
  const setHistoryBusyBoth = useCallback((value: boolean) => {
    historyBusyRef.current = value;
    setHistoryBusy(value);
  }, []);

  /* ----------------------------- Derived ----------------------------- */

  const selectedMapped = useMemo(() => findMappedObject(objectMap, selectedObjectId), [objectMap, selectedObjectId]);
  const currentValues = useMemo<ObjectCurrentValues | null>(() => {
    if (!objectMap || !selectedMapped) return null;
    return getObjectCurrentValues(objectMap, selectedMapped);
  }, [objectMap, selectedMapped]);

  const filesSnapshot = useMemo(
    () => snapshotProjectFiles(projectId, projectDocs),
    [projectDocs, projectId],
  );
  const liveIntent = useMemo<LayoutIntent | null>(() => {
    if (!draft || !currentValues || !objectMap) return null;
    return draftToIntent(draft, objectMap, currentValues, t);
  }, [currentValues, draft, objectMap, t]);
  const liveSummary = useMemo<LayoutIntentSummary | null>(() => {
    if (!liveIntent || !currentValues || !objectMap) return null;
    return describeIntent(liveIntent, currentValues, objectMap, t);
  }, [currentValues, liveIntent, objectMap, t]);
  const livePlan = useMemo<LayoutPlan | null>(() => {
    if (!liveIntent || !currentValues || !objectMap) return null;
    return planLayoutPatches({
      map: objectMap,
      files: filesSnapshot,
      objectId: currentValues.objectId,
      intent: liveIntent,
    });
  }, [currentValues, filesSnapshot, liveIntent, objectMap]);

  const compileRef = useRef(compile);
  compileRef.current = compile;

  const canLayoutEdit = Boolean(
    compile.pdfJobId &&
      !compile.stale &&
      compile.status !== 'compiling' &&
      mapState === 'ready' &&
      objectMap,
  );

  const layoutEditTitle = useMemo(() => {
    if (interactionMode === 'layout') return t('visual.toolbar.layoutEditActiveTitle');
    if (compile.status === 'compiling') return t('visual.layoutEditCompiling');
    if (!compile.pdfJobId) return t('visual.layoutEditNeedBuild');
    if (compile.stale) return t('visual.layoutEditStale');
    if (mapState === 'loading') return t('visual.layoutEditMapLoading');
    if (mapError) return mapError.kind === 'synctex' ? t('visual.layoutEditSynctex') : mapError.message;
    if (!objectMap) return t('visual.layoutEditMapError');
    return t('visual.toolbar.layoutEditTitle');
  }, [compile.pdfJobId, compile.status, compile.stale, interactionMode, mapError, mapState, objectMap, t]);

  const inspectorVisible =
    interactionMode === 'layout' && inspectorOpen && !tableEditorOpen && Boolean(objectMap);
  const trialVisible = trialPhase !== 'idle';
  const pendingBarVisible = pendingRecompile && interactionMode !== 'layout';

  const mapBanner = useMemo<MapBannerInfo | null>(() => {
    if (mapError) {
      return {
        kind: mapError.kind === 'stale' ? 'warn' : 'error',
        text: mapError.message,
        action: mapError.kind === 'error' ? 'retry' : 'recompile',
      };
    }
    if (compile.pdfJobId && compile.stale && !pendingRecompile && compile.status !== 'compiling') {
      return { kind: 'warn', text: t('visual.map.stale'), action: 'recompile' };
    }
    return null;
  }, [compile.pdfJobId, compile.stale, compile.status, mapError, pendingRecompile, t]);

  const trialTableEditSummary = useMemo(() => {
    const edit = trialResult?.tableEdit ?? null;
    if (!edit) return null;
    return t('visual.trial.tableEditSummary', {
      cells: edit.changedCells.length,
      highlights: edit.highlightChanges.length,
    });
  }, [t, trialResult]);

  /* ----------------------------- Selection & source highlight ----------------------------- */

  const clearSelectionInternal = useCallback(() => {
    setSelectedBoth(null);
    syncDraft(null);
    useEditorStore.getState().setSourceHighlight(null);
  }, [setSelectedBoth, syncDraft]);

  const openSourceRange = useCallback(
    (file: string, start: number, end: number, focus: boolean): boolean => {
      const docs = useProjectStore.getState().documents;
      const pid = projectIdRef.current;
      const normalized = file.replace(/\\/g, '/').replace(/^\.\//, '');
      const doc = docs.find((item) => item.projectId === pid && item.path === normalized);
      if (!doc) {
        toastWarning(t('visual.toast.sourceMissingTitle'), t('visual.toast.sourceMissing', { file }));
        return false;
      }
      const length = doc.content.length;
      const safeStart = Math.max(0, Math.min(length, Math.floor(start)));
      const safeEnd = Math.max(safeStart, Math.min(length, Math.floor(end)));
      openDocumentTab(pid, doc.id);
      useEditorStore.getState().setSourceHighlight({ documentId: doc.id, start: safeStart, end: safeEnd });
      if (focus) {
        onEnsureSourceVisibleRef.current();
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            emitSourceCommand({ kind: 'select-range', documentId: doc.id, start: safeStart, end: safeEnd, focus: true });
          });
        });
      }
      return true;
    },
    [t],
  );

  const openSourceForMapped = useCallback(
    (mapped: MappedFloatGeometry, focus = false): boolean => {
      return openSourceRange(mapped.sourceFile, mapped.sourceRange.start, mapped.sourceRange.end, focus);
    },
    [openSourceRange],
  );

  const selectObject = useCallback(
    (objectId: string) => {
      const map = objectMapRef.current;
      if (!map) return;
      const mapped = map.objects.find((item) => item.objectId === objectId);
      if (!mapped) return;
      setInspectorOpen(true);
      if (selectedRef.current === objectId && draftRef.current) {
        openSourceForMapped(mapped, false);
        return;
      }
      setSelectedBoth(objectId);
      const current = getObjectCurrentValues(map, mapped);
      syncDraft(createDraftForObject(current));
      openSourceForMapped(mapped, false);
    },
    [openSourceForMapped, setSelectedBoth, syncDraft],
  );

  const clearSelection = useCallback(() => {
    clearSelectionInternal();
  }, [clearSelectionInternal]);

  const closeInspector = useCallback(() => {
    clearSelectionInternal();
    setInspectorOpen(false);
    setTableEditorOpen(false);
    syncTablePlan(null);
  }, [clearSelectionInternal, syncTablePlan]);

  const reopenInspector = useCallback(() => {
    if (interactionModeRef.current === 'layout') setInspectorOpen(true);
  }, []);

  const locateSource = useCallback(() => {
    const map = objectMapRef.current;
    const id = selectedRef.current;
    const mapped = findMappedObject(map, id);
    if (!mapped) return;
    openSourceForMapped(mapped, true);
  }, [openSourceForMapped]);

  const locateSourceRange = useCallback(
    (file: string, range: SourceRange) => {
      openSourceRange(file, range.start, range.end, true);
    },
    [openSourceRange],
  );

  /* ----------------------------- Trial state helpers ----------------------------- */

  const clearTrialState = useCallback(() => {
    candidateIdRef.current = null;
    trialAbortRef.current = null;
    trialResultRef.current = null;
    trialPatchesRef.current = [];
    trialBaseFilesRef.current = [];
    trialSummaryRef.current = null;
    trialKindRef.current = null;
    cancelRequestedRef.current = false;
    cancelSentRef.current = null;
    setCandidateId(null);
    setCandidate(null);
    setTrialResult(null);
    setTrialError(null);
    setTrialLogs([]);
    setTrialPatches([]);
    setTrialBaseFiles([]);
    setTrialSummary(null);
    setTrialKind(null);
    setCancelling(false);
    setDiffOpen(false);
    setApplyConfirmOpen(false);
    setPhase('idle');
  }, [setPhase]);

  const stopPendingTrial = useCallback(() => {
    const pending = isPendingPhase(trialPhaseRef.current);
    if (pending) {
      trialRunRef.current += 1;
      try {
        trialAbortRef.current?.abort();
      } catch {
        /* ignore */
      }
      trialAbortRef.current = null;
      const cid = candidateIdRef.current;
      if (cid) void cancelTrial(projectIdRef.current, cid).catch(() => undefined);
      cancelRequestedRef.current = false;
      cancelSentRef.current = null;
    }
  }, []);

  /**
   * True while a trial is pending/finished/errored or a candidate exists. When
   * sources go stale mid-trial we keep the map + trial panel so the user can
   * still inspect the candidate and any Apply attempt surfaces the conflict
   * modal (instead of silently dropping the trial).
   */
  const hasTrialContext = useCallback((): boolean => {
    return (
      isPendingPhase(trialPhaseRef.current) ||
      trialPhaseRef.current === 'error' ||
      Boolean(trialResultRef.current) ||
      Boolean(candidateIdRef.current)
    );
  }, []);

  /* ----------------------------- AI auto-hide ----------------------------- */

  const restoreAiIfAutoHidden = useCallback(() => {
    if (!autoHiddenAiRef.current) return;
    autoHiddenAiRef.current = false;
    const app = useAppStore.getState();
    if (!app.layout.aiOpen) app.toggleAi(true);
  }, []);

  /* ----------------------------- Exit layout ----------------------------- */

  const exitLayoutInternal = useCallback(
    (reason: string, opts?: { silent?: boolean }) => {
      stopPendingTrial();
      clearTrialState();
      setTableEditorOpen(false);
      syncTablePlan(null);
      clearSelectionInternal();
      setInspectorOpen(false);
      setModeBoth('browse');
      restoreAiIfAutoHidden();
      if (!opts?.silent && reason === 'stale') {
        toastWarning(t('visual.map.staleWhileEditingTitle'), t('visual.map.staleWhileEditing'));
      }
    },
    [clearSelectionInternal, clearTrialState, restoreAiIfAutoHidden, setModeBoth, stopPendingTrial, syncTablePlan, t],
  );
  exitLayoutRef.current = exitLayoutInternal;

  /* ----------------------------- Map lifecycle ----------------------------- */

  const clearMap = useCallback(() => {
    mapRequestRef.current += 1;
    mapJobKeyRef.current = null;
    objectMapRef.current = null;
    setObjectMap(null);
    setMapStateBoth('idle');
    setMapError(null);
    if (selectedRef.current) clearSelectionInternal();
    setTableEditorOpen(false);
    syncTablePlan(null);
  }, [clearSelectionInternal, setMapStateBoth, syncTablePlan]);

  const applyMapSelection = useCallback(
    (
      map: DocumentObjectMap,
      preserveSelection: boolean,
      previousSelectedId?: string | null,
      previousSelectedLabel?: string | null,
    ) => {
      const prevId = preserveSelection ? previousSelectedId ?? selectedRef.current : null;
      let nextId: string | null = null;
      if (prevId) {
        if (map.objects.some((item) => item.objectId === prevId)) nextId = prevId;
        else if (previousSelectedLabel) {
          nextId = map.objects.find((item) => item.label === previousSelectedLabel)?.objectId ?? null;
        }
      }
      if (nextId) {
        setSelectedBoth(nextId);
        const mapped = map.objects.find((item) => item.objectId === nextId)!;
        const current = getObjectCurrentValues(map, mapped);
        syncDraft(createDraftForObject(current));
        if (interactionModeRef.current === 'layout') {
          openSourceForMapped(mapped, false);
        }
      } else {
        setSelectedBoth(null);
        syncDraft(null);
        if (useEditorStore.getState().sourceHighlight) useEditorStore.getState().setSourceHighlight(null);
      }
    },
    [openSourceForMapped, setSelectedBoth, syncDraft],
  );

  const loadMap = useCallback(
    async (
      pid: string,
      jobId: string,
      opts: {
        preserveSelection?: boolean;
        previousSelectedId?: string | null;
        previousSelectedLabel?: string | null;
      } = {},
    ): Promise<DocumentObjectMap | null> => {
      const token = ++mapRequestRef.current;
      const key = pid + '|' + jobId;
      mapJobKeyRef.current = key;
      const oldMap = objectMapRef.current;
      const prevId = opts.preserveSelection
        ? opts.previousSelectedId ?? selectedRef.current ?? oldMap?.objects.find((item) => item.objectId === selectedRef.current)?.objectId ?? null
        : null;
      const prevLabel =
        opts.previousSelectedLabel ??
        (prevId ? oldMap?.objects.find((item) => item.objectId === prevId)?.label : undefined);
      setMapStateBoth('loading');
      setMapError(null);
      try {
        const map = await getObjectMap(pid, jobId);
        if (token !== mapRequestRef.current || !mountedRef.current) return null;
        if (projectIdRef.current !== pid) return null;
        const compNow = useEditorStore.getState().compile;
        if (compNow.status === 'compiling' || compNow.stale || compNow.pdfJobId !== jobId) {
          // Stale response: the effect will clear / refetch for the new state.
          mapJobKeyRef.current = null;
          return null;
        }
        objectMapRef.current = map;
        setObjectMap(map);
        setMapStateBoth('ready');
        setMapError(null);
        applyMapSelection(map, Boolean(opts.preserveSelection), prevId, prevLabel ?? null);
        return map;
      } catch (error) {
        if (token !== mapRequestRef.current || !mountedRef.current) return null;
        objectMapRef.current = null;
        setObjectMap(null);
        setMapStateBoth('error');
        const info = classifyMapError(error, t);
        setMapError(info);
        if (interactionModeRef.current === 'layout') {
          exitLayoutRef.current('map-error', { silent: true });
          toastWarning(info.message);
        }
        if (info.kind === 'stale') {
          void refreshCompileStaleness(pid).catch(() => undefined);
        }
        return null;
      }
    },
    [applyMapSelection, setMapStateBoth, t],
  );

  const retryMap = useCallback(() => {
    const comp = useEditorStore.getState().compile;
    if (!comp.pdfJobId || comp.stale || comp.status === 'compiling') {
      onRecompileRef.current();
      return;
    }
    void loadMap(projectIdRef.current, comp.pdfJobId, { preserveSelection: false });
  }, [loadMap]);

  /* ----------------------------- Enter / toggle layout edit ----------------------------- */

  const enterLayout = useCallback((): boolean => {
    const comp = useEditorStore.getState().compile;
    const map = objectMapRef.current;
    if (!map || !comp.pdfJobId || comp.stale || comp.status === 'compiling' || mapStateRef.current !== 'ready') {
      toastWarning(t('visual.toolbar.layoutEditBlockedTitle'), layoutEditTitle);
      return false;
    }
    const app = useAppStore.getState();
    if (activeTabKind !== 'file') {
      if (mainDocId) openDocumentTab(projectIdRef.current, mainDocId);
    }
    const uiPatch: { mode?: 'split'; previewMode?: 'real'; compileOpen?: boolean } = {};
    if (app.editorUi.mode !== 'split') uiPatch.mode = 'split';
    if ((app.editorUi.previewMode ?? 'auto') === 'demo') uiPatch.previewMode = 'real';
    /* Give the PDF + inspector room; the build log can be reopened from the status bar. */
    if (app.editorUi.compileOpen) uiPatch.compileOpen = false;
    if (Object.keys(uiPatch).length > 0) app.setEditorUi(uiPatch);
    if (app.layout.aiOpen) {
      autoHiddenAiRef.current = true;
      app.toggleAi(false);
    }
    setPending(false);
    setModeBoth('layout');
    setInspectorOpen(true);
    setConflict(null);
    return true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTabKind, layoutEditTitle, mainDocId, setModeBoth, setPending, t]);

  const toggleLayoutEdit = useCallback(() => {
    if (interactionModeRef.current === 'layout') {
      exitLayoutRef.current('toggle', { silent: true });
      return;
    }
    enterLayout();
  }, [enterLayout]);

  const handleInteractionModeChange = useCallback(
    (next: PdfInteractionMode) => {
      if (next === 'layout') {
        if (interactionModeRef.current === 'layout') return;
        enterLayout();
        return;
      }
      if (interactionModeRef.current === 'layout') {
        exitLayoutRef.current('preview-mode', { silent: true });
        setModeBoth(next === 'sync' ? 'sync' : 'browse');
        return;
      }
      setModeBoth(next);
    },
    [enterLayout, setModeBoth],
  );

  /* ----------------------------- Draft editing ----------------------------- */

  const updateDraft = useCallback(
    (next: LayoutDraft) => {
      syncDraft(next);
    },
    [syncDraft],
  );

  const resetDraft = useCallback(() => {
    const map = objectMapRef.current;
    const mapped = findMappedObject(map, selectedRef.current);
    if (!map || !mapped) return;
    syncDraft(createDraftForObject(getObjectCurrentValues(map, mapped)));
    setTableEditorOpen(false);
    syncTablePlan(null);
  }, [syncDraft, syncTablePlan]);

  const clearDraftTarget = useCallback(() => {
    const currentDraft = draftRef.current;
    if (!currentDraft) return;
    syncDraft({ ...currentDraft, target: { kind: 'keep' }, reason: '', reasonKind: 'properties' });
  }, [syncDraft]);

  /* ----------------------------- Trial actions ----------------------------- */

  const applyResultToCompile = useCallback(
    (latest: {
      available?: boolean;
      stale?: boolean;
      result?: {
        status: string;
        logs?: CompileLogLine[];
        diagnostics?: unknown[];
        errors?: number;
        warnings?: number;
        finishedAt?: string;
        durationMs?: number;
        pages?: number;
        jobId?: string;
        exitCode?: number | null;
        mainFile?: string;
        message?: string;
        engine?: string;
        pdf?: { jobId?: string; pages?: number; compiledAt?: string } | null;
        currentPdf?: { jobId?: string; pages?: number; compiledAt?: string } | null;
      };
    } | null,
    staleOverride?: boolean,
  ): string | null => {
    const editorStore = useEditorStore.getState();
    const currentCompile = editorStore.compile;
    if (latest?.available && latest.result) {
      const result = latest.result;
      const pdf = result.pdf ?? result.currentPdf ?? null;
      const pages = pdf?.pages ?? result.pages ?? currentCompile.pages;
      editorStore.setCompile({
        status: result.status === 'warning' ? 'warning' : 'success',
        logs: result.logs ?? [],
        diagnostics: (result.diagnostics ?? []) as never,
        errors: result.errors ?? 0,
        warnings: result.warnings ?? 0,
        lastCompiledAt: result.finishedAt ?? currentCompile.lastCompiledAt,
        durationMs: result.durationMs ?? currentCompile.durationMs,
        pages,
        currentPage: Math.min(Math.max(1, currentCompile.currentPage || 1), Math.max(1, pages)),
        jobId: result.jobId ?? currentCompile.jobId,
        pdfJobId: pdf?.jobId ?? null,
        pdfPages: pdf?.pages ?? 0,
        pdfCompiledAt: pdf?.compiledAt ?? null,
        pdfEngine: (result.engine as never) ?? currentCompile.pdfEngine,
        stale: staleOverride ?? Boolean(latest.stale),
        cached: false,
        exitCode: result.exitCode ?? null,
        dockTab: (result.diagnostics ?? []).some((item) => (item as { severity?: string }).severity === 'error') ? 'problems' : 'log',
        mainFile: result.mainFile ?? currentCompile.mainFile,
        message: result.message ?? null,
        compileSource: 'local',
        cancelRequested: false,
      });
      return pdf?.jobId ?? null;
    }
    editorStore.setCompile({ stale: staleOverride ?? true });
    return null;
  }, []);

  const syncDocsFromServer = useCallback(async (pid: string) => {
    try {
      await hydrateProjectFiles(pid);
      /* Keep generated Smart Table mirrors consistent with the updated marker
         block after apply/undo/redo. Mirrors are excluded from the server
         source fingerprint (v3), so syncing them cannot stale the build or
         invalidate the just-written transaction. */
      syncDerivedTableMirrors(pid);
      await flushProjectFiles(pid, 'external');
    } catch {
      /* hydrate is best-effort; docs are already on disk after apply/undo */
    }
  }, []);

  const startTrial = useCallback(
    async (input: {
      patches: SourcePatch[];
      intent: LayoutIntent | null;
      tableEdit: TableEditSummary | null;
      label: string;
      kind: 'layout' | 'table';
      summary: VisualSummary | null;
      baseFiles: { path: string; content: string }[];
    }): Promise<void> => {
      if (applyBusyRef.current || historyBusyRef.current || isPendingPhase(trialPhaseRef.current)) {
        toastWarning(t('visual.toast.busyTitle'), t('visual.toast.busy'));
        return;
      }
      const mapNow = objectMapRef.current;
      if (!mapNow) {
        toastWarning(t('visual.trial.startErrorTitle'), t('visual.map.unavailable'));
        return;
      }
      if (!input.patches || input.patches.length === 0) {
        toastWarning(t('visual.inspector.noChanges'), t('visual.trial.noChangesForTrial'));
        return;
      }
      const runId = ++trialRunRef.current;
      stopPendingTrial();
      // stopPendingTrial increments runRef only when a trial was pending; re-anchor.
      trialRunRef.current = runId;
      trialAbortRef.current = null;
      candidateIdRef.current = null;
      cancelRequestedRef.current = false;
      cancelSentRef.current = null;
      trialPatchesRef.current = input.patches;
      trialBaseFilesRef.current = input.baseFiles;
      trialSummaryRef.current = input.summary;
      trialKindRef.current = input.kind;
      trialResultRef.current = null;
      setCandidateId(null);
      setCandidate(null);
      setTrialResult(null);
      setTrialError(null);
      setTrialLogs([]);
      setTrialPatches(input.patches);
      setTrialBaseFiles(input.baseFiles);
      setTrialSummary(input.summary);
      setTrialKind(input.kind);
      setCancelling(false);
      setDiffOpen(false);
      setApplyConfirmOpen(false);
      setPhase('preparing');
      try {
        await flushProjectFiles(projectIdRef.current, 'manual');
        if (runId !== trialRunRef.current || !mountedRef.current) return;
        await refreshCompileStaleness(projectIdRef.current);
        if (runId !== trialRunRef.current || !mountedRef.current) return;
        const compNow = useEditorStore.getState().compile;
        if (compNow.status === 'compiling') {
          setPhase('error');
          setTrialError(t('visual.trial.officialRunning'));
          return;
        }
        if (compNow.stale || !compNow.pdfJobId || compNow.pdfJobId !== mapNow.jobId) {
          setPhase('error');
          setTrialError(t('visual.trial.conflictStale'));
          toastWarning(t('visual.trial.conflictStaleTitle'), t('visual.trial.conflictStale'));
          return;
        }
        const baseReq = buildCompileRequest(projectIdRef.current);
        const controller = new AbortController();
        trialAbortRef.current = controller;
        setPhase('running');
        const request: TrialRequest = {
          projectId: projectIdRef.current,
          baseFingerprint: mapNow.fingerprint,
          baseJobId: mapNow.jobId,
          patches: input.patches,
          intent: input.intent ?? null,
          tableEdit: input.tableEdit ?? null,
          label: input.label,
          engine: baseReq?.engine,
          bibliography:
            baseReq?.bibliography === 'bibtex' || baseReq?.bibliography === 'biber'
              ? baseReq.bibliography
              : 'auto',
          synctex: true,
          timeoutMs: baseReq?.timeoutMs,
        };
        let streamed: CompileLogLine[] = [];
        const result = await runTrial(
          request,
          {
            onCandidate: (cid, _pid) => {
              if (runId !== trialRunRef.current) return;
              candidateIdRef.current = cid;
              setCandidateId(cid);
              if (cancelRequestedRef.current && cancelSentRef.current !== cid) {
                cancelSentRef.current = cid;
                void cancelTrial(projectIdRef.current, cid).catch(() => undefined);
              }
            },
            onLog: (line) => {
              if (runId !== trialRunRef.current) return;
              streamed = [...streamed.slice(-600), line];
              setTrialLogs((prev) => [...prev.slice(-600), line]);
            },
          },
          { signal: controller.signal },
        );
        if (runId !== trialRunRef.current || !mountedRef.current) return;
        trialAbortRef.current = null;
        setCancelling(false);
        const finalCid = result.candidateId || candidateIdRef.current || '';
        const wasCancelled = cancelRequestedRef.current || result.status === 'cancelled';
        const finalLogs = result.logs && result.logs.length > 0 ? result.logs : streamed;
        trialResultRef.current = result;
        setTrialResult(result);
        setTrialLogs(finalLogs);
        setCandidateId(finalCid || null);
        if (wasCancelled) {
          setCandidate(null);
          setPhase('error');
          setTrialError(t('visual.trial.cancelled'));
          toastWarning(t('visual.trial.cancelToastTitle'), t('visual.trial.cancelled'));
          return;
        }
        if (result.candidatePdfUrl && finalCid) {
          const url = result.candidatePdfUrl || candidatePdfUrl(projectIdRef.current, finalCid);
          setCandidate({ candidateId: finalCid, pdfUrl: url, pages: result.pages || mapNow.pageCount });
        } else {
          setCandidate(null);
        }
        setPhase('done');
      } catch (error) {
        if (runId !== trialRunRef.current || !mountedRef.current) return;
        trialAbortRef.current = null;
        setCancelling(false);
        if ((error as Error)?.name === 'AbortError') {
          setPhase('error');
          setTrialError(t('visual.trial.cancelled'));
          return;
        }
        const message = visualErrorText(error, t);
        const stale = isStaleError(error);
        setPhase('error');
        setTrialError(message);
        if (stale) {
          toastWarning(t('visual.trial.startErrorTitle'), message);
          void refreshCompileStaleness(projectIdRef.current).catch(() => undefined);
        } else if (error instanceof LocalServiceError && error.code === 'synctex-required') {
          toastWarning(t('visual.trial.startErrorTitle'), message);
          void refreshCompileStaleness(projectIdRef.current).catch(() => undefined);
        }
      }
    },
    [setPhase, stopPendingTrial, t],
  );

  const startLayoutTrial = useCallback(() => {
    const map = objectMapRef.current;
    const current = currentValues;
    const currentDraft = draftRef.current;
    if (!map || !current || !currentDraft) return;
    const intent = draftToIntent(currentDraft, map, current, t);
    const files = snapshotProjectFiles(projectIdRef.current, useProjectStore.getState().documents);
    const plan = planLayoutPatches({ map, files, objectId: current.objectId, intent });
    const summary = describeIntent(intent, current, map, t);
    if (plan.violations.length > 0) {
      toastWarning(t('visual.inspector.trialBlockedTitle'), plan.violations.join('; '));
      return;
    }
    if (plan.noop || plan.patches.length === 0) {
      toastWarning(t('visual.inspector.noChanges'), t('visual.inspector.noopHint'));
      return;
    }
    void startTrial({
      patches: plan.patches,
      intent,
      tableEdit: null,
      label: plan.summary || summary.detail || currentDraft.reason || 'layout edit',
      kind: 'layout',
      summary: { title: summary.title, detail: summary.detail, targetLabel: summary.targetLabel },
      baseFiles: files,
    });
  }, [currentValues, startTrial, t]);

  const cancelActiveTrial = useCallback(async () => {
    if (!isPendingPhase(trialPhaseRef.current)) return;
    const wasCancelled = cancelRequestedRef.current;
    cancelRequestedRef.current = true;
    setCancelling(true);
    const runId = trialRunRef.current;
    const cid = candidateIdRef.current;
    if (cid) {
      cancelSentRef.current = cid;
      try {
        await cancelTrial(projectIdRef.current, cid);
      } catch {
        /* the stream may still settle; watchdog below covers lost responses */
      }
    } else if (!wasCancelled) {
      // Candidate id not emitted yet: onCandidate will forward the cancel request.
      window.setTimeout(() => {
        if (trialRunRef.current === runId && isPendingPhase(trialPhaseRef.current) && !candidateIdRef.current) {
          try {
            trialAbortRef.current?.abort();
          } catch {
            /* ignore */
          }
          setCancelling(false);
          setPhase('error');
          setTrialError(t('visual.trial.cancelled'));
        }
      }, 4000);
      return;
    }
    window.setTimeout(() => {
      if (trialRunRef.current === runId && isPendingPhase(trialPhaseRef.current)) {
        try {
          trialAbortRef.current?.abort();
        } catch {
          /* ignore */
        }
        setCancelling(false);
      }
    }, 8000);
  }, [setPhase, t]);

  const discardTrial = useCallback(
    (opts: { resetDraft?: boolean; keepTableEditor?: boolean; silent?: boolean } = {}) => {
      const hadTrial = isPendingPhase(trialPhaseRef.current) || Boolean(trialResultRef.current) || Boolean(candidateIdRef.current);
      stopPendingTrial();
      clearTrialState();
      const map = objectMapRef.current;
      const mapped = findMappedObject(map, selectedRef.current);
      if (opts.resetDraft !== false && map && mapped) {
        syncDraft(createDraftForObject(getObjectCurrentValues(map, mapped)));
      }
      syncTablePlan(null);
      if (!opts.keepTableEditor) setTableEditorOpen(false);
      if (hadTrial && !opts.silent) {
        toastSuccess(t('visual.trial.discardedToast'), t('visual.trial.discardedDesc'));
      }
    },
    [clearTrialState, stopPendingTrial, syncDraft, syncTablePlan, t],
  );

  const retryTrial = useCallback(() => {
    if (applyBusyRef.current || historyBusyRef.current || isPendingPhase(trialPhaseRef.current)) return;
    if (trialKindRef.current === 'table') {
      const plan = tablePlanRef.current;
      if (!plan || plan.patches.length === 0) {
        toastWarning(t('visual.inspector.noChanges'), t('visual.trial.noChangesForTrial'));
        return;
      }
      const map = objectMapRef.current;
      const current = currentValues;
      const files = snapshotProjectFiles(projectIdRef.current, useProjectStore.getState().documents);
      void startTrial({
        patches: plan.patches,
        intent: null,
        tableEdit: plan.tableEdit,
        label: plan.summary || 'Smart Table edit',
        kind: 'table',
        summary: {
          title: current ? objectDisplayName(current.mapped, current.pom, t) : t('visual.object.table'),
          detail: plan.summary || t('visual.trial.tableEdit'),
        },
        baseFiles: files,
      });
      return;
    }
    startLayoutTrial();
  }, [currentValues, startLayoutTrial, startTrial, t]);
  retryTrialRef.current = retryTrial;

  /* ----------------------------- Drop / blocked ----------------------------- */

  const handleLayoutDrop = useCallback(
    (drop: PdfLayoutDrop) => {
      const map = objectMapRef.current;
      if (!map || !drop?.objectId) return;
      const mapped = map.objects.find((item) => item.objectId === drop.objectId);
      if (!mapped) return;
      const template: TemplateProfile = map.template ?? map.model.template;
      const current = getObjectCurrentValues(map, mapped);
      const nextDraft = draftFromDrop(current, drop, template);
      const intent = draftToIntent(nextDraft, map, current, t);
      const files = snapshotProjectFiles(projectIdRef.current, useProjectStore.getState().documents);
      const plan = planLayoutPatches({ map, files, objectId: current.objectId, intent });
      const summary = describeIntent(intent, current, map, t);
      setSelectedBoth(drop.objectId);
      setInspectorOpen(true);
      syncDraft(nextDraft);
      openSourceForMapped(mapped, false);
      if (plan.violations.length > 0) {
        toastWarning(t('visual.toast.dropBlocked'), plan.violations.join('; '));
        return;
      }
      if (plan.noop || plan.patches.length === 0) {
        toastWarning(t('visual.inspector.noChanges'), t('visual.inspector.noopHint'));
        return;
      }
      void startTrial({
        patches: plan.patches,
        intent,
        tableEdit: null,
        label: plan.summary || summary.detail || drop.zoneLabel || 'drag layout',
        kind: 'layout',
        summary: { title: summary.title, detail: summary.detail, targetLabel: summary.targetLabel },
        baseFiles: files,
      });
    },
    [openSourceForMapped, setSelectedBoth, startTrial, syncDraft, t],
  );

  const handleLayoutBlocked = useCallback(
    (info: PdfLayoutBlockedInfo) => {
      toastWarning(t('visual.toast.dropBlocked'), info.reason || info.zoneLabel);
    },
    [t],
  );

  /* ----------------------------- Conflict helpers ----------------------------- */

  const openConflict = useCallback(
    (kind: VisualConflictState['kind'], error: unknown, fallbackMessage: string) => {
      setApplyConfirmOpen(false);
      const details = error instanceof LocalServiceError
        ? (error.details as {
            conflicts?: PatchConflictDetail[];
            baseFingerprint?: string;
            currentFingerprint?: string;
            expectedFingerprint?: string;
          } | undefined)
        : undefined;
      const rawMessage = error instanceof LocalServiceError ? error.message : '';
      const next: VisualConflictState = {
        kind,
        title: conflictTitle(kind, t),
        message: rawMessage ? fallbackMessage + ' ' + t('visual.conflict.serverSaid', { message: rawMessage }) : fallbackMessage,
        conflicts: details?.conflicts,
        baseFingerprint: details?.baseFingerprint ?? details?.expectedFingerprint ?? objectMapRef.current?.fingerprint ?? null,
        currentFingerprint: details?.currentFingerprint ?? null,
      };
      conflictRef.current = next;
      setConflict(next);
    },
    [t],
  );

  const dismissConflict = useCallback(async () => {
    const current = conflictRef.current;
    if (!current) return;
    conflictRef.current = null;
    setConflict(null);
    setConflictBusy(true);
    try {
      const pid = projectIdRef.current;
      await hydrateProjectFiles(pid);
      await refreshCompileStaleness(pid);
      const comp = useEditorStore.getState().compile;
      if (interactionModeRef.current === 'layout') {
        if (!comp.pdfJobId || comp.stale || comp.status === 'compiling') {
          exitLayoutRef.current(comp.stale ? 'stale' : 'map', { silent: true });
        } else {
          mapJobKeyRef.current = null;
          await loadMap(pid, comp.pdfJobId, { preserveSelection: true });
        }
      } else if (comp.pdfJobId && !comp.stale && comp.status !== 'compiling') {
        mapJobKeyRef.current = null;
        await loadMap(pid, comp.pdfJobId, { preserveSelection: false });
      }
      toastSuccess(t('visual.conflict.refreshedToast'));
    } catch (error) {
      toastError(t('visual.conflict.refreshFailed'), errorMessage(error));
    } finally {
      setConflictBusy(false);
    }
  }, [loadMap, t]);

  /* ----------------------------- Apply ----------------------------- */

  const applyChanges = useCallback(async (confirmed = false) => {
    if (applyBusyRef.current || historyBusyRef.current) return;
    const result = trialResultRef.current;
    if (!result || !result.ok || result.validation.status === 'compile-failed') return;
    const requiresConfirm = ['partial', 'unsatisfied', 'unverifiable'].includes(result.validation.status);
    if (requiresConfirm && !confirmed) {
      setApplyConfirmOpen(true);
      return;
    }
    setApplyConfirmOpen(false);
    const runId = ++applyRunRef.current;
    setApplyBusyBoth(true);
    try {
      const mapNow = objectMapRef.current;
      if (!mapNow) {
        openConflict('apply', null, t('visual.conflict.staleBeforeApply'));
        stopPendingTrial();
        clearTrialState();
        setTableEditorOpen(false);
        syncTablePlan(null);
        return;
      }
      await flushProjectFiles(projectIdRef.current, 'manual');
      if (!mountedRef.current) return;
      await refreshCompileStaleness(projectIdRef.current);
      if (!mountedRef.current) return;
      const compNow = useEditorStore.getState().compile;
      if (compNow.status === 'compiling') {
        toastWarning(t('visual.trial.officialRunning'));
        return;
      }
      if (compNow.stale || !compNow.pdfJobId || compNow.pdfJobId !== mapNow.jobId) {
        openConflict('apply', null, t('visual.conflict.staleBeforeApply'));
        stopPendingTrial();
        clearTrialState();
        setTableEditorOpen(false);
        syncTablePlan(null);
        return;
      }
      const prevSelectedId = selectedRef.current;
      const prevLabel = prevSelectedId ? mapNow.objects.find((item) => item.objectId === prevSelectedId)?.label : undefined;
      const intent = result.intent ?? null;
      const tableEdit = result.tableEdit ?? null;
      const response = await applyVisualPatches({
        projectId: projectIdRef.current,
        baseFingerprint: mapNow.fingerprint,
        patches: result.patches,
        ...(result.candidateId ? { candidateId: result.candidateId } : {}),
        intent,
        tableEdit,
        reason: intent?.reason ?? (tableEdit ? t('visual.trial.reasonTable') : t('visual.trial.applyReason')),
        objectId: intent?.objectId ?? tableEdit?.tableObjectId,
      });
      if (runId !== applyRunRef.current || !mountedRef.current) return;
      await syncDocsFromServer(projectIdRef.current);
      const stale = Boolean(response.stale);
      const latestPdf = response.latest?.available && response.latest.result
        ? response.latest.result.pdf ?? response.latest.result.currentPdf ?? null
        : null;
      const promotedJobId =
        response.promoted && !stale
          ? response.promotedJobId ?? latestPdf?.jobId ?? null
          : null;
      if (promotedJobId) {
        mapJobKeyRef.current =
          interactionModeRef.current === 'layout' ? projectIdRef.current + '|' + promotedJobId : null;
      }
      /* Mark the pending-recompile intent BEFORE the compile store flips stale so
         the layout-mode effect exits silently instead of showing the generic
         "sources changed" toast on top of our apply toast. */
      pendingRecompileRef.current = !(response.promoted && !stale && promotedJobId);
      applyResultToCompile(response.latest, stale);
      // Clear candidate/trial + table editor; keep layout mode only when promoted.
      stopPendingTrial();
      clearTrialState();
      setTableEditorOpen(false);
      syncTablePlan(null);
      if (response.promoted && !stale && promotedJobId) {
        setPending(false);
        const nextMap = await loadMap(projectIdRef.current, promotedJobId, {
          preserveSelection: true,
          previousSelectedId: prevSelectedId,
          previousSelectedLabel: prevLabel,
        });
        const pages = nextMap?.pageCount ?? useEditorStore.getState().compile.pdfPages ?? 0;
        toastSuccess(t('visual.trial.appliedPromoted'), t('visual.trial.appliedPromotedDesc', { pages }));
      } else {
        setPending(true, t('visual.trial.appliedNotPromotedDesc'));
        exitLayoutRef.current('applied-stale', { silent: true });
        toastWarning(t('visual.trial.appliedNotPromoted'), t('visual.trial.appliedNotPromotedDesc'));
      }
    } catch (error) {
      if (runId !== applyRunRef.current || !mountedRef.current) return;
      const code = error instanceof LocalServiceError ? error.code : '';
      if (isConflictCode(code)) {
        openConflict('apply', error, t('visual.conflict.desc'));
        stopPendingTrial();
        clearTrialState();
        setTableEditorOpen(false);
        syncTablePlan(null);
      } else if (code === 'candidate-not-found') {
        toastError(t('visual.trial.applyFailedTitle'), t('visual.trial.candidateNotFound'));
        stopPendingTrial();
        clearTrialState();
      } else if (code === 'official-compile-running') {
        toastWarning(t('visual.trial.applyFailedTitle'), t('visual.trial.officialRunning'));
      } else if (code === 'empty-patches') {
        toastError(t('visual.trial.applyFailedTitle'), t('visual.trial.emptyPatches'));
      } else {
        toastError(t('visual.trial.applyFailedTitle'), visualErrorText(error, t));
      }
    } finally {
      setApplyBusyBoth(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyResultToCompile, clearTrialState, loadMap, openConflict, setApplyBusyBoth, setPending, stopPendingTrial, syncDocsFromServer, syncTablePlan, t]);

  const requestApplyConfirm = useCallback(() => setApplyConfirmOpen(true), []);
  const cancelApplyConfirm = useCallback(() => setApplyConfirmOpen(false), []);
  const confirmApply = useCallback(() => {
    setApplyConfirmOpen(false);
    void applyChanges(true);
  }, [applyChanges]);

  /* ----------------------------- Undo / redo ----------------------------- */

  const applyHistorySuccess = useCallback(
    async (
      direction: 'undo' | 'redo',
      response: {
        files: { path: string; content: string; version?: string }[];
        latest: unknown;
        stale: boolean;
      },
    ) => {
      await syncDocsFromServer(projectIdRef.current);
      const latest = response.latest as Parameters<typeof applyResultToCompile>[0];
      const stale = Boolean(response.stale);
      const latestPdf = latest?.available && latest.result
        ? latest.result.pdf ?? latest.result.currentPdf ?? null
        : null;
      const newJobId = latestPdf?.jobId ?? null;
      const willBeStale = stale || !newJobId;
      if (!stale && newJobId) {
        mapJobKeyRef.current =
          interactionModeRef.current === 'layout' ? projectIdRef.current + '|' + newJobId : null;
      }
      pendingRecompileRef.current = willBeStale;
      applyResultToCompile(latest, stale);
      stopPendingTrial();
      clearTrialState();
      setTableEditorOpen(false);
      syncTablePlan(null);
      const title = direction === 'undo' ? t('visual.toast.undoSuccess') : t('visual.toast.redoSuccess');
      if (willBeStale) {
        setPending(
          true,
          direction === 'undo' ? t('visual.toast.undoStale') : t('visual.toast.redoStale'),
        );
        exitLayoutRef.current('history-stale', { silent: true });
        toastWarning(title, direction === 'undo' ? t('visual.toast.undoStale') : t('visual.toast.redoStale'));
        return;
      }
      setPending(false);
      const compNow = useEditorStore.getState().compile;
      let mapLoaded = false;
      if (interactionModeRef.current === 'layout') {
        const nextMap = await loadMap(projectIdRef.current, newJobId, { preserveSelection: true });
        mapLoaded = Boolean(nextMap);
      }
      toastSuccess(
        title,
        direction === 'undo' ? t('visual.toast.undoPromoted') : t('visual.toast.redoPromoted'),
      );
      if (interactionModeRef.current === 'layout' && !mapLoaded) {
        // map error banner handles the failure; avoid a false success impression.
        void compNow;
      }
    },
    [applyResultToCompile, clearTrialState, loadMap, setPending, stopPendingTrial, syncDocsFromServer, syncTablePlan, t],
  );

  const runHistory = useCallback(
    async (direction: 'undo' | 'redo') => {
      if (applyBusyRef.current || historyBusyRef.current || isPendingPhase(trialPhaseRef.current)) {
        toastWarning(t('visual.toast.busyTitle'), t('visual.toast.busy'));
        return;
      }
      setHistoryBusyBoth(true);
      try {
        await flushProjectFiles(projectIdRef.current, 'manual');
        if (!mountedRef.current) return;
        const response = direction === 'undo' ? await undoVisualPatch(projectIdRef.current) : await redoVisualPatch(projectIdRef.current);
        if (!mountedRef.current) return;
        await applyHistorySuccess(direction, response as never);
      } catch (error) {
        if (!mountedRef.current) return;
        const code = error instanceof LocalServiceError ? error.code : '';
        const title = direction === 'undo' ? t('visual.toast.undoFailed') : t('visual.toast.redoFailed');
        if (code === 'undo-conflict' || code === 'redo-conflict') {
          openConflict(direction, error, t('visual.conflict.undoConflict'));
        } else if (code === 'nothing-to-undo' || code === 'nothing-to-redo') {
          toastWarning(title, code === 'nothing-to-undo' ? t('visual.conflict.nothingToUndo') : t('visual.conflict.nothingToRedo'));
        } else {
          toastError(title, visualErrorText(error, t));
        }
      } finally {
        setHistoryBusyBoth(false);
      }
    },
    [applyHistorySuccess, openConflict, setHistoryBusyBoth, t],
  );

  const handleUndo = useCallback(() => {
    void runHistory('undo');
  }, [runHistory]);
  const handleRedo = useCallback(() => {
    void runHistory('redo');
  }, [runHistory]);

  /* ----------------------------- Diff ----------------------------- */

  const openDiff = useCallback(() => {
    const patches = trialResultRef.current?.patches ?? trialPatchesRef.current;
    if (!patches || patches.length === 0) return;
    setDiffOpen(true);
  }, []);
  const closeDiff = useCallback(() => setDiffOpen(false), []);

  /* ----------------------------- Table editor ----------------------------- */

  const openTableEditor = useCallback(() => {
    const map = objectMapRef.current;
    const mapped = findMappedObject(map, selectedRef.current);
    if (!map || !mapped || mapped.type !== 'table') return;
    const pom = resolvePomObject(map, mapped);
    if (!mapped.tabular && !pom?.tabular) {
      toastWarning(t('visual.inspector.openTableDisabled'));
      return;
    }
    setInspectorOpen(true);
    syncTablePlan(null);
    setTableEditorOpen(true);
  }, [syncTablePlan, t]);

  const closeTableEditor = useCallback(() => {
    setTableEditorOpen(false);
    syncTablePlan(null);
    if (trialKindRef.current === 'table' && (isPendingPhase(trialPhaseRef.current) || trialResultRef.current)) {
      discardTrial({ keepTableEditor: true, silent: true });
    }
  }, [discardTrial, syncTablePlan]);

  const handleTablePlanChange = useCallback(
    (plan: SourceTablePlan | null) => {
      syncTablePlan(plan);
    },
    [syncTablePlan],
  );

  const handleTableTrial = useCallback(
    (plan: SourceTablePlan) => {
      if (!plan || plan.patches.length === 0) {
        toastWarning(t('visual.inspector.noChanges'), t('visual.trial.noChangesForTrial'));
        return;
      }
      const map = objectMapRef.current;
      const current = currentValues;
      const files = snapshotProjectFiles(projectIdRef.current, useProjectStore.getState().documents);
      syncTablePlan(plan);
      void startTrial({
        patches: plan.patches,
        intent: null,
        tableEdit: plan.tableEdit,
        label: plan.summary || 'Smart Table edit',
        kind: 'table',
        summary: {
          title: current ? objectDisplayName(current.mapped, current.pom, t) : t('visual.object.table'),
          detail: plan.summary || t('visual.trial.tableEdit'),
        },
        baseFiles: files,
      });
    },
    [currentValues, startTrial, syncTablePlan, t],
  );

  const handleTableApply = useCallback(() => {
    const result = trialResultRef.current;
    const status = result?.validation.status;
    if (result && status && ['partial', 'unsatisfied', 'unverifiable'].includes(status)) {
      setApplyConfirmOpen(true);
      return;
    }
    confirmApply();
  }, [confirmApply]);

  const handleTableCancel = useCallback(() => {
    if (isPendingPhase(trialPhaseRef.current)) {
      void cancelActiveTrial();
      return;
    }
    discardTrial({ resetDraft: false, keepTableEditor: true, silent: true });
  }, [cancelActiveTrial, discardTrial]);

  const handleTableOpenSource = useCallback(
    (file: string, range: SourceRange) => {
      locateSourceRange(file, range);
    },
    [locateSourceRange],
  );

  /* Keep the source-table drawer only for a selected table; switching selection
     (e.g. clicking a figure in the PDF while the table editor is open) closes it
     and discards any table trial so the UI never points at the wrong object. */
  useEffect(() => {
    if (!tableEditorOpen) return;
    if (!selectedMapped || selectedMapped.type !== 'table') {
      closeTableEditor();
    }
  }, [closeTableEditor, selectedMapped, tableEditorOpen]);

  const sourceTableTrialResult = useMemo(() => {
    if (!trialResult) return null;
    const edit = trialResult.tableEdit ?? tablePlan?.tableEdit ?? null;
    if (!edit) return null;
    return {
      validation: trialResult.validation,
      patches: trialResult.patches,
      tableEdit: edit,
    };
  }, [tablePlan, trialResult]);

  /* ----------------------------- Effects ----------------------------- */

  /* Project switch: reset everything visual. */
  useEffect(() => {
    if (prevProjectRef.current === projectId) return;
    const previousProject = prevProjectRef.current;
    prevProjectRef.current = projectId;
    trialRunRef.current += 1;
    try {
      trialAbortRef.current?.abort();
    } catch {
      /* ignore */
    }
    const cid = candidateIdRef.current;
    if (cid) void cancelTrial(previousProject, cid).catch(() => undefined);
    trialAbortRef.current = null;
    trialPhaseRef.current = 'idle';
    trialResultRef.current = null;
    candidateIdRef.current = null;
    conflictRef.current = null;
    mapRequestRef.current += 1;
    mapJobKeyRef.current = null;
    objectMapRef.current = null;
    setInteractionMode('browse');
    interactionModeRef.current = 'browse';
    setObjectMap(null);
    setMapStateBoth('idle');
    setMapError(null);
    setSelectedBoth(null);
    setInspectorOpen(false);
    syncDraft(null);
    setTableEditorOpen(false);
    syncTablePlan(null);
    setTrialPhase('idle');
    setCandidateId(null);
    setCandidate(null);
    setTrialResult(null);
    setTrialError(null);
    setTrialLogs([]);
    setTrialPatches([]);
    setTrialBaseFiles([]);
    setTrialSummary(null);
    setTrialKind(null);
    setCancelling(false);
    setApplyBusy(false);
    applyBusyRef.current = false;
    setHistoryBusy(false);
    historyBusyRef.current = false;
    setDiffOpen(false);
    setConflict(null);
    setConflictBusy(false);
    pendingRecompileRef.current = false;
    setPendingRecompileState(false);
    setPendingMessage(null);
    cancelRequestedRef.current = false;
    cancelSentRef.current = null;
    restoreAiIfAutoHidden();
    useEditorStore.getState().setSourceHighlight(null);
  }, [projectId, restoreAiIfAutoHidden, setMapStateBoth, setSelectedBoth, syncDraft, syncTablePlan]);

  /* Fetch / clear the object map as the official build and staleness change. */
  useEffect(() => {
    if (compile.status === 'compiling') {
      clearMap();
      return;
    }
    if (!compile.pdfJobId || compile.stale) {
      /* Keep the current map while a trial/candidate is on screen; Apply will
         surface the conflict modal and the layout exits once the trial clears. */
      if (compile.stale && interactionModeRef.current === 'layout' && hasTrialContext()) return;
      clearMap();
      return;
    }
    const key = projectId + '|' + compile.pdfJobId;
    if (mapJobKeyRef.current === key) return;
    void loadMap(projectId, compile.pdfJobId, { preserveSelection: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compile.pdfJobId, compile.stale, compile.status, projectId, interactionMode]);

  /* Layout mode is only valid while a non-stale official build + map exist. */
  useEffect(() => {
    if (interactionMode !== 'layout') return;
    if (compile.status === 'compiling') {
      exitLayoutRef.current('compiling', { silent: true });
      return;
    }
    if (!compile.pdfJobId || compile.stale) {
      const stale = compile.stale;
      if (stale && hasTrialContext()) return;
      const silent = pendingRecompileRef.current || !stale || Boolean(conflictRef.current);
      exitLayoutRef.current(compile.stale ? 'stale' : 'no-pdf', { silent });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compile.pdfJobId, compile.stale, compile.status, interactionMode, trialPhase, trialResult, candidateId]);

  /* Leaving the file tab or split view exits layout edit (inspector/trial closed). */
  useEffect(() => {
    if (interactionMode !== 'layout') return;
    if (activeTabKind !== 'file' || editorMode !== 'split') {
      exitLayoutRef.current('tab', { silent: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTabKind, editorMode, interactionMode]);

  /* Clear the "pending recompile" bar once a later official compile succeeds. */
  useEffect(() => {
    if (!pendingRecompile) return;
    if (compile.status === 'compiling') return;
    if (compile.pdfJobId && !compile.stale) {
      setPending(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compile.pdfJobId, compile.stale, compile.status, pendingRecompile]);

  /* Unmount: cancel pending trial, release highlight (workspace remounts in browse mode). */
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      trialRunRef.current += 1;
      try {
        trialAbortRef.current?.abort();
      } catch {
        /* ignore */
      }
      const cid = candidateIdRef.current;
      if (cid) void cancelTrial(projectIdRef.current, cid).catch(() => undefined);
      trialAbortRef.current = null;
      useEditorStore.getState().setSourceHighlight(null);
    };
  }, []);

  /* ----------------------------- Handlers for workspace/table ----------------------------- */

  const handleTableClose = useCallback(() => {
    closeTableEditor();
  }, [closeTableEditor]);

  /* ----------------------------- Return ----------------------------- */

  const selectedSummary = useMemo<VisualSummary | null>(() => {
    if (!liveSummary || !currentValues) return null;
    return { title: liveSummary.title, detail: liveSummary.detail, targetLabel: liveSummary.targetLabel };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveSummary, currentValues]);

  const template = objectMap?.template ?? objectMap?.model?.template ?? null;
  const previewMap =
    candidate && trialResult?.candidateMap ? trialResult.candidateMap : objectMap;

  return {
    /* mode + map */
    interactionMode,
    canLayoutEdit,
    layoutEditAvailable: canLayoutEdit,
    layoutEditTitle,
    toggleLayoutEdit,
    enterLayout,
    exitLayout: () => exitLayoutRef.current('manual', { silent: true }),
    handleInteractionModeChange,
    handleLayoutDrop,
    handleLayoutBlocked,
    objectMap,
    previewMap,
    mapState,
    mapError,
    mapBanner,
    retryMap,
    template,
    /* selection + inspector + draft */
    selectedObjectId,
    selectedMapped,
    currentValues,
    draft,
    plan: livePlan,
    liveSummary: selectedSummary,
    inspectorOpen,
    inspectorVisible,
    closeInspector,
    reopenInspector,
    selectObject,
    clearSelection,
    updateDraft,
    resetDraft,
    clearDraftTarget,
    locateSource,
    locateSourceRange,
    sourceHighlightRange:
      selectedMapped && selectedMapped.sourceRange
        ? { file: selectedMapped.sourceFile, range: selectedMapped.sourceRange }
        : null,
    /* trial */
    trialPhase,
    trialVisible,
    trialResult,
    trialError,
    trialLogs,
    candidateId,
    candidateReady: Boolean(candidate),
    candidate,
    trialSummary,
    trialTableEditSummary,
    trialPatches,
    trialPatchesCount: trialResult?.patches.length ?? trialPatches.length,
    trialKind,
    cancelling,
    startLayoutTrial,
    cancelActiveTrial,
    discardTrial,
    retryTrial,
    applyChanges,
    applyConfirmOpen,
    requestApplyConfirm,
    cancelApplyConfirm,
    confirmApply,
    openDiff,
    closeDiff,
    diffOpen,
    diffBaseFiles: trialBaseFiles,
    diffPatches: trialResult?.patches ?? trialPatches,
    diffSummary: trialResult?.validation?.summary ?? null,
    /* history + apply busy */
    applyBusy,
    historyBusy,
    handleUndo,
    handleRedo,
    /* pending recompile bar */
    pendingRecompile,
    pendingBarVisible,
    pendingMessage,
    pendingRecompileNow: () => onRecompileRef.current(),
    /* conflict */
    conflict,
    conflictBusy,
    dismissConflict,
    /* table editor */
    tableEditorOpen,
    tablePlan,
    openTableEditor,
    closeTableEditor: handleTableClose,
    handleTablePlanChange,
    handleTableTrial,
    handleTableApply,
    handleTableCancel,
    handleTableOpenSource,
    sourceTableTrialResult,
    filesSnapshot,
    /* misc */
    pomsAvailable: Boolean(objectMap?.model),
  };
}

function classifyMapError(error: unknown, t: (key: string) => string): MapErrorInfo {
  if (error instanceof LocalServiceError) {
    if (error.code === 'synctex-required') {
      return { kind: 'synctex', message: t('visual.map.synctexRequired') };
    }
    if (error.code === 'stale-build' || error.code === 'stale') {
      return { kind: 'stale', message: t('visual.map.stale') };
    }
    if (error.code === 'job-not-found' || error.code === 'map-unavailable' || error.status === 404) {
      return { kind: 'job', message: t('visual.map.jobNotFound') };
    }
    return { kind: 'error', message: error.message || t('visual.map.unavailable') };
  }
  return { kind: 'error', message: error instanceof Error ? error.message : t('visual.map.unavailable') };
}

export type VisualLayoutController = ReturnType<typeof useVisualLayout>;
