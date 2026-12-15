import type { ReactNode } from 'react';
import { Braces, Copy, ExternalLink, FileText, Info, KeyRound, ListTree } from 'lucide-react';
import type { LiteratureDocument } from '@shared/aiContracts';
import { Badge, Button } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { formatDate, formatDateTime } from '@/lib/format';
import type { Reference } from '@/types';
import { useCopyAction } from './hooks';
import { bibtexEntryType, doiHref, effectiveBibtex, safeExternalUrl } from './utils';

interface BibtexViewProps {
  reference: Reference;
  /** Whether an object URL for the imported PDF still exists in this session. */
  hasSessionPdf: boolean;
  /** V0.4: persisted project literature document linked to this reference. */
  persistedDoc?: LiteratureDocument | null;
}

function MetaItem({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={cn('min-w-0', wide && 'sm:col-span-2')}>
      <dt className="text-[10px] font-semibold uppercase tracking-[0.08em] text-faint">{label}</dt>
      <dd className="mt-0.5 break-words text-[12px] leading-relaxed text-ink-2">{children}</dd>
    </div>
  );
}

function HighlightedBibtex({ source }: { source: string }) {
  const lines = source.split('\n');
  return (
    <>
      {lines.map((line, index) => {
        const field = line.match(/^(\s*)([A-Za-z]+)(\s*=\s*)(\{.*\})(,?)$/);
        if (index === 0) {
          const entry = line.match(/^(@[A-Za-z]+)(\{.*)$/);
          return (
            <span key={index} className="text-accent">
              {entry ? (
                <>
                  <span className="font-semibold">{entry[1]}</span>
                  <span className="text-ink-2">{entry[2]}</span>
                </>
              ) : (
                line
              )}
              {'\n'}
            </span>
          );
        }
        if (field) {
          return (
            <span key={index}>
              {field[1]}
              <span className="text-teal">{field[2]}</span>
              {field[3]}
              <span className="text-ink">{field[4]}</span>
              {field[5]}
              {'\n'}
            </span>
          );
        }
        return (
          <span key={index}>
            {line}
            {'\n'}
          </span>
        );
      })}
    </>
  );
}

export function BibtexView({ reference, hasSessionPdf, persistedDoc }: BibtexViewProps) {
  const { t, locale } = useI18n();
  const copy = useCopyAction();
  const source = effectiveBibtex(reference);
  const isCustom = Boolean(reference.bibtex?.trim());
  const entryType = bibtexEntryType(reference);
  const doiUrl = doiHref(reference.doi);
  const url = safeExternalUrl(reference.url);
  const typeLabel = t(`literature.refType.${reference.type}`);
  const citedIn = reference.citedIn ?? [];
  const tagsLine = reference.tags.length ? reference.tags.join(', ') : '';

  return (
    <div className="mx-auto w-full max-w-[780px] space-y-3.5 px-3 py-3 lg:px-4 lg:py-4">
      {/* BibTeX code block */}
      <section className="overflow-hidden rounded-lg border border-line bg-panel/50">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-panel/60 px-3.5 py-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
              <Braces className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              {t('literature.bibtex.heading')}
            </h3>
            <Badge variant={isCustom ? 'violet' : 'neutral'} size="xs">
              {isCustom ? t('literature.bibtex.customTag') : t('literature.bibtex.autoTag')}
            </Badge>
            <span className="mono hidden truncate text-[10.5px] text-faint sm:inline">{reference.key}.bib</span>
          </div>
          <Button
            variant="secondary"
            size="sm"
            icon={Copy}
            data-testid="lit-copy-bibtex-tab"
            onClick={() =>
              copy(
                source + '\n',
                'literature.toast.copiedBibtex',
                t('literature.toast.copiedBibtexDesc', { key: reference.key }),
              )
            }
          >
            {t('literature.bibtex.copy')}
          </Button>
        </div>
        <pre
          data-testid="lit-bibtex"
          tabIndex={0}
          aria-label={t('literature.bibtex.codeAria')}
          className="mono max-h-[340px] overflow-auto whitespace-pre-wrap break-words bg-surface-2/60 p-4 text-[11.5px] leading-[1.75] text-ink-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70"
        >
          <code>
            <HighlightedBibtex source={source} />
          </code>
        </pre>
      </section>

      {/* Record metadata */}
      <section className="rounded-lg border border-line bg-panel/50 px-3.5 pb-3.5 pt-3">
        <h3 className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
          <ListTree className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
          {t('literature.bibtex.metaHeading')}
        </h3>
        <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
          <MetaItem label={t('literature.bibtex.meta.key')}>
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <span className="mono inline-flex items-center gap-1 rounded-sm border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink">
                <KeyRound className="h-3 w-3 text-faint" aria-hidden="true" />
                {reference.key}
              </span>
              <button
                type="button"
                data-testid="lit-bibtex-copy-key"
                aria-label={t('literature.reader.copyKeyAria', { key: reference.key })}
                title={t('literature.reader.copyKeyAria', { key: reference.key })}
                onClick={() => copy(reference.key, 'literature.toast.copiedKey', reference.key)}
                className="inline-flex h-5 w-5 items-center justify-center rounded-sm text-faint transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <Copy className="h-3 w-3" aria-hidden="true" />
              </button>
            </span>
          </MetaItem>

          <MetaItem label={t('literature.bibtex.meta.entryType')}>
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <span>{typeLabel}</span>
              <span className="mono rounded-sm border border-line bg-surface-2 px-1.5 py-0.5 text-[10.5px] text-muted">
                @{entryType}
              </span>
            </span>
          </MetaItem>

          <MetaItem label={t('literature.bibtex.meta.year')}>{reference.year}</MetaItem>

          <MetaItem label={t('literature.bibtex.meta.venue')}>
            {reference.venue.trim() ? (
              <span>
                {reference.venue}
                {reference.venueShort && reference.venueShort !== reference.venue ? (
                  <span className="ml-1.5 rounded-sm border border-line bg-surface-2 px-1.5 py-px text-[10px] text-muted">
                    {reference.venueShort}
                  </span>
                ) : null}
              </span>
            ) : (
              <span className="text-faint">{t('literature.bibtex.meta.none')}</span>
            )}
          </MetaItem>

          <MetaItem label={t('literature.bibtex.meta.doi')}>
            {doiUrl ? (
              <a
                href={doiUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="lit-bibtex-doi"
                className="mono inline-flex items-center gap-1 break-all text-[11px] text-accent hover:underline"
              >
                {reference.doi}
                <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
              </a>
            ) : (
              <span className="text-faint">{t('literature.bibtex.meta.none')}</span>
            )}
          </MetaItem>

          <MetaItem label={t('literature.bibtex.meta.url')}>
            {url ? (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="lit-bibtex-url"
                className="inline-flex items-center gap-1 break-all text-[12px] text-accent hover:underline"
              >
                {reference.url}
                <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
              </a>
            ) : (
              <span className="text-faint">{t('literature.bibtex.meta.none')}</span>
            )}
          </MetaItem>

          <MetaItem label={t('literature.bibtex.meta.citedIn')} wide>
            {citedIn.length > 0 ? (
              <span className="flex flex-wrap items-center gap-1">
                {citedIn.map((section) => (
                  <span
                    key={section}
                    className="inline-flex h-[21px] items-center rounded-sm border border-line bg-surface-2 px-1.5 text-[10.5px] text-ink-2"
                  >
                    {section}
                  </span>
                ))}
              </span>
            ) : (
              <span className="text-faint">{t('literature.bibtex.meta.citedInEmpty')}</span>
            )}
          </MetaItem>

          <MetaItem label={t('literature.bibtex.meta.addedAt')}>{formatDate(reference.addedAt, locale)}</MetaItem>
          <MetaItem label={t('literature.bibtex.meta.lastReadAt')}>
            {reference.lastReadAt ? formatDateTime(reference.lastReadAt, locale) : t('literature.bibtex.meta.none')}
          </MetaItem>

          {tagsLine ? (
            <MetaItem label={t('literature.paper.tags')} wide>
              <span className="flex flex-wrap items-center gap-1">
                {reference.tags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex h-[21px] items-center rounded-sm bg-surface-2 px-1.5 text-[10.5px] text-muted"
                  >
                    {tag}
                  </span>
                ))}
              </span>
            </MetaItem>
          ) : null}

          {reference.pdfName || persistedDoc ? (
            <MetaItem label={t('literature.bibtex.meta.pdf')} wide>
              <span className="flex flex-wrap items-center gap-2">
                <FileText className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
                <span className="break-all">{reference.pdfName || persistedDoc?.fileName || '—'}</span>
                {persistedDoc ? (
                  <Badge variant="ok" size="xs" dot data-testid="lit-bibtex-pdf-persisted">
                    {t('literature.bibtex.meta.pdfPersisted', { pages: persistedDoc.pageCount, chunks: persistedDoc.chunkCount })}
                  </Badge>
                ) : (
                  <Badge variant={hasSessionPdf ? 'ok' : 'neutral'} size="xs" dot>
                    {hasSessionPdf ? t('literature.bibtex.meta.pdfSession') : t('literature.bibtex.meta.pdfMissing')}
                  </Badge>
                )}
              </span>
            </MetaItem>
          ) : null}
        </dl>
      </section>

      <p className="flex items-start gap-2 px-0.5 text-[11px] leading-relaxed text-muted">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" aria-hidden="true" />
        {t('literature.bibtex.footnote')}
      </p>
    </div>
  );
}
