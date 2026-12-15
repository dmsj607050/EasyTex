import { useMemo } from 'react';
import type { PaperTable } from '@/types';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { computeTableHighlights } from './editorUtils';

interface TablePreviewProps {
  table: PaperTable;
  number?: number;
  variant?: 'paper' | 'compact';
  showCaption?: boolean;
  showNote?: boolean;
  className?: string;
}

/** Live table renderer used by the demo PDF preview, visual editor and layout schematic. */
export function TablePreview({
  table,
  number,
  variant = 'paper',
  showCaption = true,
  showNote,
  className,
}: TablePreviewProps) {
  const { t } = useI18n();
  const highlights = useMemo(() => computeTableHighlights(table), [table]);
  const paper = variant === 'paper';
  const showNoteFinal = showNote ?? paper;
  if (!table.columns.length) {
    return <div className={cn('text-[11px] italic text-muted', className)}>{t('editor.preview.tableEmpty')}</div>;
  }
  return (
    <div className={cn(paper ? 'paper-table-wrap' : 'compact-table-wrap', className)} data-table-id={table.id}>
      {showCaption ? (
        <div className={paper ? 'paper-table-caption' : 'compact-table-caption'}>
          <span className="font-semibold">
            {t('editor.paper.tablePrefix')} {number ?? ''}.
          </span>{' '}
          {table.caption}
        </div>
      ) : null}
      <div className={paper ? 'paper-table-scroll' : 'compact-table-scroll'}>
        <table className={paper ? 'paper-table' : 'compact-table'}>
          <thead>
            <tr>
              {table.columns.map((column) => (
                <th
                  key={column.id}
                  scope="col"
                  className={cn(
                    column.align === 'left' && 'text-left',
                    column.align === 'right' && 'text-right',
                    (!column.align || column.align === 'center') && 'text-center',
                  )}
                >
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row) => (
              <tr key={row.id}>
                {table.columns.map((column) => {
                  const key = row.id + '::' + column.id;
                  const isBest = highlights.best.has(key);
                  const isSecond = highlights.second.has(key);
                  return (
                    <td
                      key={column.id}
                      className={cn(
                        column.align === 'left' && 'text-left',
                        column.align === 'right' && 'text-right',
                        (!column.align || column.align === 'center') && 'text-center',
                        isBest && 'font-bold',
                        isSecond && 'underline underline-offset-2',
                      )}
                    >
                      {row.cells[column.id] ?? ''}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {showNoteFinal && table.note ? <div className="paper-table-note">{table.note}</div> : null}
    </div>
  );
}
