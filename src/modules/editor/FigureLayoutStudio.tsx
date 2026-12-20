import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Image as ImageIcon, Info, LayoutPanelTop, MonitorPlay } from 'lucide-react';
import { Button, EmptyState, Segmented } from '@/components/ui';
import type { Figure, FigureLayout } from '@/types';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { toastError, toastSuccess } from '@/store/useToastStore';
import { useI18n } from '@/i18n';
import { navigateTo, openDocumentTab, openTableTab } from '@/lib/navigation';
import { findMainDocument } from '@/lib/sourceInsert';
import { cn } from '@/lib/cn';
import { clamp } from '@/lib/format';
import {
  FIGURE_PLACEMENTS,
  buildFigureLatex,
  copyToClipboard,
  effectiveFigureLayout,
  placementForSlot,
  placementLabelKey,
} from './editorUtils';
import { buildLayoutMeta } from './pdfModel';
import { FigureImage } from './FigureImage';
import { LayoutCanvas } from './LayoutCanvas';

interface FigureLayoutStudioProps {
  projectId: string;
}

const WIDTH_MIN = 35;
const WIDTH_MAX = 100;

/**
 * Figure properties & layout studio (layout tab): figure selector with live
 * thumbnails, accessible property controls, a draggable/resizable page
 * schematic, layout-intent summary and a copyable LaTeX figure snippet.
 * Changes persist through updateFigure and update the layout schematic live.
 */
export function FigureLayoutStudio({ projectId }: FigureLayoutStudioProps) {
  const { t } = useI18n();
  const figures = useProjectStore((state) => state.figures);
  const tables = useProjectStore((state) => state.tables);
  const documents = useProjectStore((state) => state.documents);
  const updateFigure = useProjectStore((state) => state.updateFigure);
  const selectedFigureId = useAppStore((state) => state.editorUi.selectedFigureId);
  const setEditorUi = useAppStore((state) => state.setEditorUi);
  const [justSaved, setJustSaved] = useState(false);
  const savedTimerRef = useRef<number | null>(null);

  const projectFigures = useMemo(() => figures.filter((figure) => figure.projectId === projectId), [figures, projectId]);
  const projectTables = useMemo(() => tables.filter((table) => table.projectId === projectId), [tables, projectId]);
  const mainDoc = useMemo(
    () => findMainDocument(projectId, documents.filter((doc) => doc.projectId === projectId)),
    [documents, projectId],
  );
  const meta = useMemo(
    () => buildLayoutMeta(mainDoc?.content ?? '', projectFigures, projectTables),
    [mainDoc?.content, projectFigures, projectTables],
  );
  const orderedFigures = meta.orderedFigures;
  const orderedTables = meta.orderedTables;

  const selectedItem = orderedFigures.find((item) => item.figure.id === selectedFigureId) ?? orderedFigures[0] ?? null;
  const selectedFigure = selectedItem?.figure ?? null;
  const layout = selectedFigure ? effectiveFigureLayout(selectedFigure) : null;
  const handleOpenTable = useCallback((tableId: string) => {
    openTableTab(projectId, tableId);
  }, [projectId]);

  /* Ensure a valid selected figure when entering the layout tab. */
  useEffect(() => {
    if (orderedFigures.length === 0) return;
    if (!selectedFigureId || !orderedFigures.some((item) => item.figure.id === selectedFigureId)) {
      setEditorUi({ selectedFigureId: orderedFigures[0].figure.id });
    }
  }, [orderedFigures, selectedFigureId, setEditorUi]);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current) window.clearTimeout(savedTimerRef.current);
    };
  }, []);

  const markSaved = useCallback(() => {
    setJustSaved(true);
    if (savedTimerRef.current) window.clearTimeout(savedTimerRef.current);
    savedTimerRef.current = window.setTimeout(() => {
      setJustSaved(false);
      savedTimerRef.current = null;
    }, 1800);
  }, []);

  const describeIntent = useCallback(
    (value: FigureLayout, section?: string): string => {
      const spanLabel = value.span === 'double' ? t('editor.layout.spanDouble') : t('editor.layout.spanSingle');
      const slotLabel = value.slot === 'top' ? t('editor.layout.slotTop') : value.slot === 'bottom' ? t('editor.layout.slotBottom') : t('editor.layout.slotMiddle');
      const sectionLabel = section ? t('editor.layout.intentAfter', { section }) : t('editor.layout.intentUnsectioned');
      return t('editor.layout.intentSummary', { span: spanLabel, slot: slotLabel, width: value.widthPct, section: sectionLabel });
    },
    [t],
  );

  const applyLayoutChange = useCallback(
    (figureId: string, patch: Partial<FigureLayout>, options?: { toast?: boolean }) => {
      const figure = useProjectStore.getState().figures.find((item) => item.id === figureId);
      if (!figure) return;
      const current = effectiveFigureLayout(figure);
      const next: FigureLayout = {
        slot: patch.slot ?? current.slot,
        span: patch.span ?? current.span,
        column: patch.column ?? current.column,
        widthPct: Math.round(clamp(patch.widthPct ?? current.widthPct, WIDTH_MIN, WIDTH_MAX)),
      };
      updateFigure(figureId, {
        layout: next,
        widthPct: next.widthPct,
        columns: next.span,
        placement: patch.slot ? placementForSlot(next.slot) : figure.placement ?? placementForSlot(next.slot),
      });
      markSaved();
      if (options?.toast) {
        toastSuccess(
          t('editor.layout.updated'),
          t('editor.layout.updatedDesc', { name: figure.name, summary: describeIntent(next, figure.section) }),
        );
      }
    },
    [describeIntent, markSaved, t, updateFigure],
  );

  const updateCaption = useCallback(
    (value: string) => {
      if (!selectedFigure) return;
      updateFigure(selectedFigure.id, { caption: value });
      markSaved();
    },
    [markSaved, selectedFigure, updateFigure],
  );

  const updateLabel = useCallback(
    (value: string) => {
      if (!selectedFigure) return;
      updateFigure(selectedFigure.id, { label: value });
      markSaved();
    },
    [markSaved, selectedFigure, updateFigure],
  );

  const updatePlacement = useCallback(
    (value: Figure['placement']) => {
      if (!selectedFigure) return;
      updateFigure(selectedFigure.id, { placement: value });
      markSaved();
    },
    [markSaved, selectedFigure, updateFigure],
  );

  const updateSection = useCallback(
    (value: string) => {
      if (!selectedFigure) return;
      updateFigure(selectedFigure.id, { section: value || undefined });
      markSaved();
    },
    [markSaved, selectedFigure, updateFigure],
  );

  const latexSnippet = useMemo(
    () => (selectedFigure && layout ? buildFigureLatex(selectedFigure, layout) : ''),
    [layout, selectedFigure],
  );

  const handleCopyLatex = useCallback(async () => {
    if (!selectedFigure || !latexSnippet) return;
    const ok = await copyToClipboard(latexSnippet);
    if (ok) {
      toastSuccess(
        t('editor.layout.copied'),
        t('editor.layout.copiedDesc', { label: selectedFigure.label || selectedFigure.name }),
      );
    } else {
      toastError(t('editor.toast.copyFailed'));
    }
  }, [latexSnippet, selectedFigure, t]);

  const handleOpenPreview = useCallback(() => {
    if (!mainDoc) return;
    openDocumentTab(projectId, mainDoc.id);
    useAppStore.getState().setEditorUi({ mode: 'split' });
  }, [mainDoc, projectId]);

  if (orderedFigures.length === 0) {
    return (
      <div data-testid="layout-studio" className="ed-layout-studio flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-canvas">
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
          <EmptyState
            icon={ImageIcon}
            title={t('editor.layout.noFiguresTitle')}
            description={t('editor.layout.noFiguresDesc')}
            action={
              <Button size="sm" icon={LayoutPanelTop} onClick={() => navigateTo('figure')}>
                {t('editor.layout.goFigures')}
              </Button>
            }
            className="max-w-md"
          />
        </div>
      </div>
    );
  }

  const figureNumber = selectedItem?.number ?? 1;
  const placementValue = selectedFigure?.placement ?? (layout ? placementForSlot(layout.slot) : 'htbp');
  const sectionValue = selectedFigure?.section ?? '';
  const sectionOptions = Array.from(new Set(meta.sectionTitles.filter(Boolean)));

  return (
    <div data-testid="layout-studio" className="ed-layout-studio flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-canvas">
      <header className="layout-studio-header">
        <div className="layout-studio-heading">
          <span className="layout-studio-icon">
            <LayoutPanelTop className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="layout-studio-title">{t('editor.layout.title')}</h2>
            <p className="layout-studio-subtitle">{t('editor.layout.subtitle')}</p>
          </div>
        </div>
        <div className="layout-studio-header-actions">
          <span className={cn('layout-saved', justSaved && 'is-visible')} aria-live="polite">
            <Check className="h-3 w-3" aria-hidden="true" />
            {t('editor.layout.saved')}
          </span>
          <Button
            size="xs"
            variant="secondary"
            icon={MonitorPlay}
            disabled={!mainDoc}
            onClick={handleOpenPreview}
            title={t('editor.layout.openPreviewHint')}
            data-testid="layout-open-preview"
          >
            {t('editor.layout.openPreview')}
          </Button>
        </div>
      </header>

      <div className="layout-studio-body">
        <aside className="layout-side" aria-label={t('editor.layout.properties')}>
          <div className="layout-side-section">
            <div className="layout-side-head">
              <span className="ed-field-label">{t('editor.layout.figures')}</span>
              <span className="layout-side-count">{orderedFigures.length}</span>
            </div>
            <div className="layout-fig-list" role="listbox" aria-label={t('editor.layout.figures')}>
              {orderedFigures.map((item) => {
                const active = item.figure.id === selectedFigure?.id;
                return (
                  <button
                    key={item.figure.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={cn('layout-fig-item', active && 'is-active')}
                    onClick={() => setEditorUi({ selectedFigureId: item.figure.id })}
                    data-testid={'layout-figure-item-' + item.figure.id}
                  >
                    <span className="layout-fig-thumb">
                      <FigureImage figure={item.figure} compact />
                    </span>
                    <span className="layout-fig-item-text">
                      <span className="layout-fig-item-title">
                        <span className="layout-fig-num">{t('editor.layout.figLabel', { n: item.number })}</span>
                        <span className="layout-fig-item-name">{item.figure.name}</span>
                      </span>
                      <span className="layout-fig-item-meta">
                        {item.layout.slot === 'top'
                          ? t('editor.layout.slotTop')
                          : item.layout.slot === 'bottom'
                            ? t('editor.layout.slotBottom')
                            : t('editor.layout.slotMiddle')}
                        {' · '}
                        {item.layout.span === 'double' ? t('editor.layout.spanDouble') : t('editor.layout.spanSingle')}
                        {' · '}
                        {item.layout.widthPct}%
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {selectedFigure && layout ? (
            <div className="layout-side-section layout-props">
              <div className="layout-side-head">
                <span className="ed-field-label">{t('editor.layout.properties')}</span>
                <span className="layout-side-count">
                  {t('editor.layout.figLabel', { n: figureNumber })}
                </span>
              </div>

              <div className="layout-field">
                <label htmlFor="layout-caption" className="layout-field-label">
                  {t('editor.layout.caption')}
                </label>
                <textarea
                  id="layout-caption"
                  className="layout-textarea"
                  rows={4}
                  value={selectedFigure.caption}
                  placeholder={t('editor.layout.captionPlaceholder')}
                  onChange={(event) => updateCaption(event.target.value)}
                  data-testid="layout-caption-input"
                />
              </div>

              <div className="layout-field">
                <label htmlFor="layout-label" className="layout-field-label">
                  {t('editor.layout.label')}
                </label>
                <input
                  id="layout-label"
                  type="text"
                  className="input-base layout-input"
                  value={selectedFigure.label}
                  placeholder={t('editor.layout.labelPlaceholder')}
                  spellCheck={false}
                  onChange={(event) => updateLabel(event.target.value)}
                  data-testid="layout-label-input"
                />
              </div>

              <div className="layout-field">
                <div className="layout-field-row">
                  <label htmlFor="layout-width" className="layout-field-label">
                    {t('editor.layout.width')}
                  </label>
                  <span className="layout-field-value">{t('editor.layout.widthValue', { n: layout.widthPct })}</span>
                </div>
                <input
                  id="layout-width"
                  type="range"
                  min={WIDTH_MIN}
                  max={WIDTH_MAX}
                  step={1}
                  value={layout.widthPct}
                  className="layout-range"
                  aria-valuetext={t('editor.layout.widthValue', { n: layout.widthPct })}
                  onChange={(event) => applyLayoutChange(selectedFigure.id, { widthPct: Number(event.target.value) })}
                  data-testid="layout-width-slider"
                />
                <div className="layout-range-scale" aria-hidden="true">
                  <span>{WIDTH_MIN}%</span>
                  <span>{WIDTH_MAX}%</span>
                </div>
              </div>

              <div className="layout-field">
                <div className="layout-field-row">
                  <span className="layout-field-label">{t('editor.layout.span')}</span>
                </div>
                <div data-testid="layout-span">
                  <Segmented<FigureLayout['span']>
                    fullWidth
                    size="xs"
                    value={layout.span}
                    onChange={(value) => applyLayoutChange(selectedFigure.id, { span: value })}
                    ariaLabel={t('editor.layout.span')}
                    options={[
                      { value: 'single', label: t('editor.layout.spanSingle'), title: t('editor.layout.spanSingle') },
                      { value: 'double', label: t('editor.layout.spanDouble'), title: t('editor.layout.spanDouble') },
                    ]}
                  />
                </div>
              </div>

              <div className="layout-field">
                <div className="layout-field-row">
                  <span className="layout-field-label">{t('editor.layout.column')}</span>
                </div>
                <div data-testid="layout-column">
                  <Segmented<FigureLayout['column']>
                    fullWidth
                    size="xs"
                    value={layout.column}
                    onChange={(value) => applyLayoutChange(selectedFigure.id, { column: value })}
                    ariaLabel={t('editor.layout.column')}
                    options={[
                      { value: 'left', label: t('editor.layout.columnLeft'), disabled: layout.span === 'double' },
                      { value: 'right', label: t('editor.layout.columnRight'), disabled: layout.span === 'double' },
                    ]}
                  />
                </div>
                <p className="layout-field-hint">{t('editor.layout.columnHint')}</p>
              </div>

              <div className="layout-field">
                <div className="layout-field-row">
                  <span className="layout-field-label">{t('editor.layout.slot')}</span>
                </div>
                <div data-testid="layout-slot">
                  <Segmented<FigureLayout['slot']>
                    fullWidth
                    size="xs"
                    value={layout.slot}
                    onChange={(value) => applyLayoutChange(selectedFigure.id, { slot: value })}
                    ariaLabel={t('editor.layout.slot')}
                    options={[
                      { value: 'top', label: t('editor.layout.slotTopShort'), title: t('editor.layout.slotTop') },
                      { value: 'middle', label: t('editor.layout.slotMiddleShort'), title: t('editor.layout.slotMiddle') },
                      { value: 'bottom', label: t('editor.layout.slotBottomShort'), title: t('editor.layout.slotBottom') },
                    ]}
                  />
                </div>
              </div>

              <div className="layout-field">
                <label htmlFor="layout-placement" className="layout-field-label">
                  {t('editor.layout.placement')}
                </label>
                <select
                  id="layout-placement"
                  className="select-base layout-select"
                  value={placementValue}
                  onChange={(event) => updatePlacement(event.target.value as Figure['placement'])}
                  data-testid="layout-placement-select"
                >
                  {FIGURE_PLACEMENTS.map((placement) => (
                    <option key={placement} value={placement}>
                      {t(placementLabelKey(placement))}
                    </option>
                  ))}
                </select>
                <p className="layout-field-hint">{t('editor.layout.placementHint')}</p>
              </div>

              <div className="layout-field">
                <label htmlFor="layout-section" className="layout-field-label">
                  {t('editor.layout.section')}
                </label>
                <select
                  id="layout-section"
                  className="select-base layout-select"
                  value={sectionOptions.includes(sectionValue) ? sectionValue : ''}
                  onChange={(event) => updateSection(event.target.value)}
                  data-testid="layout-section-select"
                >
                  <option value="">{t('editor.layout.sectionNone')}</option>
                  {sectionValue && !sectionOptions.includes(sectionValue) ? (
                    <option value={sectionValue}>{sectionValue}</option>
                  ) : null}
                  {sectionOptions.map((title) => (
                    <option key={title} value={title}>
                      {title}
                    </option>
                  ))}
                </select>
                <p className="layout-field-hint">{t('editor.layout.sectionHint')}</p>
              </div>
            </div>
          ) : null}
        </aside>

        <main className="layout-main">
          <section className="layout-card layout-canvas-card">
            <div className="layout-card-head">
              <div className="min-w-0">
                <h3 className="layout-card-title">{t('editor.layout.canvasTitle')}</h3>
                <p className="layout-card-hint">{t('editor.layout.canvasHint')}</p>
              </div>
              <span className="layout-legend">
                <Info className="h-3 w-3" aria-hidden="true" />
                {t('editor.layout.legendDrag')}
              </span>
            </div>
            <LayoutCanvas
              orderedFigures={orderedFigures}
              orderedTables={orderedTables}
              meta={meta}
              selectedFigureId={selectedFigure?.id ?? null}
              onSelect={(figureId) => setEditorUi({ selectedFigureId: figureId })}
              onLayoutChange={(figureId, patch) => applyLayoutChange(figureId, patch)}
              onDropFigure={(figureId, patch) => applyLayoutChange(figureId, patch, { toast: true })}
              onOpenTable={handleOpenTable}
            />
          </section>

          <div className="layout-bottom-grid">
            <section className="layout-card">
              <div className="layout-card-head">
                <h3 className="layout-card-title">{t('editor.layout.intentTitle')}</h3>
              </div>
              {selectedFigure && layout ? (
                <div className="layout-intent">
                  <div className="layout-intent-figure">
                    <span className="layout-fig-num">{t('editor.layout.figLabel', { n: figureNumber })}</span>
                    <span className="layout-intent-name">{selectedFigure.name}</span>
                  </div>
                  <p className="layout-intent-summary" data-testid="layout-intent-summary">
                    {describeIntent(layout, selectedFigure.section)}
                  </p>
                  <div className="layout-intent-meta">
                    <span>{t('editor.layout.label')}: {selectedFigure.label || '—'}</span>
                    <span>{t('editor.layout.placement')}: {t(placementLabelKey(placementValue))}</span>
                    <span>{t('editor.layout.section')}: {selectedFigure.section || t('editor.layout.sectionNone')}</span>
                  </div>
                  <p className="layout-intent-note">
                    <Info className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>{t('editor.layout.intentNote')}</span>
                  </p>
                </div>
              ) : null}
            </section>

            <section className="layout-card">
              <div className="layout-card-head">
                <h3 className="layout-card-title">{t('editor.layout.latexTitle')}</h3>
                <Button
                  size="xs"
                  variant="secondary"
                  icon={Copy}
                  onClick={handleCopyLatex}
                  disabled={!latexSnippet}
                  data-testid="layout-copy-latex"
                >
                  {t('editor.layout.copyLatex')}
                </Button>
              </div>
              <pre className="layout-latex" data-testid="layout-latex-snippet">{latexSnippet}</pre>
              <p className="layout-intent-note">
                <Info className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>{t('editor.layout.latexNote')}</span>
              </p>
            </section>
          </div>
        </main>
      </div>
    </div>
  );
}
