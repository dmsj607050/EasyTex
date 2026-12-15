import { useCallback, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  Clock,
  ExternalLink,
  FileText,
  Info,
  Plus,
  Star,
  Target,
  Trash2,
} from 'lucide-react';
import type { Project, Submission, SubmissionStatus, Venue } from '@/types';
import { localDayDiff } from '@/services/venues';
import { Badge, Button, EmptyState, Modal } from '@/components/ui';
import { useProjectStore } from '@/store/useProjectStore';
import { useToastStore } from '@/store/useToastStore';
import { useI18n } from '@/i18n';
import { navigateTo } from '@/lib/navigation';
import { cn } from '@/lib/cn';
import { formatDate, formatDateTime, formatDeadline } from '@/lib/format';
import { CountdownBadge } from './VenueBits';
import { statusVariant } from './venueUtils';

interface TargetsPanelProps {
  project: Project;
  venues: Venue[];
  submissions: Submission[];
  onOpenVenue: (venueId: string) => void;
  onOpenAdd: () => void;
}

const STATUS_OPTIONS: SubmissionStatus[] = [
  'draft',
  'submitted',
  'under_review',
  'major_revision',
  'minor_revision',
  'accepted',
  'rejected',
];

function isFinalStatus(status: SubmissionStatus): boolean {
  return status === 'accepted' || status === 'rejected';
}

function targetDueIso(submission: Submission, venue: Venue | undefined): string | undefined {
  if (isFinalStatus(submission.status)) {
    return submission.decisionDate ?? submission.decisionDue ?? venue?.submissionDeadline;
  }
  return submission.decisionDue ?? venue?.submissionDeadline;
}

function dueOrder(submission: Submission, venue: Venue | undefined): number {
  const iso = submission.decisionDue ?? venue?.submissionDeadline;
  if (!iso) return Number.POSITIVE_INFINITY;
  const time = new Date(iso).getTime();
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
}

/** Submission targets for the active project: status, primary target, remove, add + review links. */
export function TargetsPanel({ project, venues, submissions, onOpenVenue, onOpenAdd }: TargetsPanelProps) {
  const { t, locale } = useI18n();
  const push = useToastStore((s) => s.push);
  const [removeTarget, setRemoveTarget] = useState<Submission | null>(null);
  const closeRemove = useCallback(() => setRemoveTarget(null), []);

  const venueMap = useMemo(() => new Map(venues.map((v) => [v.id, v])), [venues]);
  const sorted = useMemo(() => {
    return [...submissions].sort((a, b) => {
      if (!!a.isPrimary !== !!b.isPrimary) return a.isPrimary ? -1 : 1;
      const av = dueOrder(a, venueMap.get(a.venueId));
      const bv = dueOrder(b, venueMap.get(b.venueId));
      if (av !== bv) return av - bv;
      return a.venueName.localeCompare(b.venueName, 'en');
    });
  }, [submissions, venueMap]);

  const setPrimary = (submission: Submission) => {
    const state = useProjectStore.getState();
    const current = state.submissions.find((s) => s.id === submission.id);
    if (!current) return;
    if (current.isPrimary) {
      push({
        kind: 'info',
        title: t('venue.toast.primaryAlready.title'),
        description: t('venue.toast.primaryAlready.desc', { name: current.venueName }),
      });
      return;
    }
    const projectSubs = state.submissions.filter((s) => s.projectId === project.id);
    for (const sub of projectSubs) {
      const next = sub.id === submission.id;
      if (!!sub.isPrimary !== next) state.updateSubmission(sub.id, { isPrimary: next });
    }
    state.updateProject(project.id, { targetVenue: current.venueName, targetVenueId: current.venueId });
    push({
      kind: 'success',
      title: t('venue.toast.primarySet.title', { name: current.venueName }),
      description: t('venue.toast.primarySet.desc'),
    });
  };

  const handleStatusChange = (submission: Submission, status: SubmissionStatus) => {
    if (submission.status === status) return;
    const state = useProjectStore.getState();
    const patch: Partial<Submission> = { status };
    const nowIso = new Date().toISOString();
    if (status === 'submitted' && !submission.submittedAt) patch.submittedAt = nowIso;
    if (isFinalStatus(status)) patch.decisionDate = nowIso;
    state.updateSubmission(submission.id, patch);
    push({
      kind: 'success',
      title: t('venue.toast.statusUpdated.title'),
      description: t('venue.toast.statusUpdated.desc', {
        name: submission.venueName,
        status: t(`venue.status.${status}`),
      }),
    });
  };

  const confirmRemove = () => {
    if (!removeTarget) return;
    const state = useProjectStore.getState();
    const target = state.submissions.find((s) => s.id === removeTarget.id) ?? removeTarget;
    const wasPrimary = !!target.isPrimary;
    const remaining = state.submissions.filter((s) => s.projectId === target.projectId && s.id !== target.id);
    state.deleteSubmission(target.id);
    let promotedName: string | undefined;
    if (wasPrimary && remaining.length > 0) {
      const localVenues = new Map(state.venues.map((v) => [v.id, v]));
      const sortedRemaining = [...remaining].sort(
        (a, b) => dueOrder(a, localVenues.get(a.venueId)) - dueOrder(b, localVenues.get(b.venueId)),
      );
      const promoted = sortedRemaining[0];
      state.updateSubmission(promoted.id, { isPrimary: true });
      state.updateProject(target.projectId, { targetVenue: promoted.venueName, targetVenueId: promoted.venueId });
      promotedName = promoted.venueName;
    }
    push({
      kind: 'info',
      title: t('venue.toast.targetRemoved.title', { name: target.venueName }),
      description: promotedName
        ? t('venue.toast.targetRemovedPromoted.desc', { name: promotedName })
        : t('venue.toast.targetRemoved.desc'),
    });
    setRemoveTarget(null);
  };

  const removeOthers = removeTarget ? submissions.filter((s) => s.id !== removeTarget.id).length : 0;

  return (
    <div className="mt-3 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-ink">{t('venue.targets.title')}</h2>
            <Badge variant="warn" size="xs">
              {t('venue.demo.badge')}
            </Badge>
            {submissions.length > 0 ? (
              <Badge variant="neutral" size="xs">
                {t('venue.targets.count', { count: submissions.length })}
              </Badge>
            ) : null}
          </div>
          <p className="mt-1 max-w-2xl text-[11.5px] leading-relaxed text-muted">
            {t('venue.targets.subtitle', { project: project.name })}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Button size="sm" variant="secondary" icon={Plus} data-testid="venue-target-add-cta" onClick={onOpenAdd}>
            {t('venue.targets.add')}
          </Button>
          {submissions.length > 0 ? (
            <Button
              size="sm"
              variant="outline"
              icon={ArrowUpRight}
              data-testid="venue-target-go-review"
              aria-label={t('venue.targets.goReviewAria')}
              onClick={() => navigateTo('review')}
            >
              {t('venue.targets.goReview')}
            </Button>
          ) : null}
        </div>
      </div>

      {sorted.length === 0 ? (
        <div data-testid="venue-targets-empty">
          <EmptyState
            icon={Target}
            title={t('venue.targets.emptyTitle')}
            description={t('venue.targets.emptyDesc')}
            action={
              <Button
                variant="primary"
                size="sm"
                icon={Plus}
                data-testid="venue-target-add-cta-empty"
                onClick={onOpenAdd}
              >
                {t('venue.targets.emptyCta')}
              </Button>
            }
          />
          <p className="mt-2 text-center text-[10.5px] text-faint">{t('venue.targets.emptyHint')}</p>
        </div>
      ) : (
        <>
          <div data-testid="venue-targets-list" className="space-y-2.5">
            {sorted.map((submission) => {
              const venue = venueMap.get(submission.venueId);
              const kind = venue?.kind ?? submission.venueKind ?? 'conference';
              const final = isFinalStatus(submission.status);
              const dueIso = targetDueIso(submission, venue);
              const daysLeft = final ? null : localDayDiff(dueIso);
              const dueLabel = dueIso
                ? final
                  ? formatDateTime(dueIso, locale)
                  : formatDeadline(dueIso, locale)
                : t('venue.targets.noDeadline');
              const latest = submission.history?.length
                ? submission.history[submission.history.length - 1]
                : undefined;
              return (
                <article
                  key={submission.id}
                  data-testid={`venue-target-${submission.id}`}
                  className={cn(
                    'rounded-lg border bg-surface p-3.5',
                    submission.isPrimary ? 'border-accent-line/70 bg-accent-softer' : 'border-line',
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h3 className="text-[14px] font-semibold leading-none tracking-[-0.01em] text-ink">
                          {submission.venueName}
                        </h3>
                        <Badge variant={kind === 'journal' ? 'violet' : 'info'} size="xs">
                          {t(kind === 'journal' ? 'venue.kind.journal' : 'venue.kind.conference')}
                        </Badge>
                        {submission.isPrimary ? (
                          <Badge variant="accent" size="xs" className="gap-1" data-testid={`venue-target-primary-badge-${submission.id}`}>
                            <Star className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                            {t('venue.targets.primary')}
                          </Badge>
                        ) : null}
                        <Badge variant="warn" size="xs">
                          {t('venue.targets.simulated')}
                        </Badge>
                        {!venue ? (
                          <Badge variant="neutral" size="xs">
                            {t('venue.targets.missingVenue')}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="mt-1 truncate text-[11.5px] text-muted">
                        {venue ? venue.name : t('venue.targets.missingVenueHint')}
                      </p>
                      <p className="mt-1.5 flex items-center gap-1.5 text-[12px] text-ink-2">
                        <FileText className="h-3 w-3 shrink-0 text-faint" aria-hidden="true" />
                        <span className="truncate" title={submission.paperTitle}>
                          {submission.paperTitle}
                        </span>
                      </p>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1">
                      {!submission.isPrimary ? (
                        <Button
                          size="xs"
                          variant="outline"
                          icon={Star}
                          data-testid={`venue-target-primary-${submission.id}`}
                          aria-label={t('venue.targets.setPrimaryAria', { name: submission.venueName })}
                          onClick={() => setPrimary(submission)}
                        >
                          {t('venue.targets.setPrimary')}
                        </Button>
                      ) : null}
                      {venue ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          icon={ExternalLink}
                          data-testid={`venue-target-view-${submission.id}`}
                          aria-label={t('venue.targets.viewVenueAria', { name: submission.venueName })}
                          onClick={() => onOpenVenue(submission.venueId)}
                        >
                          {t('venue.targets.viewVenue')}
                        </Button>
                      ) : null}
                      <Button
                        size="xs"
                        variant="danger"
                        icon={Trash2}
                        data-testid={`venue-target-remove-${submission.id}`}
                        aria-label={t('venue.targets.removeAria', { name: submission.venueName })}
                        onClick={() => setRemoveTarget(submission)}
                      >
                        {t('venue.targets.remove')}
                      </Button>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-line bg-surface-2/40 px-2.5 py-2">
                    <div className="flex items-center gap-1.5">
                      <label
                        htmlFor={`venue-target-status-${submission.id}`}
                        className="text-[10px] font-semibold uppercase tracking-[0.05em] text-faint"
                      >
                        {t('venue.targets.statusLabel')}
                      </label>
                      <select
                        id={`venue-target-status-${submission.id}`}
                        data-testid={`venue-target-status-${submission.id}`}
                        aria-label={t('venue.targets.statusAria', { name: submission.venueName })}
                        value={submission.status}
                        onChange={(event) => handleStatusChange(submission, event.target.value as SubmissionStatus)}
                        className="select-base h-7 border-line-strong bg-surface text-[12px]"
                      >
                        {STATUS_OPTIONS.map((status) => (
                          <option key={status} value={status}>
                            {t(`venue.status.${status}`)}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <CalendarClock className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
                      <span className="text-[10px] font-semibold uppercase tracking-[0.05em] text-faint">
                        {t(final ? 'venue.targets.decisionDate' : 'venue.targets.due')}
                      </span>
                      <span className="text-[11.5px] font-medium tabular-nums text-ink-2">{dueLabel}</span>
                      {final ? (
                        <Badge variant={statusVariant(submission.status)} size="xs">
                          {t(`venue.status.${submission.status}`)}
                        </Badge>
                      ) : (
                        <CountdownBadge daysLeft={daysLeft} />
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] font-semibold uppercase tracking-[0.05em] text-faint">
                        {t('venue.targets.track')}
                      </span>
                      <span className="inline-flex h-[21px] items-center rounded-sm border border-line bg-surface px-1.5 text-[10.5px] font-medium text-ink-2">
                        {submission.track ?? '—'}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] font-semibold uppercase tracking-[0.05em] text-faint">
                        {t('venue.targets.submissionId')}
                      </span>
                      <span className="mono text-[11px] text-ink-2">
                        {submission.submissionId ?? t('venue.targets.submissionIdNone')}
                      </span>
                    </div>
                  </div>

                  {submission.notes ? (
                    <p className="mt-2 text-[11.5px] leading-relaxed text-muted">
                      <span className="text-faint">{t('venue.targets.notes')}: </span>
                      {submission.notes}
                    </p>
                  ) : null}

                  {latest ? (
                    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px] text-faint">
                      <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>{t('venue.targets.latest')}:</span>
                      <span className="text-ink-2">{latest.label}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatDate(latest.date, locale)}</span>
                    </p>
                  ) : null}
                </article>
              );
            })}
          </div>
          <p className="flex items-start gap-1.5 text-[10.5px] leading-relaxed text-faint">
            <Info className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            {t('venue.targets.primaryHint')} · {t('venue.footer.note')}
          </p>
        </>
      )}

      <Modal
        open={!!removeTarget}
        onClose={closeRemove}
        size="sm"
        icon={<Trash2 className="h-4 w-4" />}
        title={t('venue.targets.remove.title')}
        footer={
          <div className="flex w-full items-center justify-end gap-2">
            <Button size="sm" variant="secondary" data-testid="venue-target-remove-cancel" onClick={closeRemove}>
              {t('venue.targets.remove.cancel')}
            </Button>
            <Button
              size="sm"
              variant="danger"
              icon={Trash2}
              data-testid="venue-target-remove-confirm"
              onClick={confirmRemove}
            >
              {t('venue.targets.remove.confirm')}
            </Button>
          </div>
        }
      >
        {removeTarget ? (
          <div data-testid="venue-target-remove-modal" className="space-y-2.5">
            <p className="text-[12.5px] leading-relaxed text-ink-2">
              {t('venue.targets.remove.body', { name: removeTarget.venueName })}
            </p>
            {removeTarget.isPrimary && removeOthers > 0 ? (
              <div className="flex items-start gap-2 rounded-md border border-warn/25 bg-warn-soft px-3 py-2 text-[11.5px] leading-relaxed text-ink-2">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
                <p>{t('venue.targets.remove.primaryNote')}</p>
              </div>
            ) : null}
            <p className="text-[10.5px] text-faint">{t('venue.demo.short')}</p>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
