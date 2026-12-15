import { translate } from '@/i18n';
import type { Experiment, Reference, Task } from '@/types';
import {
  EXPERIMENT_STATUS_META,
  READING_STATUS_META,
  TASK_CATEGORY_META,
  TASK_PRIORITY_META,
  formatMetricValue,
} from './helpers';

const TASK_STATUS_KEYS: Record<Task['status'], string> = {
  todo: 'dashboard.tasks.filter.todo',
  in_progress: 'dashboard.tasks.filter.inProgress',
  done: 'dashboard.tasks.filter.done',
};

/** Split a query into lowercase tokens (AND semantics across tokens). */
export function normalizeQuery(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

function both(key: string): string {
  return translate('zh', key) + ' ' + translate('en', key);
}

function matches(haystack: string, tokens: string[]): boolean {
  if (!tokens.length) return true;
  const text = haystack.toLowerCase();
  return tokens.every((token) => text.includes(token));
}

export function taskHaystack(task: Task): string {
  return [
    task.title,
    task.titleZh ?? '',
    task.description ?? '',
    task.descriptionZh ?? '',
    task.category,
    both(TASK_CATEGORY_META[task.category].key),
    task.priority,
    both(TASK_PRIORITY_META[task.priority].key),
    task.status,
    both(TASK_STATUS_KEYS[task.status]),
  ].join(' ');
}

export function referenceHaystack(ref: Reference): string {
  return [
    ref.title,
    ref.key,
    ref.authors.join(' '),
    ref.venue,
    ref.venueShort,
    String(ref.year),
    ref.type,
    ref.tags.join(' '),
    ref.summary ?? '',
    ref.notes ?? '',
    ref.abstract ?? '',
    ref.doi ?? '',
    ref.status,
    both(READING_STATUS_META[ref.status].key),
  ].join(' ');
}

export function experimentHaystack(exp: Experiment): string {
  return [
    exp.name,
    exp.runId,
    exp.dataset,
    exp.backbone ?? '',
    exp.tags.join(' '),
    exp.notes ?? '',
    exp.loggedBy ?? '',
    exp.status,
    both(EXPERIMENT_STATUS_META[exp.status].key),
    ...exp.metrics.map((metric) => metric.name + ' ' + formatMetricValue(metric.value, metric.unit)),
    ...exp.params.map((param) => param.key + ' ' + param.value),
  ].join(' ');
}

export function filterTasksByQuery(tasks: Task[], tokens: string[]): Task[] {
  if (!tokens.length) return tasks;
  return tasks.filter((task) => matches(taskHaystack(task), tokens));
}

export function filterReferencesByQuery(references: Reference[], tokens: string[]): Reference[] {
  if (!tokens.length) return references;
  return references.filter((ref) => matches(referenceHaystack(ref), tokens));
}

export function filterExperimentsByQuery(experiments: Experiment[], tokens: string[]): Experiment[] {
  if (!tokens.length) return experiments;
  return experiments.filter((exp) => matches(experimentHaystack(exp), tokens));
}

export interface ProjectSearchResult {
  tasks: Task[];
  references: Reference[];
  experiments: Experiment[];
  count: number;
}

export function filterProjectContent(input: {
  tasks: Task[];
  references: Reference[];
  experiments: Experiment[];
  tokens: string[];
}): ProjectSearchResult {
  const tasks = filterTasksByQuery(input.tasks, input.tokens);
  const references = filterReferencesByQuery(input.references, input.tokens);
  const experiments = filterExperimentsByQuery(input.experiments, input.tokens);
  return { tasks, references, experiments, count: tasks.length + references.length + experiments.length };
}
