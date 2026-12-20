export type AcademicSourceType = 'official' | 'community' | 'publisher' | 'user' | 'estimate' | 'demo';
export type VerificationStatus = 'verified' | 'partially-verified' | 'unverified' | 'stale' | 'unavailable';
export type CcfRank = 'A' | 'B' | 'C' | 'N';
export type DeadlineKind = 'abstract_deadline' | 'deadline' | 'rebuttal_deadline' | 'decision_deadline' | 'camera_ready' | 'conference_date' | 'opening';

export interface SourceRecord {
  sourceId: string;
  sourceUrl: string;
  sourceType: AcademicSourceType;
  retrievedAt: string;
  updatedAt: string | null;
  sourceVersion: string | null;
  verificationStatus: VerificationStatus;
  provenance: string;
  rawValue?: unknown;
}

export interface DeadlineEvent {
  id: string;
  kind: DeadlineKind;
  round: number | null;
  localTime: string | null;
  timezone: string | null;
  utcTime: string | null;
  displayTimezone: string;
  displayTime: string | null;
  timeStatus: 'official-instant' | 'official-date' | 'source-default' | 'unknown';
  note: string | null;
  source: SourceRecord;
}

export interface AcceptanceStatistic {
  year: number;
  submitted: number | null;
  accepted: number | null;
  rate: number | null;
  label: string | null;
  source: SourceRecord;
  dataIssues: string[];
}

export interface ConferenceEdition {
  id: string;
  seriesKey: string;
  title: string;
  description: string;
  year: number | null;
  category: string;
  ccfRank: CcfRank | null;
  coreRank: string | null;
  thcplRank: string | null;
  website: string | null;
  venueUrl: string | null;
  place: string | null;
  dateText: string | null;
  deadlines: DeadlineEvent[];
  acceptanceRates: AcceptanceStatistic[];
  dblp: string | null;
  sources: SourceRecord[];
  stale: boolean;
  fetchedAt: string;
}

export interface ConferenceSearchQuery {
  query?: string;
  category?: string;
  ccfRank?: CcfRank;
  year?: number;
  offset?: number;
  limit?: number;
  displayTimezone?: string;
}

export interface ConferenceDetailResult {
  conference: Record<string, unknown>;
  editions: ConferenceEdition[];
  ambiguous: boolean;
  matches: Array<Record<string, unknown> | string>;
  source: SourceRecord;
  fetchedAt: string;
  stale: boolean;
}

export interface ConferenceSearchPage {
  items: ConferenceEdition[];
  total: number;
  offset: number;
  limit: number;
  nextOffset: number | null;
  stale: boolean;
  fetchedAt: string;
  source: SourceRecord;
}

export interface AcademicDataStatus {
  providerId: string;
  available: boolean;
  stale: boolean | null;
  fetchedAt: string | null;
  sourceUrl: string;
  error?: string;
}
