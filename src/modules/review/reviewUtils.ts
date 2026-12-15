import type {
  Locale,
  ReviewComment,
  ReviewSeverity,
  ReviewStatus,
  Submission,
  SubmissionStatus,
  Task,
  TaskPriority,
  TaskStatus,
} from '@/types';
import type { BadgeVariant } from '@/components/ui';
import type { TranslateFn } from '@/i18n';
import { formatDate } from '@/lib/format';

export type ReviewTabId = 'reviews' | 'rebuttal' | 'tasks' | 'revisions';

/* ----------------------------- Badge tones ----------------------------- */

export const SUBMISSION_STATUSES: SubmissionStatus[] = [
  'draft',
  'submitted',
  'under_review',
  'major_revision',
  'minor_revision',
  'accepted',
  'rejected',
];

export const REVIEW_STATUSES: ReviewStatus[] = ['open', 'in_progress', 'addressed', 'deferred'];
export const TASK_STATUSES: TaskStatus[] = ['todo', 'in_progress', 'done'];
export const TASK_PRIORITIES: TaskPriority[] = ['high', 'medium', 'low'];

export function submissionStatusVariant(status: SubmissionStatus): BadgeVariant {
  switch (status) {
    case 'draft':
      return 'neutral';
    case 'submitted':
      return 'info';
    case 'under_review':
      return 'violet';
    case 'major_revision':
      return 'warn';
    case 'minor_revision':
      return 'teal';
    case 'accepted':
      return 'ok';
    case 'rejected':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function severityVariant(severity: ReviewSeverity): BadgeVariant {
  switch (severity) {
    case 'major':
      return 'danger';
    case 'minor':
      return 'warn';
    case 'question':
      return 'info';
    default:
      return 'neutral';
  }
}

export function reviewStatusVariant(status: ReviewStatus): BadgeVariant {
  switch (status) {
    case 'open':
      return 'warn';
    case 'in_progress':
      return 'info';
    case 'addressed':
      return 'ok';
    case 'deferred':
      return 'neutral';
    default:
      return 'neutral';
  }
}

export function priorityVariant(priority: TaskPriority): BadgeVariant {
  switch (priority) {
    case 'high':
      return 'danger';
    case 'medium':
      return 'warn';
    case 'low':
      return 'neutral';
    default:
      return 'neutral';
  }
}

export function taskStatusVariant(status: TaskStatus): BadgeVariant {
  switch (status) {
    case 'todo':
      return 'neutral';
    case 'in_progress':
      return 'info';
    case 'done':
      return 'ok';
    default:
      return 'neutral';
  }
}

/* ----------------------------- Localization helpers ----------------------------- */

const ROLE_MAP: Record<string, string> = {
  '领域专家': 'Domain expert',
  '实验审稿人': 'Experimental reviewer',
  '遥感应用专家': 'Remote sensing expert',
};

/** Reviewer roles in the demo dataset are stored in Chinese (source data).
 *  The English UI maps the three known roles; the Chinese UI shows them raw. */
export function localizeReviewerRole(role: string | undefined, locale: Locale): string {
  if (!role) return '';
  if (locale === 'zh') return role;
  return ROLE_MAP[role] ?? role;
}

export function localizedCommentBody(comment: ReviewComment, locale: Locale): string {
  if (locale === 'zh' && comment.contentZh && comment.contentZh.trim()) return comment.contentZh;
  return comment.content;
}

export function localizedTaskTitle(task: Task, locale: Locale): string {
  if (locale === 'zh' && task.titleZh && task.titleZh.trim()) return task.titleZh;
  return task.title;
}

export function localizedTaskDescription(task: Task, locale: Locale): string {
  if (locale === 'zh' && task.descriptionZh && task.descriptionZh.trim()) return task.descriptionZh;
  return task.description ?? '';
}

export function truncate(text: string, max = 48): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1).trimEnd() + '…';
}

/* ----------------------------- Reviewer identity / markers ----------------------------- */

export function reviewerIndex(reviewer: string): number {
  const match = reviewer.match(/(\d+)/);
  return match ? Number(match[1]) : 99;
}

export function sortReviewers(comments: ReviewComment[]): string[] {
  const names = Array.from(new Set(comments.map((c) => c.reviewer)));
  return names.sort((a, b) => {
    const diff = reviewerIndex(a) - reviewerIndex(b);
    return diff !== 0 ? diff : a.localeCompare(b);
  });
}

/** Reference markers used across the rebuttal (R2.2 style), derived from the
 *  reviewer number and the order of that reviewer's comments. */
export function buildMarkers(comments: ReviewComment[]): Record<string, string> {
  const sorted = [...comments].sort((a, b) => {
    const diff = reviewerIndex(a.reviewer) - reviewerIndex(b.reviewer);
    if (diff !== 0) return diff;
    const time = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    if (time !== 0) return time;
    return a.id.localeCompare(b.id);
  });
  const counters = new Map<number, number>();
  const markers: Record<string, string> = {};
  for (const comment of sorted) {
    const number = reviewerIndex(comment.reviewer);
    const next = (counters.get(number) ?? 0) + 1;
    counters.set(number, next);
    markers[comment.id] = 'R' + number + '.' + next;
  }
  return markers;
}

/* ----------------------------- Submission helpers ----------------------------- */

export function pickDefaultSubmission(
  submissions: Submission[],
  comments: ReviewComment[],
): Submission | null {
  if (submissions.length === 0) return null;
  const commentCounts = new Map<string, number>();
  for (const comment of comments) {
    commentCounts.set(comment.submissionId, (commentCounts.get(comment.submissionId) ?? 0) + 1);
  }
  const withComments = (s: Submission) => (commentCounts.get(s.id) ?? 0) > 0;
  const major = submissions.find((s) => s.status === 'major_revision' || s.status === 'minor_revision');
  if (major) return major;
  const reviewed = submissions.find(withComments);
  if (reviewed) return reviewed;
  const primary = submissions.find((s) => s.isPrimary);
  if (primary) return primary;
  return submissions[0];
}

export function openPointsCount(comments: ReviewComment[]): number {
  return comments.filter((c) => c.status === 'open' || c.status === 'in_progress').length;
}

export function doneTaskCount(tasks: Task[]): number {
  return tasks.filter((task) => task.status === 'done').length;
}

export function submissionYear(submission: Submission): string {
  const match = submission.venueName.match(/(\d{4})/);
  return match ? match[1] : '';
}

/* ----------------------------- Dates & due cues ----------------------------- */

export function formatTime(ts: number, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ts));
}

export function compactDate(iso: string | undefined, locale: Locale): string {
  if (!iso) return '—';
  return formatDate(iso, locale, { year: 'numeric', month: 'short', day: 'numeric' });
}

export interface DueInfo {
  overdue: boolean;
  dueToday: boolean;
  days: number;
}

export function getDueInfo(iso: string | undefined, now: Date = new Date()): DueInfo | null {
  if (!iso) return null;
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return null;
  const targetDay = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
  const nowDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const days = Math.round((targetDay - nowDay) / 86400000);
  return { overdue: target.getTime() < now.getTime(), dueToday: days === 0, days };
}

export interface DueCue {
  text: string;
  overdue: boolean;
  soon: boolean;
}

/** Human due-date cue with overdue awareness. Completed tasks never read as overdue. */
export function dueCue(
  task: Task,
  locale: Locale,
  t: TranslateFn,
): DueCue {
  if (!task.dueDate) {
    return { text: t('review.tasks.noDue'), overdue: false, soon: false };
  }
  const dateText = formatDate(task.dueDate, locale);
  const info = getDueInfo(task.dueDate);
  if (!info) {
    return { text: t('review.tasks.dueLabel', { date: dateText }), overdue: false, soon: false };
  }
  if (task.status === 'done') {
    return { text: t('review.tasks.dueLabel', { date: dateText }), overdue: false, soon: false };
  }
  if (info.overdue) {
    const overdueDays = Math.max(1, -info.days);
    const text = overdueDays === 1 ? t('review.tasks.overdueOne') : t('review.tasks.overdueMany', { days: overdueDays });
    return { text: text + ' · ' + dateText, overdue: true, soon: false };
  }
  if (info.days === 0) {
    return { text: t('review.tasks.dueToday') + ' · ' + dateText, overdue: false, soon: true };
  }
  if (info.days === 1) {
    return { text: t('review.tasks.dueTomorrow') + ' · ' + dateText, overdue: false, soon: true };
  }
  if (info.days > 1 && info.days <= 3) {
    return { text: t('review.tasks.dueInDays', { days: info.days }) + ' · ' + dateText, overdue: false, soon: true };
  }
  return { text: t('review.tasks.dueLabel', { date: dateText }), overdue: false, soon: false };
}

/* ----------------------------- Clipboard ----------------------------- */

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to legacy path */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'true');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/* ----------------------------- Rebuttal word count ----------------------------- */

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function rebuttalFileName(submission: Submission): string {
  return 'rebuttal-' + submission.id + '.md';
}

/* ----------------------------- Task form helpers ----------------------------- */

/** Convert a date input value (YYYY-MM-DD) to an end-of-day local ISO timestamp. */
export function dateInputToIso(value: string): string | undefined {
  if (!value) return undefined;
  const parsed = new Date(value + 'T23:59:00');
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString();
}

export function parseFilesInput(value: string): string[] {
  return value
    .split(/[,，]/)
    .map((part) => part.trim())
    .filter(Boolean);
}
