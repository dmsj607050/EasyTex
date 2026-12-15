import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  BookMarked,
  Bot,
  Check,
  ClipboardCheck,
  Copy,
  FlaskConical,
  Landmark,
  ListChecks,
  LoaderCircle,
  Paperclip,
  Plus,
  Quote,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Table2,
  Trash2,
  WandSparkles,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { AiAction, AiCitation } from '@/types';
import type { AiEditPlan, AiChatMode, AiChatApiRequest, AiChatHistoryItem, AiConfigState, AiErrorCode, AiErrorInfo, ProjectSnapshot, ResearchContextScope, SelectionContext, Usage } from '@shared/aiContracts';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useAiStore, EMPTY_CITATIONS, EMPTY_MESSAGES, type AiUiContextMeta, type AiUiMessage, type AiUiNotice } from '@/store/useAiStore';
import { useToastStore } from '@/store/useToastStore';
import { useI18n } from '@/i18n';
import { mockAiService } from '@/services/ai';
import { getAiConfig, runAiChat, updateAiConfig } from '@/services/aiClient';
import { classifyAiError } from '@/components/ai/aiHelpers';
import { cn } from '@/lib/cn';
import { uid } from '@/lib/format';
import { Badge, Button, IconButton, Modal } from '@/components/ui';
import { ensureProjectEditorTabs, findMainDocument, insertLatexAtCursor } from '@/lib/sourceInsert';
import { hydrateProjectFiles } from '@/lib/projectFiles';
import { refreshCompileStaleness } from '@/lib/compileController';
import {
  navigateTo,
  openDocumentTab,
  openLayoutTab,
  openTableTab,
} from '@/lib/navigation';
import {
  dispatchAiApplied,
  dispatchLiteratureEvent,
  dispatchLiteratureOpen,
} from '@/lib/eventBridge';
import { toModelConfig } from '@/modules/settings/settingsUtils';
import {
  activeModelInfo,
  aiErrorKey,
  buildChatHistory,
  buildLiteratureQaScope,
  buildPicks,
  buildProjectSnapshot,
  buildScopeForMode,
  citedLiteratureIds,
  classifyAiError as classifyUiError,
  dedupeCitations,
  effectiveScopeMode,
  mapSourceCitation,
  mapSourceCitations,
  modelStatusLabelKey,
  normalizeScopeMode,
  planApplyGate,
  prepareInsertText,
  replacePlanInList,
  usageParts,
  type AiPick,
  type ChatScopeMode,
  type ModelStatus,
} from './aiHelpers';
import { AiCitationList, citationIcon, messageUsesRichCitations } from './AiCitations';
import { AiContextSources } from './AiContextSources';
import { AiModelBar } from './AiModelBar';
import { AiPlanCard } from './AiPlanCard';
import { AiToolTimeline, toolStepDisplayTitle } from './AiToolTimeline';

/* ========================================================================== */
/* Quick actions & inline markdown                                            */
/* ========================================================================== */

interface QuickActionDef {
  id: string;
  labelKey: string;
  promptKey: string;
  icon: LucideIcon;
}

const QUICK_ACTIONS: QuickActionDef[] = [
  { id: 'polishAbstract', labelKey: 'ai.quick.polishAbstract', promptKey: 'ai.quick.polishAbstractPrompt', icon: WandSparkles },
  { id: 'termAudit', labelKey: 'ai.quick.termAudit', promptKey: 'ai.quick.termAuditPrompt', icon: BookMarked },
  { id: 'experimentAnalysis', labelKey: 'ai.quick.experimentAnalysis', promptKey: 'ai.quick.experimentAnalysisPrompt', icon: FlaskConical },
  { id: 'venueMatch', labelKey: 'ai.quick.venueMatch', promptKey: 'ai.quick.venueMatchPrompt', icon: Landmark },
  { id: 'reviewPrep', labelKey: 'ai.quick.reviewPrep', promptKey: 'ai.quick.reviewPrepPrompt', icon: ClipboardCheck },
  { id: 'tableCaption', labelKey: 'ai.quick.tableCaption', promptKey: 'ai.quick.tableCaptionPrompt', icon: Table2 },
  { id: 'nextSteps', labelKey: 'ai.quick.nextSteps', promptKey: 'ai.quick.nextStepsPrompt', icon: ListChecks },
];

const WELCOME_SAMPLES = ['termAudit', 'experimentAnalysis', 'nextSteps'];

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    const token = match[0];
    if (token.startsWith('**')) {
      nodes.push(<strong key={key++} className="font-semibold text-ink">{token.slice(2, -2)}</strong>);
    } else {
      nodes.push(<code key={key++} className="rounded-[3px] border border-line bg-surface-2 px-1 py-[1px] font-mono text-[11px] text-accent">{token.slice(1, -1)}</code>);
    }
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

function RichText({ content }: { content: string }) {
  const lines = content.split('\n');
  const blocks: ReactNode[] = [];
  let bullets: string[] = [];
  let quoteLines: string[] = [];
  let paragraph: string[] = [];

  const flushBullets = () => {
    if (!bullets.length) return;
    blocks.push(
      <ul key={'ul-' + blocks.length} className="my-1 space-y-1">
        {bullets.map((item, index) => (
          <li key={index} className="flex gap-2">
            <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
            <span className="min-w-0 flex-1">{renderInline(item)}</span>
          </li>
        ))}
      </ul>,
    );
    bullets = [];
  };
  const flushQuote = () => {
    if (!quoteLines.length) return;
    blocks.push(
      <blockquote key={'q-' + blocks.length} className="my-1.5 rounded-r-md border-l-2 border-accent bg-accent-softer px-2.5 py-1.5 text-ink-2">
        {renderInline(quoteLines.join(' '))}
      </blockquote>,
    );
    quoteLines = [];
  };
  const flushParagraph = () => {
    if (!paragraph.length) return;
    blocks.push(
      <p key={'p-' + blocks.length} className="my-1 text-ink-2 first:mt-0 last:mb-0">
        {renderInline(paragraph.join(' '))}
      </p>,
    );
    paragraph = [];
  };
  const flushAll = () => {
    flushBullets();
    flushQuote();
    flushParagraph();
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (line.startsWith('### ')) {
      flushAll();
      blocks.push(
        <h4 key={'h-' + blocks.length} className="mb-1 mt-3 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.07em] text-ink first:mt-0">
          <span className="h-2.5 w-[2px] rounded-full bg-accent" aria-hidden="true" />
          {renderInline(line.slice(4))}
        </h4>,
      );
      continue;
    }
    if (line.startsWith('> ')) {
      flushBullets();
      flushParagraph();
      quoteLines.push(line.slice(2));
      continue;
    }
    if (line.startsWith('- ') || line.startsWith('* ')) {
      flushQuote();
      flushParagraph();
      bullets.push(line.slice(2));
      continue;
    }
    const numbered = line.match(/^(\d+)\.\s+(.*)$/);
    if (numbered) {
      flushQuote();
      flushParagraph();
      bullets.push('**' + numbered[1] + '.** ' + numbered[2]);
      continue;
    }
    if (!line.trim()) {
      flushAll();
      continue;
    }
    flushBullets();
    flushQuote();
    paragraph.push(line.trim());
  }
  flushAll();
  return <div className="text-[11.8px] leading-[1.65]">{blocks}</div>;
}

/* ========================================================================== */
/* Project context hook & helpers                                             */
/* ========================================================================== */

function stripCommands(value: string): string {
  return value
    .replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?/g, ' ')
    .replace(/[{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractParagraphs(content: string): AiCitation[] {
  const out: AiCitation[] = [];
  let section = 'Abstract';
  let buffer: string[] = [];
  let index = 0;
  const flush = () => {
    const raw = buffer.join(' ').trim();
    buffer = [];
    if (!raw || raw.startsWith('\\') || raw.startsWith('%')) return;
    const plain = stripCommands(raw);
    if (plain.length < 70) return;
    index += 1;
    out.push({
      kind: 'paragraph',
      id: 'para-' + out.length,
      label: section + ' · ¶' + index,
      detail: plain.slice(0, 120) + (plain.length > 120 ? '…' : ''),
    });
  };
  const lines = content.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    const sec = trimmed.match(/^\\(?:sub)?section(?:\*)?\{([^}]*)\}/);
    if (sec) {
      flush();
      section = stripCommands(sec[1]);
      index = 0;
      continue;
    }
    if (!trimmed) {
      flush();
      continue;
    }
    if (/^\\(begin|end|title|author|date|maketitle|bibliography|bibliographystyle|label|includegraphics|caption|centering|item)/.test(trimmed)) {
      if (trimmed.startsWith('\\item')) {
        buffer.push(trimmed.replace(/^\\item\s*/, ''));
      }
      continue;
    }
    if (trimmed.startsWith('%')) continue;
    buffer.push(trimmed);
  }
  flush();
  return out.slice(0, 14);
}

function useProjectContext() {
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const projects = useProjectStore((s) => s.projects);
  const documents = useProjectStore((s) => s.documents);
  const references = useProjectStore((s) => s.references);
  const tables = useProjectStore((s) => s.tables);
  const figures = useProjectStore((s) => s.figures);
  const experiments = useProjectStore((s) => s.experiments);
  const tasks = useProjectStore((s) => s.tasks);
  const terms = useProjectStore((s) => s.terms);
  const project = projects.find((p) => p.id === activeProjectId) ?? projects[0];
  const projectDocs = useMemo(() => documents.filter((d) => d.projectId === activeProjectId), [documents, activeProjectId]);
  const projectRefs = useMemo(() => references.filter((r) => r.projectId === activeProjectId), [references, activeProjectId]);
  const projectTables = useMemo(() => tables.filter((t) => t.projectId === activeProjectId), [tables, activeProjectId]);
  const projectFigures = useMemo(() => figures.filter((f) => f.projectId === activeProjectId), [figures, activeProjectId]);
  const projectExps = useMemo(() => experiments.filter((e) => e.projectId === activeProjectId), [experiments, activeProjectId]);
  const projectTasks = useMemo(() => tasks.filter((t) => t.projectId === activeProjectId), [tasks, activeProjectId]);
  const projectTerms = useMemo(() => terms.filter((t) => t.projectId === activeProjectId), [terms, activeProjectId]);
  const mainDoc = projectDocs.find((d) => d.path === 'main.tex') ?? projectDocs.find((d) => d.kind === 'tex');
  return { activeProjectId, project, projectDocs, projectRefs, projectTables, projectFigures, projectExps, projectTasks, projectTerms, mainDoc };
}

function snapshotForProject(projectId: string): ProjectSnapshot {
  const store = useProjectStore.getState();
  return buildProjectSnapshot({
    projectId,
    project: store.projects.find((p) => p.id === projectId) ?? null,
    references: store.references,
    experiments: store.experiments,
    tables: store.tables,
    tasks: store.tasks,
    figures: store.figures,
    terms: store.terms,
  });
}

function testIdPart(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'item';
}

type DiagnosticInfo = NonNullable<AiChatApiRequest['diagnostic']>;
type EventPick = NonNullable<AiChatApiRequest['picks']>[number];
type PickerMode = 'all' | 'file' | 'paragraph' | 'literature' | 'section' | 'float';

interface SendOptions {
  quickActionId?: string;
  display?: string;
  mode?: AiChatMode;
  selection?: SelectionContext | null;
  diagnostic?: DiagnosticInfo | null;
  literatureIds?: string[];
  scopeMode?: ChatScopeMode;
  /** Remove this failed/stopped assistant message before retrying (no new user message). */
  retryMessageId?: string;
  projectId?: string;
}

interface CopilotDetail {
  prompt?: string;
  display?: string;
  mode?: AiChatMode;
  selection?: SelectionContext;
  diagnostic?: DiagnosticInfo;
  literatureIds?: string[];
  picks?: EventPick[];
  scope?: Partial<ResearchContextScope>;
  autoSend?: boolean;
}

interface CompileAssistDetail {
  message: string;
  file?: string;
  line?: number;
  raw?: string;
  severity?: string;
  category?: string;
  prompt?: string;
  autoSend?: boolean;
}

interface PomSectionItem {
  id: string;
  label: string;
  detail: string;
}

interface PomParagraphItem {
  id: string;
  label: string;
  detail: string;
}

interface PomFloatItem {
  id: string;
  type: 'figure' | 'table';
  label: string;
  detail: string;
}

interface PickerPomState {
  loading: boolean;
  error: string | null;
  sections: PomSectionItem[];
  paragraphs: PomParagraphItem[];
  floats: PomFloatItem[];
}

const EMPTY_POM: PickerPomState = { loading: false, error: null, sections: [], paragraphs: [], floats: [] };

function citationsFromEventPicks(picks: EventPick[]): AiCitation[] {
  const out: AiCitation[] = [];
  for (const pick of picks) {
    if (!pick || typeof pick.id !== 'string') continue;
    const label = pick.label ?? pick.id;
    switch (pick.kind) {
      case 'literature': {
        const literatureId = pick.literatureId ?? pick.id;
        out.push({
          kind: 'literature',
          id: pick.id,
          label,
          literatureId,
          ...(pick.page !== undefined ? { page: pick.page, detail: 'p.' + pick.page } : {}),
        });
        break;
      }
      case 'section':
        out.push({ kind: 'section', id: pick.id, label, objectId: pick.id });
        break;
      case 'paragraph':
        out.push({ kind: 'paragraph', id: pick.id, label, objectId: pick.id });
        break;
      case 'float':
      case 'figure':
        out.push({ kind: 'figure', id: pick.id, label, objectId: pick.id });
        break;
      case 'table':
        out.push({ kind: 'table', id: pick.id, label, objectId: pick.id });
        break;
      case 'experiment':
        out.push({ kind: 'experiment', id: pick.id, label });
        break;
      case 'reference':
        out.push({ kind: 'reference', id: pick.id, label });
        break;
      case 'file':
        out.push({ kind: 'file', id: pick.id, label });
        break;
      default:
        break;
    }
  }
  return out;
}

function modeBadgeInfo(provider: string | undefined, t: (key: string) => string): { label: string; variant: 'ok' | 'info' | 'violet' | 'warn'; status: ModelStatus } {
  if (provider === 'eastex-test') return { label: t('ai.modelStatus.test'), variant: 'violet', status: 'test' };
  if (provider === 'local-openai') return { label: t('ai.modelStatus.local'), variant: 'info', status: 'local' };
  if (provider === 'eastex-demo' || !provider) return { label: t('ai.demoShort'), variant: 'warn', status: 'demo' };
  return { label: t('ai.modelStatus.real'), variant: 'ok', status: 'real' };
}

function formatUsage(usage: Usage | undefined, t: (key: string, vars?: Record<string, string | number>) => string): string | null {
  const parts = usageParts(usage);
  if (!parts) return null;
  const sourceKey = parts.source === 'provider' ? 'ai.usage.sourceProvider' : parts.source === 'estimated' ? 'ai.usage.sourceEstimated' : 'ai.usage.sourceUnknown';
  if (parts.prompt !== undefined && parts.completion !== undefined) {
    return t('ai.usage.detail', { prompt: parts.prompt, completion: parts.completion, total: parts.total ?? parts.prompt + parts.completion, source: t(sourceKey) });
  }
  if (parts.total !== undefined) return t('ai.usage.total', { total: parts.total, source: t(sourceKey) });
  return t('ai.usage.partial', { prompt: parts.prompt ?? '—', completion: parts.completion ?? '—', source: t(sourceKey) });
}

function buildCompileAssistPrompt(detail: CompileAssistDetail, zh: boolean): string {
  const location = detail.file ? ' @ ' + detail.file + (detail.line !== undefined ? ':' + detail.line : '') : '';
  if (zh) {
    return '请解释下面这个 LaTeX 编译问题，并给出最小、安全的修复方案（先列出原因与修改计划，不要直接改源码）：\n' + detail.message + location;
  }
  return 'Please explain this LaTeX compile issue and propose a minimal, safe fix (list the cause and an edit plan first; do not edit the source directly):\n' + detail.message + location;
}

function hasRealAssistantContent(message: AiUiMessage): boolean {
  return Boolean(
    (message.content && message.content.length > 0) ||
      (message.toolSteps && message.toolSteps.length > 0) ||
      (message.plans && message.plans.length > 0) ||
      message.contextMeta ||
      (message.notices && message.notices.length > 0) ||
      (message.citations && message.citations.length > 0) ||
      message.errorInfo,
  );
}

/* ========================================================================== */
/* Module-level event bridge                                                  */
/*                                                                           */
/* AIAssistant only mounts while the panel is open, but editor/literature/    */
/* dashboard events must open the panel themselves. The bridge is bound once  */
/* at module load (AppShell imports AIAssistant eagerly), opens the panel,    */
/* and queues events until a mounted panel registers its handler.             */
/* ========================================================================== */

type AiBridgeEvent =
  | { type: 'prompt'; detail: { prompt?: string; quickActionId?: string } }
  | { type: 'copilot'; detail: CopilotDetail }
  | { type: 'compile-assist'; detail: CompileAssistDetail };

interface AiBridgeState {
  pending: AiBridgeEvent[];
  handler: ((event: AiBridgeEvent) => void) | null;
  bound: boolean;
}

const AI_BRIDGE_KEY = '__eastexAiBridge';

function getAiBridge(): AiBridgeState {
  const holder = window as unknown as Record<string, AiBridgeState | undefined>;
  let state = holder[AI_BRIDGE_KEY];
  if (!state) {
    state = { pending: [], handler: null, bound: false };
    holder[AI_BRIDGE_KEY] = state;
  }
  return state;
}

function ensureAiBridgeBound(): void {
  if (typeof window === 'undefined') return;
  const state = getAiBridge();
  if (state.bound) return;
  state.bound = true;
  const deliver = (event: AiBridgeEvent): void => {
    try {
      if (!useAppStore.getState().layout.aiOpen) useAppStore.getState().toggleAi(true);
    } catch {
      /* ignore */
    }
    const current = getAiBridge();
    if (current.handler) {
      current.handler(event);
      return;
    }
    current.pending = [...current.pending.filter((item) => item.type !== event.type), event].slice(-6);
  };
  window.addEventListener('eastex:ai-prompt', (event) => {
    const detail = (event as CustomEvent<{ prompt?: string; quickActionId?: string }>).detail;
    if (!detail?.prompt) return;
    deliver({ type: 'prompt', detail });
  });
  window.addEventListener('eastex:ai-copilot', (event) => {
    const detail = (event as CustomEvent<CopilotDetail>).detail;
    if (!detail || typeof detail !== 'object') return;
    deliver({ type: 'copilot', detail });
  });
  window.addEventListener('eastex:ai-compile-assist', (event) => {
    const detail = (event as CustomEvent<CompileAssistDetail>).detail;
    if (!detail || typeof detail.message !== 'string' || !detail.message.trim()) return;
    deliver({ type: 'compile-assist', detail });
  });
}

ensureAiBridgeBound();

/* ========================================================================== */
/* Component                                                                  */
/* ========================================================================== */

export function AIAssistant() {
  const { t, locale } = useI18n();
  const width = useAppStore((s) => s.layout.aiWidth);
  const toggleAi = useAppStore((s) => s.toggleAi);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const activeModule = useAppStore((s) => s.activeModule);
  const messagesByProject = useAiStore((s) => s.messagesByProject);
  const citationsByProject = useAiStore((s) => s.citationsByProject);
  const pending = useAiStore((s) => s.pending);
  const messages = messagesByProject[activeProjectId] ?? EMPTY_MESSAGES;
  const citations = citationsByProject[activeProjectId] ?? EMPTY_CITATIONS;
  const { project, projectDocs, projectRefs, projectTables, projectFigures, projectExps, projectTasks, projectTerms, mainDoc } = useProjectContext();

  const addMessage = useAiStore((s) => s.addMessage);
  const updateMessage = useAiStore((s) => s.updateMessage);
  const removeMessage = useAiStore((s) => s.removeMessage);
  const addCitation = useAiStore((s) => s.addCitation);
  const removeCitation = useAiStore((s) => s.removeCitation);
  const clearCitations = useAiStore((s) => s.clearCitations);

  /* ----------------------------- local state ----------------------------- */
  const [input, setInput] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState<PickerMode>('all');
  const [pickerQuery, setPickerQuery] = useState('');
  const [slashIndex, setSlashIndex] = useState(0);
  const [clearAllOpen, setClearAllOpen] = useState(false);

  const [configState, setConfigState] = useState<AiConfigState | null>(null);
  const [modelSwitching, setModelSwitching] = useState(false);

  const [scopeModeState, setScopeModeState] = useState<ChatScopeMode>(() => normalizeScopeMode(useAppStore.getState().settings.ai.sendScope) ?? 'project');
  const [chatModeState, setChatModeState] = useState<AiChatMode>('agent');
  const [selectionState, setSelectionState] = useState<SelectionContext | null>(null);
  const [diagnosticState, setDiagnosticState] = useState<DiagnosticInfo | null>(null);
  const [eventLiteratureIds, setEventLiteratureIds] = useState<string[]>([]);

  const [pickerLiterature, setPickerLiterature] = useState<{ loading: boolean; error: string | null; docs: { id: string; title: string; detail: string }[] }>({ loading: false, error: null, docs: [] });
  const [pickerPom, setPickerPom] = useState<PickerPomState>(EMPTY_POM);

  /* ----------------------------- refs ----------------------------- */
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeRunRef = useRef<{ projectId: string; messageId: string } | null>(null);
  const prevProjectRef = useRef(activeProjectId);
  const configStateRef = useRef<AiConfigState | null>(null);
  const modeRef = useRef<AiChatMode>('agent');
  const scopeModeRef = useRef<ChatScopeMode>(scopeModeState);
  const selectionRef = useRef<SelectionContext | null>(null);
  const diagnosticRef = useRef<DiagnosticInfo | null>(null);
  const literatureIdsRef = useRef<string[]>([]);

  configStateRef.current = configState;
  scopeModeRef.current = scopeModeState;
  modeRef.current = chatModeState;
  selectionRef.current = selectionState;
  diagnosticRef.current = diagnosticState;
  literatureIdsRef.current = eventLiteratureIds;

  const { activeConfig, demoMode, status: modelStatus } = useMemo(() => activeModelInfo(configState), [configState]);
  const realMode = !demoMode;
  const hasSelection = Boolean(selectionState && selectionState.text.trim());
  const showModelBar = Boolean(configState && (configState.configs.length > 0 || realMode));

  /* ----------------------------- state setters with refs ----------------------------- */
  const updateScopeMode = useCallback((mode: ChatScopeMode) => {
    scopeModeRef.current = mode;
    setScopeModeState(mode);
    try {
      useAppStore.getState().updateSettings({ ai: { sendScope: mode } });
    } catch {
      /* ignore */
    }
  }, []);
  const updateMode = useCallback((mode: AiChatMode) => {
    modeRef.current = mode;
    setChatModeState(mode);
  }, []);
  const updateSelection = useCallback((selection: SelectionContext | null) => {
    selectionRef.current = selection;
    setSelectionState(selection);
  }, []);
  const updateDiagnostic = useCallback((diagnostic: DiagnosticInfo | null) => {
    diagnosticRef.current = diagnostic;
    setDiagnosticState(diagnostic);
  }, []);
  const updateLiteratureIds = useCallback((ids: string[]) => {
    literatureIdsRef.current = ids;
    setEventLiteratureIds(ids);
  }, []);

  /* ----------------------------- config loading ----------------------------- */
  const refreshConfig = useCallback(async () => {
    try {
      const state = await getAiConfig();
      configStateRef.current = state;
      setConfigState(state);
    } catch {
      configStateRef.current = null;
      setConfigState(null);
    }
  }, []);

  useEffect(() => {
    void refreshConfig();
  }, [refreshConfig, activeModule]);

  useEffect(() => {
    const onChanged = () => {
      void refreshConfig();
    };
    window.addEventListener('eastex:ai-config-changed', onChanged);
    window.addEventListener('focus', onChanged);
    return () => {
      window.removeEventListener('eastex:ai-config-changed', onChanged);
      window.removeEventListener('focus', onChanged);
    };
  }, [refreshConfig]);

  /* ----------------------------- toasts & copy ----------------------------- */
  const showToast = useCallback((kind: 'success' | 'info' | 'warning' | 'error', title: string, description?: string) => {
    useToastStore.getState().push({ kind, title, description });
  }, []);

  const copyText = useCallback(
    async (text: string, title?: string) => {
      try {
        await navigator.clipboard.writeText(text);
        showToast('success', title ?? t('ai.copiedTitle'));
      } catch {
        try {
          const area = document.createElement('textarea');
          area.value = text;
          area.style.position = 'fixed';
          area.style.opacity = '0';
          document.body.appendChild(area);
          area.select();
          document.execCommand('copy');
          document.body.removeChild(area);
          showToast('success', title ?? t('ai.copiedTitle'));
        } catch {
          showToast('error', t('ai.copyFailed'));
        }
      }
    },
    [showToast, t],
  );

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    window.setTimeout(() => {
      const el = scrollRef.current;
      if (el) el.scrollTo({ top: el.scrollHeight, behavior });
    }, 40);
  }, []);

  /* ----------------------------- citation open ----------------------------- */
  const openCitation = useCallback((citation: AiCitation) => {
    const projectId = useAppStore.getState().activeProjectId;
    const projectState = useProjectStore.getState();
    const docs = projectState.documents.filter((d) => d.projectId === projectId);
    const main = findMainDocument(projectId, docs);
    switch (citation.kind) {
      case 'file': {
        const doc = docs.find((d) => d.id === citation.id || d.path === citation.id || (citation.file && d.path === citation.file));
        if (doc) openDocumentTab(projectId, doc.id);
        break;
      }
      case 'paragraph':
      case 'section': {
        const doc = citation.file ? docs.find((d) => d.path === citation.file) : undefined;
        const target = doc ?? main;
        if (target) openDocumentTab(projectId, target.id);
        break;
      }
      case 'table': {
        const table = projectState.tables.find((tb) => tb.projectId === projectId && tb.id === citation.id);
        if (table) openTableTab(projectId, table.id);
        else if (main) openDocumentTab(projectId, main.id);
        break;
      }
      case 'experiment':
        navigateTo('experiment');
        break;
      case 'literature': {
        navigateTo('literature');
        const litId = citation.literatureId ?? (citation.id.startsWith('doc-') ? citation.id.split(':')[0] : undefined);
        dispatchLiteratureOpen({
          ...(litId ? { literatureId: litId } : {}),
          ...(citation.page !== undefined ? { page: citation.page } : {}),
          referenceId: citation.id,
          id: citation.id,
          ...(citation.snippet ? { query: citation.snippet } : {}),
        });
        break;
      }
      case 'reference':
        navigateTo('literature');
        dispatchLiteratureEvent({ tab: 'library', id: citation.id });
        break;
      case 'term':
        navigateTo('literature');
        dispatchLiteratureEvent({ tab: 'terms' });
        break;
      case 'venue':
        navigateTo('venue');
        break;
      case 'figure': {
        const fig = projectState.figures.find((f) => f.projectId === projectId && f.id === citation.id);
        if (fig) openLayoutTab(projectId);
        else if (main) openDocumentTab(projectId, main.id);
        break;
      }
      case 'diagnostic': {
        navigateTo('editor');
        if (citation.file) {
          const doc = docs.find((d) => d.path === citation.file);
          if (doc) openDocumentTab(projectId, doc.id);
        }
        break;
      }
      default:
        break;
    }
  }, []);

  const navigateFromAction = useCallback(
    (action: AiAction) => {
      const projectId = useAppStore.getState().activeProjectId;
      if (action.kind === 'copy') {
        void copyText(action.payload ?? '');
        return;
      }
      if (action.kind === 'insert-latex' && action.payload) {
        navigateTo('editor');
        return;
      }
      const module = action.module;
      if (!module) return;
      if (module === 'editor') {
        if (action.tabKind === 'table') {
          const tableId = action.targetId ?? useProjectStore.getState().tables.find((tb) => tb.projectId === projectId)?.id;
          if (tableId) openTableTab(projectId, tableId);
          else navigateTo('editor');
          return;
        }
        if (action.tabKind === 'layout') {
          openLayoutTab(projectId);
          return;
        }
        if (action.tabKind === 'file' && action.targetId) {
          openDocumentTab(projectId, action.targetId);
          return;
        }
        ensureProjectEditorTabs(projectId);
        const docs = useProjectStore.getState().documents.filter((d) => d.projectId === projectId);
        const main = findMainDocument(projectId, docs);
        if (main) openDocumentTab(projectId, main.id);
        else navigateTo('editor');
        return;
      }
      if (module === 'literature') {
        navigateTo('literature');
        const tab = action.id === 'open-terms' || action.id === 'open-term-bank' ? 'terms' : 'library';
        dispatchLiteratureEvent({ tab });
        return;
      }
      navigateTo(module);
    },
    [copyText],
  );

  /* ----------------------------- insert answer ----------------------------- */
  const handleInsert = useCallback(
    (message: AiUiMessage) => {
      const projectId = useAppStore.getState().activeProjectId;
      const docs = useProjectStore.getState().documents.filter((d) => d.projectId === projectId);
      const target = findMainDocument(projectId, docs);
      if (!target) {
        showToast('warning', t('ai.insert.noTarget'));
        return;
      }
      const prepared = prepareInsertText(message.content ?? '');
      if (!prepared.text.trim()) {
        showToast('warning', t('ai.insert.empty'));
        return;
      }
      ensureProjectEditorTabs(projectId);
      openDocumentTab(projectId, target.id);
      insertLatexAtCursor(projectId, target.id, prepared.text);
      showToast(
        'info',
        prepared.kind === 'code' ? t('ai.insert.requestedCode') : t('ai.insert.requested'),
        t('ai.insert.requestedDesc', { file: target.path }),
      );
    },
    [showToast, t],
  );

  /* ----------------------------- send (demo or streaming) ----------------------------- */
  const sendRef = useRef<(rawText: string, options?: SendOptions) => Promise<void>>(async () => {});

  const send = useCallback(
    async (rawText: string, options: SendOptions = {}) => {
      const text = rawText.trim();
      const storeBefore = useAiStore.getState();
      if (!text || storeBefore.pending) return;
      const projectId = options.projectId ?? useAppStore.getState().activeProjectId;
      const currentLocale: 'zh' | 'en' = useAppStore.getState().settings.locale === 'en' ? 'en' : 'zh';
      const configNow = configStateRef.current;
      const info = activeModelInfo(configNow);
      const useReal = !info.demoMode && Boolean(info.activeConfig);

      const runMode: AiChatMode = options.mode ?? modeRef.current;
      const runSelection = options.selection !== undefined ? options.selection : selectionRef.current;
      const runDiagnostic = options.diagnostic !== undefined ? options.diagnostic : diagnosticRef.current;
      const runScopeMode = options.scopeMode ?? scopeModeRef.current;
      const runLiteratureIds = options.literatureIds ?? literatureIdsRef.current;
      const attached = [...(useAiStore.getState().citationsByProject[projectId] ?? [])];

      /* History: exclude the current turn; for retries exclude the failed answer and its user message. */
      const bucketBefore = useAiStore.getState().messagesByProject[projectId] ?? [];
      let history: AiChatHistoryItem[];
      if (options.retryMessageId) {
        const targetIndex = bucketBefore.findIndex((message) => message.id === options.retryMessageId);
        const beforeTarget = targetIndex >= 0 ? bucketBefore.slice(0, targetIndex) : bucketBefore;
        let lastUserIndex = -1;
        for (let i = beforeTarget.length - 1; i >= 0; i -= 1) {
          if (beforeTarget[i].role === 'user') {
            lastUserIndex = i;
            break;
          }
        }
        history = buildChatHistory(beforeTarget.slice(0, lastUserIndex >= 0 ? lastUserIndex : beforeTarget.length), 10);
      } else {
        history = buildChatHistory(bucketBefore, 10);
      }

      const now = new Date().toISOString();
      const pendingId = uid('msg');
      if (options.retryMessageId) {
        removeMessage(projectId, options.retryMessageId);
      } else {
        const display = options.display ?? text;
        const userMessage: AiUiMessage = {
          id: uid('msg'),
          role: 'user',
          content: display.trim(),
          createdAt: now,
          citations: attached.length ? attached : undefined,
          projectId,
          ...(display.trim() !== text ? { retryText: text } : {}),
        };
        addMessage(projectId, userMessage);
      }

      const activeProvider = info.activeConfig?.provider;
      const activeModel = info.activeConfig?.model;
      const pendingMessage: AiUiMessage = {
        id: pendingId,
        role: 'assistant',
        content: '',
        createdAt: now,
        pending: true,
        streaming: useReal,
        projectId,
        model:
          useReal && activeProvider && activeModel
            ? { provider: activeProvider, model: activeModel, isTest: activeProvider === 'eastex-test', simulated: activeProvider === 'eastex-test' }
            : undefined,
        toolSteps: [],
        citations: [],
        plans: [],
        notices: [],
      };
      addMessage(projectId, pendingMessage);
      useAiStore.getState().setPending(true, projectId);
      setInput('');
      setSlashIndex(0);
      if (!options.retryMessageId) clearCitations(projectId);

      try {
        if (!useReal) {
          /* ---------------- V0.1–V0.3 demo path (unchanged behavior) ---------------- */
          const response = await mockAiService.chat({
            message: text,
            projectId,
            citations: attached,
            history: useAiStore.getState().messagesByProject[projectId]?.slice(-8) ?? [],
            quickActionId: options.quickActionId,
            locale: currentLocale,
          });
          updateMessage(projectId, pendingId, {
            content: response.content,
            citations: response.citations,
            actions: response.actions,
            pending: false,
            streaming: false,
            model: undefined,
          });
          return;
        }

        /* ---------------- V0.4 real/test model streaming path ---------------- */
        const docs = useProjectStore.getState().documents.filter((doc) => doc.projectId === projectId);
        const projectStore = useProjectStore.getState();
        const mainNow = findMainDocument(projectId, docs);
        const snapshot = snapshotForProject(projectId);
        const picks: AiPick[] = buildPicks(attached, docs);
        const litIds = citedLiteratureIds(attached, runLiteratureIds);
        const apiMode: AiChatMode =
          runMode === 'compile-assist' ? 'compile-assist' : runMode === 'literature-qa' ? 'literature-qa' : runMode === 'chat' ? 'chat' : 'agent';

        let scope: Partial<ResearchContextScope>;
        if (apiMode === 'literature-qa') {
          scope = buildLiteratureQaScope(litIds.length ? litIds : runLiteratureIds);
        } else {
          const effective = effectiveScopeMode(runScopeMode, runSelection);
          scope = buildScopeForMode(effective, {
            mainFilePath: mainNow?.path ?? projectStore.projects.find((p) => p.id === projectId)?.mainFile ?? null,
            diagnostic: Boolean(runDiagnostic),
          });
          if (litIds.length) {
            scope = { ...scope, includeLiterature: true, literatureIds: litIds };
          }
        }

        const request: AiChatApiRequest = {
          projectId,
          message: text,
          history,
          scope,
          ...(runSelection ? { selection: runSelection } : {}),
          ...(snapshot ? { snapshot } : {}),
          ...(picks.length ? { picks } : {}),
          ...(info.activeConfig ? { configId: info.activeConfig.id } : {}),
          locale: currentLocale,
          mode: apiMode,
          allowTools: apiMode !== 'chat',
          ...(litIds.length ? { literatureIds: litIds } : {}),
          ...(runDiagnostic ? { diagnostic: runDiagnostic } : {}),
        };

        const controller = new AbortController();
        abortRef.current = controller;
        activeRunRef.current = { projectId, messageId: pendingId };

        let streamedCitations: AiCitation[] = [];
        let streamedPlans: AiEditPlan[] = [];
        let streamedNotices: AiUiNotice[] = [];
        let terminalError = false;
        const fallbackModel = pendingMessage.model;

        await runAiChat(request, {
          signal: controller.signal,
          onEvent: (event) => {
            switch (event.type) {
              case 'start':
                updateMessage(projectId, pendingId, { model: event.model ?? fallbackModel, streaming: true, pending: true });
                break;
              case 'context': {
                const meta: AiUiContextMeta = {
                  scopeLabel: event.scopeLabel,
                  privacyNote: event.privacyNote,
                  budget: event.bundle.budget,
                  generatedAt: event.bundle.generatedAt,
                };
                updateMessage(projectId, pendingId, {
                  contextSources: event.bundle.sources,
                  contextMeta: meta,
                  streaming: true,
                });
                break;
              }
              case 'notice':
                streamedNotices = [...streamedNotices, { level: event.level, message: event.message }];
                updateMessage(projectId, pendingId, { notices: streamedNotices, streaming: true });
                break;
              case 'tool-call': {
                const title = toolStepDisplayTitle(event.call.name, event.call.title, event.call.titleZh, currentLocale);
                updateMessage(projectId, pendingId, (message) => {
                  const steps = (message.toolSteps ?? []).filter((step) => step.id !== event.call.id);
                  return {
                    toolSteps: [
                      ...steps,
                      {
                        id: event.call.id,
                        name: event.call.name,
                        title,
                        permission: event.call.permission,
                        status: 'running' as const,
                        argsPreview: event.call.argsPreview,
                      },
                    ],
                    streaming: true,
                  };
                });
                break;
              }
              case 'tool-result':
                updateMessage(projectId, pendingId, (message) => {
                  const steps = message.toolSteps ?? [];
                  const exists = steps.some((step) => step.id === event.call.id);
                  const nextStatus = event.call.ok ? ('done' as const) : ('error' as const);
                  const next = exists
                    ? steps.map((step) =>
                        step.id === event.call.id
                          ? { ...step, status: nextStatus, summary: event.call.summary, ...(event.call.error ? { error: event.call.error } : {}) }
                          : step,
                      )
                    : [
                        ...steps,
                        {
                          id: event.call.id,
                          name: event.call.name,
                          title: event.call.name,
                          status: nextStatus,
                          summary: event.call.summary,
                          ...(event.call.error ? { error: event.call.error } : {}),
                        },
                      ];
                  return { toolSteps: next, streaming: true };
                });
                break;
              case 'plan':
                streamedPlans = replacePlanInList(streamedPlans, event.plan);
                updateMessage(projectId, pendingId, { plans: streamedPlans, streaming: true });
                break;
              case 'delta':
                updateMessage(projectId, pendingId, (message) => ({ content: (message.content ?? '') + event.text, streaming: true }));
                break;
              case 'citation': {
                const mapped = mapSourceCitation(event.citation);
                streamedCitations = dedupeCitations([...streamedCitations, mapped]);
                updateMessage(projectId, pendingId, { citations: streamedCitations, streaming: true });
                break;
              }
              case 'usage':
                updateMessage(projectId, pendingId, { usage: event.usage, streaming: true });
                break;
              case 'done': {
                const finalCitations = event.citations && event.citations.length ? mapSourceCitations(event.citations) : streamedCitations;
                const finalPlans = event.plans && event.plans.length ? event.plans.reduce((acc, plan) => replacePlanInList(acc, plan), streamedPlans) : streamedPlans;
                updateMessage(projectId, pendingId, (message) => ({
                  content: event.content || message.content || '',
                  citations: finalCitations,
                  plans: finalPlans.length ? finalPlans : undefined,
                  usage: event.usage ?? message.usage,
                  model: event.model ?? message.model ?? fallbackModel,
                  pending: false,
                  streaming: false,
                  error: false,
                }));
                break;
              }
              case 'error': {
                terminalError = true;
                updateMessage(projectId, pendingId, (message) => ({
                  pending: false,
                  streaming: false,
                  error: true,
                  errorInfo: event.error as AiErrorInfo,
                  retryText: text,
                  content: message.content || '',
                }));
                break;
              }
              default:
                break;
            }
          },
        });

        if (terminalError) {
          const lastState = useAiStore.getState().messagesByProject[projectId]?.find((message) => message.id === pendingId);
          const code = String(lastState?.errorInfo?.code ?? '');
          if (code === 'not-configured' || code === 'ai-not-configured') void refreshConfig();
        }
      } catch (error) {
        const aborted = Boolean(abortRef.current?.signal.aborted) || (error as { name?: string })?.name === 'AbortError';
        if (aborted) {
          updateMessage(projectId, pendingId, (message) => ({
            pending: false,
            streaming: false,
            stopped: true,
            error: false,
            retryText: text,
            model: message.model ?? pendingMessage.model,
            notices: [...(message.notices ?? []), { level: 'info', message: t('ai.stoppedNotice') }],
          }));
        } else {
          const classified = classifyAiError(error);
          const errorInfo: AiErrorInfo = {
            code: (classified.code as AiErrorCode) ?? 'unknown',
            message: classified.message,
            retryable: classified.retryable,
            ...(classified.status !== undefined ? { status: classified.status } : {}),
          };
          updateMessage(projectId, pendingId, (message) => ({
            pending: false,
            streaming: false,
            error: true,
            errorInfo,
            retryText: text,
            model: message.model ?? pendingMessage.model,
            content: message.content || '',
          }));
          if (classified.code === 'ai-not-configured' || classified.code === 'not-configured') void refreshConfig();
        }
      } finally {
        if (activeRunRef.current?.messageId === pendingId) {
          abortRef.current = null;
          activeRunRef.current = null;
        }
        const store = useAiStore.getState();
        if (store.pending && store.pendingProjectId === projectId) store.setPending(false);
        scrollToBottom('smooth');
      }
    },
    [addMessage, clearCitations, refreshConfig, removeMessage, scrollToBottom, t, updateMessage],
  );

  sendRef.current = send;

  /* ----------------------------- retry / stop / clear ----------------------------- */
  const handleRetry = useCallback(
    (messageId?: string) => {
      const projectId = useAppStore.getState().activeProjectId;
      const bucket = useAiStore.getState().messagesByProject[projectId] ?? [];
      if (useAiStore.getState().pending) return;
      let target: AiUiMessage | undefined;
      if (messageId) target = bucket.find((message) => message.id === messageId);
      if (!target) {
        for (let i = bucket.length - 1; i >= 0; i -= 1) {
          if (bucket[i].role === 'assistant') {
            target = bucket[i];
            break;
          }
        }
      }
      if (!target || target.role !== 'assistant') return;
      const index = bucket.findIndex((message) => message.id === target!.id);
      let userMessage: AiUiMessage | undefined;
      for (let i = index - 1; i >= 0; i -= 1) {
        if (bucket[i].role === 'user') {
          userMessage = bucket[i];
          break;
        }
      }
      if (!userMessage) return;
      const retryText = (userMessage.retryText ?? userMessage.content ?? '').trim();
      if (!retryText) return;
      void sendRef.current(retryText, {
        retryMessageId: target.id,
        projectId,
        mode: modeRef.current,
        selection: selectionRef.current,
        diagnostic: diagnosticRef.current,
        scopeMode: scopeModeRef.current,
        literatureIds: literatureIdsRef.current,
      });
    },
    [],
  );

  const handleStop = useCallback(() => {
    if (abortRef.current) abortRef.current.abort();
  }, []);

  const handleClear = useCallback(() => {
    if (!messages.length) return;
    abortRef.current?.abort();
    const projectId = useAppStore.getState().activeProjectId;
    useAiStore.getState().clearMessages(projectId);
    useAiStore.getState().clearCitations(projectId);
    showToast('info', t('ai.clearSuccess'));
  }, [messages.length, showToast, t]);

  const handleConfirmClearAll = useCallback(() => {
    abortRef.current?.abort();
    useAiStore.getState().reset();
    setClearAllOpen(false);
    showToast('info', t('ai.clearAllDone'));
  }, [showToast, t]);

  /* ----------------------------- project switch ----------------------------- */
  useEffect(() => {
    if (prevProjectRef.current === activeProjectId) return;
    prevProjectRef.current = activeProjectId;
    abortRef.current?.abort();
    abortRef.current = null;
    useAiStore.getState().setPending(false);
    setInput('');
    setPickerOpen(false);
    setClearAllOpen(false);
    updateSelection(null);
    updateDiagnostic(null);
    updateLiteratureIds([]);
    updateMode('agent');
  }, [activeProjectId, updateDiagnostic, updateLiteratureIds, updateMode, updateSelection]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  /* ----------------------------- picker data (real/test mode) ----------------------------- */
  useEffect(() => {
    if (!pickerOpen || demoMode) return;
    let cancelled = false;
    setPickerLiterature((prev) => ({ ...prev, loading: true, error: null }));
    void Promise.resolve()
      .then(async () => {
        const { listLiterature } = await import('@/services/aiClient');
        const result = await listLiterature(activeProjectId);
        if (cancelled) return;
        const docs = (result.documents ?? []).map((doc) => ({
          id: doc.id,
          title: doc.title,
          detail: [doc.authors?.slice(0, 2).join(', '), doc.year ? String(doc.year) : '', doc.pageCount + ' ' + t('ai.picker.pages')].filter(Boolean).join(' · '),
        }));
        setPickerLiterature({ loading: false, error: null, docs });
      })
      .catch((error) => {
        if (cancelled) return;
        setPickerLiterature({ loading: false, error: classifyUiError(error).message, docs: [] });
      });

    setPickerPom((prev) => ({ ...prev, loading: true, error: null }));
    void (async () => {
      try {
        const docs = useProjectStore.getState().documents.filter((doc) => doc.projectId === activeProjectId);
        const projectNow = useProjectStore.getState().projects.find((p) => p.id === activeProjectId);
        const main = findMainDocument(activeProjectId, docs);
        const mod = await import('@shared/paperObjects');
        const model = mod.parsePaperDocument({
          projectId: activeProjectId,
          mainFile: main?.path ?? projectNow?.mainFile ?? 'main.tex',
          fingerprint: 'client-picker',
          files: docs.filter((doc) => doc.kind === 'tex' && !doc.generated).map((doc) => ({ path: doc.path, content: doc.content })),
        });
        if (cancelled) return;
        setPickerPom({
          loading: false,
          error: null,
          sections: model.sections.map((section) => ({
            id: section.id,
            label: section.title || section.id,
            detail: section.file + ' · L' + section.range.startLine + '–' + section.range.endLine,
          })),
          paragraphs: model.paragraphs.map((paragraph) => ({
            id: paragraph.id,
            label: (paragraph.preview || paragraph.id).slice(0, 90),
            detail: paragraph.file + ' · L' + paragraph.startLine + '–' + paragraph.endLine,
          })),
          floats: model.objects.map((object) => ({
            id: object.id,
            type: object.type,
            label: object.label?.name ?? object.envName + ' · ' + object.id,
            detail: (object.caption?.plain || object.file || '').slice(0, 110),
          })),
        });
      } catch (error) {
        if (cancelled) return;
        setPickerPom({ ...EMPTY_POM, error: classifyUiError(error).message });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pickerOpen, demoMode, activeProjectId, t]);

  /* Reset an invalid picker tab when switching to demo mode. */
  useEffect(() => {
    if (demoMode && pickerMode !== 'all' && pickerMode !== 'file' && pickerMode !== 'paragraph') {
      setPickerMode('all');
    }
  }, [demoMode, pickerMode]);

  /* ----------------------------- event handlers (fed by the module bridge) ----------------------------- */
  const handlePromptEvent = useCallback(
    (detail: { prompt?: string; quickActionId?: string }) => {
      if (!detail?.prompt) return;
      useAppStore.getState().toggleAi(true);
      updateMode('agent');
      updateSelection(null);
      updateDiagnostic(null);
      updateLiteratureIds([]);
      window.setTimeout(
        () =>
          void sendRef.current(detail.prompt ?? '', {
            quickActionId: detail.quickActionId,
            mode: 'agent',
            selection: null,
            diagnostic: null,
            literatureIds: [],
          }),
        60,
      );
    },
    [updateDiagnostic, updateLiteratureIds, updateMode, updateSelection],
  );

  const handleCopilotEvent = useCallback(
    (detail: CopilotDetail) => {
      if (!detail || typeof detail !== 'object') return;
      useAppStore.getState().toggleAi(true);
      const hasDiagnostic = Boolean(detail.diagnostic && detail.diagnostic.message);
      const validMode: AiChatMode =
        detail.mode === 'chat' || detail.mode === 'agent' || detail.mode === 'literature-qa' || detail.mode === 'compile-assist'
          ? detail.mode
          : hasDiagnostic
            ? 'compile-assist'
            : 'agent';
      const nextSelection = detail.selection ?? null;
      const nextDiagnostic = hasDiagnostic ? detail.diagnostic ?? null : null;
      const litIds = Array.isArray(detail.literatureIds) ? detail.literatureIds.filter((id): id is string => typeof id === 'string' && id.length > 0) : [];
      const nextScope = normalizeScopeMode(detail.scope?.mode) ?? (nextSelection ? 'selection' : validMode === 'literature-qa' ? 'document' : null);
      updateMode(validMode);
      updateSelection(nextSelection);
      updateDiagnostic(nextDiagnostic);
      updateLiteratureIds(litIds);
      if (nextScope) updateScopeMode(nextScope);
      if (Array.isArray(detail.picks) && detail.picks.length) {
        const projectId = useAppStore.getState().activeProjectId;
        for (const citation of citationsFromEventPicks(detail.picks)) {
          useAiStore.getState().addCitation(projectId, citation);
        }
      }
      const prompt = (detail.prompt ?? detail.display ?? (nextDiagnostic ? buildCompileAssistPrompt(nextDiagnostic, locale === 'zh') : '') ?? '').trim();
      if (prompt) {
        setInput(prompt);
        window.setTimeout(() => inputRef.current?.focus(), 30);
      }
      if (prompt && detail.autoSend !== false) {
        window.setTimeout(
          () =>
            void sendRef.current(prompt, {
              display: detail.display,
              mode: validMode,
              selection: nextSelection,
              diagnostic: nextDiagnostic,
              literatureIds: litIds,
              scopeMode: nextScope ?? scopeModeRef.current,
            }),
          40,
        );
      }
    },
    [locale, updateDiagnostic, updateLiteratureIds, updateMode, updateScopeMode, updateSelection],
  );

  const handleCompileAssistEvent = useCallback(
    (detail: CompileAssistDetail) => {
      if (!detail || typeof detail.message !== 'string' || !detail.message.trim()) return;
      useAppStore.getState().toggleAi(true);
      const diagnostic: DiagnosticInfo = {
        message: detail.message,
        ...(detail.file ? { file: detail.file } : {}),
        ...(detail.line !== undefined ? { line: detail.line } : {}),
        ...(detail.raw ? { raw: detail.raw } : {}),
        ...(detail.severity ? { severity: detail.severity } : {}),
        ...(detail.category ? { category: detail.category } : {}),
      };
      updateMode('compile-assist');
      updateSelection(null);
      updateDiagnostic(diagnostic);
      updateLiteratureIds([]);
      updateScopeMode('project');
      const prompt = (detail.prompt ?? buildCompileAssistPrompt(detail, locale === 'zh')).trim();
      setInput(prompt);
      if (detail.autoSend !== false) {
        window.setTimeout(
          () =>
            void sendRef.current(prompt, {
              mode: 'compile-assist',
              selection: null,
              diagnostic,
              literatureIds: [],
              scopeMode: 'project',
            }),
          40,
        );
      }
    },
    [locale, updateDiagnostic, updateLiteratureIds, updateMode, updateScopeMode, updateSelection],
  );

  useEffect(() => {
    const bridge = getAiBridge();
    const handler = (bridgeEvent: AiBridgeEvent) => {
      if (bridgeEvent.type === 'prompt') handlePromptEvent(bridgeEvent.detail);
      else if (bridgeEvent.type === 'copilot') handleCopilotEvent(bridgeEvent.detail);
      else handleCompileAssistEvent(bridgeEvent.detail);
    };
    bridge.handler = handler;
    const drain = () => {
      const current = getAiBridge();
      if (!current.pending.length) return;
      const queued = current.pending;
      current.pending = [];
      for (const bridgeEvent of queued) {
        if (current.handler) current.handler(bridgeEvent);
        else current.pending = [...current.pending, bridgeEvent].slice(-6);
      }
    };
    // Keep queued events in the bridge until the timer fires: StrictMode's
    // mount → cleanup → mount cycle cancels the first timer, and the second
    // mount's timer then delivers the queued events exactly once.
    let timer = 0;
    if (bridge.pending.length) timer = window.setTimeout(drain, 80);
    return () => {
      if (timer) window.clearTimeout(timer);
      const current = getAiBridge();
      if (current.handler === handler) current.handler = null;
    };
  }, [handleCompileAssistEvent, handleCopilotEvent, handlePromptEvent]);

  /* ----------------------------- scroll on new content ----------------------------- */
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: pending ? 'auto' : 'smooth' });
  }, [messages, pending]);

  /* ----------------------------- derived data ----------------------------- */
  const quickActions = useMemo(() => QUICK_ACTIONS.map((qa) => ({ ...qa, label: t(qa.labelKey), prompt: t(qa.promptKey) })), [t]);
  const slashQuery = input.startsWith('/') ? input.slice(1).trim().toLowerCase() : '';
  const slashOpen = input.startsWith('/');
  const slashItems = slashOpen
    ? quickActions.filter((qa) => !slashQuery || qa.label.toLowerCase().includes(slashQuery) || qa.id.toLowerCase().includes(slashQuery))
    : [];

  const pickerTabs = useMemo<Array<{ mode: PickerMode; label: string }>>(() => {
    const tabs: Array<{ mode: PickerMode; label: string }> = [
      { mode: 'all', label: t('common.all') },
      { mode: 'file', label: t('ai.citeFile') },
      { mode: 'paragraph', label: t('ai.citeParagraph') },
    ];
    if (!demoMode) {
      tabs.push({ mode: 'literature', label: t('ai.picker.tabLiterature') });
      tabs.push({ mode: 'section', label: t('ai.picker.tabSections') });
      tabs.push({ mode: 'float', label: t('ai.picker.tabFloats') });
    }
    return tabs;
  }, [demoMode, t]);

  const pickerItems = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    const filter = (list: AiCitation[]) =>
      list.filter((c) => !q || c.label.toLowerCase().includes(q) || (c.detail ?? '').toLowerCase().includes(q));
    const items: Array<{ group: string; citations: AiCitation[] }> = [];
    const docs = projectDocs.map<AiCitation>((doc) => ({ kind: 'file', id: doc.id, label: doc.name, detail: doc.path }));
    const refs = projectRefs.map<AiCitation>((ref) => ({ kind: 'reference', id: ref.id, label: ref.title, detail: ref.venueShort + ' ' + ref.year }));
    const tables = projectTables.map<AiCitation>((table, i) => ({
      kind: 'table',
      id: table.id,
      label: 'Table ' + (i + 1) + ' · ' + table.label.replace(/^tab:/, ''),
      detail: table.caption,
    }));
    const figures = projectFigures.map<AiCitation>((fig, i) => ({
      kind: 'figure',
      id: fig.id,
      label: 'Fig. ' + (i + 1) + ' · ' + fig.name,
      detail: fig.label,
    }));
    const exps = projectExps.map<AiCitation>((exp) => ({ kind: 'experiment', id: exp.id, label: exp.name, detail: exp.runId + ' · ' + exp.status }));

    if (!demoMode) {
      const include = (mode: PickerMode) => pickerMode === 'all' || pickerMode === mode;
      const sections = pickerPom.sections.map<AiCitation>((section) => ({ kind: 'section', id: section.id, label: section.label, detail: section.detail, objectId: section.id }));
      const paragraphs = pickerPom.paragraphs.map<AiCitation>((paragraph) => ({ kind: 'paragraph', id: paragraph.id, label: paragraph.label, detail: paragraph.detail, objectId: paragraph.id }));
      const floats = pickerPom.floats.map<AiCitation>((float) => ({
        kind: float.type === 'table' ? 'table' : 'figure',
        id: float.id,
        label: float.label,
        detail: float.detail,
        objectId: float.id,
      }));
      const literature = pickerLiterature.docs.map<AiCitation>((doc) => ({
        kind: 'literature',
        id: doc.id,
        label: doc.title,
        detail: doc.detail,
        literatureId: doc.id,
      }));
      if (include('file')) items.push({ group: t('ai.sectionFiles'), citations: filter(docs) });
      if (include('paragraph')) items.push({ group: t('ai.sectionParagraphs'), citations: filter(paragraphs) });
      if (include('section')) items.push({ group: t('ai.sectionSections'), citations: filter(sections) });
      if (include('literature')) items.push({ group: t('ai.sectionLiterature'), citations: filter(literature) });
      if (include('float')) items.push({ group: t('ai.sectionFloats'), citations: filter(floats) });
      if (pickerMode === 'all') {
        items.push({ group: t('ai.sectionReferences'), citations: filter(refs) });
        items.push({ group: t('ai.sectionTables'), citations: filter([...tables, ...figures]) });
        items.push({ group: t('ai.sectionExperiments'), citations: filter(exps) });
      }
      return items.filter((group) => group.citations.length > 0);
    }

    /* Demo mode: exact V0.1 picker groups. */
    const paragraphs = mainDoc ? extractParagraphs(mainDoc.content) : [];
    const include = (mode: PickerMode, group: string) => mode === 'all' || mode === group;
    if (include(pickerMode, 'file') || pickerMode === 'all') items.push({ group: t('ai.sectionFiles'), citations: filter(docs) });
    if (include(pickerMode, 'paragraph') || pickerMode === 'all') items.push({ group: t('ai.sectionParagraphs'), citations: filter(paragraphs) });
    if (pickerMode === 'all') {
      items.push({ group: t('ai.sectionReferences'), citations: filter(refs) });
      items.push({ group: t('ai.sectionTables'), citations: filter([...tables, ...figures]) });
      items.push({ group: t('ai.sectionExperiments'), citations: filter(exps) });
    }
    return items.filter((group) => group.citations.length > 0);
  }, [demoMode, pickerMode, pickerQuery, projectDocs, projectRefs, projectTables, projectFigures, projectExps, pickerPom, pickerLiterature, mainDoc, t]);

  const visibleMessages = messages.filter((message) => !message.pending || hasRealAssistantContent(message));
  const pendingMessage = messages.find((message) => message.pending);
  const showPendingBubble = pending && (!pendingMessage || !hasRealAssistantContent(pendingMessage));
  const lastAssistantId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === 'assistant') return messages[i].id;
    }
    return null;
  }, [messages]);
  const otherProjectMessageCount = useMemo(
    () =>
      Object.entries(messagesByProject)
        .filter(([projectId, list]) => projectId !== activeProjectId && list.length > 0)
        .reduce((sum, [, list]) => sum + list.length, 0),
    [messagesByProject, activeProjectId],
  );

  const openPicker = (mode: PickerMode) => {
    setPickerMode(mode);
    setPickerQuery('');
    setPickerOpen(true);
  };

  const isCiteSelected = (c: AiCitation) => citations.some((x) => x.kind === c.kind && x.id === c.id);

  const handleQuick = (id: string) => {
    const qa = quickActions.find((item) => item.id === id);
    if (!qa || pending) return;
    if (realMode) {
      updateMode('agent');
      updateDiagnostic(null);
      updateLiteratureIds([]);
      void sendRef.current(qa.prompt, {
        quickActionId: qa.id,
        display: qa.label,
        mode: 'agent',
        diagnostic: null,
        literatureIds: [],
        selection: selectionRef.current,
        scopeMode: scopeModeRef.current,
      });
      return;
    }
    void sendRef.current(qa.prompt, { quickActionId: qa.id, display: qa.label });
  };

  const handleModelChange = async (value: string) => {
    if (!configState || modelSwitching || pending) return;
    setModelSwitching(true);
    try {
      const nextActive = value === '__demo__' ? null : value;
      const configs = configState.configs.map((config) => {
        const base = toModelConfig(config);
        return config.id === nextActive ? { ...base, enabled: true } : base;
      });
      const next = await updateAiConfig({ configs, activeConfigId: nextActive });
      configStateRef.current = next;
      setConfigState(next);
      try {
        window.dispatchEvent(new CustomEvent('eastex:ai-config-changed'));
      } catch {
        /* ignore */
      }
      if (nextActive === null) {
        showToast('info', t('ai.modelBar.switchedDemo'));
      } else {
        const target = next.configs.find((config) => config.id === nextActive);
        showToast('info', t('ai.modelBar.switchedModel', { name: target?.name ?? nextActive }));
      }
    } catch (error) {
      showToast('error', t('ai.modelBar.switchFailed'), classifyAiError(error).message);
    } finally {
      setModelSwitching(false);
    }
  };

  const handleClearMode = () => {
    updateMode('agent');
    updateSelection(null);
    updateDiagnostic(null);
    updateLiteratureIds([]);
    updateScopeMode('project');
  };

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (slashOpen && slashItems.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSlashIndex((i) => (i + 1) % slashItems.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSlashIndex((i) => (i - 1 + slashItems.length) % slashItems.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        const item = slashItems[Math.min(slashIndex, slashItems.length - 1)];
        if (item) handleQuick(item.id);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setInput('');
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void sendRef.current(input);
    }
  };

  const iconButton = (action: AiAction) => {
    let Icon = ArrowUpRight;
    if (action.kind === 'copy') Icon = Copy;
    if (action.kind === 'insert-latex') Icon = Plus;
    return (
      <Button
        key={action.id}
        variant="outline"
        size="xs"
        icon={Icon}
        data-testid={'ai-action-' + action.id}
        onClick={() => navigateFromAction(action)}
      >
        {action.label ?? t('ai.actionDone')}
      </Button>
    );
  };

  const planCallbacks = useMemo(
    () => ({
      onReplacePlan: (messageId: string, nextPlan: AiEditPlan, options?: { previousPlanId?: string; supersededPlanId?: string }) => {
        updateMessage(activeProjectId, messageId, (message) => ({ plans: replacePlanInList(message.plans, nextPlan, options) }));
      },
      onApplied: (messageId: string, nextPlan: AiEditPlan, response: import('@shared/aiContracts').AiPlanApplyResponse) => {
        const current = useAiStore.getState().messagesByProject[activeProjectId]?.find((message) => message.id === messageId);
        const previousPlan = current?.plans?.find((plan) => plan.planId === nextPlan.planId || plan.planId === response.planId);
        updateMessage(activeProjectId, messageId, (message) => ({
          plans: replacePlanInList(message.plans, nextPlan, previousPlan ? { previousPlanId: previousPlan.planId } : {}),
        }));
        showToast('success', t('ai.plan.appliedToast'), response.message || t('ai.plan.appliedToastDesc'));
        void (async () => {
          try {
            await hydrateProjectFiles(activeProjectId);
          } catch {
            /* best-effort: the plan is applied server-side even if hydration fails */
          }
          try {
            await refreshCompileStaleness(activeProjectId);
          } catch {
            /* best-effort */
          }
          dispatchAiApplied({ projectId: activeProjectId, planId: nextPlan.planId, response, plan: nextPlan });
        })();
      },
      onDiscarded: (messageId: string, nextPlan: AiEditPlan) => {
        updateMessage(activeProjectId, messageId, (message) => ({
          plans: replacePlanInList(message.plans, nextPlan, { previousPlanId: nextPlan.planId }),
        }));
      },
      onNotify: (kind: 'success' | 'info' | 'warning' | 'error', title: string, description?: string) => {
        showToast(kind, title, description);
      },
    }),
    [activeProjectId, showToast, t, updateMessage],
  );

  const statusLabel = modelStatus === 'demo' ? t('ai.demoBadge') : t(modelStatusLabelKey(modelStatus));
  const statusVariant: 'warn' | 'violet' | 'info' | 'ok' = modelStatus === 'demo' ? 'warn' : modelStatus === 'test' ? 'violet' : modelStatus === 'local' ? 'info' : 'ok';
  const quickNotice = realMode ? t('ai.modeNotice.' + modelStatus) : t('ai.demoNotice');
  const footerNotice = realMode ? t('ai.modeFooter.' + modelStatus) : t('ai.demoFooter');

  return (
    <aside
      data-testid="ai-panel"
      data-ai-mode={modelStatus}
      aria-label={t('ai.title')}
      style={{ width }}
      className="relative flex h-full min-h-0 shrink-0 flex-col border-l border-line bg-panel"
    >
      <header className="flex h-9 shrink-0 items-center justify-between border-b border-line/80 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-5 w-5 items-center justify-center rounded-[5px] bg-accent-soft text-accent">
            <Sparkles className="h-3 w-3" aria-hidden="true" />
          </span>
          <span className="truncate text-[12px] font-semibold tracking-[-0.01em] text-ink">{t('ai.title')}</span>
          <Badge
            data-testid="ai-model-status"
            data-model-status={modelStatus}
            variant={statusVariant}
            size="xs"
            dot
            title={activeConfig ? activeConfig.name + ' · ' + activeConfig.model : statusLabel}
          >
            {statusLabel}
          </Badge>
        </div>
        <div className="flex items-center gap-0.5">
          {otherProjectMessageCount > 0 ? (
            <IconButton
              label={t('ai.clearAllProjectsTitle')}
              icon={Trash2}
              size="sm"
              onClick={() => setClearAllOpen(true)}
              disabled={pending}
              data-testid="ai-clear-all"
            />
          ) : null}
          <IconButton
            label={t('ai.clearChat')}
            icon={Trash2}
            size="sm"
            onClick={handleClear}
            disabled={!messages.length}
            data-testid="ai-clear"
          />
          <IconButton
            label={t('ai.panelClose')}
            icon={X}
            size="sm"
            onClick={() => toggleAi(false)}
            data-testid="ai-collapse"
          />
        </div>
      </header>

      {showModelBar && configState ? (
        <AiModelBar
          configState={configState}
          activeConfig={activeConfig}
          demoMode={demoMode}
          switching={modelSwitching}
          modelValue={demoMode || !activeConfig ? '__demo__' : activeConfig.id}
          onModelChange={(value) => void handleModelChange(value)}
          scopeMode={scopeModeState}
          onScopeChange={updateScopeMode}
          hasSelection={hasSelection}
          mode={chatModeState}
          onClearMode={handleClearMode}
          hasDiagnostic={Boolean(diagnosticState)}
        />
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto" ref={scrollRef}>
        {/* Project context */}
        {project ? (
          <div className="mx-2.5 mt-2.5 rounded-lg border border-line bg-surface/60 p-2.5" data-testid="ai-context">
            <div className="flex items-center justify-between gap-2">
              <span className="eyebrow flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-ok" aria-hidden="true" />
                {t('ai.contextTitle')}
              </span>
              <span className="truncate text-[9.5px] text-faint">{t('ai.contextSummary')}</span>
            </div>
            <button
              type="button"
              onClick={() => openDocumentTab(project.id, mainDoc?.id ?? '')}
              disabled={!mainDoc}
              className="mt-1.5 flex w-full items-start gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 disabled:cursor-default"
            >
              <span className="mt-0.5 h-2 w-2 shrink-0 rounded-full" style={{ background: project.color }} aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] font-semibold leading-snug text-ink">{project.name}</span>
                <span className="mt-0.5 line-clamp-2 text-[10.5px] leading-snug text-muted">{project.title}</span>
              </span>
            </button>
            <div className="mt-2 flex items-center gap-2">
              <div className="h-1 flex-1 overflow-hidden rounded-full bg-surface-3">
                <div className="h-full rounded-full bg-accent" style={{ width: Math.min(100, project.progress) + '%' }} />
              </div>
              <span className="font-mono text-[9.5px] text-muted">{project.progress}%</span>
              <span className="truncate text-[9.5px] text-faint">{project.targetVenue}</span>
            </div>
          </div>
        ) : null}

        {/* Quick actions */}
        <div className="px-2.5 pb-1 pt-2.5">
          <div className="mb-1.5 flex items-center justify-between px-0.5">
            <span className="eyebrow">{t('ai.quickTitle')}</span>
            {realMode ? (
              <span data-testid="ai-mode-notice" className="text-[9.5px] text-faint" title={quickNotice}>
                {quickNotice}
              </span>
            ) : (
              <span className="text-[9.5px] text-faint">{t('ai.demoNotice')}</span>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5" data-testid="ai-quick-actions">
            {quickActions.map((qa) => {
              const Icon = qa.icon;
              return (
                <button
                  key={qa.id}
                  type="button"
                  data-testid={'ai-quick-' + qa.id}
                  disabled={pending}
                  onClick={() => handleQuick(qa.id)}
                  title={qa.prompt}
                  className="flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-line bg-surface/60 px-2 text-[11px] font-medium text-ink-2 transition-colors hover:border-accent-line hover:bg-accent-soft hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 disabled:opacity-50"
                >
                  <Icon className="h-3 w-3" aria-hidden="true" />
                  {qa.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Conversation */}
        <div className="px-2.5 pb-3" data-testid="ai-messages">
          {messages.length === 0 ? (
            <div className="mt-2 rounded-lg border border-dashed border-line-strong bg-surface/35 p-3.5" data-testid="ai-welcome">
              <div className="flex h-8 w-8 items-center justify-center rounded-md border border-accent-line/50 bg-accent-soft text-accent">
                <Sparkles className="h-4 w-4" aria-hidden="true" />
              </div>
              <h3 className="mt-2.5 text-[13px] font-semibold tracking-[-0.01em] text-ink">{t('ai.welcomeTitle')}</h3>
              <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">{t('ai.welcomeBody')}</p>
              {realMode ? (
                <p className="mt-1.5 text-[10.5px] leading-snug text-faint" data-testid="ai-welcome-mode">
                  {t('ai.welcomeRealHint', { status: statusLabel })}
                </p>
              ) : null}
              <div className="mt-3 flex flex-wrap gap-1.5">
                {WELCOME_SAMPLES.map((id) => {
                  const qa = quickActions.find((x) => x.id === id);
                  if (!qa) return null;
                  const Icon = qa.icon;
                  return (
                    <button
                      key={id}
                      type="button"
                      data-testid={'ai-welcome-sample-' + id}
                      disabled={pending}
                      onClick={() => handleQuick(id)}
                      className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line bg-surface px-2 text-[11px] text-ink-2 transition-colors hover:border-accent-line hover:text-accent disabled:opacity-50"
                    >
                      <Icon className="h-3 w-3" aria-hidden="true" />
                      {qa.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="space-y-3 pt-2">
              {visibleMessages.map((message) => {
                if (message.role === 'user') {
                  return (
                    <div key={message.id} className="flex flex-col items-end gap-1" data-testid="ai-message-user">
                      <div className="max-w-[90%] whitespace-pre-wrap rounded-lg rounded-br-sm border border-accent-line/40 bg-accent-soft px-2.5 py-1.5 text-[12px] leading-relaxed text-ink">
                        {message.content}
                      </div>
                      {message.citations?.length ? (
                        <div className="flex max-w-[92%] flex-wrap justify-end gap-1">
                          {message.citations.map((c) => (
                            <span key={c.kind + c.id} className="inline-flex max-w-[180px] items-center gap-1 rounded-sm border border-line bg-surface/70 px-1.5 py-0.5 text-[9.5px] text-faint">
                              <Quote className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                              <span className="truncate">{c.label}</span>
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                }

                const isRealMessage = Boolean(message.model);
                const badge = isRealMessage ? modeBadgeInfo(message.model?.provider, t) : null;
                const isLastAssistant = message.id === lastAssistantId;
                const richCitations = messageUsesRichCitations(message.citations, isRealMessage);
                const errorInfo = message.errorInfo;
                const usageText = formatUsage(message.usage, t);
                const isError = Boolean(message.error || errorInfo);
                const showStreamingLine = Boolean(message.pending && message.streaming);
                const errorCode = String(errorInfo?.code ?? '');
                const errorHint =
                  errorCode === 'not-configured' || errorCode === 'ai-not-configured'
                    ? t('ai.error.configureHint')
                    : errorCode === 'auth' || errorCode === 'auth-failed'
                      ? t('ai.error.authHint')
                      : errorCode === 'rate-limit'
                        ? t('ai.error.rateLimitHint')
                        : errorCode === 'timeout'
                          ? t('ai.error.timeoutHint')
                          : errorCode === 'network' || errorCode === 'service-unreachable'
                            ? t('ai.error.networkHint')
                            : errorCode === 'context-length'
                              ? t('ai.error.contextLengthHint')
                              : '';

                return (
                  <div key={message.id} className="group" data-testid="ai-message-assistant" data-message-id={message.id} data-streaming={message.pending ? 'true' : 'false'} data-error={isError ? 'true' : 'false'}>
                    <div className="mb-1 flex items-center gap-1.5">
                      <span className="flex h-4 w-4 items-center justify-center rounded-[4px] bg-accent-soft text-accent">
                        <Bot className="h-2.5 w-2.5" aria-hidden="true" />
                      </span>
                      <span className="text-[10px] font-semibold text-ink-2">{t('ai.assistant')}</span>
                      {isRealMessage && badge ? (
                        <>
                          <Badge variant={badge.variant} size="xs" dot>{badge.label}</Badge>
                          {message.model?.model ? (
                            <span className="mono truncate text-[9px] text-faint" title={message.model.model}>
                              {message.model.model}
                            </span>
                          ) : null}
                        </>
                      ) : (
                        <Badge variant="warn" size="xs">{t('ai.demoShort')}</Badge>
                      )}
                      {message.pending ? (
                        <span className="ml-auto flex items-center gap-1 text-[9.5px] text-faint">
                          <LoaderCircle className="h-2.5 w-2.5 animate-spin-slow text-accent" aria-hidden="true" />
                          {t('ai.streamingShort')}
                        </span>
                      ) : null}
                    </div>
                    <div className={cn('rounded-lg rounded-tl-sm border bg-surface/70 px-3 py-2.5', errorInfo ? 'border-danger/35' : 'border-line')}>
                      {message.toolSteps && message.toolSteps.length > 0 ? <AiToolTimeline steps={message.toolSteps} /> : null}

                      {showStreamingLine && !message.content ? (
                        <div data-testid="ai-streaming" className="flex items-center gap-2 text-[11px] text-muted">
                          <LoaderCircle className="h-3 w-3 animate-spin-slow text-accent" aria-hidden="true" />
                          {t('ai.streaming')}
                        </div>
                      ) : null}

                      {message.content ? <RichText content={message.content} /> : null}
                      {message.pending && message.content && message.streaming ? (
                        <span className="ml-0.5 inline-block h-3 w-[2px] animate-pulse-soft bg-accent align-middle" aria-hidden="true" />
                      ) : null}

                      {errorInfo ? (
                        <div
                          data-testid="ai-error"
                          data-error-code={errorInfo.code}
                          role="alert"
                          className={cn('flex items-start gap-2 rounded-md border border-danger/35 bg-danger-soft/50 px-2.5 py-2 text-[11px] leading-snug', message.content ? 'mt-2' : '')}
                        >
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" aria-hidden="true" />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-ink">{t('ai.error.title')}</span>
                              <Badge variant="danger" size="xs">{t(aiErrorKey(errorInfo.code))}</Badge>
                              {errorInfo.code ? <span className="mono text-[9px] text-faint">{errorInfo.code}</span> : null}
                              {errorInfo.retryable ? <Badge variant="neutral" size="xs">{t('ai.error.retryable')}</Badge> : null}
                            </div>
                            <div className="mt-0.5 break-words text-ink-2">{errorInfo.message || t('ai.messageError')}</div>
                            {errorHint ? <div className="mt-0.5 text-[10px] leading-snug text-faint">{errorHint}</div> : null}
                            {isLastAssistant ? (
                              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  data-testid="ai-retry"
                                  onClick={() => handleRetry(message.id)}
                                  disabled={pending}
                                  className="inline-flex h-6 items-center gap-1 rounded-sm border border-line-strong bg-surface px-2 text-[10.5px] font-medium text-ink transition-colors hover:border-accent-line hover:text-accent disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                                >
                                  <RotateCcw className="h-2.5 w-2.5" aria-hidden="true" />
                                  {t('ai.retry')}
                                </button>
                                <span className="text-[9.5px] text-faint">{t('ai.retryHint')}</span>
                              </div>
                            ) : null}
                          </div>
                        </div>
                      ) : null}

                      {message.notices && message.notices.length > 0 ? (
                        <div data-testid="ai-notice" className="mt-2 space-y-1">
                          {message.notices.map((notice, index) => (
                            <div
                              key={index}
                              data-notice-level={notice.level}
                              className={cn(
                                'flex items-start gap-1.5 rounded-md border px-2 py-1.5 text-[10.5px] leading-snug',
                                notice.level === 'error'
                                  ? 'border-danger/25 bg-danger-soft/40 text-ink-2'
                                  : notice.level === 'warn'
                                    ? 'border-warn/25 bg-warn-soft/50 text-ink-2'
                                    : 'border-line bg-surface-2/50 text-muted',
                              )}
                            >
                              {notice.level === 'warn' || notice.level === 'error' ? (
                                <AlertTriangle className={cn('mt-0.5 h-3 w-3 shrink-0', notice.level === 'error' ? 'text-danger' : 'text-warn')} aria-hidden="true" />
                              ) : (
                                <ShieldCheck className="mt-0.5 h-3 w-3 shrink-0 text-info" aria-hidden="true" />
                              )}
                              <span className="min-w-0 break-words">{notice.message}</span>
                            </div>
                          ))}
                        </div>
                      ) : null}

                      {message.plans && message.plans.length > 0
                        ? message.plans.map((plan) => (
                            <AiPlanCard
                              key={plan.planId}
                              plan={plan}
                              projectId={activeProjectId}
                              isLatest={isLastAssistant}
                              onReplacePlan={(nextPlan, options) => planCallbacks.onReplacePlan(message.id, nextPlan, options)}
                              onApplied={(nextPlan, response) => planCallbacks.onApplied(message.id, nextPlan, response)}
                              onDiscarded={(nextPlan) => planCallbacks.onDiscarded(message.id, nextPlan)}
                              onNotify={planCallbacks.onNotify}
                            />
                          ))
                        : null}

                      {message.citations && message.citations.length > 0 ? (
                        <AiCitationList citations={message.citations} rich={richCitations} onOpen={openCitation} />
                      ) : null}

                      {message.contextMeta || (message.contextSources && message.contextSources.length > 0) ? (
                        <AiContextSources sources={message.contextSources ?? []} meta={message.contextMeta} />
                      ) : null}

                      {message.actions?.length ? <div className="mt-2.5 flex flex-wrap gap-1.5">{message.actions.map((action) => iconButton(action))}</div> : null}
                    </div>

                    {isRealMessage ? (
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 px-0.5">
                        {message.content ? (
                          <button
                            type="button"
                            onClick={() => void copyText(message.content, t('ai.copied'))}
                            className="inline-flex items-center gap-1 rounded-sm px-1 py-0.5 text-[10px] text-faint transition-colors hover:text-ink"
                          >
                            <Copy className="h-2.5 w-2.5" aria-hidden="true" />
                            {t('ai.copyAnswer')}
                          </button>
                        ) : null}
                        {isLastAssistant && !errorInfo && message.content ? (
                          <button
                            type="button"
                            data-testid="ai-insert"
                            onClick={() => handleInsert(message)}
                            disabled={pending}
                            title={t('ai.insertHint')}
                            className="inline-flex items-center gap-1 rounded-sm px-1 py-0.5 text-[10px] text-faint transition-colors hover:text-accent disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                          >
                            <Plus className="h-2.5 w-2.5" aria-hidden="true" />
                            {t('ai.insertIntoDoc')}
                          </button>
                        ) : null}
                        {isLastAssistant && !errorInfo ? (
                          <button
                            type="button"
                            data-testid="ai-retry"
                            onClick={() => handleRetry(message.id)}
                            disabled={pending}
                            title={t('ai.retryHint')}
                            className="inline-flex items-center gap-1 rounded-sm px-1 py-0.5 text-[10px] text-faint transition-colors hover:text-ink disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                          >
                            <RotateCcw className="h-2.5 w-2.5" aria-hidden="true" />
                            {t('ai.retry')}
                          </button>
                        ) : null}
                        {usageText ? (
                          <span data-testid="ai-usage" className="text-[9.5px] text-faint" title={t('ai.usage.title')}>
                            {usageText}
                          </span>
                        ) : null}
                        <span className="ml-auto text-[9.5px] text-faint">
                          {new Date(message.createdAt).toLocaleTimeString(locale === 'zh' ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit', hour12: false })}
                        </span>
                      </div>
                    ) : (
                      <div className="mt-1 flex items-center gap-2 px-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                        <button
                          type="button"
                          onClick={() => void copyText(message.content, t('ai.copied'))}
                          className="inline-flex items-center gap-1 rounded-sm px-1 py-0.5 text-[10px] text-faint transition-colors hover:text-ink"
                        >
                          <Copy className="h-2.5 w-2.5" aria-hidden="true" />
                          {t('ai.copyAnswer')}
                        </button>
                        <span className="text-[9.5px] text-faint">{new Date(message.createdAt).toLocaleTimeString(locale === 'zh' ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit', hour12: false })}</span>
                      </div>
                    )}
                  </div>
                );
              })}
              {showPendingBubble ? (
                <div className="flex items-center gap-2 rounded-lg border border-line bg-surface/60 px-3 py-2.5 text-[11.5px] text-muted" data-testid="ai-pending">
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin-slow text-accent" aria-hidden="true" />
                  {realMode ? t('ai.streaming') : t('ai.thinking')}
                  <span className="flex gap-0.5" aria-hidden="true">
                    <span className="h-1 w-1 animate-pulse-soft rounded-full bg-accent" style={{ animationDelay: '0ms' }} />
                    <span className="h-1 w-1 animate-pulse-soft rounded-full bg-accent" style={{ animationDelay: '150ms' }} />
                    <span className="h-1 w-1 animate-pulse-soft rounded-full bg-accent" style={{ animationDelay: '300ms' }} />
                  </span>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {/* Composer */}
      <div className="relative shrink-0 border-t border-line bg-panel p-2.5">
        {citations.length > 0 ? (
          <div className="mb-2 flex flex-wrap items-center gap-1" data-testid="ai-context-chips">
            <span className="mr-0.5 text-[9.5px] font-semibold uppercase tracking-[0.07em] text-faint">{t('ai.context')}</span>
            {citations.map((c) => {
              const Icon = citationIcon(c);
              return (
                <span
                  key={c.kind + c.id}
                  data-testid={'ai-context-chip-' + testIdPart(c.id)}
                  data-kind={c.kind}
                  className="inline-flex max-w-[190px] items-center gap-1 rounded-sm border border-accent-line/50 bg-accent-soft pl-1.5 pr-1 py-0.5 text-[10px] text-accent"
                >
                  <Icon className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{c.label}</span>
                  {c.page !== undefined ? <span className="mono text-[9px] opacity-80">p.{c.page}</span> : null}
                  <button
                    type="button"
                    aria-label={t('ai.contextChipRemove')}
                    onClick={() => removeCitation(activeProjectId, c)}
                    className="flex h-3.5 w-3.5 items-center justify-center rounded-sm hover:bg-accent-line/25"
                  >
                    <X className="h-2.5 w-2.5" aria-hidden="true" />
                  </button>
                </span>
              );
            })}
          </div>
        ) : null}

        {realMode && (selectionState || diagnosticState) ? (
          <div className="mb-2 flex flex-wrap items-center gap-1">
            {selectionState ? (
              <span data-testid="ai-selection-context" className="inline-flex max-w-full items-center gap-1 rounded-sm border border-teal/40 bg-teal-soft/60 pl-1.5 pr-1 py-0.5 text-[10px] text-ink-2">
                <Quote className="h-2.5 w-2.5 shrink-0 text-teal" aria-hidden="true" />
                <span className="truncate">{t('ai.selectionChip', { file: selectionState.file, chars: selectionState.text.length })}</span>
                <button
                  type="button"
                  aria-label={t('ai.contextChipRemove')}
                  onClick={() => updateSelection(null)}
                  className="flex h-3.5 w-3.5 items-center justify-center rounded-sm hover:bg-teal/15"
                >
                  <X className="h-2.5 w-2.5" aria-hidden="true" />
                </button>
              </span>
            ) : null}
            {diagnosticState ? (
              <span data-testid="ai-diagnostic-context" className="inline-flex max-w-full items-center gap-1 rounded-sm border border-warn/40 bg-warn-soft/60 pl-1.5 pr-1 py-0.5 text-[10px] text-ink-2">
                <AlertTriangle className="h-2.5 w-2.5 shrink-0 text-warn" aria-hidden="true" />
                <span className="truncate">{t('ai.diagnosticChip', { message: diagnosticState.message.slice(0, 48) })}</span>
                <button
                  type="button"
                  aria-label={t('ai.contextChipRemove')}
                  onClick={() => {
                    updateDiagnostic(null);
                    if (chatModeState === 'compile-assist') updateMode('agent');
                  }}
                  className="flex h-3.5 w-3.5 items-center justify-center rounded-sm hover:bg-warn/15"
                >
                  <X className="h-2.5 w-2.5" aria-hidden="true" />
                </button>
              </span>
            ) : null}
          </div>
        ) : null}

        {slashOpen && slashItems.length > 0 ? (
          <div
            data-testid="ai-slash-menu"
            className="absolute bottom-[calc(100%-4px)] left-2.5 right-2.5 z-20 max-h-[240px] overflow-y-auto rounded-lg border border-line-strong bg-panel p-1.5 shadow-[var(--shadow-lg)]"
          >
            <div className="flex items-center justify-between px-2 pb-1 pt-0.5">
              <span className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-faint">{t('ai.slashTitle')}</span>
              <span className="text-[9.5px] text-faint">{t('ai.slashHint')}</span>
            </div>
            {slashItems.map((item, index) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={'ai-slash-item-' + item.id}
                  onMouseEnter={() => setSlashIndex(index)}
                  onClick={() => handleQuick(item.id)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11.5px] transition-colors',
                    index === slashIndex ? 'bg-accent-soft text-accent' : 'text-ink-2 hover:bg-surface-2',
                  )}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
                  <span className="truncate text-[10px] text-faint">/{item.id}</span>
                </button>
              );
            })}
          </div>
        ) : null}

        <div className="rounded-lg border border-line-strong bg-surface/80 transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-accent-soft">
          <textarea
            ref={inputRef}
            data-testid="ai-input"
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              setSlashIndex(0);
            }}
            onKeyDown={onInputKeyDown}
            rows={2}
            placeholder={realMode ? t('ai.inputPlaceholderReal') : t('ai.inputPlaceholder')}
            aria-label={t('ai.inputPlaceholder')}
            className="block max-h-[120px] min-h-[52px] w-full resize-none bg-transparent px-2.5 py-2 text-[12px] leading-relaxed text-ink placeholder:text-faint focus:outline-none"
          />
          <div className="flex items-center justify-between gap-1 border-t border-line/60 px-1.5 py-1">
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                data-testid="ai-attach-file"
                title={t('ai.citeFile')}
                onClick={() => openPicker('file')}
                className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-sm px-1.5 text-[10px] text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <Paperclip className="h-3 w-3" aria-hidden="true" />
                {t('ai.citeFile')}
              </button>
              <button
                type="button"
                data-testid="ai-attach-paragraph"
                title={t('ai.citeParagraph')}
                onClick={() => openPicker('paragraph')}
                className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-sm px-1.5 text-[10px] text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <Quote className="h-3 w-3" aria-hidden="true" />
                {t('ai.citeParagraph')}
              </button>
              {realMode ? (
                <button
                  type="button"
                  data-testid="ai-attach-more"
                  title={t('ai.attachMoreHint')}
                  onClick={() => openPicker('all')}
                  className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-sm px-1.5 text-[10px] text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                >
                  <BookMarked className="h-3 w-3" aria-hidden="true" />
                  {t('ai.attachMore')}
                </button>
              ) : null}
              <button
                type="button"
                title={t('ai.slashTitle')}
                onClick={() => {
                  setInput('/');
                  inputRef.current?.focus();
                }}
                className="inline-flex h-6 items-center rounded-sm px-1.5 font-mono text-[10px] text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                /
              </button>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {realMode && pending ? (
                <button
                  type="button"
                  data-testid="ai-stop"
                  onClick={handleStop}
                  aria-label={t('ai.stop')}
                  title={t('ai.stopHint')}
                  className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-danger/40 bg-danger-soft px-2 text-[10.5px] font-semibold text-danger transition-colors hover:border-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/60"
                >
                  <Square className="h-2.5 w-2.5" aria-hidden="true" />
                  {t('ai.stop')}
                </button>
              ) : null}
              <button
                type="button"
                data-testid="ai-send"
                disabled={!input.trim() || pending || slashOpen}
                onClick={() => void sendRef.current(input)}
                aria-label={t('ai.send')}
                title={t('ai.send')}
                className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-accent px-2 text-[10.5px] font-semibold text-accent-ink transition-colors hover:bg-accent-strong disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-surface"
              >
                {pending ? <LoaderCircle className="h-3 w-3 animate-spin-slow" aria-hidden="true" /> : <Send className="h-3 w-3" aria-hidden="true" />}
                {t('ai.send')}
              </button>
            </div>
          </div>
        </div>
        <p className="mt-1.5 flex items-start gap-1.5 px-0.5 text-[9.5px] leading-snug text-faint">
          {realMode ? (
            <>
              <ShieldCheck className="mt-[1px] h-2.5 w-2.5 shrink-0 text-accent" aria-hidden="true" />
              <span data-testid="ai-mode-footer">{footerNotice}</span>
            </>
          ) : (
            <>
              <span className="demo-dot mt-[3px]" aria-hidden="true" />
              {t('ai.demoFooter')}
            </>
          )}
        </p>
      </div>

      {/* Context picker */}
      <Modal
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        title={t('ai.contextPickerTitle')}
        description={t('ai.contextPickerHint')}
        size="lg"
        icon={<Quote className="h-4 w-4" />}
        footer={
          <>
            <span className="mr-auto text-[11px] text-faint">
              {citations.length} {t('ai.citations')}
            </span>
            <Button variant="primary" size="sm" onClick={() => setPickerOpen(false)}>
              {t('common.done')}
            </Button>
          </>
        }
      >
        <div className="space-y-3" data-testid="ai-context-picker">
          <div className="flex flex-wrap gap-1.5">
            {pickerTabs.map((tab) => (
              <button
                key={tab.mode}
                type="button"
                data-testid={'ai-picker-tab-' + tab.mode}
                aria-pressed={pickerMode === tab.mode}
                onClick={() => setPickerMode(tab.mode)}
                className={cn(
                  'h-7 rounded-md border px-2.5 text-[11.5px] font-medium transition-colors',
                  pickerMode === tab.mode ? 'border-accent-line bg-accent-soft text-accent' : 'border-line bg-surface text-muted hover:text-ink',
                )}
              >
                {tab.label}
              </button>
            ))}
            <input
              autoFocus
              value={pickerQuery}
              onChange={(event) => setPickerQuery(event.target.value)}
              placeholder={t('common.search') + '…'}
              className="input-base ml-auto h-7 max-w-[220px] text-[12px]"
              aria-label={t('common.search')}
            />
          </div>

          {!demoMode && (pickerPom.loading || pickerLiterature.loading) ? (
            <div data-testid="ai-context-picker-loading" className="flex items-center gap-1.5 text-[10.5px] text-faint">
              <LoaderCircle className="h-3 w-3 animate-spin-slow text-accent" aria-hidden="true" />
              {t('ai.picker.loading')}
            </div>
          ) : null}
          {!demoMode && (pickerPom.error || pickerLiterature.error) ? (
            <div data-testid="ai-context-picker-error" className="flex items-start gap-1.5 rounded-md border border-warn/25 bg-warn-soft/50 px-2 py-1.5 text-[10.5px] leading-snug text-ink-2">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-warn" aria-hidden="true" />
              <span>
                {t('ai.picker.partialError')}
                {pickerLiterature.error ? ' · ' + t('ai.picker.literatureError') + ': ' + pickerLiterature.error : ''}
                {pickerPom.error ? ' · ' + t('ai.picker.pomError') + ': ' + pickerPom.error : ''}
              </span>
            </div>
          ) : null}

          {pickerItems.length === 0 ? (
            <div className="rounded-md border border-dashed border-line px-4 py-8 text-center text-[12px] text-muted">
              {!demoMode && (pickerPom.loading || pickerLiterature.loading) ? t('ai.picker.loading') : t('ai.contextEmpty')}
            </div>
          ) : (
            <div className="space-y-3">
              {pickerItems.map((group) => (
                <div key={group.group}>
                  <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-faint">{group.group}</div>
                  <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                    {group.citations.map((c) => {
                      const Icon = citationIcon(c);
                      const selected = isCiteSelected(c);
                      return (
                        <button
                          key={c.kind + c.id}
                          type="button"
                          data-testid={'ai-context-option-' + testIdPart(c.id)}
                          data-kind={c.kind}
                          onClick={() => (selected ? removeCitation(activeProjectId, c) : addCitation(activeProjectId, c))}
                          className={cn(
                            'flex items-start gap-2 rounded-md border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                            selected ? 'border-accent-line bg-accent-soft' : 'border-line bg-surface/60 hover:border-line-strong hover:bg-surface-2',
                          )}
                        >
                          <Icon className={cn('mt-0.5 h-3.5 w-3.5 shrink-0', selected ? 'text-accent' : 'text-muted')} aria-hidden="true" />
                          <span className="min-w-0 flex-1">
                            <span className={cn('block truncate text-[12px] font-medium', selected ? 'text-accent' : 'text-ink')}>{c.label}</span>
                            {c.detail ? <span className="mt-0.5 line-clamp-2 block text-[10.5px] leading-snug text-faint">{c.detail}</span> : null}
                          </span>
                          <span className={cn('mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border', selected ? 'border-accent bg-accent text-accent-ink' : 'border-line-strong text-transparent')}>
                            <Check className="h-2.5 w-2.5" aria-hidden="true" />
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>

      {/* Clear-all-projects confirmation */}
      <Modal
        open={clearAllOpen}
        onClose={() => setClearAllOpen(false)}
        title={t('ai.clearAllTitle')}
        description={t('ai.clearAllDesc')}
        size="sm"
        icon={<Trash2 className="h-4 w-4" />}
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setClearAllOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button data-testid="ai-clear-all-confirm" variant="danger" size="sm" icon={Trash2} onClick={handleConfirmClearAll}>
              {t('ai.clearAllConfirm')}
            </Button>
          </>
        }
      >
        <div className="text-[12px] leading-relaxed text-muted">{t('ai.clearAllBody', { count: Object.values(messagesByProject).reduce((sum, list) => sum + list.length, 0) })}</div>
      </Modal>
    </aside>
  );
}
