import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  CircleAlert,
  FileCode2,
  FilePlus2,
  FolderOpen,
  Info,
  Keyboard,
  LayoutGrid,
  Server,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type { Document, Project } from '@/types';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useToastStore } from '@/store/useToastStore';
import { useI18n, translate } from '@/i18n';
import { cn } from '@/lib/cn';
import { uid } from '@/lib/format';
import { Button, Kbd, Modal, Segmented } from '@/components/ui';
import { LogoMark } from './Logo';
import { PROJECT_TEMPLATES, createProjectBundle, templateById } from '@/lib/projectFactory';
import { fieldLabel, RESEARCH_FIELDS } from '@/data/taxonomy';
import { prettyCombo } from '@/lib/shortcuts';
import { DEFAULT_SHORTCUTS } from '@/store/useAppStore';
import { ensureProjectEditorTabs } from '@/lib/sourceInsert';
import { openDocumentTab, navigateTo, switchProject } from '@/lib/navigation';
import {
  activateProjectInEditor,
  commitNewProject,
  importProjectFromRawFiles,
  readBrowserFiles,
  readZipArchive,
  type RawImportFile,
} from '@/lib/projectFiles';

/* ----------------------------- helpers ----------------------------- */

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'LC';
  return parts.slice(0, 2).map((p) => p[0]?.toUpperCase() ?? '').join('');
}

async function makeProjectActive(project: Project, docs: Document[], mainDoc: Document): Promise<void> {
  void mainDoc;
  await commitNewProject(project, docs, { origin: project.origin ?? 'created', trust: project.trust ?? 'trusted' });
}

function extractLatexTitle(tex: string): string | undefined {
  const token = '\\title{';
  const idx = tex.indexOf(token);
  if (idx < 0) return undefined;
  const start = idx + token.length;
  let depth = 0;
  for (let i = start; i < tex.length; i++) {
    const ch = tex[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      if (depth === 0) {
        const value = tex.slice(start, i).replace(/\s+/g, ' ').trim();
        return value || undefined;
      }
      depth -= 1;
    }
  }
  return undefined;
}

function slugify(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'paper';
}

/* ----------------------------- New project ----------------------------- */

function NewProjectDialog() {
  const { t, locale } = useI18n();
  const dialog = useAppStore((s) => s.dialog);
  const setDialog = useAppStore((s) => s.setDialog);
  const venues = useProjectStore((s) => s.venues);
  const open = dialog === 'new-project';
  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const [field, setField] = useState('computer-vision');
  const [venueId, setVenueId] = useState('');
  const [templateId, setTemplateId] = useState('cvpr');
  const [deadline, setDeadline] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName('');
    setTitle('');
    setField('computer-vision');
    setVenueId('');
    setTemplateId('cvpr');
    setDeadline('');
    setError('');
    setBusy(false);
  }, [open]);

  const venueOptions = useMemo(
    () =>
      [...venues]
        .sort((a, b) => (a.kind === b.kind ? a.shortName.localeCompare(b.shortName) : a.kind === 'conference' ? -1 : 1)),
    [venues],
  );

  const close = () => {
    if (busy) return;
    setDialog(null);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!name.trim()) {
      setError(t('dialog.newProject.errorName'));
      return;
    }
    setBusy(true);
    try {
      const venue = venues.find((v) => v.id === venueId);
      const bundle = createProjectBundle({
        name,
        title: title.trim() || name.trim(),
        field,
        venue: venue ? venue.shortName + ' ' + (venue.year ?? '') : t('dialog.newProject.defaultVenue'),
        venueId: venue?.id,
        templateId,
        deadline: deadline ? deadline + 'T23:59:00+08:00' : undefined,
        description: t('dialog.newProject.defaultDesc'),
      });
      const mainDoc = bundle.documents.find((d) => d.path === 'main.tex') ?? bundle.documents[0];
      await makeProjectActive(bundle.project, bundle.documents, mainDoc);
      setDialog(null);
      useToastStore.getState().push({
        kind: 'success',
        title: t('dialog.newProject.created'),
        description: t('dialog.newProject.createdDesc'),
      });
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not write project files.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title={t('dialog.newProject.title')}
      description={t('dialog.newProject.subtitle')}
      size="lg"
      icon={<FilePlus2 className="h-4 w-4" />}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={close} disabled={busy}>{t('common.cancel')}</Button>
          <Button variant="primary" size="sm" type="submit" form="new-project-form" loading={busy} icon={FilePlus2}>
            {t('dialog.newProject.create')}
          </Button>
        </>
      }
    >
      <form id="new-project-form" onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <div>
            <label htmlFor="np-name" className="mb-1.5 block text-[11.5px] font-medium text-ink-2">{t('dialog.newProject.name')} <span className="text-danger">*</span></label>
            <input
              id="np-name"
              data-testid="new-project-name"
              value={name}
              onChange={(event) => { setName(event.target.value); if (error) setError(''); }}
              placeholder={t('dialog.newProject.namePlaceholder')}
              className="input-base"
              autoFocus
            />
            {error ? (
              <p className="mt-1 flex items-center gap-1 text-[11px] text-danger" role="alert"><CircleAlert className="h-3 w-3" aria-hidden="true" />{error}</p>
            ) : null}
          </div>
          <div>
            <label htmlFor="np-title" className="mb-1.5 block text-[11.5px] font-medium text-ink-2">{t('dialog.newProject.paperTitle')}</label>
            <input
              id="np-title"
              data-testid="new-project-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t('dialog.newProject.paperTitlePlaceholder')}
              className="input-base"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <div>
            <label htmlFor="np-field" className="mb-1.5 block text-[11.5px] font-medium text-ink-2">{t('dialog.newProject.field')}</label>
            <select id="np-field" data-testid="new-project-field" value={field} onChange={(event) => setField(event.target.value)} className="select-base w-full">
              {RESEARCH_FIELDS.map((f) => (
                <option key={f.id} value={f.id}>{locale === 'zh' ? f.zh : f.en}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="np-venue" className="mb-1.5 block text-[11.5px] font-medium text-ink-2">{t('dialog.newProject.venue')}</label>
            <select id="np-venue" data-testid="new-project-venue" value={venueId} onChange={(event) => setVenueId(event.target.value)} className="select-base w-full">
              <option value="">{t('dialog.newProject.venueNone')}</option>
              {venueOptions.map((v) => (
                <option key={v.id} value={v.id}>
                  {(v.kind === 'conference' ? t('common.conference') : t('common.journal')) + ' · ' + v.shortName + ' ' + (v.year ?? '')}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label className="mb-1.5 block text-[11.5px] font-medium text-ink-2">{t('dialog.newProject.template')}</label>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {PROJECT_TEMPLATES.map((tpl) => {
              const active = templateId === tpl.id;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  data-testid={'new-project-template-' + tpl.id}
                  onClick={() => setTemplateId(tpl.id)}
                  aria-pressed={active}
                  className={cn(
                    'rounded-md border p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                    active ? 'border-accent-line bg-accent-soft' : 'border-line bg-surface/60 hover:border-line-strong hover:bg-surface-2',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={cn('truncate text-[12px] font-medium', active ? 'text-accent' : 'text-ink')}>{t(tpl.nameKey)}</span>
                    {active ? <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" /> : null}
                  </div>
                  <p className="mt-1 text-[10.5px] leading-snug text-muted">{t(tpl.descKey)}</p>
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <label htmlFor="np-deadline" className="mb-1.5 block text-[11.5px] font-medium text-ink-2">{t('dialog.newProject.deadline')} <span className="font-normal text-faint">({t('common.optional')})</span></label>
          <input
            id="np-deadline"
            type="date"
            data-testid="new-project-deadline"
            value={deadline}
            onChange={(event) => setDeadline(event.target.value)}
            className="input-base max-w-[220px]"
          />
          <p className="mt-1 text-[10.5px] text-faint">{t('dialog.newProject.deadlineHint')}</p>
        </div>

        <div className="rounded-md border border-line bg-panel-2/60 px-3 py-2 text-[11px] leading-relaxed text-muted">
          <span className="inline-flex items-center gap-1.5"><Sparkles className="h-3 w-3 text-accent" aria-hidden="true" />{t('dialog.newProject.defaultDesc')}</span>
        </div>
      </form>
    </Modal>
  );
}

/* ----------------------------- Import LaTeX ----------------------------- */

const TEXT_EXTENSIONS = ['tex', 'bib', 'md', 'txt', 'sty', 'cls'];

function languageForExt(ext: string): Document['language'] {
  if (ext === 'tex' || ext === 'sty' || ext === 'cls') return 'latex';
  if (ext === 'bib') return 'bibtex';
  if (ext === 'md') return 'markdown';
  return 'text';
}
function kindForExt(ext: string): Document['kind'] {
  if (ext === 'bib') return 'bib';
  if (ext === 'md') return 'markdown';
  return 'tex';
}

function ImportLatexDialog() {
  const { t } = useI18n();
  const dialog = useAppStore((s) => s.dialog);
  const setDialog = useAppStore((s) => s.setDialog);
  const open = dialog === 'import-latex';
  const [tab, setTab] = useState<'files' | 'paste'>('files');
  const [projectName, setProjectName] = useState('');
  const [rawFiles, setRawFiles] = useState<RawImportFile[]>([]);
  const [importSource, setImportSource] = useState('');
  const [pasted, setPasted] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setTab('files');
    setProjectName('');
    setRawFiles([]);
    setImportSource('');
    setPasted('');
    setError('');
    setBusy(false);
    setImporting(false);
  }, [open]);

  const close = () => {
    if (busy || importing) return;
    setDialog(null);
  };

  const resetPickers = () => {
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (folderInputRef.current) folderInputRef.current.value = '';
    if (zipInputRef.current) zipInputRef.current.value = '';
  };

  const ingestRaw = (incoming: RawImportFile[], sourceName: string, notice?: string) => {
    if (!incoming.length) {
      setError(t('dialog.import.unsupported', { count: 1 }, 'No supported LaTeX/project files were found in this selection.'));
      return;
    }
    setRawFiles(incoming);
    setImportSource(sourceName);
    setError(notice ?? '');
    setTab('files');
    if (!projectName.trim() && sourceName) {
      setProjectName(sourceName.replace(/\.zip$/i, '').replace(/[-_]+/g, ' ').trim());
    }
  };

  const onFilesPicked = async (picked: FileList | null, mode: 'files' | 'folder' | 'zip') => {
    if (!picked || picked.length === 0) return;
    setImporting(true);
    setError('');
    try {
      const list = Array.from(picked);
      if (mode === 'zip') {
        const zip = list[0];
        if (!/\.zip$/i.test(zip.name)) {
          setError('Please select a .zip archive.');
          return;
        }
        const unpacked = await readZipArchive(zip);
        ingestRaw(unpacked, zip.name);
      } else {
        const loaded = await readBrowserFiles(list, { stripRoot: true });
        const source = mode === 'folder' ? ((list[0] as File & { webkitRelativePath?: string }).webkitRelativePath?.split('/')[0] ?? 'Imported folder') : '';
        ingestRaw(loaded, source);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('dialog.import.readError'));
    } finally {
      resetPickers();
      setImporting(false);
    }
  };

  const handleDrop = async (event: React.DragEvent) => {
    event.preventDefault();
    const dropped = Array.from(event.dataTransfer.files);
    if (!dropped.length) return;
    setImporting(true);
    try {
      if (dropped.length === 1 && /\.zip$/i.test(dropped[0].name)) {
        ingestRaw(await readZipArchive(dropped[0]), dropped[0].name);
      } else {
        ingestRaw(await readBrowserFiles(dropped, { stripRoot: true }), '');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('dialog.import.readError'));
    } finally {
      setImporting(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || importing) return;
    const fromPaste = tab === 'paste';
    const filesToImport: RawImportFile[] = fromPaste ? (pasted.trim() ? [{ path: 'main.tex', text: pasted }] : []) : rawFiles;
    if (!filesToImport.length) {
      setError(t('dialog.import.empty'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const fallbackName = fromPaste ? t('dialog.import.titleFromPaste') : importSource || 'Imported LaTeX Project';
      const result = await importProjectFromRawFiles(filesToImport, {
        name: projectName.trim() || fallbackName,
        origin: 'imported',
        trust: 'untrusted',
        description: t('dialog.import.importedDesc', undefined, 'Imported LaTeX project with local files.'),
      });
      activateProjectInEditor(result.project.id, result.documents, result.project.mainFile);
      setDialog(null);
      const skippedNote = result.skipped.length
        ? t('dialog.import.skippedNote', { count: result.skipped.length }, result.skipped.length + ' unsupported file(s) skipped.')
        : '';
      useToastStore.getState().push({
        kind: 'success',
        title: t('dialog.import.success'),
        description:
          t('dialog.import.imported', { count: result.documents.length + result.assets.length }) +
          (result.project.mainFile ? ' · ' + t('dialog.import.mainDetected', { file: result.project.mainFile }, 'main: ' + result.project.mainFile) : '') +
          (skippedNote ? ' · ' + skippedNote : ''),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : t('dialog.import.readError');
      setError(message);
      useToastStore.getState().push({ kind: 'error', title: t('dialog.import.readError'), description: message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title={t('dialog.import.title')}
      description={t('dialog.import.subtitle')}
      size="lg"
      icon={<Upload className="h-4 w-4" />}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={close} disabled={busy || importing}>{t('common.cancel')}</Button>
          <Button variant="primary" size="sm" type="submit" form="import-latex-form" loading={busy} disabled={busy || importing} icon={Upload} data-testid="import-submit">
            {busy ? t('dialog.import.importing') : t('dialog.import.action')}
          </Button>
        </>
      }
    >
      <form id="import-latex-form" onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="imp-name" className="mb-1.5 block text-[11.5px] font-medium text-ink-2">{t('dialog.import.projectNameLabel')}</label>
          <input
            id="imp-name"
            data-testid="import-project-name"
            value={projectName}
            onChange={(event) => setProjectName(event.target.value)}
            placeholder={t('dialog.import.projectNamePlaceholder')}
            className="input-base"
          />
        </div>

        <div>
          <div className="mb-2 flex items-center justify-between gap-2">
            <Segmented
              ariaLabel={t('dialog.import.title')}
              value={tab}
              onChange={setTab}
              options={[
                { value: 'files', label: t('dialog.import.tabFiles') },
                { value: 'paste', label: t('dialog.import.tabPaste') },
              ]}
            />
            <span className="text-[10.5px] text-faint">{t('dialog.import.note')}</span>
          </div>

          {tab === 'files' ? (
            <div>
              <input
                ref={fileInputRef}
                data-testid="import-file-input"
                type="file"
                multiple
                accept=".tex,.bib,.md,.txt,.sty,.cls,.bst,.png,.jpg,.jpeg,.pdf"
                className="sr-only"
                onChange={(event) => void onFilesPicked(event.target.files, 'files')}
              />
              <input
                ref={folderInputRef}
                data-testid="import-folder-input"
                type="file"
                multiple
                webkitdirectory=""
                className="sr-only"
                onChange={(event) => void onFilesPicked(event.target.files, 'folder')}
              />
              <input
                ref={zipInputRef}
                data-testid="import-zip-input"
                type="file"
                accept=".zip,application/zip"
                className="sr-only"
                onChange={(event) => void onFilesPicked(event.target.files, 'zip')}
              />
              <div
                data-testid="import-files-trigger"
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => void handleDrop(event)}
                className="flex w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-line-strong bg-surface/50 px-4 py-4 text-center transition-colors hover:border-accent-line hover:bg-accent-softer"
              >
                <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-surface text-accent">
                  <FolderOpen className="h-4 w-4" aria-hidden="true" />
                </span>
                <span className="text-[12.5px] font-medium text-ink">{t('dialog.import.chooseFilesV2', undefined, 'Choose files, a folder or a ZIP archive')}</span>
                <span className="max-w-md text-[10.5px] leading-relaxed text-muted">
                  {t('dialog.import.chooseHelpV2', undefined, 'Nested folders are preserved; .tex, .bib, .cls, .sty, .bst, .md, .txt, PNG/JPG and PDF files are supported. Drop files or a .zip here.')}
                </span>
                <div className="mt-1 flex flex-wrap items-center justify-center gap-1.5">
                  <Button type="button" size="xs" variant="secondary" icon={FileCode2} onClick={() => fileInputRef.current?.click()} data-testid="import-pick-files">
                    {t('dialog.import.pickFiles', undefined, 'Files')}
                  </Button>
                  <Button type="button" size="xs" variant="secondary" icon={FolderOpen} onClick={() => folderInputRef.current?.click()} data-testid="import-pick-folder">
                    {t('dialog.import.pickFolder', undefined, 'Folder')}
                  </Button>
                  <Button type="button" size="xs" variant="secondary" icon={Upload} onClick={() => zipInputRef.current?.click()} data-testid="import-pick-zip">
                    {t('dialog.import.pickZip', undefined, 'ZIP archive')}
                  </Button>
                </div>
              </div>
              {importing ? (
                <p className="mt-2 text-[11px] text-muted" data-testid="import-reading">
                  {t('dialog.import.reading', undefined, 'Reading files…')}
                </p>
              ) : null}
              {rawFiles.length > 0 ? (
                <div className="mt-2.5 rounded-md border border-line bg-panel-2/60 p-1.5">
                  <div className="flex items-center justify-between gap-2 px-1.5 py-1">
                    <span className="min-w-0 truncate text-[11px] font-medium text-ink-2">
                      {t('dialog.import.filesSelected', { count: rawFiles.length })}
                      {importSource ? <span className="ml-1.5 font-normal text-faint">· {importSource}</span> : null}
                    </span>
                    <button type="button" data-testid="import-clear-files" onClick={() => { setRawFiles([]); setImportSource(''); }} className="shrink-0 text-[10.5px] text-muted transition-colors hover:text-danger">
                      {t('dialog.import.removeAll')}
                    </button>
                  </div>
                  <div className="max-h-[130px] space-y-0.5 overflow-y-auto" data-testid="import-file-list">
                    {rawFiles.map((file, index) => {
                      const size = file.bytes ? file.bytes.length : new TextEncoder().encode(file.text ?? '').length;
                      return (
                        <div key={file.path + ':' + index} className="flex items-center gap-2 rounded-sm px-1.5 py-1 text-[11.5px] text-ink-2 hover:bg-surface-2">
                          <FileCode2 className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                          <span className="min-w-0 flex-1 truncate" title={file.path}>{file.path}</span>
                          <span className="shrink-0 font-mono text-[9.5px] text-faint">{Math.max(1, Math.round(size / 1024))} KB</span>
                          <button
                            type="button"
                            aria-label={t('common.remove') + ' ' + file.path}
                            onClick={() => setRawFiles((prev) => prev.filter((_, i) => i !== index))}
                            className="flex h-4 w-4 items-center justify-center rounded-sm text-faint hover:bg-surface-3 hover:text-danger"
                          >
                            <X className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </div>
          ) : (
            <div>
              <label htmlFor="imp-paste" className="mb-1.5 block text-[11.5px] font-medium text-ink-2">{t('dialog.import.pasteLabel')}</label>
              <textarea
                id="imp-paste"
                data-testid="import-paste-textarea"
                value={pasted}
                onChange={(event) => { setPasted(event.target.value); if (error) setError(''); }}
                placeholder={t('dialog.import.pastePlaceholder')}
                rows={10}
                className="mono w-full resize-y rounded-md border border-line-strong bg-surface p-3 text-[11.5px] leading-relaxed text-ink placeholder:text-faint focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft"
              />
              <p className="mt-1.5 text-[10.5px] text-faint">{t('dialog.import.note')}</p>
            </div>
          )}
        </div>

        {error ? (
          <div className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[11.5px] text-danger" role="alert">
            <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {error}
          </div>
        ) : null}
      </form>
    </Modal>
  );
}

/* ----------------------------- Templates ----------------------------- */

function TemplatePreview({ id, accent }: { id: string; accent: string }) {
  const single = id === 'neurips' || id === 'blank';
  return (
    <div className="flex h-[112px] items-center justify-center overflow-hidden rounded-md border border-line bg-paper p-2.5" aria-hidden="true">
      <div className="h-full w-full rounded-[2px] bg-white px-3 py-2 shadow-[0_1px_3px_rgba(15,23,42,0.12)]" style={{ borderTop: '2px solid ' + accent }}>
        <div className="mx-auto mb-1.5 h-1.5 w-1/2 rounded-full bg-slate-700/80" />
        <div className="mx-auto mb-1 h-1 w-1/3 rounded-full bg-slate-400/70" />
        <div className="mx-auto mb-2 h-1 w-1/5 rounded-full bg-slate-300" />
        {single ? (
          <div className="space-y-1">
            {[100, 92, 96, 84, 88, 62].map((w, i) => (
              <div key={i} className="h-[3px] rounded-full bg-slate-200" style={{ width: w + '%' }} />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {[0, 1].map((col) => (
              <div key={col} className="space-y-1">
                {[100, 94, 88, 96, 72, 90, 60].map((w, i) => (
                  <div key={i} className="h-[3px] rounded-full bg-slate-200" style={{ width: w + '%' }} />
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function TemplatesDialog() {
  const { t, locale } = useI18n();
  const dialog = useAppStore((s) => s.dialog);
  const setDialog = useAppStore((s) => s.setDialog);
  const open = dialog === 'templates';
  const [selectedId, setSelectedId] = useState('cvpr');
  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelectedId('cvpr');
    setName(t('dialog.templates.defaultProjectName'));
    setTitle('');
    setError('');
    setBusy(false);
  }, [open, t]);

  const selected = templateById(selectedId);
  const close = () => {
    if (busy) return;
    setDialog(null);
  };

  const handleCreate = async () => {
    if (busy) return;
    if (!name.trim()) {
      setError(t('dialog.templates.nameRequired'));
      return;
    }
    setBusy(true);
    try {
      const bundle = createProjectBundle({
        name,
        title: title.trim() || name.trim(),
        templateId: selectedId,
        description: t('dialog.newProject.defaultDesc'),
      });
      const mainDoc = bundle.documents.find((d) => d.path === 'main.tex') ?? bundle.documents[0];
      await makeProjectActive(bundle.project, bundle.documents, mainDoc);
      setDialog(null);
      useToastStore.getState().push({
        kind: 'success',
        title: t('dialog.templates.created'),
        description: t(selected.nameKey) + ' · ' + t('dialog.newProject.createdDesc'),
      });
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not write project files.');
    } finally {
      setBusy(false);
    }
  };

  const single = selectedId === 'neurips' || selectedId === 'blank';

  return (
    <Modal
      open={open}
      onClose={close}
      title={t('dialog.templates.title')}
      description={t('dialog.templates.subtitle')}
      size="xl"
      icon={<LayoutGrid className="h-4 w-4" />}
      footer={
        <>
          <span className="mr-auto inline-flex items-center gap-1.5 text-[10.5px] text-faint">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            {t('dialog.templates.previewNote')}
          </span>
          <Button variant="ghost" size="sm" onClick={close} disabled={busy}>{t('common.cancel')}</Button>
          <Button variant="primary" size="sm" onClick={handleCreate} loading={busy} icon={FilePlus2} data-testid="template-create">
            {t('dialog.templates.create')}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_280px]">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {PROJECT_TEMPLATES.map((tpl) => {
            const active = selectedId === tpl.id;
            return (
              <button
                key={tpl.id}
                type="button"
                data-testid={'template-card-' + tpl.id}
                onClick={() => { setSelectedId(tpl.id); }}
                aria-pressed={active}
                className={cn(
                  'group rounded-lg border p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                  active ? 'border-accent-line bg-accent-softer' : 'border-line bg-surface/50 hover:border-line-strong hover:bg-surface-2',
                )}
              >
                <TemplatePreview id={tpl.id} accent={tpl.accent} />
                <div className="mt-2.5 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className={cn('truncate text-[12.5px] font-semibold', active ? 'text-accent' : 'text-ink')}>{t(tpl.nameKey)}</div>
                    <div className="mt-0.5 truncate text-[10px] text-faint">{tpl.venueHint}</div>
                  </div>
                  <span className={cn('mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border', active ? 'border-accent bg-accent text-accent-ink' : 'border-line-strong text-transparent')}>
                    <Check className="h-2.5 w-2.5" aria-hidden="true" />
                  </span>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-muted">{t(tpl.descKey)}</p>
              </button>
            );
          })}
        </div>

        <div className="flex flex-col">
          <div className="rounded-lg border border-line bg-panel-2/60 p-3">
            <div className="eyebrow flex items-center gap-1.5"><LayoutGrid className="h-3 w-3" aria-hidden="true" />{t('dialog.templates.previewNote')}</div>
            <div className="mt-2.5">
              <TemplatePreview id={selectedId} accent={selected.accent} />
            </div>
            <div className="mt-2.5 flex items-center justify-between text-[11px]">
              <span className="font-medium text-ink">{t(selected.nameKey)}</span>
              <span className="text-faint">{single ? t('dialog.templates.layoutSingleCol') : t('dialog.templates.layoutTwoCol')}</span>
            </div>
            <p className="mt-1.5 text-[10.5px] leading-relaxed text-faint">{t(selected.descKey)}</p>
          </div>

          <div className="mt-3 space-y-3">
            <div>
              <label htmlFor="tpl-name" className="mb-1.5 block text-[11.5px] font-medium text-ink-2">{t('dialog.templates.projectName')} <span className="text-danger">*</span></label>
              <input
                id="tpl-name"
                data-testid="template-project-name"
                value={name}
                onChange={(event) => { setName(event.target.value); if (error) setError(''); }}
                placeholder={t('dialog.templates.projectNamePlaceholder')}
                className="input-base"
              />
              {error ? <p className="mt-1 flex items-center gap-1 text-[11px] text-danger" role="alert"><CircleAlert className="h-3 w-3" aria-hidden="true" />{error}</p> : null}
            </div>
            <div>
              <label htmlFor="tpl-title" className="mb-1.5 block text-[11.5px] font-medium text-ink-2">{t('dialog.templates.paperTitle')}</label>
              <input
                id="tpl-title"
                data-testid="template-paper-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder={t('dialog.templates.paperTitlePlaceholder')}
                className="input-base"
              />
            </div>
            <div className="flex items-start gap-2 rounded-md border border-line bg-surface/50 px-2.5 py-2 text-[10.5px] leading-relaxed text-muted">
              <Info className="mt-0.5 h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
              {t('dialog.templates.previewNote')}
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}

/* ----------------------------- Shortcuts ----------------------------- */

const SHORTCUT_ACTIONS = ['commandPalette', 'save', 'toggleSidebar', 'toggleAi', 'compile', 'find', 'toggleTheme', 'formula'] as const;

function ShortcutsDialog() {
  const { t } = useI18n();
  const dialog = useAppStore((s) => s.dialog);
  const setDialog = useAppStore((s) => s.setDialog);
  const shortcuts = useAppStore((s) => s.settings.shortcuts);
  const shortcutsEnabled = useAppStore((s) => s.settings.shortcutsEnabled);
  const open = dialog === 'shortcuts';

  return (
    <Modal
      open={open}
      onClose={() => setDialog(null)}
      title={t('dialog.shortcuts.title')}
      description={t('dialog.shortcuts.subtitle')}
      size="md"
      icon={<Keyboard className="h-4 w-4" />}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={() => setDialog(null)}>{t('dialog.shortcuts.close')}</Button>
          <Button
            variant="primary"
            size="sm"
            icon={Keyboard}
            onClick={() => {
              setDialog(null);
              navigateTo('settings');
            }}
          >
            {t('dialog.shortcuts.openSettings')}
          </Button>
        </>
      }
    >
      <div data-testid="shortcuts-dialog" className="space-y-3">
        <div className="overflow-hidden rounded-lg border border-line">
          {SHORTCUT_ACTIONS.map((action, index) => (
            <div key={action} className={cn('flex items-center justify-between gap-4 px-3 py-2.5', index > 0 && 'border-t border-line/70')}>
              <span className="text-[12.5px] text-ink-2">{t('shortcuts.' + action)}</span>
              {shortcutsEnabled ? (
                <span className="flex shrink-0 items-center gap-1">
                  {prettyCombo(shortcuts[action]).split(' + ').map((part, i) => (
                    <span key={i} className="flex items-center gap-1">
                      {i > 0 ? <span className="text-[9px] text-faint">+</span> : null}
                      <Kbd>{part}</Kbd>
                    </span>
                  ))}
                </span>
              ) : (
                <span className="text-[10.5px] text-faint">{t('dialog.shortcuts.disabled')}</span>
              )}
            </div>
          ))}
        </div>
        <div className="flex items-start gap-2 rounded-md border border-line bg-panel-2/60 px-3 py-2 text-[11px] leading-relaxed text-muted">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
          <div>
            <div>{t('dialog.shortcuts.note')}</div>
            <div className="mt-1 text-[10.5px] text-faint">
              {shortcutsEnabled ? t('dialog.shortcuts.enabled') : t('dialog.shortcuts.disabled')} · {t('dialog.shortcuts.openSettings')} → {t('nav.settings')}
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}

/* ----------------------------- About ----------------------------- */

function AboutDialog() {
  const { t } = useI18n();
  const dialog = useAppStore((s) => s.dialog);
  const setDialog = useAppStore((s) => s.setDialog);
  const open = dialog === 'about';
  const services = [
    { icon: Server, label: t('dialog.about.serviceCompiler') },
    { icon: BookOpen, label: t('dialog.about.servicePdf') },
    { icon: Sparkles, label: t('dialog.about.serviceAi') },
    { icon: LayoutGrid, label: t('dialog.about.serviceVenue') },
    { icon: FileCode2, label: t('dialog.about.serviceLiterature') },
  ];
  return (
    <Modal
      open={open}
      onClose={() => setDialog(null)}
      title={t('dialog.about.title')}
      description={t('dialog.about.version')}
      size="lg"
      icon={<Info className="h-4 w-4" />}
      footer={<Button variant="primary" size="sm" onClick={() => setDialog(null)}>{t('dialog.about.close')}</Button>}
    >
      <div data-testid="about-dialog" className="space-y-4">
        <div className="flex items-start gap-3 rounded-lg border border-line bg-panel-2/60 p-3.5">
          <LogoMark size={38} />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[15px] font-semibold tracking-[-0.02em] text-ink">EasyTex</span>
              <span className="rounded-sm border border-warn/30 bg-warn-soft px-1.5 py-0.5 text-[9.5px] font-medium text-warn">{t('app.version')}</span>
            </div>
            <p className="mt-1 text-[12px] font-medium text-accent">{t('dialog.about.tagline')}</p>
            <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">{t('dialog.about.body')}</p>
          </div>
        </div>

        <div>
          <div className="eyebrow mb-1.5">{t('dialog.about.statusTitle')}</div>
          <ul className="space-y-1.5 rounded-lg border border-line bg-surface/50 p-3 text-[11.5px] leading-relaxed text-ink-2">
            {[t('dialog.about.status1'), t('dialog.about.status2'), t('dialog.about.status3')].map((line, i) => (
              <li key={i} className="flex items-start gap-2">
                <span className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-warn" aria-hidden="true" />
                {line}
              </li>
            ))}
          </ul>
        </div>

        <div>
          <div className="eyebrow mb-1.5">{t('dialog.about.architecture')}</div>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {services.map((service) => {
              const Icon = service.icon;
              return (
                <div key={service.label} className="flex items-center gap-2 rounded-md border border-line bg-surface/50 px-2.5 py-2 text-[11.5px] text-ink-2">
                  <Icon className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                  <span className="min-w-0 flex-1">{service.label}</span>
                  <span className="shrink-0 rounded-sm border border-line px-1 py-0.5 font-mono text-[9px] text-faint">API</span>
                </div>
              );
            })}
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-muted">{t('dialog.about.backend')}</p>
        </div>

        <div className="flex items-start gap-2 rounded-md border border-line bg-panel-2/60 px-3 py-2 text-[10.5px] leading-relaxed text-faint">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" aria-hidden="true" />
          {t('dialog.about.localData')}
        </div>
      </div>
    </Modal>
  );
}

export function Dialogs() {
  return (
    <>
      <NewProjectDialog />
      <ImportLatexDialog />
      <TemplatesDialog />
      <ShortcutsDialog />
      <AboutDialog />
    </>
  );
}