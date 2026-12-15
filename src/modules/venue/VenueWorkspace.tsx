import { useCallback, useMemo, useState } from 'react';
import type { KeyboardEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  CalendarDays,
  Database,
  FolderKanban,
  Landmark,
  Plus,
  RotateCcw,
  SearchX,
  Star,
  Target,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { CcfRank, Project, Venue } from '@/types';
import {
  buildTargetSubmission,
  computeVenueMatches,
  filterVenues,
  getVenueMetadata,
  matchesToMap,
  type VenueMatch,
  type VenueSort,
} from '@/services/venues';
import { RESEARCH_FIELDS } from '@/data/taxonomy';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { useToastStore } from '@/store/useToastStore';
import { useI18n } from '@/i18n';
import { navigateTo } from '@/lib/navigation';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import { Badge, Button, EmptyState, PageHeader } from '@/components/ui';
import { RecommendedStrip } from './RecommendedStrip';
import { VenueFilterBar } from './VenueFilterBar';
import { ConferenceCard, JournalCard } from './VenueCards';
import { VenueDetailModal } from './VenueDetailModal';
import { CalendarPanel } from './CalendarPanel';
import { TargetsPanel } from './TargetsPanel';
import { AddTargetModal } from './AddTargetModal';
import { venueDisplayName } from './venueUtils';

type VenueTab = 'conferences' | 'journals' | 'calendar' | 'targets';

const TABS: Array<{ id: VenueTab; icon: LucideIcon }> = [
  { id: 'conferences', icon: Landmark },
  { id: 'journals', icon: BookOpen },
  { id: 'calendar', icon: CalendarDays },
  { id: 'targets', icon: Target },
];

export default function VenueWorkspace() {
  const { t, locale } = useI18n();
  const push = useToastStore((s) => s.push);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const projects = useProjectStore((s) => s.projects);
  const venues = useProjectStore((s) => s.venues);
  const allSubmissions = useProjectStore((s) => s.submissions);
  const meta = useMemo(() => getVenueMetadata(), []);

  const project = useMemo<Project | undefined>(
    () => projects.find((p) => p.id === activeProjectId) ?? projects[0],
    [projects, activeProjectId],
  );
  const projectSubmissions = useMemo(
    () => (project ? allSubmissions.filter((s) => s.projectId === project.id) : []),
    [allSubmissions, project],
  );

  const [tab, setTab] = useState<VenueTab>('conferences');
  const [search, setSearch] = useState('');
  const [ccf, setCcf] = useState<CcfRank | 'all'>('all');
  const [field, setField] = useState<string | 'all'>('all');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [sort, setSort] = useState<VenueSort>('match');
  const [detailVenueId, setDetailVenueId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  const matches = useMemo<VenueMatch[]>(
    () => (project ? computeVenueMatches(project, venues, locale) : []),
    [project, venues, locale],
  );
  const matchesMap = useMemo(() => matchesToMap(matches), [matches]);
  const targetedVenueIds = useMemo(
    () => new Set(projectSubmissions.map((s) => s.venueId)),
    [projectSubmissions],
  );
  const fieldsPresent = useMemo(
    () => RESEARCH_FIELDS.filter((f) => venues.some((v) => v.fields.includes(f.id))).map((f) => f.id),
    [venues],
  );
  const conferenceCount = useMemo(() => venues.filter((v) => v.kind === 'conference').length, [venues]);
  const journalCount = useMemo(() => venues.filter((v) => v.kind === 'journal').length, [venues]);

  const listKind = tab === 'journals' ? 'journal' : 'conference';
  const kindVenues = useMemo(() => venues.filter((v) => v.kind === listKind), [venues, listKind]);
  const filtered = useMemo(
    () =>
      filterVenues(kindVenues, {
        search,
        ccf,
        field,
        favoritesOnly,
        sort,
        project,
        locale,
        matches: matchesMap,
      }),
    [kindVenues, search, ccf, field, favoritesOnly, sort, project, locale, matchesMap],
  );
  const recommended = useMemo(
    () => matches.filter((m) => m.venue.kind === listKind).slice(0, 3),
    [matches, listKind],
  );
  const kindFavCount = useMemo(() => kindVenues.filter((v) => v.favorite).length, [kindVenues]);
  const kindHasFavorite = kindFavCount > 0;
  const dirty = search.trim() !== '' || ccf !== 'all' || field !== 'all' || favoritesOnly || sort !== 'match';

  const detailVenue = useMemo(
    () => (detailVenueId ? venues.find((v) => v.id === detailVenueId) ?? null : null),
    [detailVenueId, venues],
  );
  const detailMatch = detailVenue ? matchesMap[detailVenue.id] : undefined;
  const detailTargeted = detailVenue ? targetedVenueIds.has(detailVenue.id) : false;

  const resetFilters = () => {
    setSearch('');
    setCcf('all');
    setField('all');
    setFavoritesOnly(false);
    setSort('match');
  };

  const openVenue = useCallback((venue: Venue) => setDetailVenueId(venue.id), []);
  const openVenueById = useCallback(
    (venueId: string) => {
      const exists = useProjectStore.getState().venues.some((v) => v.id === venueId);
      if (exists) {
        setDetailVenueId(venueId);
        return;
      }
      push({
        kind: 'warning',
        title: t('venue.toast.venueMissing.title'),
        description: t('venue.toast.venueMissing.desc'),
      });
    },
    [push, t],
  );
  const closeDetail = useCallback(() => setDetailVenueId(null), []);
  const closeAdd = useCallback(() => setAddOpen(false), []);

  const toggleFavorite = useCallback(
    (venue: Venue) => {
      const state = useProjectStore.getState();
      const live = state.venues.find((v) => v.id === venue.id) ?? venue;
      const next = !live.favorite;
      state.toggleVenueFavorite(live.id);
      push({
        kind: 'success',
        title: t(next ? 'venue.toast.favOn.title' : 'venue.toast.favOff.title', { name: venueDisplayName(live) }),
        description: t(next ? 'venue.toast.favOn.desc' : 'venue.toast.favOff.desc'),
      });
    },
    [push, t],
  );

  const toggleReminder = useCallback(
    (venue: Venue) => {
      const state = useProjectStore.getState();
      const live = state.venues.find((v) => v.id === venue.id) ?? venue;
      if (live.reminder) {
        state.updateVenue(live.id, { reminder: false });
        push({
          kind: 'info',
          title: t('venue.toast.reminderOff.title'),
          description: t('venue.toast.reminderOff.desc'),
        });
      } else {
        const days = live.reminderDays ?? 7;
        state.updateVenue(live.id, { reminder: true, reminderDays: days });
        push({
          kind: 'info',
          title: t('venue.toast.reminderOn.title', { days }),
          description: t('venue.toast.reminderOn.desc'),
        });
      }
    },
    [push, t],
  );

  const setReminderLead = useCallback(
    (venue: Venue, days: number) => {
      const state = useProjectStore.getState();
      const live = state.venues.find((v) => v.id === venue.id) ?? venue;
      state.updateVenue(live.id, { reminder: true, reminderDays: days });
      push({
        kind: 'info',
        title: t('venue.toast.reminderLead.title', { days }),
        description: t('venue.toast.reminderLead.desc'),
      });
    },
    [push, t],
  );

  const addTarget = useCallback(
    (venue: Venue, track?: string): boolean => {
      if (!project) return false;
      const state = useProjectStore.getState();
      const liveProject = state.projects.find((p) => p.id === project.id) ?? project;
      const liveVenue = state.venues.find((v) => v.id === venue.id) ?? venue;
      const existing = state.submissions.filter((s) => s.projectId === liveProject.id);
      if (existing.some((s) => s.venueId === liveVenue.id)) {
        push({
          kind: 'info',
          title: t('venue.toast.targetExists.title'),
          description: t('venue.toast.targetExists.desc', { name: venueDisplayName(liveVenue) }),
        });
        return false;
      }
      const submission = buildTargetSubmission({
        project: liveProject,
        venue: liveVenue,
        track,
        existingCount: existing.length,
      });
      state.addSubmission(submission);
      if (submission.isPrimary) {
        state.updateProject(liveProject.id, {
          targetVenue: submission.venueName,
          targetVenueId: liveVenue.id,
        });
      }
      push({
        kind: 'success',
        title: t(
          submission.isPrimary ? 'venue.toast.targetAddedPrimary.title' : 'venue.toast.targetAdded.title',
          { name: venueDisplayName(liveVenue) },
        ),
        description: t(
          submission.isPrimary ? 'venue.toast.targetAddedPrimary.desc' : 'venue.toast.targetAdded.desc',
        ),
      });
      return true;
    },
    [project, push, t],
  );

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = TABS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const next = TABS[nextIndex];
    setTab(next.id);
    window.requestAnimationFrame(() => document.getElementById(`venue-tab-${next.id}`)?.focus());
  };

  if (!project) {
    return (
      <div data-testid="venue-workspace" className="flex h-full min-h-0 flex-col overflow-y-auto bg-canvas">
        <div className="mx-auto w-full max-w-[1320px] flex-1 px-4 py-5 sm:px-6">
          <PageHeader
            eyebrow={t('venue.eyebrow')}
            icon={Landmark}
            title={t('venue.title')}
            description={t('venue.subtitle')}
          />
          <div className="mt-5" data-testid="venue-no-project">
            <EmptyState
              icon={Target}
              title={t('venue.noProject.title')}
              description={t('venue.noProject.desc')}
              action={
                <Button variant="primary" size="sm" icon={ArrowLeft} onClick={() => navigateTo('dashboard')}>
                  {t('venue.noProject.cta')}
                </Button>
              }
            />
          </div>
        </div>
      </div>
    );
  }

  const tabCount = (id: VenueTab): number | null => {
    if (id === 'conferences') return conferenceCount;
    if (id === 'journals') return journalCount;
    if (id === 'targets') return projectSubmissions.length;
    return null;
  };

  const showList = tab === 'conferences' || tab === 'journals';
  const favEmpty = favoritesOnly && !kindHasFavorite;
  const listLabel = t(listKind === 'conference' ? 'venue.kind.conferencePlural' : 'venue.kind.journalPlural');

  return (
    <div data-testid="venue-workspace" className="flex h-full min-h-0 flex-col overflow-y-auto bg-canvas">
      <div className="@container mx-auto w-full max-w-[1320px] flex-1 px-4 py-5 sm:px-6">
        <PageHeader
          eyebrow={t('venue.eyebrow')}
          icon={Landmark}
          title={t('venue.title')}
          description={t('venue.subtitle')}
          meta={
            <>
              <Badge variant="outline" data-testid="venue-project-badge" className="gap-1.5">
                <FolderKanban className="h-3 w-3 text-accent" aria-hidden="true" />
                {t('venue.project.label')}: {project.name}
              </Badge>
              <Badge variant="warn" dot data-testid="venue-demo-badge">
                {t('venue.demo.badge')}
              </Badge>
              <Badge variant="outline" className="gap-1.5">
                <Database className="h-3 w-3" aria-hidden="true" />
                {t('venue.demo.sourceBadge')}
              </Badge>
              <Badge variant="neutral">
                {t('venue.counts', { conferences: conferenceCount, journals: journalCount })}
              </Badge>
              <span className="text-[11px] text-faint">
                {t('venue.updatedAt', { date: formatDate(meta.lastUpdated, locale) })}
              </span>
            </>
          }
          actions={
            <>
              <Button
                variant="secondary"
                icon={CalendarDays}
                data-testid="venue-action-calendar"
                active={tab === 'calendar'}
                onClick={() => setTab('calendar')}
              >
                {t('venue.action.calendar')}
              </Button>
              <Button variant="primary" icon={Plus} data-testid="venue-add-target" onClick={() => setAddOpen(true)}>
                {t('venue.action.addTarget')}
              </Button>
            </>
          }
        />

        <div
          data-testid="venue-demo-notice"
          role="note"
          className="mt-4 flex items-start gap-2.5 rounded-lg border border-warn/25 bg-warn-soft px-3.5 py-2.5"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" aria-hidden="true" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11.5px] font-semibold text-warn">{t('venue.demo.noticeTitle')}</span>
              <Badge variant="outline" size="xs" className="border-warn/30 text-warn">
                {t('venue.demo.short')}
              </Badge>
            </div>
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-2">{t('venue.demo.notice')}</p>
          </div>
        </div>

        <div className="sticky top-0 z-20 -mx-4 mt-3 border-b border-line bg-canvas/95 px-4 backdrop-blur-sm sm:-mx-6 sm:px-6">
          <div
            role="tablist"
            aria-label={t('venue.tabs.aria')}
            className="no-scrollbar flex items-center gap-1 overflow-x-auto"
          >
            {TABS.map(({ id, icon: Icon }, index) => {
              const active = tab === id;
              const count = tabCount(id);
              return (
                <button
                  key={id}
                  id={`venue-tab-${id}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls={`venue-panel-${id}`}
                  tabIndex={active ? 0 : -1}
                  data-testid={`venue-tab-${id}`}
                  onClick={() => setTab(id)}
                  onKeyDown={(event) => onTabKeyDown(event, index)}
                  className={cn(
                    'relative inline-flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-[12.5px] font-medium transition-colors',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                    active ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink',
                  )}
                >
                  <Icon className={cn('h-3.5 w-3.5', active ? 'text-accent' : 'text-faint')} aria-hidden="true" />
                  {t(`venue.tab.${id}`)}
                  {count !== null ? (
                    <span
                      className={cn(
                        'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-sm border px-1 text-[10px] font-medium tabular-nums',
                        active
                          ? 'border-accent-line/60 bg-accent-soft text-accent'
                          : 'border-line bg-surface-2/70 text-muted',
                      )}
                    >
                      {count}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>

        <div
          role="tabpanel"
          id={`venue-panel-${tab}`}
          aria-labelledby={`venue-tab-${tab}`}
          className="pt-3.5"
        >
          {showList ? (
            <div className="space-y-3">
              {matches.length > 0 ? (
                <RecommendedStrip
                  project={project}
                  kind={listKind}
                  matches={recommended}
                  submissions={projectSubmissions}
                  onOpenDetail={openVenue}
                  onAddTarget={addTarget}
                  onToggleFavorite={toggleFavorite}
                />
              ) : null}

              <VenueFilterBar
                search={search}
                onSearch={setSearch}
                ccf={ccf}
                onCcf={setCcf}
                field={field}
                onField={setField}
                fieldsPresent={fieldsPresent}
                sort={sort}
                onSort={setSort}
                favoritesOnly={favoritesOnly}
                onToggleFavorites={() => setFavoritesOnly((value) => !value)}
                onReset={resetFilters}
                dirty={dirty}
                shown={filtered.length}
                total={kindVenues.length}
                favCount={kindFavCount}
              />

              {filtered.length === 0 ? (
                <div data-testid="venue-empty">
                  <EmptyState
                    icon={favEmpty ? Star : SearchX}
                    title={t(favEmpty ? 'venue.empty.favTitle' : 'venue.empty.title')}
                    description={t(favEmpty ? 'venue.empty.favDesc' : 'venue.empty.desc')}
                    action={
                      dirty ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={RotateCcw}
                          data-testid="venue-filter-reset-empty"
                          onClick={resetFilters}
                        >
                          {t('venue.empty.action')}
                        </Button>
                      ) : undefined
                    }
                  />
                  <p className="mt-2 text-center text-[10.5px] text-faint">
                    {t('venue.result.count', { shown: 0, total: kindVenues.length })} · {listLabel}
                  </p>
                </div>
              ) : (
                <div
                  data-testid="venue-grid"
                  className={cn(
                    'grid grid-cols-1 gap-2.5 @min-[720px]:grid-cols-2',
                    tab === 'journals' && '@min-[1180px]:grid-cols-3',
                  )}
                >
                  {filtered.map((venue) =>
                    tab === 'conferences' ? (
                      <ConferenceCard
                        key={venue.id}
                        venue={venue}
                        match={matchesMap[venue.id]}
                        targeted={targetedVenueIds.has(venue.id)}
                        onOpen={openVenue}
                        onToggleFavorite={toggleFavorite}
                        onToggleReminder={toggleReminder}
                      />
                    ) : (
                      <JournalCard
                        key={venue.id}
                        venue={venue}
                        match={matchesMap[venue.id]}
                        targeted={targetedVenueIds.has(venue.id)}
                        onOpen={openVenue}
                        onToggleFavorite={toggleFavorite}
                      />
                    ),
                  )}
                </div>
              )}
            </div>
          ) : tab === 'calendar' ? (
            <CalendarPanel venues={venues} onOpenDetail={openVenueById} />
          ) : (
            <TargetsPanel
              project={project}
              venues={venues}
              submissions={projectSubmissions}
              onOpenVenue={openVenueById}
              onOpenAdd={() => setAddOpen(true)}
            />
          )}
        </div>

        <footer className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-[10.5px] leading-relaxed text-faint">
          <span className="inline-flex items-start gap-1.5">
            <Database className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            <span>{t('venue.footer.note')}</span>
          </span>
          <span className="mono">
            {t('venue.footer.version', { version: meta.version, date: formatDate(meta.lastUpdated, locale) })}
          </span>
        </footer>
      </div>

      <VenueDetailModal
        venue={detailVenue}
        match={detailMatch}
        project={project}
        targeted={detailTargeted}
        onClose={closeDetail}
        onToggleFavorite={toggleFavorite}
        onToggleReminder={toggleReminder}
        onSetReminderLead={setReminderLead}
        onAddTarget={addTarget}
      />

      {addOpen ? (
        <AddTargetModal
          project={project}
          venues={venues}
          submissions={projectSubmissions}
          matches={matchesMap}
          onClose={closeAdd}
          onAdd={addTarget}
        />
      ) : null}
    </div>
  );
}
