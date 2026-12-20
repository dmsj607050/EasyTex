import { FileText, Play } from 'lucide-react';
import { Badge, Button, EmptyState } from '@/components/ui';
import { useEditorStore } from '@/store/useEditorStore';
import { useI18n } from '@/i18n';
import {
  RealPdfPreview,
  type PdfInteractionMode,
  type PdfLayoutConfig,
  type PdfSyncTarget,
} from './RealPdfPreview';

/** Candidate trial PDF shown in the preview (never the official PDF). */
export interface PreviewCandidate {
  candidateId: string;
  pdfUrl: string;
  pages: number;
}

interface PreviewPaneProps {
  projectId: string;
  onCompile: () => void;
  onReverseSync?: (page: number, x: number, y: number) => void;
  reverseBusy?: boolean;
  syncTarget?: PdfSyncTarget | null;
  /** V0.3 layout edit mode (controlled by EditorWorkspace). */
  interactionMode?: PdfInteractionMode;
  onInteractionModeChange?: (mode: PdfInteractionMode) => void;
  /** Non-null while a trial candidate PDF should replace the official PDF. */
  candidate?: PreviewCandidate | null;
  /** Layout overlay/selection config forwarded to RealPdfPreview. */
  layout?: PdfLayoutConfig | null;
}

/** Shows the latest real PDF artifact, or an empty state until one exists. */
export function PreviewPane({
  projectId,
  onCompile,
  onReverseSync,
  reverseBusy,
  syncTarget,
  interactionMode,
  onInteractionModeChange,
  candidate,
  layout,
}: PreviewPaneProps) {
  const { t } = useI18n();
  const compile = useEditorStore((state) => state.compile);
  const hasRealPdf = Boolean(compile.pdfJobId);
  const officialPdfUrl = compile.pdfJobId
    ? '/api/compile/projects/' + encodeURIComponent(projectId) + '/jobs/' + encodeURIComponent(compile.pdfJobId) + '/pdf'
    : '';
  const candidateActive = Boolean(candidate && candidate.candidateId);
  const pdfUrl = candidateActive && candidate ? candidate.pdfUrl : officialPdfUrl;
  const activeJobId = candidateActive && candidate ? candidate.candidateId : compile.pdfJobId;

  return (
    <div data-testid="preview-pane" className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-canvas">
      <div className="flex shrink-0 items-center justify-end gap-1.5 border-b border-line bg-panel-2 px-2.5 py-1.5">
        {hasRealPdf ? (
          <>
            {candidateActive ? <Badge variant="accent" size="xs" dot>{t('visual.trial.candidateBadge')}</Badge> : null}
            {compile.pdfEngine ? <Badge variant="outline" size="xs" className="uppercase">{compile.pdfEngine}</Badge> : null}
            {(candidateActive && candidate ? candidate.pages : compile.pdfPages) ? (
              <span className="font-mono text-[9.5px] text-faint">{candidateActive && candidate ? candidate.pages : compile.pdfPages} p.</span>
            ) : null}
            {compile.stale && !candidateActive ? <Badge variant="warn" size="xs" dot>{t('status.stalePdf')}</Badge> : null}
          </>
        ) : (
          <Badge variant="neutral" size="xs">{t('latex.preview.noPdfBadge', undefined, '尚无 PDF')}</Badge>
        )}
      </div>

      {hasRealPdf ? (
        <RealPdfPreview
          projectId={projectId}
          jobId={activeJobId as string}
          pdfUrl={pdfUrl}
          initialPages={candidateActive && candidate ? candidate.pages : compile.pdfPages}
          stale={candidateActive ? false : compile.stale}
          staleMessage={t('latex.preview.staleBanner')}
          syncTarget={syncTarget}
          onReverseSync={onReverseSync}
          reverseBusy={reverseBusy}
          interactionMode={interactionMode}
          onInteractionModeChange={onInteractionModeChange}
          candidate={candidateActive}
          layout={layout}
        />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6" data-testid="real-pdf-empty">
          <EmptyState
            icon={FileText}
            title={t('latex.preview.noRealYet')}
            description={t('latex.preview.noPdfDescription', undefined, '编译成功后，PDF 将显示在这里。')}
            action={
              <Button size="sm" variant="primary" icon={Play} onClick={onCompile} data-testid="preview-compile-now">
                {t('latex.preview.compileNow')}
              </Button>
            }
            className="max-w-md"
          />
        </div>
      )}
    </div>
  );
}
