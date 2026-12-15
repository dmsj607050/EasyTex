import type { BadgeVariant } from '@/components/ui';
import type { CcfRank, Locale, OpenAccessType, SubmissionStatus, Venue } from '@/types';

/** Shared presentation helpers for the Venue Center (no React, no store access). */

export const CCF_VARIANT: Record<CcfRank, BadgeVariant> = {
  A: 'accent',
  B: 'teal',
  C: 'neutral',
  'N/A': 'outline',
};

export function venueDisplayName(venue: Pick<Venue, 'shortName' | 'year'>): string {
  return venue.year ? `${venue.shortName} ${venue.year}` : venue.shortName;
}

export type Urgency = 'closed' | 'danger' | 'warn' | 'info' | 'normal';

export function urgencyOf(daysLeft: number | null): Urgency {
  if (daysLeft === null) return 'normal';
  if (daysLeft < 0) return 'closed';
  if (daysLeft <= 7) return 'danger';
  if (daysLeft <= 21) return 'warn';
  if (daysLeft <= 60) return 'info';
  return 'normal';
}

export const URGENCY_BADGE: Record<Urgency, BadgeVariant> = {
  closed: 'outline',
  danger: 'danger',
  warn: 'warn',
  info: 'info',
  normal: 'neutral',
};

export const URGENCY_DOT: Record<Urgency, string> = {
  closed: 'bg-faint',
  danger: 'bg-danger',
  warn: 'bg-warn',
  info: 'bg-info',
  normal: 'bg-accent',
};

export function matchTone(score: number): BadgeVariant {
  if (score >= 80) return 'accent';
  if (score >= 65) return 'teal';
  return 'neutral';
}

export function statusVariant(status: SubmissionStatus): BadgeVariant {
  switch (status) {
    case 'accepted':
      return 'ok';
    case 'rejected':
      return 'danger';
    case 'major_revision':
    case 'minor_revision':
      return 'warn';
    case 'submitted':
    case 'under_review':
      return 'info';
    case 'draft':
    default:
      return 'neutral';
  }
}

export function openAccessKey(oa: OpenAccessType | undefined): 'full' | 'hybrid' | 'optional' | 'none' {
  return oa ?? 'none';
}

/** Localise the "(simulated)" / "(mock)" suffix attached to data values. */
export function localizeVenueText(value: string | undefined, locale: Locale): string {
  if (!value) return '—';
  if (locale === 'en') return value;
  return value
    .replace(/\s*\(([^()]*?),\s*simulated\)/gi, '（$1，模拟）')
    .replace(/\s*\(([^()]*?),\s*mock\)/gi, '（$1，模拟）')
    .replace(/\s*\(simulated\)/gi, '（模拟）')
    .replace(/\s*\(mock\)/gi, '（模拟）');
}

export function localizeCasZone(zone: string | undefined, locale: Locale): string {
  if (!zone) return '—';
  if (locale === 'zh') return zone.replace(/\s*\(模拟\)/, '（模拟）');
  const match = zone.match(/^中科院\s*(\d+)\s*区(\s*Top)?\s*[（(]模拟[）)]$/);
  if (match) return `CAS Zone ${match[1]}${match[2] ? ' Top' : ''} (mock)`;
  return zone.replace('中科院', 'CAS').replace(/\s*区/, ' Zone').replace('(模拟)', '(mock)');
}

const intlLocale = (locale: Locale) => (locale === 'zh' ? 'zh-CN' : 'en-US');

export function formatMonthTitle(year: number, month: number, locale: Locale): string {
  return new Intl.DateTimeFormat(intlLocale(locale), { year: 'numeric', month: 'long' }).format(new Date(year, month - 1, 1));
}

export function formatDayHeading(date: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(intlLocale(locale), {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(date);
}

export function formatDayLabel(date: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(intlLocale(locale), {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(date);
}

export function formatMonthShort(date: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(intlLocale(locale), { month: 'short' }).format(date);
}

/** Format a date-only string (YYYY-MM-DD) using local calendar parts (no UTC shift). */
export function formatDateOnly(value: string | undefined, locale: Locale): string {
  if (!value) return '—';
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const date = match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(intlLocale(locale), { year: 'numeric', month: 'short', day: 'numeric' }).format(date);
}

export function parseDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map((part) => Number(part));
  return new Date(y, (m || 1) - 1, d || 1);
}
