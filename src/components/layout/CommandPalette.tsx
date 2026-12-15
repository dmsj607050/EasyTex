import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookMarked,
  ClipboardCheck,
  Code2,
  Command,
  FileCode2,
  FilePlus2,
  FlaskConical,
  FolderKanban,
  Image as ImageIcon,
  Keyboard,
  Landmark,
  Languages,
  LayoutDashboard,
  LayoutGrid,
  Library,
  MessageSquare,
  PanelLeft,
  PanelTop,
  Play,
  Save,
  Search,
  Settings,
  Sparkles,
  SquarePen,
  SunMoon,
  Table2,
  Upload,
  type LucideIcon,
} from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useToastStore } from '@/store/useToastStore';
import { useI18n, translate } from '@/i18n';
import { cn } from '@/lib/cn';
import { Kbd } from '@/components/ui';
import { prettyCombo } from '@/lib/shortcuts';
import { navigateTo, openDocumentTab, openLayoutTab, openTableTab, switchProject } from '@/lib/navigation';
import { openFirstSmartTable, saveAllWithToast, triggerEditorAction } from '@/lib/editorActions';
import { ensureProjectEditorTabs, findMainDocument } from '@/lib/sourceInsert';
import { dispatchLiteratureEvent } from '@/lib/eventBridge';
import { moduleHasSidebar } from '@/config/modules';

interface PaletteRow {
  id: string;
  group: 'commands' | 'files' | 'references' | 'projects';
  label: string;
  subtitle?: string;
  icon: LucideIcon;
  shortcut?: string;
  keywords?: string;
  run: () => void;
}

interface CommandDef {
  id: string;
  labelKey: string;
  icon: LucideIcon;
  group: 'navigation' | 'actions';
  shortcut?: string;
  keywords?: string;
  run: () => void;
}

export function CommandPalette() {
  const { t, locale } = useI18n();
  const open = useAppStore((s) => s.paletteOpen);
  const setPaletteOpen = useAppStore((s) => s.setPaletteOpen);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const activeModule = useAppStore((s) => s.activeModule);
  const settings = useAppStore((s) => s.settings);
  const projects = useProjectStore((s) => s.projects);
  const documents = useProjectStore((s) => s.documents);
  const references = useProjectStore((s) => s.references);
  const tables = useProjectStore((s) => s.tables);
  const project = projects.find((p) => p.id === activeProjectId) ?? projects[0];
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => {
    setPaletteOpen(false);
  }, [setPaletteOpen]);

  const dispatchLiteratureTab = (tab: 'library' | 'project-terms') => {
    navigateTo('literature');
    dispatchLiteratureEvent({ tab });
  };

  const dispatchLiteratureAdd = () => {
    navigateTo('literature');
    dispatchLiteratureEvent({ tab: 'library', add: true });
  };

  const runAndClose = (fn: () => void) => {
    close();
    window.setTimeout(fn, 10);
  };

  const commands = useMemo<CommandDef[]>(() => {
    const sc = (key: keyof typeof settings.shortcuts) =>
      settings.shortcutsEnabled ? prettyCombo(settings.shortcuts[key]) : undefined;
    const supportsSidebar = moduleHasSidebar(activeModule);
    return [
      { id: 'nav-dashboard', labelKey: 'palette.openDashboard', icon: LayoutDashboard, group: 'navigation', keywords: 'home dashboard 首页', run: () => navigateTo('dashboard') },
      { id: 'nav-editor', labelKey: 'palette.openEditor', icon: SquarePen, group: 'navigation', keywords: 'editor paper latex 编辑 论文', run: () => navigateTo('editor') },
      { id: 'nav-literature', labelKey: 'palette.openLiterature', icon: Library, group: 'navigation', keywords: 'literature library references 文献', run: () => navigateTo('literature') },
      { id: 'nav-experiment', labelKey: 'palette.openExperiment', icon: FlaskConical, group: 'navigation', keywords: 'experiment 实验', run: () => navigateTo('experiment') },
      { id: 'nav-figure', labelKey: 'palette.openFigure', icon: ImageIcon, group: 'navigation', keywords: 'figure chart 绘图 图表', run: () => navigateTo('figure') },
      { id: 'nav-venue', labelKey: 'palette.openVenue', icon: Landmark, group: 'navigation', keywords: 'venue conference journal ccf 会议 期刊 投稿', run: () => navigateTo('venue') },
      { id: 'nav-review', labelKey: 'palette.openReview', icon: ClipboardCheck, group: 'navigation', keywords: 'review rebuttal 审稿 返修', run: () => navigateTo('review') },
      { id: 'nav-settings', labelKey: 'palette.openSettings', icon: Settings, group: 'navigation', keywords: 'settings preferences 设置', run: () => navigateTo('settings') },
      { id: 'act-theme', labelKey: 'palette.toggleTheme', icon: SunMoon, group: 'actions', shortcut: sc('toggleTheme'), keywords: 'theme dark light 主题 深色 浅色', run: () => useAppStore.getState().toggleTheme() },
      { id: 'act-ai', labelKey: 'palette.toggleAi', icon: Sparkles, group: 'actions', shortcut: sc('toggleAi'), keywords: 'ai assistant panel 助手', run: () => useAppStore.getState().toggleAi() },
      ...(supportsSidebar
        ? [{ id: 'act-sidebar', labelKey: 'palette.toggleSidebar', icon: PanelLeft, group: 'actions' as const, shortcut: sc('toggleSidebar'), keywords: 'sidebar panel 侧栏', run: () => useAppStore.getState().toggleSidebar() }]
        : []),
      { id: 'act-lang', labelKey: 'palette.toggleLanguage', icon: Languages, group: 'actions', keywords: 'language chinese english 语言 中文', run: () => useAppStore.getState().setLocale(useAppStore.getState().settings.locale === 'zh' ? 'en' : 'zh') },
      { id: 'act-new-project', labelKey: 'palette.newProject', icon: FilePlus2, group: 'actions', keywords: 'new project 新建 项目', run: () => useAppStore.getState().setDialog('new-project') },
      { id: 'act-import', labelKey: 'palette.importLatex', icon: Upload, group: 'actions', keywords: 'import latex 导入', run: () => useAppStore.getState().setDialog('import-latex') },
      { id: 'act-templates', labelKey: 'menu.templates', icon: LayoutGrid, group: 'actions', keywords: 'template 模板', run: () => useAppStore.getState().setDialog('templates') },
      { id: 'act-save', labelKey: 'palette.saveAll', icon: Save, group: 'actions', shortcut: sc('save'), keywords: 'save 保存', run: () => saveAllWithToast() },
      { id: 'act-compile', labelKey: 'palette.compile', icon: Play, group: 'actions', shortcut: sc('compile'), keywords: 'compile build latex 编译 构建', run: () => triggerEditorAction('compile') },
      { id: 'act-table', labelKey: 'palette.openTable', icon: Table2, group: 'actions', keywords: 'table smart table 表格', run: () => openFirstSmartTable(activeProjectId) },
      { id: 'act-layout', labelKey: 'palette.openLayout', icon: PanelTop, group: 'actions', keywords: 'layout figure properties 排版 图表', run: () => openLayoutTab(activeProjectId) },
      { id: 'act-terms', labelKey: 'sidebar.openTerms', icon: BookMarked, group: 'actions', keywords: 'term terminology 术语', run: () => dispatchLiteratureTab('project-terms') },
      { id: 'act-add-ref', labelKey: 'menu.newLiterature', icon: FileCode2, group: 'actions', keywords: 'reference add literature 添加文献', run: () => dispatchLiteratureAdd() },
      { id: 'act-shortcuts', labelKey: 'palette.shortcuts', icon: Keyboard, group: 'actions', keywords: 'keyboard shortcuts 快捷键', run: () => useAppStore.getState().setDialog('shortcuts') },
      { id: 'act-about', labelKey: 'palette.about', icon: MessageSquare, group: 'actions', keywords: 'about prototype 关于 原型', run: () => useAppStore.getState().setDialog('about') },
    ];
  }, [settings.shortcuts, settings.shortcutsEnabled, activeProjectId, activeModule]);

  const rows = useMemo<PaletteRow[]>(() => {
    const q = query.trim().toLowerCase();
    const match = (...parts: Array<string | undefined>) => !q || parts.filter(Boolean).join(' ').toLowerCase().includes(q);
    const commandRows: PaletteRow[] = commands
      .filter((cmd) => match(t(cmd.labelKey), cmd.keywords, cmd.id))
      .map((cmd) => ({
        id: 'cmd:' + cmd.id,
        group: 'commands',
        label: t(cmd.labelKey),
        subtitle: cmd.group === 'navigation' ? t('palette.groupNavigation') : t('palette.groupActions'),
        icon: cmd.icon,
        shortcut: cmd.shortcut,
        run: cmd.run,
      }));
    const projectDocs = documents.filter((d) => d.projectId === activeProjectId);
    const fileRows: PaletteRow[] = projectDocs
      .filter((doc) => match(doc.name, doc.path))
      .slice(0, 8)
      .map((doc) => ({
        id: 'file:' + doc.id,
        group: 'files',
        label: doc.name,
        subtitle: doc.path + ' · ' + t('palette.fileHint'),
        icon: FileCode2,
        run: () => openDocumentTab(activeProjectId, doc.id),
      }));
    const projectRefs = references.filter((r) => r.projectId === activeProjectId);
    const refRows: PaletteRow[] = projectRefs
      .filter((ref) => match(ref.title, ref.authors.join(' '), ref.venueShort, ref.key))
      .slice(0, 6)
      .map((ref) => ({
        id: 'ref:' + ref.id,
        group: 'references',
        label: ref.title,
        subtitle: ref.authors.slice(0, 2).join(', ') + ' · ' + ref.venueShort + ' ' + ref.year,
        icon: BookMarked,
        run: () => {
          navigateTo('literature');
          dispatchLiteratureEvent({ tab: 'library', id: ref.id });
        },
      }));
    const projectRows: PaletteRow[] = projects
      .filter((p) => match(p.name, p.title, p.targetVenue))
      .slice(0, 5)
      .map((p) => ({
        id: 'project:' + p.id,
        group: 'projects',
        label: p.name,
        subtitle: p.title + ' · ' + t('palette.projectHint'),
        icon: FolderKanban,
        run: () => {
          switchProject(p.id);
          navigateTo('dashboard');
          useToastStore.getState().push({ kind: 'info', title: translate(useAppStore.getState().settings.locale, 'toast.projectSwitched'), description: p.name });
        },
      }));
    return [...commandRows, ...fileRows, ...refRows, ...projectRows];
  }, [commands, query, t, documents, references, projects, activeProjectId]);

  const grouped = useMemo(() => {
    const groups: Array<{ key: PaletteRow['group']; label: string; rows: PaletteRow[] }> = [];
    const order: PaletteRow['group'][] = ['commands', 'files', 'references', 'projects'];
    for (const key of order) {
      const list = rows.filter((r) => r.group === key);
      if (list.length) {
        groups.push({
          key,
          label:
            key === 'commands'
              ? t('palette.groupCommands')
              : key === 'files'
                ? t('palette.groupFiles')
                : key === 'references'
                  ? t('palette.groupReferences')
                  : t('palette.groupProjects'),
          rows: list,
        });
      }
    }
    return groups;
  }, [rows, t]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelected(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    setSelected(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const active = listRef.current?.querySelector<HTMLElement>('[data-selected="true"]');
    active?.scrollIntoView({ block: 'nearest' });
  }, [selected, open, rows.length]);

  const execute = (row: PaletteRow | undefined) => {
    if (!row) return;
    close();
    window.setTimeout(() => row.run(), 10);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelected((i) => (rows.length ? (i + 1) % rows.length : 0));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelected((i) => (rows.length ? (i - 1 + rows.length) % rows.length : 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      execute(rows[selected]);
    }
  };

  if (!open) return null;

  let runningIndex = -1;

  return createPortal(
    <div
      className="fixed inset-0 z-[110] flex items-start justify-center px-4 pt-[9vh]"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="absolute inset-0 animate-fade-in bg-[var(--overlay)] backdrop-blur-[3px]" aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('palette.searchLabel')}
        data-testid="command-palette"
        className="relative z-10 w-full max-w-[640px] animate-slide-up overflow-hidden rounded-xl border border-line-strong bg-panel shadow-[var(--shadow-lg)]"
        onKeyDown={onKeyDown}
      >
        <div className="flex items-center gap-2.5 border-b border-line px-3.5 py-3">
          <Search className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <input
            ref={inputRef}
            data-testid="palette-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('palette.searchPlaceholder')}
            aria-label={t('palette.searchLabel')}
            className="min-w-0 flex-1 bg-transparent text-[13.5px] text-ink placeholder:text-faint focus:outline-none"
          />
          <Kbd>Esc</Kbd>
        </div>
        <div ref={listRef} className="max-h-[min(430px,60vh)] overflow-y-auto p-1.5" role="listbox" aria-label={t('palette.searchLabel')}>
          {rows.length === 0 ? (
            <div className="px-4 py-10 text-center" data-testid="palette-empty">
              <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-surface text-muted">
                <Search className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="mt-2.5 text-[13px] font-medium text-ink">{t('palette.noResults')}</div>
              <div className="mt-1 text-[11.5px] text-muted">{t('palette.noResultsHint')}</div>
            </div>
          ) : (
            grouped.map((group) => (
              <div key={group.key} className="mb-1 last:mb-0">
                <div className="px-2.5 pb-1 pt-2 text-[9.5px] font-semibold uppercase tracking-[0.09em] text-faint">{group.label}</div>
                {group.rows.map((row) => {
                  runningIndex += 1;
                  const index = runningIndex;
                  const active = index === selected;
                  const Icon = row.icon;
                  return (
                    <button
                      key={row.id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      data-selected={active ? 'true' : undefined}
                      data-testid={'palette-item-' + row.id}
                      onMouseEnter={() => setSelected(index)}
                      onClick={() => execute(row)}
                      className={cn(
                        'flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors focus-visible:outline-none',
                        active ? 'bg-accent-soft' : 'hover:bg-surface-2',
                      )}
                    >
                      <span className={cn('flex h-6 w-6 shrink-0 items-center justify-center rounded-md border', active ? 'border-accent-line/60 bg-accent-soft text-accent' : 'border-line bg-surface text-muted')}>
                        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={cn('block truncate text-[12.5px] font-medium', active ? 'text-accent' : 'text-ink')}>{row.label}</span>
                        {row.subtitle ? <span className="mt-0.5 block truncate text-[10.5px] text-faint">{row.subtitle}</span> : null}
                      </span>
                      {row.shortcut ? <span className="shrink-0 font-mono text-[10px] text-faint">{row.shortcut}</span> : null}
                      {active ? <span className="shrink-0 rounded-sm border border-accent-line/50 bg-panel px-1 py-0.5 text-[9px] text-accent">↵</span> : null}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
        <div className="flex items-center gap-3 border-t border-line bg-panel-2/60 px-3.5 py-2 text-[10px] text-faint">
          <span className="flex items-center gap-1.5"><Kbd>↑</Kbd><Kbd>↓</Kbd>{t('palette.hintNavigate')}</span>
          <span className="flex items-center gap-1.5"><Kbd>↵</Kbd>{t('palette.hintOpen')}</span>
          <span className="flex items-center gap-1.5"><Kbd>Esc</Kbd>{t('palette.hintClose')}</span>
          <span className="ml-auto flex items-center gap-1.5"><Command className="h-3 w-3" aria-hidden="true" />{project ? project.name : t('app.name')}</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
