import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ChangeEvent, type ReactNode } from 'react';
import {
  ArrowUpRight,
  Braces,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleDot,
  CloudOff,
  Code2,
  Eye,
  FileArchive,
  FileCode2,
  FileImage,
  FilePlus2,
  FileText,
  FileUp,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderUp,
  HardDrive,
  Image as ImageIcon,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  Star,
  Trash2,
  TriangleAlert,
  Upload,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Document, ProjectFileAsset } from '@/types';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useRuntimeStore } from '@/store/useRuntimeStore';
import { toastError, toastSuccess, toastWarning } from '@/store/useToastStore';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { openDocumentTab } from '@/lib/navigation';
import { findMainDocument } from '@/lib/sourceInsert';
import { IconButton } from '@/components/ui';
import {
  createProjectFile,
  deleteProjectAsset,
  deleteProjectFile,
  ensureProjectFilesReady,
  exportProjectArchive,
  importRawFilesIntoProject,
  readBrowserFiles,
  readZipArchive,
  renameProjectAsset,
  renameProjectFile,
  setProjectMainFile,
  subscribeFileSync,
  type RawImportFile,
} from '@/lib/projectFiles';
import { AssetPreviewModal } from './file-explorer/AssetPreviewModal';
import {
  DeleteFileModal,
  NewFileModal,
  RenameFileModal,
  type DeleteTargetInfo,
  type RenameTarget,
} from './file-explorer/FileDialogs';
import { FloatingPanel } from './file-explorer/FloatingPanel';
import {
  ancestorFolders,
  buildFileTree,
  dirOfPath,
  findAssetReferences,
  formatFileSize,
  isGeneratedDoc,
  isMainTexPath,
  loadCollapsedFolders,
  saveCollapsedFolders,
  skipReasonKey,
  type FileEntryIconKind,
  type FileTreeFolder,
  type FileTreeLeaf,
  type FileTreeNode,
} from './file-explorer/model';
import './files.css';

/* ============================================================
 * ProjectFileExplorer — real project file tree for the Editor
 * sidebar (V0.2).
 *
 * - Nested tree of text Documents + binary fileAssets (arbitrary
 *   depth), folders collapsed state persisted per project.
 * - Header actions: new file, import (files / folder / ZIP), export
 *   ZIP. Hidden file inputs carry stable test ids for E2E.
 * - Row action menu: open/preview, set main entry, rename/move,
 *   delete; modals use the shared Modal/Button primitives.
 * - Asset preview modal (image / SVG via img, PDF via iframe)
 *   with blob object URLs always revoked on close/change.
 * - Sync + storage indicators from useRuntimeStore.
 *
 * All file IO goes through lib/projectFiles.ts (never services
 * directly, never localStorage for file contents).
 * ============================================================ */

type TFn = ReturnType<typeof useI18n>['t'];
type ImportSource = 'files' | 'folder' | 'zip';
type BusyKind = 'import' | 'export';

interface MenuState {
  key: string;
  anchor: HTMLElement;
}

interface ImportState {
  anchor: HTMLElement;
}

type RenameState = { kind: 'doc'; docId: string; path: string } | { kind: 'asset'; path: string };
type DeleteState = { kind: 'doc'; docId: string; path: string } | { kind: 'asset'; path: string };

const FILE_ICONS: Record<FileEntryIconKind, LucideIcon> = {
  tex: FileCode2,
  bib: Braces,
  md: FileText,
  code: Code2,
  text: FileText,
  image: ImageIcon,
  pdf: FileText,
  svg: FileImage,
};

const IMPORT_ACCEPT = '.tex,.bib,.cls,.sty,.bst,.md,.txt,.png,.jpg,.jpeg,.pdf,.svg';

const IMPORT_OPTIONS: Array<{
  id: ImportSource;
  icon: LucideIcon;
  labelKey: string;
  labelFallback: string;
  hintKey: string;
  hintFallback: string;
}> = [
  {
    id: 'files',
    icon: FileUp,
    labelKey: 'files.import.files',
    labelFallback: 'Choose files',
    hintKey: 'files.import.filesHint',
    hintFallback: 'Multi-select .tex .bib .cls .sty .bst .md .txt and images / PDF / SVG',
  },
  {
    id: 'folder',
    icon: FolderUp,
    labelKey: 'files.import.folder',
    labelFallback: 'Import folder',
    hintKey: 'files.import.folderHint',
    hintFallback: 'Keeps subfolders; top-level folder is stripped',
  },
  {
    id: 'zip',
    icon: FileArchive,
    labelKey: 'files.import.zip',
    labelFallback: 'Import ZIP',
    hintKey: 'files.import.zipHint',
    hintFallback: 'Extract a project archive into this project',
  },
];

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '');
}

function formatClock(iso: string | null, locale: 'zh' | 'en'): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return date.toLocaleTimeString(locale === 'zh' ? 'zh-CN' : 'en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return date.toLocaleTimeString();
  }
}

function skipSample(t: TFn, skipped: Array<{ path: string; reason: string }>): string {
  const sample = skipped
    .slice(0, 3)
    .map((item) => item.path + ' (' + t(skipReasonKey(item.reason), undefined, item.reason) + ')')
    .join(', ');
  return sample + (skipped.length > 3 ? ' …' : '');
}

export function ProjectFileExplorer() {
  const { t, locale } = useI18n();
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const editorTabs = useAppStore((s) => s.editorTabs);
  const editorActiveTab = useAppStore((s) => s.editorActiveTab);
  const projects = useProjectStore((s) => s.projects);
  const documents = useProjectStore((s) => s.documents);
  const fileAssets = useProjectStore((s) => s.fileAssets);
  const fileSyncStatus = useRuntimeStore((s) => s.fileSyncStatus);
  const dirtyFiles = useRuntimeStore((s) => s.dirtyFiles);
  const lastSavedAt = useRuntimeStore((s) => s.lastSavedAt);
  const fileSyncError = useRuntimeStore((s) => s.fileSyncError);
  const fileSystemKind = useRuntimeStore((s) => s.fileSystemKind);
  const fallbackReconcile = useRuntimeStore((s) => s.fallbackReconcile);

  /* ----------------------------- derived project data ----------------------------- */
  const project = useMemo(() => projects.find((item) => item.id === activeProjectId) ?? null, [projects, activeProjectId]);
  const projectDocs = useMemo(() => documents.filter((doc) => doc.projectId === activeProjectId), [documents, activeProjectId]);
  const projectAssets = useMemo(() => fileAssets.filter((asset) => asset.projectId === activeProjectId), [fileAssets, activeProjectId]);
  const projectMainFile = project?.mainFile;
  const mainDoc = useMemo(
    () => findMainDocument(activeProjectId, projectDocs),
    // projectMainFile is a dependency so the outline/main badge update when the main entry changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeProjectId, projectDocs, projectMainFile],
  );
  const mainDocId = mainDoc && isMainTexPath(mainDoc.path) ? mainDoc.id : null;
  const mainPath = projectMainFile ?? mainDoc?.path ?? null;
  const tree = useMemo(() => buildFileTree(projectDocs, projectAssets, mainDocId), [projectDocs, projectAssets, mainDocId]);
  const totalFiles = projectDocs.length + projectAssets.length;
  const existingPaths = useMemo(
    () => [...projectDocs.map((doc) => doc.path), ...projectAssets.map((asset) => asset.path)],
    [projectDocs, projectAssets],
  );
  const activeTabs = editorTabs[activeProjectId] ?? [];
  const activeTab = activeTabs.find((tab) => tab.id === editorActiveTab[activeProjectId]);
  const activeFileId = activeTab?.kind === 'file' ? activeTab.fileId ?? null : null;

  // Browser-fallback reconciliation feedback (migrated/conflicts are set once per boot by
  // lib/projectFiles.reconcileBrowserFallback; conflicts are preserved as conflicts/browser-* copies).
  const projectReconcileConflicts = useMemo(
    () => (fallbackReconcile ? fallbackReconcile.conflicts.filter((item) => item.projectId === activeProjectId) : []),
    [fallbackReconcile, activeProjectId],
  );
  const projectReconcileErrors = useMemo(
    () => (fallbackReconcile ? fallbackReconcile.errors.filter((item) => item.projectId === activeProjectId) : []),
    [fallbackReconcile, activeProjectId],
  );

  /* ----------------------------- storage + sync indicators ----------------------------- */
  const storageKind = fileSystemKind;
  const storageLabel =
    storageKind === 'local'
      ? t('files.storage.local', undefined, 'Local files')
      : t('files.storage.browser', undefined, 'Browser storage (fallback)');
  const storageHint =
    storageKind === 'local'
      ? t('files.storage.localHint', undefined, 'Files are stored in the local project folder and can be compiled with real LaTeX.')
      : t('files.storage.browserHint', undefined, 'Local service unavailable; files live in browser localStorage and cannot be compiled. Export a ZIP backup.');
  const StorageIcon = storageKind === 'local' ? HardDrive : CloudOff;

  const syncView = useMemo(() => {
    if (fileSyncStatus === 'error') {
      const detail = fileSyncError || t('files.sync.errorFallback', undefined, 'Unknown error');
      return {
        status: 'error' as const,
        label: t('files.sync.error', undefined, 'Save failed'),
        title: t('files.sync.errorHint', { error: detail }, 'Save failed: ' + detail),
        icon: CircleAlert,
        spin: false,
        tone: 'is-error',
      };
    }
    if (fileSyncStatus === 'saving') {
      return {
        status: 'saving' as const,
        label: t('files.sync.saving', undefined, 'Saving…'),
        title: t('files.sync.savingHint', undefined, 'Writing changes to project files…'),
        icon: LoaderCircle,
        spin: true,
        tone: 'is-saving',
      };
    }
    if (dirtyFiles > 0) {
      return {
        status: 'unsaved' as const,
        label:
          dirtyFiles > 1
            ? t('files.sync.unsavedCount', { n: dirtyFiles }, dirtyFiles + ' unsaved')
            : t('files.sync.unsaved', undefined, 'Unsaved'),
        title: t('files.sync.unsavedHint', { n: dirtyFiles }, dirtyFiles + ' file(s) not written to disk yet'),
        icon: CircleDot,
        spin: false,
        tone: 'is-unsaved',
      };
    }
    const clock = formatClock(lastSavedAt, locale);
    return {
      status: 'saved' as const,
      label: t('files.sync.saved', undefined, 'Saved'),
      title: clock
        ? t('files.sync.savedAt', { time: clock }, 'Last saved: ' + clock)
        : t('files.sync.savedHint', undefined, 'All changes written to project files'),
      icon: CircleCheck,
      spin: false,
      tone: 'is-saved',
    };
  }, [fileSyncStatus, dirtyFiles, lastSavedAt, fileSyncError, locale, t]);
  const SyncIcon = syncView.icon;

  /* ----------------------------- local UI state ----------------------------- */
  const [sectionOpen, setSectionOpen] = useState(true);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState<BusyKind | null>(null);
  const busyRef = useRef<BusyKind | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [importState, setImportState] = useState<ImportState | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [renaming, setRenaming] = useState<RenameState | null>(null);
  const [deleting, setDeleting] = useState<DeleteState | null>(null);
  const [previewAsset, setPreviewAsset] = useState<ProjectFileAsset | null>(null);
  const [pendingMainId, setPendingMainId] = useState<string | null>(null);
  const pendingMainRef = useRef(false);
  const filesInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);

  /* ----------------------------- boot + subscriptions ----------------------------- */
  useEffect(() => {
    let cancelled = false;
    void ensureProjectFilesReady()
      .catch((error) => {
        console.warn('[EasyTex] project file explorer could not initialize project files:', error);
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setCollapsed(new Set(loadCollapsedFolders(activeProjectId)));
  }, [activeProjectId]);

  // Close transient menus/modals when switching projects.
  useEffect(() => {
    setMenu(null);
    setImportState(null);
    setNewOpen(false);
    setRenaming(null);
    setDeleting(null);
    setPreviewAsset(null);
  }, [activeProjectId]);

  // Surface autosave failures (manual saves already toast from editorActions).
  useEffect(() => {
    return subscribeFileSync((event) => {
      if (event.type === 'error' && event.reason === 'auto' && event.projectId === activeProjectId) {
        toastError(
          t('files.toast.autosaveFailed', undefined, 'Autosave failed'),
          event.error ?? t('files.toast.autosaveFailedDesc', undefined, 'Check the local service connection; export a ZIP backup or retry a manual save.'),
        );
      }
    });
  }, [activeProjectId, t]);

  /* ----------------------------- helpers ----------------------------- */
  const beginBusy = useCallback((kind: BusyKind): boolean => {
    if (busyRef.current) return false;
    busyRef.current = kind;
    setBusy(kind);
    return true;
  }, []);

  const endBusy = useCallback(() => {
    busyRef.current = null;
    setBusy(null);
  }, []);

  const toggleFolder = useCallback(
    (folderPath: string) => {
      setCollapsed((prev) => {
        const next = new Set(prev);
        if (next.has(folderPath)) next.delete(folderPath);
        else next.add(folderPath);
        saveCollapsedFolders(activeProjectId, next);
        return next;
      });
    },
    [activeProjectId],
  );

  const expandFolders = useCallback(
    (filePaths: string[]) => {
      const folders: string[] = [];
      for (const filePath of filePaths) {
        for (const folder of ancestorFolders(filePath)) folders.push(folder);
      }
      if (folders.length === 0) return;
      setCollapsed((prev) => {
        const next = new Set(prev);
        let changed = false;
        for (const folder of folders) {
          if (next.delete(folder)) changed = true;
        }
        if (changed) saveCollapsedFolders(activeProjectId, next);
        return changed ? next : prev;
      });
    },
    [activeProjectId],
  );

  const closeMenu = useCallback(() => setMenu(null), []);
  const closeImport = useCallback(() => setImportState(null), []);
  const closeNew = useCallback(() => setNewOpen(false), []);
  const closeRename = useCallback(() => setRenaming(null), []);
  const closeDelete = useCallback(() => setDeleting(null), []);
  const closePreview = useCallback(() => setPreviewAsset(null), []);

  const toggleMenu = useCallback((key: string, anchor: HTMLElement) => {
    setMenu((prev) => (prev && prev.key === key ? null : { key, anchor }));
  }, []);

  const toggleImport = useCallback((anchor: HTMLElement) => {
    setImportState((prev) => (prev && prev.anchor === anchor ? null : { anchor }));
  }, []);

  /* ----------------------------- actions ----------------------------- */
  const handleOpenDoc = useCallback(
    (doc: Document) => {
      setMenu(null);
      openDocumentTab(activeProjectId, doc.id);
    },
    [activeProjectId],
  );

  const handleOpenAsset = useCallback((asset: ProjectFileAsset) => {
    setMenu(null);
    setPreviewAsset(asset);
  }, []);

  const handleSetMain = useCallback(
    async (doc: Document) => {
      if (pendingMainRef.current) return;
      pendingMainRef.current = true;
      setPendingMainId(doc.id);
      const pid = activeProjectId;
      try {
        await setProjectMainFile(pid, doc.id);
        toastSuccess(
          t('files.toast.mainSet', { path: doc.path }, 'Main entry set to ' + doc.path),
          t('files.toast.mainSetDesc', undefined, 'Future builds will use this file as the entry.'),
        );
      } catch (error) {
        toastError(t('files.toast.mainFailed', undefined, 'Could not set main entry'), errorMessageOf(error));
      } finally {
        pendingMainRef.current = false;
        setPendingMainId(null);
      }
    },
    [activeProjectId, t],
  );

  const handleCreateSubmit = useCallback(
    async (nextPath: string) => {
      const pid = activeProjectId;
      const doc = await createProjectFile(pid, nextPath);
      expandFolders([doc.path]);
      setNewOpen(false);
      openDocumentTab(pid, doc.id);
      toastSuccess(
        t('files.toast.created', { path: doc.path }, 'Created ' + doc.path),
        t('files.toast.createdDesc', undefined, 'Opened the file in the editor.'),
      );
    },
    [activeProjectId, expandFolders, t],
  );

  const handleRenameSubmit = useCallback(
    async (nextPath: string) => {
      if (!renaming) return;
      const pid = activeProjectId;
      if (renaming.kind === 'doc') {
        const previousPath = renaming.path;
        const updated = await renameProjectFile(pid, renaming.docId, nextPath);
        expandFolders([updated.path]);
        setRenaming(null);
        const moved = dirOfPath(updated.path) !== dirOfPath(previousPath);
        toastSuccess(
          moved
            ? t('files.toast.moved', { path: updated.path }, 'Moved to ' + updated.path)
            : t('files.toast.renamed', { path: updated.path }, 'Renamed to ' + updated.path),
          t('files.toast.renamedDesc', { from: previousPath }, 'Previous path: ' + previousPath),
        );
        return;
      }
      const previousPath = renaming.path;
      const updated = await renameProjectAsset(pid, previousPath, nextPath);
      expandFolders([updated.path]);
      setPreviewAsset((prev) => (prev && prev.path === previousPath ? updated : prev));
      setRenaming(null);
      const moved = dirOfPath(updated.path) !== dirOfPath(previousPath);
      toastSuccess(
        moved
          ? t('files.toast.moved', { path: updated.path }, 'Moved to ' + updated.path)
          : t('files.toast.renamed', { path: updated.path }, 'Renamed to ' + updated.path),
        t('files.toast.renamedDesc', { from: previousPath }, 'Previous path: ' + previousPath),
      );
    },
    [renaming, activeProjectId, expandFolders, t],
  );

  const handleDeleteConfirm = useCallback(
    async () => {
      if (!deleting) return;
      const pid = activeProjectId;
      if (deleting.kind === 'doc') {
        const liveDoc = useProjectStore.getState().documents.find((doc) => doc.id === deleting.docId && doc.projectId === pid);
        const path = liveDoc?.path ?? deleting.path;
        await deleteProjectFile(pid, deleting.docId);
        setDeleting(null);
        toastSuccess(t('files.toast.deleted', { path }, 'Deleted ' + path));
        return;
      }
      const path = deleting.path;
      await deleteProjectAsset(pid, path);
      setPreviewAsset((prev) => (prev && prev.path === path ? null : prev));
      setDeleting(null);
      toastSuccess(t('files.toast.deleted', { path }, 'Deleted ' + path));
    },
    [deleting, activeProjectId, t],
  );

  const handleExport = useCallback(async () => {
    if (!project) return;
    if (!beginBusy('export')) return;
    const pid = activeProjectId;
    try {
      const result = await exportProjectArchive(pid);
      toastSuccess(
        t('files.toast.exported', { filename: result.filename }, 'Exported ' + result.filename),
        t('files.toast.exportedDesc', { count: result.count }, result.count + ' file(s) included; ZIP download started.'),
      );
    } catch (error) {
      const message = errorMessageOf(error);
      const pending = useRuntimeStore.getState().fileSyncStatus === 'error' || /save/i.test(message);
      toastError(
        pending
          ? t('files.toast.exportPendingError', undefined, 'Export failed: pending changes could not be saved')
          : t('files.toast.exportFailed', undefined, 'Export ZIP failed'),
        message,
      );
    } finally {
      endBusy();
    }
  }, [project, activeProjectId, beginBusy, endBusy, t]);

  /* ----------------------------- import ----------------------------- */
  const applyImport = useCallback(
    async (source: ImportSource, picked: File[]) => {
      if (!project || picked.length === 0) return;
      if (!beginBusy('import')) return;
      const pid = activeProjectId;
      try {
        const raw: RawImportFile[] =
          source === 'zip' ? await readZipArchive(picked[0]) : await readBrowserFiles(picked, { stripRoot: true });
        if (raw.length === 0) {
          toastWarning(
            t('files.toast.importNone', undefined, 'No importable files'),
            t('files.toast.importNoneDesc', undefined, 'None of the selected files are supported.'),
          );
          return;
        }
        const beforeProject = useProjectStore.getState().projects.find((item) => item.id === pid);
        const beforeMain = beforeProject?.mainFile ?? null;
        const result = await importRawFilesIntoProject(pid, raw);
        const afterProject = useProjectStore.getState().projects.find((item) => item.id === pid);
        const afterMain = afterProject?.mainFile ?? null;
        const mainChanged = Boolean(afterMain) && afterMain !== beforeMain;
        const docsAfter = useProjectStore.getState().documents.filter((doc) => doc.projectId === pid);
        const mainDocAfter = mainChanged && afterMain ? docsAfter.find((doc) => doc.path === afterMain) : undefined;
        expandFolders(result.imported.map((entry) => entry.path));
        let openedMain = false;
        if (mainChanged && mainDocAfter && useAppStore.getState().activeProjectId === pid) {
          openDocumentTab(pid, mainDocAfter.id);
          openedMain = true;
        }
        const importedCount = result.imported.length;
        const skippedCount = result.skipped.length;
        const sample = skipSample(t, result.skipped);
        const skippedText =
          skippedCount > 0
            ? t('files.toast.importSkippedInline', { count: skippedCount, sample }, 'skipped ' + skippedCount + ': ' + sample)
            : '';
        if (importedCount === 0) {
          toastWarning(
            t('files.toast.importNone', undefined, 'No importable files'),
            skippedCount > 0
              ? t(
                  'files.toast.importNoneSkipped',
                  { skipped: skippedCount, sample },
                  'All ' + skippedCount + ' selected file(s) were skipped: ' + sample,
                )
              : t('files.toast.importNoneDesc', undefined, 'None of the selected files are supported.'),
          );
          return;
        }
        const breakdown = t(
          'files.toast.importedBreakdown',
          { docs: result.docs.length, assets: result.assets.length },
          result.docs.length + ' text file(s) · ' + result.assets.length + ' asset(s)',
        );
        if (mainChanged && afterMain) {
          const mainNote = openedMain
            ? t('files.toast.importMainOpened', { main: afterMain }, 'Main entry updated to ' + afterMain + '; opened it')
            : t('files.toast.importMainSet', { main: afterMain }, 'Main entry updated to ' + afterMain);
          toastWarning(
            t('files.toast.importedMainChanged', { main: afterMain }, 'Import complete — main entry updated to ' + afterMain),
            [breakdown, mainNote, skippedText].filter(Boolean).join(' · '),
          );
        } else if (skippedCount > 0) {
          toastWarning(
            t('files.toast.importedPartial', { count: importedCount, skipped: skippedCount }, 'Imported ' + importedCount + ', skipped ' + skippedCount),
            [breakdown, skippedText].filter(Boolean).join(' · '),
          );
        } else {
          toastSuccess(t('files.toast.imported', { count: importedCount }, 'Imported ' + importedCount + ' file(s)'), breakdown);
        }
      } catch (error) {
        toastError(t('files.toast.importFailed', undefined, 'Import failed'), errorMessageOf(error));
      } finally {
        endBusy();
      }
    },
    [project, activeProjectId, beginBusy, endBusy, expandFolders, t],
  );

  const handleInputChange = useCallback(
    (source: ImportSource, event: ChangeEvent<HTMLInputElement>) => {
      const input = event.currentTarget;
      const picked = input.files ? Array.from(input.files) : [];
      input.value = '';
      if (picked.length === 0) return;
      void applyImport(source, picked);
    },
    [applyImport],
  );

  const pickImport = useCallback((source: ImportSource) => {
    if (busyRef.current) return;
    setImportState(null);
    const target = source === 'files' ? filesInputRef.current : source === 'folder' ? folderInputRef.current : zipInputRef.current;
    target?.click();
  }, []);

  const setFolderInputRef = useCallback((node: HTMLInputElement | null) => {
    folderInputRef.current = node;
    if (!node) return;
    // React does not type webkitdirectory; set it imperatively so folder picking works.
    node.setAttribute('webkitdirectory', '');
    node.setAttribute('directory', '');
  }, []);

  /* ----------------------------- derived menu/target info ----------------------------- */
  const menuTarget = useMemo(() => {
    if (!menu) return null;
    if (menu.key.startsWith('doc:')) {
      const doc = projectDocs.find((item) => item.id === menu.key.slice(4));
      return doc ? { kind: 'doc' as const, doc } : null;
    }
    if (menu.key.startsWith('asset:')) {
      const asset = projectAssets.find((item) => item.path === menu.key.slice(6));
      return asset ? { kind: 'asset' as const, asset } : null;
    }
    return null;
  }, [menu, projectDocs, projectAssets]);
  const menuOpen = Boolean(menu && menuTarget);

  const renameTargetInfo: RenameTarget | null = useMemo(() => {
    if (!renaming) return null;
    if (renaming.kind === 'doc') {
      const doc = projectDocs.find((item) => item.id === renaming.docId);
      if (!doc) return null;
      return {
        kind: 'doc',
        path: doc.path,
        isMain: Boolean(mainDocId === doc.id || (mainPath && mainPath === doc.path)),
      };
    }
    const asset = projectAssets.find((item) => item.path === renaming.path);
    if (!asset) return null;
    return { kind: 'asset', path: asset.path };
  }, [renaming, projectDocs, projectAssets, mainDocId, mainPath]);

  const deleteTargetInfo: DeleteTargetInfo | null = useMemo(() => {
    if (!deleting) return null;
    if (deleting.kind === 'doc') {
      const doc = projectDocs.find((item) => item.id === deleting.docId);
      if (!doc) return null;
      return {
        kind: 'doc',
        path: doc.path,
        warnings: {
          main: Boolean(mainDocId === doc.id || (mainPath && mainPath === doc.path)),
          generated: isGeneratedDoc(doc),
          referencedBy: [],
        },
      };
    }
    const asset = projectAssets.find((item) => item.path === deleting.path);
    if (!asset) return null;
    const referencedBy = findAssetReferences(projectDocs, asset.path).map((doc) => doc.path);
    return {
      kind: 'asset',
      path: asset.path,
      warnings: { main: false, generated: false, referencedBy },
    };
  }, [deleting, projectDocs, projectAssets, mainDocId, mainPath]);

  /* ----------------------------- render helpers ----------------------------- */
  const renderFolder = (node: FileTreeFolder, depth: number): ReactNode => {
    const open = !collapsed.has(node.path);
    const countText = t('files.folder.count', { n: node.count }, node.count + ' file(s)');
    const toggleLabel = open
      ? t('files.folder.collapse', { name: node.name }, 'Collapse folder ' + node.name)
      : t('files.folder.expand', { name: node.name }, 'Expand folder ' + node.name);
    return (
      <div key={node.key} className="fe-folder">
        <button
          type="button"
          className="fe-row fe-row-folder"
          style={{ '--fe-depth': depth } as CSSProperties}
          data-testid={'sidebar-folder-' + node.path}
          data-folder={node.path}
          aria-expanded={open}
          aria-label={toggleLabel + ' · ' + countText}
          title={node.path + ' · ' + countText}
          onClick={() => toggleFolder(node.path)}
        >
          <span className="fe-chev" aria-hidden="true">
            {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          </span>
          {open ? (
            <FolderOpen className="fe-icon fe-icon-folder" aria-hidden="true" />
          ) : (
            <Folder className="fe-icon fe-icon-folder" aria-hidden="true" />
          )}
          <span className="fe-name">{node.name}</span>
          <span className="fe-folder-count" aria-hidden="true">
            {node.count}
          </span>
        </button>
        {open ? <div className="fe-folder-children">{renderNodes(node.children, depth + 1)}</div> : null}
      </div>
    );
  };

  const renderLeaf = (node: FileTreeLeaf, depth: number): ReactNode => {
    const doc = node.doc;
    const asset = node.asset;
    const isDoc = Boolean(doc);
    const Icon = FILE_ICONS[node.icon];
    const menuKey = isDoc ? 'doc:' + doc!.id : 'asset:' + asset!.path;
    const active = isDoc ? activeFileId === doc!.id : Boolean(previewAsset && previewAsset.path === asset!.path);
    const menuVisible = Boolean(menu && menu.key === menuKey);
    const rowTestId = isDoc ? 'sidebar-file-' + doc!.id : 'sidebar-asset-' + asset!.path;
    const menuTestId = isDoc ? 'file-menu-' + doc!.id : 'file-menu-asset-' + asset!.path;
    const generatedTitle = node.generated
      ? t(
          'files.badge.generatedTooltip',
          { source: node.generatedFrom ?? 'main.tex' },
          'Generated from marker blocks in ' + (node.generatedFrom ?? 'main.tex'),
        )
      : undefined;
    const title = isDoc ? node.path : node.path + ' · ' + formatFileSize(asset?.size ?? 0);
    return (
      <div
        key={node.key}
        className={cn('fe-row-wrap', active && 'is-active', menuVisible && 'is-menu-open')}
        data-path={node.path}
        data-kind={isDoc ? 'doc' : 'asset'}
        data-main={node.main ? 'true' : undefined}
      >
        <button
          type="button"
          className={cn('fe-row fe-row-file', active && 'is-active')}
          style={{ '--fe-depth': depth } as CSSProperties}
          data-testid={rowTestId}
          onClick={() => (isDoc ? handleOpenDoc(doc!) : handleOpenAsset(asset!))}
          title={title}
        >
          <Icon className={cn('fe-icon', 'fe-icon-' + node.icon)} aria-hidden="true" />
          <span className="fe-name">{node.name}</span>
          {node.main && doc ? (
            <span
              className="fe-badge fe-badge-main"
              data-testid={'file-main-badge-' + doc.id}
              title={t('files.badge.mainTitle', undefined, 'Main entry file (LaTeX build entry)')}
            >
              {t('files.badge.main', undefined, 'Main')}
            </span>
          ) : null}
          {node.generated && doc ? (
            <span className="fe-badge fe-badge-generated" data-testid={'file-generated-badge-' + doc.id} title={generatedTitle}>
              {t('files.badge.generated', undefined, 'Auto')}
            </span>
          ) : null}
        </button>
        <IconButton
          label={t('files.menu.label', { name: node.name }, 'File actions: ' + node.name)}
          icon={MoreHorizontal}
          size="sm"
          variant="ghost"
          className="fe-row-menu-btn"
          data-testid={menuTestId}
          aria-haspopup="menu"
          aria-expanded={menuVisible}
          active={menuVisible}
          onClick={(event) => toggleMenu(menuKey, event.currentTarget)}
        />
      </div>
    );
  };

  const renderNodes = (nodes: FileTreeNode[], depth: number): ReactNode => (
    <>
      {nodes.map((node) => (node.type === 'folder' ? renderFolder(node, depth) : renderLeaf(node, depth)))}
    </>
  );

  const renderRowMenu = (): ReactNode => {
    if (!menuOpen || !menuTarget || !menu) return null;
    if (menuTarget.kind === 'doc') {
      const doc = menuTarget.doc;
      const isTex = isMainTexPath(doc.path);
      const isMain = Boolean(mainDocId === doc.id || (mainPath && mainPath === doc.path));
      return (
        <FloatingPanel
          open
          anchor={menu.anchor}
          onClose={closeMenu}
          testId="file-row-menu"
          ariaLabel={t('files.menu.aria', { name: doc.name }, 'Actions for ' + doc.name)}
          className="fe-menu"
        >
          <button
            type="button"
            role="menuitem"
            className="fe-menu-item"
            data-testid={'file-action-open-' + doc.id}
            onClick={() => handleOpenDoc(doc)}
          >
            <ArrowUpRight className="fe-menu-icon" aria-hidden="true" />
            <span>{t('files.menu.open', undefined, 'Open')}</span>
          </button>
          {isTex && !isMain ? (
            <button
              type="button"
              role="menuitem"
              className="fe-menu-item"
              data-testid={'file-action-main-' + doc.id}
              disabled={Boolean(pendingMainId)}
              onClick={() => {
                closeMenu();
                void handleSetMain(doc);
              }}
            >
              <Star className="fe-menu-icon" aria-hidden="true" />
              <span>{t('files.menu.main', undefined, 'Set as main entry')}</span>
            </button>
          ) : null}
          <div className="fe-menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="fe-menu-item"
            data-testid={'file-action-rename-' + doc.id}
            onClick={() => {
              closeMenu();
              setRenaming({ kind: 'doc', docId: doc.id, path: doc.path });
            }}
          >
            <Pencil className="fe-menu-icon" aria-hidden="true" />
            <span>{t('files.menu.rename', undefined, 'Rename / Move')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="fe-menu-item is-danger"
            data-testid={'file-action-delete-' + doc.id}
            onClick={() => {
              closeMenu();
              setDeleting({ kind: 'doc', docId: doc.id, path: doc.path });
            }}
          >
            <Trash2 className="fe-menu-icon" aria-hidden="true" />
            <span>{t('files.menu.delete', undefined, 'Delete')}</span>
          </button>
        </FloatingPanel>
      );
    }
    const asset = menuTarget.asset;
    return (
      <FloatingPanel
        open
        anchor={menu.anchor}
        onClose={closeMenu}
        testId="file-row-menu"
        ariaLabel={t('files.menu.aria', { name: asset.path }, 'Actions for ' + asset.path)}
        className="fe-menu"
      >
        <button
          type="button"
          role="menuitem"
          className="fe-menu-item"
          data-testid={'file-action-preview-asset-' + asset.path}
          onClick={() => handleOpenAsset(asset)}
        >
          <Eye className="fe-menu-icon" aria-hidden="true" />
          <span>{t('files.menu.preview', undefined, 'Preview')}</span>
        </button>
        <div className="fe-menu-sep" role="separator" />
        <button
          type="button"
          role="menuitem"
          className="fe-menu-item"
          data-testid={'file-action-rename-asset-' + asset.path}
          onClick={() => {
            closeMenu();
            setRenaming({ kind: 'asset', path: asset.path });
          }}
        >
          <Pencil className="fe-menu-icon" aria-hidden="true" />
          <span>{t('files.menu.rename', undefined, 'Rename / Move')}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          className="fe-menu-item is-danger"
          data-testid={'file-action-delete-asset-' + asset.path}
          onClick={() => {
            closeMenu();
            setDeleting({ kind: 'asset', path: asset.path });
          }}
        >
          <Trash2 className="fe-menu-icon" aria-hidden="true" />
          <span>{t('files.menu.delete', undefined, 'Delete')}</span>
        </button>
      </FloatingPanel>
    );
  };

  const showLoading = Boolean(project) && !ready && totalFiles === 0;
  const sectionTitle = t('files.section.title', undefined, 'Project files');
  const collapseLabel = sectionOpen
    ? t('files.action.collapse', undefined, 'Collapse files section')
    : t('files.action.expand', undefined, 'Expand files section');

  return (
    <section
      className="fe-section"
      data-testid="sidebar-files"
      data-project={activeProjectId}
      data-busy={busy ?? undefined}
      data-conflicts={projectReconcileConflicts.length || undefined}
      aria-label={t('files.section.aria', undefined, 'Project file explorer')}
      aria-busy={busy ? true : undefined}
    >
      <div className="fe-head">
        <button
          type="button"
          className="fe-head-toggle"
          onClick={() => setSectionOpen((open) => !open)}
          aria-expanded={sectionOpen}
          title={collapseLabel}
        >
          {sectionOpen ? (
            <ChevronDown className="fe-chev" aria-hidden="true" />
          ) : (
            <ChevronRight className="fe-chev" aria-hidden="true" />
          )}
          <FolderOpen className="fe-head-icon" aria-hidden="true" />
          <span className="fe-head-title">{sectionTitle}</span>
          <span className="fe-head-count" data-testid="file-count" aria-hidden="true">
            {totalFiles}
          </span>
        </button>
        <div className="fe-head-actions">
          <IconButton
            label={t('files.action.new', undefined, 'New file')}
            icon={FilePlus2}
            size="sm"
            className="fe-head-btn"
            data-testid="file-new"
            onClick={() => setNewOpen(true)}
            disabled={!project || Boolean(busy)}
          />
          <IconButton
            label={t('files.action.import', undefined, 'Import files')}
            icon={Upload}
            size="sm"
            className="fe-head-btn"
            data-testid="file-import"
            aria-haspopup="menu"
            aria-expanded={Boolean(importState)}
            active={Boolean(importState)}
            loading={busy === 'import'}
            onClick={(event) => toggleImport(event.currentTarget)}
            disabled={!project || Boolean(busy)}
          />
          <IconButton
            label={
              busy === 'export'
                ? t('files.action.exporting', undefined, 'Exporting…')
                : t('files.action.exportZip', undefined, 'Export ZIP')
            }
            icon={FileArchive}
            size="sm"
            className="fe-head-btn"
            data-testid="file-export-zip"
            loading={busy === 'export'}
            onClick={() => {
              void handleExport();
            }}
            disabled={!project || Boolean(busy)}
          />
        </div>
      </div>

      {sectionOpen ? (
        <div className="fe-body">
          <div className="fe-meta">
            <span
              className={cn('fe-meta-item fe-sync', syncView.tone)}
              data-testid="file-sync-status"
              data-status={syncView.status}
              data-conflicts={projectReconcileConflicts.length || undefined}
              title={
                projectReconcileConflicts.length > 0
                  ? syncView.title + ' · ' + (locale === 'zh' ? '离线冲突副本已保留' : 'offline conflict copies preserved')
                  : syncView.title
              }
              aria-live="polite"
            >
              <SyncIcon className={cn('fe-meta-icon', syncView.spin && 'fe-spin')} aria-hidden="true" />
              <span className="fe-meta-text">{syncView.label}</span>
            </span>
            <span
              className={cn('fe-meta-item fe-storage', storageKind === 'browser' && 'is-browser')}
              data-testid="file-storage-badge"
              data-kind={storageKind}
              title={storageHint}
            >
              <StorageIcon className="fe-meta-icon" aria-hidden="true" />
              <span className="fe-meta-text">{storageLabel}</span>
            </span>
          </div>

          {projectReconcileConflicts.length > 0 || projectReconcileErrors.length > 0 ? (
            <div
              className={cn('fe-conflict-notice', projectReconcileErrors.length > 0 && projectReconcileConflicts.length === 0 && 'is-error')}
              data-testid="file-conflict-notice"
              data-conflicts={projectReconcileConflicts.length}
              data-errors={projectReconcileErrors.length || undefined}
              role="status"
              title={
                projectReconcileConflicts.length > 0
                  ? (locale === 'zh' ? '离线期间磁盘也被修改：磁盘版本保留为最新，浏览器离线版本另存为副本。' : 'Disk and browser fallback both changed while offline: disk stays canonical and your offline version is preserved as a copy.')
                  : (locale === 'zh' ? '部分离线更改未能写回，仍保留在浏览器存储中，下次启动会重试。' : 'Some offline edits could not be restored; they remain in browser storage and will be retried next launch.')
              }
            >
              <TriangleAlert className="fe-conflict-icon" aria-hidden="true" />
              <div className="fe-conflict-body">
                <span className="fe-conflict-title">
                  {locale === 'zh'
                    ? projectReconcileConflicts.length > 0
                      ? '离线冲突：已保留 ' + projectReconcileConflicts.length + ' 个副本'
                      : '离线恢复未完成：' + projectReconcileErrors.length + ' 个文件'
                    : projectReconcileConflicts.length > 0
                      ? 'Offline conflicts: ' + projectReconcileConflicts.length + ' copy(ies) preserved'
                      : 'Offline restore incomplete: ' + projectReconcileErrors.length + ' file(s)'}
                </span>
                {projectReconcileConflicts.length > 0 ? (
                  <span className="fe-conflict-paths">
                    {projectReconcileConflicts.map((item) => item.conflictPath).join(' · ')}
                  </span>
                ) : null}
                {projectReconcileErrors.length > 0 ? (
                  <span className="fe-conflict-paths">
                    {projectReconcileErrors.map((item) => item.path ?? item.message).join(' · ')}
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}

          {showLoading ? (
            <div className="fe-loading" data-testid="file-loading">
              <LoaderCircle className="h-3.5 w-3.5 animate-spin-slow text-accent" aria-hidden="true" />
              <span>{t('files.tree.loading', undefined, 'Preparing project files…')}</span>
            </div>
          ) : !project ? (
            <div className="fe-empty" data-testid="file-empty">
              <div className="fe-empty-icon">
                <FolderPlus className="h-5 w-5" aria-hidden="true" />
              </div>
              <div className="fe-empty-title">{t('files.empty.noProject', undefined, 'No active project')}</div>
              <p className="fe-empty-desc">
                {t('files.empty.noProjectDesc', undefined, 'Create or open a project from the project switcher to manage project files.')}
              </p>
            </div>
          ) : totalFiles === 0 ? (
            <div className="fe-empty" data-testid="file-empty">
              <div className="fe-empty-icon">
                <FolderPlus className="h-5 w-5" aria-hidden="true" />
              </div>
              <div className="fe-empty-title">{t('files.empty.title', undefined, 'No files in this project yet')}</div>
              <p className="fe-empty-desc">
                {t('files.empty.desc', undefined, 'Create a .tex file or import existing LaTeX project files.')}
              </p>
              <p className={cn('fe-empty-mode', storageKind === 'browser' && 'is-browser')}>
                {storageKind === 'local'
                  ? t('files.storage.localHint', undefined, 'Files are stored in the local project folder and can be compiled with real LaTeX.')
                  : t('files.storage.browserHint', undefined, 'Local service unavailable; files live in browser localStorage and cannot be compiled. Export a ZIP backup.')}
              </p>
              <div className="fe-empty-actions">
                <button
                  type="button"
                  className="fe-empty-btn is-primary"
                  data-testid="file-empty-new"
                  onClick={() => setNewOpen(true)}
                >
                  <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('files.empty.new', undefined, 'New file')}</span>
                </button>
                <button
                  type="button"
                  className="fe-empty-btn"
                  data-testid="file-empty-import"
                  aria-haspopup="menu"
                  aria-expanded={Boolean(importState)}
                  onClick={(event) => toggleImport(event.currentTarget)}
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('files.empty.import', undefined, 'Import files')}</span>
                </button>
              </div>
            </div>
          ) : (
            <div
              className="fe-tree"
              role="group"
              aria-label={t('files.tree.aria', undefined, 'Project file tree')}
              data-testid="file-tree"
            >
              {renderNodes(tree, 0)}
            </div>
          )}
        </div>
      ) : null}

      {/* Hidden file inputs stay mounted (even when the section is collapsed) so E2E can setInputFiles directly. */}
      <input
        ref={filesInputRef}
        type="file"
        multiple
        accept={IMPORT_ACCEPT}
        className="fe-hidden-input"
        data-testid="file-import-input"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => handleInputChange('files', event)}
      />
      <input
        ref={setFolderInputRef}
        type="file"
        multiple
        className="fe-hidden-input"
        data-testid="file-import-folder-input"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => handleInputChange('folder', event)}
      />
      <input
        ref={zipInputRef}
        type="file"
        accept=".zip,application/zip"
        className="fe-hidden-input"
        data-testid="file-import-zip-input"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => handleInputChange('zip', event)}
      />

      {renderRowMenu()}

      <FloatingPanel
        open={Boolean(importState)}
        anchor={importState?.anchor ?? null}
        onClose={closeImport}
        testId="file-import-menu"
        role="menu"
        ariaLabel={t('files.import.aria', undefined, 'Import options')}
        className="fe-import-panel"
      >
        <div className="fe-import-head">
          <span className="fe-import-title">{t('files.import.title', undefined, 'Import files')}</span>
          <span className="fe-import-desc">
            {t('files.import.desc', undefined, 'Choose what to merge into the active project; same-path files are overwritten and unsupported files are skipped.')}
          </span>
        </div>
        <div className="fe-import-options">
          {IMPORT_OPTIONS.map((option) => {
            const OptionIcon = option.icon;
            return (
              <button
                key={option.id}
                type="button"
                role="menuitem"
                className="fe-import-option"
                data-testid={'file-import-option-' + option.id}
                onClick={() => pickImport(option.id)}
                disabled={Boolean(busy)}
              >
                <span className="fe-import-option-icon" aria-hidden="true">
                  <OptionIcon className="h-3.5 w-3.5" />
                </span>
                <span className="fe-import-option-text">
                  <span className="fe-import-option-label">{t(option.labelKey, undefined, option.labelFallback)}</span>
                  <span className="fe-import-option-hint">{t(option.hintKey, undefined, option.hintFallback)}</span>
                </span>
              </button>
            );
          })}
        </div>
        <div className="fe-import-foot">{t('files.import.mergeNote', undefined, 'Files are merged into the current project; existing files are kept.')}</div>
      </FloatingPanel>

      <NewFileModal
        open={newOpen}
        existingPaths={existingPaths}
        onClose={closeNew}
        onSubmit={handleCreateSubmit}
      />
      <RenameFileModal
        open={Boolean(renaming && renameTargetInfo)}
        target={renameTargetInfo}
        existingPaths={existingPaths}
        onClose={closeRename}
        onSubmit={handleRenameSubmit}
      />
      <DeleteFileModal
        open={Boolean(deleting && deleteTargetInfo)}
        target={deleteTargetInfo}
        onClose={closeDelete}
        onConfirm={handleDeleteConfirm}
      />
      <AssetPreviewModal asset={previewAsset} projectId={activeProjectId} onClose={closePreview} />
    </section>
  );
}

export default ProjectFileExplorer;
