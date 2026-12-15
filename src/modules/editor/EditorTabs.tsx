import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Braces, FileCode2, FileText, LayoutPanelTop, Lock, Table2, X } from 'lucide-react';
import type { Document, PaperTable, WorkspaceTab } from '@/types';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { sanitizeTestId, tableShortName } from './editorUtils';

interface EditorTabsProps {
  projectId: string;
  onCloseTab: (tab: WorkspaceTab) => void;
}

interface TabView {
  tab: WorkspaceTab;
  label: string;
  title: string;
  icon: typeof FileText;
  closable: boolean;
  testId: string;
}

function fileIcon(doc: Document | undefined) {
  if (!doc) return FileText;
  if (doc.kind === 'bib') return Braces;
  if (doc.kind === 'markdown') return FileText;
  return FileCode2;
}

/**
 * Compact document tab bar: file tabs (main.tex is non-closable), smart table
 * tabs derived from table label/caption, and the Figures & Layout tab.
 */
export function EditorTabs({ projectId, onCloseTab }: EditorTabsProps) {
  const { t } = useI18n();
  const editorTabs = useAppStore((state) => state.editorTabs);
  const editorActiveTab = useAppStore((state) => state.editorActiveTab);
  const setActiveEditorTab = useAppStore((state) => state.setActiveEditorTab);
  const documents = useProjectStore((state) => state.documents);
  const tables = useProjectStore((state) => state.tables);
  const listRef = useRef<HTMLDivElement>(null);
  const tabButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const tabs = editorTabs[projectId] ?? [];
  const activeId = editorActiveTab[projectId] ?? tabs[0]?.id ?? '';

  const projectDocs = useMemo(() => documents.filter((doc) => doc.projectId === projectId), [documents, projectId]);
  const projectTables = useMemo(() => tables.filter((table) => table.projectId === projectId), [tables, projectId]);

  const views = useMemo<TabView[]>(() => {
    return tabs.map((tab) => {
      if (tab.kind === 'file') {
        const doc = projectDocs.find((item) => item.id === tab.fileId);
        const isMain = doc?.path === 'main.tex' || tab.closable === false;
        const label = doc?.name ?? t('editor.tabs.missingFile');
        return {
          tab,
          label,
          title: doc?.path ?? label,
          icon: fileIcon(doc),
          closable: !isMain,
          testId: 'editor-tab-' + sanitizeTestId(tab.id),
        };
      }
      if (tab.kind === 'table') {
        const table: PaperTable | undefined = projectTables.find((item) => item.id === tab.tableId);
        const index = table ? projectTables.findIndex((item) => item.id === table.id) + 1 : 0;
        const label = table
          ? t('editor.tabs.table', { n: index, name: tableShortName(table) || t('editor.tabs.tableUnnamed') })
          : t('editor.tabs.tableMissing');
        return {
          tab,
          label,
          title: table ? table.label + ' · ' + table.caption : t('editor.tabs.tableMissing'),
          icon: Table2,
          closable: tab.closable !== false,
          testId: 'editor-tab-' + sanitizeTestId(tab.id),
        };
      }
      return {
        tab,
        label: t('editor.tabs.layout'),
        title: t('editor.layout.title'),
        icon: LayoutPanelTop,
        closable: tab.closable !== false,
        testId: 'editor-tab-layout',
      };
    });
  }, [projectDocs, projectTables, t, tabs]);

  const activate = useCallback(
    (tabId: string, focus = false) => {
      setActiveEditorTab(projectId, tabId);
      if (focus) {
        window.requestAnimationFrame(() => {
          tabButtonRefs.current.get(tabId)?.focus();
        });
      }
    },
    [projectId, setActiveEditorTab],
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft' && event.key !== 'Home' && event.key !== 'End') return;
      event.preventDefault();
      if (views.length === 0) return;
      let nextIndex = index;
      if (event.key === 'ArrowRight') nextIndex = (index + 1) % views.length;
      else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + views.length) % views.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = views.length - 1;
      const target = views[nextIndex];
      if (target) activate(target.tab.id, true);
    },
    [activate, views],
  );

  /* Keep the active tab visible when tabs overflow. */
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const button = tabButtonRefs.current.get(activeId);
    if (!button) return;
    const left = button.offsetLeft;
    const right = left + button.offsetWidth;
    if (left < list.scrollLeft) list.scrollLeft = Math.max(0, left - 8);
    else if (right > list.scrollLeft + list.clientWidth) list.scrollLeft = right - list.clientWidth + 8;
  }, [activeId, views.length]);

  if (views.length === 0) return null;

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={t('editor.tabs.aria')}
      data-testid="editor-tabs"
      className="ed-tabs thin-scroll flex shrink-0 items-stretch overflow-x-auto border-b border-line bg-panel"
    >
      {views.map((view, index) => {
        const active = view.tab.id === activeId;
        const Icon = view.icon;
        return (
          <div
            key={view.tab.id}
            role="presentation"
            className={cn('ed-tab', active && 'is-active')}
            data-testid={view.testId}
            data-tab-id={view.tab.id}
            data-tab-kind={view.tab.kind}
          >
            <button
              ref={(element) => {
                if (element) tabButtonRefs.current.set(view.tab.id, element);
                else tabButtonRefs.current.delete(view.tab.id);
              }}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              className="ed-tab-main"
              title={view.title}
              onClick={() => activate(view.tab.id)}
              onKeyDown={(event) => handleKeyDown(event, index)}
              data-testid={'editor-tab-button-' + sanitizeTestId(view.tab.id)}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="ed-tab-label">{view.label}</span>
            </button>
            {view.closable ? (
              <button
                type="button"
                className="ed-tab-close"
                aria-label={t('editor.tabs.close', { name: view.label })}
                title={t('editor.tabs.close', { name: view.label })}
                onClick={(event) => {
                  event.stopPropagation();
                  onCloseTab(view.tab);
                }}
                data-testid={'editor-tab-close-' + sanitizeTestId(view.tab.id)}
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            ) : (
              <span className="ed-tab-lock" title={t('editor.tabs.mainLocked')} aria-hidden="true">
                <Lock className="h-2.5 w-2.5" />
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
