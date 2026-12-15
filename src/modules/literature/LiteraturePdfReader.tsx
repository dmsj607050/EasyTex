import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  FileText,
  LoaderCircle,
  Maximize2,
  Minus,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type { DocumentPageText, LiteratureDocument } from '@shared/aiContracts';
import { Badge, Button, Modal } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { pdfjsLib, type PDFDocumentProxy, type PDFPageProxy, type RenderTask } from '@/modules/editor/pdfjsSetup';
import { fetchLiteraturePdfBytes, getLiteratureDetail, saveLiteratureReadingPosition } from '@/services/aiClient';
import { errorMessage } from '@/services/localServiceClient';
import { clampPage, literatureTextStatusVariant } from './utils';

interface ReaderSearchHit {
  page: number;
  snippet: string;
}

type LoadState = 'loading' | 'ready' | 'error';
type PositionState = 'idle' | 'saving' | 'saved' | 'error';

export interface LiteraturePdfReaderProps {
  projectId: string;
  document: LiteratureDocument;
  /** Jump target (citation / search hit); overrides stored readPosition. */
  initialPage?: number;
  /** Prefills the in-document search box (e.g. citation snippet). */
  initialQuery?: string;
  /** True while a term-extraction action for this document is running. */
  extracting?: boolean;
  onClose: () => void;
  onDocUpdated?: (doc: LiteratureDocument) => void;
  onExtractTerms?: (doc: LiteratureDocument) => void;
}

const ZOOM_MIN = 0.35;
const ZOOM_MAX = 3.5;
const MAX_SEARCH_HITS = 80;

/**
 * V0.4 real PDF reader for persisted project literature.
 *
 * Fetches the stored PDF bytes (token-authenticated), renders the current page
 * with PDF.js on a canvas, supports page navigation / zoom / fit-width and
 * client-side in-document text search over extracted page text. Scanned PDFs
 * (needs-ocr) are shown as pages only: search and extraction stay disabled and
 * no text is ever fabricated.
 */
export function LiteraturePdfReader({
  projectId,
  document: doc,
  initialPage,
  initialQuery,
  extracting = false,
  onClose,
  onDocUpdated,
  onExtractTerms,
}: LiteraturePdfReaderProps) {
  const { t } = useI18n();
  const initialTarget = initialPage !== undefined ? Math.max(1, Math.floor(initialPage)) : doc.readPosition?.page ?? 1;
  const restoredFromSaved = initialPage === undefined && (doc.readPosition?.page ?? 1) > 1;
  const [page, setPage] = useState(() => Math.max(1, Math.floor(initialTarget)));
  const [pageDraft, setPageDraft] = useState(() => String(Math.max(1, Math.floor(initialTarget))));
  const [numPages, setNumPages] = useState(() => Math.max(1, doc.pageCount || 1));
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [loadError, setLoadError] = useState('');
  const [renderError, setRenderError] = useState('');
  const [retryNonce, setRetryNonce] = useState(0);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [pageProxy, setPageProxy] = useState<PDFPageProxy | null>(null);
  const [pageBase, setPageBase] = useState<{ width: number; height: number } | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [zoomMode, setZoomMode] = useState<'fit' | 'manual'>('fit');
  const [manualScale, setManualScale] = useState(1.2);
  const [positionState, setPositionState] = useState<PositionState>('idle');
  const [searchInput, setSearchInput] = useState(initialQuery ?? '');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ReaderSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchDone, setSearchDone] = useState(false);
  const [searchError, setSearchError] = useState('');

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const canvasScrollRef = useRef<HTMLDivElement>(null);
  const loadingTaskRef = useRef<ReturnType<typeof pdfjsLib.getDocument> | null>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);
  const pageTextsRef = useRef<DocumentPageText[] | null>(null);
  const lastSavedPageRef = useRef<number>(Math.max(1, Math.floor(initialTarget)));
  const pageRef = useRef(page);
  pageRef.current = page;
  const numPagesRef = useRef(numPages);
  numPagesRef.current = numPages;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onDocUpdatedRef = useRef(onDocUpdated);
  onDocUpdatedRef.current = onDocUpdated;

  const textAvailable = doc.textStatus === 'ok';
  const statusLabel = t(`literature.pdfReader.textStatusValue.${doc.textStatus}`);

  /* ---------------------------- load PDF bytes ---------------------------- */
  useEffect(() => {
    let cancelled = false;
    setLoadState('loading');
    setLoadError('');
    setRenderError('');
    setPdf(null);
    setPageProxy(null);
    setPageBase(null);
    pageTextsRef.current = null;
    let task: ReturnType<typeof pdfjsLib.getDocument> | null = null;
    void (async () => {
      try {
        const buffer = await fetchLiteraturePdfBytes(projectId, doc.id);
        if (cancelled) return;
        const bytes = new Uint8Array(buffer);
        const magic = bytes.byteLength >= 5 ? String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4]) : '';
        if (magic !== '%PDF-') {
          throw new Error(t('literature.pdfReader.invalidPdfBytes'));
        }
        task = pdfjsLib.getDocument({ data: bytes, verbosity: 0 });
        loadingTaskRef.current = task;
        const loaded = await task.promise;
        if (cancelled) {
          void task.destroy().catch(() => undefined);
          return;
        }
        setPdf(loaded);
        setNumPages(Math.max(1, loaded.numPages || doc.pageCount || 1));
        setLoadState('ready');
      } catch (error) {
        if (cancelled) return;
        if (task) void task.destroy().catch(() => undefined);
        setLoadError(errorMessage(error));
        setLoadState('error');
      }
    })();
    return () => {
      cancelled = true;
      const active = loadingTaskRef.current;
      loadingTaskRef.current = null;
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {
          /* ignore */
        }
        renderTaskRef.current = null;
      }
      if (active) void active.destroy().catch(() => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, doc.id, retryNonce]);

  /* Keep the current page inside the loaded document range. */
  useEffect(() => {
    if (page > numPages) setPage(numPages);
  }, [page, numPages]);

  /* ---------------------------- current page proxy ---------------------------- */
  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    setPageProxy(null);
    setRenderError('');
    void (async () => {
      try {
        const proxy = await pdf.getPage(page);
        if (cancelled) return;
        const viewport = proxy.getViewport({ scale: 1 });
        setPageBase({ width: Math.max(1, viewport.width), height: Math.max(1, viewport.height) });
        setPageProxy(proxy);
      } catch (error) {
        if (!cancelled) setRenderError(errorMessage(error));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdf, page, retryNonce]);

  /* Measure the canvas viewport so fit-width tracks resizes and the modal size. */
  useEffect(() => {
    if (loadState !== 'ready') return;
    const element = canvasScrollRef.current;
    if (!element) return;
    const update = () => setContainerWidth(element.clientWidth);
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [loadState]);

  const fitScale = useMemo(() => {
    if (!pageBase) return 1;
    const available = containerWidth > 0 ? Math.max(220, containerWidth - 40) : 640;
    return Math.min(3, Math.max(ZOOM_MIN, available / pageBase.width));
  }, [pageBase, containerWidth]);
  const effectiveScale = zoomMode === 'fit' ? fitScale : manualScale;

  const stepZoom = useCallback(
    (factor: number) => {
      const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, effectiveScale * factor));
      setManualScale(next);
      setZoomMode('manual');
    },
    [effectiveScale],
  );

  /* ---------------------------- render canvas ---------------------------- */
  useEffect(() => {
    if (!pdf || !pageProxy || pageProxy.pageNumber !== page) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let task: RenderTask | null = null;
    setRenderError('');
    void (async () => {
      try {
        const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
        const cssViewport = pageProxy.getViewport({ scale: effectiveScale });
        const renderViewport = pageProxy.getViewport({ scale: effectiveScale * dpr });
        canvas.width = Math.max(1, Math.round(renderViewport.width));
        canvas.height = Math.max(1, Math.round(renderViewport.height));
        canvas.style.width = Math.round(cssViewport.width) + 'px';
        canvas.style.height = Math.round(cssViewport.height) + 'px';
        const renderTask = pageProxy.render({ canvas, viewport: renderViewport, background: '#ffffff' });
        task = renderTask;
        renderTaskRef.current = renderTask;
        await renderTask.promise;
        if (renderTaskRef.current === renderTask) renderTaskRef.current = null;
      } catch (error) {
        const name = (error as { name?: string } | null)?.name;
        if (cancelled || name === 'RenderingCancelledException') return;
        setRenderError(errorMessage(error));
      }
    })();
    return () => {
      cancelled = true;
      if (task) {
        try {
          task.cancel();
        } catch {
          /* ignore */
        }
      }
      if (renderTaskRef.current === task) renderTaskRef.current = null;
    };
  }, [pdf, pageProxy, page, effectiveScale]);

  /* Scroll back to the top of the page on page changes. */
  useEffect(() => {
    canvasScrollRef.current?.scrollTo({ top: 0 });
  }, [page]);

  /* Keep the page input in sync with the current page. */
  useEffect(() => {
    setPageDraft(String(page));
  }, [page]);

  const goToPage = useCallback(
    (next: number) => {
      const target = clampPage(next, numPagesRef.current || 1);
      setPage(target);
      setPageDraft(String(target));
    },
    [],
  );

  const commitPageDraft = () => {
    const parsed = Number(pageDraft);
    if (Number.isFinite(parsed)) goToPage(parsed);
    else setPageDraft(String(page));
  };

  const handlePageSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    commitPageDraft();
  };

  /* ---------------------------- persist read position ---------------------------- */
  const persistPosition = useCallback(
    async (target: number) => {
      const safe = clampPage(target, numPagesRef.current || doc.pageCount || 1);
      if (safe === lastSavedPageRef.current) return;
      setPositionState('saving');
      try {
        const res = await saveLiteratureReadingPosition(projectId, doc.id, { page: safe });
        lastSavedPageRef.current = safe;
        setPositionState('saved');
        if (res?.document) onDocUpdatedRef.current?.(res.document);
      } catch {
        setPositionState('error');
      }
    },
    [projectId, doc.id, doc.pageCount],
  );

  useEffect(() => {
    if (loadState !== 'ready') return;
    if (page === lastSavedPageRef.current) return;
    const timer = window.setTimeout(() => {
      void persistPosition(page);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [page, loadState, persistPosition]);

  /* Modal onClose must stay stable: Modal re-runs focus handling when onClose changes. */
  const handleClose = useCallback(() => {
    const target = clampPage(pageRef.current, numPagesRef.current || 1);
    if (target !== lastSavedPageRef.current) {
      void saveLiteratureReadingPosition(projectId, doc.id, { page: target })
        .then((res) => {
          if (res?.document) onDocUpdatedRef.current?.(res.document);
        })
        .catch(() => undefined);
    }
    onCloseRef.current();
  }, [projectId, doc.id]);

  /* ---------------------------- in-document search ---------------------------- */
  const loadPageTexts = useCallback(async (): Promise<DocumentPageText[]> => {
    if (pageTextsRef.current) return pageTextsRef.current;
    let pages: DocumentPageText[] = [];
    try {
      const detail = await getLiteratureDetail(projectId, doc.id, { pages: true });
      pages = Array.isArray(detail.pages) ? detail.pages : [];
    } catch {
      pages = [];
    }
    if (!pages.length && pdf && pdf.numPages > 0) {
      // Fallback: read page text on the client with PDF.js (never fabricated).
      for (let p = 1; p <= pdf.numPages; p += 1) {
        try {
          const proxy = await pdf.getPage(p);
          const content = await proxy.getTextContent();
          const text = content.items
            .map((item) => ('str' in item ? item.str : ''))
            .filter(Boolean)
            .join(' ');
          pages.push({ page: p, text, charStart: 0, charEnd: text.length, charCount: text.length });
        } catch {
          /* Skip unreadable pages instead of inventing content. */
        }
      }
    }
    pageTextsRef.current = pages;
    return pages;
  }, [projectId, doc.id, pdf]);

  const clearSearch = useCallback(() => {
    setSearchInput('');
    setSearchQuery('');
    setSearchResults([]);
    setSearchDone(false);
    setSearchError('');
  }, []);

  const runSearch = useCallback(
    async (rawQuery?: string) => {
      const query = (rawQuery ?? searchInput).trim();
      if (!query) {
        clearSearch();
        return;
      }
      if (!textAvailable) return;
      setSearching(true);
      setSearchError('');
      setSearchQuery(query);
      try {
        const pages = await loadPageTexts();
        const needle = query.toLowerCase();
        const tokens = needle.split(/\s+/).filter(Boolean);
        const hits: ReaderSearchHit[] = [];
        for (const pageText of pages) {
          const raw = pageText.text || '';
          if (!raw.trim()) continue;
          const lower = raw.toLowerCase();
          const exactIndex = lower.indexOf(needle);
          const allTokens = tokens.length > 1 && tokens.every((token) => lower.includes(token));
          if (exactIndex < 0 && !allTokens) continue;
          let anchor = exactIndex;
          if (anchor < 0) {
            const positions = tokens.map((token) => lower.indexOf(token)).filter((index) => index >= 0);
            anchor = positions.length ? Math.min(...positions) : 0;
          }
          const start = Math.max(0, anchor - 48);
          const end = Math.min(raw.length, anchor + Math.max(120, Math.min(220, query.length + 100)));
          const snippetSource = raw.slice(start, end).replace(/\s+/g, ' ').trim();
          const snippet = (start > 0 ? '…' : '') + snippetSource + (end < raw.length ? '…' : '');
          hits.push({ page: pageText.page, snippet });
          if (hits.length >= MAX_SEARCH_HITS) break;
        }
        setSearchResults(hits);
        setSearchDone(true);
      } catch (error) {
        setSearchResults([]);
        setSearchDone(true);
        setSearchError(t('literature.pdfReader.searchError', { message: errorMessage(error) }));
      } finally {
        setSearching(false);
      }
    },
    [searchInput, textAvailable, loadPageTexts, clearSearch, t],
  );

  const handleSearchSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void runSearch();
  };

  const handleSearchInput = (value: string) => {
    setSearchInput(value);
    if (!value.trim()) {
      setSearchQuery('');
      setSearchResults([]);
      setSearchDone(false);
      setSearchError('');
    }
  };

  const pageWord = Math.round(effectiveScale * 100);

  return (
    <Modal
      open
      onClose={handleClose}
      size="2xl"
      icon={<FileText className="h-4 w-4" aria-hidden="true" />}
      title={
        <span data-testid="lit-reader-doc-title" className="block truncate" title={doc.title}>
          {doc.title || t('literature.pdfReader.untitled')}
        </span>
      }
      description={t('literature.pdfReader.metaDescription', {
        pages: numPages,
        status: statusLabel,
      })}
      className="h-[min(92vh,880px)]"
      bodyClassName="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden px-3 py-2.5 sm:px-4"
      footer={
        <div className="flex w-full flex-wrap items-center gap-2">
          {/* Keep footer actions on the left: bottom-right toasts must never cover the close button. */}
          <Button variant="secondary" size="sm" icon={X} data-testid="lit-reader-close" onClick={handleClose}>
            {t('literature.pdfReader.close')}
          </Button>
          {onExtractTerms ? (
            <Button
              variant="subtle"
              size="sm"
              icon={Sparkles}
              data-testid="lit-reader-extract-terms"
              disabled={!textAvailable || extracting}
              loading={extracting}
              title={textAvailable ? undefined : t('literature.pdfReader.searchDisabledPlaceholder')}
              onClick={() => onExtractTerms(doc)}
            >
              {extracting ? t('literature.pdfReader.extracting') : t('literature.pdfReader.extractTerms')}
            </Button>
          ) : null}
          <span
            data-testid="lit-reader-position-status"
            className={cn(
              'ml-auto min-w-0 flex-1 truncate text-right text-[11px]',
              positionState === 'error' ? 'text-warn' : 'text-muted',
            )}
          >
            {positionState === 'saving'
              ? t('literature.pdfReader.readPositionSaving')
              : positionState === 'saved'
                ? t('literature.pdfReader.readPositionSaved', { page })
                : positionState === 'error'
                  ? t('literature.pdfReader.readPositionError')
                  : restoredFromSaved
                    ? t('literature.pdfReader.restoredPosition', { page })
                    : t('literature.pdfReader.positionHint')}
          </span>
        </div>
      }
    >
      <div data-testid="lit-reader-modal" className="flex min-h-0 flex-1 flex-col gap-2">
        {/* Metadata: pages + text status + sha256 */}
        <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
          <Badge
            data-testid="lit-reader-text-status"
            data-status={doc.textStatus}
            variant={literatureTextStatusVariant[doc.textStatus]}
            size="xs"
            dot
          >
            {statusLabel}
          </Badge>
          <span data-testid="lit-reader-pages" className="tabular-nums">
            {t('literature.pdfReader.pages', { count: numPages })}
          </span>
          <span className="text-faint" aria-hidden="true">
            ·
          </span>
          <span className="shrink-0">{t('literature.pdfReader.sha256')}</span>
          <span
            data-testid="lit-reader-sha256"
            className="mono min-w-0 break-all text-[10.5px] text-ink-2"
            title={doc.sha256}
          >
            {doc.sha256 || '—'}
          </span>
        </div>

        {/* Non-ok text status notice: OCR / unavailable / extracting */}
        {doc.textStatus !== 'ok' ? (
          <div
            data-testid="lit-reader-ocr-notice"
            className={cn(
              'flex shrink-0 items-start gap-2 rounded-md border px-2.5 py-2',
              doc.textStatus === 'needs-ocr'
                ? 'border-warn/30 bg-warn-soft'
                : doc.textStatus === 'unavailable'
                  ? 'border-danger/30 bg-danger-soft'
                  : 'border-info/30 bg-info-soft',
            )}
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
            <p className="m-0 text-[11.5px] leading-relaxed text-ink-2">
              {doc.textStatus === 'needs-ocr'
                ? t('literature.pdfReader.ocrNotice')
                : doc.textStatus === 'unavailable'
                  ? t('literature.pdfReader.unavailableNotice')
                  : t('literature.pdfReader.extractingNotice')}
            </p>
          </div>
        ) : null}

        {/* Page navigation + zoom toolbar */}
        <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 rounded-md border border-line bg-panel/70 px-2 py-1.5">
          <div className="flex items-center gap-1">
            <Button
              variant="secondary"
              size="sm"
              icon={ChevronLeft}
              data-testid="lit-reader-page-prev"
              aria-label={t('literature.pdfReader.prev')}
              title={t('literature.pdfReader.prev')}
              disabled={loadState !== 'ready' || page <= 1}
              onClick={() => goToPage(page - 1)}
            />
            <form onSubmit={handlePageSubmit} className="flex items-center gap-1">
              <input
                data-testid="lit-reader-page-input"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={pageDraft}
                onChange={(event) => setPageDraft(event.target.value.replace(/[^0-9]/g, ''))}
                onBlur={() => {
                  if (pageDraft !== String(page)) commitPageDraft();
                }}
                aria-label={t('literature.pdfReader.pageInputAria')}
                title={t('literature.pdfReader.pageInputAria')}
                className="h-7 w-11 rounded-md border border-line-strong bg-surface px-1.5 text-center text-[12px] tabular-nums text-ink transition-colors hover:border-muted focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent-soft"
              />
              <span data-testid="lit-reader-page-indicator" className="whitespace-nowrap text-[11.5px] tabular-nums text-ink-2">
                {t('literature.pdfReader.pageOf', { page, pages: numPages })}
              </span>
            </form>
            <Button
              variant="secondary"
              size="sm"
              icon={ChevronRight}
              data-testid="lit-reader-page-next"
              aria-label={t('literature.pdfReader.next')}
              title={t('literature.pdfReader.next')}
              disabled={loadState !== 'ready' || page >= numPages}
              onClick={() => goToPage(page + 1)}
            />
          </div>

          <span className="hidden h-4 w-px bg-line sm:block" aria-hidden="true" />

          <div className="flex items-center gap-1">
            <Button
              variant="secondary"
              size="sm"
              icon={Minus}
              data-testid="lit-reader-zoom-out"
              aria-label={t('literature.pdfReader.zoomOut')}
              title={t('literature.pdfReader.zoomOut')}
              disabled={loadState !== 'ready'}
              onClick={() => stepZoom(0.85)}
            />
            <span
              data-testid="lit-reader-zoom-value"
              className="min-w-[42px] text-center text-[11px] tabular-nums text-ink-2"
              aria-live="polite"
            >
              {t('literature.pdfReader.zoomValue', { percent: pageWord })}
            </span>
            <Button
              variant="secondary"
              size="sm"
              icon={Plus}
              data-testid="lit-reader-zoom-in"
              aria-label={t('literature.pdfReader.zoomIn')}
              title={t('literature.pdfReader.zoomIn')}
              disabled={loadState !== 'ready'}
              onClick={() => stepZoom(1.18)}
            />
            <Button
              variant={zoomMode === 'fit' ? 'subtle' : 'secondary'}
              size="sm"
              icon={Maximize2}
              data-testid="lit-reader-fit"
              aria-label={t('literature.pdfReader.fit')}
              aria-pressed={zoomMode === 'fit'}
              disabled={loadState !== 'ready'}
              onClick={() => setZoomMode('fit')}
            >
              {t('literature.pdfReader.fit')}
            </Button>
          </div>

          <span className="ml-auto hidden text-[10.5px] text-faint lg:inline">
            {textAvailable ? t('literature.pdfReader.searchHint') : t('literature.pdfReader.searchDisabledPlaceholder')}
          </span>
        </div>

        {/* In-document search */}
        <div className="shrink-0 space-y-1.5">
          <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-center gap-1.5">
            <div className="relative min-w-[180px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" aria-hidden="true" />
              <input
                data-testid="lit-reader-search"
                type="text"
                inputMode="search"
                autoComplete="off"
                spellCheck={false}
                value={searchInput}
                disabled={!textAvailable}
                onChange={(event) => handleSearchInput(event.target.value)}
                placeholder={textAvailable ? t('literature.pdfReader.searchPlaceholder') : t('literature.pdfReader.searchDisabledPlaceholder')}
                aria-label={t('literature.pdfReader.searchAria')}
                className="h-8 w-full rounded-md border border-line-strong bg-surface pl-8 pr-8 text-[12px] text-ink placeholder:text-faint transition-colors hover:border-muted focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent-soft disabled:cursor-not-allowed disabled:opacity-60"
              />
              {searchInput ? (
                <button
                  type="button"
                  data-testid="lit-reader-search-clear"
                  aria-label={t('literature.pdfReader.searchClear')}
                  title={t('literature.pdfReader.searchClear')}
                  onClick={clearSearch}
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
              data-testid="lit-reader-search-btn"
              disabled={!textAvailable || searching || !searchInput.trim()}
              loading={searching}
            >
              {t('literature.pdfReader.searchSubmit')}
            </Button>
          </form>

          {searchError ? (
            <div data-testid="lit-reader-search-error" className="rounded-md border border-danger/30 bg-danger-soft px-2.5 py-1.5 text-[11px] text-danger">
              {searchError}
            </div>
          ) : null}
          {searching ? (
            <div data-testid="lit-reader-search-loading" className="flex items-center gap-1.5 text-[11px] text-muted">
              <LoaderCircle className="h-3 w-3 animate-spin-slow" aria-hidden="true" />
              {t('literature.pdfReader.searching')}
            </div>
          ) : null}
          {searchDone && !searching ? (
            <div
              data-testid="lit-reader-search-results"
              className="max-h-[112px] overflow-y-auto rounded-md border border-line bg-panel/60 p-1.5"
            >
              {searchResults.length === 0 ? (
                <p data-testid="lit-reader-search-empty" className="px-1 py-0.5 text-[11px] text-muted">
                  {t('literature.pdfReader.searchEmpty')}
                </p>
              ) : (
                <>
                  <p className="px-1 pb-1 text-[10px] font-medium uppercase tracking-[0.06em] text-faint">
                    {t('literature.pdfReader.searchResults', { count: searchResults.length })} · {searchQuery}
                  </p>
                  <ul role="list" className="space-y-0.5">
                    {searchResults.map((hit, index) => (
                      <li key={`${hit.page}-${index}`}>
                        <button
                          type="button"
                          data-testid={`lit-reader-search-result-${index}`}
                          data-page={hit.page}
                          aria-label={t('literature.pdfReader.searchResultAria', { page: hit.page })}
                          onClick={() => goToPage(hit.page)}
                          className="flex w-full items-start gap-2 rounded-sm px-1.5 py-1 text-left transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                        >
                          <span className="mono shrink-0 rounded-sm border border-line bg-surface px-1 text-[10px] leading-[16px] text-accent">
                            {t('literature.pdfReader.pageShort', { page: hit.page })}
                          </span>
                          <span className="line-clamp-2 min-w-0 flex-1 text-[11px] leading-snug text-ink-2">{hit.snippet}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          ) : null}
        </div>

        {/* Canvas viewport */}
        <div
          ref={canvasScrollRef}
          data-testid="lit-reader-canvas-wrap"
          className="relative flex min-h-[200px] flex-1 items-start justify-center overflow-auto rounded-md border border-line bg-surface-2/70 p-3"
        >
          {loadState === 'loading' ? (
            <div data-testid="lit-reader-loading" className="flex flex-col items-center justify-center gap-2 py-12 text-[12px] text-muted">
              <LoaderCircle className="h-5 w-5 animate-spin-slow text-accent" aria-hidden="true" />
              {t('literature.pdfReader.loading')}
            </div>
          ) : null}
          {loadState === 'error' ? (
            <div data-testid="lit-reader-error" className="flex max-w-md flex-col items-center justify-center gap-2 py-10 text-center">
              <AlertTriangle className="h-5 w-5 text-danger" aria-hidden="true" />
              <p className="text-[12.5px] font-medium text-ink">{t('literature.pdfReader.loadError')}</p>
              <p className="break-words text-[11px] leading-relaxed text-muted">{loadError}</p>
              <Button
                variant="secondary"
                size="sm"
                icon={RefreshCw}
                data-testid="lit-reader-retry"
                onClick={() => {
                  pageTextsRef.current = null;
                  setRetryNonce((value) => value + 1);
                }}
              >
                {t('literature.pdfReader.retry')}
              </Button>
            </div>
          ) : null}
          {loadState === 'ready' ? (
            <>
              <canvas
                ref={canvasRef}
                data-testid="lit-reader-canvas"
                aria-label={t('literature.pdfReader.canvasAria', { title: doc.title, page })}
                className={cn(
                  'mx-auto block shrink-0 rounded-[2px] bg-white shadow-md',
                  (!pageProxy || Boolean(renderError)) && 'opacity-40',
                )}
              />
              {!pageProxy && !renderError ? (
                <div data-testid="lit-reader-page-loading" className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <LoaderCircle className="h-5 w-5 animate-spin-slow text-accent" aria-hidden="true" />
                </div>
              ) : null}
              {renderError ? (
                <div
                  data-testid="lit-reader-render-error"
                  className="absolute inset-x-4 top-4 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[11.5px] text-danger"
                >
                  {t('literature.pdfReader.renderError', { message: renderError })}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}

export default LiteraturePdfReader;
