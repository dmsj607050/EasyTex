import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  FolderKanban,
  History,
  Inbox,
  ListChecks,
  MessageSquare,
  MessagesSquare,
  PenLine,
  Star,
} from 'lucide-react';
import type { SubmissionStatus } from '@/types';
import { useI18n } from '@/i18n';
import { navigateTo } from '@/lib/navigation';
import { cn } from '@/lib/cn';
import { Badge, Button, EmptyState, PageHeader } from '@/components/ui';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { toastSuccess } from '@/store/useToastStore';
import { RebuttalTab } from './RebuttalTab';
import { ReviewOverview } from './ReviewOverview';
import { ReviewsTab } from './ReviewsTab';
import { RevisionLogTab } from './RevisionLogTab';
import { TasksTab } from './TasksTab';
import {
  doneTaskCount,
  pickDefaultSubmission,
  submissionStatusVariant,
  submissionYear,
  type ReviewTabId,
} from './reviewUtils';
import './review.css';

export default function ReviewWorkspace() {
  const { t, locale } = useI18n();
  const activeProjectId = useAppStore((state) => state.activeProjectId);
  const projects = useProjectStore((state) => state.projects);
  const submissions = useProjectStore((state) => state.submissions);
  const reviewComments = useProjectStore((state) => state.reviewComments);
  const tasks = useProjectStore((state) => state.tasks);
  const updateSubmission = useProjectStore((state) => state.updateSubmission);

  const project = projects.find((item) => item.id === activeProjectId) ?? null;

  const projectSubmissions = useMemo(
    () => submissions.filter((submission) => submission.projectId === activeProjectId),
    [submissions, activeProjectId],
  );
  const projectComments = useMemo(
    () => reviewComments.filter((comment) => comment.projectId === activeProjectId),
    [reviewComments, activeProjectId],
  );
  const projectTasks = useMemo(
    () => tasks.filter((task) => task.projectId === activeProjectId),
    [tasks, activeProjectId],
  );

  const defaultSubmission = useMemo(
    () => pickDefaultSubmission(projectSubmissions, projectComments),
    [projectSubmissions, projectComments],
  );

  const [selectedId, setSelectedId] = useState<string | null>(() => defaultSubmission?.id ?? null);
  const [tab, setTab] = useState<ReviewTabId>('reviews');
  const previousProjectId = useRef(activeProjectId);
  const tablistId = useId();

  useEffect(() => {
    if (previousProjectId.current !== activeProjectId) {
      previousProjectId.current = activeProjectId;
      setSelectedId(defaultSubmission?.id ?? null);
      setTab('reviews');
      return;
    }
    if (selectedId && projectSubmissions.some((submission) => submission.id === selectedId)) return;
    setSelectedId(defaultSubmission?.id ?? null);
  }, [activeProjectId, defaultSubmission, projectSubmissions, selectedId]);

  const selected =
    projectSubmissions.find((submission) => submission.id === selectedId) ?? defaultSubmission;

  const selectedComments = useMemo(
    () => (selected ? projectComments.filter((comment) => comment.submissionId === selected.id) : []),
    [projectComments, selected],
  );
  const selectedTasks = useMemo(
    () => (selected ? projectTasks.filter((task) => task.submissionId === selected.id) : []),
    [projectTasks, selected],
  );

  const tabs: Array<{
    id: ReviewTabId;
    label: string;
    icon: typeof MessageSquare;
    count: number | null;
  }> = selected
    ? [
        {
          id: 'reviews',
          label: t('review.tab.reviews'),
          icon: MessageSquare,
          count: selectedComments.length,
        },
        { id: 'rebuttal', label: t('review.tab.rebuttal'), icon: PenLine, count: null },
        {
          id: 'tasks',
          label: t('review.tab.tasks'),
          icon: ListChecks,
          count: selectedTasks.length,
        },
        {
          id: 'revisions',
          label: t('review.tab.revisions'),
          icon: History,
          count: selected.revisionLog?.length ?? 0,
        },
      ]
    : [];

  const handleTabChange = (next: ReviewTabId) => {
    setTab(next);
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex = index;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabs.length - 1;
    else return;
    event.preventDefault();
    const next = tabs[nextIndex];
    if (!next) return;
    setTab(next.id);
    requestAnimationFrame(() => {
      document.getElementById('review-tab-' + next.id)?.focus();
    });
  };

  const handleStatusChange = (status: SubmissionStatus) => {
    if (!selected) return;
    updateSubmission(selected.id, { status });
    toastSuccess(
      t('review.overview.statusChanged'),
      t('review.overview.statusChangedDesc', { status: t('review.subStatus.' + status) }),
    );
  };

  return (
    <div
      data-testid="review-workspace"
      className="h-full min-h-0 overflow-y-auto bg-canvas text-ink"
    >
      <div className="rv-page mx-auto w-full max-w-[860px] px-5 py-5">
        <PageHeader
          eyebrow={t('review.eyebrow')}
          icon={MessagesSquare}
          title={t('review.title')}
          description={t('review.subtitle')}
          meta={
            <>
              {project ? (
                <Badge variant="outline" className="gap-1.5">
                  <FolderKanban className="h-3 w-3 text-muted" aria-hidden="true" />
                  {project.name}
                </Badge>
              ) : null}
              <Badge variant="warn" dot>
                {t('review.demoBadge')}
              </Badge>
            </>
          }
          actions={
            <Button
              data-testid="review-venue-link"
              variant="secondary"
              size="sm"
              iconRight={ArrowUpRight}
              onClick={() => navigateTo('venue')}
            >
              {t('review.venueCta')}
            </Button>
          }
        />

        {projectSubmissions.length === 0 || !selected ? (
          <div className="mt-5" data-testid="review-empty-submissions">
            <EmptyState
              icon={Inbox}
              title={t('review.submissions.noneTitle')}
              description={t('review.submissions.noneDesc')}
              action={
                <Button
                  data-testid="review-empty-submissions-cta"
                  variant="primary"
                  size="sm"
                  iconRight={ArrowUpRight}
                  onClick={() => navigateTo('venue')}
                >
                  {t('review.submissions.noneCta')}
                </Button>
              }
            />
          </div>
        ) : (
          <>
            {/* Submission switcher */}
            <div className="mt-4">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <span className="eyebrow inline-flex items-center gap-1.5">
                  <FolderKanban className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  {t('review.submissions.label')}
                </span>
                <span className="text-[10px] text-faint">{t('review.submissions.groupAria')}</span>
              </div>
              <div
                role="group"
                aria-label={t('review.submissions.groupAria')}
                className="rv-sub-grid"
              >
                {projectSubmissions.map((submission) => {
                  const isSelected = submission.id === selected.id;
                  const year = submissionYear(submission);
                  const subComments = projectComments.filter(
                    (comment) => comment.submissionId === submission.id,
                  );
                  const subTasks = projectTasks.filter(
                    (task) => task.submissionId === submission.id,
                  );
                  const done = doneTaskCount(subTasks);
                  return (
                    <button
                      key={submission.id}
                      type="button"
                      data-testid={'review-submission-' + submission.id}
                      aria-pressed={isSelected}
                      aria-label={t('review.submissions.selectAria', {
                        venue: submission.venueName,
                      })}
                      onClick={() => setSelectedId(submission.id)}
                      className={cn(
                        'group relative flex min-w-0 flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-left transition-colors',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas',
                        isSelected
                          ? 'border-accent-line bg-accent-softer shadow-sm'
                          : 'border-line bg-surface hover:border-line-strong hover:bg-surface-2',
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="mono text-[11px] font-semibold tracking-wide text-ink">
                          {submission.venueShort}
                        </span>
                        {year ? <span className="mono text-[10.5px] text-faint">{year}</span> : null}
                        <Badge variant={submissionStatusVariant(submission.status)} size="xs" dot>
                          {t('review.subStatus.' + submission.status)}
                        </Badge>
                        {submission.isPrimary ? (
                          <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-[10px] font-medium text-accent">
                            <Star className="h-3 w-3 fill-current" aria-hidden="true" />
                            {t('review.submissions.primary')}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] text-muted">
                        <span className="inline-flex items-center gap-1">
                          <MessageSquare className="h-3 w-3" aria-hidden="true" />
                          {subComments.length === 1
                            ? t('review.submissions.reviewsOne')
                            : t('review.submissions.reviewsCount', { count: subComments.length })}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <ListChecks className="h-3 w-3" aria-hidden="true" />
                          {t('review.submissions.tasksCount', { done, total: subTasks.length })}
                        </span>
                        {isSelected ? (
                          <span className="ml-auto inline-flex items-center gap-1 text-[10px] font-medium text-accent">
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            {t('review.submissions.selected')}
                          </span>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Overview strip */}
            <ReviewOverview
              submission={selected}
              comments={selectedComments}
              tasks={selectedTasks}
              locale={locale}
              t={t}
              onStatusChange={handleStatusChange}
            />

            {/* Tabs */}
            <div
              role="tablist"
              id={tablistId}
              aria-label={t('review.tablist')}
              data-testid="review-tabs"
              className="mt-4 flex items-center gap-0.5 overflow-x-auto border-b border-line no-scrollbar"
            >
              {tabs.map((item, index) => {
                const Icon = item.icon;
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    id={'review-tab-' + item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-controls={'review-panel-' + item.id}
                    tabIndex={active ? 0 : -1}
                    data-testid={'review-tab-' + item.id}
                    onClick={() => handleTabChange(item.id)}
                    onKeyDown={(event) => handleTabKeyDown(event, index)}
                    className={cn(
                      'relative inline-flex h-9 shrink-0 items-center gap-1.5 px-2.5 text-[12px] font-medium transition-colors sm:px-3',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70',
                      active ? 'text-ink' : 'text-muted hover:text-ink',
                    )}
                  >
                    <Icon
                      className={cn('h-3.5 w-3.5', active ? 'text-accent' : 'text-faint')}
                      aria-hidden="true"
                    />
                    {item.label}
                    {item.count !== null ? (
                      <span
                        className={cn(
                          'rounded-sm px-1 text-[10px] font-medium tabular-nums leading-[16px]',
                          active ? 'bg-accent-soft text-accent' : 'bg-surface-2 text-faint',
                        )}
                      >
                        {item.count}
                      </span>
                    ) : null}
                    {active ? (
                      <span
                        className="absolute inset-x-1.5 -bottom-px h-[2px] rounded-full bg-accent"
                        aria-hidden="true"
                      />
                    ) : null}
                  </button>
                );
              })}
            </div>

            <div
              role="tabpanel"
              id={'review-panel-' + tab}
              aria-labelledby={'review-tab-' + tab}
              className="pb-2"
            >
              {tab === 'reviews' ? (
                <ReviewsTab
                  key={selected.id}
                  submission={selected}
                  comments={projectComments}
                  tasks={projectTasks}
                  onGoToTab={handleTabChange}
                />
              ) : null}
              {tab === 'rebuttal' ? (
                <RebuttalTab key={selected.id} submission={selected} comments={projectComments} />
              ) : null}
              {tab === 'tasks' ? (
                <TasksTab
                  key={selected.id}
                  submission={selected}
                  comments={projectComments}
                  tasks={projectTasks}
                />
              ) : null}
              {tab === 'revisions' ? (
                <RevisionLogTab key={selected.id} submission={selected} />
              ) : null}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
