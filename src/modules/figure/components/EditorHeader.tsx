import { Check, Copy, Download, FileDown, FilePlus2, LayoutGrid } from 'lucide-react';
import type { Figure } from '@/types';
import { useI18n } from '@/i18n';
import { Badge, Button } from '@/components/ui';
import type { ExportFormat } from '../exportFigure';
import { chartTypeLabelKey, kindLabelKey } from '../figureUtils';

export interface EditorHeaderProps {
  figure: Figure;
  savedLabel: string;
  exporting: ExportFormat | null;
  onNameChange: (name: string) => void;
  onCopyLatex: () => void;
  onInsert: () => void;
  inserting: boolean;
  onOpenLayout: () => void;
  onExport: (format: ExportFormat) => void;
}

/** Sticky editor bar: editable name, badges, auto-save state and export actions. */
export function EditorHeader({
  figure,
  savedLabel,
  exporting,
  onNameChange,
  onCopyLatex,
  onInsert,
  inserting,
  onOpenLayout,
  onExport,
}: EditorHeaderProps) {
  const { t } = useI18n();
  const busy = exporting !== null;

  return (
    <header className="shrink-0 border-b border-line bg-panel/80 px-3.5 py-2.5 backdrop-blur">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <input
          type="text"
          value={figure.name}
          onChange={(event) => onNameChange(event.target.value)}
          aria-label={t('figure.editor.nameLabel')}
          placeholder={t('figure.editor.namePlaceholder')}
          data-testid="figure-name"
          className="figure-name-input min-w-[120px] max-w-[420px] flex-1 basis-[170px]"
        />
        <Badge variant="outline" size="xs" data-testid="figure-kind-badge">
          {t(kindLabelKey(figure.kind))}
        </Badge>
        {figure.chartConfig ? (
          <Badge variant="accent" size="xs" data-testid="figure-chart-type-badge">
            {t(chartTypeLabelKey(figure.chartConfig.chartType))}
          </Badge>
        ) : null}
        <span
          className="ml-auto inline-flex min-w-0 items-center gap-1.5 text-[10.5px] tabular-nums text-muted"
          data-testid="figure-autosave"
          aria-live="polite"
          title={t('figure.editor.autoSaved')}
        >
          <Check key={figure.updatedAt} className="h-3.5 w-3.5 shrink-0 animate-fade-in text-ok" aria-hidden="true" />
          <span className="truncate">{savedLabel}</span>
        </span>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button variant="primary" size="sm" icon={FilePlus2} onClick={onInsert} loading={inserting} disabled={inserting} data-testid="figure-insert-paper">
          {t('figure.actions.insertPaper')}
        </Button>
        <Button variant="secondary" size="sm" icon={Copy} onClick={onCopyLatex} data-testid="figure-copy-latex">
          {t('figure.actions.copyLatex')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          icon={LayoutGrid}
          onClick={onOpenLayout}
          data-testid="figure-open-layout-editor"
        >
          {t('figure.actions.openLayout')}
        </Button>
        <span className="mx-0.5 hidden h-5 w-px bg-line-strong sm:block" aria-hidden="true" />
        <Button
          variant="outline"
          size="sm"
          icon={Download}
          loading={exporting === 'svg'}
          disabled={busy}
          onClick={() => onExport('svg')}
          data-testid="chart-export-svg"
        >
          {t('figure.actions.exportSvg')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          icon={Download}
          loading={exporting === 'png'}
          disabled={busy}
          onClick={() => onExport('png')}
          data-testid="chart-export-png"
        >
          {t('figure.actions.exportPng')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          icon={FileDown}
          loading={exporting === 'pdf'}
          disabled={busy}
          onClick={() => onExport('pdf')}
          data-testid="chart-export-pdf"
        >
          {t('figure.actions.exportPdf')}
        </Button>
      </div>
    </header>
  );
}
