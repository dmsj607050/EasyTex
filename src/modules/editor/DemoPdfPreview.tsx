import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, FileText, Minus, Plus } from 'lucide-react';
import { Badge, EmptyState, IconButton } from '@/components/ui';
import { useAppStore } from '@/store/useAppStore';
import { useEditorStore } from '@/store/useEditorStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useI18n } from '@/i18n';
import { findMainDocument } from '@/lib/sourceInsert';
import { cn } from '@/lib/cn';
import { clamp } from '@/lib/format';
import { buildPreviewModel } from './pdfModel';
import { PreviewPaper } from './PreviewPaper';
import {
  PREVIEW_PAGE_WIDTH,
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_STEP,
} from './editorUtils';

const PAGE_COUNT = 2;

interface DemoPdfPreviewProps {
  projectId: string;
  className?: string;
}

/**
 * Demo PDF preview — a simulated two-page paper, NOT a real PDF viewer and
 * NOT a LaTeX compile result. It renders live data from main.tex, the figure
 * store, the Smart Table store and the reference library so the prototype can
 * demonstrate a paper-like layout without a TeX engine.
 */
export function DemoPdfPreview({ projectId, className }: DemoPdfPreviewProps) {
  const { t } = useI18n();
  const documents = useProjectStore((state) => state.documents);
  const figures = useProjectStore((state) => state.figures);
  const tables = useProjectStore((state) => state.tables);
  const references = useProjectStore((state) => state.references);
  const previewZoom = useAppStore((state) => state.editorUi.previewZoom);
  const setEditorUi = useAppStore((state) => state.setEditorUi);
  const currentPage = useEditorStore((state) => state.compile.currentPage);
  const setCompile = useEditorStore((state) => state.setCompile);

  const scrollRef = useRef<HTMLDivElement>(null);
  const pageEls = useRef<Record<number, HTMLElement | null>>({ 1: null, 2: null });
  const pageStateRef = useRef(1);
  const programmaticUntilRef = useRef(0);
  const manualPageChangeRef = useRef(false);
  const scrollRafRef = useRef(0);
  const [paneWidth, setPaneWidth] = useState(0);

  const projectDocs = useMemo(() => documents.filter((doc) => doc.projectId === projectId), [documents, projectId]);
  const mainDoc = useMemo(() => findMainDocument(projectId, projectDocs), [projectId, projectDocs]);
  const projectFigures = useMemo(() => figures.filter((figure) => figure.projectId === projectId), [figures, projectId]);
  const projectTables = useMemo(() => tables.filter((table) => table.projectId === projectId), [tables, projectId]);
  const projectReferences = useMemo(() => references.filter((reference) => reference.projectId === projectId), [references, projectId]);

  /* Defer content parsing so typing in Monaco stays responsive. */
  const deferredContent = useDeferredValue(mainDoc?.content ?? '');
  const model = useMemo(
    () =>
      buildPreviewModel({
        mainContent: deferredContent,
        figures: projectFigures,
        tables: projectTables,
        references: projectReferences,
      }),
    [deferredContent, projectFigures, projectTables, projectReferences],
  );

  const zoomPct = clamp(Math.round(previewZoom || 100), ZOOM_MIN, ZOOM_MAX);
  const page = clamp(currentPage || 1, 1, PAGE_COUNT);
  pageStateRef.current = page;

  /* Track pane width so the page fits at 100% and zooms beyond it. */
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const measure = () => setPaneWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [mainDoc?.id]);

  const scale = useMemo(() => {
    const width = paneWidth > 0 ? paneWidth : 460;
    const available = Math.max(240, width - 28);
    const fit = clamp(available / PREVIEW_PAGE_WIDTH, 0.36, 1.16);
    return Math.round(fit * (zoomPct / 100) * 1000) / 1000;
  }, [paneWidth, zoomPct]);

  const setZoom = useCallback(
    (next: number) => {
      const clamped = clamp(Math.round(next / ZOOM_STEP) * ZOOM_STEP, ZOOM_MIN, ZOOM_MAX);
      setEditorUi({ previewZoom: clamped });
    },
    [setEditorUi],
  );

  const scrollToPage = useCallback((target: number) => {
    const scroller = scrollRef.current;
    const element = pageEls.current[target];
    if (!scroller || !element) return;
    const targetTop = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 10;
    if (Math.abs(targetTop - scroller.scrollTop) < 8) return;
    programmaticUntilRef.current = Date.now() + 900;
    scroller.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
  }, []);

  const goToPage = useCallback(
    (target: number) => {
      const next = clamp(Math.round(target), 1, PAGE_COUNT);
      if (next === pageStateRef.current) {
        scrollToPage(next);
        return;
      }
      setCompile({ currentPage: next });
    },
    [scrollToPage, setCompile],
  );

  /* Programmatic page changes (buttons, compile) scroll the corresponding page into view. */
  useEffect(() => {
    if (!mainDoc) return;
    if (manualPageChangeRef.current) {
      manualPageChangeRef.current = false;
      return;
    }
    scrollToPage(page);
  }, [page, mainDoc, scrollToPage]);

  const handleScroll = useCallback(() => {
    if (scrollRafRef.current) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      if (Date.now() < programmaticUntilRef.current) return;
      const scroller = scrollRef.current;
      if (!scroller) return;
      const top = scroller.getBoundingClientRect().top + 72;
      const second = pageEls.current[2]?.getBoundingClientRect();
      const visible = second && second.top <= top ? 2 : 1;
      if (visible !== pageStateRef.current) {
        manualPageChangeRef.current = true;
        programmaticUntilRef.current = Date.now() + 120;
        setCompile({ currentPage: visible });
      }
    });
  }, [setCompile]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current) window.cancelAnimationFrame(scrollRafRef.current);
    };
  }, []);

  const totalPages = PAGE_COUNT;

  return (
    <section
      data-testid="pdf-preview"
      data-pdf-mode="demo"
      aria-label={t('editor.preview.aria')}
      className={cn('ed-pdf flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-canvas', className)}
    >
      <header className="pdf-header">
        <div className="pdf-header-title">
          <Badge variant="warn" size="xs" className="uppercase tracking-[0.08em]" data-testid="pdf-demo-badge">
            DEMO
          </Badge>
          <span className="pdf-header-name">{t('editor.preview.title')}</span>
          <span className="pdf-header-note">· {t('editor.preview.disclaimer')}</span>
        </div>
        <div className="pdf-header-controls">
          <div className="pdf-nav" role="group" aria-label={t('editor.preview.pageNavAria')}>
            <IconButton
              label={t('editor.preview.prevPage')}
              icon={ChevronLeft}
              size="sm"
              disabled={page <= 1}
              onClick={() => goToPage(page - 1)}
              data-testid="pdf-page-prev"
            />
            <span className="pdf-page-indicator" data-testid="pdf-page-indicator" aria-live="polite">
              {t('editor.preview.pageOf', { page, total: totalPages })}
            </span>
            <IconButton
              label={t('editor.preview.nextPage')}
              icon={ChevronRight}
              size="sm"
              disabled={page >= totalPages}
              onClick={() => goToPage(page + 1)}
              data-testid="pdf-page-next"
            />
          </div>
          <span className="pdf-header-sep" aria-hidden="true" />
          <div className="pdf-zoom" role="group" aria-label={t('editor.preview.zoomAria')}>
            <IconButton
              label={t('editor.preview.zoomOut')}
              icon={Minus}
              size="sm"
              disabled={zoomPct <= ZOOM_MIN}
              onClick={() => setZoom(zoomPct - ZOOM_STEP)}
              data-testid="pdf-zoom-out"
            />
            <button
              type="button"
              className="pdf-zoom-value"
              title={t('editor.preview.zoomReset')}
              aria-label={t('editor.preview.zoomReset')}
              onClick={() => setZoom(100)}
              data-testid="pdf-zoom-value"
            >
              {zoomPct}%
            </button>
            <IconButton
              label={t('editor.preview.zoomIn')}
              icon={Plus}
              size="sm"
              disabled={zoomPct >= ZOOM_MAX}
              onClick={() => setZoom(zoomPct + ZOOM_STEP)}
              data-testid="pdf-zoom-in"
            />
          </div>
        </div>
      </header>

      {!mainDoc ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            icon={FileText}
            title={t('editor.preview.noDocTitle')}
            description={t('editor.preview.noDocDesc')}
            className="max-w-sm"
          />
        </div>
      ) : (
        <div
          ref={scrollRef}
          className="pdf-scroll pdf-backdrop min-h-0 flex-1 overflow-auto"
          onScroll={handleScroll}
          tabIndex={0}
          aria-label={t('editor.preview.scrollAria')}
        >
          <div className="pdf-canvas">
            <div className="pdf-pages" style={{ width: PREVIEW_PAGE_WIDTH * scale, zoom: scale }}>
              <article
                ref={(element) => {
                  pageEls.current[1] = element;
                }}
                className="pdf-page"
                data-testid="pdf-page-1"
                aria-label={t('editor.preview.pageLabel', { page: 1 })}
              >
                <PreviewPaper model={model} page={1} />
                <footer className="pdf-page-footer">
                  <span>{t('editor.preview.footer')}</span>
                  <span className="pdf-page-number">1</span>
                </footer>
              </article>
              <article
                ref={(element) => {
                  pageEls.current[2] = element;
                }}
                className="pdf-page"
                data-testid="pdf-page-2"
                aria-label={t('editor.preview.pageLabel', { page: 2 })}
              >
                <PreviewPaper model={model} page={2} />
                <footer className="pdf-page-footer">
                  <span>{t('editor.preview.footer')}</span>
                  <span className="pdf-page-number">2</span>
                </footer>
              </article>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
