import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert, FilePlus2, Info, Pencil, Trash2, TriangleAlert } from 'lucide-react';
import { Button, Modal } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { markDialog } from './dialogTestId';
import {
  previewFolders,
  validateFilePath,
  type FilePathErrorKey,
  type FilePathMode,
} from './model';

/* ============================================================
 * Project file modals: new file, rename/move and delete confirm.
 * Built on the shared Modal/Button primitives; form validation
 * mirrors shared/fileTypes.validateProjectPath and surfaces
 * backend errors inline without closing the dialog.
 * ============================================================ */

type TFn = ReturnType<typeof useI18n>['t'];

const PATH_ERROR_FALLBACKS: Record<FilePathErrorKey, string> = {
  empty: 'Enter a file path',
  'too-long': 'Path is too long (max 240 characters)',
  'invalid-chars': 'Path contains control characters',
  absolute: 'Path must not start with /',
  drive: 'Path must not contain a drive letter (e.g. C:)',
  'unsafe-segment': 'Path must not contain . or .. segments',
  'unsafe-chars': 'Path contains disallowed characters',
  'unsupported-ext': 'Unsupported file type',
  'text-only': 'Only text files can be created or renamed here',
  'asset-only': 'Assets must keep an image / PDF / SVG extension',
  'main-must-tex': 'The main entry must be a .tex file',
  exists: 'A file already exists at {path}',
  same: 'Path is unchanged',
};

function pathErrorText(t: TFn, errorKey?: FilePathErrorKey, existingPath?: string): string {
  if (!errorKey) return '';
  return t('files.error.' + errorKey, { path: existingPath ?? '' }, PATH_ERROR_FALLBACKS[errorKey]);
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '');
}

function useGuardedClose(onClose: () => void, busyRef: { current: boolean }): () => void {
  return useCallback(() => {
    if (!busyRef.current) onClose();
  }, [onClose, busyRef]);
}

function useFocusOnOpen(
  open: boolean,
  ref: { current: HTMLInputElement | HTMLButtonElement | null },
  options?: { delay?: number; select?: boolean },
): void {
  const delay = options?.delay ?? 60;
  const select = options?.select ?? false;
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      const node = ref.current;
      if (!node) return;
      try {
        node.focus({ preventScroll: true });
        if (select && node instanceof HTMLInputElement) node.select();
      } catch {
        /* ignore focus errors */
      }
    }, delay);
    return () => window.clearTimeout(timer);
  }, [open, ref, delay, select]);
}

/* ----------------------------- New file ----------------------------- */

export interface NewFileModalProps {
  open: boolean;
  existingPaths: string[];
  onClose: () => void;
  onSubmit: (nextPath: string) => Promise<void>;
}

export function NewFileModal({ open, existingPaths, onClose, onSubmit }: NewFileModalProps) {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  const [touched, setTouched] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [backendError, setBackendError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  const handleClose = useGuardedClose(onClose, busyRef);

  useEffect(() => {
    if (!open) return;
    setValue('');
    setTouched(false);
    setSubmitted(false);
    setBusy(false);
    setBackendError('');
    busyRef.current = false;
  }, [open]);

  useFocusOnOpen(open && !busy, inputRef, { delay: 60, select: false });

  const validation = useMemo(() => validateFilePath(value, { mode: 'create', existingPaths }), [value, existingPaths]);
  const liveError = validation.errorKey ? pathErrorText(t, validation.errorKey, validation.existingPath) : '';
  const showLiveError = Boolean(liveError) && (touched || submitted);
  const errorText = backendError || (showLiveError ? liveError : '');
  const folders = useMemo(() => previewFolders(value), [value]);
  const showFolderHint = !errorText && folders.length > 0 && value.trim().length > 0;
  const showRootHint = !errorText && folders.length === 0 && value.trim().length > 0 && validation.ok;

  const submit = () => {
    if (busyRef.current) return;
    setSubmitted(true);
    setBackendError('');
    const current = validateFilePath(value, { mode: 'create', existingPaths });
    if (!current.ok || !current.path) {
      inputRef.current?.focus();
      return;
    }
    busyRef.current = true;
    setBusy(true);
    void (async () => {
      try {
        await onSubmit(current.path as string);
      } catch (error) {
        setBackendError(errorMessageOf(error));
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    })();
  };

  const handleFormSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    submit();
  };

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title={t('files.new.title', undefined, 'New file')}
      description={t('files.new.desc', undefined, 'Enter a project-relative path, e.g. sections/related.tex; missing folders are created automatically.')}
      icon={<FilePlus2 className="h-4 w-4" aria-hidden="true" />}
      size="sm"
      footer={
        <>
          <Button variant="ghost" size="sm" data-testid="file-new-cancel" onClick={handleClose} disabled={busy}>
            {t('files.new.cancel', undefined, 'Cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={FilePlus2}
            data-testid="file-new-submit"
            onClick={submit}
            loading={busy}
          >
            {busy ? t('files.new.creating', undefined, 'Creating…') : t('files.new.submit', undefined, 'Create & open')}
          </Button>
        </>
      }
    >
      <form ref={markDialog('file-new-modal')} className="fe-form" onSubmit={handleFormSubmit} noValidate>
        <div>
          <label htmlFor="file-new-path" className="fe-form-label">
            {t('files.new.pathLabel', undefined, 'File path')}
          </label>
          <input
            id="file-new-path"
            ref={inputRef}
            data-testid="file-new-path"
            type="text"
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setTouched(true);
              if (backendError) setBackendError('');
            }}
            placeholder={t('files.new.placeholder', undefined, 'e.g. sections/related.tex')}
            className={cn('input-base mono fe-path-input', errorText && 'is-invalid')}
            aria-invalid={errorText ? true : undefined}
            aria-describedby="file-new-hint"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
          />
        </div>
        <div id="file-new-hint" className="fe-form-hints">
          <p className="fe-form-hint">{t('files.new.hint', undefined, 'Supports .tex / .bib / .cls / .sty / .bst / .md / .txt; add images and PDFs via import.')}</p>
          {showFolderHint ? (
            <p className="fe-form-hint is-info" data-testid="file-new-folder-hint">
              {t('files.new.folderHint', { folders: folders.join(' / ') }, 'Folders will be created: ' + folders.join(' / '))}
            </p>
          ) : null}
          {showRootHint ? (
            <p className="fe-form-hint is-info" data-testid="file-new-folder-hint">
              {t('files.new.rootHint', undefined, 'Will be created in the project root.')}
            </p>
          ) : null}
          {errorText ? (
            <p className="fe-form-error" role="alert" data-testid="file-new-error">
              <CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{errorText}</span>
            </p>
          ) : null}
        </div>
      </form>
    </Modal>
  );
}

/* ----------------------------- Rename / move ----------------------------- */

export interface RenameTarget {
  kind: 'doc' | 'asset';
  path: string;
  isMain?: boolean;
}

export interface RenameFileModalProps {
  open: boolean;
  target: RenameTarget | null;
  existingPaths: string[];
  onClose: () => void;
  onSubmit: (nextPath: string) => Promise<void>;
}

export function RenameFileModal({ open, target, existingPaths, onClose, onSubmit }: RenameFileModalProps) {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  const [touched, setTouched] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [backendError, setBackendError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  const handleClose = useGuardedClose(onClose, busyRef);
  const targetPath = target?.path ?? '';
  const targetKind = target?.kind ?? 'doc';

  useEffect(() => {
    if (!open || !target) return;
    setValue(target.path);
    setTouched(false);
    setSubmitted(false);
    setBusy(false);
    setBackendError('');
    busyRef.current = false;
    // Only reset when a new rename session opens or the target changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, targetPath, targetKind]);

  useFocusOnOpen(open && !busy, inputRef, { delay: 60, select: true });

  const mode: FilePathMode = targetKind === 'asset' ? 'rename-asset' : 'rename-doc';
  const validation = useMemo(
    () =>
      validateFilePath(value, {
        mode,
        existingPaths,
        currentPath: targetPath,
        isMain: Boolean(target?.isMain),
      }),
    [value, mode, existingPaths, targetPath, target?.isMain],
  );
  const liveError = validation.errorKey ? pathErrorText(t, validation.errorKey, validation.existingPath) : '';
  const showLiveError = Boolean(liveError) && (touched || submitted);
  const errorText = backendError || (showLiveError ? liveError : '');
  const currentFolders = useMemo(() => previewFolders(targetPath), [targetPath]);
  const nextFolders = useMemo(() => previewFolders(value), [value]);
  const createdFolders = nextFolders.filter((folder) => !currentFolders.includes(folder));
  const movedToRoot = nextFolders.length === 0 && currentFolders.length > 0;
  const showCreatedHint = !errorText && createdFolders.length > 0;
  const showRootHint = !errorText && movedToRoot && value.trim().length > 0 && validation.ok;

  const submit = () => {
    if (busyRef.current) return;
    setSubmitted(true);
    setBackendError('');
    const current = validateFilePath(value, {
      mode,
      existingPaths,
      currentPath: targetPath,
      isMain: Boolean(target?.isMain),
    });
    if (!current.ok || !current.path || current.errorKey === 'same') {
      inputRef.current?.focus();
      return;
    }
    busyRef.current = true;
    setBusy(true);
    void (async () => {
      try {
        await onSubmit(current.path as string);
      } catch (error) {
        setBackendError(errorMessageOf(error));
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    })();
  };

  const handleFormSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    submit();
  };

  return (
    <Modal
      open={open && Boolean(target)}
      onClose={handleClose}
      title={t('files.rename.title', undefined, 'Rename / Move')}
      description={
        targetKind === 'asset'
          ? t('files.rename.assetDesc', undefined, 'Edit the path to rename or move the asset (image / PDF / SVG types are preserved).')
          : t('files.rename.desc', undefined, 'Edit the path to rename in place, or enter a different folder to move the file; missing folders are created automatically.')
      }
      icon={<Pencil className="h-4 w-4" aria-hidden="true" />}
      size="sm"
      footer={
        <>
          <Button variant="ghost" size="sm" data-testid="file-rename-cancel" onClick={handleClose} disabled={busy}>
            {t('files.rename.cancel', undefined, 'Cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={Pencil}
            data-testid="file-rename-submit"
            onClick={submit}
            loading={busy}
          >
            {busy ? t('files.rename.saving', undefined, 'Saving…') : t('files.rename.submit', undefined, 'Save')}
          </Button>
        </>
      }
    >
      <form ref={markDialog('file-rename-modal')} className="fe-form" onSubmit={handleFormSubmit} noValidate>
        <div className="fe-current-path">
          <span className="fe-form-label">{t('files.rename.current', { path: targetPath }, 'Current path: ' + targetPath)}</span>
        </div>
        <div>
          <label htmlFor="file-rename-path" className="fe-form-label">
            {t('files.rename.pathLabel', undefined, 'New path')}
          </label>
          <input
            id="file-rename-path"
            ref={inputRef}
            data-testid="file-rename-path"
            type="text"
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setTouched(true);
              if (backendError) setBackendError('');
            }}
            placeholder={targetPath}
            className={cn('input-base mono fe-path-input', errorText && 'is-invalid')}
            aria-invalid={errorText ? true : undefined}
            aria-describedby="file-rename-hint"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
          />
        </div>
        <div id="file-rename-hint" className="fe-form-hints">
          <p className="fe-form-hint">{t('files.rename.hint', undefined, 'Cross-folder moves are supported; missing folders are created automatically.')}</p>
          {showCreatedHint ? (
            <p className="fe-form-hint is-info" data-testid="file-rename-folder-hint">
              {t('files.rename.newFolderHint', { folders: createdFolders.join(' / ') }, 'Folders will be created: ' + createdFolders.join(' / '))}
            </p>
          ) : null}
          {showRootHint ? (
            <p className="fe-form-hint is-info" data-testid="file-rename-folder-hint">
              {t('files.rename.rootHint', undefined, 'Will be moved to the project root.')}
            </p>
          ) : null}
          {errorText ? (
            <p className="fe-form-error" role="alert" data-testid="file-rename-error">
              <CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{errorText}</span>
            </p>
          ) : null}
        </div>
      </form>
    </Modal>
  );
}

/* ----------------------------- Delete confirm ----------------------------- */

export interface DeleteTargetInfo {
  kind: 'doc' | 'asset';
  path: string;
  warnings: {
    main: boolean;
    generated: boolean;
    referencedBy: string[];
  };
}

export interface DeleteFileModalProps {
  open: boolean;
  target: DeleteTargetInfo | null;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}

export function DeleteFileModal({ open, target, onClose, onConfirm }: DeleteFileModalProps) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [backendError, setBackendError] = useState('');
  const busyRef = useRef(false);
  const handleClose = useGuardedClose(onClose, busyRef);
  const targetKind = target?.kind ?? 'doc';
  const targetPath = target?.path ?? '';

  useEffect(() => {
    if (!open) return;
    setBusy(false);
    setBackendError('');
    busyRef.current = false;
  }, [open, targetPath, targetKind]);

  // Safer default focus for a destructive confirmation: focus Cancel, not the destructive action.
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      const dialog = document.querySelector('[data-testid="file-delete-modal"]');
      dialog?.querySelector<HTMLButtonElement>('[data-testid="file-delete-cancel"]')?.focus({ preventScroll: true });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [open, targetPath, targetKind]);

  const confirm = () => {
    if (busyRef.current) return;
    setBackendError('');
    busyRef.current = true;
    setBusy(true);
    void (async () => {
      try {
        await onConfirm();
      } catch (error) {
        setBackendError(errorMessageOf(error));
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    })();
  };

  const warnings = target?.warnings ?? { main: false, generated: false, referencedBy: [] };
  const referencedLabel = warnings.referencedBy.slice(0, 3).join(', ') + (warnings.referencedBy.length > 3 ? ' …' : '');

  return (
    <Modal
      open={open && Boolean(target)}
      onClose={handleClose}
      title={
        targetKind === 'asset'
          ? t('files.delete.titleAsset', undefined, 'Delete asset')
          : t('files.delete.title', undefined, 'Delete file')
      }
      description={
        targetKind === 'asset'
          ? t('files.delete.assetDesc', undefined, 'Delete the following asset? LaTeX sources referencing it are not updated automatically, and this cannot be undone.')
          : t('files.delete.desc', undefined, 'Delete the following file? This action cannot be undone.')
      }
      icon={<Trash2 className="h-4 w-4 text-danger" aria-hidden="true" />}
      size="sm"
      footer={
        <>
          <Button
            variant="ghost"
            size="sm"
            data-testid="file-delete-cancel"
            onClick={handleClose}
            disabled={busy}
          >
            {t('files.delete.cancel', undefined, 'Cancel')}
          </Button>
          <Button
            variant="danger"
            size="sm"
            icon={Trash2}
            data-testid="file-delete-confirm"
            onClick={confirm}
            loading={busy}
          >
            {busy ? t('files.delete.deleting', undefined, 'Deleting…') : t('files.delete.confirm', undefined, 'Delete')}
          </Button>
        </>
      }
    >
      <div ref={markDialog('file-delete-modal')} className="fe-form">
        <div>
          <div className="fe-form-label">{t('files.delete.pathLabel', undefined, 'Path to delete')}</div>
          <div className="fe-delete-path" data-testid="file-delete-path">
            {targetPath}
          </div>
        </div>
        {warnings.main || warnings.generated || warnings.referencedBy.length > 0 ? (
          <div className="fe-delete-warnings">
            {warnings.main ? (
              <p className="fe-delete-warning is-warn" data-testid="file-delete-warn-main">
                <TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t('files.delete.warnMain', undefined, 'This is the current main entry; a new main entry will be chosen automatically if other .tex files exist.')}</span>
              </p>
            ) : null}
            {warnings.generated ? (
              <p className="fe-delete-warning" data-testid="file-delete-warn-generated">
                <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t('files.delete.warnGenerated', undefined, 'This is a generated Smart Table mirror; re-insert the table to regenerate it.')}</span>
              </p>
            ) : null}
            {warnings.referencedBy.length > 0 ? (
              <p className="fe-delete-warning is-warn" data-testid="file-delete-warn-referenced">
                <TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t('files.delete.warnReferenced', { files: referencedLabel }, 'This asset appears to be referenced by ' + referencedLabel + '; builds may fail after deletion.')}</span>
              </p>
            ) : null}
          </div>
        ) : null}
        {backendError ? (
          <p className="fe-form-error" role="alert" data-testid="file-delete-error">
            <CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{backendError}</span>
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
