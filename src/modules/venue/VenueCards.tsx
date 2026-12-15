import { Building2, CalendarClock, Check, MapPin, Star, Bell, BellRing, RefreshCw } from 'lucide-react';
import type { Venue } from '@/types';
import type { VenueMatch } from '@/services/venues';
import { localDayDiff } from '@/services/venues';
import { Badge } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { formatDeadline } from '@/lib/format';
import { CARD_ICON_BTN, CcfBadge, CountdownBadge, FieldChips, MatchBadge } from './VenueBits';
import {
  localizeCasZone,
  localizeVenueText,
  openAccessKey,
  venueDisplayName,
} from './venueUtils';

export interface VenueCardProps {
  venue: Venue;
  match?: VenueMatch;
  targeted?: boolean;
  onOpen: (venue: Venue) => void;
  onToggleFavorite: (venue: Venue) => void;
  onToggleReminder?: (venue: Venue) => void;
}

const CARD_BASE =
  'group relative flex cursor-pointer flex-col gap-2.5 rounded-lg border border-line bg-surface p-3.5 text-left transition-colors ' +
  'hover:border-line-strong hover:bg-surface-2/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70';

function cardKeyDown(event: React.KeyboardEvent<HTMLElement>, open: () => void) {
  if (event.target !== event.currentTarget) return;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    open();
  }
}

function FavoriteButton({
  venue,
  onToggleFavorite,
}: {
  venue: Venue;
  onToggleFavorite: (venue: Venue) => void;
}) {
  const { t } = useI18n();
  const active = !!venue.favorite;
  const label = t(active ? 'venue.card.favRemove' : 'venue.card.favAdd', { name: venueDisplayName(venue) });
  return (
    <button
      type="button"
      data-testid={`venue-fav-${venue.id}`}
      aria-label={label}
      aria-pressed={active}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        onToggleFavorite(venue);
      }}
      className={cn(
        CARD_ICON_BTN,
        active && 'bg-warn-soft text-warn hover:bg-warn-soft hover:text-warn',
      )}
    >
      <Star className="h-3.5 w-3.5" fill={active ? 'currentColor' : 'none'} aria-hidden="true" />
    </button>
  );
}

function ReminderButton({
  venue,
  onToggleReminder,
}: {
  venue: Venue;
  onToggleReminder: (venue: Venue) => void;
}) {
  const { t } = useI18n();
  const active = !!venue.reminder;
  const days = venue.reminderDays ?? 7;
  const label = active
    ? t('venue.card.reminderOff', { name: venueDisplayName(venue) })
    : t('venue.card.reminderOn', { name: venueDisplayName(venue) });
  return (
    <button
      type="button"
      data-testid={`venue-reminder-${venue.id}`}
      aria-label={label}
      aria-pressed={active}
      title={active ? t('venue.card.reminderActiveHint', { days }) : label}
      onClick={(event) => {
        event.stopPropagation();
        onToggleReminder(venue);
      }}
      className={cn(
        CARD_ICON_BTN,
        active && 'bg-accent-soft text-accent hover:bg-accent-soft hover:text-accent',
      )}
    >
      {active ? (
        <BellRing className="h-3.5 w-3.5" aria-hidden="true" />
      ) : (
        <Bell className="h-3.5 w-3.5" aria-hidden="true" />
      )}
    </button>
  );
}

function CardHeader({
  venue,
  match,
  targeted,
  showReminder,
  onToggleFavorite,
  onToggleReminder,
}: {
  venue: Venue;
  match?: VenueMatch;
  targeted?: boolean;
  showReminder: boolean;
  onToggleFavorite: (venue: Venue) => void;
  onToggleReminder?: (venue: Venue) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[14.5px] font-semibold leading-none tracking-[-0.01em] text-ink">
            {venueDisplayName(venue)}
          </span>
          <CcfBadge ccf={venue.ccf} />
          {targeted ? (
            <Badge variant="ok" size="xs" className="gap-1">
              <Check className="h-2.5 w-2.5" aria-hidden="true" />
              {t('venue.card.targeted')}
            </Badge>
          ) : null}
        </div>
        <p className="mt-1.5 line-clamp-2 text-[12px] leading-snug text-ink-2">{venue.name}</p>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {match ? <MatchBadge score={match.score} reasons={match.reasons} className="mr-1" /> : null}
        <FavoriteButton venue={venue} onToggleFavorite={onToggleFavorite} />
        {showReminder && onToggleReminder ? (
          <ReminderButton venue={venue} onToggleReminder={onToggleReminder} />
        ) : null}
      </div>
    </div>
  );
}

export function ConferenceCard({
  venue,
  match,
  targeted,
  onOpen,
  onToggleFavorite,
  onToggleReminder,
}: VenueCardProps) {
  const { t, locale } = useI18n();
  const name = venueDisplayName(venue);
  const daysLeft = localDayDiff(venue.submissionDeadline);
  const open = () => onOpen(venue);
  return (
    <article
      role="button"
      tabIndex={0}
      aria-label={t('venue.card.openAria', { name })}
      data-testid={`venue-card-${venue.id}`}
      onClick={open}
      onKeyDown={(event) => cardKeyDown(event, open)}
      className={CARD_BASE}
    >
      <CardHeader
        venue={venue}
        match={match}
        targeted={targeted}
        showReminder
        onToggleFavorite={onToggleFavorite}
        onToggleReminder={onToggleReminder}
      />
      <FieldChips fields={venue.fields} locale={locale} max={3} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-muted">
        <span className="inline-flex min-w-0 items-center gap-1">
          <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="truncate">{localizeVenueText(venue.location, locale)}</span>
        </span>
      </div>
      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface-2/45 px-2.5 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <CalendarClock className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
          <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-faint">
            {t('venue.card.deadlineLabel')}
          </span>
          <span className="truncate text-[12px] font-medium text-ink">
            {venue.submissionDeadline ? formatDeadline(venue.submissionDeadline, locale) : t('venue.card.noDeadline')}
          </span>
        </div>
        <CountdownBadge daysLeft={daysLeft} />
      </div>
    </article>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-line bg-surface-2/45 px-2 py-1.5">
      <div className="truncate text-[10px] font-medium uppercase tracking-[0.04em] text-faint">{label}</div>
      <div className="mt-0.5 truncate text-[12.5px] font-semibold tabular-nums text-ink">{value}</div>
    </div>
  );
}

export function JournalCard({
  venue,
  match,
  targeted,
  onOpen,
  onToggleFavorite,
}: VenueCardProps) {
  const { t, locale } = useI18n();
  const name = venueDisplayName(venue);
  const open = () => onOpen(venue);
  const oa = openAccessKey(venue.openAccess);
  return (
    <article
      role="button"
      tabIndex={0}
      aria-label={t('venue.card.openAria', { name })}
      data-testid={`venue-card-${venue.id}`}
      onClick={open}
      onKeyDown={(event) => cardKeyDown(event, open)}
      className={CARD_BASE}
    >
      <CardHeader
        venue={venue}
        match={match}
        targeted={targeted}
        showReminder={false}
        onToggleFavorite={onToggleFavorite}
      />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted">
        <span className="inline-flex items-center gap-1">
          <Building2 className="h-3 w-3 shrink-0" aria-hidden="true" />
          {venue.publisher ?? '—'}
        </span>
        <span className="text-faint" aria-hidden="true">·</span>
        <span>{venue.quartile ?? '—'}</span>
        <span className="text-faint" aria-hidden="true">·</span>
        <span>{localizeCasZone(venue.casZone, locale)}</span>
        <span className="text-faint" aria-hidden="true">·</span>
        <span>{t(`venue.openAccessShort.${oa}`)}</span>
        <span className="text-faint" aria-hidden="true">·</span>
        <span className="inline-flex items-center gap-1">
          <RefreshCw className="h-2.5 w-2.5" aria-hidden="true" />
          {t('venue.card.rolling')}
        </span>
      </div>
      <FieldChips fields={venue.fields} locale={locale} max={3} />
      <div>
        <div className="mb-1.5 flex items-center gap-2">
          <span className="eyebrow">{t('venue.card.metricsTitle')}</span>
          <span className="h-px flex-1 bg-line" aria-hidden="true" />
        </div>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
          <Stat
            label={t('venue.card.if')}
            value={venue.impactFactor !== undefined ? venue.impactFactor.toFixed(1) : '—'}
          />
          <Stat
            label={t('venue.card.firstDecision')}
            value={venue.firstDecisionDays !== undefined ? t('venue.unit.daysValue', { days: venue.firstDecisionDays }) : '—'}
          />
          <Stat
            label={t('venue.card.reviewCycle')}
            value={venue.reviewCycleWeeks !== undefined ? t('venue.unit.weeksValue', { weeks: venue.reviewCycleWeeks }) : '—'}
          />
          <Stat
            label={t('venue.card.acceptance')}
            value={venue.acceptanceRate !== undefined ? `${venue.acceptanceRate}%` : '—'}
          />
        </div>
      </div>
    </article>
  );
}
