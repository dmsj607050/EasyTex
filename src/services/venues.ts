import type {
  CcfRank,
  Locale,
  Project,
  Submission,
  Venue,
  VenueDataSnapshot,
  VenueKind,
} from '@/types';
import { fieldLabel } from '@/data/taxonomy';
import {
  VENUE_CATALOG_META,
  VENUE_LAST_UPDATED,
  VENUE_MOCK_NOTICE,
  VENUE_SOURCE_LABEL,
  seedVenueSnapshot,
} from '@/data/venues';
import { uid } from '@/lib/format';

export type { VenueDataSnapshot } from '@/types';

/**
 * Venue service — replaceable data source + local demo heuristics.
 *
 * V0.1 ships only an offline mock source. Every score, deadline and metric is
 * simulated. The VenueDataSource interface is the seam for a future CCFDDL
 * adapter: implement getSnapshot / listVenues / getVenue and swap
 * VENUE_DATA_SOURCE; UI components read live venues from useProjectStore and
 * use this module only for metadata, filtering, matching and date helpers.
 *
 * Future adapter shape (not shipped in V0.1):
 *   const ccfddlSource: VenueDataSource = {
 *     id: 'ccfddl', label: 'CCFDDL (live)', isMock: false,
 *     async getSnapshot() { ... fetch + normalise ... },
 *     listVenues(query) { ... },
 *     getVenue(id) { ... },
 *   };
 * Then hydrate useProjectStore.venues from fetchVenueSnapshot(ccfddlSource).
 */

const DAY_MS = 86400000;

export const VENUE_DATA_SOURCE_ID = 'eastex-mock';

/* ----------------------------- Query + matching types ----------------------------- */

export type VenueSort = 'match' | 'deadline' | 'ccf' | 'name';

export interface VenueQuery {
  kind?: VenueKind | 'all';
  search?: string;
  ccf?: CcfRank | 'all';
  field?: string | 'all';
  favoritesOnly?: boolean;
  sort?: VenueSort;
  /** Project used for match scoring and match-based sorting. */
  project?: Project;
  locale?: Locale;
  /** Pre-computed matches keyed by venue id (avoids recomputation). */
  matches?: Record<string, VenueMatch>;
  limit?: number;
}

export interface VenueMatch {
  venue: Venue;
  /** 0–100 local demo heuristic score; not an acceptance probability. */
  score: number;
  reasons: string[];
}

export interface VenueDataSource {
  readonly id: string;
  readonly label: string;
  readonly isMock: boolean;
  getSnapshot(): VenueDataSnapshot;
  listVenues(query?: VenueQuery): Venue[];
  getVenue(id: string): Venue | undefined;
}

/* ----------------------------- Date helpers (local, timezone-safe) ----------------------------- */

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n);
}

/** Local YYYY-MM-DD key — matches how calendar cells are computed. */
export function toDateKey(date: Date): string {
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
}

export function startOfLocalDay(date: Date = new Date()): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Whole local calendar days from `fromDate`'s day to the deadline's local day. */
export function localDayDiff(iso: string | undefined, fromDate: Date = new Date()): number | null {
  if (!iso) return null;
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return null;
  const targetDay = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
  const baseDay = startOfLocalDay(fromDate).getTime();
  return Math.round((targetDay - baseDay) / DAY_MS);
}

/* ----------------------------- Mock data source ----------------------------- */

function cloneSnapshot(snapshot: VenueDataSnapshot): VenueDataSnapshot {
  return {
    ...snapshot,
    venues: snapshot.venues.map((v) => ({ ...v, fields: [...v.fields], tags: v.tags ? [...v.tags] : undefined })),
  };
}

const mockSnapshot: VenueDataSnapshot = cloneSnapshot({
  ...seedVenueSnapshot,
  source: VENUE_SOURCE_LABEL,
  fetchedAt: VENUE_LAST_UPDATED,
  isMock: true,
});

export const mockVenueDataSource: VenueDataSource = {
  id: VENUE_DATA_SOURCE_ID,
  label: VENUE_SOURCE_LABEL,
  isMock: true,
  getSnapshot: () => cloneSnapshot(mockSnapshot),
  listVenues: (query) => filterVenues(mockSnapshot.venues, query),
  getVenue: (id) => mockSnapshot.venues.find((v) => v.id === id),
};

/** Active data source. A future CCFDDL adapter replaces this binding only. */
export const VENUE_DATA_SOURCE: VenueDataSource = mockVenueDataSource;

/**
 * Async snapshot fetch kept for parity with future remote sources.
 * Deterministic and offline in V0.1: always resolves to the mock snapshot.
 */
export async function fetchVenueSnapshot(source: VenueDataSource = VENUE_DATA_SOURCE): Promise<VenueDataSnapshot> {
  return cloneSnapshot(source.getSnapshot());
}

export function getVenueMetadata() {
  return { ...VENUE_CATALOG_META, notice: VENUE_MOCK_NOTICE };
}

/* ----------------------------- Local demo matching ----------------------------- */

const CCF_RANK_ORDER: Record<CcfRank, number> = { A: 0, B: 1, C: 2, 'N/A': 3 };

const RELATED_FIELDS: Record<string, string[]> = {
  'computer-vision': ['machine-learning', 'multimedia', 'remote-sensing', 'medical-imaging', 'graphics', 'robotics', 'signal-processing'],
  'machine-learning': ['computer-vision', 'nlp', 'data-mining', 'signal-processing', 'interdisciplinary'],
  nlp: ['machine-learning', 'multimedia', 'interdisciplinary'],
  multimedia: ['computer-vision', 'nlp', 'hci', 'signal-processing'],
  'data-mining': ['machine-learning', 'nlp'],
  robotics: ['computer-vision', 'machine-learning', 'signal-processing'],
  'remote-sensing': ['computer-vision', 'signal-processing', 'interdisciplinary'],
  'medical-imaging': ['computer-vision', 'machine-learning', 'signal-processing'],
  graphics: ['computer-vision', 'machine-learning', 'hci'],
  hci: ['multimedia', 'computer-vision', 'graphics'],
  'signal-processing': ['machine-learning', 'computer-vision', 'remote-sensing'],
  interdisciplinary: ['machine-learning', 'remote-sensing', 'medical-imaging'],
};

const STOPWORDS = new Set([
  'with', 'from', 'using', 'based', 'towards', 'toward', 'into', 'under', 'over', 'single', 'level',
  'across', 'between', 'without', 'that', 'this', 'their', 'via', 'and', 'the', 'for',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 4 && !STOPWORDS.has(t) && !/^\d+$/.test(t));
}

function unique<T>(items: T[]): T[] {
  return Array.from(new Set(items));
}

const L = (locale: Locale, zh: string, en: string) => (locale === 'zh' ? zh : en);

function rankByScore(a: VenueMatch, b: VenueMatch): number {
  if (b.score !== a.score) return b.score - a.score;
  if (CCF_RANK_ORDER[a.venue.ccf] !== CCF_RANK_ORDER[b.venue.ccf]) {
    return CCF_RANK_ORDER[a.venue.ccf] - CCF_RANK_ORDER[b.venue.ccf];
  }
  return a.venue.shortName.localeCompare(b.venue.shortName, 'en');
}

/**
 * Deterministic local demo heuristic (max 100). Signals: research field overlap,
 * title/tag topic overlap, current project target, saved favorite and CCF rank.
 * It does not call any model and says nothing about acceptance likelihood.
 */
export function computeVenueMatches(project: Project, venues: Venue[], locale: Locale = 'zh'): VenueMatch[] {
  const projectText = [project.title, project.name, ...(project.tags ?? [])].join(' ').toLowerCase();
  const projectTitleTokens = unique(tokenize([project.title, ...(project.tags ?? [])].join(' ')));
  const targetLabel = (project.targetVenue ?? '').toLowerCase();

  const matches = venues.map((venue) => {
    let score = 34;
    const reasons: string[] = [];

    // 1. Research field fit (primary or adjacent).
    if (venue.fields.includes(project.field)) {
      score += 30;
      const label = fieldLabel(project.field, locale);
      reasons.push(L(locale, `方向匹配：${label}`, `Field fit: ${label}`));
    } else {
      const related = (RELATED_FIELDS[project.field] ?? []).find((f) => venue.fields.includes(f));
      if (related) {
        score += 12;
        const label = fieldLabel(related, locale);
        reasons.push(L(locale, `相关方向：${label}`, `Related field: ${label}`));
      }
    }

    // 2. Topic overlap: exact venue topic tags first, then remaining title/tag tokens.
    const venueTags = (venue.tags ?? []).map((t) => t.toLowerCase().trim()).filter((t) => t.length >= 3);
    const matchedTags = unique(venueTags.filter((tag) => projectText.includes(tag)));
    const matchedText = matchedTags.join(' ');
    const matchedWords = new Set(tokenize(matchedText));
    const venueText = [venue.name, venue.shortName, venue.description, venue.descriptionZh ?? '', ...venueTags].join(' ').toLowerCase();
    const extraHits = unique(projectTitleTokens.filter((t) => !matchedWords.has(t) && venueText.includes(t))).slice(0, 3);
    if (matchedTags.length > 0) {
      score += Math.min(27, matchedTags.length * 9);
      score += extraHits.length * 2;
      const shown = matchedTags.slice(0, 2).join(', ');
      if (matchedTags.length > 2) {
        reasons.push(
          L(
            locale,
            `主题重合：${shown} 等 ${matchedTags.length} 个标签`,
            `Topic overlap: ${shown} (+${matchedTags.length - 2} more)`, 
          ),
        );
      } else {
        reasons.push(L(locale, `主题重合：${shown}`, `Topic overlap: ${shown}`));
      }
    } else if (extraHits.length > 0) {
      score += extraHits.length * 2;
      reasons.push(L(locale, `标题关键词：${extraHits.join(', ')}`, `Title keywords: ${extraHits.join(', ')}`));
    }

    // 3. Current project target.
    if (project.targetVenueId && project.targetVenueId === venue.id) {
      score += 10;
      reasons.push(L(locale, '当前目标投稿', 'Current target venue'));
    } else if (targetLabel && targetLabel.includes(venue.shortName.toLowerCase())) {
      score += 8;
      reasons.push(L(locale, '当前目标投稿', 'Current target venue'));
    }

    // 4. Saved favorite + CCF signal.
    if (venue.favorite) {
      score += 4;
      reasons.push(L(locale, '已收藏', 'Saved favorite'));
    }
    if (venue.ccf === 'A') {
      score += 4;
      reasons.push(L(locale, 'CCF A 类', 'CCF A venue'));
    } else if (venue.ccf === 'B') {
      score += 2;
      reasons.push(L(locale, 'CCF B 类', 'CCF B venue'));
    } else if (venue.ccf === 'C') {
      score += 1;
    }

    if (reasons.length === 0) {
      reasons.push(L(locale, '按方向与主题的通用匹配', 'General fit by field and topic'));
    }

    return {
      venue,
      score: Math.max(0, Math.min(100, Math.round(score))),
      reasons: reasons.slice(0, 4),
    };
  });

  return matches.sort(rankByScore);
}

export function matchesToMap(matches: VenueMatch[]): Record<string, VenueMatch> {
  const map: Record<string, VenueMatch> = {};
  for (const match of matches) map[match.venue.id] = match;
  return map;
}

/* ----------------------------- Filtering + sorting ----------------------------- */

function searchHaystack(venue: Venue): string {
  const fields = venue.fields
    .map((f) => `${f} ${fieldLabel(f, 'zh')} ${fieldLabel(f, 'en')}`)
    .join(' ');
  return [
    venue.name,
    venue.shortName,
    venue.year ? String(venue.year) : '',
    fields,
    venue.description,
    venue.descriptionZh ?? '',
    venue.location ?? '',
    venue.publisher ?? '',
    (venue.tags ?? []).join(' '),
  ]
    .join(' ')
    .toLowerCase();
}

function matchesSearch(venue: Venue, search: string | undefined): boolean {
  const tokens = (search ?? '').toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = searchHaystack(venue);
  return tokens.every((token) => haystack.includes(token));
}

function deadlineSortValue(venue: Venue, now: Date): number {
  if (venue.kind === 'journal') {
    return startOfLocalDay(now).getTime() + (venue.firstDecisionDays ?? 999) * DAY_MS;
  }
  if (!venue.submissionDeadline) return Number.POSITIVE_INFINITY;
  const time = new Date(venue.submissionDeadline).getTime();
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
}

export function filterVenues(venues: Venue[], query: VenueQuery = {}): Venue[] {
  const { kind, search, ccf, field, favoritesOnly, sort = 'match', project, locale = 'zh', limit } = query;
  const now = new Date();
  let matches = query.matches;
  if (!matches && sort === 'match' && project) {
    matches = matchesToMap(computeVenueMatches(project, venues, locale));
  }

  const filtered = venues.filter((venue) => {
    if (kind && kind !== 'all' && venue.kind !== kind) return false;
    if (ccf && ccf !== 'all' && venue.ccf !== ccf) return false;
    if (field && field !== 'all' && !venue.fields.includes(field)) return false;
    if (favoritesOnly && !venue.favorite) return false;
    return matchesSearch(venue, search);
  });

  const scoreOf = (venue: Venue) => matches?.[venue.id]?.score ?? 0;
  const byName = (a: Venue, b: Venue) =>
    a.shortName.localeCompare(b.shortName, 'en', { sensitivity: 'base' }) || a.name.localeCompare(b.name, 'en');

  const sorted = [...filtered].sort((a, b) => {
    if (sort === 'match' && project) {
      return scoreOf(b) - scoreOf(a) || CCF_RANK_ORDER[a.ccf] - CCF_RANK_ORDER[b.ccf] || byName(a, b);
    }
    if (sort === 'deadline') {
      const av = deadlineSortValue(a, now);
      const bv = deadlineSortValue(b, now);
      if (av !== bv) return av - bv;
      return byName(a, b);
    }
    if (sort === 'ccf') {
      return CCF_RANK_ORDER[a.ccf] - CCF_RANK_ORDER[b.ccf] || byName(a, b);
    }
    return byName(a, b);
  });

  return typeof limit === 'number' ? sorted.slice(0, Math.max(0, limit)) : sorted;
}

/* ----------------------------- Deadlines + calendar ----------------------------- */

export interface UpcomingDeadline {
  venue: Venue;
  deadline: string;
  dateKey: string;
  daysLeft: number;
}

/** Next conference submission deadlines on/after `fromDate`, ascending. */
export function getUpcomingDeadlines(venues: Venue[], fromDate: Date = new Date(), limit = 5): UpcomingDeadline[] {
  const items: UpcomingDeadline[] = [];
  for (const venue of venues) {
    if (venue.kind !== 'conference' || !venue.submissionDeadline) continue;
    const date = new Date(venue.submissionDeadline);
    if (Number.isNaN(date.getTime())) continue;
    const daysLeft = localDayDiff(venue.submissionDeadline, fromDate);
    if (daysLeft === null || daysLeft < 0) continue;
    items.push({ venue, deadline: venue.submissionDeadline, dateKey: toDateKey(date), daysLeft });
  }
  items.sort((a, b) => new Date(a.deadline).getTime() - new Date(b.deadline).getTime() || a.venue.shortName.localeCompare(b.venue.shortName, 'en'));
  return items.slice(0, Math.max(0, limit));
}

export interface CalendarDeadlineEvent {
  id: string;
  venueId: string;
  venue: Venue;
  /** ISO deadline string. */
  date: string;
  /** Local YYYY-MM-DD key of the deadline date. */
  dateKey: string;
  day: number;
  year: number;
  /** 1–12. */
  month: number;
}

/** Conference submission-deadline events placed in a local calendar month (month is 1–12). */
export function buildCalendarEvents(venues: Venue[], year: number, month: number): CalendarDeadlineEvent[] {
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return [];
  const events: CalendarDeadlineEvent[] = [];
  for (const venue of venues) {
    if (venue.kind !== 'conference' || !venue.submissionDeadline) continue;
    const date = new Date(venue.submissionDeadline);
    if (Number.isNaN(date.getTime())) continue;
    if (date.getFullYear() !== year || date.getMonth() + 1 !== month) continue;
    events.push({
      id: `evt-${venue.id}`,
      venueId: venue.id,
      venue,
      date: venue.submissionDeadline,
      dateKey: toDateKey(date),
      day: date.getDate(),
      year: date.getFullYear(),
      month: date.getMonth() + 1,
    });
  }
  events.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime() || a.venue.shortName.localeCompare(b.venue.shortName, 'en'));
  return events;
}

/* ----------------------------- Submission target helpers ----------------------------- */

export function defaultTrackForVenue(venue: Venue): string {
  if (venue.kind === 'journal') return 'Regular Paper';
  if (venue.id === 'conf-siggraph') return 'Technical Papers';
  return 'Main Conference';
}

export function getVenueTrackOptions(venue: Venue): string[] {
  if (venue.kind === 'journal') return ['Regular Paper', 'Survey Paper', 'Special Issue'];
  if (venue.id === 'conf-siggraph') return ['Technical Papers', 'Technical Communications', 'Posters'];
  if (venue.id === 'conf-acmmm') return ['Main Conference', 'Workshop', 'Demo Track'];
  if (venue.id === 'conf-miccai') return ['Main Conference', 'Challenges'];
  return ['Main Conference', 'Workshop'];
}

export interface TargetSubmissionInput {
  project: Project;
  venue: Venue;
  track?: string;
  /** Number of existing submissions for the project; 0 makes this target primary. */
  existingCount?: number;
  now?: Date;
}

/** Build a simulated draft submission for a venue target. Pure except for generated ids. */
export function buildTargetSubmission(input: TargetSubmissionInput): Submission {
  const { project, venue, track, existingCount = 0, now = new Date() } = input;
  const nowIso = now.toISOString();
  const venueName = venue.year ? `${venue.shortName} ${venue.year}` : venue.shortName;
  let decisionDue = venue.submissionDeadline;
  if (!decisionDue) {
    if (venue.kind === 'journal') {
      decisionDue = new Date(now.getTime() + (venue.firstDecisionDays ?? 42) * DAY_MS).toISOString();
    } else if (project.deadline) {
      decisionDue = project.deadline;
    } else {
      decisionDue = new Date(now.getTime() + 30 * DAY_MS).toISOString();
    }
  }
  return {
    id: uid('sub'),
    projectId: project.id,
    venueId: venue.id,
    venueName,
    venueShort: venue.shortName,
    venueKind: venue.kind,
    paperTitle: project.title || project.name,
    track: track || defaultTrackForVenue(venue),
    status: 'draft',
    decisionDue,
    isMock: true,
    isPrimary: existingCount === 0,
    notes:
      'Added from the Venue Center (simulated target). All deadlines and metrics are demo data — verify on the official venue site.',
    history: [
      {
        id: uid('h'),
        label: 'Target added (simulated)',
        date: nowIso,
        note: 'Created from the EasyTex mock venue catalogue.',
        done: true,
      },
    ],
    revisionLog: [],
  };
}

export default mockVenueDataSource;
