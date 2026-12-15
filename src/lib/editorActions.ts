import { useAppStore, getEditorShortcut } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useEditorStore } from '@/store/useEditorStore';
import { toast } from '@/store/useToastStore';
import { translate } from '@/i18n';
import { ensureProjectEditorTabs, findMainDocument } from './sourceInsert';
import { openDocumentTab, openTableTab } from './navigation';
import { saveProjectFilesNow } from './projectFiles';

export type EditorAction = 'find' | 'formula' | 'bilingual' | 'compile';

/** Navigate to the editor and ask EditorWorkspace to run an action. */
export function triggerEditorAction(action: EditorAction): boolean {
  const app = useAppStore.getState();
  const projectId = app.activeProjectId;
  const locale = app.settings.locale;
  const docs = useProjectStore.getState().documents.filter((d) => d.projectId === projectId);
  ensureProjectEditorTabs(projectId);
  app.setActiveModule('editor');
  const tabs = useAppStore.getState().editorTabs[projectId] ?? [];
  const activeId = useAppStore.getState().editorActiveTab[projectId];
  const activeTab = tabs.find((tab) => tab.id === activeId);
  if (!activeTab || activeTab.kind !== 'file') {
    const main = findMainDocument(projectId, docs);
    if (!main) {
      toast({ kind: 'warning', title: translate(locale, 'toast.noProjectDoc') });
      return false;
    }
    openDocumentTab(projectId, main.id);
  }
  if (action === 'find') app.setEditorUi({ findOpen: true });
  if (action === 'compile') app.setEditorUi({ compileOpen: true });
  const fire = () =>
    window.dispatchEvent(new CustomEvent('eastex:editor-action', { detail: { action } }));
  window.setTimeout(fire, 80);
  window.setTimeout(fire, 320);
  return true;
}

export function setEditorMode(mode: 'source' | 'visual' | 'split'): void {
  const app = useAppStore.getState();
  app.setEditorUi({ mode });
  if (app.activeModule !== 'editor') {
    const projectId = app.activeProjectId;
    ensureProjectEditorTabs(projectId);
    app.setActiveModule('editor');
  }
}

export function openFirstSmartTable(projectId?: string): boolean {
  const app = useAppStore.getState();
  const pid = projectId ?? app.activeProjectId;
  const tables = useProjectStore.getState().tables.filter((t) => t.projectId === pid);
  if (!tables.length) {
    toast({ kind: 'info', title: translate(app.settings.locale, 'toast.noTable') });
    return false;
  }
  openTableTab(pid, tables[0].id);
  return true;
}

export function closeActiveEditorTab(): boolean {
  const app = useAppStore.getState();
  if (app.activeModule !== 'editor') return false;
  const projectId = app.activeProjectId;
  const tabs = app.editorTabs[projectId] ?? [];
  const activeId = app.editorActiveTab[projectId];
  const tab = tabs.find((t) => t.id === activeId);
  if (!tab || tab.closable === false) return false;
  const main = findMainDocument(projectId, useProjectStore.getState().documents);
  const fallback = main
    ? { id: 'file:' + main.id, kind: 'file' as const, fileId: main.id, closable: false }
    : undefined;
  app.closeEditorTab(projectId, tab.id, fallback);
  return true;
}

export async function saveAllWithToast(): Promise<boolean> {
  const app = useAppStore.getState();
  const locale = app.settings.locale;
  const projectId = app.activeProjectId;
  useProjectStore.getState().updateProject(projectId, { updatedAt: new Date().toISOString() });
  const result = await saveProjectFilesNow(projectId);
  if (result.ok) {
    toast({
      kind: 'success',
      title: translate(locale, 'latex.toast.savedTitle', undefined, 'Project saved to local files'),
      description: translate(locale, 'latex.toast.savedDesc', undefined, 'Sources were written to the local project directory.'),
    });
    return true;
  }
  toast({
    kind: 'error',
    title: translate(locale, 'latex.toast.saveErrorTitle', undefined, 'Saving project files failed'),
    description: result.error ?? translate(locale, 'toast.savedDesc'),
  });
  return false;
}

export function getCompileShortcutLabel(): string | undefined {
  return getEditorShortcut('compile');
}

export function requestEditorReveal(documentId: string, line: number): void {
  useEditorStore.getState().requestReveal({ documentId, line });
}
