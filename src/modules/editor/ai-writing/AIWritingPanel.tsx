import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  Copy,
  FileDiff,
  Languages,
  LoaderCircle,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  WandSparkles,
  X,
} from 'lucide-react';
import type {
  AiConfigState,
  BilingualDraft,
  WritingAction,
  WritingModelInfo,
  WritingRequest,
  WritingResult,
} from '@shared/aiContracts';
import type { Document } from '@/types';
import { Button } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { useProjectStore } from '@/store/useProjectStore';
import { useAppStore } from '@/store/useAppStore';
import { toastError, toastSuccess, toastWarning } from '@/store/useToastStore';
import { LocalServiceError, errorMessage } from '@/services/localServiceClient';
import {
  applyAiPlan,
  deleteBilingualDraft,
  discardAiPlan,
  fetchCandidatePdfBytes,
  getAiConfig,
  listBilingualDrafts,
  runAiWriting,
  runCompileAssist,
  undoVisualChange,
  upsertBilingualDraft,
} from '@/services/aiClient';
import { dispatchAiApplied } from '@/lib/eventBridge';
import { flushProjectFiles } from '@/lib/projectFiles';
import {
  buildProjectSnapshot,
  buildTextDiff,
  draftStaleAgainstSource,
  evaluateApplyGate,
  extractParagraphs,
  hashText,
  lineRangeAt,
  looksChinese,
  modelBadge,
  parseLearningExplanation,
  protectionSummary,
  type ParagraphInfo,
} from './textTools';
import './ai-writing.css';

export interface AiWritingSelection {
  file: string;
  start: number;
  end: number;
  text: string;
  objectId?: string;
  paragraphId?: string;
}

export interface AiWritingDiagnostic {
  message: string;
  file?: string;
  line?: number;
  raw?: string;
  severity?: string;
  category?: string;
}

export interface AiWritingInitial {
  nonce: number;
  file?: string;
  start?: number;
  end?: number;
  text?: string;
  objectId?: string;
  paragraphId?: string;
  action?: string;
  mode?: string;
  instruction?: string;
  autoRun?: boolean;
  diagnostic?: AiWritingDiagnostic;
  compileAssist?: boolean;
}

export interface AIWritingPanelProps {
  open: boolean;
  projectId: string;
  activeDoc: Document | null;
  selection: AiWritingSelection | null;
  initial: AiWritingInitial | null;
  mainFilePath: string;
  onClose: () => void;
  onLocateSource: (file: string, start: number, end: number) => void;
  onAskCopilot: (prompt: string, selection: AiWritingSelection | null) => void;
}

type UiMode = 'en-polish' | 'zh-to-en' | 'bilingual' | 'learning' | 'compile-fix';

type AiTarget = {
  file: string;
  start: number;
  end: number;
  text: string;
  objectId?: string;
  source: 'selection' | 'paragraph' | 'draft' | 'event';
};

interface AppliedState {
  planId: string;
  undone: boolean;
  stale: boolean;
  promoted: boolean;
  message: string;
}

const ACTION_LIST: WritingAction[] = ['translate', 'polish', 'grammar', 'concise', 'expand', 'terminology', 'abstract', 'logic', 'tone', 'compare', 'explain'];
const MODE_ORDER: UiMode[] = ['en-polish', 'zh-to-en', 'bilingual', 'learning', 'compile-fix'];
const MODE_ACTION: Record<UiMode, WritingAction> = {
  'en-polish': 'polish',
  'zh-to-en': 'zh-to-en',
  bilingual: 'zh-to-en',
  learning: 'explain',
  'compile-fix': 'compile-fix',
};

function lineOf(content: string, offset: number): number {
  let line = 1;
  const limit = Math.max(0, Math.min(content.length, offset));
  for (let i = 0; i < limit; i += 1) if (content[i] === '\n') line += 1;
  return line;
}

function modeFromEvent(action?: string, mode?: string): UiMode | null {
  const a = (action ?? '').toLowerCase();
  const m = (mode ?? '').toLowerCase();
  if (a === 'compile-fix' || m === 'compile-fix' || m === 'compile-assist') return 'compile-fix';
  if (a === 'zh-to-en' || m === 'zh-to-en') return 'zh-to-en';
  if (m === 'bilingual') return 'bilingual';
  if (m === 'learning' || a === 'explain') return 'learning';
  if (m === 'en-polish' || m === 'translate' || m === 'realtime') return 'en-polish';
  if (ACTION_LIST.includes(a as WritingAction)) return 'en-polish';
  return null;
}

function diagnosticFromEvent(diag: AiWritingDiagnostic | undefined): AiWritingDiagnostic | null {
  if (!diag || typeof diag.message !== 'string' || !diag.message.trim()) return null;
  return {
    message: diag.message,
    ...(diag.file ? { file: diag.file } : {}),
    ...(typeof diag.line === 'number' ? { line: diag.line } : {}),
    ...(diag.raw ? { raw: diag.raw } : {}),
    ...(diag.severity ? { severity: diag.severity } : {}),
    ...(diag.category ? { category: diag.category } : {}),
  };
}

/** Right-side AI writing / compile-fix drawer. Never auto-applies: the user clicks apply explicitly. */
export function AIWritingPanel({
  open,
  projectId,
  activeDoc,
  selection,
  initial,
  mainFilePath,
  onClose,
  onLocateSource,
  onAskCopilot,
}: AIWritingPanelProps) {
  const { t, locale } = useI18n();
  const project = useProjectStore((state) => state.projects.find((item) => item.id === projectId) ?? null);
  const allReferences = useProjectStore((state) => state.references);
  const allExperiments = useProjectStore((state) => state.experiments);
  const allTables = useProjectStore((state) => state.tables);
  const allTasks = useProjectStore((state) => state.tasks);
  const allFigures = useProjectStore((state) => state.figures);
  const allTerms = useProjectStore((state) => state.terms);

  const [uiMode, setUiMode] = useState<UiMode>('en-polish');
  const [action, setAction] = useState<WritingAction>('polish');
  const [target, setTarget] = useState<AiTarget | null>(null);
  const [paragraphId, setParagraphId] = useState('');
  const [diagnostic, setDiagnostic] = useState<AiWritingDiagnostic | null>(null);
  const [chineseDraft, setChineseDraft] = useState('');
  const [instruction, setInstruction] = useState('');
  const [draftId, setDraftId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<BilingualDraft[]>([]);
  const [draftsLoaded, setDraftsLoaded] = useState(false);
  // Single source of truth for both the panel candidate and the floating
  // SourceEditor live-translation card (toolbar toggle writes this setting).
  const realtime = useAppStore((state) => state.settings.ai.realtimeTranslate === true);
  const [realtimeCandidate, setRealtimeCandidate] = useState<string | null>(null);
  const [realtimeBusy, setRealtimeBusy] = useState(false);
  const [realtimeError, setRealtimeError] = useState<string | null>(null);
  const [configState, setConfigState] = useState<AiConfigState | null>(null);
  const [running, setRunning] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [result, setResult] = useState<WritingResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [applied, setApplied] = useState<AppliedState | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);

  const openRef = useRef(open);
  openRef.current = open;
  const runAbortRef = useRef<AbortController | null>(null);
  const realtimeAbortRef = useRef<AbortController | null>(null);
  const realtimeTimerRef = useRef<number | null>(null);
  const realtimeCacheRef = useRef<Map<string, string>>(new Map());
  const previewTokenRef = useRef(0);
  const previewUrlRef = useRef<string | null>(null);
  previewUrlRef.current = previewUrl;
  const initialNonceRef = useRef(0);
  const panelOpenRef = useRef(false);
  const panelProjectRef = useRef('');
  const lastSelectionKeyRef = useRef('');
  const targetRef = useRef<AiTarget | null>(null);
  targetRef.current = target;
  const uiModeRef = useRef<UiMode>(uiMode);
  uiModeRef.current = uiMode;
  const actionRef = useRef<WritingAction>(action);
  actionRef.current = action;
  const chineseRef = useRef(chineseDraft);
  chineseRef.current = chineseDraft;
  const instructionRef = useRef(instruction);
  instructionRef.current = instruction;
  const draftIdRef = useRef<string | null>(draftId);
  draftIdRef.current = draftId;
  const diagnosticRef = useRef<AiWritingDiagnostic | null>(diagnostic);
  diagnosticRef.current = diagnostic;
  const draftsRef = useRef<BilingualDraft[]>(drafts);
  draftsRef.current = drafts;
  const runGenerateRef = useRef<(overrides?: GenerateOverrides) => Promise<void>>(async () => undefined);

  const paragraphs = useMemo<ParagraphInfo[]>(
    () => (activeDoc ? extractParagraphs(activeDoc.content) : []),
    [activeDoc],
  );
  const activeDraft = draftId ? drafts.find((item) => item.id === draftId) ?? null : null;
  const stale = Boolean(
    activeDraft &&
      activeDoc &&
      (activeDraft.file !== activeDoc.path ||
        activeDraft.range.start < 0 ||
        activeDraft.range.end > activeDoc.content.length ||
        activeDoc.content.slice(activeDraft.range.start, activeDraft.range.end) !== activeDraft.englishOriginal),
  );
  const activeConfig =
    configState?.configs?.find((item) => item.id === configState.activeConfigId) ?? null;
  const configModel: WritingModelInfo | null = activeConfig
    ? {
        provider: activeConfig.provider,
        model: activeConfig.model,
        isTest: activeConfig.provider === 'eastex-test',
        simulated: activeConfig.provider === 'eastex-test' || activeConfig.provider === 'local-openai',
      }
    : null;
  const badge = modelBadge(result?.model ?? configModel);
  const demoMode = configState?.demoMode === true && !result?.model && !configModel;
  const gate = evaluateApplyGate(result);
  const protection = protectionSummary(result?.protectedContentCheck);
  const candidatePdfUrl = result?.plan?.candidatePdfUrl ?? result?.trial?.candidatePdfUrl ?? null;
  const effectiveError = error ?? result?.error?.message ?? null;

  const snapshot = useMemo(
    () =>
      buildProjectSnapshot({
        project,
        references: allReferences.filter((item) => item.projectId === projectId),
        experiments: allExperiments.filter((item) => item.projectId === projectId),
        tables: allTables.filter((item) => item.projectId === projectId),
        tasks: allTasks.filter((item) => item.projectId === projectId),
        figures: allFigures.filter((item) => item.projectId === projectId),
        terms: allTerms.filter((item) => item.projectId === projectId),
      }),
    [allExperiments, allFigures, allReferences, allTables, allTasks, allTerms, project, projectId],
  );

  const refreshDrafts = useCallback(async () => {
    try {
      const res = await listBilingualDrafts(projectId);
      setDrafts(Array.isArray(res.drafts) ? res.drafts : []);
    } catch {
      /* draft list is best-effort; generation still works */
    } finally {
      setDraftsLoaded(true);
    }
  }, [projectId]);

  /* Reset transient state whenever the drawer opens. */
  useEffect(() => {
    if (!open) {
      panelOpenRef.current = false;
      if (realtimeTimerRef.current) window.clearTimeout(realtimeTimerRef.current);
      realtimeAbortRef.current?.abort();
      runAbortRef.current?.abort();
      return;
    }
    /* Initialise once per open session (StrictMode safely re-runs effects). */
    if (panelOpenRef.current && panelProjectRef.current === projectId) return;
    panelOpenRef.current = true;
    panelProjectRef.current = projectId;
    setResult(null);
    setError(null);
    setNotice(null);
    setApplied(null);
    setPreviewUrl(null);
    setPreviewError(null);
    setRealtimeCandidate(null);
    setRealtimeError(null);
    setStopped(false);
    setDraftNotice(null);
    setDraftsLoaded(false);
    setDraftId(null);
    setChineseDraft('');
    setInstruction('');
    setParagraphId('');
    setDiagnostic(null);
    setUiMode('en-polish');
    setAction('polish');
    setTarget(null);
    setRunning(false);
    void refreshDrafts();
    void getAiConfig()
      .then((state) => setConfigState(state))
      .catch(() => setConfigState(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, projectId]);

  const targetFromSelection = useCallback(
    (sel: AiWritingSelection | null): AiTarget | null => {
      if (!sel || !sel.text || !sel.text.trim()) return null;
      return {
        file: sel.file,
        start: sel.start,
        end: sel.end,
        text: sel.text,
        ...(sel.objectId ? { objectId: sel.objectId } : {}),
        source: 'selection',
      };
    },
    [],
  );

  const syncTargetToParagraph = useCallback(
    (para: ParagraphInfo | undefined, doc: Document | null): AiTarget | null => {
      if (!para || !doc) return null;
      return { file: doc.path, start: para.start, end: para.end, text: para.text, source: 'paragraph' };
    },
    [],
  );

  /* Initialise target/mode from an incoming event or the current selection. */
  useEffect(() => {
    if (!open) return;
    const hasEventPayload = Boolean(
      initial &&
        (initial.text !== undefined ||
          initial.start !== undefined ||
          initial.end !== undefined ||
          initial.paragraphId !== undefined ||
          initial.action !== undefined ||
          initial.mode !== undefined ||
          initial.instruction !== undefined ||
          initial.diagnostic !== undefined ||
          initial.compileAssist !== undefined),
    );
    if (hasEventPayload) return;
    const selTarget = targetFromSelection(selection);
    if (selTarget) {
      setTarget(selTarget);
      setParagraphId('');
      return;
    }
    if (activeDoc) {
      const first = extractParagraphs(activeDoc.content)[0];
      if (first) {
        setTarget(syncTargetToParagraph(first, activeDoc));
        setParagraphId(first.id);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeDoc?.id]);

  /* Apply an event payload (eastex:ai-writing) once per nonce. */
  useEffect(() => {
    if (!open || !initial || initial.nonce === initialNonceRef.current) return;
    initialNonceRef.current = initial.nonce;
    const eventMode = initial.compileAssist || initial.diagnostic ? 'compile-fix' : modeFromEvent(initial.action, initial.mode);
    if (eventMode) setUiMode(eventMode);
    if (initial.action && (ACTION_LIST.includes(initial.action as WritingAction) || initial.action === 'zh-to-en')) {
      setAction(initial.action as WritingAction);
    } else if (eventMode) {
      setAction(MODE_ACTION[eventMode]);
    }
    if (typeof initial.instruction === 'string') setInstruction(initial.instruction);
    const diag = diagnosticFromEvent(initial.diagnostic);
    setDiagnostic(diag);
    let nextTarget: AiTarget | null = null;
    if (eventMode === 'compile-fix' && diag) {
      const doc =
        (initial.file || diag.file
          ? useProjectStore
              .getState()
              .documents.find((d) => d.projectId === projectId && d.path === (initial.file ?? diag.file))
          : undefined) ?? activeDoc;
      if (doc) {
        const line = lineRangeAt(doc.content, diag.line ?? 1);
        if (line) {
          nextTarget = { file: doc.path, start: line.start, end: line.end, text: line.text, source: 'event' };
        }
      }
    } else if (typeof initial.text === 'string' || (typeof initial.start === 'number' && typeof initial.end === 'number')) {
      const file = initial.file ?? activeDoc?.path ?? mainFilePath;
      const doc = initial.file ? useProjectStore.getState().documents.find((d) => d.projectId === projectId && d.path === initial.file) : activeDoc;
      const start = typeof initial.start === 'number' ? initial.start : 0;
      const end = typeof initial.end === 'number' ? initial.end : (initial.text?.length ?? 0);
      const text = typeof initial.text === 'string' ? initial.text : (doc?.content.slice(start, end) ?? '');
      nextTarget = { file, start, end, text, ...(initial.objectId ? { objectId: initial.objectId } : {}), source: 'event' };
    } else if (initial.action || initial.mode || initial.paragraphId) {
      const doc = activeDoc ?? (initial.file ? useProjectStore.getState().documents.find((d) => d.projectId === projectId && d.path === initial.file) : undefined) ?? null;
      if (doc && initial.paragraphId) {
        const list = extractParagraphs(doc.content);
        const found = list.find((p) => p.id === initial.paragraphId) ?? list[Number(String(initial.paragraphId).replace(/\D/g, ''))];
        if (found) {
          nextTarget = syncTargetToParagraph(found, doc);
          setParagraphId(found.id);
        }
      } else if (targetFromSelection(selection)) {
        nextTarget = targetFromSelection(selection);
      }
    }
    if (nextTarget) {
      setTarget(nextTarget);
      if (nextTarget.source !== 'paragraph') setParagraphId('');
    }
    const shouldAutoRun = initial.autoRun === true || (eventMode === 'compile-fix' && initial.compileAssist === true && initial.autoRun !== false);
    if (shouldAutoRun && (nextTarget || eventMode === 'compile-fix')) {
      const overrides: GenerateOverrides = {
        mode: eventMode ?? undefined,
        action: initial.action && ACTION_LIST.includes(initial.action as WritingAction) ? (initial.action as WritingAction) : undefined,
        target: nextTarget,
        diagnostic: diag,
        instruction: typeof initial.instruction === 'string' ? initial.instruction : undefined,
      };
      window.setTimeout(() => {
        void runGenerateRef.current(overrides);
      }, 80);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial?.nonce, open]);

  /* Follow Monaco selection changes (prefills the selected source; drives realtime). */
  useEffect(() => {
    if (!open) return;
    const selTarget = targetFromSelection(selection);
    if (!selTarget) return;
    const key = selTarget.file + '|' + selTarget.start + '|' + selTarget.end + '|' + selTarget.text;
    if (key === lastSelectionKeyRef.current) return;
    lastSelectionKeyRef.current = key;
    setTarget((prev) => {
      if (prev && prev.file === selTarget.file && prev.start === selTarget.start && prev.end === selTarget.end) return prev;
      return selTarget;
    });
    setParagraphId('');
    // Detach a loaded draft when the selection moves to a different range.
    const draft = draftIdRef.current ? draftsRef.current.find((d) => d.id === draftIdRef.current) : null;
    if (draft && (draft.file !== selTarget.file || draft.range.start !== selTarget.start || draft.range.end !== selTarget.end)) {
      setDraftId(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, selection?.file, selection?.start, selection?.end, selection?.text]);

  /* Realtime translation: debounce 700ms, abort previous, cache by text hash. Never touches the source. */
  useEffect(() => {
    if (realtimeTimerRef.current) {
      window.clearTimeout(realtimeTimerRef.current);
      realtimeTimerRef.current = null;
    }
    realtimeAbortRef.current?.abort();
    if (!open || !realtime || !selection || !selection.text.trim()) {
      setRealtimeBusy(false);
      setRealtimeError(null);
      if (!realtime || !selection?.text.trim()) setRealtimeCandidate(null);
      return;
    }
    const text = selection.text;
    const targetLanguage: 'en' | 'zh' = looksChinese(text) ? 'en' : 'zh';
    const cacheKey = hashText(text) + '|' + targetLanguage;
    const cached = realtimeCacheRef.current.get(cacheKey);
    if (cached !== undefined) {
      setRealtimeCandidate(cached);
      setRealtimeError(null);
      setRealtimeBusy(false);
      return;
    }
    setRealtimeBusy(true);
    setRealtimeError(null);
    const controller = new AbortController();
    realtimeAbortRef.current = controller;
    const seq = { active: true };
    realtimeTimerRef.current = window.setTimeout(() => {
      realtimeTimerRef.current = null;
      const req: WritingRequest = {
        projectId,
        action: 'translate',
        mode: 'bilingual',
        realtime: true,
        targetLanguage,
        file: selection.file,
        start: selection.start,
        end: selection.end,
        text,
        createPlan: false,
        autoTrial: false,
        locale,
      };
      void runAiWriting(req, controller.signal)
        .then((res) => {
          if (!seq.active || controller.signal.aborted) return;
          const candidate = (res.suggestedText || '').trim();
          if (candidate) {
            realtimeCacheRef.current.set(cacheKey, candidate);
            setRealtimeCandidate(candidate);
          } else {
            setRealtimeError(res.error?.message || t('editor.aiWriting.realtime.empty'));
          }
        })
        .catch((err) => {
          if (!seq.active || (err as Error)?.name === 'AbortError') return;
          setRealtimeError(classifyError(err, t));
        })
        .finally(() => {
          if (seq.active && realtimeAbortRef.current === controller) {
            setRealtimeBusy(false);
            realtimeAbortRef.current = null;
          }
        });
    }, 700);
    return () => {
      seq.active = false;
      if (realtimeTimerRef.current) {
        window.clearTimeout(realtimeTimerRef.current);
        realtimeTimerRef.current = null;
      }
      controller.abort();
      if (realtimeAbortRef.current === controller) realtimeAbortRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, realtime, selection?.file, selection?.start, selection?.end, selection?.text, projectId, locale]);

  /* Candidate PDF preview via authenticated blob fetch. */
  useEffect(() => {
    const token = ++previewTokenRef.current;
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewUrl(null);
    setPreviewError(null);
    if (!open || !candidatePdfUrl) {
      setPreviewLoading(false);
      return;
    }
    const controller = new AbortController();
    setPreviewLoading(true);
    void fetchCandidatePdfBytes(candidatePdfUrl, controller.signal)
      .then((bytes) => {
        if (token !== previewTokenRef.current || controller.signal.aborted) return;
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
        previewUrlRef.current = url;
        setPreviewUrl(url);
        setPreviewLoading(false);
      })
      .catch((err) => {
        if (token !== previewTokenRef.current || (err as Error)?.name === 'AbortError') return;
        setPreviewError(classifyError(err, t));
        setPreviewLoading(false);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, candidatePdfUrl]);

  useEffect(() => {
    return () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
      runAbortRef.current?.abort();
      realtimeAbortRef.current?.abort();
      if (realtimeTimerRef.current) window.clearTimeout(realtimeTimerRef.current);
    };
  }, []);

  const detachedTarget = useCallback(() => {
    if (!activeDoc) return null;
    const para = paragraphs.find((item) => item.id === paragraphId) ?? paragraphs[0];
    return syncTargetToParagraph(para, activeDoc);
  }, [activeDoc, paragraphId, paragraphs, syncTargetToParagraph]);

  const ensureTargetTextCurrent = useCallback((value: AiTarget | null): string | null => {
    if (!value) return t('editor.aiWriting.error.noTarget');
    const store = useProjectStore.getState();
    const doc = store.documents.find((item) => item.projectId === projectId && item.path === value.file);
    if (!doc) return t('editor.aiWriting.error.targetFileMissing', { file: value.file });
    if (value.source === 'draft') {
      // A loaded draft may point at a stale range; the server detects staleness/relocation.
      return null;
    }
    const actual = doc.content.slice(value.start, value.end);
    if (actual !== value.text) return t('editor.aiWriting.error.selectionChanged');
    return null;
  }, [projectId, t]);

  type GenerateOverrides = {
    mode?: UiMode;
    action?: WritingAction;
    target?: AiTarget | null;
    instruction?: string;
    diagnostic?: AiWritingDiagnostic | null;
    chinese?: string;
  };

  const generate = useCallback(
    async (overrides: GenerateOverrides = {}) => {
      if (!open || running) return;
      setError(null);
      setNotice(null);
      setStopped(false);
      setDraftNotice(null);
      const mode = overrides.mode ?? uiModeRef.current;
      const act = overrides.action ?? actionRef.current;
      const ins = overrides.instruction ?? instructionRef.current;
      const diag = overrides.diagnostic !== undefined ? overrides.diagnostic : diagnosticRef.current;
      let tgt = overrides.target !== undefined ? overrides.target : targetRef.current;
      const zh = overrides.chinese !== undefined ? overrides.chinese : chineseRef.current;

      if (mode === 'compile-fix') {
        if (!diag) {
          setError(t('editor.aiWriting.error.noDiagnostic'));
          return;
        }
      } else {
        if (!tgt && activeDoc) tgt = detachedTarget();
        if (mode !== 'zh-to-en' && mode !== 'bilingual' && !tgt?.text.trim()) {
          setError(t('editor.aiWriting.error.noTarget'));
          return;
        }
        if (mode === 'zh-to-en' || mode === 'bilingual') {
          const chinese = zh.trim() || (mode === 'zh-to-en' && tgt && looksChinese(tgt.text) ? tgt.text : '');
          if (!chinese) {
            setError(t('editor.aiWriting.error.noChinese'));
            return;
          }
          if (mode === 'bilingual' && !tgt) {
            setError(t('editor.aiWriting.error.noTarget'));
            return;
          }
        }
        if (tgt && mode !== 'zh-to-en') {
          const targetError = ensureTargetTextCurrent(tgt);
          if (targetError) {
            setError(targetError);
            return;
          }
        } else if (tgt && mode === 'zh-to-en' && tgt.source !== 'draft') {
          const targetError = ensureTargetTextCurrent(tgt);
          if (targetError && tgt.file === activeDoc?.path) {
            setError(targetError);
            return;
          }
        }
      }

      const controller = new AbortController();
      runAbortRef.current = controller;
      setRunning(true);
      setResult(null);
      setApplied(null);
      setPreviewError(null);
      try {
        await flushProjectFiles(projectId, 'manual');
        if (controller.signal.aborted) return;
        let response: WritingResult;
        if (mode === 'compile-fix' && diag) {
          response = await runCompileAssist(
            {
              projectId,
              diagnostic: {
                message: diag.message,
                ...(diag.file ? { file: diag.file } : {}),
                ...(typeof diag.line === 'number' ? { line: diag.line } : {}),
                ...(diag.raw ? { raw: diag.raw } : {}),
                ...(diag.severity ? { severity: diag.severity } : {}),
                ...(diag.category ? { category: diag.category } : {}),
              },
              snapshot,
              locale,
              createPlan: true,
            },
            controller.signal,
          );
        } else if (mode === 'zh-to-en' || mode === 'bilingual') {
          const chinese = zh.trim() || (mode === 'zh-to-en' && tgt && looksChinese(tgt.text) ? tgt.text : '');
          const withTarget = mode === 'bilingual' || (mode === 'zh-to-en' && tgt && !looksChinese(tgt.text));
          const req: WritingRequest = {
            projectId,
            action: 'zh-to-en',
            mode: withTarget ? 'bilingual' : 'zh-to-en',
            targetLanguage: 'en',
            text: chinese,
            instruction: ins.trim() || undefined,
            snapshot,
            createPlan: true,
            autoTrial: true,
            locale,
            ...(withTarget && tgt
              ? {
                  file: tgt.file,
                  start: tgt.start,
                  end: tgt.end,
                  ...(tgt.objectId ? { objectId: tgt.objectId } : {}),
                  ...(mode === 'bilingual' && draftIdRef.current ? { draftId: draftIdRef.current } : {}),
                }
              : {}),
          };
          response = await runAiWriting(req, controller.signal);
        } else {
          const effectiveAction: WritingAction = mode === 'learning' ? 'explain' : act === 'explain' ? 'explain' : act;
          const effectiveMode = effectiveAction === 'explain' ? 'learning' : effectiveAction === 'translate' ? 'translate' : 'en-polish';
          const targetText = tgt?.text ?? '';
          const req: WritingRequest = {
            projectId,
            action: effectiveAction,
            mode: effectiveMode,
            text: targetText,
            instruction: ins.trim() || undefined,
            snapshot,
            createPlan: true,
            autoTrial: true,
            locale,
            ...(effectiveAction === 'translate' ? { targetLanguage: looksChinese(targetText) ? 'en' : 'zh' } : {}),
            ...(tgt
              ? {
                  file: tgt.file,
                  start: tgt.start,
                  end: tgt.end,
                  ...(tgt.objectId ? { objectId: tgt.objectId } : {}),
                }
              : {}),
          };
          response = await runAiWriting(req, controller.signal);
        }
        response = assertWritingResult(response);
        if (controller.signal.aborted) return;
        setResult(response);
        if (response.draft) {
          setDraftId(response.draft.id);
          setDrafts((prev) => {
            const rest = prev.filter((item) => item.id !== response.draft!.id);
            return [response.draft!, ...rest];
          });
        }
        if (response.plan?.status === 'trial-failed' || response.trial?.validation?.status === 'compile-failed') {
          setNotice(t('editor.aiWriting.notice.trialFailed'));
        } else if (!response.protectedContentCheck?.ok) {
          setNotice(t('editor.aiWriting.notice.protectionFailed'));
        } else if (response.error) {
          setError(response.error.message);
        }
        if (response.mode === 'bilingual' || response.draft) void refreshDrafts();
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || controller.signal.aborted) {
          setStopped(true);
          setNotice(t('editor.aiWriting.notice.stopped'));
        } else {
          setError(classifyError(err, t));
        }
      } finally {
        if (runAbortRef.current === controller) {
          runAbortRef.current = null;
          setRunning(false);
        }
      }
    },
    [activeDoc, detachedTarget, ensureTargetTextCurrent, locale, open, projectId, refreshDrafts, running, snapshot, t],
  );
  runGenerateRef.current = generate;

  const stopGenerate = useCallback(() => {
    runAbortRef.current?.abort();
    runAbortRef.current = null;
    setRunning(false);
    setStopped(true);
    setNotice(t('editor.aiWriting.notice.stopped'));
  }, [t]);

  const handleModeChange = useCallback((next: UiMode) => {
    setUiMode(next);
    setAction(MODE_ACTION[next]);
    setError(null);
    setResult(null);
    setApplied(null);
    setPreviewError(null);
    if (next === 'learning') setAction('explain');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleActionClick = useCallback((next: WritingAction) => {
    setAction(next);
    if (next === 'explain') {
      setUiMode('learning');
    } else if (uiModeRef.current === 'learning' || uiModeRef.current === 'compile-fix') {
      setUiMode('en-polish');
    }
    setError(null);
  }, []);

  const handleParagraphChange = useCallback(
    (value: string) => {
      setParagraphId(value);
      if (value === '') {
        const selTarget = targetFromSelection(selection);
        if (selTarget) setTarget(selTarget);
      } else {
        const para = paragraphs.find((item) => item.id === value);
        const next = syncTargetToParagraph(para, activeDoc);
        if (next) setTarget(next);
      }
      setDraftId(null);
      setError(null);
    },
    [activeDoc, paragraphs, selection, syncTargetToParagraph, targetFromSelection],
  );

  const handleSaveDraft = useCallback(async () => {
    if (savingDraft) return;
    if (stale) {
      setDraftNotice(t('editor.aiWriting.draft.staleNoSave'));
      return;
    }
    const tgt = targetRef.current ?? detachedTarget();
    if (!tgt || !tgt.file || !activeDoc || tgt.file !== activeDoc.path) {
      setDraftNotice(t('editor.aiWriting.draft.needTarget'));
      return;
    }
    const zh = chineseRef.current.trim();
    if (!zh) {
      setDraftNotice(t('editor.aiWriting.draft.needChinese'));
      return;
    }
    const targetError = ensureTargetTextCurrent(tgt);
    if (targetError) {
      setDraftNotice(targetError);
      return;
    }
    setSavingDraft(true);
    setDraftNotice(null);
    try {
      const res = await upsertBilingualDraft(projectId, {
        ...(draftIdRef.current ? { id: draftIdRef.current } : {}),
        file: tgt.file,
        range: { start: tgt.start, end: tgt.end },
        englishOriginal: tgt.text,
        chineseDraft: zh,
        status: 'draft',
        ...(tgt.objectId ? { objectId: tgt.objectId } : {}),
      });
      if (!res || !res.draft) {
        throw new LocalServiceError(t('editor.aiWriting.draft.saveFailed'), 'draft-save-failed', 0, false);
      }
      setDraftId(res.draft.id);
      setDrafts(Array.isArray(res.drafts) ? res.drafts : [res.draft]);
      setDraftNotice(t('editor.aiWriting.draft.saved'));
      toastSuccess(t('editor.aiWriting.draft.savedToast'), t('editor.aiWriting.draft.savedToastDesc'));
    } catch (err) {
      setDraftNotice(classifyError(err, t));
    } finally {
      setSavingDraft(false);
    }
  }, [activeDoc, detachedTarget, ensureTargetTextCurrent, projectId, savingDraft, stale, t]);

  const handleLoadDraft = useCallback(
    (draft: BilingualDraft) => {
      setDraftId(draft.id);
      setUiMode('bilingual');
      setAction('zh-to-en');
      setChineseDraft(draft.chineseDraft ?? '');
      setInstruction('');
      setResult(null);
      setApplied(null);
      setError(null);
      setNotice(null);
      setDraftNotice(null);
      setParagraphId('');
      setTarget({
        file: draft.file,
        start: draft.range.start,
        end: draft.range.end,
        text: draft.englishOriginal,
        ...(draft.objectId ? { objectId: draft.objectId } : {}),
        source: 'draft',
      });
      onLocateSource(draft.file, draft.range.start, draft.range.end);
      // Re-read list so stale status from the server is reflected as well.
      void refreshDrafts();
    },
    [onLocateSource, refreshDrafts],
  );

  const handleDeleteDraft = useCallback(
    async (draft: BilingualDraft) => {
      try {
        const res = await deleteBilingualDraft(projectId, draft.id);
        setDrafts(Array.isArray(res.drafts) ? res.drafts : draftsRef.current.filter((item) => item.id !== draft.id));
        if (draftIdRef.current === draft.id) {
          setDraftId(null);
        }
        toastSuccess(t('editor.aiWriting.draft.deletedToast'));
      } catch (err) {
        toastError(t('editor.aiWriting.draft.deleteFailed'), classifyError(err, t));
      }
    },
    [projectId, t],
  );

  const handleApply = useCallback(async () => {
    if (!result || applying || applied) return;
    const gateNow = evaluateApplyGate(result);
    if (!gateNow.allowed || !result.plan) {
      setError(t(gateNow.reasonKey));
      return;
    }
    const plan = result.plan;
    setApplying(true);
    setError(null);
    try {
      const response = await applyAiPlan(plan.planId, { projectId, confirm: true });
      if (response.error || response.ok === false) {
        const code = response.error?.code ?? '';
        setError(
          ['stale-base', 'base-fingerprint-mismatch', 'patch-conflict', 'source-conflict', 'plan-expired'].includes(code)
            ? t('editor.aiWriting.error.stalePlan')
            : response.error?.message || response.message || t('editor.aiWriting.error.applyFailed'),
        );
        return;
      }
      const nextApplied: AppliedState = {
        planId: plan.planId,
        undone: false,
        stale: Boolean(response.stale),
        promoted: Boolean(response.promoted),
        message: response.message || '',
      };
      setApplied(nextApplied);
      dispatchAiApplied({ projectId, planId: plan.planId, response, plan });
      if (response.stale) {
        toastWarning(t('editor.aiWriting.applied.staleToastTitle'), t('editor.aiWriting.applied.staleToastDesc'));
      } else {
        toastSuccess(t('editor.aiWriting.applied.toastTitle'), t('editor.aiWriting.applied.toastDesc'));
      }
    } catch (err) {
      const code = err instanceof LocalServiceError ? err.code : '';
      setError(
        ['stale-base', 'base-fingerprint-mismatch', 'patch-conflict', 'source-conflict', 'undo-conflict'].includes(code)
          ? t('editor.aiWriting.error.stalePlan')
          : classifyError(err, t),
      );
    } finally {
      setApplying(false);
    }
  }, [applied, applying, projectId, result, t]);

  const handleUndo = useCallback(async () => {
    if (!applied || applied.undone || undoing) return;
    setUndoing(true);
    setError(null);
    try {
      const mainFile = result?.plan?.patches?.[0]?.file ?? mainFilePath;
      const response = await undoVisualChange(projectId, mainFile);
      dispatchAiApplied({
        projectId,
        planId: applied.planId,
        response: { ...(response as Record<string, unknown>), undo: true, source: 'ai-writing' },
        plan: result?.plan,
      });
      setApplied({ ...applied, undone: true });
      setNotice(t('editor.aiWriting.notice.undone'));
      toastSuccess(t('editor.aiWriting.undo.toastTitle'), t('editor.aiWriting.undo.toastDesc'));
    } catch (err) {
      const code = err instanceof LocalServiceError ? err.code : '';
      if (code === 'undo-conflict') setError(t('editor.aiWriting.error.undoConflict'));
      else if (code === 'nothing-to-undo') setError(t('editor.aiWriting.error.nothingToUndo'));
      else setError(classifyError(err, t));
    } finally {
      setUndoing(false);
    }
  }, [applied, mainFilePath, projectId, result, t, undoing]);

  const handleDiscard = useCallback(async () => {
    if (applying || undoing) return;
    setDiscarding(true);
    try {
      if (result?.plan && !applied) {
        await discardAiPlan(result.plan.planId, projectId).catch(() => undefined);
      }
      onClose();
    } finally {
      setDiscarding(false);
    }
  }, [applied, applying, onClose, projectId, result, undoing]);

  const handleCloseInternal = useCallback(() => {
    if (runAbortRef.current) {
      runAbortRef.current.abort();
      runAbortRef.current = null;
    }
    setRunning(false);
    onClose();
  }, [onClose]);

  const handleRealtimeToggle = useCallback(() => {
    const next = !realtime;
    useAppStore.getState().updateSettings({ ai: { realtimeTranslate: next } });
    if (!next) {
      if (realtimeTimerRef.current) window.clearTimeout(realtimeTimerRef.current);
      realtimeAbortRef.current?.abort();
      setRealtimeCandidate(null);
      setRealtimeError(null);
      setRealtimeBusy(false);
    }
  }, [realtime]);

  const handleAskCopilot = useCallback(() => {
    const tgt = targetRef.current ?? detachedTarget();
    const prompt = tgt?.text?.trim()
      ? t('editor.aiWriting.askCopilot.prompt')
      : '';
    const sel: AiWritingSelection | null = tgt
      ? { file: tgt.file, start: tgt.start, end: tgt.end, text: tgt.text, ...(tgt.objectId ? { objectId: tgt.objectId } : {}) }
      : null;
    onAskCopilot(prompt, sel);
  }, [detachedTarget, onAskCopilot, t]);

  const locateTarget = useCallback(() => {
    const tgt = targetRef.current;
    if (tgt) onLocateSource(tgt.file, tgt.start, tgt.end);
  }, [onLocateSource]);

  const targetLine = target && activeDoc
    ? lineOf(activeDoc.content, target.start)
    : target
      ? 1
      : 0;
  const learning = useMemo(() => parseLearningExplanation(result?.explanation ?? ''), [result?.explanation]);
  const diff = useMemo(
    () => (result ? buildTextDiff(result.originalText ?? '', result.suggestedText ?? '') : null),
    [result],
  );
  const modeLabel = useCallback(
    (mode: UiMode): string => t('editor.aiWriting.mode.' + mode),
    [t],
  );
  const actionLabel = useCallback((a: WritingAction): string => t('editor.aiWriting.action.' + a), [t]);
  const compileFixOnly = uiMode === 'compile-fix';
  const showZh = uiMode === 'zh-to-en' || uiMode === 'bilingual';
  const paragraphsList = paragraphs;
  const activeDraftStale = stale;
  const candidateLine = diagnostic
    ? lineRangeAt(activeDoc?.content ?? '', diagnostic.line ?? 1)
    : null;

  if (!open) return null;

  return (
    <aside
      className="aiw-panel"
      data-testid="ai-writing-panel"
      data-mode={uiMode}
      data-action={action}
      data-running={running ? 'true' : 'false'}
      data-applied={applied ? (applied.undone ? 'undone' : 'applied') : 'none'}
      aria-label={t('editor.aiWriting.panelAria')}
    >
      <header className="aiw-head">
        <div className="aiw-head-title">
          <WandSparkles className="h-4 w-4" aria-hidden="true" />
          <span>{t('editor.aiWriting.title')}</span>
        </div>
        <span className={cn('aiw-model-badge', 'is-' + badge.kind)} data-testid="ai-writing-model" data-model-kind={badge.kind} title={badge.detail}>
          {t('editor.aiWriting.model.' + badge.kind)}
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={realtime}
          data-testid="ai-writing-realtime-toggle"
          title={t('editor.aiWriting.realtime.toggleTitle')}
          aria-label={t('editor.aiWriting.realtime.toggle')}
          onClick={handleRealtimeToggle}
          className={cn('aiw-realtime-btn', realtime && 'is-on')}
        >
          <Languages className="h-3 w-3" aria-hidden="true" />
          <span>{t('editor.aiWriting.realtime.toggleShort')}</span>
        </button>
        <button
          type="button"
          className="vis-icon-btn"
          data-testid="ai-writing-close"
          title={t('editor.aiWriting.close')}
          aria-label={t('editor.aiWriting.close')}
          onClick={handleCloseInternal}
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </header>

      <div className="aiw-scroll">
        {demoMode ? (
          <div className="aiw-notice is-warn" data-testid="ai-writing-demo-note">
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
            <div>{t('editor.aiWriting.demoNote')}</div>
          </div>
        ) : null}

        {/* ----------------------------- context ----------------------------- */}
        <section className="aiw-section" data-testid="ai-writing-context">
          <div className="aiw-section-head">
            <span>{t('editor.aiWriting.context.title')}</span>
            <span className="aiw-section-meta">{activeDoc ? activeDoc.path : t('editor.aiWriting.context.noFile')}</span>
          </div>
          <div className="aiw-section-body">
            <div className="aiw-field">
              <label className="aiw-label" htmlFor="aiw-paragraph-select">{t('editor.aiWriting.context.paragraph')}</label>
              <select
                id="aiw-paragraph-select"
                data-testid="ai-writing-paragraph"
                className="aiw-select"
                value={paragraphId}
                onChange={(event) => handleParagraphChange(event.target.value)}
              >
                <option value="">{t('editor.aiWriting.context.useSelection')}</option>
                {paragraphsList.map((para) => (
                  <option key={para.id} value={para.id}>{para.label}</option>
                ))}
              </select>
            </div>
            <div className="aiw-target" data-testid="ai-writing-target">
              {target ? (
                <>
                  <div className="aiw-target-meta">
                    <code className="aiw-mono">{target.file}:{targetLine}</code>
                    <span className="aiw-chip">{t('editor.aiWriting.context.chars', { n: target.text.length })}</span>
                    {activeDraft ? (
                      <span className="aiw-chip is-accent" data-testid="ai-writing-draft-active">
                        {t('editor.aiWriting.draft.active', { id: activeDraft.id.slice(0, 12) })}
                      </span>
                    ) : null}
                    <button type="button" className="aiw-link-btn" data-testid="ai-writing-locate" onClick={locateTarget}>
                      {t('editor.aiWriting.context.locate')}
                    </button>
                  </div>
                  <div className="aiw-target-text">{target.text}</div>
                  {activeDraftStale ? (
                    <div className="aiw-notice is-warn" data-testid="ai-writing-stale" role="status">
                      <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                      <div>{t('editor.aiWriting.draft.stale')}</div>
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="aiw-hint">{t('editor.aiWriting.context.empty')}</div>
              )}
            </div>
          </div>
        </section>

        {/* ----------------------------- controls ----------------------------- */}
        <section className="aiw-section">
          <div className="aiw-section-head">
            <span>{t('editor.aiWriting.controls.title')}</span>
            <span className="aiw-section-meta">{modeLabel(uiMode)}</span>
          </div>
          <div className="aiw-section-body">
            <div className="aiw-mode-tabs" role="tablist" aria-label={t('editor.aiWriting.controls.modeAria')} data-testid="ai-writing-mode">
              {MODE_ORDER.map((mode) => {
                const disabled = mode === 'compile-fix' && !diagnostic && !compileFixOnly;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="tab"
                    aria-selected={uiMode === mode}
                    data-testid={'ai-writing-mode-' + mode}
                    data-mode={mode}
                    disabled={disabled}
                    className={cn('aiw-mode-tab', uiMode === mode && 'is-active')}
                    title={disabled ? t('editor.aiWriting.controls.compileFixUnavailable') : undefined}
                    onClick={() => handleModeChange(mode)}
                  >
                    {modeLabel(mode)}
                  </button>
                );
              })}
            </div>

            {compileFixOnly ? (
              <div className="aiw-diag-box" data-testid="ai-writing-diagnostic">
                <div className="aiw-diag-title">
                  <CircleAlert className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('editor.aiWriting.controls.diagnostic')}
                </div>
                <div className="aiw-diag-msg">{diagnostic?.message}</div>
                {diagnostic?.file ? (
                  <div className="aiw-diag-meta">
                    <code className="aiw-mono">{diagnostic.file}{typeof diagnostic.line === 'number' ? ':' + diagnostic.line : ''}</code>
                    {diagnostic.category ? <span className="aiw-chip">{diagnostic.category}</span> : null}
                  </div>
                ) : null}
                {candidateLine ? (
                  <pre className="aiw-pre is-target" data-testid="ai-writing-target-line">{candidateLine.text || t('editor.aiWriting.controls.emptyTargetLine')}</pre>
                ) : null}
              </div>
            ) : (
              <>
                <div className="aiw-actions" role="group" aria-label={t('editor.aiWriting.controls.actionsAria')}>
                  {ACTION_LIST.map((item) => (
                    <button
                      key={item}
                      type="button"
                      data-testid={'ai-writing-action-' + item}
                      data-action={item}
                      aria-pressed={action === item}
                      className={cn('aiw-action-btn', action === item && 'is-active')}
                      disabled={uiMode === 'zh-to-en' || uiMode === 'bilingual'}
                      onClick={() => handleActionClick(item)}
                    >
                      {actionLabel(item)}
                    </button>
                  ))}
                </div>

                {showZh ? (
                  <div className="aiw-field">
                    <label className="aiw-label" htmlFor="aiw-zh">
                      {t('editor.aiWriting.controls.zhLabel')}
                      <span className="aiw-required">*</span>
                    </label>
                    <textarea
                      id="aiw-zh"
                      data-testid="ai-writing-zh"
                      className="aiw-textarea"
                      rows={4}
                      value={chineseDraft}
                      placeholder={t('editor.aiWriting.controls.zhPlaceholder')}
                      onChange={(event) => setChineseDraft(event.target.value)}
                    />
                    <div className="aiw-hint">{t('editor.aiWriting.controls.zhHint')}</div>
                  </div>
                ) : null}

                {uiMode === 'learning' ? (
                  <div className="aiw-hint">{t('editor.aiWriting.controls.learningHint')}</div>
                ) : null}

                <div className="aiw-field">
                  <label className="aiw-label" htmlFor="aiw-instruction">{t('editor.aiWriting.controls.instruction')}</label>
                  <input
                    id="aiw-instruction"
                    data-testid="ai-writing-instruction"
                    className="aiw-input"
                    value={instruction}
                    placeholder={t('editor.aiWriting.controls.instructionPlaceholder')}
                    onChange={(event) => setInstruction(event.target.value)}
                  />
                </div>
              </>
            )}

            <div className="aiw-controls-row">
              <Button
                size="sm"
                variant="primary"
                icon={running ? LoaderCircle : Play}
                loading={false}
                className={cn('aiw-generate-btn', running && 'is-running')}
                data-testid="ai-writing-generate"
                disabled={running}
                title={running ? t('editor.aiWriting.controls.runningHint') : t('editor.aiWriting.controls.generateTitle')}
                onClick={() => void generate()}
              >
                {running ? t('editor.aiWriting.controls.running') : t('editor.aiWriting.controls.generate')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                icon={Square}
                data-testid="ai-writing-stop"
                disabled={!running}
                onClick={stopGenerate}
              >
                {t('editor.aiWriting.controls.stop')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={Save}
                data-testid="ai-writing-save-draft"
                loading={savingDraft}
                disabled={savingDraft || running || stale || !(uiMode === 'zh-to-en' || uiMode === 'bilingual')}
                title={stale ? t('editor.aiWriting.draft.staleNoSave') : t('editor.aiWriting.draft.saveTitle')}
                onClick={() => void handleSaveDraft()}
              >
                {t('editor.aiWriting.draft.save')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={Bot}
                data-testid="ai-writing-ask-copilot"
                title={t('editor.aiWriting.askCopilot.title')}
                onClick={handleAskCopilot}
              >
                {t('editor.aiWriting.askCopilot.button')}
              </Button>
            </div>
            {running ? (
              <div className="aiw-running" data-testid="ai-writing-running" role="status">
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                <span>{t('editor.aiWriting.controls.runningDetail')}</span>
              </div>
            ) : null}
            {draftNotice ? <div className="aiw-hint is-strong" data-testid="ai-writing-draft-notice">{draftNotice}</div> : null}
          </div>
        </section>

        {effectiveError ? (
          <div className="aiw-notice is-danger" data-testid="ai-writing-error" role="alert">
            <CircleAlert className="h-3.5 w-3.5" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div>{effectiveError}</div>
              {demoMode ? <div className="mt-0.5 text-muted">{t('editor.aiWriting.demoErrorHint')}</div> : null}
            </div>
          </div>
        ) : null}
        {notice ? (
          <div className="aiw-notice" data-testid="ai-writing-notice" role="status">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <div>{notice}</div>
          </div>
        ) : null}

        {/* ----------------------------- realtime candidate ----------------------------- */}
        {realtime ? (
          <section className="aiw-section aiw-realtime" data-testid="ai-writing-realtime-section">
            <div className="aiw-section-head">
              <span>{t('editor.aiWriting.realtime.title')}</span>
              <span className="aiw-section-meta">{t('editor.aiWriting.realtime.onlyPreview')}</span>
            </div>
            <div className="aiw-section-body">
              {realtimeBusy ? (
                <div className="aiw-running" data-testid="ai-writing-realtime-loading" role="status">
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  <span>{t('editor.aiWriting.realtime.loading')}</span>
                </div>
              ) : null}
              {realtimeError ? (
                <div className="aiw-notice is-danger" data-testid="ai-writing-realtime-error" role="alert">
                  <CircleAlert className="h-3.5 w-3.5" aria-hidden="true" />
                  <div>{realtimeError}</div>
                </div>
              ) : null}
              {realtimeCandidate ? (
                <>
                  <div className="aiw-suggested" data-testid="ai-writing-realtime-candidate">{realtimeCandidate}</div>
                  <div className="aiw-hint">{t('editor.aiWriting.realtime.note')}</div>
                </>
              ) : !realtimeBusy && !realtimeError ? (
                <div className="aiw-hint">{t('editor.aiWriting.realtime.empty')}</div>
              ) : null}
            </div>
          </section>
        ) : null}

        {/* ----------------------------- result ----------------------------- */}
        {result ? (
          <section
            className="aiw-result"
            data-testid="ai-writing-result"
            data-action={result.action}
            data-mode={result.mode}
            data-protection-ok={protection.ok ? 'true' : 'false'}
            data-plan-status={result.plan?.status ?? ''}
          >
            <div className="aiw-result-head">
              <div className="aiw-result-title">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('editor.aiWriting.result.title')}</span>
                <span className="aiw-chip">{t('editor.aiWriting.result.actionChip', { action: actionLabel(result.action) })}</span>
              </div>
              <span className={cn('aiw-model-badge', 'is-' + badge.kind)} title={badge.detail}>
                {t('editor.aiWriting.model.' + badge.kind)} · {badge.detail}
              </span>
            </div>

            {!protection.ok ? (
              <div className="aiw-protection-failed" data-testid="ai-writing-protection-failed" role="alert">
                <div className="aiw-protection-title">
                  <CircleAlert className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('editor.aiWriting.protection.failedTitle')}
                </div>
                <div className="aiw-hint">{t('editor.aiWriting.protection.failedHint')}</div>
                <ul className="aiw-violations">
                  {(result.protectedContentCheck?.violations ?? []).map((violation, index) => (
                    <li key={index} data-kind={violation.kind}>
                      <code>{violation.kind}</code>
                      <span>{violation.message}</span>
                      {violation.before || violation.after ? (
                        <span className="aiw-violation-diff">
                          {violation.before ? <del>{violation.before}</del> : null}
                          {violation.after ? <ins>{violation.after}</ins> : null}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
                {result.protectedContentCheck?.summary ? (
                  <div className="aiw-hint">{result.protectedContentCheck.summary}</div>
                ) : null}
              </div>
            ) : (
              <div className="aiw-protection" data-testid="ai-writing-protection">
                <CircleCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('editor.aiWriting.protection.ok', { tokens: protection.tokens })}</span>
                {result.protectedContentCheck?.protectedKinds?.length ? (
                  <span className="aiw-protection-kinds">
                    {result.protectedContentCheck.protectedKinds.map((kind) => (
                      <code key={kind}>{kind}</code>
                    ))}
                  </span>
                ) : null}
              </div>
            )}

            <div className="aiw-subhead">
              <span>{t('editor.aiWriting.result.suggested')}</span>
              {result.suggestedText ? (
                <button
                  type="button"
                  className="aiw-link-btn"
                  onClick={() => {
                    void navigator.clipboard?.writeText(result.suggestedText).then(
                      () => toastSuccess(t('editor.aiWriting.result.copied')),
                      () => undefined,
                    );
                  }}
                >
                  <Copy className="h-3 w-3" aria-hidden="true" /> {t('editor.aiWriting.result.copy')}
                </button>
              ) : null}
            </div>
            <div
              className={cn('aiw-suggested', !protection.ok && 'is-readonly')}
              data-testid="ai-writing-suggested"
              data-readonly={!protection.ok ? 'true' : 'false'}
            >
              {result.suggestedText || t('editor.aiWriting.result.emptySuggested')}
            </div>

            <div className="aiw-subhead">
              <span>{t('editor.aiWriting.result.diff')}</span>
              {diff ? (
                <span className="aiw-diff-stats" data-testid="ai-writing-diff-stats">
                  <span className="is-add">+{diff.additions}</span> / <span className="is-del">-{diff.deletions}</span>
                </span>
              ) : null}
            </div>
            <div className="aiw-diff" data-testid="ai-writing-diff">
              {diff && diff.tokens.length > 0 ? (
                diff.tokens.map((token, index) => (
                  <span key={index} className={cn('aiw-diff-token', 'is-' + token.kind)}>
                    {token.kind === 'add' ? '+ ' : token.kind === 'del' ? '- ' : ''}
                    {token.text}
                  </span>
                ))
              ) : (
                <span className="aiw-hint">{t('editor.aiWriting.result.noDiff')}</span>
              )}
            </div>
            {result.changes && result.changes.length > 0 ? (
              <ul className="aiw-changes" data-testid="ai-writing-changes">
                {result.changes.map((change, index) => (
                  <li key={index}>
                    <span className="aiw-chip">{change.type}</span>
                    {change.before ? <del>{change.before}</del> : null}
                    {change.after ? <ins>{change.after}</ins> : null}
                    {change.reason ? <span className="aiw-change-reason">{change.reason}</span> : null}
                  </li>
                ))}
              </ul>
            ) : null}

            {result.action === 'explain' || result.mode === 'learning' ? (
              <div className="aiw-learning" data-testid="ai-writing-learning">
                <div className="aiw-subhead"><span>{t('editor.aiWriting.result.learning')}</span></div>
                {learning.structured ? (
                  <>
                    {learning.structured.summary ? <p className="aiw-learning-summary">{learning.structured.summary}</p> : null}
                    {learning.structured.problems.length > 0 ? (
                      <div className="aiw-learning-block" data-section="problems">
                        <div className="aiw-learning-label">{t('editor.aiWriting.learning.problems')}</div>
                        <ul>{learning.structured.problems.map((item, i) => <li key={i}>{item}</li>)}</ul>
                      </div>
                    ) : null}
                    {learning.structured.reasons.length > 0 ? (
                      <div className="aiw-learning-block" data-section="reasons">
                        <div className="aiw-learning-label">{t('editor.aiWriting.learning.reasons')}</div>
                        <ul>{learning.structured.reasons.map((item, i) => <li key={i}>{item}</li>)}</ul>
                      </div>
                    ) : null}
                    {learning.structured.style ? (
                      <div className="aiw-learning-block" data-section="style">
                        <div className="aiw-learning-label">{t('editor.aiWriting.learning.style')}</div>
                        <p>{learning.structured.style}</p>
                      </div>
                    ) : null}
                    {learning.structured.wordChoice.length > 0 ? (
                      <div className="aiw-learning-block" data-section="wordChoice">
                        <div className="aiw-learning-label">{t('editor.aiWriting.learning.wordChoice')}</div>
                        <ul>{learning.structured.wordChoice.map((item, i) => <li key={i}>{item}</li>)}</ul>
                      </div>
                    ) : null}
                    {learning.structured.grammar.length > 0 ? (
                      <div className="aiw-learning-block" data-section="grammar">
                        <div className="aiw-learning-label">{t('editor.aiWriting.learning.grammar')}</div>
                        <ul>{learning.structured.grammar.map((item, i) => <li key={i}>{item}</li>)}</ul>
                      </div>
                    ) : null}
                    {learning.structured.alternatives.length > 0 ? (
                      <div className="aiw-learning-block" data-section="alternatives">
                        <div className="aiw-learning-label">{t('editor.aiWriting.learning.alternatives')}</div>
                        <ul>{learning.structured.alternatives.map((item, i) => <li key={i}>{item}</li>)}</ul>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <div className="aiw-explanation" data-testid="ai-writing-explanation">{learning.raw || t('editor.aiWriting.result.noExplanation')}</div>
                )}
              </div>
            ) : (
              <div className="aiw-explanation" data-testid="ai-writing-explanation">
                {learning.structured ? (
                  <>
                    {learning.structured.summary ? <p className="aiw-learning-summary">{learning.structured.summary}</p> : null}
                    {learning.structured.problems.length + learning.structured.reasons.length + learning.structured.alternatives.length > 0 ? (
                      <ul>
                        {[...learning.structured.problems, ...learning.structured.reasons, ...learning.structured.alternatives].map((item, i) => (
                          <li key={i}>{item}</li>
                        ))}
                      </ul>
                    ) : null}
                  </>
                ) : (
                  result.explanation || t('editor.aiWriting.result.noExplanation')
                )}
              </div>
            )}

            {result.warnings && result.warnings.length > 0 ? (
              <div className="aiw-warnings" data-testid="ai-writing-warnings">
                <div className="aiw-subhead"><span>{t('editor.aiWriting.result.warnings')}</span></div>
                <ul>{result.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>
              </div>
            ) : null}

            {result.evidenceReferences && result.evidenceReferences.length > 0 ? (
              <div className="aiw-evidence" data-testid="ai-writing-evidence">
                <div className="aiw-subhead"><span>{t('editor.aiWriting.result.evidence')}</span></div>
                <ul>
                  {result.evidenceReferences.map((ref, i) => (
                    <li key={i}>
                      <span>{ref.label || ref.id}</span>
                      {ref.verified ? <span className="aiw-chip is-ok">{t('editor.aiWriting.result.verified')}</span> : <span className="aiw-chip is-warn">{t('editor.aiWriting.result.unverified')}</span>}
                      {ref.page ? <span className="aiw-chip">p.{ref.page}</span> : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {/* ----------------------------- plan / trial / apply ----------------------------- */}
            {result.plan ? (
              <div className="aiw-plan" data-testid="ai-writing-plan" data-plan-id={result.plan.planId} data-plan-status={result.plan.status}>
                <div className="aiw-plan-head">
                  <FileDiff className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('editor.aiWriting.plan.title')}</span>
                  <span className={cn('aiw-chip', result.plan.status === 'trial-ready' ? 'is-ok' : result.plan.status === 'trial-failed' ? 'is-danger' : 'is-warn')}>
                    {t('editor.aiWriting.plan.status.' + result.plan.status)}
                  </span>
                </div>
                <div className="aiw-plan-title">{result.plan.title}</div>
                <div className="aiw-plan-meta">
                  <span>{t('editor.aiWriting.plan.patches', { n: result.plan.patches.length })}</span>
                  {result.plan.candidateId ? <code className="aiw-mono">{result.plan.candidateId.slice(0, 18)}</code> : null}
                </div>
                {result.trial?.validation ? (
                  <div className="aiw-validation" data-testid="ai-writing-validation" data-status={result.trial.validation.status}>
                    <div className="aiw-validation-head">
                      <span className={cn('aiw-chip', 'is-' + result.trial.validation.status)} data-testid="ai-writing-validation-status" data-status={result.trial.validation.status}>
                        {t('editor.aiWriting.validation.status.' + result.trial.validation.status)}
                      </span>
                      <span className="aiw-validation-summary">{result.trial.validation.summary}</span>
                    </div>
                    {result.trial.validation.checks.length > 0 ? (
                      <ul className="aiw-checks">
                        {result.trial.validation.checks.map((check) => (
                          <li key={check.id} data-testid={'ai-writing-check-' + check.id} data-status={check.status} className={cn('is-' + check.status)}>
                            {check.status === 'pass' ? <CircleCheck className="h-3 w-3" aria-hidden="true" /> : check.status === 'fail' ? <CircleAlert className="h-3 w-3" aria-hidden="true" /> : check.status === 'warn' ? <AlertTriangle className="h-3 w-3" aria-hidden="true" /> : <CircleDashed className="h-3 w-3" aria-hidden="true" />}
                            <span className="aiw-check-label">{check.label}</span>
                            <span className="aiw-check-detail">{check.detail}</span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
                {candidatePdfUrl ? (
                  <div className="aiw-preview-wrap">
                    <div className="aiw-subhead"><span>{t('editor.aiWriting.plan.candidatePdf')}</span></div>
                    {previewLoading ? (
                      <div className="aiw-running" data-testid="ai-writing-preview-loading"><LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /><span>{t('editor.aiWriting.plan.loadingPdf')}</span></div>
                    ) : null}
                    {previewError ? (
                      <div className="aiw-notice is-warn" data-testid="ai-writing-preview-error"><AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" /><div>{previewError}</div></div>
                    ) : null}
                    {previewUrl ? (
                      <div className="aiw-preview" data-testid="ai-writing-preview-pdf">
                        <iframe title={t('editor.aiWriting.plan.candidatePdf')} src={previewUrl} className="aiw-preview-frame" />
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {applied ? (
              <div className={cn('aiw-applied', applied.undone && 'is-undone')} data-testid="ai-writing-applied" data-undone={applied.undone ? 'true' : 'false'}>
                <div className="aiw-applied-head">
                  {applied.undone ? <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> : <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
                  <span>
                    {applied.undone
                      ? t('editor.aiWriting.applied.undone')
                      : applied.stale
                        ? t('editor.aiWriting.applied.stale')
                        : applied.promoted
                          ? t('editor.aiWriting.applied.promoted')
                          : t('editor.aiWriting.applied.done')}
                  </span>
                </div>
                {applied.message && !applied.undone ? <div className="aiw-hint">{applied.message}</div> : null}
              </div>
            ) : null}

            <div className="aiw-apply-row">
              <div className="aiw-apply-gate" data-testid="ai-writing-apply-note">
                {applied && !applied.undone
                  ? t('editor.aiWriting.applied.note')
                  : applied?.undone
                    ? t('editor.aiWriting.applied.undoneNote')
                    : gate.allowed
                      ? gate.requiresConfirmNote
                        ? t('editor.aiWriting.apply.partialNote')
                        : t('editor.aiWriting.apply.readyNote')
                      : t(gate.reasonKey)}
              </div>
              <div className="aiw-apply-btns">
                {applied && !applied.undone ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={Undo2}
                    data-testid="ai-writing-undo"
                    loading={undoing}
                    disabled={undoing}
                    title={t('editor.aiWriting.undo.title')}
                    onClick={() => void handleUndo()}
                  >
                    {t('editor.aiWriting.undo.button')}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="primary"
                  icon={CheckCircle2}
                  data-testid="ai-writing-apply"
                  loading={applying}
                  disabled={!gate.allowed || applying || Boolean(applied)}
                  title={gate.allowed ? t('editor.aiWriting.apply.title') : t(gate.reasonKey)}
                  onClick={() => void handleApply()}
                >
                  {applying ? t('editor.aiWriting.apply.applying') : t('editor.aiWriting.apply.button')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={X}
                  data-testid="ai-writing-discard"
                  loading={discarding}
                  disabled={discarding || applying || undoing}
                  title={t('editor.aiWriting.discard.title')}
                  onClick={() => void handleDiscard()}
                >
                  {t('editor.aiWriting.discard.button')}
                </Button>
              </div>
            </div>
            {gate.allowed ? (
              <div className="aiw-confirm-text" data-testid="ai-writing-apply-confirm-note">
                {t('editor.aiWriting.apply.confirmText')}
              </div>
            ) : null}
          </section>
        ) : null}

        {/* ----------------------------- drafts ----------------------------- */}
        <section className="aiw-section" data-testid="ai-writing-drafts">
          <div className="aiw-section-head">
            <span>{t('editor.aiWriting.drafts.title')}</span>
            <span className="aiw-section-meta">{t('editor.aiWriting.drafts.count', { n: drafts.length })}</span>
          </div>
          <div className="aiw-section-body">
            {!draftsLoaded ? (
              <div className="aiw-hint">{t('editor.aiWriting.drafts.loading')}</div>
            ) : drafts.length === 0 ? (
              <div className="aiw-hint">{t('editor.aiWriting.drafts.empty')}</div>
            ) : (
              <ul className="aiw-draft-list">
                {drafts.map((draft) => {
                  const draftStale = draftStaleAgainstSource(draft, activeDoc);
                  const active = draftId === draft.id;
                  return (
                    <li
                      key={draft.id}
                      className={cn('aiw-draft-item', active && 'is-active', (draftStale || draft.status === 'stale' || draft.status === 'conflict') && 'is-stale')}
                      data-testid={'ai-writing-draft-' + draft.id}
                      data-stale={draftStale ? 'true' : 'false'}
                      data-status={draft.status}
                    >
                      <div className="aiw-draft-main">
                        <div className="aiw-draft-meta">
                          <code className="aiw-mono">{draft.file}:{draft.range.start}</code>
                          <span className="aiw-chip">{t('editor.aiWriting.draft.status.' + draft.status)}</span>
                          {(draftStale || draft.status === 'stale' || draft.status === 'conflict') ? (
                            <span className="aiw-chip is-warn">{t('editor.aiWriting.draft.staleShort')}</span>
                          ) : null}
                        </div>
                        <div className="aiw-draft-zh">{draft.chineseDraft || t('editor.aiWriting.drafts.noChinese')}</div>
                        {draft.englishCandidate ? <div className="aiw-draft-en">{draft.englishCandidate.slice(0, 140)}</div> : null}
                      </div>
                      <div className="aiw-draft-actions">
                        <Button
                          size="xs"
                          variant="secondary"
                          data-testid={'ai-writing-load-draft-' + draft.id}
                          onClick={() => handleLoadDraft(draft)}
                        >
                          {t('editor.aiWriting.draft.load')}
                        </Button>
                        <button
                          type="button"
                          className="vis-icon-btn"
                          data-testid={'ai-writing-delete-draft-' + draft.id}
                          title={t('editor.aiWriting.draft.delete')}
                          aria-label={t('editor.aiWriting.draft.delete')}
                          onClick={() => void handleDeleteDraft(draft)}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      </div>
    </aside>
  );
}

/** runAiWriting/runCompileAssist return JSON error bodies (rather than throwing) on 4xx/5xx. */
function assertWritingResult(value: WritingResult): WritingResult {
  const raw = value as unknown as {
    error?: { code?: string; message?: string };
    action?: string;
    protectedContentCheck?: unknown;
  };
  if (!raw || !raw.action || !raw.protectedContentCheck) {
    if (raw?.error) {
      throw new LocalServiceError(
        raw.error.message || 'AI writing request failed.',
        raw.error.code || 'ai-error',
        0,
        false,
      );
    }
    throw new LocalServiceError('AI writing response was incomplete.', 'invalid-response', 0, false);
  }
  return value;
}

function classifyError(error: unknown, t: (key: string, vars?: Record<string, string | number>) => string): string {
  if (error instanceof LocalServiceError) {
    const map: Record<string, string> = {
      'ai-writing-not-ready': 'editor.aiWriting.error.notReady',
      'writing-deps-missing': 'editor.aiWriting.error.notReady',
      'ai-service-error': 'editor.aiWriting.error.service',
      'not-configured': 'editor.aiWriting.error.notConfigured',
      'stale-base': 'editor.aiWriting.error.stalePlan',
      'base-fingerprint-mismatch': 'editor.aiWriting.error.stalePlan',
      'patch-conflict': 'editor.aiWriting.error.stalePlan',
      'source-conflict': 'editor.aiWriting.error.stalePlan',
      'undo-conflict': 'editor.aiWriting.error.undoConflict',
      'nothing-to-undo': 'editor.aiWriting.error.nothingToUndo',
      'plan-not-found': 'editor.aiWriting.error.planMissing',
      'rate-limit': 'editor.aiWriting.error.rateLimit',
      timeout: 'editor.aiWriting.error.timeout',
      'context-length': 'editor.aiWriting.error.contextLength',
      auth: 'editor.aiWriting.error.auth',
      network: 'editor.aiWriting.error.network',
      'invalid-response': 'editor.aiWriting.error.invalidResponse',
      'compile-fix-target-missing': 'editor.aiWriting.error.compileFixTarget',
      'compile-fix-target-empty': 'editor.aiWriting.error.compileFixTarget',
      'empty-text': 'editor.aiWriting.error.noTarget',
      'empty-patches': 'editor.aiWriting.error.noPlan',
    };
    if (map[error.code]) return t(map[error.code]);
    return error.message || errorMessage(error);
  }
  if ((error as Error)?.name === 'AbortError') return t('editor.aiWriting.notice.stopped');
  return error instanceof Error ? error.message : String(error);
}

export default AIWritingPanel;
