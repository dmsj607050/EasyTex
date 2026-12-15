import { useState, type KeyboardEvent } from 'react';
import {
  CheckCircle2,
  ChevronRight,
  CircleDot,
  Copy,
  Languages,
  Lightbulb,
  ListChecks,
  MessageSquare,
  PenLine,
  Quote,
  Save,
} from 'lucide-react';
import type { Locale, ReviewComment, ReviewStatus, Task } from '@/types';
import type { TranslateFn } from '@/i18n';
import { Badge, Button } from '@/components/ui';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import { toastError, toastSuccess } from '@/store/useToastStore';
import {
  REVIEW_STATUSES,
  copyText,
  localizedCommentBody,
  localizedTaskTitle,
  localizeReviewerRole,
  reviewStatusVariant,
  severityVariant,
  taskStatusVariant,
} from './reviewUtils';

interface ReviewCommentDetailProps {
  comment: ReviewComment;
  marker: string;
  linkedTasks: Task[];
  locale: Locale;
  t: TranslateFn;
  isZh: boolean;
  onStatusChange: (status: ReviewStatus) => void;
  onSaveResponse: (response: string) => void;
  onOpenTasks: () => void;
}

export function ReviewCommentDetail({
  comment,
  marker,
  linkedTasks,
  locale,
  t,
  isZh,
  onStatusChange,
  onSaveResponse,
  onOpenTasks,
}: ReviewCommentDetailProps) {
  const savedResponse = comment.response ?? '';
  const [draft, setDraft] = useState(savedResponse);
  const [showOriginal, setShowOriginal] = useState(false);
  const dirty = draft !== savedResponse;
  const hasSavedResponse = savedResponse.trim().length > 0;
  const hasDraft = draft.trim().length > 0;

  const role = localizeReviewerRole(comment.reviewerRole, locale);
  const body = localizedCommentBody(comment, locale);
  const canToggleOriginal = isZh && Boolean(comment.contentZh && comment.contentZh.trim());
  const confidence = typeof comment.confidence === 'number' ? comment.confidence : null;
  const createdLabel = formatDate(comment.createdAt, locale);

  const handleSave = () => {
    onSaveResponse(draft);
  };

  const handleCopy = async () => {
    if (!hasDraft) return;
    const ok = await copyText(draft);
    if (ok) {
      toastSuccess(t('review.detail.copiedToast'), t('review.detail.copiedToastDesc'));
    } else {
      toastError(t('review.detail.copyFailed'), t('review.detail.copyFailedDesc'));
    }
  };

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      handleSave();
    }
  };

  return (
    <article
      data-testid="review-detail-card"
      aria-label={t('review.detail.aria')}
      className="panel-card min-w-0 p-4"
    >
      <header className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="min-w-0 flex-1 basis-[240px]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="text-[14px] font-semibold tracking-[-0.01em] text-ink">{comment.reviewer}</h3>
            {role ? (
              <Badge variant="outline" size="xs">
                {role}
              </Badge>
            ) : null}
            <Badge variant={severityVariant(comment.severity)} size="xs" dot>
              {t('review.severity.' + comment.severity)}
            </Badge>
            <Badge variant={reviewStatusVariant(comment.status)} size="xs">
              {t('review.commentStatus.' + comment.status)}
            </Badge>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10.5px] text-muted">
            {confidence !== null ? (
              <span
                className="inline-flex items-center gap-1.5"
                aria-label={t('review.detail.confidenceAria', { value: confidence })}
                title={t('review.detail.confidenceAria', { value: confidence })}
              >
                {t('review.detail.confidence')}
                <span className="inline-flex items-center gap-[2px]" aria-hidden="true">
                  {[0, 1, 2, 3, 4].map((index) => (
                    <span
                      key={index}
                      className={cn(
                        'h-[7px] w-[7px] rounded-[2px] border',
                        index < confidence
                          ? 'border-accent bg-accent'
                          : 'border-line-strong bg-surface-2',
                      )}
                    />
                  ))}
                </span>
                <span className="mono text-[10px] text-ink-2">{confidence}/5</span>
              </span>
            ) : null}
            <span>{t('review.category.' + comment.category)}</span>
            {comment.section ? (
              <>
                <span className="text-faint" aria-hidden="true">·</span>
                <span>
                  {t('review.detail.section')} <span className="text-ink-2">{comment.section}</span>
                </span>
              </>
            ) : null}
            <span className="text-faint" aria-hidden="true">·</span>
            <span>{createdLabel}</span>
            <span className="text-faint" aria-hidden="true">·</span>
            <span className="mono text-[10px] font-medium text-accent" title={t('review.detail.marker')}>
              {marker}
            </span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <label htmlFor="review-comment-status" className="text-[10.5px] font-medium text-muted">
            {t('review.detail.statusLabel')}
          </label>
          <select
            id="review-comment-status"
            data-testid="review-comment-status"
            aria-label={t('review.detail.statusAria')}
            className="select-base h-7 py-0 text-[11.5px]"
            value={comment.status}
            onChange={(event) => onStatusChange(event.target.value as ReviewStatus)}
          >
            {REVIEW_STATUSES.map((status) => (
              <option key={status} value={status}>
                {t('review.commentStatus.' + status)}
              </option>
            ))}
          </select>
        </div>
      </header>

      {comment.quote ? (
        <blockquote className="mt-3 rounded-md border border-line bg-surface-2/60 px-3 py-2.5">
          <div className="mb-1 flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.06em] text-faint">
            <Quote className="h-3 w-3" aria-hidden="true" />
            {t('review.detail.quoteTitle')}
          </div>
          <p className="font-serif text-[12.5px] italic leading-relaxed text-ink-2">“{comment.quote}”</p>
        </blockquote>
      ) : null}

      <div className="mt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="eyebrow">{t('review.detail.contentTitle')}</span>
          {canToggleOriginal ? (
            <button
              type="button"
              data-testid="review-original-toggle"
              aria-expanded={showOriginal}
              onClick={() => setShowOriginal((value) => !value)}
              className="inline-flex items-center gap-1 rounded-sm px-1 py-0.5 text-[10.5px] font-medium text-accent transition-colors hover:bg-accent-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <Languages className="h-3 w-3" aria-hidden="true" />
              {showOriginal ? t('review.detail.hideOriginal') : t('review.detail.showOriginal')}
            </button>
          ) : null}
        </div>
        <p className="mt-1.5 break-words text-[12.5px] leading-[1.75] text-ink-2">{body}</p>
        {canToggleOriginal && showOriginal ? (
          <div className="mt-2.5 rounded-md border border-line bg-surface-2/50 px-3 py-2.5">
            <div className="mb-1 text-[10px] font-medium uppercase tracking-[0.06em] text-faint">
              {t('review.detail.original')}
            </div>
            <p className="break-words text-[12px] leading-relaxed text-muted">{comment.content}</p>
          </div>
        ) : null}
      </div>

      {comment.suggestion ? (
        <div className="mt-3 rounded-md border border-ok/20 bg-ok-soft/60 px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-ok">
            <Lightbulb className="h-3.5 w-3.5" aria-hidden="true" />
            {t('review.detail.suggestionTitle')}
          </div>
          <p className="mt-1 break-words text-[12px] leading-relaxed text-ink-2">{comment.suggestion}</p>
        </div>
      ) : null}

      {linkedTasks.length > 0 ? (
        <div className="mt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="eyebrow inline-flex items-center gap-1.5">
              <ListChecks className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              {t('review.detail.linkedTasks')}
            </span>
            <button
              type="button"
              onClick={onOpenTasks}
              className="inline-flex items-center gap-0.5 rounded-sm px-1 py-0.5 text-[10.5px] font-medium text-accent transition-colors hover:bg-accent-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              {t('review.detail.openTasks')}
              <ChevronRight className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
          <ul className="mt-1.5 space-y-1">
            {linkedTasks.map((task) => {
              const title = localizedTaskTitle(task, locale);
              return (
                <li key={task.id}>
                  <button
                    type="button"
                    data-testid={'review-linked-task-' + task.id}
                    onClick={onOpenTasks}
                    aria-label={t('review.detail.taskAria', { title })}
                    className="group flex w-full items-center gap-2 rounded-md border border-line bg-surface-2/50 px-2.5 py-1.5 text-left transition-colors hover:border-accent-line hover:bg-accent-softer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                  >
                    <MessageSquare className="h-3 w-3 shrink-0 text-faint" aria-hidden="true" />
                    <span
                      className={cn(
                        'min-w-0 flex-1 truncate text-[11.5px]',
                        task.status === 'done' ? 'text-muted line-through' : 'text-ink-2',
                      )}
                    >
                      {title}
                    </span>
                    <Badge variant={taskStatusVariant(task.status)} size="xs">
                      {t('review.tasks.taskStatus.' + task.status)}
                    </Badge>
                    <ChevronRight
                      className="h-3 w-3 shrink-0 text-faint transition-colors group-hover:text-accent"
                      aria-hidden="true"
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <div className="mt-3.5 border-t border-line pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="review-response" className="eyebrow inline-flex items-center gap-1.5">
            <PenLine className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            {t('review.detail.responseTitle')}
          </label>
          <span
            data-testid="review-response-status"
            aria-live="polite"
            className={cn(
              'inline-flex items-center gap-1 text-[10.5px] font-medium',
              dirty ? 'text-warn' : hasSavedResponse || hasDraft ? 'text-ok' : 'text-faint',
            )}
          >
            {dirty ? (
              <>
                <CircleDot className="h-3 w-3" aria-hidden="true" />
                {t('review.detail.unsaved')}
              </>
            ) : hasSavedResponse || hasDraft ? (
              <>
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                {t('review.detail.saved')}
              </>
            ) : (
              t('review.detail.emptyResponse')
            )}
          </span>
        </div>
        <textarea
          id="review-response"
          data-testid="review-response"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleTextareaKeyDown}
          placeholder={t('review.detail.responsePlaceholder')}
          spellCheck={false}
          className="mt-1.5 min-h-[112px] w-full resize-y rounded-md border border-line-strong bg-surface px-3 py-2 text-[12.5px] leading-relaxed text-ink placeholder:text-faint transition-colors focus:border-accent focus:ring-2 focus:ring-accent-soft"
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button
            data-testid="review-response-save"
            size="sm"
            variant="primary"
            icon={Save}
            onClick={handleSave}
          >
            {t('review.detail.saveResponse')}
          </Button>
          <Button
            data-testid="review-response-copy"
            size="sm"
            variant="secondary"
            icon={Copy}
            onClick={handleCopy}
            disabled={!hasDraft}
          >
            {t('review.detail.copyResponse')}
          </Button>
          <span className="ml-auto text-[10px] text-faint">{t('review.detail.responseHint')}</span>
        </div>
      </div>
    </article>
  );
}
