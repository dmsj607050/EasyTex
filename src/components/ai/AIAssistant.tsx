import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUpRight,
  BookMarked,
  Bot,
  Check,
  ChevronDown,
  ClipboardCheck,
  Copy,
  FileCode2,
  FileText,
  FlaskConical,
  Landmark,
  ListChecks,
  LoaderCircle,
  Paperclip,
  Plus,
  Quote,
  Send,
  Sparkles,
  SquarePen,
  Table2,
  Trash2,
  WandSparkles,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { AiAction, AiCitation, AiMessage, Project } from '@/types';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useAiStore } from '@/store/useAiStore';
import { useToastStore, toast } from '@/store/useToastStore';
import { useI18n } from '@/i18n';
import { mockAiService } from '@/services/ai';
import { cn } from '@/lib/cn';
import { uid } from '@/lib/format';
import { Badge, Button, IconButton, Modal } from '@/components/ui';
import { ensureProjectEditorTabs, findMainDocument } from '@/lib/sourceInsert';
import {
  navigateTo,
  openDocumentTab,
  openLayoutTab,
  openTableTab,
} from '@/lib/navigation';
import { dispatchLiteratureEvent } from '@/lib/eventBridge';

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

/* ----------------------------- inline markdown-lite ----------------------------- */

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

/* ----------------------------- context helpers ----------------------------- */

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
  const project = projects.find((p) => p.id === activeProjectId) ?? projects[0];
  const projectDocs = useMemo(() => documents.filter((d) => d.projectId === activeProjectId), [documents, activeProjectId]);
  const projectRefs = useMemo(() => references.filter((r) => r.projectId === activeProjectId), [references, activeProjectId]);
  const projectTables = useMemo(() => tables.filter((t) => t.projectId === activeProjectId), [tables, activeProjectId]);
  const projectFigures = useMemo(() => figures.filter((f) => f.projectId === activeProjectId), [figures, activeProjectId]);
  const projectExps = useMemo(() => experiments.filter((e) => e.projectId === activeProjectId), [experiments, activeProjectId]);
  const mainDoc = projectDocs.find((d) => d.path === 'main.tex') ?? projectDocs.find((d) => d.kind === 'tex');
  return { activeProjectId, project, projectDocs, projectRefs, projectTables, projectFigures, projectExps, mainDoc };
}

/* ----------------------------- citation icon ----------------------------- */

function citationIcon(citation: AiCitation): LucideIcon {
  switch (citation.kind) {
    case 'file':
      return FileCode2;
    case 'paragraph':
      return Quote;
    case 'reference':
      return BookMarked;
    case 'table':
      return Table2;
    case 'figure':
      return SquarePen;
    case 'experiment':
      return FlaskConical;
    case 'venue':
      return Landmark;
    default:
      return FileText;
  }
}

/* ----------------------------- component ----------------------------- */

export function AIAssistant() {
  const { t, locale } = useI18n();
  const width = useAppStore((s) => s.layout.aiWidth);
  const toggleAi = useAppStore((s) => s.toggleAi);
  const messages = useAiStore((s) => s.messages);
  const citations = useAiStore((s) => s.citations);
  const pending = useAiStore((s) => s.pending);
  const addMessage = useAiStore((s) => s.addMessage);
  const updateMessage = useAiStore((s) => s.updateMessage);
  const clearMessages = useAiStore((s) => s.clearMessages);
  const addCitation = useAiStore((s) => s.addCitation);
  const removeCitation = useAiStore((s) => s.removeCitation);
  const clearCitations = useAiStore((s) => s.clearCitations);
  const setPending = useAiStore((s) => s.setPending);
  const { activeProjectId, project, projectDocs, projectRefs, projectTables, projectFigures, projectExps, mainDoc } = useProjectContext();

  const [input, setInput] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState<'all' | 'file' | 'paragraph'>('all');
  const [pickerQuery, setPickerQuery] = useState('');
  const [slashIndex, setSlashIndex] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const sendRef = useRef<(text: string, quickActionId?: string, display?: string) => void>(() => {});
  const prevProjectRef = useRef(activeProjectId);

  const quickActions = useMemo(
    () => QUICK_ACTIONS.map((qa) => ({ ...qa, label: t(qa.labelKey), prompt: t(qa.promptKey) })),
    [t],
  );

  const slashQuery = input.startsWith('/') ? input.slice(1).trim().toLowerCase() : '';
  const slashOpen = input.startsWith('/');
  const slashItems = slashOpen
    ? quickActions.filter((qa) => !slashQuery || qa.label.toLowerCase().includes(slashQuery) || qa.id.toLowerCase().includes(slashQuery))
    : [];

  const showToast = useCallback((kind: 'success' | 'info' | 'warning' | 'error', title: string, description?: string) => {
    toast({ kind, title, description });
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

  const navigateFromAction = useCallback(
    (action: AiAction) => {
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
          const tableId = action.targetId ?? useProjectStore.getState().tables.find((tb) => tb.projectId === activeProjectId)?.id;
          if (tableId) openTableTab(activeProjectId, tableId);
          else navigateTo('editor');
          return;
        }
        if (action.tabKind === 'layout') {
          openLayoutTab(activeProjectId);
          return;
        }
        if (action.tabKind === 'file' && action.targetId) {
          openDocumentTab(activeProjectId, action.targetId);
          return;
        }
        ensureProjectEditorTabs(activeProjectId);
        const docs = useProjectStore.getState().documents.filter((d) => d.projectId === activeProjectId);
        const main = findMainDocument(activeProjectId, docs);
        if (main) openDocumentTab(activeProjectId, main.id);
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
    [activeProjectId, copyText],
  );

  const openCitation = useCallback(
    (citation: AiCitation) => {
      switch (citation.kind) {
        case 'file':
          openDocumentTab(activeProjectId, citation.id);
          break;
        case 'paragraph':
          if (mainDoc) openDocumentTab(activeProjectId, mainDoc.id);
          break;
        case 'table':
          openTableTab(activeProjectId, citation.id);
          break;
        case 'experiment':
          navigateTo('experiment');
          break;
        case 'reference':
          navigateTo('literature');
          dispatchLiteratureEvent({ tab: 'library', id: citation.id });
          break;
        case 'venue':
          navigateTo('venue');
          break;
        case 'figure':
          openLayoutTab(activeProjectId);
          break;
        default:
          break;
      }
    },
    [activeProjectId, mainDoc],
  );

  const send = useCallback(
    async (rawText: string, quickActionId?: string, display?: string) => {
      const text = rawText.trim();
      if (!text || useAiStore.getState().pending) return;
      const projectId = useAppStore.getState().activeProjectId;
      const currentLocale = useAppStore.getState().settings.locale;
      const attached = [...useAiStore.getState().citations];
      const now = new Date().toISOString();
      const userMessage: AiMessage = {
        id: uid('msg'),
        role: 'user',
        content: (display ?? text).trim(),
        createdAt: now,
        citations: attached.length ? attached : undefined,
      };
      const pendingId = uid('msg');
      addMessage(userMessage);
      addMessage({ id: pendingId, role: 'assistant', content: '', createdAt: now, pending: true });
      setPending(true);
      setInput('');
      setSlashIndex(0);
      clearCitations();
      try {
        const response = await mockAiService.chat({
          message: text,
          projectId,
          citations: attached,
          history: useAiStore.getState().messages.slice(-8),
          quickActionId,
          locale: currentLocale,
        });
        updateMessage(pendingId, {
          content: response.content,
          citations: response.citations,
          actions: response.actions,
          pending: false,
        });
      } catch {
        updateMessage(pendingId, { content: t('ai.messageError'), pending: false, error: true });
        showToast('error', t('ai.messageError'));
      } finally {
        setPending(false);
        window.setTimeout(() => scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' }), 60);
      }
    },
    [addMessage, clearCitations, setPending, showToast, t, updateMessage],
  );

  useEffect(() => {
    sendRef.current = (text, quickActionId, display) => {
      void send(text, quickActionId, display);
    };
  }, [send]);

  // Reset conversation + context on project switch (keep on first mount).
  useEffect(() => {
    if (prevProjectRef.current !== activeProjectId) {
      prevProjectRef.current = activeProjectId;
      clearMessages();
      clearCitations();
      setInput('');
    }
  }, [activeProjectId, clearMessages, clearCitations]);

  // External prompt bridge (Dashboard AI recommendations, etc.)
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ prompt?: string; quickActionId?: string }>).detail;
      if (!detail?.prompt) return;
      useAppStore.getState().toggleAi(true);
      window.setTimeout(() => sendRef.current(detail.prompt ?? '', detail.quickActionId), 60);
    };
    window.addEventListener('eastex:ai-prompt', handler as EventListener);
    return () => window.removeEventListener('eastex:ai-prompt', handler as EventListener);
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages.length]);

  const handleQuick = (id: string) => {
    const qa = quickActions.find((item) => item.id === id);
    if (!qa || pending) return;
    void send(qa.prompt, qa.id, qa.label);
  };

  const handleClear = () => {
    if (!messages.length) return;
    clearMessages();
    clearCitations();
    showToast('info', t('ai.clearSuccess'));
  };

  const pickerItems = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    const items: Array<{ group: string; citations: AiCitation[] }> = [];
    const docs = projectDocs.map<AiCitation>((doc) => ({
      kind: 'file',
      id: doc.id,
      label: doc.name,
      detail: doc.path,
    }));
    const paragraphs = mainDoc ? extractParagraphs(mainDoc.content) : [];
    const refs = projectRefs.map<AiCitation>((ref) => ({
      kind: 'reference',
      id: ref.id,
      label: ref.title,
      detail: ref.venueShort + ' ' + ref.year,
    }));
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
    const exps = projectExps.map<AiCitation>((exp) => ({
      kind: 'experiment',
      id: exp.id,
      label: exp.name,
      detail: exp.runId + ' · ' + exp.status,
    }));
    const include = (mode: typeof pickerMode, group: string) => mode === 'all' || mode === group;
    const filter = (list: AiCitation[]) => list.filter((c) => !q || c.label.toLowerCase().includes(q) || (c.detail ?? '').toLowerCase().includes(q));
    if (include(pickerMode, 'file') || pickerMode === 'all') items.push({ group: t('ai.sectionFiles'), citations: filter(docs) });
    if (include(pickerMode, 'paragraph') || pickerMode === 'all') items.push({ group: t('ai.sectionParagraphs'), citations: filter(paragraphs) });
    if (pickerMode === 'all') {
      items.push({ group: t('ai.sectionReferences'), citations: filter(refs) });
      items.push({ group: t('ai.sectionTables'), citations: filter([...tables, ...figures]) });
      items.push({ group: t('ai.sectionExperiments'), citations: filter(exps) });
    }
    return items.filter((g) => g.citations.length > 0);
  }, [pickerMode, pickerQuery, projectDocs, mainDoc, projectRefs, projectTables, projectFigures, projectExps, t]);

  const openPicker = (mode: 'all' | 'file' | 'paragraph') => {
    setPickerMode(mode);
    setPickerQuery('');
    setPickerOpen(true);
  };

  const isCiteSelected = (c: AiCitation) => citations.some((x) => x.kind === c.kind && x.id === c.id);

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
      void send(input);
    }
  };

  const visibleMessages = messages.filter((m) => !m.pending);
  const pendingMessage = messages.find((m) => m.pending);

  const iconButton = (action: AiAction, message: AiMessage) => {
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

  return (
    <aside
      data-testid="ai-panel"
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
          <Badge variant="warn" size="xs" dot>{t('ai.demoBadge')}</Badge>
        </div>
        <div className="flex items-center gap-0.5">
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
            <span className="text-[9.5px] text-faint">{t('ai.demoNotice')}</span>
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
                      <div className="max-w-[90%] rounded-lg rounded-br-sm border border-accent-line/40 bg-accent-soft px-2.5 py-1.5 text-[12px] leading-relaxed text-ink">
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
                return (
                  <div key={message.id} className="group" data-testid="ai-message-assistant">
                    <div className="mb-1 flex items-center gap-1.5">
                      <span className="flex h-4 w-4 items-center justify-center rounded-[4px] bg-accent-soft text-accent">
                        <Bot className="h-2.5 w-2.5" aria-hidden="true" />
                      </span>
                      <span className="text-[10px] font-semibold text-ink-2">{t('ai.assistant')}</span>
                      <Badge variant="warn" size="xs">{t('ai.demoShort')}</Badge>
                    </div>
                    <div className="rounded-lg rounded-tl-sm border border-line bg-surface/70 px-3 py-2.5">
                      <RichText content={message.content} />
                      {message.citations?.length ? (
                        <div className="mt-2.5 border-t border-line/70 pt-2">
                          <div className="mb-1 text-[9.5px] font-semibold uppercase tracking-[0.08em] text-faint">{t('ai.citations')}</div>
                          <div className="flex flex-wrap gap-1">
                            {message.citations.map((c) => {
                              const Icon = citationIcon(c);
                              return (
                                <button
                                  key={c.kind + c.id}
                                  type="button"
                                  title={c.detail ?? c.label}
                                  onClick={() => openCitation(c)}
                                  className="inline-flex max-w-full items-center gap-1 rounded-sm border border-line bg-panel px-1.5 py-0.5 text-left text-[10px] text-ink-2 transition-colors hover:border-accent-line hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                                >
                                  <Icon className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                                  <span className="truncate">{c.label}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ) : null}
                      {message.actions?.length ? (
                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {message.actions.map((action) => iconButton(action, message))}
                        </div>
                      ) : null}
                    </div>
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
                  </div>
                );
              })}
              {pending || pendingMessage ? (
                <div className="flex items-center gap-2 rounded-lg border border-line bg-surface/60 px-3 py-2.5 text-[11.5px] text-muted" data-testid="ai-pending">
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin-slow text-accent" aria-hidden="true" />
                  {t('ai.thinking')}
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
          <div className="mb-2 flex flex-wrap items-center gap-1">
            <span className="mr-0.5 text-[9.5px] font-semibold uppercase tracking-[0.07em] text-faint">{t('ai.context')}</span>
            {citations.map((c) => {
              const Icon = citationIcon(c);
              return (
                <span
                  key={c.kind + c.id}
                  data-testid={'ai-context-chip-' + c.id}
                  className="inline-flex max-w-[190px] items-center gap-1 rounded-sm border border-accent-line/50 bg-accent-soft pl-1.5 pr-1 py-0.5 text-[10px] text-accent"
                >
                  <Icon className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{c.label}</span>
                  <button
                    type="button"
                    aria-label={t('ai.contextChipRemove')}
                    onClick={() => removeCitation(c)}
                    className="flex h-3.5 w-3.5 items-center justify-center rounded-sm hover:bg-accent-line/25"
                  >
                    <X className="h-2.5 w-2.5" aria-hidden="true" />
                  </button>
                </span>
              );
            })}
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
            placeholder={t('ai.inputPlaceholder')}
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
              <button
                type="button"
                data-testid="ai-send"
                disabled={!input.trim() || pending || slashOpen}
                onClick={() => void send(input)}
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
          <span className="demo-dot mt-[3px]" aria-hidden="true" />
          {t('ai.demoFooter')}
        </p>
      </div>

      <Modal
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        title={t('ai.contextPickerTitle')}
        description={t('ai.contextPickerHint')}
        size="lg"
        icon={<Quote className="h-4 w-4" />}
        footer={
          <>
            <span className="mr-auto text-[11px] text-faint">{citations.length} {t('ai.citations')}</span>
            <Button variant="primary" size="sm" onClick={() => setPickerOpen(false)}>
              {t('common.done')}
            </Button>
          </>
        }
      >
        <div className="space-y-3" data-testid="ai-context-picker">
          <div className="flex gap-1.5">
            {([
              ['all', t('common.all')],
              ['file', t('ai.citeFile')],
              ['paragraph', t('ai.citeParagraph')],
            ] as const).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => setPickerMode(mode)}
                className={cn(
                  'h-7 rounded-md border px-2.5 text-[11.5px] font-medium transition-colors',
                  pickerMode === mode ? 'border-accent-line bg-accent-soft text-accent' : 'border-line bg-surface text-muted hover:text-ink',
                )}
              >
                {label}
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
          {pickerItems.length === 0 ? (
            <div className="rounded-md border border-dashed border-line px-4 py-8 text-center text-[12px] text-muted">{t('ai.contextEmpty')}</div>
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
                          data-testid={'ai-context-option-' + c.id}
                          onClick={() => (selected ? removeCitation(c) : addCitation(c))}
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
    </aside>
  );
}
