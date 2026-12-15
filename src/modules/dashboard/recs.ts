import { daysUntil, formatNumber } from '@/lib/format';
import type { Experiment, Figure, Locale, PaperTable, Project, Reference, Task, Term, Venue } from '@/types';
import type { TranslateFn } from '@/i18n';
import type { QuickActionId } from './aiBridge';
import {
  TASK_CATEGORY_META,
  isVenueUnset,
  projectDeadline,
  shortDate,
  sortTasks,
  taskTitle,
  type NavTarget,
} from './helpers';

export type RecIcon =
  | 'terms'
  | 'task'
  | 'overdue'
  | 'table'
  | 'experiment'
  | 'next'
  | 'writingEmpty'
  | 'venueUnset'
  | 'termsEmpty'
  | 'refsEmpty'
  | 'figureEmpty'
  | 'allDone';

export type RecTone = 'accent' | 'teal' | 'violet' | 'warn' | 'info';

export type RecAction =
  | { kind: 'ai'; prompt: string; quickActionId: QuickActionId }
  | { kind: 'nav'; target: NavTarget }
  | { kind: 'table'; tableId: string };

export interface RecSlot {
  label: string;
  action: RecAction;
}

export interface Recommendation {
  id: string;
  icon: RecIcon;
  tone: RecTone;
  title: string;
  reason: string;
  primary: RecSlot;
  secondary?: RecSlot;
}

export interface RecInput {
  project: Project;
  tasks: Task[];
  terms: Term[];
  tables: PaperTable[];
  experiments: Experiment[];
  references: Reference[];
  figures: Figure[];
  venues: Venue[];
  locale: Locale;
  t: TranslateFn;
}

function duePhrase(task: Task, locale: Locale, t: TranslateFn): { text: string; overdue: boolean } {
  const days = daysUntil(task.dueDate);
  if (days === null || !task.dueDate) return { text: t('dashboard.ai.rec.task.due.none'), overdue: false };
  const date = shortDate(task.dueDate, locale);
  if (days < 0) return { text: t('dashboard.ai.rec.task.due.overdue', { days: Math.abs(days), date }), overdue: true };
  if (days === 0) return { text: t('dashboard.ai.rec.task.due.today'), overdue: false };
  if (days === 1) return { text: t('dashboard.ai.rec.task.due.tomorrow', { date }), overdue: false };
  return { text: t('dashboard.ai.rec.task.due.days', { date, days }), overdue: false };
}

function excerpt(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 1).trimEnd() + '…' : clean;
}

/**
 * Build 3–4 data-driven suggestions for the active project.
 * Every suggestion has a grounded reason, a primary action (AI prompt or navigation)
 * and, where useful, a secondary module link. No network or model calls happen here.
 */
export function buildRecommendations(input: RecInput): Recommendation[] {
  const { project, tasks, terms, tables, experiments, references, figures, venues, locale, t } = input;
  const isZh = locale === 'zh';
  const out: Recommendation[] = [];
  const push = (rec: Recommendation) => {
    if (out.length >= 4) return;
    if (out.some((item) => item.id === rec.id)) return;
    out.push(rec);
  };

  /* 1 — terminology bank */
  const reviewTerms = terms.filter((term) => term.status === 'needs_review');
  const pendingTerms = terms.filter((term) => term.status === 'pending');
  const pendingAll = [...reviewTerms, ...pendingTerms];
  if (pendingAll.length > 0) {
    const names = pendingAll.slice(0, 3).map((term) => term.en).join(isZh ? '、' : ', ');
    let reason = t('dashboard.ai.rec.terms.reasonPending', {
      total: terms.length,
      pending: pendingTerms.length,
      names,
    });
    if (reviewTerms.length > 0 && pendingTerms.length > 0) {
      reason = t('dashboard.ai.rec.terms.reasonReview', {
        total: terms.length,
        pending: pendingTerms.length,
        review: reviewTerms.length,
        names,
      });
    } else if (reviewTerms.length > 0) {
      reason = t('dashboard.ai.rec.terms.reasonReviewOnly', {
        total: terms.length,
        review: reviewTerms.length,
        names,
      });
    }
    push({
      id: 'terms',
      icon: 'terms',
      tone: 'teal',
      title: t('dashboard.ai.rec.terms.title'),
      reason,
      primary: {
        label: t('dashboard.ai.rec.terms.cta'),
        action: {
          kind: 'ai',
          quickActionId: 'termAudit',
          prompt: t('dashboard.ai.rec.terms.prompt', {
            project: project.name,
            total: terms.length,
            pending: pendingTerms.length,
            review: reviewTerms.length,
            names,
          }),
        },
      },
      secondary: { label: t('dashboard.ai.rec.terms.secondary'), action: { kind: 'nav', target: 'literature' } },
    });
  } else if (terms.length > 0) {
    push({
      id: 'terms',
      icon: 'terms',
      tone: 'teal',
      title: t('dashboard.ai.rec.terms.title'),
      reason: t('dashboard.ai.rec.terms.reasonAll', { total: terms.length }),
      primary: {
        label: t('dashboard.ai.rec.terms.cta'),
        action: {
          kind: 'ai',
          quickActionId: 'termAudit',
          prompt: t('dashboard.ai.rec.terms.promptAll', { project: project.name, total: terms.length }),
        },
      },
      secondary: { label: t('dashboard.ai.rec.terms.secondary'), action: { kind: 'nav', target: 'literature' } },
    });
  }

  /* 2 — next task (overdue / high-priority review first) */
  const openTasks = tasks.filter((task) => task.status !== 'done');
  const nextTask = sortTasks(openTasks)[0];
  if (nextTask) {
    const title = taskTitle(nextTask, isZh);
    const due = duePhrase(nextTask, locale, t);
    const titleKey = due.overdue
      ? 'dashboard.ai.rec.task.titleOverdue'
      : nextTask.priority === 'high'
        ? 'dashboard.ai.rec.task.titleHigh'
        : 'dashboard.ai.rec.task.titleNext';
    const reason = title + ' · ' + due.text;
    if (nextTask.category === 'review') {
      push({
        id: 'task',
        icon: due.overdue ? 'overdue' : 'task',
        tone: 'warn',
        title: t(titleKey),
        reason,
        primary: {
          label: t('dashboard.ai.rec.task.cta.ai'),
          action: {
            kind: 'ai',
            quickActionId: 'reviewPrep',
            prompt: t('dashboard.ai.rec.task.prompt', { task: title, due: due.text }),
          },
        },
        secondary: { label: t('dashboard.ai.rec.task.cta.review'), action: { kind: 'nav', target: 'review' } },
      });
    } else {
      const target = TASK_CATEGORY_META[nextTask.category].target;
      push({
        id: 'task',
        icon: due.overdue ? 'overdue' : 'task',
        tone: 'warn',
        title: t(titleKey),
        reason,
        primary: {
          label: t('dashboard.ai.rec.task.cta.' + nextTask.category),
          action: { kind: 'nav', target },
        },
      });
    }
  }

  /* 3 — table caption / experiment analysis */
  const table = tables[0];
  if (table) {
    const label = table.label || 'Table';
    push({
      id: 'table',
      icon: 'table',
      tone: 'accent',
      title: t('dashboard.ai.rec.table.title'),
      reason: t('dashboard.ai.rec.table.reason', {
        label,
        rows: table.rows.length,
        cols: table.columns.length,
      }),
      primary: {
        label: t('dashboard.ai.rec.table.cta'),
        action: {
          kind: 'ai',
          quickActionId: 'tableCaption',
          prompt: t('dashboard.ai.rec.table.prompt', {
            label,
            rows: table.rows.length,
            cols: table.columns.length,
            caption: excerpt(table.caption, 150),
          }),
        },
      },
      secondary: { label: t('dashboard.ai.rec.table.secondary'), action: { kind: 'table', tableId: table.id } },
    });
  } else if (experiments.length > 0) {
    const done = experiments.filter((exp) => exp.status === 'completed').length;
    const running = experiments.filter((exp) => exp.status === 'running').length;
    push({
      id: 'experiment',
      icon: 'experiment',
      tone: 'violet',
      title: t('dashboard.ai.rec.experiment.title'),
      reason: t('dashboard.ai.rec.experiment.reason', { total: experiments.length, done, running }),
      primary: {
        label: t('dashboard.ai.rec.experiment.cta'),
        action: {
          kind: 'ai',
          quickActionId: 'experimentAnalysis',
          prompt: t('dashboard.ai.rec.experiment.prompt', {
            project: project.name,
            total: experiments.length,
            done,
            running,
          }),
        },
      },
      secondary: { label: t('dashboard.ai.rec.experiment.secondary'), action: { kind: 'nav', target: 'experiment' } },
    });
  }

  /* 4 — plan the next days */
  const deadlineDays = daysUntil(projectDeadline(project, venues));
  const deadlineText =
    deadlineDays === null
      ? t('dashboard.ai.rec.next.deadlineNone')
      : deadlineDays > 0
        ? t('dashboard.ai.rec.next.deadlineDays', { days: deadlineDays })
        : deadlineDays === 0
          ? t('dashboard.context.dueToday')
          : t('dashboard.ai.rec.next.deadlineOverdue', { days: Math.abs(deadlineDays) });
  push({
    id: 'next',
    icon: 'next',
    tone: 'violet',
    title: t('dashboard.ai.rec.next.title'),
    reason: t('dashboard.ai.rec.next.reason', {
      progress: project.progress,
      deadline: deadlineText,
      open: openTasks.length,
    }),
    primary: {
      label: t('dashboard.ai.rec.next.cta'),
      action: {
        kind: 'ai',
        quickActionId: 'nextSteps',
        prompt: t('dashboard.ai.rec.next.prompt', {
          project: project.name,
          progress: project.progress,
          deadline: deadlineText,
          open: openTasks.length,
        }),
      },
    },
    secondary: { label: t('dashboard.ai.rec.next.secondary'), action: { kind: 'nav', target: 'editor' } },
  });

  /* Fallback suggestions for sparse / brand-new projects (fill up to 4). */
  if (out.length < 4) {
    const hasFiguresOrTables = figures.length > 0 || tables.length > 0;
    const lowWordRatio =
      project.wordCount === 0 || (project.targetWords > 0 && project.wordCount / project.targetWords < 0.15);
    if (lowWordRatio) {
      push({
        id: 'writingEmpty',
        icon: 'writingEmpty',
        tone: 'accent',
        title: t('dashboard.ai.rec.writingEmpty.title'),
        reason: t('dashboard.ai.rec.writingEmpty.reason', {
          words: formatNumber(project.wordCount, locale),
          target: formatNumber(project.targetWords, locale),
        }),
        primary: { label: t('dashboard.ai.rec.writingEmpty.cta'), action: { kind: 'nav', target: 'editor' } },
      });
    }
    if (isVenueUnset(project)) {
      push({
        id: 'venueUnset',
        icon: 'venueUnset',
        tone: 'info',
        title: t('dashboard.ai.rec.venueUnset.title'),
        reason: t('dashboard.ai.rec.venueUnset.reason'),
        primary: { label: t('dashboard.ai.rec.venueUnset.cta'), action: { kind: 'nav', target: 'venue' } },
      });
    }
    if (terms.length === 0) {
      push({
        id: 'termsEmpty',
        icon: 'termsEmpty',
        tone: 'teal',
        title: t('dashboard.ai.rec.termsEmpty.title'),
        reason: t('dashboard.ai.rec.termsEmpty.reason'),
        primary: { label: t('dashboard.ai.rec.termsEmpty.cta'), action: { kind: 'nav', target: 'literature' } },
      });
    }
    if (references.length === 0) {
      push({
        id: 'refsEmpty',
        icon: 'refsEmpty',
        tone: 'teal',
        title: t('dashboard.ai.rec.refsEmpty.title'),
        reason: t('dashboard.ai.rec.refsEmpty.reason'),
        primary: { label: t('dashboard.ai.rec.refsEmpty.cta'), action: { kind: 'nav', target: 'literature' } },
      });
    }
    if (!hasFiguresOrTables && experiments.length === 0) {
      push({
        id: 'figureEmpty',
        icon: 'figureEmpty',
        tone: 'info',
        title: t('dashboard.ai.rec.figureEmpty.title'),
        reason: t('dashboard.ai.rec.figureEmpty.reason'),
        primary: { label: t('dashboard.ai.rec.figureEmpty.cta'), action: { kind: 'nav', target: 'figure' } },
      });
    }
    if (tasks.length > 0 && openTasks.length === 0) {
      push({
        id: 'allDone',
        icon: 'allDone',
        tone: 'info',
        title: t('dashboard.ai.rec.allDone.title'),
        reason: t('dashboard.ai.rec.allDone.reason'),
        primary: { label: t('dashboard.ai.rec.allDone.cta'), action: { kind: 'nav', target: 'venue' } },
      });
    }
  }

  return out;
}
