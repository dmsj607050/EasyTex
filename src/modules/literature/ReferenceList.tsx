import { Paperclip, RotateCcw, SearchX } from 'lucide-react';
import { Badge, Button, EmptyState } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import type { Reference } from '@/types';
import { formatAuthorShort, readingStatusVariant } from './utils';

interface ReferenceListProps {
  refs: Reference[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onResetFilters: () => void;
}

export function ReferenceList({ refs, selectedId, onSelect, onResetFilters }: ReferenceListProps) {
  const { t } = useI18n();

  return (
    <div data-testid="lit-list" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {refs.length === 0 ? (
        <div className="p-4">
          <EmptyState
            compact
            icon={SearchX}
            title={t('literature.library.emptyFilteredTitle')}
            description={t('literature.library.emptyFilteredDesc')}
            action={
              <Button variant="secondary" size="sm" icon={RotateCcw} onClick={onResetFilters}>
                {t('literature.library.clearFilters')}
              </Button>
            }
          />
        </div>
      ) : (
        <ul role="list" aria-label={t('literature.library.listAria')} className="divide-y divide-line-soft">
          {refs.map((ref) => {
            const selected = ref.id === selectedId;
            const authorShort = formatAuthorShort(ref.authors);
            return (
              <li key={ref.id}>
                <button
                  type="button"
                  data-testid={`lit-item-${ref.id}`}
                  aria-label={t('literature.library.itemAria', { title: ref.title })}
                  aria-current={selected ? 'true' : undefined}
                  onClick={() => onSelect(ref.id)}
                  className={cn(
                    'group relative flex min-h-[76px] w-full flex-col justify-center border-l-2 px-3.5 py-2.5 text-left transition-colors duration-100',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70',
                    selected
                      ? 'border-l-accent bg-accent-softer'
                      : 'border-l-transparent hover:bg-surface-2/55',
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <h3
                      className={cn(
                        'line-clamp-2 text-[12.5px] font-medium leading-[1.45] tracking-[-0.005em]',
                        selected ? 'text-ink' : 'text-ink-2 group-hover:text-ink',
                      )}
                      title={ref.title}
                    >
                      {ref.title}
                    </h3>
                    <Badge variant={readingStatusVariant[ref.status]} size="xs" className="mt-0.5">
                      {t(`literature.readingStatus.${ref.status}`)}
                    </Badge>
                  </div>

                  <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[11px] text-muted">
                    <span className="min-w-0 truncate">
                      {authorShort ? (
                        <>
                          {authorShort} <span className="text-faint">·</span>{' '}
                        </>
                      ) : null}
                      {ref.year}
                    </span>
                    <span className="ml-auto inline-flex max-w-[48%] shrink-0 items-center gap-1">
                      {ref.pdfName ? (
                        <Paperclip className="h-3 w-3 shrink-0 text-faint" aria-hidden="true" />
                      ) : null}
                      <span
                        className="truncate rounded-sm border border-line bg-surface-2 px-1.5 py-px text-[10px] font-medium leading-[16px] text-ink-2"
                        title={ref.venue || undefined}
                      >
                        {ref.venueShort || ref.venue || '—'}
                      </span>
                    </span>
                  </div>

                  {ref.tags.length > 0 ? (
                    <div className="mt-1.5 flex min-w-0 items-center gap-1 overflow-hidden">
                      {ref.tags.slice(0, 2).map((tag) => (
                        <span
                          key={tag}
                          className="max-w-[104px] truncate rounded-sm bg-surface-2 px-1.5 py-px text-[10px] leading-[16px] text-muted"
                        >
                          {tag}
                        </span>
                      ))}
                      {ref.tags.length > 2 ? (
                        <span className="shrink-0 text-[10px] leading-[16px] text-faint">
                          {t('literature.library.tagsMore', { count: ref.tags.length - 2 })}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
