import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Figure, FigureLayout, PaperTable } from '@/types';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { clamp } from '@/lib/format';
import { FigureImage } from './FigureImage';
import { TablePreview } from './TablePreview';
import type { LayoutMeta, OrderedFigure, OrderedTable } from './pdfModel';

type Slot = FigureLayout['slot'];
type Span = FigureLayout['span'];
type Column = FigureLayout['column'];

interface DropTarget {
  slot: Slot;
  span: Span;
  column: Column;
}

interface DragState {
  figureId: string;
  number: number;
  name: string;
  layout: FigureLayout;
  x: number;
  y: number;
  target: DropTarget | null;
}

interface ResizeState {
  figureId: string;
  widthPct: number;
}

const ZONES: Slot[] = ['top', 'middle', 'bottom'];

interface LayoutCanvasProps {
  orderedFigures: OrderedFigure[];
  orderedTables: OrderedTable[];
  meta: LayoutMeta;
  selectedFigureId: string | null;
  onSelect: (figureId: string) => void;
  onLayoutChange: (figureId: string, patch: Partial<FigureLayout>) => void;
  onDropFigure: (figureId: string, patch: Partial<FigureLayout>) => void;
  onOpenTable: (tableId: string) => void;
}

/**
 * Mini page schematic for the layout studio. Figures and tables are placed in
 * top / middle / bottom zones and left / right columns. Real pointer drag moves
 * the selected figure between drop targets (zone + span + column); dragging
 * the right edge of a figure resizes its width. Every property is also
 * controllable from the properties panel for keyboard users.
 */
export function LayoutCanvas({
  orderedFigures,
  orderedTables,
  meta,
  selectedFigureId,
  onSelect,
  onLayoutChange,
  onDropFigure,
  onOpenTable,
}: LayoutCanvasProps) {
  const { t } = useI18n();
  const [drag, setDrag] = useState<DragState | null>(null);
  const [resize, setResize] = useState<ResizeState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const dragStartRef = useRef({ x: 0, y: 0 });
  const dragMovedRef = useRef(false);
  const dropCellsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const resizeRef = useRef<{ figureId: string; startX: number; startWidth: number; parentWidth: number; widthPct: number } | null>(null);

  const dragging = drag !== null;
  const resizing = resize !== null;

  const zoneLabel = useCallback(
    (slot: Slot) => {
      if (slot === 'top') return t('editor.layout.slotTop');
      if (slot === 'bottom') return t('editor.layout.slotBottom');
      return t('editor.layout.slotMiddle');
    },
    [t],
  );

  const parseTarget = (key: string): DropTarget | null => {
    const [slot, span, column] = key.split('::');
    if (slot !== 'top' && slot !== 'middle' && slot !== 'bottom') return null;
    if (span !== 'single' && span !== 'double') return null;
    if (column !== 'left' && column !== 'right') return null;
    return { slot, span, column };
  };

  /* ----------------------------- Pointer drag ----------------------------- */
  /* Window listeners are attached synchronously on pointerdown so even a very
     fast click/drag (or automated Playwright pointer sequence) is handled. */

  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const beginDrag = (event: React.PointerEvent<HTMLElement>, item: OrderedFigure) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('[data-resize-handle]') || target.closest('button')) return;
    event.preventDefault();
    cleanupRef.current?.();
    const state: DragState = {
      figureId: item.figure.id,
      number: item.number,
      name: item.figure.name,
      layout: item.layout,
      x: event.clientX,
      y: event.clientY,
      target: null,
    };
    dragRef.current = state;
    dragStartRef.current = { x: event.clientX, y: event.clientY };
    dragMovedRef.current = false;
    setDrag(state);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'grabbing';

    const handleMove = (moveEvent: PointerEvent) => {
      const current = dragRef.current;
      if (!current) return;
      const dx = moveEvent.clientX - dragStartRef.current.x;
      const dy = moveEvent.clientY - dragStartRef.current.y;
      if (!dragMovedRef.current && Math.hypot(dx, dy) < 5) return;
      dragMovedRef.current = true;
      let hit: DropTarget | null = null;
      for (const [key, element] of dropCellsRef.current.entries()) {
        const rect = element.getBoundingClientRect();
        if (
          moveEvent.clientX >= rect.left &&
          moveEvent.clientX <= rect.right &&
          moveEvent.clientY >= rect.top &&
          moveEvent.clientY <= rect.bottom
        ) {
          hit = parseTarget(key);
          if (hit) break;
        }
      }
      const next: DragState = { ...current, x: moveEvent.clientX, y: moveEvent.clientY, target: hit };
      dragRef.current = next;
      setDrag(next);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      dropCellsRef.current.clear();
      cleanupRef.current = null;
    };

    const finish = () => {
      const current = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      cleanup();
      if (!current) return;
      if (!dragMovedRef.current) {
        onSelect(current.figureId);
        return;
      }
      if (current.target) {
        onDropFigure(current.figureId, {
          slot: current.target.slot,
          span: current.target.span,
          column: current.target.span === 'single' ? current.target.column : current.layout.column,
        });
      }
    };

    cleanupRef.current = cleanup;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  /* ----------------------------- Resize drag ----------------------------- */

  const beginResize = (event: React.PointerEvent<HTMLElement>, item: OrderedFigure) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    cleanupRef.current?.();
    const cell = (event.currentTarget as HTMLElement).closest('.layout-cell') as HTMLElement | null;
    const parentWidth = Math.max(120, cell?.clientWidth ?? 300);
    const state = {
      figureId: item.figure.id,
      startX: event.clientX,
      startWidth: item.layout.widthPct,
      parentWidth,
      widthPct: item.layout.widthPct,
    };
    resizeRef.current = state;
    setResize({ figureId: item.figure.id, widthPct: item.layout.widthPct });
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'ew-resize';

    const handleMove = (moveEvent: PointerEvent) => {
      const current = resizeRef.current;
      if (!current) return;
      const dx = moveEvent.clientX - current.startX;
      const nextWidth = Math.round(clamp(current.startWidth + (dx / current.parentWidth) * 100, 35, 100));
      if (nextWidth === current.widthPct) return;
      current.widthPct = nextWidth;
      setResize({ figureId: current.figureId, widthPct: nextWidth });
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      cleanupRef.current = null;
    };

    const finish = () => {
      const current = resizeRef.current;
      resizeRef.current = null;
      setResize(null);
      cleanup();
      if (current && current.widthPct !== current.startWidth) {
        onLayoutChange(current.figureId, { widthPct: current.widthPct });
      }
    };

    cleanupRef.current = cleanup;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  /* ----------------------------- Derived placement ----------------------------- */

  const figuresForZone = useCallback(
    (slot: Slot) => orderedFigures.filter((item) => item.layout.slot === slot),
    [orderedFigures],
  );

  const tablesForMiddle = useMemo(
    () => orderedTables.map((item) => ({ ...item, span: (item.table.placement === 'table' ? 'single' : 'double') as Span })),
    [orderedTables],
  );

  const figureWidth = (item: OrderedFigure): number => {
    if (resize && resize.figureId === item.figure.id) return resize.widthPct;
    return item.layout.widthPct;
  };

  const renderFigure = (item: OrderedFigure) => {
    const selected = item.figure.id === selectedFigureId;
    const doubleSpan = item.layout.span === 'double';
    const cellClass = doubleSpan ? 'is-double' : item.layout.column === 'right' ? 'is-right' : 'is-left';
    const widthPct = figureWidth(item);
    const resizingThis = resize?.figureId === item.figure.id;
    return (
      <div key={item.figure.id} className={cn('layout-cell', cellClass)}>
        <div
          role="button"
          tabIndex={0}
          aria-pressed={selected}
          aria-label={t('editor.layout.figAria', { n: item.number, name: item.figure.name })}
          data-testid="layout-figure-block"
          data-figure-id={item.figure.id}
          data-slot={item.layout.slot}
          data-span={item.layout.span}
          data-col={item.layout.column}
          data-selected={selected ? 'true' : undefined}
          className={cn('layout-fig-block', selected && 'is-selected', dragging && drag?.figureId === item.figure.id && 'is-dragging')}
          style={{ width: widthPct + '%' }}
          onPointerDown={(event) => beginDrag(event, item)}
          onClick={() => onSelect(item.figure.id)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onSelect(item.figure.id);
            }
          }}
        >
          <div className="layout-fig-head">
            <span className="layout-fig-num">{t('editor.layout.figLabel', { n: item.number })}</span>
            <span className="layout-fig-name">{item.figure.name}</span>
            <span className="layout-fig-span">
              {doubleSpan ? t('editor.layout.spanDoubleShort') : item.layout.column === 'right' ? t('editor.layout.columnRight') : t('editor.layout.columnLeft')}
            </span>
          </div>
          <div className="layout-fig-media">
            <FigureImage figure={item.figure} imgClassName="layout-fig-img" compact />
          </div>
          <div className="layout-fig-caption">{item.figure.caption || item.figure.name}</div>
          <div
            className="layout-resize-handle"
            data-resize-handle="true"
            title={t('editor.layout.resizeHandle')}
            aria-label={t('editor.layout.resizeHandle')}
            onPointerDown={(event) => beginResize(event, item)}
          />
          {resizingThis ? (
            <span className="layout-resize-tip" aria-hidden="true">
              {widthPct}%
            </span>
          ) : null}
        </div>
      </div>
    );
  };

  const renderTable = (item: { table: PaperTable; number: number; span: Span }) => (
    <div key={'table-' + item.table.id} className={cn('layout-cell', item.span === 'double' ? 'is-double' : 'is-left')}>
      <button
        type="button"
        className="layout-table-block"
        onClick={() => onOpenTable(item.table.id)}
        title={t('editor.layout.tableOpen')}
        data-testid="layout-table-block"
      >
        <span className="layout-table-head">
          <span className="layout-fig-num">
            {t('editor.paper.tablePrefix')} {item.number}
          </span>
          <span className="layout-table-name">{item.table.caption || item.table.label}</span>
        </span>
        <TablePreview table={item.table} number={item.number} variant="compact" showCaption={false} showNote={false} />
      </button>
    </div>
  );

  const renderDropOverlay = (slot: Slot) => {
    const cells: Array<{ span: Span; column: Column; label: string; className: string }> = [
      { span: 'double', column: 'left', label: t('editor.layout.dropFull'), className: 'is-full' },
      { span: 'single', column: 'left', label: t('editor.layout.dropLeft'), className: 'is-left' },
      { span: 'single', column: 'right', label: t('editor.layout.dropRight'), className: 'is-right' },
    ];
    return (
      <div className="layout-drop-overlay">
        {cells.map((cell) => {
          const key = slot + '::' + cell.span + '::' + cell.column;
          const hovered =
            drag?.target &&
            drag.target.slot === slot &&
            drag.target.span === cell.span &&
            drag.target.column === cell.column;
          return (
            <div
              key={key}
              ref={(element) => {
                if (element) dropCellsRef.current.set(key, element);
                else dropCellsRef.current.delete(key);
              }}
              className={cn('layout-drop-cell', cell.className, hovered && 'is-hover')}
              data-testid={'layout-drop-' + slot + '-' + cell.span + '-' + cell.column}
            >
              <span>{cell.label}</span>
            </div>
          );
        })}
      </div>
    );
  };

  const renderZone = (slot: Slot) => {
    const figures = figuresForZone(slot);
    const tables = slot === 'middle' ? tablesForMiddle : [];
    const hasContent = figures.length > 0 || tables.length > 0;
    return (
      <div className={cn('layout-zone', 'layout-zone-' + slot)} data-zone={slot} data-testid={'layout-zone-' + slot}>
        <div className="layout-zone-label">
          <span>{zoneLabel(slot)}</span>
        </div>
        {dragging ? (
          renderDropOverlay(slot)
        ) : (
          <div className="layout-zone-grid">
            {tables.map(renderTable)}
            {figures.map(renderFigure)}
            {!hasContent ? <div className="layout-zone-empty">{t('editor.layout.zoneEmpty')}</div> : null}
          </div>
        )}
      </div>
    );
  };

  const renderSections = (titles: string[], rows: number) => {
    if (!titles.length) return null;
    return (
      <div className="layout-sections" aria-hidden="true">
        {titles.map((title, index) => (
          <div key={title + index} className="layout-section-col">
            <div className="layout-section-title">{title}</div>
            {Array.from({ length: rows }).map((_, rowIndex) => (
              <span key={rowIndex} className="layout-skeleton" style={{ width: 92 - rowIndex * 12 + '%' }} />
            ))}
          </div>
        ))}
      </div>
    );
  };

  const sectionTitles = meta.sectionTitles;
  const firstHalf = sectionTitles.slice(0, Math.max(1, Math.ceil(sectionTitles.length / 2)));
  const secondHalf = sectionTitles.slice(Math.max(1, Math.ceil(sectionTitles.length / 2)));

  return (
    <div className="layout-canvas-wrap">
      <div className="layout-paper" data-testid="layout-canvas" aria-label={t('editor.layout.canvasAria')}>
        <header className="layout-paper-header">
          <div className="layout-paper-title">{meta.titlePlain || t('editor.layout.canvasTitleFallback')}</div>
          <div className="layout-paper-authors">
            {meta.authorsPlain ? truncateLine(meta.authorsPlain, 110) : t('editor.layout.canvasAuthorsFallback')}
          </div>
          <div className="layout-paper-abstract">
            {meta.abstractPlain ? truncateLine(meta.abstractPlain, 260) : t('editor.layout.canvasAbstractFallback')}
          </div>
        </header>
        {renderZone('top')}
        {renderSections(firstHalf, 3)}
        {renderZone('middle')}
        {renderSections(secondHalf, 2)}
        {renderZone('bottom')}
        <footer className="layout-paper-foot">{t('editor.layout.pageTwo')}</footer>
      </div>

      {drag
        ? createPortal(
            <div
              className="layout-drag-ghost"
              style={{ left: drag.x + 14, top: drag.y + 14 }}
              aria-hidden="true"
            >
              <span className="layout-drag-ghost-num">{t('editor.layout.figLabel', { n: drag.number })}</span>
              <span className="layout-drag-ghost-name">{drag.name}</span>
              <span className="layout-drag-ghost-hint">
                {drag.target
                  ? zoneLabel(drag.target.slot) +
                    ' · ' +
                    (drag.target.span === 'double'
                      ? t('editor.layout.dropFull')
                      : drag.target.column === 'right'
                        ? t('editor.layout.dropRight')
                        : t('editor.layout.dropLeft'))
                  : t('editor.layout.dragHint')}
              </span>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

function truncateLine(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1).trimEnd() + '…';
}
