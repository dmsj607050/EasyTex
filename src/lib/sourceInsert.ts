import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useEditorStore } from '@/store/useEditorStore';
import type { Document } from '@/types';
import { tableMirrorPath } from './tableMirrors';
import { tableMarkerKeyFromLatex } from '@/modules/editor/editorUtils';

/**
 * Resolve the canonical main entry document for a project.
 * Priority: project.mainFile (explicit/detected V0.2 entry) -> main.tex -> first .tex.
 */
export function findMainDocument(projectId: string, docs?: Document[]): Document | undefined {
  const all = docs ?? useProjectStore.getState().documents;
  const projectDocs = all.filter((d) => d.projectId === projectId);
  const project = useProjectStore.getState().projects.find((p) => p.id === projectId);
  const declared = project?.mainFile;
  if (declared) {
    const match = projectDocs.find((d) => d.path === declared && /\.tex$/i.test(d.path));
    if (match) return match;
  }
  return (
    projectDocs.find((d) => d.path === 'main.tex') ??
    projectDocs.find((d) => d.kind === 'tex' && /\.tex$/i.test(d.path)) ??
    projectDocs[0]
  );
}

export function ensureProjectEditorTabs(projectId: string): void {
  const app = useAppStore.getState();
  if (app.editorTabs[projectId]?.length) return;
  const docs = useProjectStore.getState().documents.filter((d) => d.projectId === projectId);
  const main = findMainDocument(projectId, docs);
  if (!main) return;
  const tabId = 'file:' + main.id;
  app.ensureEditorTabs(
    projectId,
    [{ id: tabId, kind: 'file', fileId: main.id, closable: false }],
    tabId,
  );
}

/**
 * Insert Smart Table LaTeX into the canonical main entry, replacing the marker
 * block for this table key (repeatable, no duplicate tables). The mirror file
 * under tables/ is a derived one-way snapshot of the main.tex marker block and
 * is never \\input-ed, so the compiled PDF contains exactly one table.
 */
export function insertGeneratedTable(projectId: string, code: string): { ok: boolean; documentId?: string; mirrorPath?: string } {
  const app = useAppStore.getState();
  const projectStore = useProjectStore.getState();
  const docs = projectStore.documents.filter((d) => d.projectId === projectId);
  const main = findMainDocument(projectId, docs);
  if (!main) return { ok: false };

  ensureProjectEditorTabs(projectId);
  app.setActiveProject(projectId);
  app.setActiveModule('editor');
  app.openEditorTab(
    projectId,
    { id: 'file:' + main.id, kind: 'file', fileId: main.id, closable: false },
    { activate: true },
  );

  const key = tableMarkerKeyFromLatex(code) ?? 'table';
  const mirrorPath = tableMirrorPath(key);
  let mirror = docs.find((d) => d.path === mirrorPath);
  if (!mirror) {
    // Create a generated mirror document for this table key (saved to the FS by
    // the project file sync bridge, which also syncs generated mirrors from
    // main.tex marker blocks before compile).
    const mirrorDoc: Document = {
      id: 'doc-' + projectId + '-mirror-' + key.replace(/[^a-zA-Z0-9_-]+/g, '-'),
      projectId,
      name: mirrorPath.split('/').pop() ?? mirrorPath,
      path: mirrorPath,
      kind: 'table-tex',
      language: 'latex',
      content: code,
      updatedAt: new Date().toISOString(),
      generated: true,
      generatedFrom: 'main.tex#' + key,
    };
    projectStore.addDocument(mirrorDoc);
    mirror = mirrorDoc;
  } else {
    projectStore.updateDocument(mirror.id, {
      content: code,
      generated: true,
      generatedFrom: 'main.tex#' + key,
    });
  }

  useEditorStore.getState().requestInsert({
    projectId,
    documentId: main.id,
    code,
    mode: 'replace-table-markers',
  });

  return { ok: true, documentId: main.id, mirrorPath };
}

export function insertLatexAtCursor(projectId: string, documentId: string, code: string): void {
  useEditorStore.getState().requestInsert({
    projectId,
    documentId,
    code,
    mode: 'cursor',
  });
}
