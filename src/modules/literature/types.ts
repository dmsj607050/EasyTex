import type { ReadingStatus, ReferenceType, TermStatus } from '@/types';

export type WorkspaceTab = 'library' | 'terms';
export type ReaderTab = 'reading' | 'notes' | 'bibtex';
export type LibrarySort = 'recent' | 'added' | 'year' | 'title';
export type StatusFilter = 'all' | ReadingStatus;
export type TermStatusFilter = 'all' | TermStatus;

export interface LibraryFilters {
  query: string;
  status: StatusFilter;
  tag: string | null;
  sort: LibrarySort;
}

export const DEFAULT_LIBRARY_FILTERS: LibraryFilters = {
  query: '',
  status: 'all',
  tag: null,
  sort: 'recent',
};

export interface RefFormValues {
  title: string;
  authors: string[];
  year: number;
  venue: string;
  venueShort: string;
  type: ReferenceType;
  tags: string[];
  abstract: string;
  notes: string;
  doi?: string;
  url?: string;
  key: string;
  bibtex: string;
}

export interface TermFormValues {
  zh: string;
  en: string;
  abbr: string;
  sourcePaper: string;
  sourceRefId: string;
  note: string;
  status: TermStatus;
}
