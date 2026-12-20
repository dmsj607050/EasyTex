import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookMarked,
  Check,
  ChevronDown,
  ClipboardCheck,
  Code2,
  Columns2,
  Command,
  Eye,
  FileDown,
  FilePlus2,
  HardDriveDownload,
  FlaskConical,
  FolderPlus,
  Image as ImageIcon,
  Info,
  Keyboard,
  KeyRound,
  Landmark,
  Languages,
  LogOut,
  LayoutDashboard,
  LayoutGrid,
  Library,
  Moon,
  PanelLeft,
  PanelTop,
  Play,
  Save,
  Search,
  Settings,
  Sigma,
  Sparkles,
  SquarePen,
  Sun,
  Table2,
  Trash2,
  Upload,
  User,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Logo } from './Logo';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useToastStore } from '@/store/useToastStore';
import { useI18n } from '@/i18n';
import { moduleHasSidebar } from '@/config/modules';
import { prettyCombo } from '@/lib/shortcuts';
import { cn } from '@/lib/cn';
import { Kbd } from '@/components/ui';
import { openDocumentTab, openLayoutTab, openTableTab, navigateTo, switchProject } from '@/lib/navigation';
import {
  closeActiveEditorTab,
  openFirstSmartTable,
  saveAllWithToast,
  setEditorMode,
  triggerEditorAction,
} from '@/lib/editorActions';
import { ensureProjectEditorTabs, findMainDocument } from '@/lib/sourceInsert';
import { dispatchLiteratureEvent } from '@/lib/eventBridge';
import { exportProjectArchive } from '@/lib/projectFiles';
import { cleanProjectCompileCache } from '@/lib/compileController';
import { accountInitials } from '@shared/accountContracts';
import { useAccountStore } from '@/store/useAccountStore';
import { useCollabStore } from '@/store/useCollabStore';
import { ChangePasswordModal } from '@/components/account/ChangePasswordModal';

type MenuId = 'file' | 'edit' | 'view' | 'research' | 'tools' | 'help' | 'project' | 'user';

interface MenuAction {
  type?: 'item';
  id: string;
  label: string;
  icon?: LucideIcon;
  shortcut?: string;
  description?: string;
  onSelect: () => void;
  disabled?: boolean;
  checked?: boolean;
  danger?: boolean;
}
interface MenuDivider {
  type: 'divider';
  id: string;
}
interface MenuLabel {
  type: 'label';
  id: string;
  label: string;
}
type MenuEntry = MenuAction | MenuDivider | MenuLabel;

const DIVIDER = (id: string): MenuDivider => ({ type: 'divider', id });
const LABEL = (id: string, label: string): MenuLabel => ({ type: 'label', id, label });

export function MenuBar() {
  const { t, locale } = useI18n();
  const activeModule = useAppStore((s) => s.activeModule);
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const settings = useAppStore((s) => s.settings);
  const sidebarCollapsed = useAppStore((s) => s.layout.sidebarCollapsed);
  const supportsSidebar = moduleHasSidebar(activeModule);
  const aiOpen = useAppStore((s) => s.layout.aiOpen);
  const editorUi = useAppStore((s) => s.editorUi);
  const projects = useProjectStore((s) => s.projects);
  const docs = useProjectStore((s) => s.documents);
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? projects[0];
  const [openMenu, setOpenMenu] = useState<MenuId | null>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const accountStatus = useAccountStore((s) => s.status);
  const accountLogout = useAccountStore((s) => s.logout);
  const accountProfile = accountStatus?.required && accountStatus.authenticated ? accountStatus.profile ?? null : null;
  const accountInitialsText = accountProfile ? accountInitials(accountProfile) : 'LC';
  const headerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (headerRef.current && !headerRef.current.contains(event.target as Node)) setOpenMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  useEffect(() => {
    setOpenMenu(null);
  }, [activeModule, activeProjectId]);

  const shortcut = (action: keyof typeof settings.shortcuts) =>
    settings.shortcutsEnabled ? prettyCombo(settings.shortcuts[action]) : undefined;

  const actionShortcut = (action: 'find' | 'formula' | 'compile') =>
    action === 'find'
      ? shortcut('find')
      : action === 'formula'
        ? shortcut('formula')
        : action === 'compile'
          ? shortcut('compile')
          : undefined;

  const doSave = () => {
    saveAllWithToast();
    setOpenMenu(null);
  };

  const openEditorAction = (action: 'find' | 'formula' | 'compile') => {
    triggerEditorAction(action);
    setOpenMenu(null);
  };

  const navigate = (fn: () => void) => {
    fn();
    setOpenMenu(null);
  };

  const goLiterature = (tab: 'library' | 'project-terms') => {
    navigateTo('literature');
    dispatchLiteratureEvent({ tab });
    setOpenMenu(null);
  };

  const addReference = () => {
    navigateTo('literature');
    dispatchLiteratureEvent({ tab: 'library', add: true });
    setOpenMenu(null);
  };

  const switchTheme = () => {
    const next = settings.theme === 'dark' ? 'light' : 'dark';
    useAppStore.getState().setTheme(next);
    useToastStore.getState().push({
      kind: 'info',
      title: t('toast.themeChanged'),
      description: next === 'dark' ? t('theme.dark') : t('theme.light'),
    });
  };

  const switchLanguage = () => {
    const next = locale === 'zh' ? 'en' : 'zh';
    useAppStore.getState().setLocale(next);
    setOpenMenu(null);
  };

  const exportProjectZip = () => {
    setOpenMenu(null);
    void (async () => {
      try {
        const result = await exportProjectArchive(activeProjectId);
        useToastStore.getState().push({
          kind: 'success',
          title: t('latex.menu.exportZipTitle', undefined, 'Project exported as ZIP'),
          description: result.filename,
        });
      } catch (error) {
        useToastStore.getState().push({
          kind: 'error',
          title: t('latex.menu.exportZipError', undefined, 'Could not export project ZIP'),
          description: error instanceof Error ? error.message : String(error),
        });
      }
    })();
  };

  const cleanBuildCache = () => {
    setOpenMenu(null);
    void (async () => {
      try {
        const result = await cleanProjectCompileCache(activeProjectId);
        useToastStore.getState().push({
          kind: 'success',
          title: t('latex.toast.cleanCacheTitle', undefined, 'Build cache cleared'),
          description: t('latex.toast.cleanCacheDesc', { n: result.removed }, result.removed + ' build artifact folder(s) removed.'),
        });
      } catch (error) {
        useToastStore.getState().push({
          kind: 'error',
          title: t('latex.toast.cleanCacheFailed', undefined, 'Could not clear build cache'),
          description: error instanceof Error ? error.message : String(error),
        });
      }
    })();
  };

  const toggleAutoCompile = () => {
    const current = useAppStore.getState().settings.latex.autoCompile;
    useAppStore.getState().updateSettings({ latex: { autoCompile: !current } });
    setOpenMenu(null);
  };

  const menus = useMemo<Array<{ id: MenuId; label: string; entries: MenuEntry[] }>>(() => {
    const tableCount = useProjectStore.getState().tables.filter((tb) => tb.projectId === activeProjectId).length;
    const closableActive = (() => {
      if (activeModule !== 'editor') return false;
      const tabs = useAppStore.getState().editorTabs[activeProjectId] ?? [];
      const active = tabs.find((tab) => tab.id === useAppStore.getState().editorActiveTab[activeProjectId]);
      return Boolean(active && active.closable !== false);
    })();

    return [
      {
        id: 'file',
        label: t('menu.file'),
        entries: [
          { id: 'new-project', label: t('menu.newProject'), icon: FilePlus2, description: t('menu.newProjectDesc'), onSelect: () => navigate(() => useAppStore.getState().setDialog('new-project')) },
          { id: 'import', label: t('menu.importLatex'), icon: Upload, description: t('menu.importLatexDesc'), onSelect: () => navigate(() => useAppStore.getState().setDialog('import-latex')) },
          { id: 'templates', label: t('menu.templates'), icon: LayoutGrid, onSelect: () => navigate(() => useAppStore.getState().setDialog('templates')) },
          DIVIDER('d1'),
          { id: 'save', label: t('menu.save'), icon: Save, shortcut: shortcut('save'), onSelect: doSave },
          { id: 'close-tab', label: t('menu.closeTab'), icon: X, onSelect: () => navigate(() => closeActiveEditorTab()), disabled: !closableActive },
          DIVIDER('d2'),
          { id: 'export-zip', label: t('latex.menu.exportZip', undefined, 'Export project as ZIP'), icon: HardDriveDownload, description: t('latex.menu.exportZipDesc', undefined, 'Download all project files (sources + assets) as a ZIP archive.'), onSelect: exportProjectZip },
        ],
      },
      {
        id: 'edit',
        label: t('menu.edit'),
        entries: [
          LABEL('edit-editor', t('menu.editGroupEditor')),
          { id: 'find', label: t('menu.find'), icon: Search, shortcut: actionShortcut('find'), onSelect: () => openEditorAction('find') },
          { id: 'formula', label: t('menu.formula'), icon: Sigma, shortcut: actionShortcut('formula'), onSelect: () => openEditorAction('formula') },
          DIVIDER('d1'),
          LABEL('edit-layout', t('menu.editGroupLayout')),
          { id: 'table', label: t('menu.smartTable'), icon: Table2, description: tableCount ? undefined : t('toast.noTable'), onSelect: () => navigate(() => openFirstSmartTable()) },
          { id: 'layout', label: t('menu.layoutStudio'), icon: PanelTop, onSelect: () => navigate(() => openLayoutTab(activeProjectId)) },
        ],
      },
      {
        id: 'view',
        label: t('menu.view'),
        entries: [
          LABEL('view-panels', t('menu.viewGroupPanels')),
          { id: 'sidebar', label: t('menu.toggleSidebar'), icon: PanelLeft, shortcut: shortcut('toggleSidebar'), checked: supportsSidebar && !sidebarCollapsed, disabled: !supportsSidebar, onSelect: () => navigate(() => useAppStore.getState().toggleSidebar()) },
          { id: 'ai', label: t('menu.toggleAi'), icon: Sparkles, shortcut: shortcut('toggleAi'), checked: aiOpen, onSelect: () => navigate(() => useAppStore.getState().toggleAi()) },
          { id: 'theme', label: settings.theme === 'dark' ? t('top.themeLight') : t('top.themeDark'), icon: settings.theme === 'dark' ? Sun : Moon, shortcut: shortcut('toggleTheme'), onSelect: () => { switchTheme(); setOpenMenu(null); } },
          { id: 'language', label: t('menu.toggleLanguage'), icon: Languages, onSelect: switchLanguage },
          DIVIDER('d1'),
          LABEL('view-editor', t('menu.viewGroupEditor')),
          { id: 'mode-source', label: t('menu.sourceMode'), icon: Code2, checked: editorUi.mode === 'source', onSelect: () => navigate(() => setEditorMode('source')) },
          { id: 'mode-visual', label: t('menu.visualMode'), icon: Eye, checked: editorUi.mode === 'visual', onSelect: () => navigate(() => setEditorMode('visual')) },
          { id: 'mode-split', label: t('menu.splitMode'), icon: Columns2, checked: editorUi.mode === 'split', onSelect: () => navigate(() => setEditorMode('split')) },
          DIVIDER('d2'),
          { id: 'palette', label: t('menu.commandPalette'), icon: Command, shortcut: shortcut('commandPalette'), onSelect: () => navigate(() => useAppStore.getState().setPaletteOpen(true)) },
        ],
      },
      {
        id: 'research',
        label: t('menu.research'),
        entries: [
          LABEL('research-ws', t('menu.researchGroup')),
          { id: 'res-dashboard', label: t('nav.dashboard'), icon: LayoutDashboard, onSelect: () => navigate(() => navigateTo('dashboard')) },
          { id: 'res-literature', label: t('nav.literature'), icon: Library, onSelect: () => navigate(() => navigateTo('literature')) },
          { id: 'res-terms', label: t('sidebar.openTerms'), icon: BookMarked, onSelect: () => goLiterature('project-terms') },
          { id: 'res-add-ref', label: t('menu.newLiterature'), icon: FilePlus2, onSelect: addReference },
          { id: 'res-experiment', label: t('nav.experiment'), icon: FlaskConical, onSelect: () => navigate(() => navigateTo('experiment')) },
          { id: 'res-figure', label: t('nav.figure'), icon: ImageIcon, onSelect: () => navigate(() => navigateTo('figure')) },
          { id: 'res-venue', label: t('nav.venue'), icon: Landmark, onSelect: () => navigate(() => navigateTo('venue')) },
          { id: 'res-review', label: t('nav.review'), icon: ClipboardCheck, onSelect: () => navigate(() => navigateTo('review')) },
        ],
      },
      {
        id: 'tools',
        label: t('menu.tools'),
        entries: [
          LABEL('tools-build', t('menu.toolsGroup')),
          { id: 'compile', label: t('menu.compile'), icon: Play, shortcut: actionShortcut('compile'), description: t('latex.menu.compileDesc', undefined, 'Run the local LaTeX engine.'), onSelect: () => openEditorAction('compile') },
          { id: 'auto-compile', label: t('settings.latex.autoCompile'), icon: Play, checked: settings.latex.autoCompile, description: t('settings.latex.autoCompileDesc'), onSelect: toggleAutoCompile },
          { id: 'clean-cache', label: t('settings.latex.cleanCache'), icon: Trash2, description: t('settings.latex.cacheDesc'), onSelect: cleanBuildCache },
          { id: 'formula-t', label: t('menu.formula'), icon: Sigma, shortcut: actionShortcut('formula'), onSelect: () => openEditorAction('formula') },
          { id: 'table-t', label: t('menu.smartTable'), icon: Table2, onSelect: () => navigate(() => openFirstSmartTable()) },
          { id: 'layout-t', label: t('menu.layoutStudio'), icon: PanelTop, onSelect: () => navigate(() => openLayoutTab(activeProjectId)) },
          DIVIDER('d1'),
          { id: 'shortcuts-t', label: t('menu.shortcuts'), icon: Keyboard, onSelect: () => navigate(() => useAppStore.getState().setDialog('shortcuts')) },
        ],
      },
      {
        id: 'help',
        label: t('menu.help'),
        entries: [
          LABEL('help-group', t('menu.helpGroup')),
          { id: 'shortcuts-h', label: t('menu.shortcuts'), icon: Keyboard, onSelect: () => navigate(() => useAppStore.getState().setDialog('shortcuts')) },
          { id: 'about', label: t('menu.about'), icon: Info, onSelect: () => navigate(() => useAppStore.getState().setDialog('about')) },
        ],
      },
    ];
  }, [t, locale, settings.theme, settings.shortcuts, settings.shortcutsEnabled, editorUi.mode, sidebarCollapsed, supportsSidebar, aiOpen, activeModule, activeProjectId]);

  const renderMenu = (id: MenuId, label: string, entries: MenuEntry[], align: 'left' | 'right' = 'left') => {
    const isOpen = openMenu === id;
    return (
      <div key={id} className="relative">
        <button
          type="button"
          aria-haspopup={id === 'project' || id === 'user' ? 'menu' : 'menu'}
          aria-expanded={isOpen}
          data-testid={'menu-' + id}
          onClick={() => setOpenMenu(isOpen ? null : id)}
          onMouseEnter={() => {
            if (openMenu && openMenu !== id && !['project', 'user'].includes(openMenu)) setOpenMenu(id);
          }}
          className={cn(
            'flex h-7 items-center gap-1 rounded-md px-2 text-[12.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
            isOpen ? 'bg-surface-2 text-ink' : 'text-ink-2 hover:bg-surface-2 hover:text-ink',
          )}
        >
          {label}
        </button>
        {isOpen ? (
          <div
            role="menu"
            aria-label={label}
            className={cn(
              'absolute top-[calc(100%+5px)] z-[90] min-w-[248px] animate-fade-in rounded-lg border border-line-strong bg-panel p-1.5 shadow-[var(--shadow-lg)]',
              align === 'right' ? 'right-0' : 'left-0',
            )}
          >
            {entries.map((entry) => {
              if ('type' in entry && entry.type === 'divider') {
                return <div key={entry.id} className="my-1.5 h-px bg-line" role="separator" />;
              }
              if ('type' in entry && entry.type === 'label') {
                return (
                  <div key={entry.id} className="px-2.5 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-faint">
                    {entry.label}
                  </div>
                );
              }
              const item = entry as MenuAction;
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  data-testid={'menuitem-' + item.id}
                  onClick={item.onSelect}
                  className={cn(
                    'group flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[12.5px] outline-none transition-colors',
                    item.disabled
                      ? 'cursor-not-allowed text-faint'
                      : 'text-ink-2 hover:bg-surface-2 hover:text-ink focus-visible:bg-surface-2 focus-visible:text-ink',
                  )}
                >
                  {Icon ? <Icon className="h-3.5 w-3.5 shrink-0 text-muted group-hover:text-ink" aria-hidden="true" /> : <span className="w-3.5" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{item.label}</span>
                    {item.description ? <span className="mt-0.5 block truncate text-[10.5px] font-normal text-faint">{item.description}</span> : null}
                  </span>
                  {item.checked ? <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" /> : null}
                  {item.shortcut ? <span className="ml-2 shrink-0 font-mono text-[10px] text-faint">{item.shortcut}</span> : null}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    );
  };

  const projectMenu = (
    <div className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={openMenu === 'project'}
        aria-label={t('top.projectSwitcher')}
        data-testid="project-switcher"
        onClick={() => setOpenMenu(openMenu === 'project' ? null : 'project')}
        className={cn(
          'flex h-8 max-w-[210px] items-center gap-2 rounded-md border border-line bg-surface/60 px-2.5 text-left transition-colors hover:border-line-strong hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
          openMenu === 'project' && 'border-line-strong bg-surface-2',
        )}
      >
        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: activeProject?.color ?? 'var(--accent)' }} aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[12px] font-semibold leading-tight text-ink">{activeProject?.name ?? t('top.noProjects')}</span>
          <span className="hidden truncate text-[10px] leading-tight text-faint xl:block">{activeProject?.targetVenue ?? t('top.noTargetVenue')}</span>
        </span>
        <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 text-faint transition-transform', openMenu === 'project' && 'rotate-180')} aria-hidden="true" />
      </button>
      {openMenu === 'project' ? (
        <div role="menu" aria-label={t('top.projectSwitcher')} className="absolute right-0 top-[calc(100%+5px)] z-[90] w-[310px] animate-fade-in rounded-lg border border-line-strong bg-panel p-1.5 shadow-[var(--shadow-lg)]">
          <div className="px-2.5 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-faint">{t('top.currentProject')}</div>
          <div className="max-h-[300px] overflow-y-auto">
            {projects.map((project) => {
              const active = project.id === activeProjectId;
              return (
                <button
                  key={project.id}
                  type="button"
                  role="menuitem"
                  data-testid={'project-option-' + project.id}
                  onClick={() => {
                    switchProject(project.id);
                    useToastStore.getState().push({ kind: 'info', title: t('toast.projectSwitched'), description: project.name + ' · ' + project.targetVenue });
                    setOpenMenu(null);
                  }}
                  className={cn(
                    'flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors',
                    active ? 'bg-accent-soft' : 'hover:bg-surface-2',
                  )}
                >
                  <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: project.color }} aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className={cn('truncate text-[12.5px] font-semibold', active ? 'text-accent' : 'text-ink')}>{project.name}</span>
                      <span className="shrink-0 font-mono text-[10px] text-faint">{project.progress}%</span>
                    </span>
                    <span className="mt-0.5 block line-clamp-2 text-[11px] leading-snug text-muted">{project.title}</span>
                    <span className="mt-1 flex items-center gap-2 text-[10px] text-faint">
                      <span>{project.targetVenue}</span>
                      <span aria-hidden="true">·</span>
                      <span>{t('project.status.' + project.status)}</span>
                    </span>
                  </span>
                  {active ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" /> : null}
                </button>
              );
            })}
          </div>
          <div className="my-1.5 h-px bg-line" />
          <button
            type="button"
            role="menuitem"
            data-testid="project-menu-new"
            onClick={() => {
              setOpenMenu(null);
              useAppStore.getState().setDialog('new-project');
            }}
            className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
          >
            <FolderPlus className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
            {t('top.newProject')}
          </button>
        </div>
      ) : null}
    </div>
  );

  const userMenu = (
    <div className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={openMenu === 'user'}
        aria-label={t('top.userMenu')}
        data-testid="user-menu-button"
        onClick={() => setOpenMenu(openMenu === 'user' ? null : 'user')}
        className={cn(
          'flex h-7 w-7 items-center justify-center rounded-full border border-accent-line/60 bg-accent-soft text-[10px] font-semibold tracking-tight text-accent transition-colors hover:bg-accent-line/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
          openMenu === 'user' && 'ring-2 ring-accent/60',
        )}
      >
        {accountInitialsText}
      </button>
      {openMenu === 'user' ? (
        <div role="menu" aria-label={t('top.userMenu')} className="absolute right-0 top-[calc(100%+6px)] z-[90] w-[244px] animate-fade-in rounded-lg border border-line-strong bg-panel p-1.5 shadow-[var(--shadow-lg)]">
          <div className="flex items-center gap-2.5 px-2.5 py-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-full border border-accent-line/60 bg-accent-soft text-[11px] font-semibold text-accent">{accountInitialsText}</div>
            <div className="min-w-0">
              <div className="truncate text-[12.5px] font-semibold text-ink" data-testid="user-menu-name">{accountProfile ? accountProfile.displayName || accountProfile.username : 'Lin Chen'}</div>
              <div className="truncate text-[10.5px] text-faint" data-testid="user-menu-role">{accountProfile ? '@' + accountProfile.username + ' · ' + t('account.menuRole') : t('top.userRole')}</div>
            </div>
          </div>
          <div className="my-1.5 h-px bg-line" />
          {[
            ...(accountProfile
              ? [
                  {
                    id: 'user-logout',
                    label: t('account.logout'),
                    icon: LogOut,
                    onClick: () => {
                      setOpenMenu(null);
                      void (async () => {
                        try {
                          await accountLogout();
                        } finally {
                          window.location.reload();
                        }
                      })();
                    },
                  },
                ]
              : []),
            ...(accountProfile
              ? [{ id: 'user-password', label: t('account.changePassword'), icon: KeyRound, onClick: () => { setOpenMenu(null); setPasswordOpen(true); } }]
              : []),
            { id: 'user-settings', label: t('top.profileSettings'), icon: Settings, onClick: () => navigate(() => navigateTo('settings')) },
            { id: 'user-lang', label: t('top.toggleLanguage') + ' · ' + (locale === 'zh' ? 'English' : '中文'), icon: Languages, onClick: switchLanguage },
            { id: 'user-shortcuts', label: t('menu.shortcuts'), icon: Keyboard, onClick: () => navigate(() => useAppStore.getState().setDialog('shortcuts')) },
            { id: 'user-about', label: t('menu.about'), icon: Info, onClick: () => navigate(() => useAppStore.getState().setDialog('about')) },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                data-testid={'menu-' + item.id}
                onClick={item.onClick}
                className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[12.5px] text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
              >
                <Icon className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                {item.label}
              </button>
            );
          })}
        </div>
      ) : null}
      <ChangePasswordModal open={passwordOpen} onClose={() => setPasswordOpen(false)} />
    </div>
  );

  return (
    <header
      ref={headerRef}
      data-testid="menu-bar"
      className="relative z-50 flex h-10 shrink-0 select-none items-center gap-1 border-b border-line bg-[var(--topbar)] px-2.5"
    >
      <button
        type="button"
        aria-label={t('nav.dashboard')}
        title={t('app.tagline')}
        onClick={() => navigate(() => navigateTo('dashboard'))}
        className="mr-1.5 flex h-8 items-center rounded-md px-1.5 transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
      >
        <Logo />
      </button>
      <div className="mr-1 hidden h-5 w-px bg-line md:block" aria-hidden="true" />
      <nav aria-label={t('app.name')} className="flex items-center gap-0.5">
        {menus.map((menu) => renderMenu(menu.id, menu.label, menu.entries))}
      </nav>

      <div className="mx-auto" />

      <div className="flex min-w-0 items-center gap-1.5">
        {projectMenu}
        <button
          type="button"
          data-testid="global-search-trigger"
          onClick={() => useAppStore.getState().setPaletteOpen(true)}
          aria-label={t('top.searchPlaceholder')}
          className="hidden h-8 w-[160px] items-center gap-2 rounded-md border border-line bg-surface/60 px-2.5 text-left text-[11.5px] text-faint transition-colors hover:border-line-strong hover:bg-surface-2 hover:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 lg:flex xl:w-[220px]"
        >
          <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{t('top.searchPlaceholder')}</span>
          <Kbd className="shrink-0">{shortcut('commandPalette') ?? 'Ctrl+K'}</Kbd>
        </button>
        <button
          type="button"
          data-testid="global-search-mobile"
          aria-label={t('top.searchPlaceholder')}
          title={t('top.searchPlaceholder')}
          onClick={() => useAppStore.getState().setPaletteOpen(true)}
          className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 lg:hidden"
        >
          <Search className="h-4 w-4" aria-hidden="true" />
        </button>
        <div className="mx-0.5 hidden h-5 w-px bg-line sm:block" aria-hidden="true" />
        <button
          type="button"
          data-testid="collab-open-button"
          aria-label={locale === 'zh' ? '多人协作' : 'Collaboration'}
          title={locale === 'zh' ? '多人协作论文工作台' : 'Collaborative writing workspace'}
          onClick={() => useCollabStore.getState().setOpen(true)}
          className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
        >
          <Users className="h-4 w-4" aria-hidden="true" />
          <span className="hidden xl:inline">{locale === 'zh' ? '协作' : 'Collab'}</span>
        </button>
        <button
          type="button"
          data-testid="theme-toggle"
          aria-label={settings.theme === 'dark' ? t('top.themeLight') : t('top.themeDark')}
          title={settings.theme === 'dark' ? t('top.themeLight') : t('top.themeDark')}
          onClick={switchTheme}
          className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
        >
          {settings.theme === 'dark' ? <Sun className="h-4 w-4" aria-hidden="true" /> : <Moon className="h-4 w-4" aria-hidden="true" />}
        </button>
        <button
          type="button"
          data-testid="top-settings"
          aria-label={t('top.settings')}
          title={t('top.settings')}
          onClick={() => navigate(() => navigateTo('settings'))}
          className={cn(
            'flex h-7 w-7 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
            settingsOpen ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-2 hover:text-ink',
          )}
        >
          <Settings className="h-4 w-4" aria-hidden="true" />
        </button>
        {userMenu}
      </div>
    </header>
  );
}
