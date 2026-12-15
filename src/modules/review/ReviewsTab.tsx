import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowUpRight,
  FileCheck2,
  FileText,
  Filter,
  History,
  Info,
  MessagesSquare,
  Quote,
  Users,
} from 'lucide-react';
import type { ReviewComment, ReviewStatus, Submission, Task } from '@/types';
import { useI18n } from '@/i18n';
import { navigateTo } from '@/lib/navigation';
import { cn } from '@/lib/cn';
import { Badge, Button, EmptyState } from '@/components/ui';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { toastSuccess } from '@/store/useToastStore';
import { ReviewCommentDetail } from './ReviewCommentDetail';
import {
  REVIEW_STATUSES,
  buildMarkers,
  localizedCommentBody,
  localizeReviewerRole,
  reviewStatusVariant,
  severityVariant,
  sortReviewers,
  type ReviewTabId,
} from './reviewUtils';

interface ReviewsTabProps {
  submission: Submission;
  comments: ReviewComment[];
  tasks: Task[];
  onGoToTab: (tab: ReviewTabId) => void;
}

type StatusFilter = 'all' | ReviewStatus;

interface FilterChipProps {
  active: boolean;
  label: string;
  count: number;
  testId: string;
  onClick: () => void;
}

function FilterChip({ active, label, count, testId, onClick }: FilterChipProps) {
  return (
    <button
      type="button"
      aria-pressed={active}
      data-testid={testId}
      onClick={onClick}
      className={cn(
        'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
        active
          ? 'border-accent-line bg-accent-soft text-accent'
          : 'border-line bg-surface text-muted hover:border-line-strong hover:text-ink',
      )}
    >
      {label}
      <span className={cn('text-[10px] tabular-nums', active ? 'text-accent/80' : 'text-faint')}>{count}</span>
    </button>
  );
}

function reviewerSlug(reviewer: string): string {
  return reviewer.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'reviewer';
}

export function ReviewsTab({ submission, comments, tasks, onGoToTab }: ReviewsTabProps) {
  const { locale, t, isZh } = useI18n();
  const updateReviewComment = useProjectStore((state) => state.updateReviewComment);
  const reduceMotion = useAppStore((state) => state.settings.reduceMotion);

  const submissionComments = useMemo(
    () => comments.filter((comment) => comment.submissionId === submission.id),
    [comments, submission.id],
  );
  const markers = useMemo(() => buildMarkers(submissionComments), [submissionComments]);
  const reviewers = useMemo(() => sortReviewers(submissionComments), [submissionComments]);

  const [reviewerFilter, setReviewerFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(submissionComments[0]?.id ?? null);

  const listRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);

  const activeReviewer = reviewerFilter === 'all' || reviewers.includes(reviewerFilter) ? reviewerFilter : 'all';
  const activeStatus: StatusFilter = statusFilter;

  const byReviewer = useMemo(
    () =>
      submissionComments.filter(
        (comment) => activeReviewer === 'all' || comment.reviewer === activeReviewer,
      ),
    [submissionComments, activeReviewer],
  );
  const filtered = useMemo(
    () => byReviewer.filter((comment) => activeStatus === 'all' || comment.status === activeStatus),
    [byReviewer, activeStatus],
  );

  const filtersActive = activeReviewer !== 'all' || activeStatus !== 'all';

  useEffect(() => {
    if (filtered.length === 0) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (!selectedId || !filtered.some((comment) => comment.id === selectedId)) {
      setSelectedId(filtered[0].id);
    }
  }, [filtered, selectedId]);

  const selected = filtered.find((comment) => comment.id === selectedId) ?? null;
  const linkedTasks = selected
    ? tasks.filter((task) => task.reviewCommentId === selected.id)
    : [];

  const scrollDetailIntoView = () => {
    requestAnimationFrame(() => {
      const detail = detailRef.current;
      if (!detail) return;
      const rect = detail.getBoundingClientRect();
      const visible = rect.top >= 0 && rect.top < window.innerHeight - 80;
      if (!visible) {
        detail.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'nearest' });
      }
    });
  };

  const selectComment = (id: string, focusItem = false) => {
    setSelectedId(id);
    if (focusItem) {
      requestAnimationFrame(() => {
        const node = listRef.current?.querySelector<HTMLElement>('[data-comment-id="' + id + '"]');
        node?.focus();
      });
    }
    scrollDetailIntoView();
  };

  const clearFilters = () => {
    setReviewerFilter('all');
    setStatusFilter('all');
  };

  const handleListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (filtered.length === 0) return;
    const currentIndex = filtered.findIndex((comment) => comment.id === selectedId);
    let nextIndex = currentIndex;
    if (event.key === 'ArrowDown') nextIndex = Math.min(filtered.length - 1, currentIndex + 1);
    else if (event.key === 'ArrowUp') nextIndex = Math.max(0, currentIndex - 1);
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = filtered.length - 1;
    else return;
    event.preventDefault();
    const next = filtered[nextIndex < 0 ? 0 : nextIndex];
    if (next) selectComment(next.id, true);
  };

  const handleStatusChange = (comment: ReviewComment, status: ReviewStatus) => {
    updateReviewComment(comment.id, { status });
    toastSuccess(
      t('review.detail.statusChanged'),
      t('review.detail.statusChangedDesc', { status: t('review.commentStatus.' + status) }),
    );
  };

  const handleSaveResponse = (comment: ReviewComment, response: string) => {
    updateReviewComment(comment.id, { response });
    toastSuccess(t('review.detail.savedToast'), t('review.detail.savedToastDesc'));
  };

  const statusCounts: Record<StatusFilter, number> = {
    all: byReviewer.length,
    open: 0,
    in_progress: 0,
    addressed: 0,
    deferred: 0,
  };
  for (const status of REVIEW_STATUSES) {
    statusCounts[status] = byReviewer.filter((comment) => comment.status === status).length;
  }

  const acCard =
    submission.metaReview || submission.decisionNote ? (
      <section data-testid="review-ac-card" className="panel-card mt-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="eyebrow inline-flex items-center gap-1.5">
            <FileText className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            {t('review.ac.title')}
          </span>
          <Badge variant="warn" size="xs" dot>
            {t('review.ac.simulated')}
          </Badge>
        </div>
        <div className="rv-ac-grid mt-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-2">
              <Quote className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              {t('review.ac.meta')}
            </div>
            <p className="mt-1.5 break-words font-serif text-[12.5px] leading-[1.75] text-ink-2">
              {submission.metaReview ?? t('review.ac.empty')}
            </p>
          </div>
          <div className="min-w-0 rounded-md border border-line bg-surface-2/50 p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-2">
              <FileCheck2 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              {t('review.ac.decision')}
            </div>
            <p className="mt-1.5 break-words text-[12px] leading-relaxed text-muted">
              {submission.decisionNote ?? t('review.ac.empty')}
            </p>
          </div>
        </div>
      </section>
    ) : null;

  if (submissionComments.length === 0) {
    return (
      <div className="mt-3">
        <EmptyState
          icon={MessagesSquare}
          title={t('review.empty.title')}
          description={t('review.empty.desc', { status: t('review.subStatus.' + submission.status) })}
          action={
            <>
              <Button
                data-testid="review-empty-timeline"
                variant="primary"
                size="sm"
                icon={History}
                onClick={() => onGoToTab('revisions')}
              >
                {t('review.empty.timeline')}
              </Button>
              <Button
                data-testid="review-empty-venue"
                variant="secondary"
                size="sm"
                icon={ArrowUpRight}
                onClick={() => navigateTo('venue')}
              >
                {t('review.empty.venue')}
              </Button>
            </>
          }
        />
        <p className="mt-2.5 flex items-start gap-1.5 px-1 text-[10.5px] leading-relaxed text-faint">
          <Info className="mt-[1px] h-3 w-3 shrink-0" aria-hidden="true" />
          {t('review.empty.demo')}
        </p>
        {acCard}
      </div>
    );
  }

  return (
    <div className="mt-3">
      {/* Filters */}
      <div className="panel-card p-3">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <span className="inline-flex w-[68px] shrink-0 items-center gap-1.5 text-[10.5px] font-medium text-faint">
              <Users className="h-3 w-3" aria-hidden="true" />
              {t('review.filter.reviewer')}
            </span>
            <div
              role="group"
              aria-label={t('review.filter.reviewerAria')}
              className="flex flex-wrap items-center gap-1"
            >
              <FilterChip
                active={activeReviewer === 'all'}
                label={t('review.filter.all')}
                count={submissionComments.length}
                testId="review-filter-reviewer-all"
                onClick={() => setReviewerFilter('all')}
              />
              {reviewers.map((reviewer) => (
                <FilterChip
                  key={reviewer}
                  active={activeReviewer === reviewer}
                  label={reviewer}
                  count={submissionComments.filter((comment) => comment.reviewer === reviewer).length}
                  testId={'review-filter-reviewer-' + reviewerSlug(reviewer)}
                  onClick={() => setReviewerFilter(reviewer)}
                />
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <span className="inline-flex w-[68px] shrink-0 items-center gap-1.5 text-[10.5px] font-medium text-faint">
              <Filter className="h-3 w-3" aria-hidden="true" />
              {t('review.filter.status')}
            </span>
            <div
              role="group"
              aria-label={t('review.filter.statusAria')}
              className="flex flex-wrap items-center gap-1"
            >
              <FilterChip
                active={activeStatus === 'all'}
                label={t('review.filter.all')}
                count={statusCounts.all}
                testId="review-filter-status-all"
                onClick={() => setStatusFilter('all')}
              />
              {REVIEW_STATUSES.map((status) => (
                <FilterChip
                  key={status}
                  active={activeStatus === status}
                  label={t('review.commentStatus.' + status)}
                  count={statusCounts[status]}
                  testId={'review-filter-status-' + status}
                  onClick={() => setStatusFilter(status)}
                />
              ))}
            </div>
            <span
              data-testid="review-filter-summary"
              className="ml-auto text-[10.5px] tabular-nums text-faint"
              aria-live="polite"
            >
              {t('review.filter.count', { shown: filtered.length, total: submissionComments.length })}
            </span>
          </div>
        </div>
      </div>

      {/* Master-detail */}
      <div className="rv-master-detail mt-3">
        <div className="rv-list-col">
        <div
          ref={listRef}
          data-testid="review-list"
          role="group"
          aria-label={t('review.list.aria')}
          title={t('review.list.keyboardHint')}
          onKeyDown={handleListKeyDown}
          className="rv-list"
        >
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-3 py-7 text-center">
              <div className="flex h-8 w-8 items-center justify-center rounded-md border border-line bg-surface-2 text-muted">
                <Filter className="h-3.5 w-3.5" aria-hidden="true" />
              </div>
              <div>
                <p className="text-[12px] font-medium text-ink-2">{t('review.list.emptyTitle')}</p>
                <p className="mt-1 text-[11px] leading-relaxed text-muted">{t('review.list.emptyDesc')}</p>
              </div>
              <Button size="xs" variant="secondary" onClick={clearFilters}>
                {t('review.filter.clear')}
              </Button>
            </div>
          ) : (
            filtered.map((comment) => {
              const isSelected = comment.id === selectedId;
              const role = localizeReviewerRole(comment.reviewerRole, locale);
              const marker = markers[comment.id] ?? comment.id;
              const body = localizedCommentBody(comment, locale);
              const reviewerNum = comment.reviewer.match(/(\d+)/)?.[1];
              return (
                <button
                  key={comment.id}
                  type="button"
                  data-comment-id={comment.id}
                  data-testid={'review-comment-' + comment.id}
                  aria-current={isSelected ? 'true' : undefined}
                  onClick={() => selectComment(comment.id)}
                  className={cn(
                    'block w-full border-b border-l-2 px-3 py-2.5 text-left transition-colors last:border-b-0',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70',
                    isSelected
                      ? 'border-l-accent bg-accent-softer'
                      : 'border-l-transparent hover:bg-surface-2/70',
                  )}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={cn(
                        'flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[4px] border text-[9px] font-semibold',
                        isSelected
                          ? 'border-accent-line bg-accent-soft text-accent'
                          : 'border-line bg-surface-2 text-ink-2',
                      )}
                      aria-hidden="true"
                    >
                      {'R' + (reviewerNum ?? '')}
                    </span>
                    <span className="truncate text-[11.5px] font-semibold text-ink">{comment.reviewer}</span>
                    {role ? (
                      <span className="truncate text-[10.5px] text-muted">· {role}</span>
                    ) : null}
                    <Badge variant={severityVariant(comment.severity)} size="xs" className="ml-auto">
                      {t('review.severity.' + comment.severity)}
                    </Badge>
                  </div>
                  <p className="mt-1.5 line-clamp-2 break-words text-[11.5px] leading-[1.55] text-ink-2">
                    {body}
                  </p>
                  <div className="mt-1.5 flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-[10px] text-muted">
                      {t('review.category.' + comment.category)}
                    </span>
                    <Badge variant={reviewStatusVariant(comment.status)} size="xs">
                      {t('review.commentStatus.' + comment.status)}
                    </Badge>
                    <span className="ml-auto inline-flex shrink-0 items-center gap-1.5">
                      {comment.quote ? (
                        <span
                          title={t('review.list.hasQuote')}
                          aria-label={t('review.list.hasQuote')}
                          className="text-faint"
                        >
                          <Quote className="h-3 w-3" aria-hidden="true" />
                        </span>
                      ) : null}
                      <span className="mono text-[9.5px] text-faint">{marker}</span>
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
        </div>

        <div ref={detailRef} data-testid="review-detail" className="min-w-0">
          {selected ? (
            <ReviewCommentDetail
              key={selected.id}
              comment={selected}
              marker={markers[selected.id] ?? selected.id}
              linkedTasks={linkedTasks}
              locale={locale}
              t={t}
              isZh={isZh}
              onStatusChange={(status) => handleStatusChange(selected, status)}
              onSaveResponse={(response) => handleSaveResponse(selected, response)}
              onOpenTasks={() => onGoToTab('tasks')}
            />
          ) : (
            <div className="panel-card flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-surface-2 text-muted">
                <Filter className="h-4 w-4" aria-hidden="true" />
              </div>
              <p className="text-[12.5px] font-medium text-ink-2">
                {filtersActive ? t('review.list.emptyTitle') : t('review.detail.selectHint')}
              </p>
              {filtersActive ? (
                <>
                  <p className="text-[11px] text-muted">{t('review.list.emptyDesc')}</p>
                  <Button size="xs" variant="secondary" onClick={clearFilters}>
                    {t('review.filter.clear')}
                  </Button>
                </>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {acCard}
    </div>
  );
}
