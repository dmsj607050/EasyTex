import { ArrowRight, BookOpen, Info, SearchX } from 'lucide-react';
import { Badge, Button, EmptyState } from '@/components/ui';
import { useI18n } from '@/i18n';
import { navigateTo } from '@/lib/navigation';
import type { Reference } from '@/types';
import { ActionLink, DashboardPanel, PanelFooter, PanelHeader } from './Panel';
import { READING_STATUS_META, authorsLabel, sortReferences } from '../helpers';

interface LiteraturePanelProps {
  /** References after the in-project filter (or all project references when not searching). */
  references: Reference[];
  allReferences: Reference[];
  searching: boolean;
  searchQuery: string;
  onClearSearch: () => void;
}

export function LiteraturePanel({
  references,
  allReferences,
  searching,
  searchQuery,
  onClearSearch,
}: LiteraturePanelProps) {
  const { t, isZh } = useI18n();
  const sorted = sortReferences(references);
  const top = sorted.slice(0, 4);
  const total = allReferences.length;
  const matched = references.length;
  const cited = references.filter((ref) => ref.status === 'cited').length;

  return (
    <DashboardPanel data-testid="dashboard-recent-lit">
      <PanelHeader
        icon={BookOpen}
        tone="teal"
        title={t('dashboard.lit.title')}
        meta={
          searching
            ? t('dashboard.lit.metaMatched', { matched, total })
            : t('dashboard.lit.meta', { total })
        }
        demo={t('dashboard.lit.demo')}
        demoTooltip={t('dashboard.demo.tooltip')}
        action={
          <ActionLink
            iconRight={ArrowRight}
            onClick={() => navigateTo('literature')}
            data-testid="dashboard-lit-view-all"
          >
            {t('dashboard.lit.viewAll')}
          </ActionLink>
        }
      />

      {total === 0 ? (
        <EmptyState
          compact
          icon={BookOpen}
          title={t('dashboard.lit.empty')}
          description={t('dashboard.lit.emptyHint')}
          className="mx-4 my-4"
          action={
            <Button
              size="xs"
              variant="secondary"
              iconRight={ArrowRight}
              onClick={() => navigateTo('literature')}
              data-testid="dashboard-lit-empty-open"
            >
              {t('dashboard.lit.openLibrary')}
            </Button>
          }
        />
      ) : matched === 0 && searching ? (
        <EmptyState
          compact
          icon={SearchX}
          title={t('dashboard.lit.emptySearch')}
          description={t('dashboard.lit.emptySearchDesc', { query: searchQuery })}
          className="mx-4 my-4"
          action={
            <Button size="xs" variant="secondary" onClick={onClearSearch}>
              {t('dashboard.filter.clearSearch')}
            </Button>
          }
        />
      ) : (
        <ul className="flex-1 divide-y divide-line-soft">
          {top.map((ref) => {
            const status = READING_STATUS_META[ref.status];
            const authors = authorsLabel(ref, isZh, t);
            const tags = ref.tags.slice(0, 2);
            return (
              <li key={ref.id}>
                <button
                  type="button"
                  onClick={() => navigateTo('literature')}
                  data-testid={'dashboard-lit-' + ref.id}
                  aria-label={t('dashboard.lit.rowAria', { title: ref.title })}
                  className="group flex w-full flex-col gap-1 px-4 py-2.5 text-left transition-colors hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="line-clamp-2 text-[12.5px] font-medium leading-snug text-ink transition-colors group-hover:text-accent">
                      {ref.title}
                    </span>
                    <Badge variant={status.variant} size="xs" dot className="mt-[1px]">
                      {t(status.key)}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[10px] leading-snug text-muted">
                    {authors ? (
                      <>
                        <span className="max-w-full truncate">{authors}</span>
                        <span className="text-faint" aria-hidden="true">·</span>
                      </>
                    ) : null}
                    <span>
                      {ref.venueShort} {ref.year}
                    </span>
                    {tags.map((tag) => (
                      <span
                        key={tag}
                        className="inline-flex h-[17px] items-center rounded-sm bg-surface-2 px-1.5 text-[9.5px] leading-none text-faint"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {top.length > 0 ? (
        <PanelFooter>
          <span className="inline-flex items-start gap-1.5">
            <Info className="mt-[1px] h-3 w-3 shrink-0" aria-hidden="true" />
            <span>{t('dashboard.lit.footerNote')}</span>
          </span>
          <span className="shrink-0 tabular-nums text-muted">
            {searching
              ? t('dashboard.lit.matchedShown', { shown: top.length, matched })
              : t('dashboard.progress.referencesSub', { count: cited })}
          </span>
        </PanelFooter>
      ) : null}
    </DashboardPanel>
  );
}
