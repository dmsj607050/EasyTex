import { useId } from 'react';
import { Bold, Eye, Underline } from 'lucide-react';
import type { PaperTable } from '@/types';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { Badge } from '@/components/ui';
import {
  columnAlignClass,
  effectiveDirection,
  hasDirectionArrow,
  toDisplayText,
  type TableHighlights,
} from './highlights';
import { PANEL_CLASS } from './uiClasses';

export interface TablePreviewProps {
  table: PaperTable;
  highlights: TableHighlights;
}

/** Booktabs three-line rules vs. full grid borders, on the fixed paper surface. */
function headerCellClass(isGrid: boolean, index: number, lastIndex: number): string {
  if (isGrid) {
    return cn(
      'border-b-2 border-b-paper-ink border-r border-r-paper-rule border-t-2 border-t-paper-ink bg-[rgba(28,32,38,0.045)]',
      index === 0 && 'border-l-2 border-l-paper-ink',
      index === lastIndex && 'border-r-2 border-r-paper-ink',
    );
  }
  return 'border-t-2 border-t-paper-ink border-b border-b-paper-ink';
}

function bodyCellClass(isGrid: boolean, index: number, lastIndex: number, isLastRow: boolean): string {
  if (isGrid) {
    return cn(
      'border-b border-b-paper-rule border-r border-r-paper-rule',
      index === 0 && 'border-l-2 border-l-paper-ink',
      index === lastIndex && 'border-r-2 border-r-paper-ink',
      isLastRow && 'border-b-2 border-b-paper-ink',
    );
  }
  return isLastRow ? 'border-b-2 border-b-paper-ink' : '';
}

/**
 * Live paper preview of the table (always a fixed light paper surface, even in dark
 * theme). Shows caption, three-line / grid rules, direction arrows, bold best values,
 * underlined second-best values and the LaTeX label. Marked as a demo render.
 */
export function TablePreview({ table, highlights }: TablePreviewProps) {
  const { t } = useI18n();
  const headingId = useId();
  const columns = Array.isArray(table.columns) ? table.columns : [];
  const rows = Array.isArray(table.rows) ? table.rows : [];
  const isGrid = table.style === 'grid';
  const isDoubleColumn = table.placement !== 'table';
  const caption = (table.caption ?? '').trim();
  const label = (table.label ?? '').trim();
  const hasTableBody = columns.length > 0 && rows.length > 0;
  const lastColumnIndex = columns.length - 1;

  return (
    <section data-testid="st-preview" aria-labelledby={headingId} className={cn(PANEL_CLASS, 'min-w-0 overflow-hidden')}>
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b border-line px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Eye className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
          <h2 id={headingId} className="text-[12.5px] font-semibold tracking-[-0.01em] text-ink">
            {t('smartTable.preview.title')}
          </h2>
          <Badge variant="warn" size="xs" dot title={t('smartTable.preview.demoHint')}>
            {t('smartTable.preview.demoBadge')}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline" size="xs" className="font-mono font-normal">
            <span className="sr-only">{t('smartTable.styleLabel')}: </span>
            {isGrid ? t('smartTable.styleToken.grid') : t('smartTable.styleToken.booktabs')}
          </Badge>
          <Badge variant="outline" size="xs" className="font-mono font-normal">
            <span className="sr-only">{t('smartTable.placementLabel')}: </span>
            {isDoubleColumn ? t('smartTable.env.tableStar') : t('smartTable.env.table')}
          </Badge>
        </div>
      </div>

      <div className="bg-canvas/80 p-2.5 sm:p-3">
        <div className="paper-surface overflow-hidden rounded-[4px] border border-paper-rule/80 shadow-md">
          <div className="thin-scroll overflow-x-auto px-3.5 py-4 sm:px-5 sm:py-5">
            <figure className="min-w-0">
              {caption ? (
                <figcaption
                  data-testid="st-preview-caption"
                  className="mx-auto mb-3 max-w-[640px] break-words text-center font-serif text-[12.5px] leading-[1.6] text-paper-ink"
                >
                  {caption}
                </figcaption>
              ) : null}

              {hasTableBody ? (
                <div className="thin-scroll overflow-x-auto">
                  <table
                    data-testid="st-preview-table"
                    aria-label={t('smartTable.preview.aria')}
                    className="mx-auto border-separate border-spacing-0 font-serif text-[12px] leading-[1.45] text-paper-ink tabular-nums"
                  >
                    <thead>
                      <tr>
                        {columns.map((column, index) => {
                          const rawLabel = column.label ?? '';
                          const displayLabel = toDisplayText(rawLabel);
                          const direction = effectiveDirection(column.direction, index);
                          const arrow = direction === 'higher' ? '↑' : direction === 'lower' ? '↓' : '';
                          const showArrow = arrow !== '' && !hasDirectionArrow(rawLabel);
                          return (
                            <th
                              key={column.id}
                              scope="col"
                              className={cn(
                                'whitespace-nowrap px-3 py-1.5 align-bottom font-medium',
                                columnAlignClass(column, index),
                                headerCellClass(isGrid, index, lastColumnIndex),
                              )}
                            >
                              {displayLabel}
                              {showArrow ? (
                                <>
                                  <span className="ml-1 font-normal text-paper-muted" aria-hidden="true">
                                    {arrow}
                                  </span>
                                  <span className="sr-only">
                                    {' '}
                                    ({direction === 'higher'
                                      ? t('smartTable.direction.higher')
                                      : t('smartTable.direction.lower')})
                                  </span>
                                </>
                              ) : null}
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row, rowIndex) => {
                        const isLastRow = rowIndex === rows.length - 1;
                        return (
                          <tr key={row.id}>
                            {columns.map((column, columnIndex) => {
                              const mark =
                                columnIndex === 0 ? null : highlights[row.id]?.[column.id] ?? null;
                              const display = toDisplayText(row.cells?.[column.id] ?? '');
                              return (
                                <td
                                  key={column.id}
                                  className={cn(
                                    'whitespace-nowrap px-3 py-1.5',
                                    columnAlignClass(column, columnIndex),
                                    bodyCellClass(isGrid, columnIndex, lastColumnIndex, isLastRow),
                                  )}
                                >
                                  <span
                                    className={cn(
                                      mark === 'best' &&
                                        '-mx-1 rounded-[2px] bg-[rgba(37,79,158,0.09)] px-1 font-bold text-paper-ink',
                                      mark === 'second' &&
                                        'underline decoration-paper-ink decoration-[1.5px] underline-offset-[3px]',
                                    )}
                                  >
                                    {display || '\u00a0'}
                                  </span>
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="flex min-h-[128px] items-center justify-center rounded-[3px] border border-dashed border-paper-rule px-4 py-6 text-center font-serif text-[12px] text-paper-muted">
                  {t('smartTable.preview.empty')}
                </div>
              )}

              {label ? (
                <div className="mt-3 flex justify-center">
                  <span
                    data-testid="st-preview-label"
                    aria-label={t('smartTable.preview.labelAria')}
                    className="font-mono text-[10px] text-paper-muted"
                  >
                    {`\\label{${label}}`}
                  </span>
                </div>
              ) : null}
            </figure>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-line px-3 py-2 text-[10.5px] text-muted">
        <div
          className="flex flex-wrap items-center gap-x-2.5 gap-y-1"
          role="group"
          aria-label={t('smartTable.preview.legendAria')}
        >
          {table.autoHighlight ? (
            <>
              <span className="inline-flex items-center gap-1 font-semibold text-ink">
                <Bold className="h-3 w-3 text-accent" aria-hidden="true" />
                {t('smartTable.legend.best')}
              </span>
              {table.markSecondBest ? (
                <span className="inline-flex items-center gap-1 text-ink-2">
                  <Underline className="h-3 w-3 text-teal" aria-hidden="true" />
                  {t('smartTable.legend.second')}
                </span>
              ) : (
                <span className="text-faint">{t('smartTable.legend.secondOff')}</span>
              )}
            </>
          ) : (
            <span className="text-faint">{t('smartTable.legend.off')}</span>
          )}
        </div>
        <span className="text-faint">{t('smartTable.preview.demoHint')}</span>
      </div>
    </section>
  );
}
