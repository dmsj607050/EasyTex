import { AlertTriangle, BookMarked, Database, FileText, LoaderCircle, MessageSquareText, RefreshCw, Search, Sparkles, Trash2, X } from 'lucide-react';
import type { LiteratureDocument, LiteratureSearchHit, LiteratureSearchResponse } from '@shared/aiContracts';
import { Badge, Button } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { literatureTextStatusVariant, truncateText } from './utils';

export interface PersistedDocsPanelProps {
  documents: LiteratureDocument[];
  docsLoading: boolean;
  docsError: string | null;
  selectedDocIds: string[];
  uploadingFiles: string[];
  deletingDocId: string | null;
  extractingDocId: string | null;
  extracting: boolean;
  fulltextQuery: string;
  fulltextSearching: boolean;
  fulltextError: string | null;
  fulltextResult: LiteratureSearchResponse | null;
  extractionScopeLabel: string;
  extractionDisabled: boolean;
  onToggleDocSelected: (id: string) => void;
  onRefreshDocs: () => void;
  onOpenDoc: (doc: LiteratureDocument, page?: number) => void;
  onDeleteDoc: (doc: LiteratureDocument) => void;
  onExtractDoc: (doc: LiteratureDocument) => void;
  onExtractSelected: () => void;
  onAskSelected: () => void;
  onFulltextQueryChange: (value: string) => void;
  onFulltextSubmit: () => void;
  onFulltextClear: () => void;
  onOpenHit: (hit: LiteratureSearchHit) => void;
}

/**
 * V0.4 persisted PDF knowledge-base strip inside the library tab:
 * document list (open / delete / extract), full-text search and literature Q&A.
 * Purely additive to the V0.2 reference library; every state degrades gracefully
 * when the local AI service is unavailable.
 */
export function PersistedDocsPanel({
  documents,
  docsLoading,
  docsError,
  selectedDocIds,
  uploadingFiles,
  deletingDocId,
  extractingDocId,
  extracting,
  fulltextQuery,
  fulltextSearching,
  fulltextError,
  fulltextResult,
  extractionScopeLabel,
  extractionDisabled,
  onToggleDocSelected,
  onRefreshDocs,
  onOpenDoc,
  onDeleteDoc,
  onExtractDoc,
  onExtractSelected,
  onAskSelected,
  onFulltextQueryChange,
  onFulltextSubmit,
  onFulltextClear,
  onOpenHit,
}: PersistedDocsPanelProps) {
  const { t } = useI18n();
  const selectedSet = new Set(selectedDocIds);
  const okCount = documents.filter((doc) => doc.textStatus === 'ok').length;
  const ocrCount = documents.filter((doc) => doc.textStatus === 'needs-ocr').length;

  return (
    <details
      data-testid="lit-kb-panel"
      className="group shrink-0 border-b border-line bg-panel/55"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3.5 py-2 text-[11.5px] text-muted marker:hidden hover:bg-surface/50 lg:px-4 [&::-webkit-details-marker]:hidden">
        <Database className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
        <span className="font-semibold text-ink">{t('literature.kb.title')}</span>
        <Badge variant="neutral" size="xs">{t('literature.kb.docCount', { count: documents.length })}</Badge>
        <span className="hidden min-w-0 flex-1 truncate text-[10.5px] md:inline">{t('literature.kb.subtitle')}</span>
        <span className="ml-auto shrink-0 text-[10.5px] text-muted group-open:hidden">{t('literature.kb.expand', undefined, '展开')}</span>
        <span className="ml-auto hidden shrink-0 text-[10.5px] text-muted group-open:inline">{t('literature.kb.collapse', undefined, '收起')}</span>
      </summary>
      <div className="border-t border-line-soft px-3.5 py-2 lg:px-4">
        {/* Row 1: heading + summary + actions */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-ink">
            <Database className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            {t('literature.kb.title')}
          </span>
          <span className="hidden text-[10.5px] text-muted md:inline">{t('literature.kb.subtitle')}</span>
          <span className="inline-flex items-center gap-1 text-[10px] text-muted">
            <Badge variant="neutral" size="xs">
              {t('literature.kb.docCount', { count: documents.length })}
            </Badge>
            {okCount > 0 ? (
              <Badge variant="ok" size="xs">
                {t('literature.kb.okCount', { count: okCount })}
              </Badge>
            ) : null}
            {ocrCount > 0 ? (
              <Badge variant="warn" size="xs">
                {t('literature.kb.ocrCount', { count: ocrCount })}
              </Badge>
            ) : null}
          </span>

          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Button
              variant="ghost"
              size="xs"
              icon={RefreshCw}
              data-testid="lit-docs-refresh"
              loading={docsLoading && documents.length > 0}
              onClick={onRefreshDocs}
              title={t('literature.kb.refresh')}
            >
              {docsLoading && documents.length > 0 ? t('literature.kb.refreshing') : t('literature.kb.refresh')}
            </Button>
            <Button
              variant="subtle"
              size="xs"
              icon={Sparkles}
              data-testid="lit-extract-terms"
              loading={extracting}
              disabled={extractionDisabled}
              title={extractionScopeLabel}
              onClick={onExtractSelected}
            >
              {extracting ? t('literature.kb.extracting') : t('literature.kb.extractTerms')}
            </Button>
            <Button
              variant="secondary"
              size="xs"
              icon={MessageSquareText}
              data-testid="lit-qa-selected"
              title={t('literature.kb.askHint')}
              onClick={onAskSelected}
            >
              {t('literature.kb.askSelected')}
            </Button>
          </div>
        </div>

        {/* Row 2: persisted documents */}
        {(documents.length > 0 || docsLoading || docsError || uploadingFiles.length > 0) ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-faint">
              <BookMarked className="h-3 w-3" aria-hidden="true" />
              {t('literature.kb.docsHeading')}
            </span>
            <span data-testid="lit-kb-scope" className="min-w-0 truncate text-[10.5px] text-muted" title={extractionScopeLabel}>
              {extractionScopeLabel}
            </span>
            {uploadingFiles.length > 0 ? (
              <span data-testid="lit-uploading" className="inline-flex items-center gap-1 text-[10.5px] font-medium text-accent">
                <LoaderCircle className="h-3 w-3 animate-spin-slow" aria-hidden="true" />
                {t('literature.kb.uploading', { name: uploadingFiles[0] })}
              </span>
            ) : null}
          </div>
        ) : null}

        <div data-testid="lit-persisted-list" className="mt-1.5 flex gap-2 overflow-x-auto pb-0.5">
          {docsLoading && documents.length === 0 ? (
            <div data-testid="lit-docs-loading" className="flex items-center gap-1.5 py-1 text-[11px] text-muted">
              <LoaderCircle className="h-3.5 w-3.5 animate-spin-slow text-accent" aria-hidden="true" />
              {t('literature.kb.docsLoading')}
            </div>
          ) : null}

          {!docsLoading && documents.length === 0 && !docsError ? (
            <div data-testid="lit-docs-empty" className="flex items-start gap-1.5 rounded-md border border-dashed border-line-strong bg-surface/50 px-2.5 py-2 text-[11px] leading-relaxed text-muted">
              <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" aria-hidden="true" />
              <span>{t('literature.kb.docsEmpty')}</span>
            </div>
          ) : null}

          {documents.map((doc) => {
            const selected = selectedSet.has(doc.id);
            const isDeleting = deletingDocId === doc.id;
            const isExtracting = extractingDocId === doc.id;
            const textOk = doc.textStatus === 'ok';
            const statusLabel = t(`literature.pdfReader.textStatusValue.${doc.textStatus}`);
            return (
              <div
                key={doc.id}
                data-testid={`lit-doc-${doc.id}`}
                data-status={doc.textStatus}
                title={doc.title}
                className={cn(
                  'flex w-[252px] shrink-0 flex-col gap-1 rounded-md border bg-panel px-2.5 py-2 transition-colors',
                  selected ? 'border-accent-line bg-accent-softer' : 'border-line hover:border-line-strong',
                )}
              >
                <div className="flex items-start gap-1.5">
                  <input
                    type="checkbox"
                    data-testid={`lit-doc-select-${doc.id}`}
                    checked={selected}
                    onChange={() => onToggleDocSelected(doc.id)}
                    aria-label={t('literature.kb.docSelectAria', { title: doc.title })}
                    title={t('literature.kb.docSelectAria', { title: doc.title })}
                    className="mt-[3px] h-3 w-3 shrink-0 accent-[var(--accent)]"
                  />
                  <button
                    type="button"
                    data-testid={`lit-doc-title-${doc.id}`}
                    onClick={() => onOpenDoc(doc)}
                    title={doc.title}
                    className="min-w-0 flex-1 truncate text-left text-[12px] font-medium leading-snug text-ink transition-colors hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                  >
                    {doc.title}
                  </button>
                  <button
                    type="button"
                    data-testid={`lit-doc-open-${doc.id}`}
                    onClick={() => onOpenDoc(doc)}
                    aria-label={t('literature.kb.docOpenAria', { title: doc.title })}
                    title={t('literature.kb.docOpen')}
                    className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-muted transition-colors hover:bg-surface-2 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                  >
                    <BookMarked className="h-3 w-3" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-testid={`lit-doc-delete-${doc.id}`}
                    onClick={() => onDeleteDoc(doc)}
                    disabled={isDeleting}
                    aria-label={t('literature.kb.docDeleteAria', { title: doc.title })}
                    title={t('literature.kb.docDeleteAria', { title: doc.title })}
                    className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-muted transition-colors hover:bg-danger-soft hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 disabled:opacity-40"
                  >
                    {isDeleting ? (
                      <LoaderCircle className="h-3 w-3 animate-spin-slow" aria-hidden="true" />
                    ) : (
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                    )}
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-muted">
                  <Badge
                    data-testid={`lit-doc-status-${doc.id}`}
                    data-status={doc.textStatus}
                    variant={literatureTextStatusVariant[doc.textStatus]}
                    size="xs"
                    dot
                  >
                    {statusLabel}
                  </Badge>
                  <span className="tabular-nums">{t('literature.kb.docPages', { pages: doc.pageCount })}</span>
                  <span className="text-faint" aria-hidden="true">
                    ·
                  </span>
                  <span className="tabular-nums">{t('literature.kb.docChunks', { chunks: doc.chunkCount })}</span>
                  {doc.readPosition?.page ? (
                    <>
                      <span className="text-faint" aria-hidden="true">
                        ·
                      </span>
                      <span className="tabular-nums">{t('literature.kb.docReadAt', { page: doc.readPosition.page })}</span>
                    </>
                  ) : null}
                </div>

                <div className="flex items-center justify-between gap-1">
                  <Button
                    variant="subtle"
                    size="xs"
                    icon={Sparkles}
                    data-testid={`lit-doc-extract-${doc.id}`}
                    disabled={!textOk || isExtracting || extracting}
                    loading={isExtracting}
                    title={textOk ? t('literature.kb.docExtract') : t('literature.kb.docExtractDisabled')}
                    onClick={() => onExtractDoc(doc)}
                    className="h-5 px-1.5 text-[10px]"
                  >
                    {isExtracting ? t('literature.kb.docExtracting') : t('literature.kb.docExtract')}
                  </Button>
                  <span className="inline-flex items-center gap-1 text-[9.5px] text-faint">
                    {doc.linkedReferenceId ? (
                      <span className="inline-flex items-center gap-0.5">
                        <BookMarked className="h-2.5 w-2.5" aria-hidden="true" />
                        {t('literature.kb.docLinked')}
                      </span>
                    ) : null}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {docsError ? (
          <div
            data-testid="lit-docs-error"
            className="mt-1.5 flex flex-wrap items-start gap-2 rounded-md border border-warn/30 bg-warn-soft px-2.5 py-1.5"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-[11.5px] font-medium leading-snug text-ink">{t('literature.kb.docsUnavailable')}</p>
              <p className="mt-0.5 break-words text-[10.5px] leading-relaxed text-muted">{docsError}</p>
            </div>
            <Button variant="secondary" size="xs" icon={RefreshCw} data-testid="lit-docs-retry" onClick={onRefreshDocs}>
              {t('literature.kb.retry')}
            </Button>
          </div>
        ) : null}

        {/* Row 3: full-text search (results overlay the list to avoid layout jumps) */}
        <div className="relative mt-2">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onFulltextSubmit();
          }}
          className="flex flex-wrap items-center gap-1.5"
        >
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" aria-hidden="true" />
            <input
              data-testid="lit-fulltext-search"
              type="text"
              inputMode="search"
              autoComplete="off"
              spellCheck={false}
              value={fulltextQuery}
              onChange={(event) => onFulltextQueryChange(event.target.value)}
              placeholder={t('literature.kb.fulltextPlaceholder')}
              aria-label={t('literature.kb.fulltextAria')}
              className="h-8 w-full rounded-md border border-line-strong bg-surface pl-8 pr-8 text-[12px] text-ink placeholder:text-faint transition-colors hover:border-muted focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent-soft"
            />
            {fulltextQuery ? (
              <button
                type="button"
                data-testid="lit-fulltext-clear"
                aria-label={t('literature.kb.fulltextClear')}
                title={t('literature.kb.fulltextClear')}
                onClick={onFulltextClear}
                className="absolute right-1.5 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-sm text-faint transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            icon={Search}
            data-testid="lit-fulltext-search-btn"
            loading={fulltextSearching}
            disabled={!fulltextQuery.trim()}
          >
            {t('literature.kb.fulltextSearch')}
          </Button>
        </form>

        {fulltextSearching || fulltextError || fulltextResult ? (
          <div className="absolute inset-x-0 top-full z-30 mt-1 overflow-hidden rounded-md border border-line-strong bg-panel shadow-[var(--shadow-lg)]">
        {fulltextSearching ? (
          <div data-testid="lit-fulltext-loading" className="flex items-center gap-1.5 border-b border-line-soft px-2.5 py-1.5 text-[11px] text-muted">
            <LoaderCircle className="h-3 w-3 animate-spin-slow text-accent" aria-hidden="true" />
            {t('literature.kb.fulltextSearching')}
          </div>
        ) : null}

        {fulltextError ? (
          <div
            data-testid="lit-fulltext-error"
            className="flex items-start gap-2 bg-danger-soft px-2.5 py-1.5 text-[11px] leading-relaxed text-danger"
          >
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">
              {t('literature.kb.fulltextErrorDesc', { message: fulltextError })}
            </span>
          </div>
        ) : null}

        {fulltextResult ? (
          <div data-testid="lit-fulltext-results">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line-soft px-2.5 py-1.5">
              <span className="text-[10.5px] font-medium text-ink-2">
                {t('literature.kb.fulltextResultsTitle', { query: fulltextResult.query || fulltextQuery.trim() })}
              </span>
              <span className="text-[10px] tabular-nums text-muted">
                {t('literature.kb.fulltextSummary', {
                  hits: fulltextResult.hits.length,
                  chunks: fulltextResult.totalChunks,
                  docs: fulltextResult.searchedDocuments,
                })}
              </span>
              <span className="ml-auto text-[10px] text-faint">{t('literature.kb.fulltextHint')}</span>
            </div>
            {fulltextResult.hits.length === 0 ? (
              <p data-testid="lit-fulltext-empty" className="px-2.5 py-2 text-[11.5px] text-muted">
                {t('literature.kb.fulltextEmpty')}
              </p>
            ) : (
              <ul role="list" className="max-h-[220px] divide-y divide-line-soft overflow-y-auto">
                {fulltextResult.hits.map((hit) => (
                  <li key={hit.chunkId}>
                    <button
                      type="button"
                      data-testid={`lit-result-${hit.chunkId}`}
                      data-page={hit.page}
                      data-literature-id={hit.literatureId}
                      onClick={() => onOpenHit(hit)}
                      aria-label={t('literature.kb.hitOpenAria', { title: hit.literatureTitle, page: hit.page })}
                      className="flex w-full items-start gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-surface-2/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70"
                    >
                      <span className="mono mt-0.5 shrink-0 rounded-sm border border-line bg-surface px-1 text-[10px] leading-[16px] text-accent">
                        {t('literature.kb.hitPage', { page: hit.page })}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-x-1.5 text-[11px] font-medium text-ink">
                          <span className="truncate">{hit.literatureTitle}</span>
                          {hit.section ? (
                            <span className="truncate text-[10px] font-normal text-faint">· {hit.section}</span>
                          ) : null}
                        </span>
                        <span className="mt-0.5 line-clamp-2 block break-words text-[11px] leading-snug text-ink-2">
                          {truncateText(hit.snippet, 220)}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
          </div>
        ) : null}
        </div>
      </div>
    </details>
  );
}

export default PersistedDocsPanel;
