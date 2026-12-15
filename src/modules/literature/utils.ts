import type { BadgeVariant } from '@/components/ui/Badge';
import type { LiteratureTextStatus, TermReviewStatus } from '@shared/aiContracts';
import type { ReadingStatus, Reference, ReferenceType, Term, TermStatus } from '@/types';
import type { LibraryFilters, LibrarySort, StatusFilter, TermStatusFilter } from './types';

/* ----------------------------- Constants ----------------------------- */

export const MAX_PDF_BYTES = 30 * 1024 * 1024;
export const COMPACT_BREAKPOINT = 700;

export const READING_STATUSES: ReadingStatus[] = ['unread', 'reading', 'read', 'cited'];
export const TERM_STATUSES: TermStatus[] = ['approved', 'pending', 'needs_review'];
export const REFERENCE_TYPES: ReferenceType[] = ['conference', 'journal', 'preprint', 'workshop', 'book'];
export const LIBRARY_SORTS: LibrarySort[] = ['recent', 'added', 'year', 'title'];

export const readingStatusVariant: Record<ReadingStatus, BadgeVariant> = {
  unread: 'neutral',
  reading: 'info',
  read: 'ok',
  cited: 'violet',
};

export const termStatusVariant: Record<TermStatus, BadgeVariant> = {
  approved: 'ok',
  pending: 'warn',
  needs_review: 'danger',
};

export const REFERENCE_ENTRY_TYPES: Record<ReferenceType, string> = {
  conference: 'inproceedings',
  journal: 'article',
  preprint: 'misc',
  workshop: 'inproceedings',
  book: 'book',
};

/* ----------------------------- Text helpers ----------------------------- */

function stripDiacritics(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function cleanInline(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function timestamp(iso?: string): number {
  if (!iso) return 0;
  const value = Date.parse(iso);
  return Number.isNaN(value) ? 0 : value;
}

export function parseAuthors(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const piece of raw.split(/[,，;；\n]+/)) {
    const name = cleanInline(piece);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

export function normalizeTag(raw: string): string {
  const tag = raw
    .trim()
    .replace(/^#+/, '')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return tag.toLowerCase();
}

export function parseTags(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const piece of raw.split(/[,，;；\n]+/)) {
    const tag = normalizeTag(piece);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

export function deriveVenueShort(venue: string): string {
  const value = cleanInline(venue);
  if (!value) return '';
  const match = value.match(/\(([^()]{1,24})\)\s*$/);
  if (match) return match[1].trim();
  return value;
}

export function titleFromPdfName(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? filename;
  const withoutExt = base.replace(/\.pdf$/i, '');
  const title = cleanInline(withoutExt.replace(/[_\-]+/g, ' '));
  return title || 'Untitled PDF';
}

/* ----------------------------- Authors & citations ----------------------------- */

export function familyName(author: string): string {
  const clean = author.trim().replace(/^et al\.?$/i, '');
  if (!clean) return '';
  if (clean.includes(',')) return clean.split(',')[0].trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  return parts[parts.length - 1] ?? clean;
}

/** "Radford et al." for multi-author references, surname for single-author ones. */
export function formatAuthorShort(authors: string[]): string {
  const cleaned = authors.map((a) => a.trim()).filter(Boolean);
  const real = cleaned.filter((a) => !/^et al\.?$/i.test(a));
  if (!real.length) return '';
  const fam = familyName(real[0]);
  const hasMore = real.length > 1 || cleaned.some((a) => /^et al\.?$/i.test(a));
  return hasMore ? fam + ' et al.' : fam;
}

export function formatAuthorsFull(authors: string[], fallback = ''): string {
  const cleaned = authors.map((a) => a.trim()).filter(Boolean);
  return cleaned.length ? cleaned.join(', ') : fallback;
}

function initialsOfGiven(given: string): string {
  return given
    .split(/\s+/)
    .filter(Boolean)
    .map((part) =>
      part
        .split('-')
        .map((p) => (p ? p[0].toUpperCase() + '.' : ''))
        .join('-'),
    )
    .filter(Boolean)
    .join(' ');
}

function formatAuthorCitation(name: string): string {
  const clean = name.trim().replace(/^et al\.?$/i, '');
  if (!clean) return '';
  let given = '';
  let family = '';
  if (clean.includes(',')) {
    const [fam, ...rest] = clean.split(',');
    family = fam.trim();
    given = rest.join(' ').trim();
  } else {
    const parts = clean.split(/\s+/).filter(Boolean);
    family = parts.pop() ?? '';
    given = parts.join(' ');
  }
  if (!given) return family;
  return initialsOfGiven(given) + ' ' + family;
}

/** IEEE-like plain-text citation used by "Copy citation". */
export function formatCitation(ref: Pick<Reference, 'authors' | 'title' | 'year' | 'venue' | 'venueShort' | 'type' | 'doi' | 'url'>): string {
  const cleaned = ref.authors.map((a) => a.trim()).filter(Boolean);
  const hadEtAl = cleaned.some((a) => /^et al\.?$/i.test(a));
  const real = cleaned.filter((a) => !/^et al\.?$/i.test(a));
  let authorsPart = 'Anonymous';
  if (real.length) {
    authorsPart = real.slice(0, 3).map(formatAuthorCitation).join(', ');
    if (real.length > 3 || hadEtAl) authorsPart += ', et al.';
  }
  const title = ref.title.trim().replace(/[.]+$/, '');
  const venue = cleanInline(ref.venue) || cleanInline(ref.venueShort);
  let venuePart = '';
  if (venue) {
    if (ref.type === 'journal' || ref.type === 'preprint') venuePart = ', ' + venue;
    else if (ref.type === 'book') venuePart = '. ' + venue;
    else venuePart = ', in ' + venue;
  }
  let result = authorsPart + ', "' + title + '"' + venuePart + (ref.year ? ', ' + ref.year : '') + '.';
  const doi = ref.doi?.trim();
  if (doi) result += ' doi: ' + doi + '.';
  else if (ref.url?.trim()) result += ' ' + ref.url.trim();
  return result;
}

/* ----------------------------- Citation keys ----------------------------- */

export function sanitizeCitationKey(raw: string): string {
  return stripDiacritics(raw)
    .replace(/[^A-Za-z0-9_:\-]/g, '')
    .slice(0, 64);
}

/**
 * Build a BibTeX-style key from the first author's surname (or the title seed)
 * plus the publication year: e.g. "radford2021".
 */
export function generateCitationKey(authors: string[], year: number | string, seed?: string): string {
  const yearDigits = String(year ?? '').replace(/[^0-9]/g, '');
  const real = authors.map((a) => a.trim()).filter((a) => a && !/^et al\.?$/i.test(a));
  const fromAuthor = real.length ? stripDiacritics(familyName(real[0])).replace(/[^A-Za-z0-9]/g, '') : '';
  let base = fromAuthor;
  if (!base && seed) {
    const firstWord = seed.trim().split(/\s+/).filter(Boolean)[0] ?? '';
    base = stripDiacritics(firstWord).replace(/[^A-Za-z0-9]/g, '');
  }
  return (base.toLowerCase() || 'ref') + yearDigits;
}

/** Append a letter suffix (a, b, c, ...) when the key is already taken. */
export function ensureUniqueKey(base: string, existingKeys: string[]): string {
  const cleanBase = sanitizeCitationKey(base) || 'ref';
  const taken = new Set(existingKeys.map((k) => k.toLowerCase()));
  if (!taken.has(cleanBase.toLowerCase())) return cleanBase;
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  for (let i = 0; i < letters.length; i += 1) {
    const candidate = cleanBase + letters[i];
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  let n = 2;
  while (taken.has((cleanBase + '-' + n).toLowerCase())) n += 1;
  return cleanBase + '-' + n;
}

/* ----------------------------- BibTeX ----------------------------- */

export interface BibtexInput {
  key: string;
  title: string;
  authors: string[];
  year: number;
  venue: string;
  venueShort?: string;
  type: ReferenceType;
  tags?: string[];
  doi?: string;
  url?: string;
}

export function generateBibtex(input: BibtexInput): string {
  const fields: Array<[string, string]> = [];
  const authors = input.authors.map((a) => cleanInline(a)).filter(Boolean);
  if (authors.length) fields.push(['author', authors.join(' and ')]);
  fields.push(['title', cleanInline(input.title)]);

  const venue = cleanInline(input.venue);
  let entry = REFERENCE_ENTRY_TYPES[input.type] ?? 'misc';
  if (input.type === 'conference' || input.type === 'workshop') {
    entry = 'inproceedings';
    if (venue) fields.push(['booktitle', venue]);
  } else if (input.type === 'journal') {
    entry = 'article';
    if (venue) fields.push(['journal', venue]);
  } else if (input.type === 'book') {
    entry = 'book';
    if (venue) fields.push(['publisher', venue]);
  } else {
    entry = 'misc';
    if (venue) fields.push(['howpublished', venue]);
  }
  if (input.year) fields.push(['year', String(input.year)]);
  if (input.doi?.trim()) fields.push(['doi', cleanInline(input.doi)]);
  if (input.url?.trim()) fields.push(['url', cleanInline(input.url)]);
  const keywords = (input.tags ?? []).map((tag) => cleanInline(tag)).filter(Boolean);
  if (keywords.length) fields.push(['keywords', keywords.join(', ')]);

  const width = Math.max(...fields.map(([name]) => name.length));
  const body = fields
    .map(([name, value], index) => '  ' + name.padEnd(width) + ' = {' + value + '}' + (index < fields.length - 1 ? ',' : ''))
    .join('\n');
  return '@' + entry + '{' + input.key + ',\n' + body + '\n}';
}

export function effectiveBibtex(ref: Reference): string {
  const stored = ref.bibtex?.trim();
  if (stored) return stored;
  return generateBibtex({
    key: ref.key,
    title: ref.title,
    authors: ref.authors,
    year: ref.year,
    venue: ref.venue,
    venueShort: ref.venueShort,
    type: ref.type,
    tags: ref.tags,
    doi: ref.doi,
    url: ref.url,
  });
}

export function bibtexEntryType(ref: Reference): string {
  const stored = ref.bibtex?.trim();
  if (stored) {
    const match = stored.match(/@([A-Za-z]+)\s*\{/);
    if (match) return match[1].toLowerCase();
  }
  return REFERENCE_ENTRY_TYPES[ref.type] ?? 'misc';
}

/* ----------------------------- Links ----------------------------- */

export function doiHref(doi?: string): string | null {
  const clean = doi?.trim();
  if (!clean) return null;
  if (/^https?:\/\//i.test(clean)) return clean;
  const bare = clean.replace(/^doi:\s*/i, '').replace(/^https?:\/\/doi\.org\//i, '');
  return 'https://doi.org/' + encodeURI(bare);
}

export function safeExternalUrl(url?: string): string | null {
  const clean = url?.trim();
  if (!clean || !/^https?:\/\//i.test(clean)) return null;
  return clean;
}

export function formatRefSourceLabel(ref: Reference, anonymous = 'Anon.'): string {
  const short = formatAuthorShort(ref.authors) || anonymous;
  const venueShort = ref.venueShort?.trim();
  return venueShort ? short + ' (' + venueShort + ' ' + ref.year + ')' : short + ' (' + ref.year + ')';
}

/* ----------------------------- Filtering & sorting ----------------------------- */

export function matchesReference(ref: Reference, query: string): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const haystack = [
    ref.title,
    ref.authors.join(' '),
    ref.venue,
    ref.venueShort,
    ref.tags.join(' '),
    ref.abstract,
    ref.key,
    ref.doi ?? '',
    ref.url ?? '',
  ]
    .join(' ')
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

export function sortReferences(refs: Reference[], sort: LibrarySort): Reference[] {
  const list = [...refs];
  switch (sort) {
    case 'added':
      list.sort((a, b) => timestamp(b.addedAt) - timestamp(a.addedAt) || a.title.localeCompare(b.title));
      break;
    case 'year':
      list.sort((a, b) => b.year - a.year || a.title.localeCompare(b.title));
      break;
    case 'title':
      list.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
      break;
    case 'recent':
    default:
      list.sort(
        (a, b) =>
          timestamp(b.lastReadAt ?? b.addedAt) - timestamp(a.lastReadAt ?? a.addedAt) ||
          timestamp(b.addedAt) - timestamp(a.addedAt) ||
          a.title.localeCompare(b.title),
      );
      break;
  }
  return list;
}

export function filterReferences(refs: Reference[], filters: LibraryFilters): Reference[] {
  const status: StatusFilter = filters.status;
  const tag = filters.tag;
  const filtered = refs.filter(
    (ref) =>
      (status === 'all' || ref.status === status) &&
      (tag === null || ref.tags.includes(tag)) &&
      matchesReference(ref, filters.query),
  );
  return sortReferences(filtered, filters.sort);
}

export function collectTags(refs: Reference[]): string[] {
  const counts = new Map<string, number>();
  for (const ref of refs) {
    for (const tag of ref.tags) {
      const clean = normalizeTag(tag);
      if (!clean) continue;
      counts.set(clean, (counts.get(clean) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag]) => tag);
}

export function matchesTerm(term: Term, query: string): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const abbr = term.abbr && term.abbr !== '—' ? term.abbr : '';
  const haystack = [term.zh, term.en, abbr, term.sourcePaper, term.note ?? ''].join(' ').toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

export function filterTerms(terms: Term[], query: string, status: TermStatusFilter): Term[] {
  return terms.filter((term) => (status === 'all' || term.status === status) && matchesTerm(term, query));
}

export function termLabel(term: Pick<Term, 'zh' | 'en'>): string {
  return term.zh.trim() || term.en.trim() || '—';
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const latin = trimmed.match(/[A-Za-z0-9][A-Za-z0-9'’\-]*/g)?.length ?? 0;
  const cjk = trimmed.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
  return latin + cjk;
}

/* ----------------------------- Clipboard ----------------------------- */

export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    if (typeof document === 'undefined') return false;
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-9999px';
    area.style.left = '-9999px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.focus();
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/* ----------------------------- V0.4 literature knowledge base ----------------------------- */

export const literatureTextStatusVariant: Record<LiteratureTextStatus, BadgeVariant> = {
  ok: 'ok',
  'needs-ocr': 'warn',
  unavailable: 'danger',
  extracting: 'info',
};

export function formatSha256Short(sha256: string | undefined | null, length = 12): string {
  const clean = (sha256 ?? '').trim();
  if (!clean) return '—';
  return clean.length > length ? clean.slice(0, length) + '…' : clean;
}

/** Parse a comma/semicolon/newline separated alias list into unique, trimmed entries. */
export function parseAliasesInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const piece of raw.split(/[,，;；\n]+/)) {
    const value = cleanInline(piece);
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

export function clampPage(page: number, total: number): number {
  const max = Math.max(1, Math.floor(total) || 1);
  const value = Math.floor(Number(page) || 1);
  return Math.min(max, Math.max(1, value));
}

export function formatConfidencePercent(confidence: number | undefined | null): string | null {
  if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence <= 0) return null;
  const value = Math.round(Math.min(1, Math.max(0, confidence)) * 100);
  return value + '%';
}

export function truncateText(text: string, max = 160): string {
  const clean = cleanInline(text);
  if (clean.length <= max) return clean;
  return clean.slice(0, Math.max(1, max - 1)).trimEnd() + '…';
}

/** Trigger a client-side download for generated text (CSV/JSON export). */
export function downloadTextFile(filename: string, content: string, mime: string): void {
  if (typeof document === 'undefined') return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename || 'download.txt';
  anchor.style.position = 'fixed';
  anchor.style.opacity = '0';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* ignore revoke failures */
    }
  }, 1500);
}

export const TERM_REVIEW_STATUSES: TermReviewStatus[] = ['pending', 'approved', 'rejected', 'merged'];
