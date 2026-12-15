import { Check, Columns3, Copy, FileInput, Plus, Redo2, Sparkles, Undo2 } from 'lucide-react';
import type { PaperTable } from '@/types';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { Button, IconButton } from '@/components/ui';
import { ToolSegmented, ToolSwitch, type ToolSegmentedOption } from './ToolbarControls';
import { FIELD_CLASS, PANEL_CLASS } from './uiClasses';

export interface TableToolbarProps {
  table: PaperTable;
  canUndo: boolean;
  canRedo: boolean;
  hasColumns: boolean;
  copied: boolean;
  onCaptionChange: (value: string) => void;
  onLabelChange: (value: string) => void;
  onEndCoalesce: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onAddRow: () => void;
  onAddColumn: () => void;
  onAutoHighlightChange: (value: boolean) => void;
  onSecondBestChange: (value: boolean) => void;
  onStyleChange: (value: PaperTable['style']) => void;
  onPlacementChange: (value: PaperTable['placement']) => void;
  onGenerate: () => void;
  onCopy: () => void;
  onInsert: () => void;
}

/**
 * Caption / label fields plus the action toolbar: undo/redo, add row/column,
 * auto-bold & second-best switches, style & placement segmented controls, and the
 * Generate / Copy / Insert action cluster. Wraps cleanly at ~800px without overflow.
 */
export function TableToolbar({
  table,
  canUndo,
  canRedo,
  hasColumns,
  copied,
  onCaptionChange,
  onLabelChange,
  onEndCoalesce,
  onUndo,
  onRedo,
  onAddRow,
  onAddColumn,
  onAutoHighlightChange,
  onSecondBestChange,
  onStyleChange,
  onPlacementChange,
  onGenerate,
  onCopy,
  onInsert,
}: TableToolbarProps) {
  const { t } = useI18n();

  const styleOptions: ToolSegmentedOption<PaperTable['style']>[] = [
    {
      value: 'booktabs',
      label: t('smartTable.style.booktabs'),
      title: t('smartTable.style.booktabsTitle'),
      testId: 'st-style-booktabs',
    },
    {
      value: 'grid',
      label: t('smartTable.style.grid'),
      title: t('smartTable.style.gridTitle'),
      testId: 'st-style-grid',
    },
  ];

  const placementOptions: ToolSegmentedOption<PaperTable['placement']>[] = [
    {
      value: 'table',
      label: t('smartTable.placement.table'),
      title: t('smartTable.placement.tableTitle'),
      testId: 'st-placement-table',
    },
    {
      value: 'table*',
      label: t('smartTable.placement.tableStar'),
      title: t('smartTable.placement.tableStarTitle'),
      testId: 'st-placement-table-star',
    },
  ];

  const addRowTitle = hasColumns ? t('smartTable.addRowTitle') : t('smartTable.addRowNeedsColumn');
  const secondBestTitle = table.autoHighlight
    ? t('smartTable.secondBestTitle')
    : t('smartTable.secondBestDisabledTitle');
  const actionDisabledTitle = hasColumns ? undefined : t('smartTable.insertNeedsColumn');

  return (
    <section className={cn(PANEL_CLASS, 'min-w-0 overflow-hidden')}>
      <div className="grid gap-2.5 p-3 sm:grid-cols-[minmax(0,1fr)_220px]">
        <label className="block min-w-0">
          <span className="mb-1 flex items-baseline justify-between gap-2">
            <span className="eyebrow">{t('smartTable.captionLabel')}</span>
            <span className="truncate text-[10px] text-faint">{t('smartTable.captionHint')}</span>
          </span>
          <input
            data-testid="st-caption"
            value={table.caption}
            onChange={(event) => onCaptionChange(event.target.value)}
            onBlur={onEndCoalesce}
            placeholder={t('smartTable.captionPlaceholder')}
            aria-label={t('smartTable.captionLabel')}
            title={table.caption || undefined}
            spellCheck={false}
            autoComplete="off"
            className={FIELD_CLASS}
          />
        </label>
        <label className="block min-w-0">
          <span className="mb-1 flex items-baseline justify-between gap-2">
            <span className="eyebrow">{t('smartTable.labelLabel')}</span>
            <span className="truncate text-[10px] text-faint">{t('smartTable.labelHint')}</span>
          </span>
          <input
            data-testid="st-label"
            value={table.label}
            onChange={(event) => onLabelChange(event.target.value)}
            onBlur={onEndCoalesce}
            placeholder={t('smartTable.labelPlaceholder')}
            aria-label={t('smartTable.labelLabel')}
            spellCheck={false}
            autoComplete="off"
            title={table.label || undefined}
            className={cn(FIELD_CLASS, 'st-field-mono')}
          />
        </label>
      </div>

      <div
        role="group"
        aria-label={t('smartTable.toolbarAria')}
        className="flex flex-wrap items-center gap-x-2.5 gap-y-2 border-t border-line px-3 py-2.5"
      >
        {/* Undo / Redo */}
        <div className="inline-flex items-center gap-0.5">
          <span title={t('smartTable.undoTitle')} className="inline-flex">
            <IconButton
              icon={Undo2}
              label={t('smartTable.undoTitle')}
              disabled={!canUndo}
              onClick={onUndo}
              data-testid="st-undo"
              variant="ghost"
              className="st-btn st-btn-ghost hover:bg-surface-2"
            />
          </span>
          <span title={t('smartTable.redoTitle')} className="inline-flex">
            <IconButton
              icon={Redo2}
              label={t('smartTable.redoTitle')}
              disabled={!canRedo}
              onClick={onRedo}
              data-testid="st-redo"
              variant="ghost"
              className="st-btn st-btn-ghost hover:bg-surface-2"
            />
          </span>
        </div>

        <span aria-hidden="true" className="hidden h-4 w-px bg-line sm:block" />

        {/* Row / column structure */}
        <div className="inline-flex items-center gap-1.5">
          <span title={addRowTitle} className="inline-flex">
            <Button
              size="sm"
              variant="secondary"
              icon={Plus}
              onClick={onAddRow}
              disabled={!hasColumns}
              data-testid="st-add-row"
              title={addRowTitle}
              className="st-btn"
            >
              {t('smartTable.addRow')}
            </Button>
          </span>
          <Button
            size="sm"
            variant="secondary"
            icon={Columns3}
            onClick={onAddColumn}
            data-testid="st-add-col"
            title={t('smartTable.addColTitle')}
            className="st-btn"
          >
            {t('smartTable.addCol')}
          </Button>
        </div>

        <span aria-hidden="true" className="hidden h-4 w-px bg-line sm:block" />

        {/* Highlight switches */}
        <div className="inline-flex flex-wrap items-center gap-x-1 gap-y-1">
          <ToolSwitch
            checked={table.autoHighlight}
            onChange={onAutoHighlightChange}
            label={t('smartTable.autoBold')}
            testId="st-auto-bold"
            title={t('smartTable.autoBoldTitle')}
          />
          <span title={secondBestTitle} className="inline-flex">
            <ToolSwitch
              checked={table.markSecondBest}
              onChange={onSecondBestChange}
              label={t('smartTable.secondBest')}
              testId="st-second-best"
              title={secondBestTitle}
              disabled={!table.autoHighlight}
            />
          </span>
        </div>

        <span aria-hidden="true" className="hidden h-4 w-px bg-line sm:block" />

        {/* Style */}
        <div className="inline-flex items-center gap-1.5">
          <span className="eyebrow">{t('smartTable.styleLabel')}</span>
          <ToolSegmented
            options={styleOptions}
            value={table.style}
            onChange={onStyleChange}
            ariaLabel={t('smartTable.styleAria')}
          />
        </div>

        {/* Placement */}
        <div className="inline-flex items-center gap-1.5">
          <span className="eyebrow">{t('smartTable.placementLabel')}</span>
          <ToolSegmented
            options={placementOptions}
            value={table.placement}
            onChange={onPlacementChange}
            ariaLabel={t('smartTable.placementAria')}
          />
        </div>

        {/* Primary actions */}
        <div className="ml-auto inline-flex flex-wrap items-center gap-1.5">
          <span title={actionDisabledTitle ?? t('smartTable.generateTitle')} className="inline-flex">
            <Button
              size="sm"
              variant="secondary"
              icon={Sparkles}
              onClick={onGenerate}
              disabled={!hasColumns}
              data-testid="st-generate"
              title={actionDisabledTitle ?? t('smartTable.generateTitle')}
              className="st-btn"
            >
              {t('smartTable.generate')}
            </Button>
          </span>
          <span title={actionDisabledTitle ?? t('smartTable.copyAria')} className="inline-flex">
            <Button
              size="sm"
              variant="outline"
              icon={copied ? Check : Copy}
              onClick={onCopy}
              disabled={!hasColumns}
              data-testid="st-copy"
              title={actionDisabledTitle ?? t('smartTable.copyAria')}
              className={cn('st-btn', copied && 'st-btn-ok border-ok/50')}
            >
              {copied ? t('smartTable.copied') : t('smartTable.copy')}
            </Button>
          </span>
          <span title={actionDisabledTitle ?? t('smartTable.insertTitle')} className="inline-flex">
            <Button
              size="sm"
              variant="primary"
              icon={FileInput}
              onClick={onInsert}
              disabled={!hasColumns}
              data-testid="st-insert"
              title={actionDisabledTitle ?? t('smartTable.insertTitle')}
              className="st-btn st-btn-primary"
            >
              {t('smartTable.insert')}
            </Button>
          </span>
        </div>
      </div>
    </section>
  );
}
