import { useRef } from 'react';
import { Search, X } from 'lucide-react';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';

interface ProjectFilterBarProps {
  query: string;
  onChange: (value: string) => void;
  onClear: () => void;
  counts: { tasks: number; refs: number; exps: number; total: number };
}

/**
 * Lightweight in-project filter for tasks, literature and experiments.
 * Independent from the global command palette / top-bar search.
 */
export function ProjectFilterBar({ query, onChange, onClear, counts }: ProjectFilterBarProps) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const trimmed = query.trim();
  const active = trimmed.length > 0;

  const handleClear = () => {
    onClear();
    inputRef.current?.focus();
  };

  return (
    <div
      data-testid="dashboard-filter-bar"
      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-surface/80 px-3 py-2.5 shadow-sm"
    >
      <div className="relative min-w-0 flex-1 basis-[210px] max-w-[360px]">
        <Search
          className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint"
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          type="text"
          role="searchbox"
          value={query}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              handleClear();
            }
          }}
          placeholder={t('dashboard.filter.placeholder')}
          aria-label={t('dashboard.filter.aria')}
          data-testid="dashboard-search"
          autoComplete="off"
          spellCheck={false}
          maxLength={80}
          className="input-base h-8 w-full min-w-0 pl-8 pr-8 text-[12px]"
        />
        {active ? (
          <button
            type="button"
            onClick={handleClear}
            aria-label={t('dashboard.filter.clear')}
            title={t('dashboard.filter.clear')}
            data-testid="dashboard-search-clear"
            className="absolute right-1.5 top-1/2 grid h-5 w-5 -translate-y-1/2 place-items-center rounded-sm text-faint transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-1 basis-[200px] items-center gap-2">
        {active ? (
          <p
            aria-live="polite"
            data-testid="dashboard-search-summary"
            className={cn(
              'min-w-0 text-[11px] leading-snug',
              counts.total > 0 ? 'text-muted' : 'text-warn',
            )}
          >
            {counts.total > 0
              ? t('dashboard.filter.summary', {
                  count: counts.total,
                  tasks: counts.tasks,
                  refs: counts.refs,
                  exps: counts.exps,
                })
              : t('dashboard.filter.noMatches', { query: trimmed })}
          </p>
        ) : (
          <p className="min-w-0 text-[10.5px] leading-snug text-faint">{t('dashboard.filter.hint')}</p>
        )}
      </div>
    </div>
  );
}
