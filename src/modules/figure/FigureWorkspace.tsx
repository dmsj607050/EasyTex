import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Image as ImageIcon, ImageOff, Info, LayoutGrid, Maximize2, Plus, Trash2, Upload } from 'lucide-react';
import type { ChartConfig, Figure } from '@/types';
import { useI18n } from '@/i18n';
import { openLayoutTab } from '@/lib/navigation';
import { ensureProjectFilesReady, importAssetFile } from '@/lib/projectFiles';
import { findMainDocument, insertLatexAtCursor } from '@/lib/sourceInsert';
import { getProjectFileSystem } from '@/services';
import { useEditorStore } from '@/store/useEditorStore';
import { Badge, Button, EmptyState, IconButton, Modal, PageHeader } from '@/components/ui';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { toastError, toastInfo, toastSuccess } from '@/store/useToastStore';
import { formatClockTime } from './charts/chartMath';
import { AssetRail } from './components/AssetRail';
import { ChartBuilder } from './components/ChartBuilder';
import { EditorHeader } from './components/EditorHeader';
import { FigureProperties } from './components/FigureProperties';
import { NewFigureModal } from './components/NewFigureModal';
import { PaperPreview } from './components/PaperPreview';
import { ExportError, exportFigure, renderFigurePng, type ExportFormat } from './exportFigure';
import {
  MAX_IMPORT_BYTES,
  buildLayoutPatch,
  buildLatexSnippet,
  copyTextToClipboard,
  createChartFigure,
  createImportedFigure,
  exportBaseName,
  isSupportedImageFile,
  readFileAsDataUrl,
} from './figureUtils';
import './figure.css';

function pickSelection(list: Figure[], preferredId: string | null): string | null {
  if (preferredId && list.some((figure) => figure.id === preferredId)) return preferredId;
  return list[0]?.id ?? null;
}

export default function FigureWorkspace() {
  const { t } = useI18n();
  const activeProjectId = useAppStore((state) => state.activeProjectId);
  const projects = useProjectStore((state) => state.projects);
  const allFigures = useProjectStore((state) => state.figures);
  const addFigure = useProjectStore((state) => state.addFigure);
  const updateFigure = useProjectStore((state) => state.updateFigure);
  const deleteFigure = useProjectStore((state) => state.deleteFigure);

  const project = projects.find((item) => item.id === activeProjectId) ?? null;
  const projectFigures = useMemo(
    () => allFigures.filter((figure) => figure.projectId === activeProjectId),
    [allFigures, activeProjectId],
  );

  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const list = useProjectStore.getState().figures.filter((figure) => figure.projectId === activeProjectId);
    return pickSelection(list, useAppStore.getState().editorUi.selectedFigureId);
  });
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [newChartOpen, setNewChartOpen] = useState(false);
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const [inserting, setInserting] = useState(false);
  const [insertOpen, setInsertOpen] = useState(false);
  const [targetDocumentId, setTargetDocumentId] = useState('');
  const [zoomOpen, setZoomOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Figure | null>(null);

  const previousProjectRef = useRef(activeProjectId);
  const chartSvgRef = useRef<SVGSVGElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const editorBodyRef = useRef<HTMLDivElement | null>(null);

  // Keep selection valid across project switches and figure creation / deletion.
  useEffect(() => {
    const app = useAppStore.getState();
    const list = useProjectStore.getState().figures.filter((figure) => figure.projectId === activeProjectId);
    if (previousProjectRef.current !== activeProjectId) {
      previousProjectRef.current = activeProjectId;
      const nextId = pickSelection(list, app.editorUi.selectedFigureId);
      setSelectedId(nextId);
      if (app.editorUi.selectedFigureId !== nextId) app.setEditorUi({ selectedFigureId: nextId });
      return;
    }
    if (selectedId && list.some((figure) => figure.id === selectedId)) return;
    const nextId = pickSelection(list, app.editorUi.selectedFigureId);
    setSelectedId(nextId);
    if (app.editorUi.selectedFigureId !== nextId) app.setEditorUi({ selectedFigureId: nextId });
  }, [activeProjectId, projectFigures, selectedId]);

  // The figure sidebar in the editor shell can request a figure via a custom event.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string }>).detail;
      const id = detail?.id;
      if (!id) return;
      const state = useAppStore.getState();
      const list = useProjectStore.getState().figures.filter((figure) => figure.projectId === state.activeProjectId);
      if (!list.some((figure) => figure.id === id)) return;
      setSelectedId(id);
      if (state.editorUi.selectedFigureId !== id) state.setEditorUi({ selectedFigureId: id });
    };
    window.addEventListener('eastex:figure-select', handler);
    return () => window.removeEventListener('eastex:figure-select', handler);
  }, []);

  // Reset transient UI when switching figures / projects.
  useEffect(() => {
    editorBodyRef.current?.scrollTo({ top: 0 });
    setZoomOpen(false);
    setDeleteTarget(null);
  }, [selectedId]);

  useEffect(() => {
    setNewChartOpen(false);
    setZoomOpen(false);
    setInsertOpen(false);
    setDeleteTarget(null);
  }, [activeProjectId]);

  const selected = projectFigures.find((figure) => figure.id === selectedId) ?? null;
  const chartConfig: ChartConfig | null = selected?.chartConfig ?? null;
  const selectedWidthPct = selected ? Math.min(100, Math.max(35, Math.round(selected.widthPct || 90))) : 90;

  const savedLabel = useMemo(() => {
    if (!selected) return '';
    const date = new Date(selected.updatedAt);
    if (Number.isNaN(date.getTime())) return t('figure.editor.autoSaved');
    return t('figure.editor.savedAt', { time: formatClockTime(date) });
  }, [selected, t]);

  const handleSelect = (id: string) => {
    setSelectedId(id);
    useAppStore.getState().setEditorUi({ selectedFigureId: id });
  };

  const handlePatch = useCallback(
    (patch: Partial<Figure>) => {
      if (!selected) return;
      const layoutPatch = buildLayoutPatch(selected, patch);
      updateFigure(selected.id, { ...patch, ...layoutPatch });
    },
    [selected, updateFigure],
  );

  const handleChartChange = (next: ChartConfig) => {
    if (!selected) return;
    updateFigure(selected.id, { chartConfig: next });
  };

  const handleOpenLayout = () => {
    useAppStore.getState().setEditorUi({ selectedFigureId: selected?.id ?? null });
    openLayoutTab(activeProjectId);
    toastInfo(t('figure.toast.layoutOpened'), t('figure.toast.layoutOpenedDesc'));
  };

  const handleCopyLatex = async () => {
    if (!selected) return;
    const ok = await copyTextToClipboard(buildLatexSnippet(selected));
    if (ok) toastSuccess(t('figure.toast.copiedLatex'), t('figure.toast.copiedLatexDesc'));
    else toastError(t('figure.toast.copyFailed'), t('figure.toast.copyFailedDesc'));
  };

  const projectTexDocs = useProjectStore((state) => state.documents)
    .filter((doc) => doc.projectId === activeProjectId && /\.tex$/i.test(doc.path));

  const openInsertPaper = () => {
    if (!projectTexDocs.length) {
      toastError(t('figure.insert.noDocument'));
      return;
    }
    const cursor = useEditorStore.getState().cursor;
    const app = useAppStore.getState();
    const activeTab = app.editorTabs[activeProjectId]?.find((tab) => tab.id === app.editorActiveTab[activeProjectId]);
    const target = projectTexDocs.find((doc) => activeTab?.kind === 'file' && doc.id === activeTab.fileId)
      ?? projectTexDocs.find((doc) => doc.id === cursor?.documentId)
      ?? findMainDocument(activeProjectId, projectTexDocs);
    setTargetDocumentId(target?.id ?? projectTexDocs[0].id);
    setInsertOpen(true);
  };

  const handleInsertPaper = async () => {
    if (!selected || inserting || !project) return;
    const target = useProjectStore.getState().documents.find(
      (doc) => doc.projectId === activeProjectId && doc.id === targetDocumentId && /\.tex$/i.test(doc.path),
    );
    if (!target) {
      toastError(t('figure.insert.noDocument'));
      return;
    }
    setInserting(true);
    try {
      const blob = await renderFigurePng(selected, chartSvgRef.current);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await ensureProjectFilesReady();
      const entries = await getProjectFileSystem().listFiles(activeProjectId);
      const existing = new Set(entries.map((entry) => entry.path.toLowerCase()));
      const base = exportBaseName(selected);
      let filename = base + '.png';
      let suffix = 2;
      while (existing.has(('figures/' + filename).toLowerCase())) filename = base + '-' + suffix++ + '.png';
      if (useAppStore.getState().activeProjectId !== activeProjectId) throw new Error(t('figure.insert.projectChanged'));
      const asset = await importAssetFile(activeProjectId, { name: filename, bytes, mime: 'image/png' }, 'figures');
      if (useAppStore.getState().activeProjectId !== activeProjectId) {
        toastInfo(t('figure.insert.savedOnly'), asset.path);
        return;
      }
      insertLatexAtCursor(activeProjectId, target.id, buildLatexSnippet(selected, asset.path));
      setInsertOpen(false);
      useAppStore.getState().setActiveModule('editor');
      toastInfo(t('figure.insert.saved'), t('figure.insert.savedDesc', { path: asset.path }));
    } catch (error) {
      toastError(t('figure.insert.failed'), error instanceof Error ? error.message : String(error));
    } finally {
      setInserting(false);
    }
  };

  const handleCreateChart = (type: ChartConfig['chartType']) => {
    const name = t('figure.newName.' + type);
    const figure = createChartFigure(activeProjectId, type, name);
    addFigure(figure);
    setSelectedId(figure.id);
    useAppStore.getState().setEditorUi({ selectedFigureId: figure.id });
    toastSuccess(t('figure.toast.created'), t('figure.toast.createdDesc', { name: figure.name }));
  };

  const handleImportClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!isSupportedImageFile(file)) {
      toastError(t('figure.toast.importType'), t('figure.toast.importTypeDesc'));
      return;
    }
    if (file.size >= MAX_IMPORT_BYTES) {
      toastError(t('figure.toast.importTooLarge'), t('figure.toast.importTooLargeDesc'));
      return;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const figure = createImportedFigure(activeProjectId, file, dataUrl);
      addFigure(figure);
      setSelectedId(figure.id);
      useAppStore.getState().setEditorUi({ selectedFigureId: figure.id });
      toastSuccess(t('figure.toast.imported'), t('figure.toast.importedDesc', { name: figure.name }));
    } catch {
      toastError(t('figure.toast.importFailed'), t('figure.toast.importFailedDesc'));
    }
  };

  const handleExport = async (format: ExportFormat) => {
    if (!selected || exporting) return;
    setExporting(format);
    try {
      const outcome = await exportFigure({ figure: selected, chartSvg: chartSvgRef.current, format });
      const title =
        format === 'svg'
          ? t('figure.toast.exportedSvg')
          : format === 'png'
            ? t('figure.toast.exportedPng')
            : t('figure.toast.exportedPdf');
      if (format === 'svg' && outcome.embeddedRaster) {
        toastSuccess(t('figure.toast.exportedRasterSvg'), t('figure.toast.exportedRasterSvgDesc', { file: outcome.filename }));
      } else {
        toastSuccess(title, t('figure.toast.exportedDesc', { file: outcome.filename }));
      }
    } catch (error) {
      if (error instanceof ExportError && error.code === 'no-chart') {
        toastError(t('figure.toast.exportNoSvg'), t('figure.toast.exportNoSvgDesc'));
      } else if (error instanceof ExportError && error.code === 'no-asset') {
        toastError(t('figure.toast.exportNoAsset'), t('figure.toast.exportNoAssetDesc'));
      } else if (error instanceof ExportError && error.code === 'tainted') {
        toastError(t('figure.toast.exportTainted'), t('figure.toast.exportTaintedDesc'));
      } else {
        toastError(t('figure.toast.exportFailed'), t('figure.toast.exportFailedDesc', { format: format.toUpperCase() }));
      }
    } finally {
      setExporting(null);
    }
  };

  const handleConfirmDelete = () => {
    const target = deleteTarget;
    if (!target) return;
    const index = projectFigures.findIndex((figure) => figure.id === target.id);
    const remaining = projectFigures.filter((figure) => figure.id !== target.id);
    const neighbor = remaining[Math.min(Math.max(index, 0), remaining.length - 1)] ?? null;
    deleteFigure(target.id);
    const nextId = neighbor?.id ?? null;
    setSelectedId(nextId);
    useAppStore.getState().setEditorUi({ selectedFigureId: nextId });
    setDeleteTarget(null);
    toastInfo(t('figure.toast.deleted'), t('figure.toast.deletedDesc', { name: target.name }));
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-canvas" data-testid="figure-workspace">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/svg+xml,image/png,image/jpeg,.svg,.png,.jpg,.jpeg"
        onChange={handleFileChange}
        data-testid="figure-import-input"
        aria-label={t('figure.actions.importImage')}
        className="hidden"
        tabIndex={-1}
      />

      <div className="shrink-0 px-4 pb-3 pt-3.5">
        <PageHeader
          eyebrow={t('figure.eyebrow')}
          icon={ImageIcon}
          title={t('figure.title')}
          description={t('figure.desc')}
          meta={
            <>
              {project ? (
                <Badge variant="outline" size="xs" data-testid="figure-project-badge">
                  {project.name}
                </Badge>
              ) : null}
            </>
          }
          actions={
            <>
              <Button
                variant="primary"
                size="sm"
                icon={Plus}
                onClick={() => setNewChartOpen(true)}
                data-testid="figure-new-chart"
              >
                {t('figure.actions.newChart')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon={Upload}
                onClick={handleImportClick}
                data-testid="figure-import-image"
              >
                {t('figure.actions.importImage')}
              </Button>
            </>
          }
        />
      </div>

      <div className="flex min-h-0 flex-1 border-t border-line">
        <AssetRail
          projectId={activeProjectId}
          figures={projectFigures}
          selectedId={selectedId}
          onSelect={handleSelect}
          collapsed={railCollapsed}
          onToggleCollapsed={() => setRailCollapsed((value) => !value)}
        />

        <div className="figure-editor-pane flex min-h-0 min-w-0 flex-1 flex-col bg-center">
          {selected ? (
            <>
              <EditorHeader
                figure={selected}
                savedLabel={savedLabel}
                exporting={exporting}
                onNameChange={(name) => handlePatch({ name })}
                onCopyLatex={handleCopyLatex}
                onInsert={openInsertPaper}
                inserting={inserting}
                onOpenLayout={handleOpenLayout}
                onExport={handleExport}
              />
              <div ref={editorBodyRef} className="min-h-0 flex-1 overflow-y-auto thin-scroll">
                <div className="p-3.5">
                  <div className="figure-editor-grid">
                    <div className="flex min-w-0 flex-col gap-3.5">
                      <section className="panel-card min-w-0 overflow-hidden" data-testid="figure-preview-card">
                        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3.5 py-2.5">
                          <div className="flex min-w-0 items-center gap-2">
                            <ImageIcon className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                            <h3 className="truncate text-[12px] font-semibold text-ink">{t('figure.preview.title')}</h3>
                            <Badge variant="neutral" size="xs">
                              {t('figure.preview.paper')}
                            </Badge>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="hidden text-[10.5px] tabular-nums text-muted sm:inline">
                              {t('figure.preview.widthMeta', {
                                width: selectedWidthPct,
                                columns:
                                  selected.columns === 'double'
                                    ? t('figure.preview.columnsDouble')
                                    : t('figure.preview.columnsSingle'),
                              })}
                            </span>
                            <IconButton
                              label={t('figure.actions.enlarge')}
                              icon={Maximize2}
                              size="sm"
                              onClick={() => setZoomOpen(true)}
                              data-testid="figure-preview-zoom"
                              className="border border-line bg-surface hover:border-line-strong"
                            />
                          </div>
                        </header>
                        <div className="figure-preview-stage p-2.5 sm:p-3">
                          <PaperPreview
                            figure={selected}
                            chartConfig={chartConfig}
                            chartRef={chartSvgRef}
                            interactive
                            testId="figure-preview"
                          />
                        </div>
                        <footer className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-line px-3.5 py-2 text-[10px] text-faint">
                          <span className="inline-flex items-center gap-1.5">
                            <Info className="h-3 w-3 shrink-0" aria-hidden="true" />
                            {t('figure.preview.layoutWidth')}
                          </span>
                          <span className="font-mono text-[9.5px]">{selected.label || '—'}</span>
                        </footer>
                      </section>

                      {chartConfig ? (
                        <ChartBuilder figure={selected} config={chartConfig} onChange={handleChartChange} />
                      ) : null}
                    </div>

                    <div className="min-w-0">
                      <FigureProperties
                        figure={selected}
                        onPatch={handlePatch}
                        onRequestDelete={() => setDeleteTarget(selected)}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-5">
              <EmptyState
                icon={ImageOff}
                title={t('figure.editor.emptyTitle')}
                description={t('figure.editor.emptyDesc')}
                action={
                  <>
                    <Button
                      variant="primary"
                      size="sm"
                      icon={Plus}
                      onClick={() => setNewChartOpen(true)}
                      data-testid="figure-empty-new-chart"
                    >
                      {t('figure.actions.newChart')}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={Upload}
                      onClick={handleImportClick}
                      data-testid="figure-empty-import"
                    >
                      {t('figure.actions.importImage')}
                    </Button>
                  </>
                }
                className="w-full max-w-lg"
              />
            </div>
          )}
        </div>
      </div>

      <NewFigureModal open={newChartOpen} onClose={() => setNewChartOpen(false)} onPick={handleCreateChart} />

      <Modal
        open={insertOpen}
        onClose={() => { if (!inserting) setInsertOpen(false); }}
        title={t('figure.insert.chooseTitle')}
        description={t('figure.insert.chooseDescription')}
        size="sm"
        footer={
          <>
            <Button variant="ghost" size="sm" disabled={inserting} onClick={() => setInsertOpen(false)}>
              {t('figure.insert.cancel')}
            </Button>
            <Button variant="primary" size="sm" loading={inserting} disabled={inserting || !targetDocumentId} onClick={handleInsertPaper} data-testid="figure-insert-confirm">
              {t('figure.actions.insertPaper')}
            </Button>
          </>
        }
      >
        <label htmlFor="figure-target-document" className="mb-2 block text-[12px] font-medium text-ink">
          {t('figure.insert.documentLabel')}
        </label>
        <select id="figure-target-document" className="select-base w-full" value={targetDocumentId} onChange={(event) => setTargetDocumentId(event.target.value)} data-testid="figure-target-document">
          {projectTexDocs.map((doc) => <option key={doc.id} value={doc.id}>{doc.path}</option>)}
        </select>
        <p className="mt-3 text-[11px] leading-relaxed text-muted">{t('figure.insert.snapshotHint')}</p>
      </Modal>

      <Modal
        open={zoomOpen && Boolean(selected)}
        onClose={() => setZoomOpen(false)}
        title={t('figure.preview.zoomTitle')}
        description={selected ? selected.name : undefined}
        icon={<Maximize2 className="h-4 w-4" aria-hidden="true" />}
        size="xl"
        footer={
          <>
            <span className="mr-auto hidden items-center gap-1.5 text-[10.5px] text-faint sm:inline-flex">
              <Info className="h-3 w-3 shrink-0" aria-hidden="true" />
              {t('figure.preview.zoomHint')}
            </span>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setZoomOpen(false)}
              data-testid="figure-preview-zoom-close"
            >
              {t('figure.preview.close')}
            </Button>
          </>
        }
      >
        <div data-testid="figure-preview-zoom-modal" className="figure-preview-stage rounded-lg p-3 sm:p-4">
          {selected ? (
            <PaperPreview
              figure={selected}
              chartConfig={chartConfig}
              large
              interactive={false}
              testId="figure-preview-zoomed"
            />
          ) : null}
        </div>
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title={t('figure.props.removeConfirmTitle')}
        icon={<Trash2 className="h-4 w-4" aria-hidden="true" />}
        size="sm"
        footer={
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setDeleteTarget(null)}
              data-testid="figure-delete-cancel"
            >
              {t('figure.props.removeCancel')}
            </Button>
            <Button
              variant="danger"
              size="sm"
              icon={Trash2}
              onClick={handleConfirmDelete}
              data-testid="figure-delete-confirm"
            >
              {t('figure.props.removeConfirm')}
            </Button>
          </>
        }
      >
        <div data-testid="figure-delete-modal" className="flex flex-col gap-2.5 text-[12px] leading-relaxed text-ink-2">
          <p>{t('figure.props.removeConfirmBody', { name: deleteTarget?.name ?? '' })}</p>
        </div>
      </Modal>
    </div>
  );
}
