import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowRight, Check, ChevronDown, ChevronUp, ListTodo, Plus, SearchX } from 'lucide-react';
import { Button, EmptyState } from '@/components/ui';
import { useI18n, translate } from '@/i18n';
import { cn } from '@/lib/cn';
import { uid } from '@/lib/format';
import { navigateTo, openMainEditor } from '@/lib/navigation';
import { useProjectStore } from '@/store/useProjectStore';
import { toastSuccess } from '@/store/useToastStore';
import type { Task } from '@/types';
import {
  TASK_CATEGORY_META,
  TASK_FILTERS,
  TASK_MODULE_KEYS,
  TASK_PRIORITY_META,
  filterTasks,
  primaryTaskModule,
  taskCounts,
  taskDueMeta,
  taskTitle,
  type DueTone,
  type NavTarget,
  type TaskFilter,
} from '../helpers';
import { ActionLink, DashboardPanel, PanelHeader } from './Panel';

const DUE_TONE: Record<DueTone, string> = {
  danger: 'font-medium text-danger',
  warn: 'font-medium text-warn',
  muted: 'text-faint',
  ok: 'text-faint',
};

interface TaskPanelProps {
  projectId: string;
  /** Tasks after the in-project filter (or all project tasks when not searching). */
  tasks: Task[];
  /** All tasks for the active project; used for totals, module link and empty states. */
  allTasks: Task[];
  searching: boolean;
  searchQuery: string;
  onClearSearch: () => void;
}

export function TaskPanel({
  projectId,
  tasks,
  allTasks,
  searching,
  searchQuery,
  onClearSearch,
}: TaskPanelProps) {
  const { t, locale, isZh } = useI18n();
  const toggleTask = useProjectStore((state) => state.toggleTask);
  const addTask = useProjectStore((state) => state.addTask);

  const [filter, setFilter] = useState<TaskFilter>('all');
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState('');
  const [flashId, setFlashId] = useState<string | null>(null);
  const flashTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    };
  }, []);

  // A new search query always starts from the default "All" view, collapsed.
  useEffect(() => {
    if (searchQuery) {
      setFilter('all');
      setExpanded(false);
    }
  }, [searchQuery]);

  const counts = useMemo(() => taskCounts(tasks), [tasks]);
  const list = useMemo(() => filterTasks(tasks, filter), [tasks, filter]);
  const visible = expanded ? list : list.slice(0, 5);
  const hiddenCount = list.length - visible.length;
  const moduleTarget = useMemo(() => primaryTaskModule(allTasks), [allTasks]);
  const openCount = counts.in_progress + counts.todo;

  const filterLabels: Record<TaskFilter, string> = {
    all: t('dashboard.tasks.filter.all'),
    in_progress: t('dashboard.tasks.filter.inProgress'),
    todo: t('dashboard.tasks.filter.todo'),
    done: t('dashboard.tasks.filter.done'),
  };

  const openTarget = (target: NavTarget) => {
    if (target === 'editor') openMainEditor(projectId);
    else navigateTo(target);
  };

  const selectFilter = (next: TaskFilter) => {
    setFilter(next);
    setExpanded(false);
  };

  const handleToggle = (task: Task) => {
    const wasDone = task.status === 'done';
    toggleTask(task.id);
    const title = taskTitle(task, isZh);
    if (wasDone) {
      toastSuccess(t('dashboard.tasks.reopenedTitle'), t('dashboard.tasks.reopenedDesc', { title }));
    } else {
      toastSuccess(t('dashboard.tasks.completedTitle'), t('dashboard.tasks.completedDesc', { title }));
    }
  };

  const handleAdd = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = draft.trim();
    const title = typed || t('dashboard.tasks.defaultTitle');
    const titleZh = typed || translate('zh', 'dashboard.tasks.defaultTitle');
    const now = new Date().toISOString();
    const task: Task = {
      id: uid('task'),
      projectId,
      title,
      titleZh,
      status: 'todo',
      priority: 'medium',
      category: 'writing',
      createdAt: now,
    };
    if (searching) onClearSearch();
    addTask(task);
    setDraft('');
    setFilter('all');
    setExpanded(true);
    setFlashId(task.id);
    toastSuccess(
      t('dashboard.tasks.addedTitle'),
      t('dashboard.tasks.addedDesc', { title: taskTitle(task, isZh) }),
    );
    window.setTimeout(() => {
      const el = document.querySelector('[data-testid="dashboard-task-' + task.id + '"]');
      if (el && typeof (el as HTMLElement).scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }, 90);
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlashId(null), 2400);
  };

  return (
    <DashboardPanel data-testid="dashboard-tasks">
      <PanelHeader
        icon={ListTodo}
        tone="accent"
        title={t('dashboard.tasks.title')}
        meta={
          searching
            ? t('dashboard.tasks.metaMatched', { matched: counts.all, total: allTasks.length })
            : t('dashboard.tasks.meta', { total: counts.all, open: openCount })
        }
        action={
          moduleTarget ? (
            <ActionLink
              iconRight={ArrowRight}
              onClick={() => openTarget(moduleTarget)}
              data-testid="dashboard-tasks-module-link"
              title={t('dashboard.tasks.openRelated') + ' · ' + t(TASK_MODULE_KEYS[moduleTarget])}
            >
              {t(TASK_MODULE_KEYS[moduleTarget])}
            </ActionLink>
          ) : undefined
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b border-line-soft px-3.5 py-2">
        <div
          role="group"
          aria-label={t('dashboard.tasks.filterAria')}
          className="flex flex-wrap items-center gap-1"
        >
          {TASK_FILTERS.map((key) => {
            const active = filter === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                data-testid={'dashboard-task-filter-' + key}
                onClick={() => selectFilter(key)}
                className={cn(
                  'inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-[11px] font-medium transition-colors',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-surface',
                  active
                    ? 'border-accent-line/60 bg-accent-soft text-accent'
                    : 'border-transparent text-muted hover:bg-surface-2 hover:text-ink',
                )}
              >
                {filterLabels[key]}
                <span
                  className={cn(
                    'text-[10px] tabular-nums',
                    active ? 'text-accent/80' : 'text-faint',
                  )}
                >
                  {counts[key]}
                </span>
              </button>
            );
          })}
        </div>
        <span className="text-[10px] tabular-nums text-faint">
          {t('dashboard.tasks.footerSummary', { done: counts.done, total: counts.all })}
        </span>
      </div>

      <div className="min-h-0 flex-1">
        {allTasks.length === 0 ? (
          <EmptyState
            compact
            icon={ListTodo}
            title={t('dashboard.tasks.empty')}
            description={t('dashboard.tasks.emptyHint')}
            className="mx-4 my-4"
          />
        ) : tasks.length === 0 && searching ? (
          <EmptyState
            compact
            icon={SearchX}
            title={t('dashboard.tasks.emptySearch')}
            description={t('dashboard.tasks.emptySearchDesc', { query: searchQuery })}
            className="mx-4 my-4"
            action={
              <Button size="xs" variant="secondary" onClick={onClearSearch}>
                {t('dashboard.filter.clearSearch')}
              </Button>
            }
          />
        ) : list.length === 0 ? (
          <EmptyState
            compact
            icon={ListTodo}
            title={t('dashboard.tasks.emptyFilter')}
            description={t('dashboard.tasks.emptyFilterHint')}
            className="mx-4 my-4"
            action={
              <Button size="xs" variant="secondary" onClick={() => selectFilter('all')}>
                {t('dashboard.tasks.filter.all')}
              </Button>
            }
          />
        ) : (
          <ul className="divide-y divide-line-soft">
            {visible.map((task) => {
              const done = task.status === 'done';
              const title = taskTitle(task, isZh);
              const due = taskDueMeta(task, locale, t);
              const category = TASK_CATEGORY_META[task.category];
              const priority = TASK_PRIORITY_META[task.priority];
              return (
                <li
                  key={task.id}
                  data-testid={'dashboard-task-' + task.id}
                  className={cn(
                    'flex items-start gap-2.5 px-4 py-2.5 transition-colors duration-300',
                    flashId === task.id ? 'bg-accent-soft' : 'hover:bg-surface-2/50',
                  )}
                >
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={done}
                    aria-label={
                      done
                        ? t('dashboard.tasks.reopenAria', { title })
                        : t('dashboard.tasks.markDoneAria', { title })
                    }
                    data-testid={'dashboard-task-check-' + task.id}
                    onClick={() => handleToggle(task)}
                    className={cn(
                      'mt-[2px] grid h-[15px] w-[15px] shrink-0 place-items-center rounded-[4px] border transition-colors',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-surface',
                      done
                        ? 'border-accent bg-accent text-accent-ink'
                        : 'border-line-strong bg-surface hover:border-accent hover:bg-accent-soft',
                    )}
                  >
                    {done ? <Check className="h-3 w-3" strokeWidth={3} aria-hidden="true" /> : null}
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => openTarget(category.target)}
                        title={t('dashboard.tasks.openRelated') + ' · ' + t(TASK_MODULE_KEYS[category.target])}
                        className={cn(
                          'min-w-0 rounded-sm text-left text-[12.5px] font-medium leading-snug transition-colors hover:text-accent',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                          done ? 'text-muted line-through decoration-line-strong' : 'text-ink',
                        )}
                      >
                        {title}
                      </button>
                      <span
                        title={due.full}
                        className={cn(
                          'mt-[1px] shrink-0 whitespace-nowrap text-[10.5px] tabular-nums',
                          DUE_TONE[due.tone],
                        )}
                      >
                        {due.label}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-faint">
                      <span className="inline-flex items-center gap-1">
                        <span
                          className={cn('h-1.5 w-1.5 rounded-full', priority.dot)}
                          aria-hidden="true"
                        />
                        {t(priority.key)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{t(category.key)}</span>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {list.length > 5 ? (
        <div className="flex items-center justify-between gap-2 border-t border-line-soft px-3.5 py-1.5">
          <button
            type="button"
            aria-expanded={expanded}
            data-testid="dashboard-tasks-expand"
            onClick={() => setExpanded((value) => !value)}
            className={cn(
              'inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-[11px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-ink',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
            )}
          >
            {expanded ? (
              <ChevronUp className="h-3 w-3" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3 w-3" aria-hidden="true" />
            )}
            {expanded ? t('dashboard.tasks.collapse') : t('dashboard.tasks.expandMore', { count: list.length })}
          </button>
          {hiddenCount > 0 ? (
            <span className="text-[10px] tabular-nums text-faint">
              {visible.length} / {list.length}
            </span>
          ) : null}
        </div>
      ) : null}

      <form
        onSubmit={handleAdd}
        className="flex shrink-0 items-center gap-1.5 border-t border-line-soft bg-surface-2/40 px-3.5 py-2.5"
      >
        <input
          type="text"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          maxLength={120}
          placeholder={t('dashboard.tasks.addPlaceholder')}
          aria-label={t('dashboard.tasks.addAria')}
          data-testid="dashboard-add-task"
          autoComplete="off"
          className="input-base h-7 min-w-0 flex-1 text-[12px]"
        />
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          icon={Plus}
          aria-label={t('dashboard.tasks.addButtonAria')}
          data-testid="dashboard-add-task-submit"
        >
          {t('dashboard.tasks.addButton')}
        </Button>
      </form>
    </DashboardPanel>
  );
}
