import { Fragment, useId } from 'react';
import { Bold, ChevronDown, Columns3, Info, Plus, TableProperties, Tag, Trash2, Underline } from 'lucide-react';
import type { OptimizationDirection, PaperTable, TableRow } from '@/types';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { Button, EmptyState, IconButton, Kbd } from '@/components/ui';
import { countHighlights, effectiveDirection, type TableHighlights } from './highlights';
import { COMPACT_INPUT_CLASS, COMPACT_SELECT_CLASS, PANEL_CLASS } from './uiClasses';

export interface TableGridProps {
  table: PaperTable;
  highlights: TableHighlights;
  onCellChange: (rowId: string, columnId: string, value: string) => void;
  onColumnLabelChange: (columnId: string, value: string) => void;
  onColumnDirectionChange: (columnId: string, direction: OptimizationDirection) => void;
  onDeleteRow: (rowId: string) => void;
  onDeleteColumn: (columnId: string) => void;
  onAddRow: () => void;
  onAddColumn: () => void;
  onEndCoalesce: () => void;
}

const CELL_BASE_CLASS =
  'st-field h-8 w-full min-w-0 rounded-md border px-2 tabular-nums outline-none transition-colors focus:ring-2 focus:ring-accent/30';
const CELL_DEFAULT_CLASS = 'border-line-strong bg-surface hover:border-muted/60 focus:border-accent';
const CELL_BEST_CLASS =
  'st-cell-best border-accent-line bg-accent-soft hover:border-accent focus:border-accent focus:ring-accent/40';
const CELL_SECOND_CLASS =
  'st-cell-second border-teal/50 bg-teal-soft/60 hover:border-teal focus:border-teal focus:ring-teal/40';

const LABEL_COLUMN_MIN = 150;
const METRIC_COLUMN_MIN = 130;
const ACTION_COLUMN_WIDTH = 26;
const GRID_GAP = 5;

export function TableGrid({
  table,
  highlights,
  onCellChange,
  onColumnLabelChange,
  onColumnDirectionChange,
  onDeleteRow,
  onDeleteColumn,
  onAddRow,
  onAddColumn,
  onEndCoalesce,
}: TableGridProps) {
  const { t } = useI18n();
  const headingId = useId();
  const columns = Array.isArray(table.columns) ? table.columns : [];
  const rows = Array.isArray(table.rows) ? table.rows : [];
  const firstColumnId = columns[0]?.id;
  const metricCount = Math.max(columns.length - 1, 0);
  const canDeleteRow = rows.length > 1;
  const counts = countHighlights(highlights);

  const gridTemplateColumns =
    columns.length > 0
      ? `minmax(${LABEL_COLUMN_MIN}px, 1.35fr) repeat(${metricCount}, minmax(${METRIC_COLUMN_MIN}px, 1fr)) ${ACTION_COLUMN_WIDTH}px`
      : 'minmax(0, 1fr)';
  const minGridWidth =
    LABEL_COLUMN_MIN + metricCount * METRIC_COLUMN_MIN + ACTION_COLUMN_WIDTH + (metricCount + 1) * GRID_GAP;

  const columnName = (index: number): string => {
    const column = columns[index];
    const label = (column?.label ?? '').trim();
    if (label) return label;
    return index === 0 ? t('smartTable.grid.labelColumn') : t('smartTable.grid.columnN', { n: index + 1 });
  };

  const rowName = (row: TableRow, index: number): string => {
    const label = firstColumnId ? (row.cells?.[firstColumnId] ?? '').trim() : '';
    return label || t('smartTable.grid.rowN', { n: index + 1 });
  };

  return (
    <section data-testid="st-grid" aria-labelledby={headingId} className={cn(PANEL_CLASS, 'min-w-0 overflow-hidden')}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-line px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <TableProperties className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
          <h2 id={headingId} className="text-[12.5px] font-semibold tracking-[-0.01em] text-ink">
            {t('smartTable.grid.title')}
          </h2>
          <span className="hidden truncate text-[11px] text-muted sm:inline">{t('smartTable.grid.hint')}</span>
        </div>
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label={t('smartTable.legend.hint')}
          title={t('smartTable.legend.hint')}
        >
          {table.autoHighlight ? (
            <>
              <span className="inline-flex h-[22px] items-center gap-1 rounded-sm border border-accent-line/50 bg-accent-soft px-1.5 text-[10px] font-medium text-accent">
                <Bold className="h-3 w-3" aria-hidden="true" />
                {t('smartTable.legend.best')}
                <span className="font-mono text-[9.5px] opacity-80">({counts.best})</span>
              </span>
              {table.markSecondBest ? (
                <span className="inline-flex h-[22px] items-center gap-1 rounded-sm border border-teal/40 bg-teal-soft px-1.5 text-[10px] font-medium text-teal">
                  <Underline className="h-3 w-3" aria-hidden="true" />
                  {t('smartTable.legend.second')}
                  <span className="font-mono text-[9.5px] opacity-80">({counts.second})</span>
                </span>
              ) : (
                <span className="text-[10.5px] text-faint">{t('smartTable.legend.secondOff')}</span>
              )}
            </>
          ) : (
            <span className="text-[10.5px] text-faint">{t('smartTable.legend.off')}</span>
          )}
        </div>
      </div>

      {columns.length === 0 ? (
        <div className="p-3">
          <EmptyState
            compact
            icon={Columns3}
            title={t('smartTable.grid.emptyTitle')}
            description={t('smartTable.grid.emptyDesc')}
            action={
              <Button
                size="sm"
                variant="primary"
                icon={Plus}
                onClick={onAddColumn}
                data-testid="st-add-col-empty"
                className="st-btn st-btn-primary"
              >
                {t('smartTable.addCol')}
              </Button>
            }
          />
        </div>
      ) : (
        <div className="thin-scroll overflow-x-auto p-2.5">
          <div
            role="group"
            aria-label={t('smartTable.grid.aria')}
            className="grid w-full items-center gap-[5px]"
            style={{ gridTemplateColumns, minWidth: minGridWidth }}
          >
            {/* Column header row */}
            {columns.map((column, index) => {
              const isFirst = index === 0;
              const canDeleteColumn = !isFirst && metricCount > 1;
              const name = columnName(index);
              const direction = isFirst ? 'none' : effectiveDirection(column.direction, index);
              const deleteTooltip = isFirst
                ? t('smartTable.grid.cannotDeleteLabel')
                : canDeleteColumn
                  ? t('smartTable.grid.deleteColumnTitle')
                  : t('smartTable.grid.keepOneMetric');
              return (
                <div
                  key={column.id}
                  className="flex min-w-0 flex-col gap-1.5 rounded-md border border-line bg-surface-2/80 p-1.5"
                >
                  <div className="flex min-w-0 items-center gap-1">
                    <input
                      data-testid={`st-col-label-${column.id}`}
                      value={column.label}
                      onChange={(event) => onColumnLabelChange(column.id, event.target.value)}
                      onBlur={onEndCoalesce}
                      aria-label={isFirst ? t('smartTable.grid.labelColumnAria') : t('smartTable.grid.columnLabelAria', { n: index + 1 })}
                      placeholder={isFirst ? t('smartTable.grid.labelColumnPlaceholder') : t('smartTable.grid.columnLabelPlaceholder')}
                      spellCheck={false}
                      autoComplete="off"
                      className={COMPACT_INPUT_CLASS}
                    />
                    <span title={deleteTooltip} className="shrink-0">
                      <IconButton
                        icon={Trash2}
                        size="sm"
                        variant="ghost"
                        disabled={!canDeleteColumn}
                        label={t('smartTable.grid.deleteColumnAria', { column: name })}
                        data-testid={`st-col-delete-${column.id}`}
                        onClick={() => onDeleteColumn(column.id)}
                        className={cn(
                          'st-btn st-btn-ghost',
                          canDeleteColumn && 'st-btn-danger hover:bg-danger-soft',
                        )}
                      />
                    </span>
                  </div>
                  <div className="flex min-w-0 items-center gap-1">
                    <div className="relative min-w-0 flex-1">
                      <select
                        data-testid={`st-col-direction-${column.id}`}
                        value={direction}
                        disabled={isFirst}
                        aria-label={t('smartTable.grid.directionAria', { column: name })}
                        title={isFirst ? t('smartTable.grid.firstColumnLocked') : t('smartTable.grid.directionAria', { column: name })}
                        onChange={(event) =>
                          onColumnDirectionChange(column.id, event.target.value as OptimizationDirection)
                        }
                        className={COMPACT_SELECT_CLASS}
                      >
                        {isFirst ? (
                          <option value="none">{t('smartTable.direction.none')}</option>
                        ) : (
                          <>
                            <option value="higher">{t('smartTable.direction.higher')}</option>
                            <option value="lower">{t('smartTable.direction.lower')}</option>
                            <option value="none">{t('smartTable.direction.none')}</option>
                          </>
                        )}
                      </select>
                      <ChevronDown
                        className="pointer-events-none absolute right-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-muted"
                        aria-hidden="true"
                      />
                    </div>
                    {isFirst ? (
                      <span
                        title={t('smartTable.grid.labelColumnTag')}
                        className="inline-flex h-7 w-6 shrink-0 items-center justify-center rounded border border-line bg-surface-2 text-faint"
                      >
                        <Tag className="h-3 w-3" aria-hidden="true" />
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })}
            <div aria-hidden="true" />

            {/* Body rows */}
            {rows.map((row, rowIndex) => {
              const name = rowName(row, rowIndex);
              const rowDeleteTooltip = canDeleteRow
                ? t('smartTable.grid.deleteRowTitle')
                : t('smartTable.grid.keepOneRow');
              return (
                <Fragment key={row.id}>
                  {columns.map((column, columnIndex) => {
                    const isFirst = columnIndex === 0;
                    const mark = isFirst ? null : highlights[row.id]?.[column.id] ?? null;
                    const ariaRow = isFirst ? t('smartTable.grid.rowN', { n: rowIndex + 1 }) : name;
                    return (
                      <input
                        key={column.id}
                        data-testid={`st-cell-${row.id}-${column.id}`}
                        value={row.cells?.[column.id] ?? ''}
                        onChange={(event) => onCellChange(row.id, column.id, event.target.value)}
                        onBlur={onEndCoalesce}
                        aria-label={t('smartTable.grid.cellAria', {
                          column: columnName(columnIndex),
                          row: ariaRow,
                        })}
                        spellCheck={false}
                        autoComplete="off"
                        autoCapitalize="off"
                        className={cn(
                          CELL_BASE_CLASS,
                          mark === 'best'
                            ? CELL_BEST_CLASS
                            : mark === 'second'
                              ? CELL_SECOND_CLASS
                              : CELL_DEFAULT_CLASS,
                        )}
                      />
                    );
                  })}
                  <div className="flex items-center justify-center">
                    <span title={rowDeleteTooltip} className="inline-flex">
                      <IconButton
                        icon={Trash2}
                        size="sm"
                        variant="ghost"
                        disabled={!canDeleteRow}
                        label={t('smartTable.grid.deleteRowAria', { row: name })}
                        data-testid={`st-row-delete-${row.id}`}
                        onClick={() => onDeleteRow(row.id)}
                        className={cn(
                          'st-btn st-btn-ghost',
                          canDeleteRow && 'st-btn-danger hover:bg-danger-soft',
                        )}
                      />
                    </span>
                  </div>
                </Fragment>
              );
            })}

            {rows.length === 0 ? (
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-line-strong bg-surface-2/40 px-3 py-2.5 text-[11.5px] text-muted"
                style={{ gridColumn: '1 / -1' }}
              >
                <span>{t('smartTable.grid.emptyRows')}</span>
                <Button
                  size="xs"
                  variant="secondary"
                  icon={Plus}
                  onClick={onAddRow}
                  data-testid="st-add-row-empty"
                  className="st-btn st-btn-xs"
                >
                  {t('smartTable.addRow')}
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-line px-3 py-2">
        <p className="flex min-w-0 items-start gap-1.5 text-[10.5px] leading-relaxed text-muted">
          <Info className="mt-[2px] h-3 w-3 shrink-0 text-faint" aria-hidden="true" />
          <span>{t('smartTable.grid.footerHint')}</span>
        </p>
        <div
          className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-[10.5px] text-faint"
          role="group"
          aria-label={t('smartTable.shortcuts.aria')}
        >
          <span className="inline-flex items-center gap-1">
            <Kbd>{t('smartTable.key.ctrl')}</Kbd>
            <span aria-hidden="true">+</span>
            <Kbd>{t('smartTable.key.z')}</Kbd>
            <span className="ml-0.5">{t('smartTable.shortcuts.undo')}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <Kbd>{t('smartTable.key.ctrl')}</Kbd>
            <span aria-hidden="true">+</span>
            <Kbd>{t('smartTable.key.shift')}</Kbd>
            <span aria-hidden="true">+</span>
            <Kbd>{t('smartTable.key.z')}</Kbd>
            <span className="ml-0.5">{t('smartTable.shortcuts.redo')}</span>
          </span>
        </div>
      </div>
    </section>
  );
}
