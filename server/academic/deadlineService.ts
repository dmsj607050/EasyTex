import type { DeadlineEvent, DeadlineKind, SourceRecord } from '../../shared/academicContracts';

export interface RawDeadline {
  kind?: unknown;
  round?: unknown;
  local_time?: unknown;
  timezone?: unknown;
  utc_time?: unknown;
  display_time?: unknown;
  display_timezone?: unknown;
  note?: unknown;
}

const KNOWN_KINDS = new Set<DeadlineKind>(['abstract_deadline', 'deadline', 'rebuttal_deadline', 'decision_deadline', 'camera_ready', 'conference_date', 'opening']);

export function normalizeDeadline(raw: RawDeadline, identity: string, fetchedAt: string, displayTimezone: string, sourceUrl: string): DeadlineEvent | null {
  if (typeof raw.kind !== 'string' || !KNOWN_KINDS.has(raw.kind as DeadlineKind)) return null;
  const localTime = typeof raw.local_time === 'string' && raw.local_time.trim() ? raw.local_time : null;
  const timezone = typeof raw.timezone === 'string' && raw.timezone.trim() ? raw.timezone : null;
  const utc = typeof raw.utc_time === 'string' && !Number.isNaN(Date.parse(raw.utc_time)) ? new Date(raw.utc_time).toISOString() : null;
  const display = typeof raw.display_time === 'string' && raw.display_time.trim() ? raw.display_time : null;
  const validInstant = Boolean(localTime && timezone && utc);
  const dateOnly = Boolean(localTime && /^\d{4}-\d{2}-\d{2}$/.test(localTime));
  const source: SourceRecord = {
    sourceId: 'ccfddl', sourceUrl, sourceType: 'community', retrievedAt: fetchedAt, updatedAt: null,
    sourceVersion: null, verificationStatus: 'partially-verified',
    provenance: 'CCFDDL published deadline data; verify consequential dates on the conference website.',
    rawValue: raw,
  };
  const round = typeof raw.round === 'number' && Number.isInteger(raw.round) && raw.round > 0 ? raw.round : null;
  return {
    id: identity + ':' + raw.kind + ':' + (round ?? 'na') + ':' + (localTime ?? 'unknown'),
    kind: raw.kind as DeadlineKind,
    round,
    localTime,
    timezone,
    utcTime: validInstant ? utc : null,
    displayTimezone,
    displayTime: validInstant ? display : null,
    timeStatus: validInstant ? 'official-instant' : dateOnly ? 'official-date' : 'unknown',
    note: typeof raw.note === 'string' ? raw.note : null,
    source,
  };
}

export function localDayKey(utcTime: string, timeZone: string): string | null {
  if (Number.isNaN(Date.parse(utcTime))) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(utcTime));
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return values.year + '-' + values.month + '-' + values.day;
  } catch {
    return null;
  }
}
