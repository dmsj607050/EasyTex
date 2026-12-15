import { FileText, Info, Play, ScanSearch, Sparkles } from 'lucide-react';
import { Badge, Button, EmptyState } from '@/components/ui';
import { useAppStore } from '@/store/useAppStore';
import { useEditorStore } from '@/store/useEditorStore';
import { useRuntimeStore } from '@/store/useRuntimeStore';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { DemoPdfPreview } from './DemoPdfPreview';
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

/**
 * Preview pane switch:
 *  - auto (default): real PDF.js build output when available, otherwise the
 *    clearly labelled V0.1 demo preview.
 *  - real: force real PDF view (or a clear "no PDF yet" state).
 *  - demo: force the demo preview, always labelled as simulated.
 * Real and demo modes are visually distinct and never masquerade as each other.
 */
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
  const previewMode = useAppStore((state) => state.editorUi.previewMode ?? 'auto');
  const setEditorUi = useAppStore((state) => state.setEditorUi);
  const compile = useEditorStore((state) => state.compile);
  const serviceStatus = useRuntimeStore((state) => state.serviceStatus);
  const hasRealPdf = Boolean(compile.pdfJobId);
  const officialPdfUrl = compile.pdfJobId
    ? '/api/compile/projects/' + encodeURIComponent(projectId) + '/jobs/' + encodeURIComponent(compile.pdfJobId) + '/pdf'
    : '';

  const effective: 'real' | 'demo' | 'empty' =
    previewMode === 'demo' ? 'demo' : previewMode === 'real' ? (hasRealPdf ? 'real' : 'empty') : hasRealPdf ? 'real' : 'demo';
  const candidateActive = Boolean(candidate && effective === 'real' && candidate.candidateId);
  const pdfUrl = candidateActive && candidate ? candidate.pdfUrl : officialPdfUrl;
  const activeJobId = candidateActive && candidate ? candidate.candidateId : compile.pdfJobId;

  const setMode = (mode: 'auto' | 'real' | 'demo') => setEditorUi({ previewMode: mode });

  return (
    <div data-testid="preview-pane" className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-canvas">
      <div
        data-testid="preview-mode-bar"
        className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line bg-panel-2 px-2.5 py-1.5"
      >
        <div className="flex min-w-0 items-center gap-1 rounded-md border border-line bg-surface/70 p-0.5" role="group" aria-label={t('latex.preview.modeAria')}>
          <button
            type="button"
            data-testid="preview-mode-real"
            aria-pressed={effective === 'real' || effective === 'empty'}
            onClick={() => setMode('real')}
            className={cn(
              'inline-flex h-[22px] items-center gap-1 rounded-sm px-2 text-[10.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
              effective === 'real' || effective === 'empty' ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-2 hover:text-ink',
            )}
          >
            <ScanSearch className="h-3 w-3" aria-hidden="true" />
            {t('latex.preview.real')}
          </button>
          <button
            type="button"
            data-testid="preview-mode-demo"
            aria-pressed={effective === 'demo'}
            onClick={() => setMode('demo')}
            className={cn(
              'inline-flex h-[22px] items-center gap-1 rounded-sm px-2 text-[10.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
              effective === 'demo' ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-2 hover:text-ink',
            )}
          >
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            {t('latex.preview.demo')}
          </button>
        </div>

        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1.5">
          {effective === 'real' ? (
            <>
              <Badge variant="ok" size="xs" dot>{t('latex.preview.realBadge')}</Badge>
              {candidateActive ? <Badge variant="accent" size="xs" dot>{t('visual.trial.candidateBadge')}</Badge> : null}
              {compile.pdfEngine ? <Badge variant="outline" size="xs" className="uppercase">{compile.pdfEngine}</Badge> : null}
              {(candidateActive && candidate ? candidate.pages : compile.pdfPages) ? (
                <span className="hidden font-mono text-[9.5px] text-faint sm:inline">{candidateActive && candidate ? candidate.pages : compile.pdfPages} p.</span>
              ) : null}
              {compile.stale && !candidateActive ? <Badge variant="warn" size="xs" dot>{t('status.stalePdf')}</Badge> : null}
            </>
          ) : effective === 'demo' ? (
            <>
              <Badge variant="warn" size="xs" dot>{t('latex.preview.demoBadge')}</Badge>
              {serviceStatus === 'unavailable' ? (
                <Badge variant="danger" size="xs">{t('latex.panel.serviceUnavailable')}</Badge>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      {effective === 'real' ? (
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
      ) : effective === 'demo' ? (
        <DemoPdfPreview projectId={projectId} className="min-h-0 flex-1" />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6" data-testid="real-pdf-empty">
          <EmptyState
            icon={FileText}
            title={t('latex.preview.noRealYet')}
            description={t('latex.preview.demoFallbackDesc')}
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button size="sm" variant="primary" icon={Play} onClick={onCompile} data-testid="preview-compile-now">
                  {t('latex.preview.compileNow')}
                </Button>
                <Button size="sm" variant="secondary" icon={Sparkles} onClick={() => setMode('demo')} data-testid="preview-switch-demo">
                  {t('latex.preview.openDemo')}
                </Button>
              </div>
            }
            className="max-w-md"
          />
        </div>
      )}

      {effective === 'demo' && hasRealPdf ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line bg-panel-2 px-2.5 py-1.5 text-[10.5px] text-muted">
          <span className="inline-flex items-start gap-1.5">
            <Info className="mt-[1px] h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
            {t('latex.preview.realAvailable', undefined, 'A real PDF is available — switch to Real PDF to view the compiled output.')}
          </span>
          <Button size="xs" variant="subtle" icon={ScanSearch} onClick={() => setMode('auto')} data-testid="preview-switch-real">
            {t('latex.preview.openReal')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
