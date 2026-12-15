import { strFromU8, unzipSync } from 'fflate';
import type {
  ImportFileInput,
  ImportFilesResult,
  LatexDiagnostic,
  LatexEnvironment,
  ProjectFileEntry,
} from '@/types';
import type { Document, DocumentKind, Project, ProjectFileAsset } from '@/types';
import {
  detectMainFile,
  fileKindFromPath,
  isSupportedProjectPath,
  isTextKind,
  validateProjectPath,
} from '@shared/fileTypes';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useRuntimeStore } from '@/store/useRuntimeStore';
import { useEditorStore } from '@/store/useEditorStore';
import { useToastStore } from '@/store/useToastStore';
import {
  clearFallbackData,
  clearFallbackMarker,
  clearFallbackProject,
  getProjectFileSystem,
  hasFallbackData,
  initializeProjectFileSystem,
  listFallbackData,
  listFallbackProjects,
  markFallbackSeedFile,
  readFallbackMarker,
  removeFallbackFile,
  type ProjectFileSystem,
} from '@/services';
import { localProjectFileSystem } from '@/services/localProjectFileSystem';
import { ensureProjectEditorTabs } from '@/lib/sourceInsert';
import { openDocumentTab } from '@/lib/navigation';
import { uid } from '@/lib/format';
import { extractTableMarkerBlocks, tableMirrorPath } from '@/lib/tableMirrors';
import {
  createFallbackReconcileSummary,
  fallbackConflictDir,
  fallbackContentForWrite,
  isFallbackReconcileNotable,
  planFallbackReconcile,
  type DiskFileInput,
  type FallbackProjectPlan,
  type FallbackReconcileSummary,
} from '@/lib/fallbackReconcile';
import { ensureProjectTrustSynced, pushProjectTrustMeta, syncProjectTrust } from '@/lib/projectTrust';

/* ============================================================
 * Project file bridge
 * Keeps the Zustand document model in sync with the real project
 * filesystem adapter (local service or browser fallback).
 * ============================================================ */

const SEED_ASSET_PATHS: Record<string, string[]> = {
  'proj-geoanchor': ['figures/architecture.pdf', 'figures/qualitative.pdf'],
};

export interface FileSyncEvent {
  type: 'saved' | 'error';
  projectId: string;
  reason: 'auto' | 'manual' | 'external';
  error?: string;
}

type FileSyncListener = (event: FileSyncEvent) => void;

const listeners = new Set<FileSyncListener>();
const lastSynced = new Map<string, string>();
const dirtyDocs = new Set<string>();
const autoSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
let hydrating = false;
let initialized = false;
let initPromise: Promise<void> | null = null;
let unsubscribeStore: (() => void) | null = null;
let unsubscribeSettings: (() => void) | null = null;
let autosaveEnabled = true;
let autosaveDelay = 800;
let flushPromises = new Map<string, Promise<boolean>>();

export function subscribeFileSync(listener: FileSyncListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emitFileSync(event: FileSyncEvent): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener(event);
    } catch {
      /* listener errors must not break sync */
    }
  }
}

export function documentKindForPath(filePath: string): DocumentKind {
  const kind = fileKindFromPath(filePath);
  switch (kind) {
    case 'bib':
      return 'bib';
    case 'md':
      return 'markdown';
    case 'cls':
      return 'cls';
    case 'sty':
      return 'sty';
    case 'bst':
      return 'bst';
    case 'txt':
      return 'text';
    case 'tex':
      return 'tex';
    default:
      return 'text';
  }
}

export function documentLanguageForPath(filePath: string): Document['language'] {
  const kind = fileKindFromPath(filePath);
  if (kind === 'bib') return 'bibtex';
  if (kind === 'md') return 'markdown';
  if (kind === 'tex' || kind === 'cls' || kind === 'sty') return 'latex';
  return 'text';
}

export function baseName(filePath: string): string {
  return filePath.split('/').pop() ?? filePath;
}

export function dirName(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx >= 0 ? filePath.slice(0, idx) : '';
}

export function stableDocumentId(projectId: string, filePath: string): string {
  let hash = 0;
  for (let i = 0; i < filePath.length; i += 1) hash = (hash * 31 + filePath.charCodeAt(i)) | 0;
  return 'doc-' + projectId + '-' + Math.abs(hash).toString(36) + '-' + filePath.length.toString(36);
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
  }
  return btoa(binary);
}

function fromBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? 'Unknown error');
}

async function blobToBase64(blob: Blob): Promise<string> {
  return toBase64(new Uint8Array(await blob.arrayBuffer()));
}

export function isBinaryEntry(entry: { kind: string }): boolean {
  return entry.kind === 'image' || entry.kind === 'pdf' || entry.kind === 'svg';
}

function assetFromEntry(projectId: string, entry: ProjectFileEntry): ProjectFileAsset | null {
  if (!isBinaryEntry(entry)) return null;
  return {
    projectId,
    path: entry.path,
    kind: entry.kind as ProjectFileAsset['kind'],
    mime: entry.mime,
    size: entry.size,
    updatedAt: entry.updatedAt,
  };
}

export function getProjectOrigin(project: Project): 'seed' | 'created' | 'imported' {
  if (project.origin) return project.origin;
  if (project.template === 'imported') return 'imported';
  if (project.id === 'proj-geoanchor' || project.id === 'proj-lumina' || project.id === 'proj-sketchmesh') return 'seed';
  return 'created';
}

export function getProjectTrust(project: Project): 'trusted' | 'untrusted' {
  if (project.trust) return project.trust;
  return getProjectOrigin(project) === 'imported' ? 'untrusted' : 'trusted';
}

function markSynced(doc: Document): void {
  lastSynced.set(doc.id, doc.content);
  dirtyDocs.delete(doc.id);
}

function updateDirtyRuntime(): void {
  const dirty = dirtyDocs.size;
  const runtime = useRuntimeStore.getState();
  if (runtime.fileSyncStatus === 'error' && dirty > 0) {
    runtime.setFileSync({ dirtyFiles: dirty });
    return;
  }
  runtime.setFileSync({
    dirtyFiles: dirty,
    fileSyncStatus: dirty === 0 ? 'saved' : autosaveEnabled ? 'saving' : 'idle',
  });
}

function docIsBinary(doc: Document): boolean {
  return false;
}

async function ensureSeedAssets(projectId: string, existingPaths: Set<string>): Promise<ProjectFileAsset[]> {
  const wanted = SEED_ASSET_PATHS[projectId];
  if (!wanted || wanted.length === 0) return [];
  const fs = getProjectFileSystem();
  const added: ProjectFileAsset[] = [];
  for (const filePath of wanted) {
    if (existingPaths.has(filePath)) continue;
    try {
      const url = '/' + filePath.replace(/^\/+/, '');
      const res = await fetch(url);
      if (!res.ok) continue;
      const bytes = new Uint8Array(await res.arrayBuffer());
      const entry = await fs.writeFile(projectId, { path: filePath, base64: toBase64(bytes), mime: 'application/pdf' });
      // Tag browser-fallback seed copies so reconciliation never mistakes a regenerated
      // seed asset for a user offline edit / conflict.
      if (fs.id === 'browser') markFallbackSeedFile(projectId, filePath);
      existingPaths.add(filePath);
      const asset = assetFromEntry(projectId, entry);
      if (asset) added.push(asset);
    } catch {
      /* Seed figure PDFs are optional; compile will report missing assets if absent. */
    }
  }
  return added;
}

function ensureProjectFields(project: Project, paths: string[], contents: Map<string, string>): { mainFile: string | null; changed: boolean } {
  const origin = getProjectOrigin(project);
  const trust = getProjectTrust(project);
  let mainFile = project.mainFile;
  let changed = false;
  if (!mainFile || !paths.includes(mainFile)) {
    mainFile = detectMainFile(paths, contents) ?? undefined;
    if (mainFile !== project.mainFile) changed = true;
  }
  if (project.origin !== origin || project.trust !== trust || (mainFile && project.mainFile !== mainFile)) {
    useProjectStore.getState().updateProject(project.id, {
      ...(project.origin !== origin ? { origin } : {}),
      ...(project.trust !== trust ? { trust } : {}),
      ...(mainFile ? { mainFile } : {}),
    });
    changed = true;
  }
  return { mainFile: mainFile ?? null, changed };
}

/**
 * Hydrate one project from its filesystem into the document store.
 * - Text files become Documents (filesystem is authoritative for existing paths).
 * - Documents that only exist in the store (e.g. V0.1 data) are written to the
 *   filesystem instead of being dropped.
 * - Binary files become fileAssets entries.
 */
export async function hydrateProjectFiles(projectId: string): Promise<void> {
  const fs = getProjectFileSystem();
  const project = useProjectStore.getState().projects.find((item) => item.id === projectId);
  if (!project) return;
  const store = useProjectStore.getState();
  let docs = store.documents.filter((doc) => doc.projectId === projectId);
  let migratedViaImport = false;
  hydrating = true;
  try {
    let entries: ProjectFileEntry[] = [];
    try {
      entries = await fs.listFiles(projectId, { includeText: true });
    } catch {
      entries = [];
    }
    const textEntries = entries.filter((entry) => isTextKind(entry.kind));
    const existingPaths = new Set(entries.map((entry) => entry.path));

    if (entries.length === 0 && docs.length > 0) {
      // V0.1 -> V0.2 migration: write existing store documents into the FS.
      const payload: ImportFileInput[] = docs.map((doc) => ({ path: doc.path, text: doc.content }));
      try {
        await fs.importFiles(projectId, payload);
        migratedViaImport = true;
        for (const doc of docs) markSynced(doc);
        entries = await fs.listFiles(projectId, { includeText: true });
        for (const entry of entries) existingPaths.add(entry.path);
      } catch (error) {
        console.warn('[EasyTex] could not migrate documents to project filesystem:', error);
      }
    }

    const fsTextByPath = new Map<string, ProjectFileEntry>();
    for (const entry of entries) {
      if (isTextKind(entry.kind)) fsTextByPath.set(entry.path, entry);
    }

    // 1) Upsert filesystem text files into documents.
    for (const [filePath, entry] of fsTextByPath) {
      const content = entry.text ?? '';
      const existing = docs.find((doc) => doc.path === filePath);
      if (existing) {
        markSynced({ ...existing, content });
        if (existing.content !== content || existing.path !== filePath) {
          useProjectStore.getState().updateDocument(existing.id, {
            content,
            name: baseName(filePath),
            path: filePath,
            kind: documentKindForPath(filePath),
            language: documentLanguageForPath(filePath),
            updatedAt: entry.updatedAt,
          });
        }
      } else {
        const usedIds = new Set(docs.map((doc) => doc.id));
        let id = stableDocumentId(projectId, filePath);
        let suffix = 1;
        while (usedIds.has(id)) {
          id = stableDocumentId(projectId, filePath) + '-' + suffix;
          suffix += 1;
        }
        const doc: Document = {
          id,
          projectId,
          name: baseName(filePath),
          path: filePath,
          kind: documentKindForPath(filePath),
          language: documentLanguageForPath(filePath),
          content,
          updatedAt: entry.updatedAt,
          wordCount: content.split(/\s+/).filter(Boolean).length,
        };
        markSynced(doc);
        useProjectStore.getState().addDocument(doc);
        docs = [...docs, doc];
      }
    }

    // 2) Preserve store-only documents by writing them to the filesystem.
    const missing = docs.filter((doc) => !fsTextByPath.has(doc.path));
    for (const doc of missing) {
      try {
        await fs.writeFile(projectId, { path: doc.path, text: doc.content });
        existingPaths.add(doc.path);
        fsTextByPath.set(doc.path, {
          path: doc.path,
          kind: fileKindFromPath(doc.path),
          mime: 'text/plain; charset=utf-8',
          size: new Blob([doc.content]).size,
          encoding: 'utf8',
          updatedAt: new Date().toISOString(),
          text: doc.content,
        });
        markSynced(doc);
      } catch (error) {
        console.warn('[EasyTex] could not preserve local document ' + doc.path + ':', error);
      }
    }

    // 3) Ensure seed binary assets exist (figures referenced by the seed manuscript).
    const seedAssets = await ensureSeedAssets(projectId, existingPaths);
    let allEntries: ProjectFileEntry[] = [];
    try {
      allEntries = await fs.listFiles(projectId, { includeText: false });
    } catch {
      allEntries = entries;
    }
    const assets = allEntries.map((entry) => assetFromEntry(projectId, entry)).filter((item): item is ProjectFileAsset => Boolean(item));
    useProjectStore.getState().setFileAssets(projectId, assets);

    // 4) Main entry file + origin/trust metadata.
    const contents = new Map<string, string>();
    for (const [filePath, entry] of fsTextByPath) contents.set(filePath, entry.text ?? '');
    const paths = allEntries.filter((entry) => isTextKind(entry.kind)).map((entry) => entry.path);
    ensureProjectFields(project, paths, contents);
    if (seedAssets.length > 0 && assets.length === 0) {
      // assets list already refetched above; this branch is defensive.
      useProjectStore.getState().setFileAssets(projectId, seedAssets);
    }

    // 5) Client/server trust sync (local FS only; never block hydration on failure).
    //    A migration writes through POST /import, which marks server meta untrusted/imported;
    //    push the store's canonical trust so seed/created projects stay trusted while imported
    //    projects stay untrusted. Existing projects reconcile via GET meta + POST on mismatch.
    if (fs.id === 'local') {
      try {
        if (migratedViaImport) {
          const current = useProjectStore.getState().projects.find((item) => item.id === projectId);
          if (current) await pushProjectTrustMeta(projectId, getProjectTrust(current), getProjectOrigin(current));
        } else {
          await ensureProjectTrustSynced(projectId);
        }
      } catch (error) {
        console.warn('[EasyTex] project trust sync skipped for ' + projectId + ':', error);
      }
    }
  } finally {
    hydrating = false;
    docs = useProjectStore.getState().documents.filter((doc) => doc.projectId === projectId);
    for (const doc of docs) {
      if (!dirtyDocs.has(doc.id)) lastSynced.set(doc.id, doc.content);
    }
    updateDirtyRuntime();
  }
}

async function hydrateAllProjects(): Promise<void> {
  const projects = [...useProjectStore.getState().projects];
  for (const project of projects) {
    try {
      await hydrateProjectFiles(project.id);
    } catch (error) {
      console.warn('[EasyTex] failed to hydrate project ' + project.id + ':', error);
    }
  }
}

function projectHasDirty(projectId: string): boolean {
  if (dirtyDocs.size === 0) return false;
  const docs = useProjectStore.getState().documents;
  for (const doc of docs) {
    if (doc.projectId === projectId && dirtyDocs.has(doc.id)) return true;
  }
  return false;
}

function dirtyDocIdsForProject(projectId: string): string[] {
  const docs = useProjectStore.getState().documents;
  const ids: string[] = [];
  for (const doc of docs) {
    if (doc.projectId === projectId && dirtyDocs.has(doc.id)) ids.push(doc.id);
  }
  return ids;
}

function scheduleAutoSave(projectId: string): void {
  if (hydrating || !autosaveEnabled) return;
  const existing = autoSaveTimers.get(projectId);
  if (existing) clearTimeout(existing);
  autoSaveTimers.set(
    projectId,
    setTimeout(() => {
      autoSaveTimers.delete(projectId);
      void flushProjectFiles(projectId, 'auto');
    }, Math.max(250, autosaveDelay)),
  );
}

function handleStoreChange(): void {
  const state = useProjectStore.getState();
  let changed = false;
  const knownIds = new Set<string>();
  for (const doc of state.documents) {
    knownIds.add(doc.id);
    const synced = lastSynced.get(doc.id);
    if (synced === undefined) {
      if (hydrating) {
        lastSynced.set(doc.id, doc.content);
      } else if (!docIsBinary(doc)) {
        dirtyDocs.add(doc.id);
        changed = true;
        scheduleAutoSave(doc.projectId);
      }
    } else if (synced !== doc.content) {
      dirtyDocs.add(doc.id);
      changed = true;
      scheduleAutoSave(doc.projectId);
    }
  }
  for (const id of Array.from(lastSynced.keys())) {
    if (!knownIds.has(id)) {
      lastSynced.delete(id);
      dirtyDocs.delete(id);
      changed = true;
    }
  }
  for (const id of Array.from(dirtyDocs)) {
    if (!knownIds.has(id)) dirtyDocs.delete(id);
  }
  if (changed) updateDirtyRuntime();
}

function startSubscriptions(): void {
  if (!unsubscribeStore) {
    unsubscribeStore = useProjectStore.subscribe(() => handleStoreChange());
  }
  if (!unsubscribeSettings) {
    const apply = (editor: { autoSave: boolean; autoSaveDelay: number }) => {
      autosaveEnabled = editor.autoSave;
      autosaveDelay = Number.isFinite(editor.autoSaveDelay) ? editor.autoSaveDelay : 800;
    };
    apply(useAppStore.getState().settings.editor);
    unsubscribeSettings = useAppStore.subscribe((state, prev) => {
      if (state.settings.editor !== prev.settings.editor) apply(state.settings.editor);
    });
  }
}

/* ----------------------------- browser fallback reconciliation ----------------------------- */

function notifyFallbackReconcile(summary: FallbackReconcileSummary): void {
  const zh = useAppStore.getState().settings.locale === 'zh';
  const migratedCount = summary.migrated.length;
  const conflictCount = summary.conflicts.length;
  const errorCount = summary.errors.length;
  const conflictPaths = summary.conflicts.map((item) => item.conflictPath).join(', ');
  const push = useToastStore.getState().push;
  if (conflictCount > 0) {
    push({
      kind: 'warning',
      title: zh ? '已保留离线编辑冲突副本' : 'Offline edit conflicts preserved',
      description: zh
        ? conflictCount + ' 个文件在离线期间同时被本地修改：本地版本保持为最新，浏览器离线版本已另存为 ' + conflictPaths + (migratedCount > 0 ? '；另恢复 ' + migratedCount + ' 个离线编辑。' : '。')
        : conflictCount + ' file(s) changed both offline and on disk. The disk versions stay canonical and your offline versions were preserved as ' + conflictPaths + (migratedCount > 0 ? '; ' + migratedCount + ' offline edit(s) were restored.' : '.'),
    });
  } else if (migratedCount > 0) {
    push({
      kind: 'success',
      title: zh ? '已恢复浏览器回退中的离线编辑' : 'Recovered offline edits from browser fallback',
      description: zh
        ? migratedCount + ' 个文件已写回本地项目目录，可继续编译。'
        : migratedCount + ' file(s) were written back to the local project folder and are ready to compile.',
    });
  }
  if (errorCount > 0) {
    push({
      kind: 'error',
      title: zh ? '部分离线编辑未能恢复' : 'Some offline edits could not be restored',
      description: zh
        ? errorCount + ' 个文件仍保留在浏览器存储中，将在下次启动时重试。'
        : errorCount + ' file(s) remain in browser fallback storage and will be retried on next launch.',
    });
  }
}

async function applyFallbackPlan(fs: ProjectFileSystem, plan: FallbackProjectPlan, summary: FallbackReconcileSummary): Promise<void> {
  const projectId = plan.projectId;
  for (const action of plan.actions) {
    if (action.kind === 'invalid') {
      // Unusable browser record (unsupported path / missing content): drop the browser
      // copy so it cannot pin the fallback marker forever; nothing is written to disk.
      removeFallbackFile(projectId, action.path);
      summary.invalid.push({ projectId, path: action.path, reason: action.reason });
      continue;
    }
    if (action.kind === 'identical') {
      if (removeFallbackFile(projectId, action.path)) summary.identical.push({ projectId, path: action.path });
      else summary.errors.push({ projectId, path: action.path, message: 'Could not clear the browser copy after an identical-content check.' });
      continue;
    }
    if (action.kind === 'keep-disk') {
      if (removeFallbackFile(projectId, action.path)) summary.keptDisk.push({ projectId, path: action.path, reason: action.reason });
      else summary.errors.push({ projectId, path: action.path, message: 'Could not clear the auto-seeded browser copy.' });
      continue;
    }
    if (action.kind === 'migrate') {
      try {
        await fs.writeFile(projectId, fallbackContentForWrite(action.file, action.path));
        summary.migrated.push({ projectId, path: action.path, reason: action.reason });
        if (!removeFallbackFile(projectId, action.path)) {
          summary.errors.push({ projectId, path: action.path, message: 'Migrated to disk, but the browser copy could not be removed; it may be re-checked on next launch.' });
        }
      } catch (error) {
        summary.errors.push({ projectId, path: action.path, message: 'Could not write the migrated file to disk: ' + errorMessageOf(error) });
      }
      continue;
    }
    if (action.kind === 'conflict') {
      try {
        await fs.writeFile(projectId, fallbackContentForWrite(action.file, action.conflictPath));
        summary.conflicts.push({ projectId, path: action.path, conflictPath: action.conflictPath, reason: action.reason });
        if (!removeFallbackFile(projectId, action.path)) {
          summary.errors.push({ projectId, path: action.path, message: 'Conflict copy saved, but the browser copy could not be removed; it may be duplicated on next launch.' });
        }
      } catch (error) {
        summary.errors.push({ projectId, path: action.path, message: 'Could not preserve the conflict copy: ' + errorMessageOf(error) });
      }
    }
  }
}

/**
 * Reconcile browser-fallback copies with the local disk before hydration.
 * Only runs when the local adapter is active. Disk-missing/identical/disk-untouched
 * browser copies are migrated (or skipped), while conflicting edits are preserved
 * as `conflicts/browser-<stamp>/<path>` without overwriting either side. Reconciled
 * browser copies are removed; the fallback marker is cleared only once no browser
 * copies remain. Returns null when there is nothing to reconcile.
 */
export async function reconcileBrowserFallback(): Promise<FallbackReconcileSummary | null> {
  const fs = getProjectFileSystem();
  if (fs.id !== 'local') return null;

  const marker = readFallbackMarker();
  const fallbackStartedAt = marker?.startedAt ?? null;
  const sessionId = marker?.sessionId ?? null;

  // Drop empty project keys; only non-empty browser fallback projects need work.
  const dataProjects = listFallbackData();
  const withData = new Set(dataProjects.map((item) => item.projectId));
  for (const id of listFallbackProjects()) {
    if (!withData.has(id)) clearFallbackProject(id);
  }
  if (dataProjects.length === 0) {
    if (marker) clearFallbackMarker();
    return null;
  }

  const now = new Date();
  const conflictDir = fallbackConflictDir(now, sessionId);
  const summary = createFallbackReconcileSummary({
    at: now.toISOString(),
    conflictDir,
    fallbackStartedAt,
    projects: dataProjects.map((item) => item.projectId),
    totalBrowserFiles: dataProjects.reduce((total, item) => total + item.files.length, 0),
  });

  for (const project of dataProjects) {
    const projectId = project.projectId;
    let diskEntries: ProjectFileEntry[] = [];
    try {
      diskEntries = await fs.listFiles(projectId, { includeText: true });
    } catch (error) {
      summary.errors.push({ projectId, message: 'Could not list disk files: ' + errorMessageOf(error) });
      continue;
    }
    const diskByLower = new Map<string, ProjectFileEntry>();
    for (const entry of diskEntries) diskByLower.set(entry.path.toLowerCase(), entry);

    // Read the disk content for every browser path that exists on disk so the pure
    // planner can tell identical / migrated / conflict cases apart.
    const diskFiles: DiskFileInput[] = [];
    for (const browserFile of project.files) {
      const entry = diskByLower.get(browserFile.path.toLowerCase());
      if (!entry) continue;
      const record: DiskFileInput = { path: entry.path, updatedAt: entry.updatedAt };
      const kind = fileKindFromPath(entry.path);
      if (isTextKind(kind)) {
        let text = entry.text;
        if (typeof text !== 'string') {
          try {
            text = await fs.readTextFile(projectId, entry.path);
          } catch {
            text = undefined;
          }
        }
        if (typeof text === 'string') record.text = text;
      } else {
        try {
          record.base64 = await blobToBase64(await fs.readAssetBlob(projectId, entry.path));
        } catch {
          /* Unreadable disk content is treated as differing (conservative). */
        }
      }
      diskFiles.push(record);
    }

    const plan = planFallbackReconcile({
      projectId,
      browserFiles: project.files.map((file) => ({
        path: file.path,
        updatedAt: file.updatedAt,
        ...(typeof file.text === 'string' ? { text: file.text } : {}),
        ...(typeof file.base64 === 'string' ? { base64: file.base64 } : {}),
        autoSeeded: Boolean(file.seeded),
      })),
      diskFiles,
      existingPaths: [...diskEntries.map((entry) => entry.path), ...project.files.map((file) => file.path)],
      fallbackStartedAt,
      fallbackSessionId: sessionId,
      now,
      conflictDir,
    });
    await applyFallbackPlan(fs, plan, summary);
  }

  // Cleanup pass: clear reconciled browser projects and decide whether the marker can go.
  const remaining = listFallbackData();
  const remainingIds = new Set(remaining.map((item) => item.projectId));
  for (const project of dataProjects) {
    if (remainingIds.has(project.projectId)) {
      summary.retainedBrowserProjects.push(project.projectId);
    } else {
      summary.clearedBrowserProjects.push(project.projectId);
      clearFallbackProject(project.projectId);
    }
  }
  for (const id of listFallbackProjects()) {
    if (!remainingIds.has(id)) clearFallbackProject(id);
  }
  if (remaining.length === 0) {
    clearFallbackMarker();
    summary.markerCleared = true;
  }

  const notable = isFallbackReconcileNotable(summary);
  useRuntimeStore.getState().setFallbackReconcile(notable ? summary : null);
  if (notable) notifyFallbackReconcile(summary);
  return summary;
}
/**
 * Boot the file system bridge: select adapter, restore environment, hydrate
 * every project, seed assets and start autosave subscriptions.
 */
export function initializeProjectFiles(): Promise<void> {
  if (initialized) return Promise.resolve();
  if (initPromise) return initPromise;
  initPromise = (async () => {
    await useRuntimeStore.getState().initialize();
    await initializeProjectFileSystem();
    const fs = getProjectFileSystem();
    // Reconcile browser-fallback edits with disk BEFORE hydration treats disk as authoritative.
    if (fs.id === 'local') {
      try {
        await reconcileBrowserFallback();
      } catch (error) {
        console.warn('[EasyTex] browser fallback reconciliation failed:', error);
      }
    }
    await hydrateAllProjects();
    startSubscriptions();
    initialized = true;
    updateDirtyRuntime();
    emitFileSync({ type: 'saved', projectId: '', reason: 'external' });
    const env = useRuntimeStore.getState().environment;
    if (env) applyEnvironmentToSettings(env);
  })().catch((error) => {
    console.error('[EasyTex] project file initialization failed:', error);
    initialized = true;
  });
  return initPromise;
}

export function applyEnvironmentToSettings(environment: LatexEnvironment): void {
  const app = useAppStore.getState();
  const versionText = environment.distribution
    ? environment.distribution + (environment.tools.pdflatex.version ? ' · pdfTeX ' + environment.tools.pdflatex.version : '')
    : environment.canCompile
      ? 'TeX distribution detected'
      : 'No local TeX distribution detected';
  const installStatus = environment.canCompile ? 'detected' : 'missing';
  if (app.settings.latex.installStatus !== installStatus || app.settings.latex.texliveVersion !== versionText) {
    app.updateSettings({ latex: { installStatus, texliveVersion: versionText } });
  }
}

export async function ensureProjectFilesReady(): Promise<void> {
  await initializeProjectFiles();
  try {
    await initializeProjectFileSystem();
  } catch {
    /* ignore */
  }
}

/* ----------------------------- save / flush ----------------------------- */

function flushProjectFilesInternal(projectId: string, reason: 'auto' | 'manual' | 'external'): Promise<boolean> {
  const existing = flushPromises.get(projectId);
  if (existing) return existing;
  const run = (async (): Promise<boolean> => {
    await ensureProjectFilesReady();
    const timer = autoSaveTimers.get(projectId);
    if (timer) {
      clearTimeout(timer);
      autoSaveTimers.delete(projectId);
    }
    // Keep generated Smart Table mirrors consistent with the canonical marker
    // block in main.tex before writing files to disk.
    try {
      syncDerivedTableMirrors(projectId);
    } catch {
      /* ignore mirror sync errors */
    }
    const fs = getProjectFileSystem();
    const runtime = useRuntimeStore.getState();
    const ids = dirtyDocIdsForProject(projectId);
    if (ids.length === 0) {
      runtime.setFileSync({ fileSyncStatus: 'saved', dirtyFiles: dirtyDocs.size, lastSavedAt: new Date().toISOString(), fileSyncError: null });
      emitFileSync({ type: 'saved', projectId, reason });
      return true;
    }
    runtime.setFileSync({ fileSyncStatus: 'saving', dirtyFiles: dirtyDocs.size });
    let ok = true;
    let lastError = '';
    for (const id of ids) {
      const doc = useProjectStore.getState().documents.find((item) => item.id === id);
      if (!doc) {
        dirtyDocs.delete(id);
        continue;
      }
      try {
        await fs.writeFile(projectId, { path: doc.path, text: doc.content });
        lastSynced.set(doc.id, doc.content);
        dirtyDocs.delete(doc.id);
      } catch (error) {
        ok = false;
        lastError = error instanceof Error ? error.message : String(error);
        break;
      }
    }
    if (ok) {
      runtime.setFileSync({
        fileSyncStatus: 'saved',
        dirtyFiles: dirtyDocs.size,
        lastSavedAt: new Date().toISOString(),
        fileSyncError: null,
      });
      emitFileSync({ type: 'saved', projectId, reason });
    } else {
      runtime.setFileSync({ fileSyncStatus: 'error', dirtyFiles: dirtyDocs.size, fileSyncError: lastError });
      emitFileSync({ type: 'error', projectId, reason, error: lastError });
    }
    return ok;
  })();
  flushPromises.set(projectId, run);
  return run.finally(() => {
    flushPromises.delete(projectId);
  });
}

/** Flush all pending edits for a project to the filesystem (used before compile/export). */
export async function flushProjectFiles(projectId: string, reason: 'auto' | 'manual' | 'external' = 'manual'): Promise<boolean> {
  return flushProjectFilesInternal(projectId, reason);
}

/** Manual save (Ctrl+S / Save button): flush files and notify listeners (auto-compile hook). */
export async function saveProjectFilesNow(projectId: string): Promise<{ ok: boolean; error?: string }> {
  await ensureProjectFilesReady();
  const ok = await flushProjectFilesInternal(projectId, 'manual');
  return ok ? { ok: true } : { ok: false, error: useRuntimeStore.getState().fileSyncError ?? 'Save failed' };
}

/** Flush every project (used before reset/backup/export-all). */
export async function flushAllProjects(): Promise<void> {
  await ensureProjectFilesReady();
  const ids = Array.from(new Set(useProjectStore.getState().projects.map((project) => project.id)));
  for (const id of ids) await flushProjectFiles(id, 'manual');
}

/* ----------------------------- Smart Table mirror authority ----------------------------- */

export { extractTableMarkerBlocks, tableMirrorPath } from '@/lib/tableMirrors';

/**
 * main.tex marker blocks are the canonical Smart Table source that LaTeX
 * compiles. Mirror files under tables/ are one-way generated snapshots; this
 * syncs them from main.tex so manual edits to the marker block cannot leave a
 * stale mirror behind. Mirrors are never \\input-ed by the seed manuscript,
 * so there is no duplicate table in the compiled PDF.
 */
export function syncDerivedTableMirrors(projectId: string): void {
  const store = useProjectStore.getState();
  const project = store.projects.find((item) => item.id === projectId);
  if (!project) return;
  const docs = store.documents.filter((doc) => doc.projectId === projectId);
  const main = docs.find((doc) => doc.path === project.mainFile) ?? docs.find((doc) => doc.path === 'main.tex') ?? docs.find((doc) => doc.kind === 'tex');
  if (!main) return;
  const blocks = extractTableMarkerBlocks(main.content);
  for (const block of blocks) {
    const mirrorPath = tableMirrorPath(block.key);
    const mirror = docs.find((doc) => doc.path === mirrorPath);
    if (!mirror) continue;
    const nextContent = block.code + '\n';
    if (mirror.content !== nextContent) {
      store.updateDocument(mirror.id, {
        content: nextContent,
        generated: true,
        generatedFrom: 'main.tex#' + block.key,
      });
    }
  }
}

/* ----------------------------- CRUD actions ----------------------------- */

export async function createProjectFile(projectId: string, filePathInput: string, initialContent?: string): Promise<Document> {
  await ensureProjectFilesReady();
  const validation = validateProjectPath(filePathInput);
  if (!validation.ok || !validation.path) throw new Error('Invalid file path or unsupported file type.');
  const filePath = validation.path;
  const fs = getProjectFileSystem();
  const existingDocs = useProjectStore.getState().documents.filter((doc) => doc.projectId === projectId);
  if (existingDocs.some((doc) => doc.path.toLowerCase() === filePath.toLowerCase())) {
    throw new Error('A file with this path already exists: ' + filePath);
  }
  const kind = fileKindFromPath(filePath);
  if (!isTextKind(kind)) throw new Error('Only text files can be created from the editor. Import images/PDF assets instead.');
  const now = new Date().toISOString();
  const content = initialContent ?? (kind === 'tex' ? '% ' + baseName(filePath) + ' — created in EasyTex\n' : '');
  await fs.writeFile(projectId, { path: filePath, text: content });
  const usedIds = new Set(useProjectStore.getState().documents.map((doc) => doc.id));
  let id = stableDocumentId(projectId, filePath);
  let suffix = 1;
  while (usedIds.has(id)) {
    id = stableDocumentId(projectId, filePath) + '-' + suffix;
    suffix += 1;
  }
  const doc: Document = {
    id,
    projectId,
    name: baseName(filePath),
    path: filePath,
    kind: documentKindForPath(filePath),
    language: documentLanguageForPath(filePath),
    content,
    updatedAt: now,
    wordCount: content.split(/\s+/).filter(Boolean).length,
  };
  markSynced(doc);
  useProjectStore.getState().addDocument(doc);
  const project = useProjectStore.getState().projects.find((item) => item.id === projectId);
  if (project && !project.mainFile && kind === 'tex') {
    useProjectStore.getState().updateProject(projectId, { mainFile: filePath });
  }
  useRuntimeStore.getState().setFileSync({ dirtyFiles: dirtyDocs.size, fileSyncStatus: 'saved', lastSavedAt: now });
  return doc;
}

export async function renameProjectFile(projectId: string, documentId: string, nextPathInput: string): Promise<Document> {
  await ensureProjectFilesReady();
  await flushProjectFiles(projectId, 'manual');
  const validation = validateProjectPath(nextPathInput);
  if (!validation.ok || !validation.path) throw new Error('Invalid target path or unsupported file type.');
  const nextPath = validation.path;
  const store = useProjectStore.getState();
  const doc = store.documents.find((item) => item.id === documentId && item.projectId === projectId);
  if (!doc) throw new Error('Document not found.');
  if (doc.path === nextPath) return doc;
  if (store.documents.some((item) => item.projectId === projectId && item.id !== documentId && item.path.toLowerCase() === nextPath.toLowerCase())) {
    throw new Error('A file already exists at ' + nextPath);
  }
  const fs = getProjectFileSystem();
  await fs.renameFile(projectId, doc.path, nextPath);
  const project = store.projects.find((item) => item.id === projectId);
  const wasMain = project?.mainFile === doc.path || (!project?.mainFile && doc.path === 'main.tex');
  store.updateDocument(documentId, {
    path: nextPath,
    name: baseName(nextPath),
    kind: documentKindForPath(nextPath),
    language: documentLanguageForPath(nextPath),
  });
  const nextDoc = useProjectStore.getState().documents.find((item) => item.id === documentId) as Document;
  markSynced(nextDoc);
  if (wasMain) {
    store.updateProject(projectId, { mainFile: nextPath });
    // Keep the tab id stable but the main file label non-closable on next open.
  }
  // If a Smart Table mirror was moved, update generated metadata; nothing else to do.
  return nextDoc;
}

export async function deleteProjectFile(projectId: string, documentId: string): Promise<void> {
  await ensureProjectFilesReady();
  await flushProjectFiles(projectId, 'manual');
  const store = useProjectStore.getState();
  const doc = store.documents.find((item) => item.id === documentId && item.projectId === projectId);
  if (!doc) throw new Error('Document not found.');
  const fs = getProjectFileSystem();
  await fs.deleteFile(projectId, doc.path);
  lastSynced.delete(documentId);
  dirtyDocs.delete(documentId);
  store.deleteDocument(documentId);
  // Close tabs that point at the deleted file.
  const app = useAppStore.getState();
  const tabs = app.editorTabs[projectId] ?? [];
  for (const tab of tabs) {
    if (tab.kind === 'file' && tab.fileId === documentId) {
      const fallback = tabs.find((item) => item.id !== tab.id);
      app.closeEditorTab(projectId, tab.id, fallback ?? { id: 'layout', kind: 'layout', closable: true });
    }
  }
  const project = useProjectStore.getState().projects.find((item) => item.id === projectId);
  if (project && project.mainFile === doc.path) {
    const remaining = useProjectStore.getState().documents.filter((item) => item.projectId === projectId);
    const nextMain = detectMainFile(remaining.map((item) => item.path), new Map(remaining.map((item) => [item.path, item.content])));
    useProjectStore.getState().updateProject(projectId, { mainFile: nextMain ?? undefined });
  }
  updateDirtyRuntime();
}

export async function setProjectMainFile(projectId: string, documentId: string): Promise<void> {
  const docs = useProjectStore.getState().documents;
  const doc = docs.find((item) => item.id === documentId && item.projectId === projectId);
  if (!doc) throw new Error('Document not found.');
  if (!/\.tex$/i.test(doc.path)) throw new Error('The main entry file must be a .tex file.');
  useProjectStore.getState().updateProject(projectId, { mainFile: doc.path });
  if (useAppStore.getState().editorTabs[projectId]) {
    ensureProjectEditorTabs(projectId);
  }
}

export async function importAssetFile(projectId: string, file: { name: string; bytes: Uint8Array; mime?: string }, targetDir = ''): Promise<ProjectFileAsset> {
  await ensureProjectFilesReady();
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]+/g, '-');
  const path = targetDir ? targetDir.replace(/\/+$/, '') + '/' + safeName : safeName;
  const validation = validateProjectPath(path);
  if (!validation.ok || !validation.path) throw new Error('Unsupported asset type: ' + file.name);
  if (isTextKind(fileKindFromPath(validation.path))) {
    // Text files are imported as documents instead.
    throw new Error('Use importProjectFiles for text files.');
  }
  const fs = getProjectFileSystem();
  const entry = await fs.writeFile(projectId, { path: validation.path, base64: toBase64(file.bytes), mime: file.mime });
  const asset = assetFromEntry(projectId, entry);
  if (!asset) throw new Error('Unsupported asset type.');
  useProjectStore.getState().addFileAsset(asset);
  return asset;
}

export async function deleteProjectAsset(projectId: string, filePath: string): Promise<void> {
  await ensureProjectFilesReady();
  const fs = getProjectFileSystem();
  await fs.deleteFile(projectId, filePath);
  useProjectStore.getState().deleteFileAsset(projectId, filePath);
}

export async function renameProjectAsset(projectId: string, fromPath: string, toPathInput: string): Promise<ProjectFileAsset> {
  await ensureProjectFilesReady();
  const validation = validateProjectPath(toPathInput);
  if (!validation.ok || !validation.path) throw new Error('Invalid target path or unsupported file type.');
  const fs = getProjectFileSystem();
  const entry = await fs.renameFile(projectId, fromPath, validation.path);
  const asset = assetFromEntry(projectId, entry);
  if (!asset) throw new Error('Target path is not an asset type.');
  const store = useProjectStore.getState();
  store.deleteFileAsset(projectId, fromPath);
  store.addFileAsset(asset);
  return asset;
}

export async function readProjectAssetBlob(projectId: string, filePath: string): Promise<Blob> {
  await ensureProjectFilesReady();
  return getProjectFileSystem().readAssetBlob(projectId, filePath);
}

export async function readProjectText(projectId: string, filePath: string): Promise<string> {
  await ensureProjectFilesReady();
  return getProjectFileSystem().readTextFile(projectId, filePath);
}


/**
 * Mirror the server's POST /import trust policy in the client store: importing
 * files into an existing project marks it untrusted/imported, then syncs the
 * server meta (best-effort). Browser fallback has no server meta; the store is
 * still marked so a later local boot records untrusted/imported.
 */
async function markProjectImported(projectId: string): Promise<void> {
  const store = useProjectStore.getState();
  const project = store.projects.find((item) => item.id === projectId);
  if (project && (project.trust !== 'untrusted' || project.origin !== 'imported')) {
    store.updateProject(projectId, { trust: 'untrusted', origin: 'imported' });
  }
  await syncProjectTrust(projectId);
}

/**
 * Import arbitrary raw files (from file/folder/zip pickers) into an existing
 * project: writes all supported files to the filesystem, upserts Documents for
 * text files and fileAssets for binary files, and updates the main entry when
 * it was previously unset.
 */
export async function importRawFilesIntoProject(
  projectId: string,
  files: RawImportFile[],
): Promise<{ imported: ProjectFileEntry[]; skipped: Array<{ path: string; reason: string }>; docs: Document[]; assets: ProjectFileAsset[] }> {
  await ensureProjectFilesReady();
  await flushProjectFiles(projectId, 'manual');
  const fs = getProjectFileSystem();
  const normalized = stripCommonRoot(files, false);
  const payload = rawFilesToImportPayload(normalized);
  const result = await fs.importFiles(projectId, payload);
  // POST /import marks server meta untrusted/imported; mirror that in the store and sync
  // the server meta (best-effort) so importing into a trusted project requires re-confirmation.
  await markProjectImported(projectId);
  const rawTextByPath = new Map<string, string>();
  for (const raw of normalized) {
    const v = validateProjectPath(raw.path);
    if (v.ok && v.path && isTextKind(fileKindFromPath(v.path))) rawTextByPath.set(v.path, raw.text ?? '');
  }
  const store = useProjectStore.getState();
  const docsOut: Document[] = [];
  const assetsOut: ProjectFileAsset[] = [];
  for (const entry of result.imported) {
    if (isTextKind(entry.kind)) {
      const content = rawTextByPath.get(entry.path) ?? '';
      const existingDocs = useProjectStore.getState().documents.filter((doc) => doc.projectId === projectId);
      const existing = existingDocs.find((doc) => doc.path === entry.path);
      if (existing) {
        markSynced({ ...existing, content });
        useProjectStore.getState().updateDocument(existing.id, {
          content,
          name: baseName(entry.path),
          kind: documentKindForPath(entry.path),
          language: documentLanguageForPath(entry.path),
          updatedAt: entry.updatedAt,
        });
        docsOut.push({ ...existing, content });
      } else {
        const usedIds = new Set(useProjectStore.getState().documents.map((doc) => doc.id));
        let id = stableDocumentId(projectId, entry.path);
        let suffix = 1;
        while (usedIds.has(id)) {
          id = stableDocumentId(projectId, entry.path) + '-' + suffix;
          suffix += 1;
        }
        const doc: Document = {
          id,
          projectId,
          name: baseName(entry.path),
          path: entry.path,
          kind: documentKindForPath(entry.path),
          language: documentLanguageForPath(entry.path),
          content,
          updatedAt: entry.updatedAt,
          wordCount: content.split(/\s+/).filter(Boolean).length,
        };
        markSynced(doc);
        useProjectStore.getState().addDocument(doc);
        docsOut.push(doc);
      }
    } else {
      const asset = assetFromEntry(projectId, entry);
      if (asset) {
        useProjectStore.getState().addFileAsset(asset);
        assetsOut.push(asset);
      }
    }
  }
  // Update main entry if unset or missing.
  const project = useProjectStore.getState().projects.find((item) => item.id === projectId);
  const allDocs = useProjectStore.getState().documents.filter((doc) => doc.projectId === projectId);
  const paths = allDocs.map((doc) => doc.path);
  if (project && (!project.mainFile || !paths.includes(project.mainFile))) {
    const nextMain = detectMainFile(paths, new Map(allDocs.map((doc) => [doc.path, doc.content])));
    if (nextMain) useProjectStore.getState().updateProject(projectId, { mainFile: nextMain });
  }
  updateDirtyRuntime();
  void store;
  return { imported: result.imported, skipped: result.skipped, docs: docsOut, assets: assetsOut };
}

/* ----------------------------- export / import ----------------------------- */

export async function exportProjectArchive(projectId: string): Promise<{ filename: string; count: number }> {
  await ensureProjectFilesReady();
  const ok = await flushProjectFiles(projectId, 'manual');
  if (!ok) throw new Error(useRuntimeStore.getState().fileSyncError ?? 'Could not save project before export.');
  const project = useProjectStore.getState().projects.find((item) => item.id === projectId);
  const fs = getProjectFileSystem();
  const { filename, blob } = await fs.exportZip(projectId, project?.name ?? projectId);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return { filename, count: useProjectStore.getState().fileAssets.filter((asset) => asset.projectId === projectId).length + useProjectStore.getState().documents.filter((doc) => doc.projectId === projectId).length };
}

export interface RawImportFile {
  path: string;
  bytes?: Uint8Array;
  text?: string;
}

/** Normalize browser File objects (file picker or folder picker) into import payloads. */
export async function readBrowserFiles(fileList: File[] | FileList, options?: { stripRoot?: boolean }): Promise<RawImportFile[]> {
  const files = Array.from(fileList);
  const raw: RawImportFile[] = [];
  for (const file of files) {
    const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    const path = relative.replace(/\\/g, '/');
    const kind = fileKindFromPath(path);
    if (isTextKind(kind)) {
      raw.push({ path, text: await file.text(), bytes: undefined });
    } else {
      raw.push({ path, bytes: new Uint8Array(await file.arrayBuffer()) });
    }
  }
  return stripCommonRoot(raw, options?.stripRoot ?? true);
}

export function stripCommonRoot(files: RawImportFile[], enabled = true): RawImportFile[] {
  if (!enabled || files.length === 0) return files;
  const firstSegments = new Set(files.map((file) => (file.path.includes('/') ? file.path.split('/')[0] : '')));
  if (firstSegments.size !== 1 || firstSegments.has('')) return files;
  const root = Array.from(firstSegments)[0];
  // Only strip if every path is inside the folder and something remains.
  const stripped = files.map((file) => ({ ...file, path: file.path.slice(root.length + 1) })).filter((file) => file.path.length > 0);
  return stripped.length > 0 ? stripped : files;
}

/** Unpack a .zip archive selected by the user into raw import files. */
export async function readZipArchive(file: File): Promise<RawImportFile[]> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const entries = unzipSync(bytes);
  const raw: RawImportFile[] = [];
  for (const [rawPath, data] of Object.entries(entries)) {
    if (rawPath.endsWith('/')) continue;
    const path = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!isSupportedProjectPath(path)) continue;
    if (path.startsWith('__MACOSX/') || path.endsWith('.DS_Store')) continue;
    if (isTextKind(fileKindFromPath(path))) raw.push({ path, text: strFromU8(data) });
    else raw.push({ path, bytes: data });
  }
  return stripCommonRoot(raw, true);
}

export function rawFilesToImportPayload(files: RawImportFile[]): ImportFileInput[] {
  return files.map((file) => {
    if (file.bytes) return { path: file.path, base64: toBase64(file.bytes) };
    return { path: file.path, text: file.text ?? '' };
  });
}

export interface ProjectImportOptions {
  name: string;
  projectId?: string;
  title?: string;
  field?: string;
  venue?: string;
  venueId?: string;
  description?: string;
  origin?: 'created' | 'imported' | 'seed';
  trust?: 'trusted' | 'untrusted';
  deadline?: string;
}

/**
 * Import a nested LaTeX project (from folder/ZIP/paste) into the active
 * filesystem adapter. Preserves directory structure, creates Documents for
 * text files and fileAssets for images/PDF; detects the main entry when
 * possible. Returns the created project + documents.
 */
export async function importProjectFromRawFiles(
  files: RawImportFile[],
  options: ProjectImportOptions,
): Promise<{ project: Project; documents: Document[]; assets: ProjectFileAsset[]; skipped: Array<{ path: string; reason: string }> }> {
  await ensureProjectFilesReady();
  const fs = getProjectFileSystem();
  const projectId = options.projectId ?? uid('proj');
  const now = new Date().toISOString();
  const origin = options.origin ?? 'imported';
  const trust = options.trust ?? (origin === 'imported' ? 'untrusted' : 'trusted');

  const payload = rawFilesToImportPayload(files);
  // Add text docs only for supported text files; binary assets are handled via FS.
  const textByPath = new Map<string, string>();
  for (const raw of files) {
    const v = validateProjectPath(raw.path);
    if (!v.ok || !v.path) continue;
    if (isTextKind(fileKindFromPath(v.path))) textByPath.set(v.path, raw.text ?? '');
  }

  let mainFile = detectMainFile(Array.from(textByPath.keys()), textByPath);
  const extraPayload: ImportFileInput[] = [];
  if (!mainFile) {
    // Ensure a compilable entry exists when importing folders with no .tex.
    const fallbackMain = ['\\documentclass{article}', '\\begin{document}', 'Imported project — no LaTeX entry was detected; write your paper here.', '\\end{document}', ''].join('\n');
    mainFile = 'main.tex';
    textByPath.set('main.tex', fallbackMain);
    extraPayload.push({ path: 'main.tex', text: fallbackMain });
  }
  // Ensure a minimal references.bib exists if the main file references one.
  const mainContent = textByPath.get(mainFile) ?? '';
  const bibMatch = /\\bibliography\{([^}]+)\}/.exec(mainContent);
  if (bibMatch) {
    const bibBase = bibMatch[1].split(',')[0].trim();
    const bibPath = bibBase.endsWith('.bib') ? bibBase : bibBase + '.bib';
    if (!textByPath.has(bibPath)) {
      const emptyBib = '% References for ' + (options.name || 'imported project') + '\n';
      textByPath.set(bibPath, emptyBib);
      extraPayload.push({ path: bibPath, text: emptyBib });
    }
  }

  const importedFiles = await fs.importFiles(projectId, [...payload, ...extraPayload]);
  const skipped = importedFiles.skipped;
  const title = options.title?.trim() || extractTexTitle(mainContent) || options.name.trim() || 'Imported LaTeX Project';
  const mainDocContent = textByPath.get(mainFile) ?? '';
  const words = mainDocContent.split(/\s+/).filter(Boolean).length;
  const project: Project = {
    id: projectId,
    name: options.name.trim() || title,
    title,
    description: options.description?.trim() || 'Imported LaTeX project with local files.',
    field: options.field ?? 'computer-vision',
    targetVenue: options.venue ?? 'Not set',
    targetVenueId: options.venueId,
    status: 'writing',
    progress: Math.min(90, Math.max(8, Math.round((words / 6000) * 100))),
    wordCount: words,
    targetWords: Math.max(3000, Math.ceil(words / 500) * 500),
    color: '#6b9bff',
    createdAt: now,
    updatedAt: now,
    deadline: options.deadline || undefined,
    tags: origin === 'imported' ? ['imported'] : [],
    collaborators: [{ id: 'c-owner', name: 'Lin Chen', initials: 'LC', color: '#5b8def', role: '第一作者' }],
    template: 'imported',
    lastOpenedAt: now,
    mainFile,
    origin,
    trust,
  };
  const documents: Document[] = [];
  const usedIds = new Set<string>();
  for (const [filePath, content] of textByPath) {
    let id = stableDocumentId(projectId, filePath);
    let suffix = 1;
    while (usedIds.has(id)) {
      id = stableDocumentId(projectId, filePath) + '-' + suffix;
      suffix += 1;
    }
    usedIds.add(id);
    documents.push({
      id,
      projectId,
      name: baseName(filePath),
      path: filePath,
      kind: documentKindForPath(filePath),
      language: documentLanguageForPath(filePath),
      content,
      updatedAt: now,
      wordCount: content.split(/\s+/).filter(Boolean).length,
    });
  }
  // Assets from the filesystem listing.
  const allEntries = await fs.listFiles(projectId, { includeText: false });
  const assets = allEntries.map((entry) => assetFromEntry(projectId, entry)).filter((item): item is ProjectFileAsset => Boolean(item));
  // Seed figure PDFs for seed projects (e.g. GeoAnchor reset/import).
  const existingPaths = new Set(allEntries.map((entry) => entry.path));
  const seedAssets = SEED_ASSET_PATHS[projectId] ? await ensureSeedAssets(projectId, existingPaths) : [];
  const finalAssets = seedAssets.length ? [...assets, ...seedAssets] : assets;

  // Commit into stores.
  const store = useProjectStore.getState();
  store.addProject(project);
  for (const doc of documents) {
    markSynced(doc);
    store.addDocument(doc);
  }
  store.setFileAssets(projectId, finalAssets);
  // Imported projects start untrusted; make sure the server meta records untrusted/imported
  // even if the server import endpoint predates project metadata (best-effort).
  await ensureProjectTrustSynced(project.id);
  return { project, documents, assets: finalAssets, skipped };
}


/**
 * Commit a newly created project bundle (new project / template) into stores
 * and the filesystem adapter, then open its main entry in the editor.
 */
export async function commitNewProject(
  project: Project,
  documents: Document[],
  options?: { origin?: Project['origin']; trust?: Project['trust']; extraFiles?: RawImportFile[]; openInEditor?: boolean },
): Promise<{ project: Project; documents: Document[] }> {
  await ensureProjectFilesReady();
  const fs = getProjectFileSystem();
  const origin = options?.origin ?? project.origin ?? 'created';
  const trust = options?.trust ?? project.trust ?? 'trusted';
  let docs = [...documents];
  let mainFile = project.mainFile ?? detectMainFile(docs.map((d) => d.path), new Map(docs.map((d) => [d.path, d.content]))) ?? 'main.tex';
  if (!docs.some((doc) => doc.path === mainFile)) {
    const fallback: Document = {
      id: stableDocumentId(project.id, 'main.tex'),
      projectId: project.id,
      name: 'main.tex',
      path: 'main.tex',
      kind: 'tex',
      language: 'latex',
      content: ['\\documentclass{article}', '\\begin{document}', 'Start writing here.', '\\end{document}', ''].join('\n'),
      updatedAt: new Date().toISOString(),
    };
    docs = [fallback, ...docs];
    mainFile = 'main.tex';
  }
  const payload: ImportFileInput[] = [
    ...docs.map((doc) => ({ path: doc.path, text: doc.content })),
    ...(options?.extraFiles ?? []).map((file) => (file.bytes ? { path: file.path, base64: toBase64(file.bytes) } : { path: file.path, text: file.text ?? '' })),
  ];
  await fs.importFiles(project.id, payload);
  const allEntries = await fs.listFiles(project.id, { includeText: false });
  const assets = allEntries.map((entry) => assetFromEntry(project.id, entry)).filter((item): item is ProjectFileAsset => Boolean(item));
  const finalProject: Project = {
    ...project,
    mainFile,
    origin,
    trust,
    updatedAt: new Date().toISOString(),
  };
  const store = useProjectStore.getState();
  store.addProject(finalProject);
  for (const doc of docs) {
    markSynced(doc);
    store.addDocument(doc);
  }
  store.setFileAssets(project.id, assets);
  updateDirtyRuntime();
  // Creating a project writes files through POST /import (server meta untrusted/imported);
  // push the intended trust (seed/created/template stay trusted) so the new project is not
  // mistaken for an external import. Best-effort; never blocks project creation.
  await pushProjectTrustMeta(project.id, trust, origin);
  if (options?.openInEditor !== false) {
    activateProjectInEditor(project.id, docs, mainFile);
  }
  return { project: finalProject, documents: docs };
}

function extractTexTitle(tex: string): string | undefined {
  const match = /\\title(?:\[[^\]]*\])?\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/.exec(tex);
  if (!match) return undefined;
  return match[1].replace(/\\[a-zA-Z]+\s*/g, '').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim() || undefined;
}

/** Make a freshly imported/created project active in the editor. */
export function activateProjectInEditor(projectId: string, documents: Document[], mainFile?: string): void {
  const project = useProjectStore.getState().projects.find((item) => item.id === projectId);
  const main = documents.find((doc) => doc.path === mainFile) ?? documents.find((doc) => doc.path === 'main.tex') ?? documents.find((doc) => doc.kind === 'tex') ?? documents[0];
  const app = useAppStore.getState();
  app.setActiveProject(projectId);
  app.setActiveModule('editor');
  useEditorStore.getState().resetTransient();
  useEditorStore.getState().resetCompile();
  app.setEditorUi({ ...useAppStore.getState().editorUi, mode: 'split', previewMode: 'auto', compileOpen: false });
  if (main) {
    const tabId = 'file:' + main.id;
    app.ensureEditorTabs(projectId, [{ id: tabId, kind: 'file', fileId: main.id, closable: false }], tabId);
    app.openEditorTab(projectId, { id: tabId, kind: 'file', fileId: main.id, closable: false }, { activate: true });
  } else if (project) {
    ensureProjectEditorTabs(projectId);
  }
  useProjectStore.getState().updateProject(projectId, { lastOpenedAt: new Date().toISOString() });
}

/** Import raw files into an existing empty project (used by project dialogs). */
export async function importFilesIntoExistingProject(projectId: string, files: RawImportFile[]): Promise<ImportFilesResult> {
  await ensureProjectFilesReady();
  const fs = getProjectFileSystem();
  const result = await fs.importFiles(projectId, rawFilesToImportPayload(files));
  await markProjectImported(projectId);
  return result;
}

/** Remove a project's local files + build cache (used when deleting/resetting projects). */
export async function purgeProjectFiles(projectId: string): Promise<void> {
  await ensureProjectFilesReady();
  try {
    await getProjectFileSystem().deleteProject(projectId);
  } catch {
    /* ignore */
  }
  // Deleting a project must also drop any stale browser-fallback copies so a later
  // local boot cannot resurrect its offline edits.
  clearFallbackProject(projectId);
  if (!hasFallbackData()) clearFallbackMarker();
  const docs = useProjectStore.getState().documents.filter((doc) => doc.projectId === projectId);
  for (const doc of docs) {
    lastSynced.delete(doc.id);
    dirtyDocs.delete(doc.id);
  }
  const timer = autoSaveTimers.get(projectId);
  if (timer) {
    clearTimeout(timer);
    autoSaveTimers.delete(projectId);
  }
}


/** Clear filesystem projects + build caches before resetting the demo dataset. */
export async function resetProjectFilesForDemo(): Promise<void> {
  await ensureProjectFilesReady();
  // Reset is a clean slate: drop any browser-fallback copies / marker so old offline
  // edits cannot be reconciled back into the fresh demo projects.
  clearFallbackData();
  useRuntimeStore.getState().setFallbackReconcile(null);
  const ids = Array.from(
    new Set([
      ...useProjectStore.getState().projects.map((project) => project.id),
      ...useProjectStore.getState().fileAssets.map((asset) => asset.projectId),
    ]),
  );
  for (const id of ids) {
    try {
      await purgeProjectFiles(id);
    } catch {
      /* ignore individual project cleanup failures */
    }
  }
  lastSynced.clear();
  dirtyDocs.clear();
  for (const timer of autoSaveTimers.values()) clearTimeout(timer);
  autoSaveTimers.clear();
  useEditorStore.getState().resetCompile();
  updateDirtyRuntime();
}

/** Re-hydrate the seed projects into the filesystem after resetting stores. */
export async function rehydrateProjectFilesAfterReset(): Promise<void> {
  lastSynced.clear();
  dirtyDocs.clear();
  await hydrateAllProjects();
  updateDirtyRuntime();
  useEditorStore.getState().resetCompile();
}

/** Utility used by the Diagnostics panel / SyncTeX to resolve doc ids by path. */
export function findDocumentByPath(projectId: string, filePath: string): Document | undefined {
  const docs = useProjectStore.getState().documents;
  return docs.find((doc) => doc.projectId === projectId && doc.path === filePath);
}

export function getProjectDiagnostics(): LatexDiagnostic[] {
  return useEditorStore.getState().compile.diagnostics;
}

export function toastFileError(title: string, error: unknown): void {
  useToastStore.getState().push({
    kind: 'error',
    title,
    description: error instanceof Error ? error.message : String(error),
  });
}
