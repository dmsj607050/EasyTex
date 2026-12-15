import { useMemo, useState } from 'react';
import { CalendarClock, CalendarDays, CalendarX, ChevronLeft, ChevronRight, Clock } from 'lucide-react';
import type { Venue } from '@/types';
import {
  buildCalendarEvents,
  getUpcomingDeadlines,
  localDayDiff,
  toDateKey,
  type CalendarDeadlineEvent,
} from '@/services/venues';
import { Badge, Button, IconButton } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { formatDeadline } from '@/lib/format';
import { CcfBadge, CountdownBadge, countdownText } from './VenueBits';
import {
  URGENCY_DOT,
  formatDayHeading,
  formatDayLabel,
  formatMonthShort,
  formatMonthTitle,
  parseDateKey,
  urgencyOf,
  venueDisplayName,
} from './venueUtils';

interface CalendarPanelProps {
  venues: Venue[];
  onOpenDetail: (venueId: string) => void;
}

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

function monthPrefix(year: number, month0: number): string {
  return `${year}-${String(month0 + 1).padStart(2, '0')}`;
}

/** Simulated deadline calendar: month grid, selected-day deadlines, upcoming and month lists. */
export function CalendarPanel({ venues, onOpenDetail }: CalendarPanelProps) {
  const { t, locale } = useI18n();
  const [view, setView] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [selectedKey, setSelectedKey] = useState(() => toDateKey(new Date()));

  const today = new Date();
  const todayKey = toDateKey(today);

  const events = useMemo(
    () => buildCalendarEvents(venues, view.year, view.month + 1),
    [venues, view.year, view.month],
  );
  const eventsByKey = useMemo(() => {
    const map = new Map<string, CalendarDeadlineEvent[]>();
    for (const event of events) {
      const list = map.get(event.dateKey);
      if (list) list.push(event);
      else map.set(event.dateKey, [event]);
    }
    return map;
  }, [events]);
  const upcoming = useMemo(() => getUpcomingDeadlines(venues, new Date(), 5), [venues]);

  const monthTitle = formatMonthTitle(view.year, view.month + 1, locale);
  const selectedDate = parseDateKey(selectedKey);
  const selectedEvents = eventsByKey.get(selectedKey) ?? [];
  const nextEvent = events.find((event) => (localDayDiff(event.date) ?? -1) >= 0) ?? events[0];

  const cells = useMemo(() => {
    const first = new Date(view.year, view.month, 1);
    const offset = (first.getDay() + 6) % 7;
    const daysInMonth = new Date(view.year, view.month + 1, 0).getDate();
    const total = Math.ceil((offset + daysInMonth) / 7) * 7;
    return Array.from({ length: total }, (_, index) => {
      const dayNumber = index - offset + 1;
      const date = new Date(view.year, view.month, dayNumber);
      const key = toDateKey(date);
      const inMonth = date.getMonth() === view.month;
      return {
        date,
        key,
        inMonth,
        events: inMonth ? eventsByKey.get(key) ?? [] : [],
      };
    });
  }, [view.year, view.month, eventsByKey]);

  const selectDay = (key: string) => {
    setSelectedKey(key);
    const date = parseDateKey(key);
    if (date.getFullYear() !== view.year || date.getMonth() !== view.month) {
      setView({ year: date.getFullYear(), month: date.getMonth() });
    }
  };

  const goMonth = (delta: number) => {
    const target = new Date(view.year, view.month + delta, 1);
    const year = target.getFullYear();
    const month = target.getMonth();
    setView({ year, month });
    const prefix = monthPrefix(year, month);
    if (!selectedKey.startsWith(prefix)) {
      const nextEvents = buildCalendarEvents(venues, year, month + 1);
      setSelectedKey(nextEvents[0]?.dateKey ?? `${prefix}-01`);
    }
  };

  const goToday = () => {
    const now = new Date();
    setView({ year: now.getFullYear(), month: now.getMonth() });
    setSelectedKey(toDateKey(now));
  };

  return (
    <div className="mt-3 grid grid-cols-1 gap-3 @min-[780px]:grid-cols-[minmax(0,1fr)_292px]">
      <div className="panel-card min-w-0 p-3.5" data-testid="venue-calendar">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[13.5px] font-semibold tracking-[-0.01em] text-ink">{t('venue.calendar.title')}</h2>
              <Badge variant="warn" size="xs">
                {t('venue.calendar.badge')}
              </Badge>
            </div>
            <p className="mt-0.5 text-[11px] leading-relaxed text-muted">{t('venue.calendar.subtitle')}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <IconButton
              label={t('venue.calendar.prev')}
              icon={ChevronLeft}
              size="sm"
              variant="outline"
              data-testid="venue-calendar-prev"
              onClick={() => goMonth(-1)}
            />
            <Button size="sm" variant="secondary" data-testid="venue-calendar-today" onClick={goToday}>
              {t('venue.calendar.today')}
            </Button>
            <IconButton
              label={t('venue.calendar.next')}
              icon={ChevronRight}
              size="sm"
              variant="outline"
              data-testid="venue-calendar-next"
              onClick={() => goMonth(1)}
            />
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{monthTitle}</h3>
            <Badge variant="accent" size="xs">
              {t('venue.calendar.monthEvents', { count: events.length })}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[10.5px] text-faint">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
              {t('venue.calendar.legendDeadline')}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-flex h-3 w-3 items-center justify-center rounded-full bg-accent" aria-hidden="true" />
              {t('venue.calendar.legendToday')}
            </span>
          </div>
        </div>

        <div className="mt-2.5" role="group" aria-label={t('venue.calendar.gridAria', { month: monthTitle })}>
          <div className="grid grid-cols-7 gap-1" aria-hidden="true">
            {WEEKDAYS.map((day) => (
              <div
                key={day}
                className="px-1 pb-0.5 text-center text-[10px] font-semibold uppercase tracking-[0.06em] text-faint"
              >
                {t(`venue.calendar.weekday.${day}`)}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {cells.map((cell) => {
              const isToday = cell.key === todayKey;
              const isSelected = cell.key === selectedKey;
              const count = cell.events.length;
              const label = t(count > 0 ? 'venue.calendar.dayAria' : 'venue.calendar.dayAriaEmpty', {
                date: formatDayLabel(cell.date, locale),
                count,
              });
              return (
                <button
                  key={cell.key}
                  type="button"
                  data-testid={`venue-calendar-day-${cell.key}`}
                  aria-label={label}
                  aria-pressed={isSelected}
                  aria-current={isToday ? 'date' : undefined}
                  onClick={() => selectDay(cell.key)}
                  className={cn(
                    'relative flex min-h-[58px] flex-col items-stretch gap-1 rounded-md border p-1.5 text-left transition-colors',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                    cell.inMonth
                      ? 'border-line bg-surface hover:border-line-strong hover:bg-surface-2/60'
                      : 'border-transparent bg-transparent hover:bg-surface-2/40',
                    isSelected && 'border-accent-line bg-accent-soft hover:border-accent-line hover:bg-accent-soft',
                  )}
                >
                  <span className="flex items-center justify-between gap-1">
                    <span
                      className={cn(
                        'inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11.5px] font-semibold tabular-nums',
                        isToday
                          ? 'bg-accent text-accent-ink'
                          : cell.inMonth
                            ? 'text-ink'
                            : 'text-faint',
                      )}
                    >
                      {cell.date.getDate()}
                    </span>
                    {count > 0 ? (
                      <span className="text-[10px] font-medium tabular-nums text-muted">{count}</span>
                    ) : null}
                  </span>
                  {count > 0 ? (
                    <span className="mt-auto flex flex-wrap items-center gap-1">
                      {cell.events.slice(0, 3).map((event) => (
                        <span
                          key={event.id}
                          className={cn(
                            'h-1.5 w-1.5 rounded-full',
                            URGENCY_DOT[urgencyOf(localDayDiff(event.date))],
                          )}
                          aria-hidden="true"
                        />
                      ))}
                      {count > 3 ? (
                        <span className="text-[9.5px] text-faint">{t('venue.calendar.moreEvents', { count: count - 3 })}</span>
                      ) : null}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-3 rounded-md border border-line bg-surface-2/30 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <CalendarDays className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
              <h3 className="truncate text-[12.5px] font-semibold text-ink">
                {t('venue.calendar.selectedTitle', { date: formatDayHeading(selectedDate, locale) })}
              </h3>
            </div>
            <Badge variant={selectedEvents.length ? 'accent' : 'neutral'} size="xs">
              {t('venue.calendar.countBadge', { count: selectedEvents.length })}
            </Badge>
          </div>

          {selectedEvents.length > 0 ? (
            <div className="mt-2 space-y-1.5" data-testid="venue-calendar-selected">
              {selectedEvents.map((event) => {
                const daysLeft = localDayDiff(event.date);
                const name = venueDisplayName(event.venue);
                return (
                  <button
                    key={event.id}
                    type="button"
                    data-testid={`venue-calendar-event-${event.venue.id}`}
                    aria-label={t('venue.calendar.eventAria', {
                      name,
                      date: formatDeadline(event.date, locale),
                      countdown: daysLeft === null ? '' : countdownText(daysLeft, t),
                    })}
                    onClick={() => onOpenDetail(event.venue.id)}
                    className="flex w-full items-center gap-2.5 rounded-md border border-line bg-surface px-2.5 py-2 text-left transition-colors hover:border-line-strong hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-accent-line/50 bg-accent-soft text-accent">
                      <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[12.5px] font-semibold text-ink">{name}</span>
                        <CcfBadge ccf={event.venue.ccf} />
                      </span>
                      <span className="mt-0.5 block truncate text-[11px] text-muted">{event.venue.name}</span>
                    </span>
                    <span className="hidden shrink-0 flex-col items-end gap-1 sm:flex">
                      <span className="text-[11px] tabular-nums text-ink-2">{formatDeadline(event.date, locale)}</span>
                      <CountdownBadge daysLeft={daysLeft} />
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1 sm:hidden">
                      <CountdownBadge daysLeft={daysLeft} />
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-faint" aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          ) : (
            <div
              data-testid="venue-calendar-selected-empty"
              className="mt-2 flex flex-col items-center justify-center gap-1 rounded-md border border-dashed border-line-strong px-3 py-4 text-center"
            >
              <CalendarX className="h-4 w-4 text-faint" aria-hidden="true" />
              <p className="text-[12px] text-muted">{t('venue.calendar.selectedEmpty')}</p>
              <p className="text-[11px] text-faint">{t('venue.calendar.selectedEmptyHint')}</p>
              {nextEvent ? (
                <div className="mt-1.5 flex flex-wrap items-center justify-center gap-1.5">
                  <span className="text-[11px] text-ink-2">
                    {t('venue.calendar.nextUp', {
                      name: venueDisplayName(nextEvent.venue),
                      date: formatDeadline(nextEvent.date, locale),
                    })}
                  </span>
                  <Button
                    size="xs"
                    variant="outline"
                    data-testid="venue-calendar-jump-next"
                    onClick={() => selectDay(nextEvent.dateKey)}
                  >
                    {t('venue.calendar.jump')}
                  </Button>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>

      <div className="min-w-0 space-y-3">
        <div className="panel-card p-3.5" data-testid="venue-calendar-upcoming">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <h3 className="text-[12.5px] font-semibold text-ink">{t('venue.calendar.upcomingTitle')}</h3>
            </div>
            <Badge variant="neutral" size="xs">
              {t('venue.calendar.upcomingBadge')}
            </Badge>
          </div>
          <p className="mt-0.5 text-[10.5px] text-faint">{t('venue.calendar.upcomingSubtitle')}</p>
          {upcoming.length === 0 ? (
            <p className="mt-2 text-[11.5px] leading-relaxed text-muted">{t('venue.calendar.upcomingEmpty')}</p>
          ) : (
            <div className="mt-2 space-y-1.5">
              {upcoming.map((item) => (
                <MiniEventRow
                  key={item.venue.id}
                  venue={item.venue}
                  date={item.deadline}
                  daysLeft={item.daysLeft}
                  testId={`venue-upcoming-${item.venue.id}`}
                  onOpenDetail={onOpenDetail}
                />
              ))}
            </div>
          )}
        </div>

        <div className="panel-card p-3.5" data-testid="venue-calendar-month-list">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <CalendarDays className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <h3 className="text-[12.5px] font-semibold text-ink">{t('venue.calendar.monthListTitle')}</h3>
            </div>
            <Badge variant={events.length ? 'accent' : 'neutral'} size="xs">
              {t('venue.calendar.countBadge', { count: events.length })}
            </Badge>
          </div>
          <p className="mt-0.5 text-[10.5px] text-faint">{t('venue.calendar.monthListSubtitle')}</p>
          {events.length === 0 ? (
            <p className="mt-2 text-[11.5px] leading-relaxed text-muted">{t('venue.calendar.monthListEmpty')}</p>
          ) : (
            <div className="mt-2 space-y-1.5">
              {events.map((event) => (
                <MiniEventRow
                  key={event.id}
                  venue={event.venue}
                  date={event.date}
                  daysLeft={localDayDiff(event.date)}
                  testId={`venue-calendar-month-event-${event.venue.id}`}
                  onOpenDetail={onOpenDetail}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function MiniEventRow({
  venue,
  date,
  daysLeft,
  testId,
  onOpenDetail,
}: {
  venue: Venue;
  date: string;
  daysLeft: number | null;
  testId: string;
  onOpenDetail: (venueId: string) => void;
}) {
  const { t, locale } = useI18n();
  const dateObj = new Date(date);
  const name = venueDisplayName(venue);
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={t('venue.calendar.eventAria', {
        name,
        date: formatDeadline(date, locale),
        countdown: daysLeft === null ? '' : countdownText(daysLeft, t),
      })}
      title={`${name} · ${t('venue.card.deadlineLabel')} ${formatDeadline(date, locale)}`}
      onClick={() => onOpenDetail(venue.id)}
      className="flex w-full items-center gap-2 rounded-md border border-line bg-surface px-2 py-1.5 text-left transition-colors hover:border-line-strong hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
    >
      <span className="flex h-8 w-8 shrink-0 flex-col items-center justify-center rounded-md border border-line bg-surface-2/70 leading-none">
        <span className="text-[8.5px] font-medium uppercase tracking-wide text-faint">
          {formatMonthShort(dateObj, locale)}
        </span>
        <span className="mt-0.5 text-[12px] font-semibold tabular-nums text-ink">{dateObj.getDate()}</span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12px] font-semibold text-ink">{name}</span>
        <span className="block truncate text-[10px] tabular-nums text-muted">{formatDeadline(date, locale)}</span>
      </span>
      <CountdownBadge daysLeft={daysLeft} />
      <ChevronRight className="h-3 w-3 shrink-0 text-faint" aria-hidden="true" />
    </button>
  );
}
