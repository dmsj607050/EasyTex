import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Info, ListChecks, Plus } from 'lucide-react';
import type { ReviewComment, Submission, Task, TaskPriority } from '@/types';
import { useI18n } from '@/i18n';
import { Button, Modal } from '@/components/ui';
import { uid } from '@/lib/format';
import { useProjectStore } from '@/store/useProjectStore';
import { toastSuccess } from '@/store/useToastStore';
import {
  TASK_PRIORITIES,
  buildMarkers,
  dateInputToIso,
  localizedCommentBody,
  reviewerIndex,
  truncate,
} from './reviewUtils';

interface TaskFormModalProps {
  open: boolean;
  onClose: () => void;
  submission: Submission;
  comments: ReviewComment[];
}

export function TaskFormModal({ open, onClose, submission, comments }: TaskFormModalProps) {
  const { locale, t } = useI18n();
  const addTask = useProjectStore((state) => state.addTask);
  const fieldId = useId();
  const titleRef = useRef<HTMLInputElement>(null);

  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [dueDate, setDueDate] = useState('');
  const [commentId, setCommentId] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTitle('');
    setPriority('medium');
    setDueDate('');
    setCommentId('');
    setDescription('');
    setError(null);
  }, [open]);

  const submissionComments = comments
    .filter((comment) => comment.submissionId === submission.id)
    .sort((a, b) => {
      const diff = reviewerIndex(a.reviewer) - reviewerIndex(b.reviewer);
      if (diff !== 0) return diff;
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });
  const markers = buildMarkers(submissionComments);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError(t('review.tasks.form.titleError'));
      titleRef.current?.focus();
      return;
    }
    const task: Task = {
      id: uid('task'),
      projectId: submission.projectId,
      title: cleanTitle,
      description: description.trim() || undefined,
      status: 'todo',
      priority,
      dueDate: dateInputToIso(dueDate),
      category: 'review',
      submissionId: submission.id,
      reviewCommentId: commentId || undefined,
      createdAt: new Date().toISOString(),
    };
    addTask(task);
    toastSuccess(
      t('review.tasks.form.created'),
      t('review.tasks.form.createdDesc', { title: cleanTitle }),
    );
    onClose();
  };

  const ids = {
    title: fieldId + '-title',
    priority: fieldId + '-priority',
    due: fieldId + '-due',
    comment: fieldId + '-comment',
    desc: fieldId + '-desc',
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      title={t('review.tasks.form.title')}
      description={t('review.tasks.form.desc', { venue: submission.venueName })}
      icon={<ListChecks className="h-4 w-4" aria-hidden="true" />}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t('review.tasks.form.cancel')}
          </Button>
          <Button
            data-testid="review-task-submit"
            type="submit"
            form="review-task-form"
            variant="primary"
            size="sm"
            icon={Plus}
          >
            {t('review.tasks.form.submit')}
          </Button>
        </>
      }
    >
      <form id="review-task-form" data-testid="review-task-form" onSubmit={handleSubmit} noValidate className="space-y-3.5">
        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <label htmlFor={ids.title} className="text-[12px] font-medium text-ink">
              {t('review.tasks.form.titleLabel')}
              <span className="ml-1 text-danger" aria-hidden="true">*</span>
            </label>
            <span className="text-[10px] text-faint">{t('review.tasks.form.required')}</span>
          </div>
          <input
            ref={titleRef}
            id={ids.title}
            data-testid="review-task-form-title"
            className="input-base"
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
              if (error) setError(null);
            }}
            placeholder={t('review.tasks.form.titlePlaceholder')}
            aria-required="true"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? ids.title + '-error' : undefined}
            autoComplete="off"
          />
          {error ? (
            <p id={ids.title + '-error'} role="alert" className="mt-1 text-[11px] font-medium text-danger">
              {error}
            </p>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={ids.priority} className="mb-1 block text-[12px] font-medium text-ink">
              {t('review.tasks.form.priorityLabel')}
            </label>
            <select
              id={ids.priority}
              data-testid="review-task-form-priority"
              className="select-base w-full"
              value={priority}
              onChange={(event) => setPriority(event.target.value as TaskPriority)}
            >
              {TASK_PRIORITIES.map((value) => (
                <option key={value} value={value}>
                  {t('review.tasks.priority.' + value)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={ids.due} className="mb-1 block text-[12px] font-medium text-ink">
              {t('review.tasks.form.dueLabel')}
            </label>
            <input
              id={ids.due}
              data-testid="review-task-form-due"
              type="date"
              className="input-base"
              value={dueDate}
              onChange={(event) => setDueDate(event.target.value)}
              aria-describedby={ids.due + '-hint'}
            />
            <p id={ids.due + '-hint'} className="mt-1 text-[10.5px] text-faint">
              {t('review.tasks.form.dueHint')}
            </p>
          </div>
        </div>

        <div>
          <label htmlFor={ids.comment} className="mb-1 block text-[12px] font-medium text-ink">
            {t('review.tasks.form.commentLabel')}
          </label>
          <select
            id={ids.comment}
            data-testid="review-task-form-comment"
            className="select-base w-full"
            value={commentId}
            onChange={(event) => setCommentId(event.target.value)}
            aria-describedby={ids.comment + '-hint'}
          >
            <option value="">{t('review.tasks.form.commentNone')}</option>
            {submissionComments.map((comment) => {
              const marker = markers[comment.id] ?? comment.id;
              const excerpt = truncate(localizedCommentBody(comment, locale), 42);
              return (
                <option key={comment.id} value={comment.id}>
                  {marker + ' · ' + comment.reviewer + ' · ' + excerpt}
                </option>
              );
            })}
          </select>
          <p id={ids.comment + '-hint'} className="mt-1 text-[10.5px] text-faint">
            {t('review.tasks.form.commentHint')}
          </p>
        </div>

        <div>
          <label htmlFor={ids.desc} className="mb-1 block text-[12px] font-medium text-ink">
            {t('review.tasks.form.descLabel')}
          </label>
          <textarea
            id={ids.desc}
            data-testid="review-task-form-desc"
            className="input-base min-h-[84px] resize-y py-2 leading-relaxed"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder={t('review.tasks.form.descPlaceholder')}
          />
        </div>

        <p className="flex items-start gap-1.5 rounded-md border border-line bg-surface-2/60 px-2.5 py-2 text-[10.5px] leading-relaxed text-muted">
          <Info className="mt-[1px] h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
          {t('review.tasks.form.note')}
        </p>
      </form>
    </Modal>
  );
}
