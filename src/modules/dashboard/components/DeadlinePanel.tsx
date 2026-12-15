import { ArrowRight, CalendarClock, ChevronRight, Info } from 'lucide-react';
import { Badge, EmptyState } from '@/components/ui';
import { fieldLabel } from '@/data/taxonomy';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { daysUntil, formatDate } from '@/lib/format';
import { navigateTo } from '@/lib/navigation';
import type { CcfRank, Project, Venue } from '@/types';
import { ActionLink, DashboardPanel, PanelFooter, PanelHeader } from './Panel';
import { deadlineDateTime, resolveTargetVenue, upcomingVenues } from '../helpers';

const CCF_VARIANT: Record<CcfRank, 'accent' | 'info' | 'neutral'> = {
  A: 'accent',
  B: 'info',
  C: 'neutral',
  'N/A': 'neutral',
};

interface DeadlinePanelProps {
  project: Project;
  venues: Venue[];
}

function monthDay(iso: string, locale: 'zh' | 'en'): { month: string; day: string } {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return { month: '—', day: '—' };
  return {
    month: formatDate(iso, locale, { month: 'short' }),
    day: String(date.getDate()),
  };
}

export function DeadlinePanel({ project, venues }: DeadlinePanelProps) {
  const { t, locale } = useI18n();
  const nearest = upcomingVenues(venues, 4);
  // Keep the active project's target venue visible even when it is not in the nearest four.
  const targetVenue = resolveTargetVenue(project, venues);
  let list = nearest;
  if (
    targetVenue?.submissionDeadline &&
    !nearest.some((venue) => venue.id === targetVenue.id)
  ) {
    list = [...nearest.slice(0, 3), targetVenue].sort((a, b) =>
      (a.submissionDeadline ?? '').localeCompare(b.submissionDeadline ?? ''),
    );
  }

  const isTarget = (venue: Venue): boolean => {
    if (project.targetVenueId) return project.targetVenueId === venue.id;
    const name = (project.targetVenue ?? '').trim();
    return Boolean(name) && (name === venue.shortName || name.startsWith(venue.shortName + ' '));
  };

  return (
    <DashboardPanel data-testid="dashboard-deadlines">
      <PanelHeader
        icon={CalendarClock}
        tone="warn"
        title={t('dashboard.deadlines.title')}
        meta={t('dashboard.deadlines.meta', { count: list.length })}
        demo={t('dashboard.deadlines.demo')}
        demoTooltip={t('dashboard.demo.tooltip')}
      />

      {list.length === 0 ? (
        <EmptyState
          compact
          icon={CalendarClock}
          title={t('dashboard.deadlines.empty')}
          description={t('dashboard.deadlines.emptyHint')}
          className="mx-4 my-4"
          action={
            <ActionLink iconRight={ArrowRight} accent onClick={() => navigateTo('venue')}>
              {t('dashboard.deadlines.footer')}
            </ActionLink>
          }
        />
      ) : (
        <ul className="flex flex-1 flex-col justify-center divide-y divide-line-soft">
          {list.map((venue) => {
            const iso = venue.submissionDeadline as string;
            const days = daysUntil(iso);
            const { month, day } = monthDay(iso, locale);
            const target = isTarget(venue);
            const name = venue.shortName + (venue.year ? ' ' + venue.year : '');
            const field = venue.fields[0] ? fieldLabel(venue.fields[0], locale) : '';
            const closed = days !== null && days < 0;
            return (
              <li key={venue.id}>
                <button
                  type="button"
                  onClick={() => navigateTo('venue')}
                  data-testid={'dashboard-deadline-' + venue.id}
                  aria-label={t('dashboard.deadlines.openAria', { venue: name })}
                  className={cn(
                    'group flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors',
                    'hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70',
                    closed && 'opacity-70',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'flex w-10 shrink-0 flex-col items-center justify-center rounded-md border py-1.5 leading-none',
                      target
                        ? 'border-accent-line/60 bg-accent-soft'
                        : 'border-line bg-surface-2',
                    )}
                  >
                    <span className="text-[9px] font-medium uppercase tracking-[0.05em] text-faint">
                      {month}
                    </span>
                    <span className="mt-1 text-[15px] font-semibold tabular-nums text-ink">{day}</span>
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                      <span className="text-[12.5px] font-semibold leading-tight text-ink transition-colors group-hover:text-accent">
                        {name}
                      </span>
                      <Badge variant={CCF_VARIANT[venue.ccf]} size="xs">
                        {t('dashboard.deadlines.ccf', { rank: venue.ccf })}
                      </Badge>
                      {target ? (
                        <Badge variant="info" size="xs" dot>
                          {t('dashboard.deadlines.target')}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="mt-0.5 truncate text-[11px] leading-snug text-muted" title={venue.name}>
                      {venue.name}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] leading-snug text-faint">
                      {field ? (
                        <>
                          <span>{field}</span>
                          <span aria-hidden="true">·</span>
                        </>
                      ) : null}
                      <span className="tabular-nums">
                        {t('dashboard.deadlines.mock')} {deadlineDateTime(iso, locale)}
                      </span>
                    </div>
                  </div>

                  <span className="flex w-[52px] shrink-0 flex-col items-end justify-center self-center text-right">
                    {days === null ? null : closed ? (
                      <span className="text-[10px] font-medium text-faint">
                        {t('dashboard.deadlines.closedDays', { days: Math.abs(days) })}
                      </span>
                    ) : days === 0 ? (
                      <span className="text-[11px] font-semibold text-warn">
                        {t('dashboard.deadlines.today')}
                      </span>
                    ) : (
                      <>
                        <span
                          className={cn(
                            'text-[17px] font-semibold leading-none tabular-nums tracking-[-0.02em]',
                            days <= 7 ? 'text-danger' : days <= 30 ? 'text-warn' : 'text-ink-2',
                          )}
                        >
                          {days}
                        </span>
                        <span className="mt-1 whitespace-nowrap text-[9px] leading-none text-faint">
                          {t('dashboard.deadlines.daysUnit')}
                        </span>
                      </>
                    )}
                  </span>
                  <ChevronRight
                    className="h-3.5 w-3.5 shrink-0 text-faint opacity-0 transition-opacity group-hover:opacity-100"
                    aria-hidden="true"
                  />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <PanelFooter className="items-start">
        <span className="inline-flex max-w-[290px] items-start gap-1.5">
          <Info className="mt-[1px] h-3 w-3 shrink-0" aria-hidden="true" />
          <span>{t('dashboard.deadlines.note')}</span>
        </span>
        <ActionLink
          iconRight={ArrowRight}
          accent
          onClick={() => navigateTo('venue')}
          data-testid="dashboard-deadline-calendar"
        >
          {t('dashboard.deadlines.footer')}
        </ActionLink>
      </PanelFooter>
    </DashboardPanel>
  );
}
