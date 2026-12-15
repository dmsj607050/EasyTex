import { BookMarked, Check, FileCode2, FlaskConical, Quote, ShieldAlert, SquarePen, StickyNote, Table2, TriangleAlert } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { AiCitation } from '@/types';
import { useI18n } from '@/i18n';
import { Badge } from '@/components/ui';
import { cn } from '@/lib/cn';
import { citationIsRich, citationIsUnverified } from './aiHelpers';

export function citationIcon(citation: AiCitation): LucideIcon {
  switch (citation.kind) {
    case 'file':
      return FileCode2;
    case 'paragraph':
      return Quote;
    case 'reference':
      return BookMarked;
    case 'table':
      return Table2;
    case 'figure':
      return SquarePen;
    case 'experiment':
      return FlaskConical;
    case 'literature':
      return BookMarked;
    case 'term':
      return StickyNote;
    default:
      return Quote;
  }
}

export interface AiCitationListProps {
  citations: AiCitation[];
  rich: boolean;
  onOpen: (citation: AiCitation) => void;
  /** Optional test prefix so demo/composer lists keep their own selectors. */
  testIdPrefix?: string;
}

/**
 * Citation renderer.
 * - Demo/legacy mode (rich=false) keeps the exact V0.1 chips.
 * - Real/test turns render verified vs unverified citations distinctly, with
 *   literature title + page + snippet and a warning badge for unverified claims.
 */
export function AiCitationList({ citations, rich, onOpen, testIdPrefix = 'ai-citation' }: AiCitationListProps) {
  const { t } = useI18n();
  if (!citations || citations.length === 0) return null;

  if (!rich) {
    return (
      <div className="mt-2.5 border-t border-line/70 pt-2" data-testid="ai-citations">
        <div className="mb-1 text-[9.5px] font-semibold uppercase tracking-[0.08em] text-faint">{t('ai.citations')}</div>
        <div className="flex flex-wrap gap-1">
          {citations.map((c) => {
            const Icon = citationIcon(c);
            return (
              <button
                key={c.kind + c.id}
                type="button"
                title={c.detail ?? c.label}
                onClick={() => onOpen(c)}
                className="inline-flex max-w-full items-center gap-1 rounded-sm border border-line bg-panel px-1.5 py-0.5 text-left text-[10px] text-ink-2 transition-colors hover:border-accent-line hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <Icon className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{c.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  const unverified = citations.filter((c) => citationIsUnverified(c)).length;
  const verified = citations.length - unverified;
  const literature = citations.filter((c) => c.kind === 'literature');
  const others = citations.filter((c) => c.kind !== 'literature');

  return (
    <div className="mt-2.5 border-t border-line/70 pt-2" data-testid="ai-citations">
      <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
        <span className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-faint">{t('ai.citations')}</span>
        {verified > 0 ? (
          <Badge variant="ok" size="xs">
            {t('ai.citation.verifiedCount', { count: verified })}
          </Badge>
        ) : null}
        {unverified > 0 ? (
          <Badge variant="warn" size="xs" dot>
            {t('ai.citation.unverifiedCount', { count: unverified })}
          </Badge>
        ) : null}
      </div>

      {unverified > 0 ? (
        <div className="mb-1.5 flex items-start gap-1.5 rounded-md border border-warn/25 bg-warn-soft/60 px-2 py-1.5 text-[10px] leading-snug text-ink-2">
          <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0 text-warn" aria-hidden="true" />
          {t('ai.citation.unverifiedNote')}
        </div>
      ) : null}

      <div className="space-y-1.5">
        {literature.map((c) => {
          const isUnverified = citationIsUnverified(c);
          const Icon = citationIcon(c);
          return (
            <button
              key={c.kind + c.id}
              type="button"
              data-testid={testIdPrefix}
              data-kind={c.kind}
              data-verified={isUnverified ? 'false' : 'true'}
              data-literature-id={c.literatureId ?? ''}
              data-page={c.page ?? ''}
              onClick={() => onOpen(c)}
              title={t('ai.citation.openLiterature')}
              className={cn(
                'block w-full rounded-md border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                isUnverified
                  ? 'border-warn/40 bg-warn-soft/40 hover:border-warn'
                  : 'border-line bg-panel/70 hover:border-accent-line hover:bg-accent-soft/40',
              )}
            >
              <span className="flex flex-wrap items-center gap-1.5">
                <Icon className={cn('h-3 w-3 shrink-0', isUnverified ? 'text-warn' : 'text-accent')} aria-hidden="true" />
                <span className="min-w-0 flex-1 text-[11.5px] font-medium leading-snug text-ink">
                  {c.literatureTitle || c.label}
                </span>
                {c.page !== undefined ? (
                  <span className="mono shrink-0 rounded-sm border border-line bg-surface px-1 py-[1px] text-[9.5px] text-ink-2">
                    p.{c.page}
                  </span>
                ) : null}
                {isUnverified ? (
                  <Badge variant="warn" size="xs" dot>
                    {t('ai.citation.unverified')}
                  </Badge>
                ) : (
                  <Badge variant="ok" size="xs">
                    <Check className="h-2.5 w-2.5" aria-hidden="true" />
                    {t('ai.citation.verified')}
                  </Badge>
                )}
              </span>
              {c.snippet ? (
                <span className="mt-1 block border-l-2 border-line-strong pl-2 text-[10.5px] leading-snug text-muted">
                  <span className="line-clamp-3">“{c.snippet}”</span>
                </span>
              ) : null}
              {isUnverified ? (
                <span className="mt-1 flex items-start gap-1 text-[10px] leading-snug text-warn">
                  <ShieldAlert className="mt-0.5 h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                  {c.note || t('ai.citation.unverifiedFallback')}
                </span>
              ) : c.note ? (
                <span className="mt-0.5 block text-[10px] leading-snug text-faint">{c.note}</span>
              ) : null}
            </button>
          );
        })}

        {others.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {others.map((c) => {
              const Icon = citationIcon(c);
              const isUnverified = citationIsUnverified(c);
              return (
                <button
                  key={c.kind + c.id}
                  type="button"
                  data-testid={testIdPrefix}
                  data-kind={c.kind}
                  data-verified={isUnverified ? 'false' : 'true'}
                  onClick={() => onOpen(c)}
                  title={c.detail ?? c.note ?? c.label}
                  className={cn(
                    'inline-flex max-w-full items-center gap-1 rounded-sm border px-1.5 py-0.5 text-left text-[10px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                    isUnverified
                      ? 'border-warn/40 bg-warn-soft/40 text-ink-2 hover:border-warn'
                      : 'border-line bg-panel text-ink-2 hover:border-accent-line hover:text-accent',
                  )}
                >
                  <Icon className={cn('h-2.5 w-2.5 shrink-0', isUnverified ? 'text-warn' : 'text-muted')} aria-hidden="true" />
                  <span className="max-w-[190px] truncate">{c.label}</span>
                  {c.page !== undefined ? <span className="mono text-[9px] text-faint">p.{c.page}</span> : null}
                  {isUnverified ? (
                    <span className="rounded-sm border border-warn/40 bg-warn-soft px-1 text-[9px] font-medium text-warn">
                      {t('ai.citation.unverified')}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      {others.some((c) => citationIsUnverified(c)) ? (
        <div className="mt-1 text-[9.5px] leading-snug text-faint">{t('ai.citation.unverifiedFallback')}</div>
      ) : null}
    </div>
  );
}

/** Whether a message's citations should use the rich verified/unverified renderer. */
export function messageUsesRichCitations(citations: AiCitation[] | undefined, streamingModel: boolean): boolean {
  if (!citations || citations.length === 0) return false;
  return streamingModel || citations.some((citation) => citationIsRich(citation));
}
