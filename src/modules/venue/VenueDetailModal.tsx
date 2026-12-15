import { useCallback } from 'react';
import {
  AlertTriangle,
  Bell,
  BellRing,
  BookOpen,
  ExternalLink,
  Globe,
  Info,
  Landmark,
  MapPin,
  Plus,
  Check,
  Sparkles,
  Star,
} from 'lucide-react';
import type { Project, Venue } from '@/types';
import type { VenueMatch } from '@/services/venues';
import { localDayDiff } from '@/services/venues';
import { VENUE_SOURCE_LABEL } from '@/data/venues';
import { Badge, Button, Modal } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { formatDateTime } from '@/lib/format';
import { CcfBadge, CountdownBadge, FieldChips, MockMiniTag } from './VenueBits';
import {
  formatDateOnly,
  localizeCasZone,
  localizeVenueText,
  matchTone,
  openAccessKey,
  venueDisplayName,
} from './venueUtils';

interface VenueDetailModalProps {
  venue: Venue | null;
  match?: VenueMatch;
  project?: Project;
  targeted: boolean;
  onClose: () => void;
  onToggleFavorite: (venue: Venue) => void;
  onToggleReminder: (venue: Venue) => void;
  onSetReminderLead: (venue: Venue, days: number) => void;
  onAddTarget: (venue: Venue) => void;
}

const LEAD_DAYS = [7, 3, 1] as const;

function SectionTitle({ children, aside }: { children: string; aside?: string }) {
  return (
    <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
      <h4 className="eyebrow">{children}</h4>
      {aside ? <span className="text-[10.5px] text-faint">{aside}</span> : null}
    </div>
  );
}

function InfoCell({
  label,
  value,
  icon: Icon,
}: {
  label: string;
  value: string;
  icon?: typeof MapPin;
}) {
  return (
    <div className="flex min-w-0 items-start gap-2 rounded-md border border-line bg-surface-2/40 px-3 py-2.5">
      {Icon ? <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" /> : null}
      <div className="min-w-0">
        <div className="text-[10.5px] font-medium uppercase tracking-[0.05em] text-faint">{label}</div>
        <div className="mt-0.5 break-words text-[12px] font-medium text-ink">{value}</div>
      </div>
    </div>
  );
}

function DateCell({
  label,
  value,
  accent = false,
  countdown,
}: {
  label: string;
  value: string;
  accent?: boolean;
  countdown?: React.ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div
      className={cn(
        'rounded-md border px-3 py-2.5',
        accent ? 'border-accent-line/60 bg-accent-softer' : 'border-line bg-surface-2/40',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10.5px] font-medium uppercase tracking-[0.05em] text-faint">{label}</span>
        {accent ? <MockMiniTag>{t('venue.badge.simulated')}</MockMiniTag> : null}
      </div>
      <div className="mt-0.5 text-[12px] font-medium tabular-nums text-ink">{value}</div>
      {countdown ? <div className="mt-1.5">{countdown}</div> : null}
    </div>
  );
}

function MetricCell({
  label,
  value,
  mock = false,
}: {
  label: string;
  value: string;
  mock?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="rounded-md border border-line bg-surface-2/40 px-3 py-2.5">
      <div className="flex items-center justify-between gap-1.5">
        <span className="text-[10.5px] font-medium uppercase tracking-[0.05em] text-faint">{label}</span>
        {mock ? <MockMiniTag>{t('venue.detail.metricMock')}</MockMiniTag> : null}
      </div>
      <div className="mt-0.5 break-words text-[12.5px] font-semibold tabular-nums text-ink">{value}</div>
    </div>
  );
}

/** Detail modal for a conference or journal, including demo data warnings and actions. */
export function VenueDetailModal({
  venue,
  match,
  project,
  targeted,
  onClose,
  onToggleFavorite,
  onToggleReminder,
  onSetReminderLead,
  onAddTarget,
}: VenueDetailModalProps) {
  const { t, locale } = useI18n();
  const handleClose = useCallback(() => onClose(), [onClose]);

  if (!venue) return null;

  const name = venueDisplayName(venue);
  const isConference = venue.kind === 'conference';
  const kindTitle = t(isConference ? 'venue.detail.modalTitleConference' : 'venue.detail.modalTitleJournal');
  const sourceLabel =
    venue.source === VENUE_SOURCE_LABEL
      ? t('venue.source.mock')
      : venue.source || t('venue.source.unknown');
  const description = locale === 'zh' ? venue.descriptionZh ?? venue.description : venue.description;
  const favorite = !!venue.favorite;
  const reminder = !!venue.reminder;
  const leadDays = venue.reminderDays ?? 7;
  const scoreTone =
    match && matchTone(match.score) === 'accent'
      ? 'text-accent'
      : match && matchTone(match.score) === 'teal'
        ? 'text-teal'
        : 'text-ink-2';
  return (
    <Modal
      open
      onClose={handleClose}
      size="xl"
      icon={isConference ? <Landmark className="h-4 w-4" /> : <BookOpen className="h-4 w-4" />}
      title={`${kindTitle} · ${name}`}
      bodyClassName="px-5 py-4"
      footer={
        <div className="flex w-full flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant={favorite ? 'subtle' : 'outline'}
                data-testid="venue-detail-fav"
                aria-pressed={favorite}
                onClick={() => onToggleFavorite(venue)}
                className={cn(
                  favorite && 'border-warn/30 bg-warn-soft text-warn hover:border-warn/45 hover:bg-warn-soft',
                )}
              >
                <Star className="h-3.5 w-3.5" fill={favorite ? 'currentColor' : 'none'} aria-hidden="true" />
                {t(favorite ? 'venue.detail.favActive' : 'venue.detail.fav')}
              </Button>

              {isConference ? (
                <>
                  <Button
                    size="sm"
                    variant={reminder ? 'subtle' : 'outline'}
                    data-testid="venue-detail-reminder"
                    aria-pressed={reminder}
                    onClick={() => onToggleReminder(venue)}
                  >
                    {reminder ? (
                      <BellRing className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Bell className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {t(reminder ? 'venue.detail.reminderOn' : 'venue.detail.reminderOff')}
                  </Button>
                  <div
                    role="group"
                    aria-label={t('venue.detail.reminderLead')}
                    className="inline-flex items-center gap-1"
                  >
                    <span className="text-[10.5px] text-muted">{t('venue.detail.reminderLead')}</span>
                    <div className="inline-flex items-center rounded-md border border-line bg-surface-2/70 p-0.5">
                      {LEAD_DAYS.map((days) => {
                        const active = reminder && leadDays === days;
                        return (
                          <button
                            key={days}
                            type="button"
                            data-testid={`venue-lead-${days}`}
                            aria-pressed={active}
                            onClick={() => onSetReminderLead(venue, days)}
                            className={cn(
                              'inline-flex h-6 items-center rounded-[5px] px-2 text-[11px] font-medium transition-colors',
                              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                              active
                                ? 'bg-surface text-accent shadow-sm ring-1 ring-line-strong'
                                : 'text-muted hover:bg-surface/60 hover:text-ink',
                            )}
                          >
                            {t(`venue.detail.lead.${days}`)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              ) : null}
            </div>

            <div className="flex items-center gap-1.5">
              <Button size="sm" variant="secondary" data-testid="venue-detail-close" onClick={handleClose}>
                {t('venue.detail.close')}
              </Button>
              <Button
                size="sm"
                variant={targeted ? 'secondary' : 'primary'}
                icon={targeted ? Check : Plus}
                data-testid="venue-detail-add-target"
                onClick={() => onAddTarget(venue)}
              >
                {t(targeted ? 'venue.detail.alreadyTargeted' : 'venue.detail.addTarget')}
              </Button>
            </div>
          </div>
          {isConference ? (
            <p className="text-[10.5px] leading-relaxed text-faint">{t('venue.detail.reminderHint')}</p>
          ) : null}
        </div>
      }
    >
      <div data-testid="venue-detail" className="space-y-3.5">
        <div data-testid="venue-detail-title" className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="text-[17px] font-semibold leading-tight tracking-[-0.02em] text-ink">{name}</h3>
            <CcfBadge ccf={venue.ccf} />
            <Badge variant="neutral" size="xs">
              {t(isConference ? 'venue.kind.conference' : 'venue.kind.journal')}
            </Badge>
            {targeted ? (
              <Badge variant="ok" size="xs" className="gap-1">
                <Check className="h-2.5 w-2.5" aria-hidden="true" />
                {t('venue.detail.targetedBadge')}
              </Badge>
            ) : null}
            <Badge variant="warn" size="xs">
              {t('venue.detail.simulatedEntry')}
            </Badge>
          </div>
          <p className="mt-1 text-[12.5px] leading-snug text-ink-2">{venue.name}</p>
        </div>

        <div
          data-testid="venue-detail-demo"
          role="note"
          className="flex items-start gap-2 rounded-md border border-warn/25 bg-warn-soft px-3 py-2.5 text-[11.5px] leading-relaxed text-ink-2"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
          <p>{t('venue.detail.demo')}</p>
        </div>

        <section>
          <SectionTitle>{t('venue.detail.overview')}</SectionTitle>
          <p className="text-[12.5px] leading-relaxed text-ink-2">{description}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="text-[10.5px] font-medium uppercase tracking-[0.05em] text-faint">
              {t('venue.detail.fields')}
            </span>
            <FieldChips fields={venue.fields} locale={locale} max={6} size="sm" />
          </div>
        </section>

        {match && project ? (
          <section className="rounded-md border border-line bg-surface-2/45 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <h4 className="text-[12px] font-semibold text-ink">{t('venue.detail.matchTitle')}</h4>
              </div>
              <div className="flex items-baseline gap-1">
                <span className={cn('text-[18px] font-semibold leading-none tabular-nums', scoreTone)}>
                  {match.score}%
                </span>
                <span className="text-[10px] font-medium uppercase tracking-[0.06em] text-faint">
                  {t('venue.match.label')}
                </span>
              </div>
            </div>
            <div className="mt-1 text-[11px] text-muted">
              {t('venue.detail.matchFor', { project: project.name })}
            </div>
            <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-surface-3" aria-hidden="true">
              <div className="h-full rounded-full bg-accent" style={{ width: `${match.score}%` }} />
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {match.reasons.map((reason) => (
                <span
                  key={reason}
                  className="inline-flex items-center rounded-sm border border-line bg-surface px-1.5 py-0.5 text-[11px] text-ink-2"
                >
                  {reason}
                </span>
              ))}
            </div>
            <p className="mt-2 text-[10.5px] leading-relaxed text-faint">{t('venue.detail.matchNote')}</p>
          </section>
        ) : null}

        {isConference ? (
          <>
            <div className="grid gap-2 sm:grid-cols-2">
              <InfoCell
                icon={MapPin}
                label={t('venue.detail.location')}
                value={localizeVenueText(venue.location, locale)}
              />
              <InfoCell
                icon={Globe}
                label={t('venue.detail.timezone')}
                value={localizeVenueText(venue.timezone, locale)}
              />
            </div>
            <section>
              <SectionTitle aside={t('venue.detail.localTimeNote')}>{t('venue.detail.keyDates')}</SectionTitle>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                <DateCell label={t('venue.detail.abstractDeadline')} value={formatDateTime(venue.abstractDeadline, locale)} />
                <DateCell
                  label={t('venue.detail.submissionDeadline')}
                  value={formatDateTime(venue.submissionDeadline, locale)}
                  accent
                  countdown={<CountdownBadge daysLeft={localDayDiff(venue.submissionDeadline)} />}
                />
                <DateCell label={t('venue.detail.notification')} value={formatDateTime(venue.notificationDate, locale)} />
                <DateCell label={t('venue.detail.cameraReady')} value={formatDateTime(venue.cameraReadyDate, locale)} />
                <DateCell label={t('venue.detail.conferenceDate')} value={formatDateOnly(venue.conferenceDate, locale)} />
              </div>
            </section>
          </>
        ) : (
          <>
            <div className="grid gap-2 sm:grid-cols-2">
              <InfoCell label={t('venue.detail.publisher')} value={venue.publisher ?? '—'} icon={BookOpen} />
              <InfoCell label={t('venue.detail.issn')} value={venue.issn ?? '—'} icon={Globe} />
            </div>
            <section>
              <SectionTitle>{t('venue.detail.metrics')}</SectionTitle>
              <div className="grid grid-cols-2 gap-2 lg:grid-cols-3">
                <MetricCell label={t('venue.detail.quartile')} value={venue.quartile ?? '—'} />
                <MetricCell label={t('venue.detail.cas')} value={localizeCasZone(venue.casZone, locale)} />
                <MetricCell
                  label={t('venue.detail.if')}
                  value={venue.impactFactor !== undefined ? venue.impactFactor.toFixed(1) : '—'}
                  mock
                />
                <MetricCell
                  label={t('venue.detail.firstDecision')}
                  value={venue.firstDecisionDays !== undefined ? t('venue.unit.daysValue', { days: venue.firstDecisionDays }) : '—'}
                  mock
                />
                <MetricCell
                  label={t('venue.detail.reviewCycle')}
                  value={venue.reviewCycleWeeks !== undefined ? t('venue.unit.weeksValue', { weeks: venue.reviewCycleWeeks }) : '—'}
                  mock
                />
                <MetricCell
                  label={t('venue.detail.acceptance')}
                  value={venue.acceptanceRate !== undefined ? `${venue.acceptanceRate}%` : '—'}
                  mock
                />
                <MetricCell
                  label={t('venue.detail.openAccess')}
                  value={t(`venue.openAccess.${openAccessKey(venue.openAccess)}`)}
                />
                <MetricCell
                  label={t('venue.detail.apc')}
                  value={localizeVenueText(venue.apc, locale)}
                  mock
                />
              </div>
              <p className="mt-2 flex items-start gap-1.5 rounded-md border border-line bg-surface-2/40 px-3 py-2 text-[11.5px] leading-relaxed text-muted">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                {t('venue.detail.rolling')}
              </p>
            </section>
          </>
        )}

        <section className="rounded-md border border-line bg-surface-2/40 px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-ink-2">
                <Globe className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                {t('venue.detail.website')}
              </div>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted">{t('venue.detail.websiteHint')}</p>
            </div>
            <a
              href={venue.website}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="venue-detail-website"
              aria-label={t('venue.detail.websiteAria', { name })}
              className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-[12px] font-medium text-accent transition-colors hover:border-accent-line hover:bg-accent-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <span className="max-w-[260px] truncate">
                {venue.website.replace(/^https?:\/\//, '').replace(/\/$/, '')}
              </span>
              <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
            </a>
          </div>
        </section>

        <div className="grid gap-2 rounded-md border border-line bg-surface-2/40 px-3 py-2.5 sm:grid-cols-2">
          <div>
            <div className="text-[10.5px] font-medium uppercase tracking-[0.05em] text-faint">
              {t('venue.detail.source')}
            </div>
            <div data-testid="venue-detail-source" className="mt-0.5 text-[11.5px] leading-relaxed text-ink-2">
              {sourceLabel}
            </div>
          </div>
          <div>
            <div className="text-[10.5px] font-medium uppercase tracking-[0.05em] text-faint">
              {t('venue.detail.lastUpdated')}
            </div>
            <div data-testid="venue-detail-last-updated" className="mt-0.5 text-[11.5px] tabular-nums text-ink-2">
              {formatDateTime(venue.lastUpdated, locale)}
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
