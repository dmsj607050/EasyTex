import { useCallback, useMemo, useState } from 'react';
import {
  CalendarClock,
  Check,
  Info,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SearchX,
  X,
} from 'lucide-react';
import type { CcfRank, Project, Submission, Venue, VenueKind } from '@/types';
import type { VenueMatch } from '@/services/venues';
import {
  defaultTrackForVenue,
  filterVenues,
  getVenueTrackOptions,
  localDayDiff,
} from '@/services/venues';
import { RESEARCH_FIELDS, fieldLabel } from '@/data/taxonomy';
import { Button, EmptyState, Modal } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { formatDeadline } from '@/lib/format';
import { CcfBadge, CountdownBadge, FieldChips } from './VenueBits';
import { venueDisplayName } from './venueUtils';

interface AddTargetModalProps {
  project: Project;
  venues: Venue[];
  submissions: Submission[];
  matches: Record<string, VenueMatch>;
  onClose: () => void;
  /** Returns true when the target was added (or false when it already exists). */
  onAdd: (venue: Venue, track: string) => boolean;
}

const CCF_OPTIONS: Array<CcfRank | 'all'> = ['all', 'A', 'B', 'C', 'N/A'];
const KINDS: Array<VenueKind | 'all'> = ['all', 'conference', 'journal'];

/** Modal for picking a not-yet-targeted venue and a track. Mounted only while open. */
export function AddTargetModal({ project, venues, submissions, matches, onClose, onAdd }: AddTargetModalProps) {
  const { t, locale } = useI18n();
  const handleClose = useCallback(() => onClose(), [onClose]);

  const [search, setSearch] = useState('');
  const [ccf, setCcf] = useState<CcfRank | 'all'>('all');
  const [field, setField] = useState<string | 'all'>('all');
  const [kind, setKind] = useState<VenueKind | 'all'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [track, setTrack] = useState('');

  const targetedIds = useMemo(
    () => new Set(submissions.filter((s) => s.projectId === project.id).map((s) => s.venueId)),
    [submissions, project.id],
  );
  const available = useMemo(() => venues.filter((v) => !targetedIds.has(v.id)), [venues, targetedIds]);
  const fieldsAvailable = useMemo(
    () => RESEARCH_FIELDS.filter((f) => available.some((v) => v.fields.includes(f.id))).map((f) => f.id),
    [available],
  );
  const filtered = useMemo(
    () => filterVenues(available, { kind, search, ccf, field, sort: 'match', project, matches, locale }),
    [available, kind, search, ccf, field, project, matches, locale],
  );
  const selectedVenue = useMemo(() => venues.find((v) => v.id === selectedId) ?? null, [venues, selectedId]);
  const trackOptions = useMemo(() => (selectedVenue ? getVenueTrackOptions(selectedVenue) : []), [selectedVenue]);
  const resolvedTrack = selectedVenue
    ? trackOptions.includes(track)
      ? track
      : defaultTrackForVenue(selectedVenue)
    : '';

  const dirty = search.trim() !== '' || ccf !== 'all' || field !== 'all' || kind !== 'all';
  const resetFilters = () => {
    setSearch('');
    setCcf('all');
    setField('all');
    setKind('all');
  };

  const selectVenue = (venue: Venue) => {
    setSelectedId(venue.id);
    setTrack(defaultTrackForVenue(venue));
  };

  const handleAdd = () => {
    if (!selectedVenue) return;
    if (onAdd(selectedVenue, resolvedTrack)) handleClose();
  };

  const allTargeted = available.length === 0;

  return (
    <Modal
      open
      onClose={handleClose}
      size="lg"
      icon={<Plus className="h-4 w-4" />}
      title={t('venue.add.title')}
      description={t('venue.add.subtitle', { project: project.name })}
      bodyClassName="px-5 py-4"
      footer={
        <div className="flex w-full flex-wrap items-end justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            {selectedVenue ? (
              <>
                <div className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-ink-2">
                  <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                  <span className="truncate">
                    {t('venue.add.selectedHint', { name: venueDisplayName(selectedVenue) })}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <label htmlFor="venue-add-track" className="text-[11px] font-medium text-muted">
                    {t('venue.add.track')}
                  </label>
                  <select
                    id="venue-add-track"
                    data-testid="venue-target-track"
                    aria-label={t('venue.add.trackAria')}
                    value={resolvedTrack}
                    onChange={(event) => setTrack(event.target.value)}
                    className="select-base h-7 text-[12px]"
                  >
                    {trackOptions.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                  <span className="text-[10.5px] text-faint">{t('venue.add.trackHint')}</span>
                </div>
              </>
            ) : (
              <p className="text-[11.5px] text-muted">{t('venue.add.chooseFirst')}</p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="sm" variant="secondary" data-testid="venue-target-add-cancel" onClick={handleClose}>
              {t('venue.add.cancel')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={Plus}
              data-testid="venue-target-add-confirm"
              disabled={!selectedVenue}
              onClick={handleAdd}
            >
              {t('venue.add.confirm')}
            </Button>
          </div>
        </div>
      }
    >
      <div data-testid="venue-target-add-modal" className="space-y-3">
        <div
          role="note"
          className="flex items-start gap-2 rounded-md border border-warn/25 bg-warn-soft px-3 py-2 text-[11.5px] leading-relaxed text-ink-2"
        >
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
          <p>{t('venue.add.demo')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative min-w-[170px] flex-1 basis-[200px]">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint"
              aria-hidden="true"
            />
            <input
              type="text"
              data-testid="venue-add-search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t('venue.add.searchPlaceholder')}
              aria-label={t('venue.add.searchAria')}
              autoComplete="off"
              spellCheck={false}
              className="input-base h-8 pl-8 pr-8"
            />
            {search ? (
              <button
                type="button"
                data-testid="venue-add-search-clear"
                aria-label={t('venue.search.clear')}
                title={t('venue.search.clear')}
                onClick={() => setSearch('')}
                className="absolute right-1.5 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <select
            data-testid="venue-add-kind"
            aria-label={t('venue.add.kindAria')}
            value={kind}
            onChange={(event) => setKind(event.target.value as VenueKind | 'all')}
            className="select-base h-8"
          >
            {KINDS.map((option) => (
              <option key={option} value={option}>
                {option === 'all'
                  ? t('venue.add.kindAll')
                  : option === 'conference'
                    ? t('venue.tab.conferences')
                    : t('venue.tab.journals')}
              </option>
            ))}
          </select>
          <select
            data-testid="venue-add-ccf"
            aria-label={t('venue.add.ccfAria')}
            value={ccf}
            onChange={(event) => setCcf(event.target.value as CcfRank | 'all')}
            className="select-base h-8"
          >
            {CCF_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {option === 'all' ? t('venue.filter.ccfAll') : `${t('venue.ccf')} ${option}`}
              </option>
            ))}
          </select>
          <select
            data-testid="venue-add-field"
            aria-label={t('venue.add.fieldAria')}
            value={field}
            onChange={(event) => setField(event.target.value)}
            className="select-base h-8 max-w-[180px]"
          >
            <option value="all">{t('venue.filter.fieldAll')}</option>
            {fieldsAvailable.map((id) => (
              <option key={id} value={id}>
                {fieldLabel(id, locale)}
              </option>
            ))}
          </select>
          {dirty ? (
            <Button size="sm" variant="ghost" icon={RotateCcw} onClick={resetFilters} className="h-8">
              {t('venue.add.emptyReset')}
            </Button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-muted">
          <span data-testid="venue-add-available" aria-live="polite">
            {t('venue.add.available', { count: filtered.length })}
          </span>
        </div>

        {allTargeted ? (
          <div data-testid="venue-target-add-empty">
            <EmptyState
              compact
              icon={Check}
              title={t('venue.add.emptyTitle')}
              description={t('venue.add.allTargeted')}
            />
          </div>
        ) : filtered.length === 0 ? (
          <div data-testid="venue-target-add-empty">
            <EmptyState
              compact
              icon={SearchX}
              title={t('venue.add.emptyTitle')}
              description={t('venue.add.emptyDesc')}
              action={
                <Button size="sm" variant="secondary" icon={RotateCcw} onClick={resetFilters}>
                  {t('venue.add.emptyReset')}
                </Button>
              }
            />
          </div>
        ) : (
          <div
            role="listbox"
            aria-label={t('venue.add.listAria')}
            data-testid="venue-target-add-list"
            className="thin-scroll max-h-[320px] space-y-1.5 overflow-y-auto pr-1"
          >
            {filtered.map((venue) => {
              const selected = selectedId === venue.id;
              const name = venueDisplayName(venue);
              const match = matches[venue.id];
              const daysLeft = localDayDiff(venue.submissionDeadline);
              return (
                <button
                  key={venue.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  aria-label={t('venue.add.optionAria', { name })}
                  data-testid={`venue-target-option-${venue.id}`}
                  onClick={() => selectVenue(venue)}
                  className={cn(
                    'flex w-full items-start gap-2.5 rounded-md border px-2.5 py-2 text-left transition-colors',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                    selected
                      ? 'border-accent-line bg-accent-soft'
                      : 'border-line bg-surface hover:border-line-strong hover:bg-surface-2/60',
                  )}
                >
                  <span
                    className={cn(
                      'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors',
                      selected ? 'border-accent bg-accent text-accent-ink' : 'border-line-strong text-transparent',
                    )}
                    aria-hidden="true"
                  >
                    <Check className="h-2.5 w-2.5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[12.5px] font-semibold text-ink">{name}</span>
                      <CcfBadge ccf={venue.ccf} />
                      <span className="text-[10.5px] text-faint">
                        {t(venue.kind === 'conference' ? 'venue.kind.conference' : 'venue.kind.journal')}
                      </span>
                    </span>
                    <span className="mt-0.5 block truncate text-[11.5px] text-muted">{venue.name}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted">
                      <FieldChips fields={venue.fields} locale={locale} max={2} />
                      {venue.kind === 'conference' ? (
                        <span className="inline-flex flex-wrap items-center gap-1.5">
                          <CalendarClock className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
                          <span>{t('venue.add.deadline', { date: formatDeadline(venue.submissionDeadline, locale) })}</span>
                          <CountdownBadge daysLeft={daysLeft} />
                        </span>
                      ) : (
                        <span className="inline-flex flex-wrap items-center gap-1.5">
                          <RefreshCw className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
                          <span>
                            {t('venue.add.rolling')} · {t('venue.add.firstDecision', { days: venue.firstDecisionDays ?? 0 })}
                          </span>
                        </span>
                      )}
                    </span>
                  </span>
                  {match ? (
                    <span className="shrink-0 text-[11px] font-medium tabular-nums text-accent" title={t('venue.match.hint', { reasons: match.reasons.join(' · ') })}>
                      {match.score}%
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
