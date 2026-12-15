import { BookOpen, ExternalLink, Eye, FileText, KeyRound } from 'lucide-react';
import { Badge } from '@/components/ui';
import { useI18n } from '@/i18n';
import type { Reference } from '@/types';
import { useCopyAction } from './hooks';
import { doiHref, formatAuthorsFull, safeExternalUrl } from './utils';

interface ReadingViewProps {
  reference: Reference;
  /** Object URL created when a local PDF was imported during this session. */
  pdfUrl?: string;
}

export function ReadingView({ reference, pdfUrl }: ReadingViewProps) {
  if (pdfUrl) return <PdfPreview reference={reference} pdfUrl={pdfUrl} />;
  return <DemoPaperView reference={reference} />;
}

/* ----------------------------- Local PDF preview ----------------------------- */

function PdfPreview({ reference, pdfUrl }: { reference: Reference; pdfUrl: string }) {
  const { t } = useI18n();
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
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

/* ----------------------------- Demo paper surface ----------------------------- */

function DemoPaperView({ reference }: { reference: Reference }) {
  const { t } = useI18n();
  const copy = useCopyAction();
  const refreshFallback = Boolean(reference.pdfName);
  const typeLabel = t(`literature.refType.${reference.type}`);
  const authors = formatAuthorsFull(reference.authors, t('literature.reader.unknownAuthors'));
  const venue = reference.venue.trim() || t('literature.reader.unknownVenue');
  const doiUrl = doiHref(reference.doi);
  const url = safeExternalUrl(reference.url);
  const summary = reference.summary?.trim();
  const tags = reference.tags;

  return (
    <div className="mx-auto w-full max-w-[720px] px-3 py-3 lg:px-4 lg:py-4">
      <div
        data-testid="lit-demo-reader-badge"
        className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-warn/25 bg-warn-soft px-2.5 py-1.5"
      >
        <Badge variant="warn" size="xs" dot>
          {t('literature.reader.demoBadgeTag')}
        </Badge>
        <span className="text-[11.5px] font-medium text-ink">{t('literature.reader.demoBadge')}</span>
        <span className="text-[11px] leading-relaxed text-muted">
          ·{' '}
          {refreshFallback
            ? t('literature.reader.demoBadgeRefreshDesc', { name: reference.pdfName ?? '' })
            : t('literature.reader.demoBadgeDesc')}
        </span>
      </div>

      <article className="paper-surface overflow-hidden rounded-[3px] border border-paper-rule shadow-md">
        <header className="border-b border-paper-rule/80 px-5 pb-4 pt-5 sm:px-9 sm:pb-5 sm:pt-7">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-paper-muted">
            <span className="inline-flex items-center gap-2">
              <span>{typeLabel}</span>
              <span aria-hidden="true" className="text-paper-rule">
                /
              </span>
              <span>{reference.venueShort || '—'}</span>
              <span aria-hidden="true" className="text-paper-rule">
                /
              </span>
              <span>{reference.year}</span>
            </span>
            <span className="inline-flex items-center gap-1 rounded-sm border border-paper-rule px-1.5 py-0.5 text-[8.5px] tracking-[0.14em]">
              {t('literature.paper.demoMarker')}
            </span>
          </div>

          <h1 className="serif mt-3 text-[22px] font-semibold leading-[1.24] tracking-[-0.012em] text-paper-ink sm:text-[27px]">
            {reference.title}
          </h1>
          <p className="serif mt-3 text-[12.5px] leading-[1.65] text-paper-ink/85 sm:text-[13px]">{authors}</p>
          <p className="serif mt-1.5 text-[11.5px] italic leading-relaxed text-paper-muted">
            {venue} · {reference.year}
          </p>
        </header>

        <div className="px-5 py-5 sm:px-9 sm:py-6">
          <section aria-label={t('literature.paper.abstract')}>
            <h2 className="serif text-[10.5px] font-semibold uppercase tracking-[0.18em] text-paper-muted">
              {t('literature.paper.abstract')}
            </h2>
            {reference.abstract.trim() ? (
              <p className="serif mt-2.5 text-justify text-[13.5px] leading-[1.82] text-paper-ink sm:text-[14.5px]">
                {reference.abstract}
              </p>
            ) : (
              <p className="serif mt-2.5 text-[12.5px] italic text-paper-muted">{t('literature.paper.noAbstract')}</p>
            )}
          </section>

          {summary ? (
            <section className="mt-6 border-l-2 border-paper-accent/55 pl-3.5" aria-label={t('literature.paper.summary')}>
              <h2 className="serif text-[10.5px] font-semibold uppercase tracking-[0.18em] text-paper-muted">
                {t('literature.paper.summary')}
              </h2>
              <p className="serif mt-1.5 text-[13px] leading-[1.75] text-paper-ink/90">{summary}</p>
            </section>
          ) : null}

          <div className="mt-6 flex items-start gap-2.5 rounded-sm border border-dashed border-paper-rule bg-paper-rule/15 px-3.5 py-3">
            <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-paper-muted" aria-hidden="true" />
            <p className="serif text-[11.5px] leading-relaxed text-paper-muted">{t('literature.paper.noFullText')}</p>
          </div>
        </div>

        <footer className="border-t border-paper-rule/80 bg-paper-rule/15 px-5 py-4 sm:px-9">
          <h2 className="flex items-center gap-1.5 text-[9.5px] font-semibold uppercase tracking-[0.16em] text-paper-muted">
            <BookOpen className="h-3 w-3" aria-hidden="true" />
            {t('literature.paper.record')}
          </h2>
          <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-2.5 sm:grid-cols-2">
            <div className="flex min-w-0 items-baseline gap-2">
              <dt className="w-[68px] shrink-0 text-[9.5px] font-semibold uppercase tracking-[0.1em] text-paper-muted">
                {t('literature.paper.key')}
              </dt>
              <dd className="min-w-0">
                <button
                  type="button"
                  onClick={() => copy(reference.key, 'literature.toast.copiedKey', reference.key)}
                  aria-label={t('literature.reader.copyKeyAria', { key: reference.key })}
                  title={t('literature.reader.copyKeyAria', { key: reference.key })}
                  className="mono inline-flex max-w-full items-center gap-1 rounded-sm px-1 py-0.5 text-[11px] text-paper-ink transition-colors hover:bg-paper-rule/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-paper-accent/60"
                >
                  <KeyRound className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{reference.key}</span>
                </button>
              </dd>
            </div>

            <div className="flex min-w-0 items-baseline gap-2">
              <dt className="w-[68px] shrink-0 text-[9.5px] font-semibold uppercase tracking-[0.1em] text-paper-muted">
                {t('literature.paper.doi')}
              </dt>
              <dd className="min-w-0 break-all">
                {doiUrl ? (
                  <a
                    href={doiUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mono inline-flex items-center gap-1 text-[10.5px] text-paper-accent hover:underline"
                  >
                    {reference.doi}
                    <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                  </a>
                ) : url ? (
                  <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mono inline-flex items-center gap-1 text-[10.5px] text-paper-accent hover:underline"
                  >
                    {reference.url}
                    <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                  </a>
                ) : (
                  <span className="text-[11px] text-paper-muted">{t('literature.paper.noDoi')}</span>
                )}
              </dd>
            </div>

            <div className="flex min-w-0 items-baseline gap-2 sm:col-span-2">
              <dt className="w-[68px] shrink-0 text-[9.5px] font-semibold uppercase tracking-[0.1em] text-paper-muted">
                {t('literature.paper.tags')}
              </dt>
              <dd className="flex min-w-0 flex-wrap items-center gap-1">
                {tags.length > 0 ? (
                  tags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex h-[19px] items-center rounded-sm border border-paper-rule bg-paper-rule/20 px-1.5 text-[10px] leading-none text-paper-ink"
                    >
                      {tag}
                    </span>
                  ))
                ) : (
                  <span className="text-[11px] text-paper-muted">{t('literature.paper.noTags')}</span>
                )}
              </dd>
            </div>
          </dl>
        </footer>
      </article>

      <p className="mt-3 flex items-center justify-center gap-1.5 text-center text-[10.5px] text-faint">
        <Eye className="h-3 w-3" aria-hidden="true" />
        {t('literature.paper.footerNote')}
      </p>
    </div>
  );
}
