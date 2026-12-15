import { RotateCcw, Search, Star, X } from 'lucide-react';
import type { CcfRank } from '@/types';
import type { VenueSort } from '@/services/venues';
import { Button } from '@/components/ui';
import { useI18n } from '@/i18n';
import { fieldLabel } from '@/data/taxonomy';
import { cn } from '@/lib/cn';

interface VenueFilterBarProps {
  search: string;
  onSearch: (value: string) => void;
  ccf: CcfRank | 'all';
  onCcf: (value: CcfRank | 'all') => void;
  field: string | 'all';
  onField: (value: string | 'all') => void;
  fieldsPresent: string[];
  sort: VenueSort;
  onSort: (value: VenueSort) => void;
  favoritesOnly: boolean;
  onToggleFavorites: () => void;
  onReset: () => void;
  dirty: boolean;
  shown: number;
  total: number;
  favCount: number;
}

const CCF_OPTIONS: Array<CcfRank | 'all'> = ['all', 'A', 'B', 'C', 'N/A'];
const SORTS: VenueSort[] = ['match', 'deadline', 'ccf', 'name'];

/** Shared search + filter bar for the Conferences and Journals tabs. */
export function VenueFilterBar({
  search,
  onSearch,
  ccf,
  onCcf,
  field,
  onField,
  fieldsPresent,
  sort,
  onSort,
  favoritesOnly,
  onToggleFavorites,
  onReset,
  dirty,
  shown,
  total,
  favCount,
}: VenueFilterBarProps) {
  const { t, locale } = useI18n();

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="relative min-w-[190px] flex-1 basis-[220px]">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint"
            aria-hidden="true"
          />
          <input
            type="text"
            data-testid="venue-search"
            value={search}
            onChange={(event) => onSearch(event.target.value)}
            placeholder={t('venue.search.placeholder')}
            aria-label={t('venue.search.aria')}
            autoComplete="off"
            spellCheck={false}
            className="input-base h-8 pl-8 pr-8"
          />
          {search ? (
            <button
              type="button"
              data-testid="venue-search-clear"
              aria-label={t('venue.search.clear')}
              title={t('venue.search.clear')}
              onClick={() => onSearch('')}
              className="absolute right-1.5 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <select
          data-testid="venue-ccf-filter"
          aria-label={t('venue.filter.ccf')}
          value={ccf}
          onChange={(event) => onCcf(event.target.value as CcfRank | 'all')}
          className="select-base h-8"
        >
          {CCF_OPTIONS.map((option) => (
            <option key={option} value={option}>
              {option === 'all' ? t('venue.filter.ccfAll') : `${t('venue.ccf')} ${option}`}
            </option>
          ))}
        </select>

        <select
          data-testid="venue-field-filter"
          aria-label={t('venue.filter.field')}
          value={field}
          onChange={(event) => onField(event.target.value)}
          className="select-base h-8 max-w-[190px]"
        >
          <option value="all">{t('venue.filter.fieldAll')}</option>
          {fieldsPresent.map((id) => (
            <option key={id} value={id}>
              {fieldLabel(id, locale)}
            </option>
          ))}
        </select>

        <select
          data-testid="venue-sort"
          aria-label={t('venue.filter.sort')}
          value={sort}
          onChange={(event) => onSort(event.target.value as VenueSort)}
          className="select-base h-8"
        >
          {SORTS.map((option) => (
            <option key={option} value={option}>
              {t(`venue.filter.sort.${option}`)}
            </option>
          ))}
        </select>

        <Button
          size="sm"
          variant="outline"
          data-testid="venue-fav-only"
          aria-pressed={favoritesOnly}
          active={favoritesOnly}
          icon={Star}
          onClick={onToggleFavorites}
          className={cn('h-8', favoritesOnly && 'border-warn/35 bg-warn-soft text-warn hover:border-warn/45 hover:bg-warn-soft')}
        >
          {t('venue.filter.favOnly')}
          {favCount > 0 ? <span className="ml-0.5 tabular-nums text-[10.5px] opacity-70">{favCount}</span> : null}
        </Button>

        <Button
          size="sm"
          variant="ghost"
          icon={RotateCcw}
          data-testid="venue-filter-reset"
          onClick={onReset}
          disabled={!dirty}
          className="h-8"
        >
          {t('venue.filter.reset')}
        </Button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-muted">
        <span data-testid="venue-result-count" aria-live="polite">
          {t('venue.result.count', { shown, total })}
        </span>
        {favoritesOnly ? (
          <span className="text-[11px] text-warn">{t('venue.result.favCount', { count: favCount })}</span>
        ) : null}
      </div>
    </div>
  );
}
