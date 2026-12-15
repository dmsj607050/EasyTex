import { useCallback, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  Check,
  CheckCircle2,
  Filter,
  ListChecks,
  ListTodo,
  MessageSquare,
  Plus,
  Trash2,
} from 'lucide-react';
import type { ReviewComment, Submission, Task, TaskStatus } from '@/types';
import { useI18n } from '@/i18n';
import { Badge, Button, EmptyState, IconButton, ProgressBar } from '@/components/ui';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import { useProjectStore } from '@/store/useProjectStore';
import { toastInfo, toastSuccess } from '@/store/useToastStore';
import { TaskFormModal } from './TaskFormModal';
import {
  TASK_STATUSES,
  buildMarkers,
  doneTaskCount,
  dueCue,
  getDueInfo,
  localizedCommentBody,
  localizedTaskDescription,
  localizedTaskTitle,
  priorityVariant,
  truncate,
} from './reviewUtils';

interface TasksTabProps {
  submission: Submission;
  comments: ReviewComment[];
  tasks: Task[];
}

type TaskFilter = 'all' | TaskStatus;

const FILTERS: TaskFilter[] = ['all', 'todo', 'in_progress', 'done'];

export function TasksTab({ submission, comments, tasks }: TasksTabProps) {
  const { locale, t } = useI18n();
  const toggleTask = useProjectStore((state) => state.toggleTask);
  const deleteTask = useProjectStore((state) => state.deleteTask);

  const [filter, setFilter] = useState<TaskFilter>('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const openModal = useCallback(() => setModalOpen(true), []);
  const closeModal = useCallback(() => setModalOpen(false), []);

  const submissionTasks = useMemo(
    () => tasks.filter((task) => task.submissionId === submission.id),
    [tasks, submission.id],
  );
  const submissionComments = useMemo(
    () => comments.filter((comment) => comment.submissionId === submission.id),
    [comments, submission.id],
  );
  const markers = useMemo(() => buildMarkers(submissionComments), [submissionComments]);
  const commentsById = useMemo(() => {
    const map = new Map<string, ReviewComment>();
    for (const comment of submissionComments) map.set(comment.id, comment);
    return map;
  }, [submissionComments]);

  const total = submissionTasks.length;
  const done = doneTaskCount(submissionTasks);
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  const overdueCount = submissionTasks.filter(
    (task) => task.status !== 'done' && getDueInfo(task.dueDate)?.overdue,
  ).length;

  const counts: Record<TaskFilter, number> = {
    all: total,
    todo: 0,
    in_progress: 0,
    done: 0,
  };
  for (const status of TASK_STATUSES) {
    counts[status] = submissionTasks.filter((task) => task.status === status).length;
  }

  const filtered = useMemo(
    () => submissionTasks.filter((task) => filter === 'all' || task.status === filter),
    [submissionTasks, filter],
  );

  const handleToggle = (task: Task) => {
    const title = localizedTaskTitle(task, locale);
    const willComplete = task.status !== 'done';
    toggleTask(task.id);
    if (willComplete) {
      toastSuccess(t('review.tasks.completed'), t('review.tasks.completedDesc', { title }));
    } else {
      toastInfo(t('review.tasks.reopened'), t('review.tasks.reopenedDesc', { title }));
    }
  };

  const handleDelete = (task: Task) => {
    const title = localizedTaskTitle(task, locale);
    deleteTask(task.id);
    setConfirmDeleteId(null);
    toastSuccess(t('review.tasks.deleted'), t('review.tasks.deletedDesc', { title }));
  };

  const filterLabel = (value: TaskFilter) =>
    value === 'all' ? t('review.tasks.filter.all') : t('review.tasks.filter.' + value);

  return (
    <div className="mt-3">
      <div className="panel-card p-3.5">
        <div className="flex flex-wrap items-start justify-between gap-2.5">
          <div className="min-w-0 flex-1 basis-[260px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <h2 className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                <ListChecks className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                {t('review.tasks.title')}
              </h2>
              <span className="text-[11px] text-muted">· {submission.venueName}</span>
              {overdueCount > 0 ? (
                <Badge variant="danger" size="xs" dot>
                  {t('review.tasks.overdueCount', { count: overdueCount })}
                </Badge>
              ) : null}
            </div>
            <p className="mt-1 text-[10.5px] leading-relaxed text-muted">{t('review.tasks.demoHint')}</p>
          </div>
          <Button
            data-testid="review-task-add"
            size="sm"
            variant="primary"
            icon={Plus}
            onClick={openModal}
          >
            {t('review.tasks.add')}
          </Button>
        </div>

        {total > 0 ? (
          <>
            <div className="mt-3 flex items-center gap-2.5" data-testid="review-tasks-progress">
              <ProgressBar
                value={pct}
                tone={done === total ? 'ok' : 'accent'}
                size="sm"
                label={t('review.tasks.progressAria')}
                className="flex-1"
              />
              <span className="mono shrink-0 text-[10.5px] tabular-nums text-muted">
                {t('review.tasks.progress', { done, total })}
              </span>
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <div
                role="group"
                aria-label={t('review.tasks.filterAria')}
                className="flex flex-wrap items-center gap-1"
              >
                {FILTERS.map((value) => {
                  const active = filter === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={active}
                      data-testid={'review-task-filter-' + value}
                      onClick={() => setFilter(value)}
                      className={cn(
                        'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                        active
                          ? 'border-accent-line bg-accent-soft text-accent'
                          : 'border-line bg-surface text-muted hover:border-line-strong hover:text-ink',
                      )}
                    >
                      {filterLabel(value)}
                      <span className={cn('text-[10px] tabular-nums', active ? 'text-accent/80' : 'text-faint')}>
                        {counts[value]}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        ) : null}
      </div>

      {total === 0 ? (
        <div className="mt-3">
          <EmptyState
            icon={ListTodo}
            title={t('review.tasks.emptyTitle')}
            description={t('review.tasks.emptyDesc')}
            action={
              <Button
                data-testid="review-tasks-empty-add"
                size="sm"
                variant="primary"
                icon={Plus}
                onClick={openModal}
              >
                {t('review.tasks.emptyCta')}
              </Button>
            }
          />
        </div>
      ) : filtered.length === 0 ? (
        <div className="mt-3">
          <EmptyState
            compact
            icon={Filter}
            title={t('review.tasks.emptyFilteredTitle')}
            description={t('review.tasks.emptyFilteredDesc')}
            action={
              <Button size="sm" variant="secondary" onClick={() => setFilter('all')}>
                {t('review.tasks.emptyClear')}
              </Button>
            }
          />
        </div>
      ) : (
        <ul data-testid="review-task-list" aria-label={t('review.tasks.listAria')} className="mt-3 space-y-2">
          {filtered.map((task) => {
            const isDone = task.status === 'done';
            const title = localizedTaskTitle(task, locale);
            const description = localizedTaskDescription(task, locale);
            const cue = dueCue(task, locale, t);
            const linked = task.reviewCommentId ? commentsById.get(task.reviewCommentId) : undefined;
            const linkedMarker = linked ? markers[linked.id] ?? linked.id : null;
            const linkedBody = linked ? localizedCommentBody(linked, locale) : '';
            const confirming = confirmDeleteId === task.id;
            return (
              <li
                key={task.id}
                data-testid={'review-task-' + task.id}
                className={cn(
                  'panel-card px-3.5 py-2.5 transition-colors',
                  isDone ? 'border-line/80' : 'hover:border-line-strong',
                )}
              >
                <div className="flex items-start gap-2.5">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={isDone}
                    aria-label={t('review.tasks.toggleAria', { title })}
                    data-testid={'review-task-toggle-' + task.id}
                    onClick={() => handleToggle(task)}
                    className={cn(
                      'mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] border transition-colors',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-surface',
                      isDone
                        ? 'border-ok bg-ok text-white'
                        : task.status === 'in_progress'
                          ? 'border-accent bg-accent-soft text-accent hover:bg-accent/20'
                          : 'border-line-strong bg-surface hover:border-accent hover:bg-accent-soft',
                    )}
                  >
                    {isDone ? (
                      <Check className="h-3 w-3" strokeWidth={3.2} aria-hidden="true" />
                    ) : task.status === 'in_progress' ? (
                      <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
                    ) : null}
                  </button>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                      <h3
                        className={cn(
                          'min-w-0 break-words text-[12.5px] font-medium leading-snug',
                          isDone ? 'text-muted line-through decoration-line-strong' : 'text-ink',
                        )}
                      >
                        {title}
                      </h3>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Badge variant={priorityVariant(task.priority)} size="xs">
                          {t('review.tasks.priority.' + task.priority)}
                        </Badge>
                        <IconButton
                          label={t('review.tasks.delete')}
                          icon={Trash2}
                          size="sm"
                          data-testid={'review-task-delete-' + task.id}
                          onClick={() => setConfirmDeleteId(confirming ? null : task.id)}
                          className={cn(
                            'h-6 w-6 text-faint hover:bg-danger-soft hover:text-danger',
                            confirming && 'bg-danger-soft text-danger',
                          )}
                        />
                      </div>
                    </div>

                    {description ? (
                      <p className="mt-1 break-words text-[11.5px] leading-relaxed text-muted">{description}</p>
                    ) : null}

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] text-muted">
                      <span className="inline-flex items-center gap-1">
                        <CalendarDays className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span
                          className={cn(
                            cue.overdue && 'font-semibold text-danger',
                            cue.soon && 'font-medium text-warn',
                            !task.dueDate && 'text-faint',
                          )}
                        >
                          {cue.text}
                        </span>
                      </span>
                      {cue.overdue ? (
                        <Badge variant="danger" size="xs" dot>
                          {t('review.tasks.overdueBadge')}
                        </Badge>
                      ) : null}
                      <span className="text-faint" aria-hidden="true">·</span>
                      <span>{t('review.tasks.category.' + task.category)}</span>
                      {task.status === 'in_progress' ? (
                        <>
                          <span className="text-faint" aria-hidden="true">·</span>
                          <Badge variant="info" size="xs">
                            {t('review.tasks.taskStatus.in_progress')}
                          </Badge>
                        </>
                      ) : null}
                      {isDone && task.completedAt ? (
                        <>
                          <span className="text-faint" aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 text-ok">
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            {t('review.tasks.completedAt', { date: formatDate(task.completedAt, locale) })}
                          </span>
                        </>
                      ) : null}
                      {linked && linkedMarker ? (
                        <>
                          <span className="text-faint" aria-hidden="true">·</span>
                          <span
                            className="inline-flex min-w-0 max-w-full items-center gap-1 text-accent"
                            title={t('review.tasks.linkedCommentAria', { excerpt: truncate(linkedBody, 120) })}
                          >
                            <MessageSquare className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span className="mono shrink-0 text-[9.5px] font-semibold">{linkedMarker}</span>
                            <span className="truncate text-[10px] text-muted">{truncate(linkedBody, 30)}</span>
                          </span>
                        </>
                      ) : null}
                    </div>

                    {confirming ? (
                      <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-danger/25 bg-danger-soft/60 px-2.5 py-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-danger" aria-hidden="true" />
                        <span className="text-[11px] font-medium text-danger">
                          {t('review.tasks.deleteConfirm')}
                        </span>
                        <Button
                          data-testid={'review-task-delete-confirm-' + task.id}
                          size="xs"
                          variant="danger"
                          onClick={() => handleDelete(task)}
                        >
                          {t('review.tasks.deleteYes')}
                        </Button>
                        <Button
                          data-testid={'review-task-delete-cancel-' + task.id}
                          size="xs"
                          variant="ghost"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          {t('review.tasks.deleteNo')}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <TaskFormModal
        open={modalOpen}
        onClose={closeModal}
        submission={submission}
        comments={comments}
      />
    </div>
  );
}
