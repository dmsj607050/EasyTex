import { CalendarClock, Check, Eye, Plus, RefreshCw, Sparkles, Star } from 'lucide-react';
import type { Project, Submission, Venue, VenueKind } from '@/types';
import type { VenueMatch } from '@/services/venues';
import { localDayDiff } from '@/services/venues';
import { Badge, Button } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { formatDeadline } from '@/lib/format';
import { CARD_ICON_BTN, CountdownBadge } from './VenueBits';
import { matchTone, venueDisplayName } from './venueUtils';

interface RecommendedStripProps {
  project: Project;
  kind: VenueKind;
  matches: VenueMatch[];
  submissions: Submission[];
  onOpenDetail: (venue: Venue) => void;
  onAddTarget: (venue: Venue) => void;
  onToggleFavorite: (venue: Venue) => void;
}

/** Top-3 local demo recommendations for the active project and current venue kind. */
export function RecommendedStrip({
  project,
  kind,
  matches,
  submissions,
  onOpenDetail,
  onAddTarget,
  onToggleFavorite,
}: RecommendedStripProps) {
  const { t, locale } = useI18n();
  const targetedIds = new Set(submissions.filter((s) => s.projectId === project.id).map((s) => s.venueId));
  const kindLabel = t(kind === 'conference' ? 'venue.kind.conferencePlural' : 'venue.kind.journalPlural');

  return (
    <section
      data-testid="venue-recommended"
      aria-label={t('venue.rec.title', { project: project.name })}
      className="rounded-lg border border-line bg-panel/70 p-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
            <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-ink">
              {t('venue.rec.title', { project: project.name })}
            </h2>
            <Badge variant="accent" size="xs">
              {t('venue.rec.heuristic')}
            </Badge>
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-muted">{t('venue.rec.description')}</p>
        </div>
        <span className="shrink-0 rounded-sm border border-line bg-surface-2/60 px-1.5 py-0.5 text-[10.5px] text-muted">
          {t('venue.rec.kindTop', { kind: kindLabel })}
        </span>
      </div>

      {matches.length === 0 ? (
        <p className="mt-3 text-[12px] text-muted">{t('venue.rec.empty')}</p>
      ) : (
        <div className="mt-2.5 grid grid-cols-1 gap-2 @min-[720px]:grid-cols-3">
          {matches.slice(0, 3).map((match, index) => {
            const venue = match.venue;
            const name = venueDisplayName(venue);
            const targeted = targetedIds.has(venue.id);
            const daysLeft = localDayDiff(venue.submissionDeadline);
            const favorite = !!venue.favorite;
            const scoreTone =
              matchTone(match.score) === 'accent'
                ? 'text-accent'
                : matchTone(match.score) === 'teal'
                  ? 'text-teal'
                  : 'text-ink-2';
            return (
              <article
                key={venue.id}
                data-testid={`venue-rec-${venue.id}`}
                className="flex min-w-0 flex-col rounded-md border border-line bg-surface p-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      aria-label={t('venue.rec.rankAria', { rank: index + 1 })}
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-sm border border-line bg-surface-2 text-[10.5px] font-semibold tabular-nums text-muted"
                    >
                      {index + 1}
                    </span>
                    <span className="truncate text-[13px] font-semibold tracking-[-0.01em] text-ink">{name}</span>
                  </div>
                  <div className="flex shrink-0 items-baseline gap-1">
                    <span data-testid={`venue-rec-score-${venue.id}`} className={cn('text-[14px] font-semibold tabular-nums', scoreTone)}>
                      {match.score}%
                    </span>
                    <span className="text-[9.5px] font-medium uppercase tracking-[0.06em] text-faint">
                      {t('venue.match.label')}
                    </span>
                  </div>
                </div>
                <p className="mt-0.5 truncate text-[10.5px] text-muted">{venue.name}</p>

                <ul className="mt-1.5 space-y-0.5">
                  {match.reasons.slice(0, 2).map((reason) => (
                    <li key={reason} className="flex items-start gap-1.5 text-[11px] leading-snug text-ink-2">
                      <span className="mt-[5px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                      <span className="truncate" title={reason}>
                        {reason}
                      </span>
                    </li>
                  ))}
                </ul>

                <div className="mt-2 flex min-h-[22px] flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
                  {venue.kind === 'conference' ? (
                    <>
                      <CalendarClock className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
                      <span className="truncate">{formatDeadline(venue.submissionDeadline, locale)}</span>
                      <CountdownBadge daysLeft={daysLeft} />
                    </>
                  ) : (
                    <>
                      <RefreshCw className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
                      <span
                        className="truncate"
                        title={`${t('venue.card.rolling')} · ${t('venue.unit.daysValue', { days: venue.firstDecisionDays ?? 0 })} · ${t('venue.card.if')} ${venue.impactFactor ?? '—'}`}
                      >
                        {t('venue.card.rolling')} · {t('venue.unit.daysValue', { days: venue.firstDecisionDays ?? 0 })} ·{' '}
                        {t('venue.card.if')} {venue.impactFactor ?? '—'}
                      </span>
                    </>
                  )}
                </div>

                <div className="mt-2 flex items-center gap-1 border-t border-line pt-2">
                  <button
                    type="button"
                    data-testid={`venue-rec-fav-${venue.id}`}
                    aria-label={t(favorite ? 'venue.card.favRemove' : 'venue.card.favAdd', { name })}
                    aria-pressed={favorite}
                    title={t(favorite ? 'venue.card.favRemove' : 'venue.card.favAdd', { name })}
                    onClick={() => onToggleFavorite(venue)}
                    className={cn(CARD_ICON_BTN, favorite && 'bg-warn-soft text-warn hover:bg-warn-soft hover:text-warn')}
                  >
                    <Star className="h-3.5 w-3.5" fill={favorite ? 'currentColor' : 'none'} aria-hidden="true" />
                  </button>
                  <div className="ml-auto flex items-center gap-1">
                    <Button
                      size="xs"
                      variant="secondary"
                      icon={Eye}
                      data-testid={`venue-rec-detail-${venue.id}`}
                      onClick={() => onOpenDetail(venue)}
                    >
                      {t('venue.action.viewDetail')}
                    </Button>
                    <Button
                      size="xs"
                      variant={targeted ? 'subtle' : 'primary'}
                      icon={targeted ? Check : Plus}
                      data-testid={`venue-rec-add-${venue.id}`}
                      onClick={() => onAddTarget(venue)}
                    >
                      {targeted ? t('venue.rec.targeted') : t('venue.action.addTarget')}
                    </Button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
