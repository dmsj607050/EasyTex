import type { AcademicDataStatus, ConferenceDetailResult, ConferenceEdition, ConferenceSearchPage, ConferenceSearchQuery } from '@shared/academicContracts';
import { getJson } from './localServiceClient';

export type { AcademicDataStatus, ConferenceDetailResult, ConferenceEdition, ConferenceSearchPage, ConferenceSearchQuery };

function queryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') search.set(key, String(value));
  return search.toString();
}

export function searchAcademicConferences(query: ConferenceSearchQuery = {}, options: { refresh?: boolean } = {}) {
  return getJson<ConferenceSearchPage>('/api/academic/conferences?' + queryString({
    query: query.query, category: query.category, ccfRank: query.ccfRank, year: query.year,
    offset: query.offset, limit: query.limit, timezone: query.displayTimezone,
    refresh: options.refresh ? '1' : undefined,
  }));
}

export function getAcademicConference(id: string, timezone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  return getJson<ConferenceDetailResult>(
    '/api/academic/conference?' + queryString({ id, timezone }),
  );
}

export function getAcademicConferenceFilters() { return getJson<Record<string, unknown>>('/api/academic/conference-filters'); }
export function getAcademicDataStatus() { return getJson<{ providers: AcademicDataStatus[] }>('/api/academic/status'); }
