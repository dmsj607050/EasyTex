import { useId } from 'react';
import {
  CalendarDays,
  Check,
  FileText,
  FlaskConical,
  GitCommitHorizontal,
  ListChecks,
  MessageSquare,
  Star,
  Users,
} from 'lucide-react';
import type { Locale, ReviewComment, Submission, SubmissionStatus, Task } from '@/types';
import type { TranslateFn } from '@/i18n';
import { Badge, ProgressBar } from '@/components/ui';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import {
  SUBMISSION_STATUSES,
  compactDate,
  doneTaskCount,
  openPointsCount,
  sortReviewers,
  submissionStatusVariant,
  submissionYear,
} from './reviewUtils';

interface ReviewOverviewProps {
  submission: Submission;
  comments: ReviewComment[];
  tasks: Task[];
  locale: Locale;
  t: TranslateFn;
  onStatusChange: (status: SubmissionStatus) => void;
}

export function ReviewOverview({ submission, comments, tasks, locale, t, onStatusChange }: ReviewOverviewProps) {
  const statusId = useId();
  const history = submission.history ?? [];
  const currentIndex = history.findIndex((event) => !event.done);
  const reviewerCount = sortReviewers(comments).length;
  const openPoints = openPointsCount(comments);
  const totalPoints = comments.length;
  const doneTasks = doneTaskCount(tasks);
  const totalTasks = tasks.length;
  const revisionCount = submission.revisionLog?.length ?? 0;
  const taskPct = totalTasks === 0 ? 0 : Math.round((doneTasks / totalTasks) * 100);
  const year = submissionYear(submission);

  const decisionLabel = submission.decisionDate
    ? t('review.overview.decisionDate')
    : t('review.overview.decisionDue');
  const decisionValue = submission.decisionDate ?? submission.decisionDue;

  const stats: Array<{ key: string; label: string; value: string; hint?: string; progress?: number }> = [
    {
      key: 'submitted',
      label: t('review.overview.submitted'),
      value: submission.submittedAt ? formatDate(submission.submittedAt, locale) : t('review.overview.notSubmitted'),
    },
    {
      key: 'decision',
      label: decisionLabel,
      value: decisionValue ? formatDate(decisionValue, locale) : '—',
    },
    {
      key: 'reviewers',
      label: t('review.overview.reviewers'),
      value: String(reviewerCount),
    },
    {
      key: 'points',
      label: t('review.overview.openPoints'),
      value: openPoints + ' / ' + totalPoints,
      hint: t('review.overview.pointsHint', { open: openPoints, total: totalPoints }),
    },
    {
      key: 'tasks',
      label: t('review.overview.tasks'),
      value: doneTasks + ' / ' + totalTasks,
      progress: taskPct,
    },
    {
      key: 'revisions',
      label: t('review.overview.revisionLog'),
      value: String(revisionCount),
    },
  ];

  return (
    <section
      data-testid="review-overview"
      aria-label={t('review.overview.aria')}
      className="panel-card mt-3 overflow-hidden"
    >
      <div
        data-testid="review-demo-notice"
        className="flex items-start gap-2 border-b border-line bg-warn-soft/35 px-4 py-2 text-[11px] leading-snug text-warn"
      >
        <FlaskConical className="mt-[1px] h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{t('review.demoNotice')}</span>
      </div>

      <div className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-[260px]">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
              <Badge variant="neutral" size="xs" className="font-semibold tracking-wide">
                {submission.venueName}
              </Badge>
              {submission.track ? <span className="text-[11px] text-muted">{submission.track}</span> : null}
              {submission.submissionId ? (
                <span className="mono text-[10.5px] text-faint">{submission.submissionId}</span>
              ) : null}
              {submission.isPrimary ? (
                <span className="inline-flex items-center gap-1 text-[10px] font-medium text-accent">
                  <Star className="h-3 w-3 fill-current" aria-hidden="true" />
                  {t('review.overview.primary')}
                </span>
              ) : null}
              <Badge variant={submissionStatusVariant(submission.status)} size="xs" dot>
                {t('review.subStatus.' + submission.status)}
              </Badge>
            </div>
            <h2 className="mt-1.5 break-words font-serif text-[15px] font-semibold leading-snug tracking-[-0.01em] text-ink">
              {submission.paperTitle}
            </h2>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <label htmlFor={statusId} className="text-[11px] font-medium text-muted">
              {t('review.overview.status')}
            </label>
            <select
              id={statusId}
              data-testid="review-status-select"
              aria-label={t('review.overview.statusAria')}
              className="select-base"
              value={submission.status}
              onChange={(event) => onStatusChange(event.target.value as SubmissionStatus)}
            >
              {SUBMISSION_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {t('review.subStatus.' + status)}
                </option>
              ))}
            </select>
          </div>
        </div>

        <dl className="rv-stats mt-3.5 border-t border-line pt-3">
          {stats.map((stat) => (
            <div key={stat.key} className="min-w-0" data-testid={'review-stat-' + stat.key}>
              <dt className="truncate text-[10px] font-medium uppercase tracking-[0.06em] text-faint">
                {stat.label}
              </dt>
              <dd className="mt-0.5 text-[12.5px] font-medium leading-snug text-ink tabular-nums">
                {stat.key === 'submitted' && !submission.submittedAt ? (
                  <span className="text-muted">{stat.value}</span>
                ) : (
                  stat.value
                )}
              </dd>
              {typeof stat.progress === 'number' ? (
                <dd className="mt-1.5">
                  <ProgressBar
                    value={stat.progress}
                    tone={totalTasks > 0 && doneTasks === totalTasks ? 'ok' : 'accent'}
                    size="xs"
                    label={t('review.overview.tasks')}
                  />
                </dd>
              ) : null}
            </div>
          ))}
        </dl>

        {history.length > 0 ? (
          <div className="mt-3.5 border-t border-line pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="eyebrow inline-flex items-center gap-1.5">
                <GitCommitHorizontal className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                {t('review.overview.timeline')}
              </span>
              <span className="text-[10px] text-faint">{t('review.overview.timelineHint')}</span>
            </div>
            <ol data-testid="review-timeline" className="rv-timeline mt-2.5">
              {history.map((event, index) => {
                const isCurrent = index === currentIndex;
                return (
                  <li
                    key={event.id}
                    aria-current={isCurrent ? 'step' : undefined}
                    title={event.note ?? event.label}
                    className="min-w-0"
                  >
                    <div className="flex items-center gap-1.5">
                      <span
                        className={cn(
                          'flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded-full border',
                          event.done
                            ? 'border-accent bg-accent text-accent-ink'
                            : isCurrent
                              ? 'border-accent bg-accent-soft text-accent'
                              : 'border-line-strong bg-surface-2 text-faint',
                        )}
                        aria-hidden="true"
                      >
                        {event.done ? (
                          <Check className="h-2.5 w-2.5" strokeWidth={3.2} />
                        ) : isCurrent ? (
                          <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                        ) : null}
                      </span>
                      {index < history.length - 1 ? (
                        <span
                          className={cn('h-px min-w-2 flex-1', event.done ? 'bg-accent-line' : 'bg-line')}
                          aria-hidden="true"
                        />
                      ) : null}
                      <span className="sr-only">
                        {event.done ? t('review.overview.timelineDone') : t('review.overview.timelinePending')}
                      </span>
                    </div>
                    <div
                      className={cn(
                        'mt-1.5 break-words text-[11px] font-medium leading-snug',
                        event.done ? 'text-ink-2' : isCurrent ? 'text-ink' : 'text-muted',
                      )}
                    >
                      {event.label}
                    </div>
                    <div className="mono mt-0.5 text-[9.5px] text-faint">{compactDate(event.date, locale)}</div>
                  </li>
                );
              })}
            </ol>
          </div>
        ) : null}

        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-2.5 text-[10.5px] text-faint">
          {submission.submissionId ? (
            <span className="inline-flex items-center gap-1">
              <FileText className="h-3 w-3" aria-hidden="true" />
              {t('review.overview.manuscriptId')}
              <span className="mono text-[10px] text-muted">{submission.submissionId}</span>
            </span>
          ) : null}
          {year ? (
            <span className="inline-flex items-center gap-1">
              <CalendarDays className="h-3 w-3" aria-hidden="true" />
              {submission.venueShort} {year}
            </span>
          ) : null}
          <span className="inline-flex items-center gap-1">
            <MessageSquare className="h-3 w-3" aria-hidden="true" />
            {t('review.submissions.reviewsCount', { count: totalPoints })}
          </span>
          <span className="inline-flex items-center gap-1">
            <Users className="h-3 w-3" aria-hidden="true" />
            {reviewerCount}
          </span>
          <span className="inline-flex items-center gap-1">
            <ListChecks className="h-3 w-3" aria-hidden="true" />
            {t('review.submissions.tasksCount', { done: doneTasks, total: totalTasks })}
          </span>
        </div>
      </div>
    </section>
  );
}
