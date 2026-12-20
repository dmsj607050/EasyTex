import { useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import {
  Download,
  FileCode2,
  FilePlus2,
  FileText,
  HardDriveDownload,
  Image as ImageIcon,
  Lock,
  Pencil,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  validateCollabPath,
  type CollabFileMeta,
  type CollabProjectDetail,
} from '@shared/collabContracts';
import { Modal } from '@/components/ui';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import type { CollabClient } from '@/services/collabClient';
import { CollabConfirmDialog, CollabErrorBanner } from './CollabUi';
import {
  basename,
  collabErrorMessage,
  downloadBlob,
  fileToBase64,
  formatDateTime,
  useCollabT,
} from './collabUtils';

interface FileTreeProps {
  client: CollabClient;
  projectId: string;
  detail: CollabProjectDetail;
  files: CollabFileMeta[];
  activeFileId: string | null;
  deletedFiles: Record<string, CollabFileMeta>;
  canEdit: boolean;
  accessLost: boolean;
  onOpenFile: (fileId: string) => void;
  onFileCreated: (file: CollabFileMeta, open: boolean) => void;
  onFileUpdated: (file: CollabFileMeta) => void;
  onFileDeleted: (fileId: string, path: string) => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  onRefreshDetail: () => Promise<void> | void;
}

function FileTypeIcon({ path, kind }: { path: string; kind: string }) {
  const lower = path.toLowerCase();
  if (kind === 'binary') {
    if (/\.(png|jpe?g|gif|webp|svg)$/.test(lower)) return <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />;
    return <HardDriveDownload className="h-3.5 w-3.5" aria-hidden="true" />;
  }
  if (/\.(tex|sty|cls|tikz)$/.test(lower)) return <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />;
  return <FileText className="h-3.5 w-3.5" aria-hidden="true" />;
}

/**
 * Left-hand file tree with new/rename/delete/upload/download and local-project
 * text import. All mutations are server-authorized; failures surface through
 * the workspace's collab-error banner (and inline in dialogs).
 */
export function CollabFileTree({
  client,
  projectId,
  detail,
  files,
  activeFileId,
  deletedFiles,
  canEdit,
  accessLost,
  onOpenFile,
  onFileCreated,
  onFileUpdated,
  onFileDeleted,
  onNotice,
  onError,
  onRefreshDetail,
}: FileTreeProps) {
  const t = useCollabT();
  const locale = useAppStore((s) => s.settings.locale);
  const localActiveProjectId = useAppStore((s) => s.activeProjectId);
  const localProjects = useProjectStore((s) => s.projects);
  const localDocuments = useProjectStore((s) => s.documents);

  const uploadRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);

  const [newOpen, setNewOpen] = useState(false);
  const [newPath, setNewPath] = useState('');
  const [newBusy, setNewBusy] = useState(false);
  const [newError, setNewError] = useState<string | null>(null);

  const [renameTarget, setRenameTarget] = useState<CollabFileMeta | null>(null);
  const [renamePath, setRenamePath] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<CollabFileMeta | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const sorted = useMemo(() => [...files].sort((a, b) => a.path.localeCompare(b.path)), [files]);
  const ghostCount = Object.keys(deletedFiles).length;

  const localProject = useMemo(() => {
    const project = localProjects.find((p) => p.id === localActiveProjectId) ?? localProjects[0] ?? null;
    if (!project) return null;
    const docs = localDocuments.filter((d) => d.projectId === project.id);
    const seen = new Set<string>();
    const candidates: Array<{ path: string; content: string }> = [];
    const invalid: string[] = [];
    for (const doc of docs) {
      const checked = validateCollabPath(doc.path);
      if (checked.error) {
        invalid.push(doc.path || doc.name || doc.id);
        continue;
      }
      if (seen.has(checked.path)) continue;
      seen.add(checked.path);
      candidates.push({ path: checked.path, content: doc.content ?? '' });
    }
    return { project, docs, candidates: candidates.slice(0, 200), invalid, omitted: Math.max(0, candidates.length - 200) };
  }, [localActiveProjectId, localProjects, localDocuments]);

  /* --------------------------------- new text file --------------------------------- */
  const submitNewFile = async () => {
    const checked = validateCollabPath(newPath);
    if (checked.error) {
      setNewError(checked.error);
      return;
    }
    setNewBusy(true);
    setNewError(null);
    try {
      const file = await client.createFile(projectId, { path: checked.path, kind: 'text', content: '' });
      onFileCreated(file, true);
      setNewOpen(false);
      setNewPath('');
      onNotice(t('collab.files.created', { path: file.path }));
    } catch (err) {
      setNewError(collabErrorMessage(t, err));
    } finally {
      setNewBusy(false);
    }
  };

  /* --------------------------------- rename --------------------------------- */
  const openRename = (file: CollabFileMeta) => {
    setRenameTarget(file);
    setRenamePath(file.path);
    setRenameError(null);
  };

  const submitRename = async () => {
    if (!renameTarget) return;
    const checked = validateCollabPath(renamePath);
    if (checked.error) {
      setRenameError(checked.error);
      return;
    }
    if (checked.path === renameTarget.path) {
      setRenameTarget(null);
      return;
    }
    setRenameBusy(true);
    setRenameError(null);
    try {
      const file = await client.renameFile(projectId, renameTarget.id, checked.path);
      onFileUpdated(file);
      setRenameTarget(null);
      onNotice(t('collab.files.renamed', { path: file.path }));
    } catch (err) {
      setRenameError(collabErrorMessage(t, err));
    } finally {
      setRenameBusy(false);
    }
  };

  /* --------------------------------- delete --------------------------------- */
  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      const target = deleteTarget;
      await client.deleteFile(projectId, target.id);
      onFileDeleted(target.id, target.path);
      setDeleteTarget(null);
      onNotice(t('collab.files.deleted', { path: target.path }));
    } catch (err) {
      setDeleteTarget(null);
      onError(collabErrorMessage(t, err));
    } finally {
      setDeleteBusy(false);
    }
  };

  /* --------------------------------- download --------------------------------- */
  const downloadFile = async (file: CollabFileMeta) => {
    try {
      const blob = await client.downloadFile(projectId, file.id);
      downloadBlob(blob, basename(file.path));
      onNotice(t('collab.files.downloaded', { path: file.path }));
    } catch (err) {
      onError(t('collab.files.downloadFailed', { message: collabErrorMessage(t, err) }));
    }
  };

  /* --------------------------------- upload binary --------------------------------- */
  const handleUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const chosen = input.files && input.files[0];
    input.value = '';
    if (!chosen) return;
    if (chosen.size > 8 * 1024 * 1024) {
      onError(t('collab.files.uploadTooLarge'));
      return;
    }
    const rawName = String(chosen.name || '').replace(/\\/g, '/');
    const checked = validateCollabPath(rawName);
    if (checked.error) {
      onError(t('collab.files.uploadFailed', { message: checked.error }));
      return;
    }
    setUploading(true);
    try {
      const base64 = await fileToBase64(chosen);
      const file = await client.createFile(projectId, {
        path: checked.path,
        kind: 'binary',
        contentBase64: base64,
        mime: chosen.type || 'application/octet-stream',
      });
      onFileCreated(file, true);
      onNotice(t('collab.files.uploaded', { path: file.path }));
    } catch (err) {
      onError(t('collab.files.uploadFailed', { message: collabErrorMessage(t, err) }));
    } finally {
      setUploading(false);
    }
  };

  /* --------------------------------- import local project --------------------------------- */
  const submitImport = async () => {
    if (!localProject || localProject.candidates.length === 0) return;
    setImportBusy(true);
    setImportError(null);
    try {
      const result = await client.importFiles(
        projectId,
        localProject.candidates.map((c) => ({ path: c.path, kind: 'text' as const, content: c.content })),
      );
      const skipped = result.skipped.length + localProject.invalid.length + localProject.omitted;
      await onRefreshDetail();
      setImportOpen(false);
      onNotice(t('collab.files.importResult', { created: result.created.length, skipped }));
    } catch (err) {
      setImportError(collabErrorMessage(t, err));
    } finally {
      setImportBusy(false);
    }
  };

  return (
    <aside className="collab-col-tree flex min-h-0 flex-col" data-testid="collab-file-tree" aria-label={t('collab.files.title')}>
      <div className="flex shrink-0 items-center gap-1.5 border-b border-line px-2.5 py-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.09em] text-faint">{t('collab.files.title')}</h2>
        <span className="rounded-full bg-surface-2 px-1.5 text-[10px] text-muted">{sorted.length}</span>
        <span className="flex-1" />
        <button
          type="button"
          data-testid="collab-new-file"
          onClick={() => {
            setNewPath('');
            setNewError(null);
            setNewOpen(true);
          }}
          disabled={!canEdit}
          title={canEdit ? t('collab.files.new') : t('collab.readonly.badge')}
          aria-label={t('collab.files.new')}
          className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted transition-colors hover:bg-surface-2 hover:text-ink disabled:pointer-events-none disabled:opacity-35"
        >
          <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => uploadRef.current?.click()}
          disabled={!canEdit || uploading}
          title={canEdit ? t('collab.files.upload') : t('collab.readonly.badge')}
          aria-label={t('collab.files.upload')}
          data-testid="collab-upload-trigger"
          className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted transition-colors hover:bg-surface-2 hover:text-ink disabled:pointer-events-none disabled:opacity-35"
        >
          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <input
          ref={uploadRef}
          type="file"
          data-testid="collab-upload-input"
          className="hidden"
          accept=".png,.jpg,.jpeg,.gif,.webp,.pdf,.svg,.eps,.zip,.csv,.dat,.bin"
          onChange={(e) => void handleUpload(e)}
        />
      </div>

      <div className="collab-scroll min-h-0 flex-1 py-1">
        {sorted.length === 0 ? (
          <div className="px-3 py-5 text-center text-[11.5px] leading-relaxed text-faint">{t('collab.files.empty')}</div>
        ) : (
          <ul className="flex flex-col">
            {sorted.map((file) => {
              const active = file.id === activeFileId;
              const isMain = detail.mainFilePath === file.path;
              return (
                <li key={file.id}>
                  <div
                    data-testid="collab-file-item"
                    data-path={file.path}
                    role="button"
                    tabIndex={0}
                    onClick={() => onOpenFile(file.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onOpenFile(file.id);
                      }
                    }}
                    className={
                      'group mx-1 flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-[5px] text-[11.5px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ' +
                      (active ? 'bg-accent-soft text-ink' : 'text-ink-2 hover:bg-surface-2 hover:text-ink')
                    }
                    title={file.path}
                  >
                    <span className={'shrink-0 ' + (active ? 'text-accent' : 'text-muted')}>
                      <FileTypeIcon path={file.path} kind={file.kind} />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{file.path}</span>
                    {isMain ? (
                      <span className="shrink-0 rounded-sm border border-accent-line/60 bg-accent-soft px-1 text-[9px] font-semibold text-accent">
                        {t('collab.files.main')}
                      </span>
                    ) : null}
                    <span className="flex shrink-0 items-center gap-0.5 opacity-75 transition-opacity group-hover:opacity-100">
                      <button
                        type="button"
                        data-testid="collab-file-download"
                        disabled={accessLost}
                        onClick={(e) => {
                          e.stopPropagation();
                          void downloadFile(file);
                        }}
                        title={t('collab.files.download')}
                        aria-label={t('collab.files.download') + ': ' + file.path}
                        className="inline-flex h-5 w-5 items-center justify-center rounded-sm text-muted hover:bg-surface-3 hover:text-ink disabled:pointer-events-none disabled:opacity-35"
                      >
                        <Download className="h-3 w-3" aria-hidden="true" />
                      </button>
                      {canEdit ? (
                        <>
                          <button
                            type="button"
                            data-testid="collab-file-rename"
                            onClick={(e) => {
                              e.stopPropagation();
                              openRename(file);
                            }}
                            title={t('collab.files.rename')}
                            aria-label={t('collab.files.rename') + ': ' + file.path}
                            className="inline-flex h-5 w-5 items-center justify-center rounded-sm text-muted hover:bg-surface-3 hover:text-ink"
                          >
                            <Pencil className="h-3 w-3" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            data-testid="collab-file-delete"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDeleteTarget(file);
                            }}
                            title={t('collab.files.delete')}
                            aria-label={t('collab.files.delete') + ': ' + file.path}
                            className="inline-flex h-5 w-5 items-center justify-center rounded-sm text-muted hover:bg-danger-soft hover:text-danger"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </>
                      ) : null}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {ghostCount > 0 ? (
          <div className="mx-2 mt-2 rounded-md border border-dashed border-warn/40 bg-warn-soft px-2 py-1.5 text-[10px] leading-relaxed text-warn">
            {t('collab.files.deletedBadge')} · {ghostCount}
          </div>
        ) : null}
      </div>

      <div className="flex shrink-0 flex-col gap-1 border-t border-line p-2">
        <button
          type="button"
          data-testid="collab-import-local"
          onClick={() => {
            setImportError(null);
            setImportOpen(true);
          }}
          disabled={!canEdit}
          className="flex h-7 items-center gap-1.5 rounded-md px-1.5 text-left text-[11px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-ink disabled:pointer-events-none disabled:opacity-35"
        >
          <FileText className="h-3.5 w-3.5" aria-hidden="true" />
          {t('collab.files.importLocal')}
        </button>
        <div className="px-1.5 text-[10px] leading-relaxed text-faint">{t('collab.files.uploadHint')}</div>
        {!canEdit && !accessLost ? (
          <div className="mt-0.5 flex items-center gap-1 rounded-sm bg-surface-2 px-1.5 py-1 text-[10px] text-muted">
            <Lock className="h-2.5 w-2.5" aria-hidden="true" />
            {t('collab.readonly.badge')}
          </div>
        ) : null}
      </div>

      {/* new text file modal */}
      <Modal
        open={newOpen}
        onClose={() => {
          if (!newBusy) setNewOpen(false);
        }}
        title={t('collab.files.newTitle')}
        size="sm"
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className="inline-flex h-8 items-center rounded-md px-3 text-[12px] text-ink-2 hover:bg-surface-2"
              onClick={() => setNewOpen(false)}
              disabled={newBusy}
            >
              {t('collab.cancel')}
            </button>
            <button
              type="button"
              data-testid="collab-new-file-submit"
              onClick={() => void submitNewFile()}
              disabled={newBusy || !newPath.trim()}
              className="inline-flex h-8 items-center rounded-md bg-accent px-3 text-[12px] font-medium text-accent-ink hover:bg-accent-strong disabled:opacity-50"
            >
              {newBusy ? t('collab.files.creating') : t('collab.files.create')}
            </button>
          </div>
        }
      >
        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted">{t('collab.files.newPathLabel')}</span>
          <input
            data-testid="collab-new-file-path"
            className="collab-input font-mono"
            autoFocus
            value={newPath}
            placeholder={t('collab.files.newPathPlaceholder')}
            onChange={(e) => {
              setNewPath(e.target.value);
              if (newError) setNewError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !newBusy) void submitNewFile();
            }}
            spellCheck={false}
          />
        </label>
        {newError ? <div className="mt-2 text-[11px] leading-relaxed text-danger">{newError}</div> : null}
      </Modal>

      {/* rename modal */}
      <Modal
        open={Boolean(renameTarget)}
        onClose={() => {
          if (!renameBusy) setRenameTarget(null);
        }}
        title={t('collab.files.renameTitle')}
        description={renameTarget ? renameTarget.path : undefined}
        size="sm"
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className="inline-flex h-8 items-center rounded-md px-3 text-[12px] text-ink-2 hover:bg-surface-2"
              onClick={() => setRenameTarget(null)}
              disabled={renameBusy}
            >
              {t('collab.cancel')}
            </button>
            <button
              type="button"
              data-testid="collab-file-rename-submit"
              onClick={() => void submitRename()}
              disabled={renameBusy || !renamePath.trim()}
              className="inline-flex h-8 items-center rounded-md bg-accent px-3 text-[12px] font-medium text-accent-ink hover:bg-accent-strong disabled:opacity-50"
            >
              {renameBusy ? t('collab.files.renaming') : t('collab.files.renameSubmit')}
            </button>
          </div>
        }
      >
        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted">{t('collab.files.renameLabel')}</span>
          <input
            data-testid="collab-file-rename-input"
            className="collab-input font-mono"
            autoFocus
            value={renamePath}
            onChange={(e) => {
              setRenamePath(e.target.value);
              if (renameError) setRenameError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !renameBusy) void submitRename();
            }}
            spellCheck={false}
          />
        </label>
        {renameError ? <div className="mt-2 text-[11px] leading-relaxed text-danger">{renameError}</div> : null}
      </Modal>

      {/* delete confirmation */}
      <CollabConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!deleteBusy) setDeleteTarget(null);
        }}
        title={t('collab.files.deleteTitle')}
        description={deleteTarget ? t('collab.files.deleteDesc', { path: deleteTarget.path }) : undefined}
        confirmLabel={deleteBusy ? t('collab.files.deleting') : t('collab.files.deleteConfirm')}
        cancelLabel={t('collab.cancel')}
        busy={deleteBusy}
        danger
        confirmTestId="collab-file-delete-confirm"
        onConfirm={() => void confirmDelete()}
      />

      {/* import local project modal */}
      <Modal
        open={importOpen}
        onClose={() => {
          if (!importBusy) setImportOpen(false);
        }}
        title={t('collab.files.importTitle')}
        size="md"
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className="inline-flex h-8 items-center rounded-md px-3 text-[12px] text-ink-2 hover:bg-surface-2"
              onClick={() => setImportOpen(false)}
              disabled={importBusy}
            >
              {t('collab.cancel')}
            </button>
            <button
              type="button"
              data-testid="collab-import-submit"
              onClick={() => void submitImport()}
              disabled={importBusy || !localProject || localProject.candidates.length === 0}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[12px] font-medium text-accent-ink hover:bg-accent-strong disabled:opacity-50"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              {importBusy
                ? t('collab.files.importing')
                : t('collab.files.importSubmit', { count: localProject?.candidates.length ?? 0 })}
            </button>
          </div>
        }
      >
        {!localProject ? (
          <div className="text-[12px] text-muted">{t('collab.files.importNoProject')}</div>
        ) : (
          <div className="flex flex-col gap-3">
            <p className="text-[12px] leading-relaxed text-ink-2">
              {t('collab.files.importDesc', { name: localProject.project.name, count: localProject.candidates.length })}
            </p>
            {localProject.candidates.length === 0 ? (
              <div className="rounded-md border border-line bg-surface-2 px-3 py-3 text-[11.5px] text-muted">{t('collab.files.importNoDocs')}</div>
            ) : (
              <ul className="collab-scroll max-h-52 flex flex-col gap-0.5 rounded-md border border-line bg-surface-2/50 p-2 font-mono text-[11px] text-ink-2">
                {localProject.candidates.slice(0, 50).map((candidate) => (
                  <li key={candidate.path} className="truncate px-1 py-0.5">
                    {candidate.path}
                  </li>
                ))}
                {localProject.candidates.length > 50 ? (
                  <li className="px-1 py-0.5 text-faint">… +{localProject.candidates.length - 50}</li>
                ) : null}
              </ul>
            )}
            {localProject.invalid.length > 0 ? (
              <div className="text-[11px] leading-relaxed text-warn">
                {t('collab.files.invalidPath', { path: localProject.invalid.slice(0, 3).join(', ') })}
              </div>
            ) : null}
            <div className="text-[10.5px] leading-relaxed text-faint">{t('collab.files.importLocalNote')}</div>
            {importError ? <div className="text-[11.5px] leading-relaxed text-danger">{importError}</div> : null}
          </div>
        )}
      </Modal>
    </aside>
  );
}
