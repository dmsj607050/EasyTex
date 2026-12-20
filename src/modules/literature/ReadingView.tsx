import { AlertTriangle, Database, ExternalLink, FileText, LoaderCircle, RefreshCw } from 'lucide-react';
import type { LiteratureDocument } from '@shared/aiContracts';
import { Badge, Button } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import type { Reference } from '@/types';
import { formatSha256Short, literatureTextStatusVariant } from './utils';

export type PdfUploadState = 'uploading' | 'failed' | null;

interface ReadingViewProps {
  reference: Reference;
  /** Object URL created when a local PDF was imported during this session. */
  pdfUrl?: string;
  /** V0.4: persisted project literature document linked to this reference. */
  persistedDoc?: LiteratureDocument | null;
  uploadState?: PdfUploadState;
  uploadError?: string;
  /** Reference links a literatureId whose document is not in the loaded list. */
  linkedDocMissing?: boolean;
  onOpenPersistedDoc?: (page?: number) => void;
  onRetryUpload?: () => void;
}

export function ReadingView({
  reference,
  pdfUrl,
  persistedDoc,
  uploadState = null,
  uploadError,
  linkedDocMissing = false,
  onOpenPersistedDoc,
  onRetryUpload,
}: ReadingViewProps) {
  const { t } = useI18n();
  if (persistedDoc) {
    return (
      <PersistedPdfView
        reference={reference}
        document={persistedDoc}
        uploadState={uploadState}
        onOpenPersistedDoc={onOpenPersistedDoc}
      />
    );
  }
  if (pdfUrl) {
    return (
      <PdfPreview
        reference={reference}
        pdfUrl={pdfUrl}
        uploadState={uploadState}
        uploadError={uploadError}
        onRetryUpload={onRetryUpload}
      />
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-2 p-6 text-center" data-testid="lit-reader-empty">
      <FileText className="h-7 w-7 text-muted" aria-hidden="true" />
      <h3 className="text-sm font-medium text-ink">{t('literature.reader.noPdfTitle', undefined, '尚未加载 PDF')}</h3>
      <p className="max-w-md text-xs leading-relaxed text-muted">
        {linkedDocMissing
          ? t('literature.reader.linkedDocMissing')
          : uploadState === 'failed'
            ? t('literature.reader.sessionFallbackBanner')
            : t('literature.reader.noPdfDesc', undefined, '当前条目只有文献元数据。导入 PDF 后即可在这里阅读。')}
      </p>
      {uploadError ? <p role="alert" className="max-w-md break-words text-[11px] text-danger">{uploadError}</p> : null}
      {uploadState === 'failed' && onRetryUpload ? (
        <Button variant="secondary" size="xs" icon={RefreshCw} data-testid="lit-pdf-retry-upload" onClick={onRetryUpload}>
          {t('literature.reader.retryUpload')}
        </Button>
      ) : null}
    </div>
  );
}

/* ----------------------------- Persisted PDF ready panel ----------------------------- */

function PersistedPdfView({
  reference,
  document: doc,
  uploadState,
  onOpenPersistedDoc,
}: {
  reference: Reference;
  document: LiteratureDocument;
  uploadState: PdfUploadState;
  onOpenPersistedDoc?: (page?: number) => void;
}) {
  const { t } = useI18n();
  const statusLabel = t(`literature.pdfReader.textStatusValue.${doc.textStatus}`);
  const savedPage = doc.readPosition?.page && doc.readPosition.page > 1 ? doc.readPosition.page : null;
  const textOk = doc.textStatus === 'ok';

  return (
    <div data-testid="lit-persisted-panel" className="mx-auto flex w-full max-w-[760px] flex-col gap-3 px-3 py-3 lg:px-4 lg:py-4">
      <div className="rounded-lg border border-line bg-panel p-3.5 shadow-sm">
        <div className="flex flex-wrap items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-accent-line/60 bg-accent-soft text-accent">
            <Database className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="text-[13.5px] font-semibold text-ink">{t('literature.reader.persistedPanelTitle')}</h3>
              <Badge variant={literatureTextStatusVariant[doc.textStatus]} size="xs" dot>
                {statusLabel}
              </Badge>
              {uploadState === 'uploading' ? (
                <Badge variant="info" size="xs" dot>
                  {t('literature.reader.uploadingBadge')}
                </Badge>
              ) : null}
            </div>
            <p className="mt-1 text-[11.5px] leading-relaxed text-muted">
              {textOk ? t('literature.reader.persistedPanelDesc') : null}
              {doc.textStatus === 'needs-ocr' ? t('literature.reader.persistedNeedsOcr') : null}
              {doc.textStatus === 'unavailable' ? t('literature.reader.persistedUnavailable') : null}
              {doc.textStatus === 'extracting' ? t('literature.reader.persistedExtracting') : null}
            </p>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] text-muted">
              <span className="tabular-nums">
                {t('literature.reader.persistedMeta', { pages: doc.pageCount, chunks: doc.chunkCount, chars: doc.textChars })}
              </span>
              <span className="text-faint" aria-hidden="true">
                ·
              </span>
              <span className="mono" title={doc.sha256}>
                {t('literature.reader.persistedSha', { sha: formatSha256Short(doc.sha256, 16) })}
              </span>
              {doc.readPosition?.page ? (
                <>
                  <span className="text-faint" aria-hidden="true">
                    ·
                  </span>
                  <span data-testid="lit-reader-saved-position" className="tabular-nums text-ink-2">
                    {t('literature.reader.persistedPosition', { page: doc.readPosition.page })}
                  </span>
                </>
              ) : null}
            </div>
          </div>
        </div>

        {doc.textStatus !== 'ok' ? (
          <div
            data-testid="lit-persisted-ocr-notice"
            className={cn(
              'mt-2.5 flex items-start gap-2 rounded-md border px-2.5 py-2 text-[11px] leading-relaxed',
              doc.textStatus === 'needs-ocr' ? 'border-warn/30 bg-warn-soft text-ink-2' : 'border-danger/30 bg-danger-soft text-ink-2',
            )}
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
            <span>
              {doc.textStatus === 'needs-ocr'
                ? t('literature.reader.ocrUnavailableBadge')
                : doc.textStatus === 'unavailable'
                  ? t('literature.reader.textUnavailableBadge')
                  : t('literature.reader.persistedExtracting')}
            </span>
          </div>
        ) : null}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            icon={FileText}
            data-testid="lit-open-pdf-reader"
            disabled={!onOpenPersistedDoc}
            onClick={() => onOpenPersistedDoc?.(savedPage ?? undefined)}
          >
            {savedPage ? t('literature.reader.continueReading', { page: savedPage }) : t('literature.reader.openReader')}
          </Button>
          <span className="text-[10.5px] text-faint">
            {t('literature.reader.persistedHint')}
          </span>
        </div>
      </div>
    </div>
  );
}

/* ----------------------------- Local PDF session preview ----------------------------- */

function PdfPreview({
  reference,
  pdfUrl,
  uploadState,
  uploadError,
  onRetryUpload,
}: {
  reference: Reference;
  pdfUrl: string;
  uploadState: PdfUploadState;
  uploadError?: string;
  onRetryUpload?: () => void;
}) {
  const { t } = useI18n();
  const uploading = uploadState === 'uploading';
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
      {uploading ? (
        <div
          data-testid="lit-session-uploading"
          className="flex shrink-0 items-start gap-2 rounded-md border border-info/30 bg-info-soft px-3 py-1.5 text-[11px] leading-relaxed text-ink-2"
        >
          <LoaderCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin-slow text-info" aria-hidden="true" />
          <span>{t('literature.reader.uploadingBanner')}</span>
        </div>
      ) : (
        <div
          data-testid="lit-session-fallback-banner"
          className="flex shrink-0 flex-wrap items-start gap-2 rounded-md border border-warn/30 bg-warn-soft px-3 py-1.5"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="warn" size="xs" dot data-testid="lit-session-fallback-banner-badge">
                {t('literature.reader.sessionFallbackBadge')}
              </Badge>
              <span className="text-[11px] leading-relaxed text-ink-2">{t('literature.reader.sessionFallbackBanner')}</span>
            </div>
            {uploadError ? (
              <p className="mt-0.5 break-words text-[10.5px] leading-relaxed text-muted">
                {t('literature.reader.uploadErrorDetail', { message: uploadError })}
              </p>
            ) : null}
          </div>
          {onRetryUpload ? (
            <Button variant="secondary" size="xs" icon={RefreshCw} data-testid="lit-pdf-retry-upload" onClick={onRetryUpload}>
              {t('literature.reader.retryUpload')}
            </Button>
          ) : null}
        </div>
      )}

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-panel px-3 py-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
          <span className="inline-flex items-center gap-1.5">
            <FileText className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
            <span className="font-medium text-ink-2">{t('literature.reader.localPdfNote')}</span>
          </span>
          <span className="text-muted">· {t('literature.reader.localPdfNoteDesc')}</span>
        </div>
        <a
          href={pdfUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-accent hover:underline"
        >
          {t('literature.reader.openPdfNewTab')}
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
      </div>
      <iframe
        data-testid="lit-pdf-frame"
        title={t('literature.reader.pdfFrameTitle', { title: reference.title })}
        src={pdfUrl}
        className="min-h-0 w-full flex-1 rounded-md border border-line bg-surface"
      />
    </div>
  );
}

