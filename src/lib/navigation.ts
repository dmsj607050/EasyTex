import { useAppStore, DEFAULT_EDITOR_UI } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useEditorStore } from '@/store/useEditorStore';
import type { ModuleId } from '@/types';
import { ensureProjectEditorTabs, findMainDocument } from './sourceInsert';

export function navigateTo(module: ModuleId): void {
  useAppStore.getState().setActiveModule(module);
}

export function switchProject(projectId: string): void {
  const app = useAppStore.getState();
  const exists = useProjectStore.getState().projects.some((p) => p.id === projectId);
  if (!exists) return;
  app.setActiveProject(projectId);
  useProjectStore.getState().updateProject(projectId, { lastOpenedAt: new Date().toISOString() });
  useEditorStore.getState().resetTransient();
  useEditorStore.getState().resetCompile();
  useAppStore.setState({ editorUi: { ...DEFAULT_EDITOR_UI } });
  ensureProjectEditorTabs(projectId);
}

export function openDocumentTab(projectId: string, documentId: string, opts?: { module?: ModuleId }): void {
  const docs = useProjectStore.getState().documents;
  const doc = docs.find((d) => d.id === documentId && d.projectId === projectId);
  if (!doc) return;
  const app = useAppStore.getState();
  ensureProjectEditorTabs(projectId);
  if (app.activeProjectId !== projectId) app.setActiveProject(projectId);
  app.setActiveModule(opts?.module ?? 'editor');
  app.openEditorTab(
    projectId,
    { id: 'file:' + doc.id, kind: 'file', fileId: doc.id, closable: doc.path !== 'main.tex' },
    { activate: true },
  );
}

export function openTableTab(projectId: string, tableId: string): void {
  const app = useAppStore.getState();
  ensureProjectEditorTabs(projectId);
  if (app.activeProjectId !== projectId) app.setActiveProject(projectId);
  app.setActiveModule('editor');
  app.openEditorTab(
    projectId,
    { id: 'table:' + tableId, kind: 'table', tableId, closable: true },
    { activate: true },
  );
  useAppStore.getState().setEditorUi({ selectedTableId: tableId });
}

export function openLayoutTab(projectId: string): void {
  const app = useAppStore.getState();
  ensureProjectEditorTabs(projectId);
  if (app.activeProjectId !== projectId) app.setActiveProject(projectId);
  app.setActiveModule('editor');
  app.openEditorTab(projectId, { id: 'layout', kind: 'layout', closable: true }, { activate: true });
}

export function openEditorAtLine(projectId: string, documentId: string, line: number): void {
  openDocumentTab(projectId, documentId);
  const currentMode = useAppStore.getState().editorUi.mode;
  if (currentMode === 'visual') {
    useAppStore.getState().setEditorUi({ mode: 'split' });
  }
  useEditorStore.getState().requestReveal({ documentId, line });
}

export function openMainEditor(projectId: string): void {
  const docs = useProjectStore.getState().documents.filter((d) => d.projectId === projectId);
  const main = findMainDocument(projectId, docs);
  if (main) openDocumentTab(projectId, main.id);
}
