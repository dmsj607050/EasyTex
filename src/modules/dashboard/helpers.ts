import type { BadgeVariant } from '@/components/ui';
import type {
  Experiment,
  ExperimentStatus,
  Locale,
  Project,
  ProjectStatus,
  ReadingStatus,
  Reference,
  Task,
  TaskCategory,
  TaskPriority,
  Venue,
} from '@/types';
import { daysUntil, formatDate } from '@/lib/format';

export type NavTarget = 'editor' | 'literature' | 'experiment' | 'figure' | 'venue' | 'review';

/* ----------------------------- Project status ----------------------------- */

export const PROJECT_STATUS_META: Record<
  ProjectStatus,
  { key: string; variant: BadgeVariant; dot: string }
> = {
  writing: { key: 'dashboard.status.writing', variant: 'accent', dot: 'bg-accent' },
  experiments: { key: 'dashboard.status.experiments', variant: 'violet', dot: 'bg-violet' },
  submission: { key: 'dashboard.status.submission', variant: 'teal', dot: 'bg-teal' },
  revision: { key: 'dashboard.status.revision', variant: 'warn', dot: 'bg-warn' },
};

/* ----------------------------- Tasks ----------------------------- */

export type TaskFilter = 'all' | 'in_progress' | 'todo' | 'done';
export const TASK_FILTERS: TaskFilter[] = ['all', 'in_progress', 'todo', 'done'];

export const TASK_PRIORITY_META: Record<TaskPriority, { key: string; dot: string; weight: number }> = {
  high: { key: 'dashboard.tasks.priority.high', dot: 'bg-danger', weight: 0 },
  medium: { key: 'dashboard.tasks.priority.medium', dot: 'bg-warn', weight: 1 },
  low: { key: 'dashboard.tasks.priority.low', dot: 'bg-faint', weight: 2 },
};

export const TASK_CATEGORY_META: Record<TaskCategory, { key: string; target: NavTarget }> = {
  writing: { key: 'dashboard.tasks.category.writing', target: 'editor' },
  experiment: { key: 'dashboard.tasks.category.experiment', target: 'experiment' },
  review: { key: 'dashboard.tasks.category.review', target: 'review' },
  submission: { key: 'dashboard.tasks.category.submission', target: 'venue' },
  literature: { key: 'dashboard.tasks.category.literature', target: 'literature' },
  figure: { key: 'dashboard.tasks.category.figure', target: 'figure' },
};

export const TASK_MODULE_KEYS: Record<NavTarget, string> = {
  review: 'dashboard.tasks.module.review',
  experiment: 'dashboard.tasks.module.experiment',
  editor: 'dashboard.tasks.module.writing',
  figure: 'dashboard.tasks.module.figure',
  literature: 'dashboard.tasks.module.literature',
  venue: 'dashboard.tasks.module.submission',
};

export function taskTitle(task: Task, isZh: boolean): string {
  return isZh && task.titleZh ? task.titleZh : task.title;
}

function dueSortKey(task: Task): string {
  return task.dueDate ?? '9999-12-31T23:59:59';
}

/** Open tasks sorted by due date (then priority); completed tasks sorted by completion time. */
export function sortTasks(tasks: Task[]): Task[] {
  const open = tasks
    .filter((task) => task.status !== 'done')
    .sort((a, b) => {
      const byDue = dueSortKey(a).localeCompare(dueSortKey(b));
      if (byDue !== 0) return byDue;
      return TASK_PRIORITY_META[a.priority].weight - TASK_PRIORITY_META[b.priority].weight;
    });
  const done = tasks
    .filter((task) => task.status === 'done')
    .sort((a, b) => (b.completedAt ?? b.dueDate ?? b.createdAt).localeCompare(a.completedAt ?? a.dueDate ?? a.createdAt));
  return [...open, ...done];
}

export function taskCounts(tasks: Task[]): Record<TaskFilter, number> {
  return {
    all: tasks.length,
    in_progress: tasks.filter((task) => task.status === 'in_progress').length,
    todo: tasks.filter((task) => task.status === 'todo').length,
    done: tasks.filter((task) => task.status === 'done').length,
  };
}

export function filterTasks(tasks: Task[], filter: TaskFilter): Task[] {
  if (filter === 'all') return sortTasks(tasks);
  return sortTasks(tasks.filter((task) => task.status === filter));
}

/** Pick the module link most relevant to the current task list. */
export function primaryTaskModule(tasks: Task[]): NavTarget | null {
  const open = tasks.filter((task) => task.status !== 'done');
  if (!open.length) return null;
  const order: NavTarget[] = ['review', 'experiment', 'venue', 'figure', 'literature', 'editor'];
  for (const target of order) {
    if (open.some((task) => TASK_CATEGORY_META[task.category].target === target)) return target;
  }
  return null;
}

export type DueTone = 'danger' | 'warn' | 'muted' | 'ok';

export interface DueMeta {
  /** Compact label, e.g. “12月16日 / 逾期 1 天 / 今天截止”. */
  label: string;
  /** Full date for tooltips. */
  full: string;
  tone: DueTone;
  overdue: boolean;
  days: number | null;
}

export function taskDueMeta(task: Task, locale: Locale, t: (key: string, vars?: Record<string, string | number>) => string): DueMeta {
  if (task.status === 'done') {
    return {
      label: t('dashboard.tasks.doneAt', { time: shortDate(task.completedAt ?? task.createdAt, locale) }),
      full: formatDate(task.completedAt ?? task.createdAt, locale, { year: 'numeric', month: 'short', day: 'numeric' }),
      tone: 'ok',
      overdue: false,
      days: null,
    };
  }
  const days = daysUntil(task.dueDate);
  if (days === null || !task.dueDate) {
    return { label: t('dashboard.tasks.noDue'), full: t('dashboard.tasks.noDue'), tone: 'muted', overdue: false, days: null };
  }
  const full = formatDate(task.dueDate, locale, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  if (days < 0) {
    return { label: t('dashboard.tasks.overdue', { days: Math.abs(days) }), full, tone: 'danger', overdue: true, days };
  }
  if (days === 0) return { label: t('dashboard.tasks.dueToday'), full, tone: 'warn', overdue: false, days };
  if (days === 1) return { label: t('dashboard.tasks.dueTomorrow'), full, tone: 'warn', overdue: false, days };
  return {
    label: shortDate(task.dueDate, locale),
    full,
    tone: days <= 3 ? 'warn' : 'muted',
    overdue: false,
    days,
  };
}

/* ----------------------------- Literature ----------------------------- */

export const READING_STATUS_META: Record<ReadingStatus, { key: string; variant: BadgeVariant }> = {
  cited: { key: 'dashboard.lit.status.cited', variant: 'accent' },
  read: { key: 'dashboard.lit.status.read', variant: 'ok' },
  reading: { key: 'dashboard.lit.status.reading', variant: 'warn' },
  unread: { key: 'dashboard.lit.status.unread', variant: 'neutral' },
};

/** Most recently read first; items never read fall back to when they were added. */
export function sortReferences(refs: Reference[]): Reference[] {
  return [...refs].sort((a, b) => {
    const aTime = a.lastReadAt ?? a.addedAt;
    const bTime = b.lastReadAt ?? b.addedAt;
    return bTime.localeCompare(aTime);
  });
}

export function authorsLabel(ref: Reference, isZh: boolean, t: (key: string, vars?: Record<string, string | number>) => string): string {
  const authors = ref.authors.filter(Boolean);
  if (!authors.length) return '';
  if (authors.length === 1) return authors[0];
  if (authors.length === 2) return authors[0] + ' & ' + authors[1];
  return t('dashboard.lit.etal', { author: authors[0] });
}

/* ----------------------------- Experiments ----------------------------- */

export const EXPERIMENT_STATUS_META: Record<ExperimentStatus, { key: string; variant: BadgeVariant; pulse?: boolean }> = {
  completed: { key: 'dashboard.exp.status.completed', variant: 'ok' },
  running: { key: 'dashboard.exp.status.running', variant: 'accent', pulse: true },
  queued: { key: 'dashboard.exp.status.queued', variant: 'neutral' },
  failed: { key: 'dashboard.exp.status.failed', variant: 'danger' },
};

export function sortExperiments(experiments: Experiment[]): Experiment[] {
  return [...experiments].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function formatMetricValue(value: number, unit?: string): string {
  const num = Number.isInteger(value) ? String(value) : String(value);
  if (!unit) return num;
  if (unit === '%') return num + '%';
  return num + ' ' + unit;
}

/* ----------------------------- Dates & source parsing ----------------------------- */

export function shortDate(iso: string | undefined, locale: Locale): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return formatDate(iso, locale, sameYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' });
}

export function longDate(iso: string | undefined, locale: Locale): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return formatDate(iso, locale, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function deadlineDateTime(iso: string | undefined, locale: Locale): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return formatDate(iso, locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Count \section and \section* commands in the main manuscript. */
export function countSections(mainContent: string | undefined): number {
  if (!mainContent) return 0;
  const matches = mainContent.match(/\\section\*?\s*\{/g);
  return matches ? matches.length : 0;
}


/** Plain-text abstract excerpt from main.tex, if present. */
export function extractAbstract(content: string | undefined): string | undefined {
  if (!content) return undefined;
  const match = content.match(/\\begin\{abstract\}([\s\S]*?)\\end\{abstract\}/);
  if (!match) return undefined;
  const plain = match[1]
    .replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?/g, ' ')
    .replace(/[{}]/g, ' ')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain || undefined;
}


/* ----------------------------- Target venue ----------------------------- */

export function isVenueUnset(project: Project): boolean {
  const name = (project.targetVenue ?? '').trim();
  return !project.targetVenueId && (!name || name === '未设置');
}

export function resolveTargetVenue(project: Project, venues: Venue[]): Venue | undefined {
  if (project.targetVenueId) {
    const byId = venues.find((venue) => venue.id === project.targetVenueId);
    if (byId) return byId;
  }
  const name = (project.targetVenue ?? '').trim();
  if (!name || name === '未设置') return undefined;
  return venues.find(
    (venue) =>
      name === venue.shortName ||
      name === venue.shortName + ' ' + (venue.year ?? '') ||
      name.startsWith(venue.shortName + ' '),
  );
}

export function targetVenueLabel(project: Project, venues: Venue[]): string | null {
  if (isVenueUnset(project)) return null;
  const name = (project.targetVenue ?? '').trim();
  if (name) return name;
  const venue = resolveTargetVenue(project, venues);
  return venue ? venue.shortName + (venue.year ? ' ' + venue.year : '') : null;
}

export function projectDeadline(project: Project, venues: Venue[]): string | undefined {
  if (project.deadline) return project.deadline;
  return resolveTargetVenue(project, venues)?.submissionDeadline;
}

/** Venues that carry a submission deadline, soonest first. */
export function upcomingVenues(venues: Venue[], limit = 4): Venue[] {
  return venues
    .filter((venue) => Boolean(venue.submissionDeadline))
    .sort((a, b) => (a.submissionDeadline ?? '').localeCompare(b.submissionDeadline ?? ''))
    .slice(0, limit);
}

/* ----------------------------- Greeting ----------------------------- */

export function greetingKeys(hour: number): { named: string; anon: string } {
  if (hour >= 5 && hour < 12) return { named: 'dashboard.greeting.morning', anon: 'dashboard.greeting.morningAnon' };
  if (hour >= 12 && hour < 18) return { named: 'dashboard.greeting.afternoon', anon: 'dashboard.greeting.afternoonAnon' };
  if (hour >= 18 && hour < 23) return { named: 'dashboard.greeting.evening', anon: 'dashboard.greeting.eveningAnon' };
  return { named: 'dashboard.greeting.night', anon: 'dashboard.greeting.nightAnon' };
}

export function userFirstName(project: Project | undefined): string | null {
  if (!project) return null;
  const user =
    project.collaborators.find((c) => c.id === 'c-lin') ??
    project.collaborators.find((c) => /^lin\b/i.test(c.name)) ??
    project.collaborators[0];
  if (!user) return null;
  return user.name.split(/\s+/)[0] || null;
}

export function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}