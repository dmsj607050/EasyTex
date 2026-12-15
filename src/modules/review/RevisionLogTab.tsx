import { useCallback, useMemo, useState } from 'react';
import {
  FileCode2,
  GitCommitHorizontal,
  History,
  Info,
  Plus,
  UserRound,
} from 'lucide-react';
import type { Submission } from '@/types';
import { useI18n } from '@/i18n';
import { Badge, Button, EmptyState } from '@/components/ui';
import { cn } from '@/lib/cn';
import { formatDateTime } from '@/lib/format';
import { RevisionFormModal } from './RevisionFormModal';

interface RevisionLogTabProps {
  submission: Submission;
}

export function RevisionLogTab({ submission }: RevisionLogTabProps) {
  const { locale, t } = useI18n();
  const [modalOpen, setModalOpen] = useState(false);
  const openModal = useCallback(() => setModalOpen(true), []);
  const closeModal = useCallback(() => setModalOpen(false), []);

  const log = useMemo(() => {
    const entries = [...(submission.revisionLog ?? [])];
    entries.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    return entries;
  }, [submission.revisionLog]);

  const history = submission.history ?? [];
  const currentIndex = history.findIndex((event) => !event.done);
  const countLabel =
    log.length === 1
      ? t('review.revisions.countOne')
      : t('review.revisions.countMany', { count: log.length });

  return (
    <div className="mt-3">
      <div className="panel-card p-3.5">
        <div className="flex flex-wrap items-start justify-between gap-2.5">
          <div className="min-w-0 flex-1 basis-[260px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <h2 className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                <History className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                {t('review.revisions.title')}
              </h2>
              <span className="text-[11px] text-muted">· {submission.venueName}</span>
              {log.length > 0 ? (
                <Badge variant="neutral" size="xs">
                  {countLabel}
                </Badge>
              ) : null}
            </div>
            <p className="mt-1 text-[10.5px] leading-relaxed text-muted">{t('review.revisions.subtitle')}</p>
          </div>
          <Button
            data-testid="review-revision-add"
            size="sm"
            variant="primary"
            icon={Plus}
            onClick={openModal}
          >
            {t('review.revisions.add')}
          </Button>
        </div>
      </div>

      <div data-testid="review-revision-log" className={cn('mt-3', log.length > 0 && 'panel-card p-4')}>
        {log.length === 0 ? (
          <EmptyState
            compact
            icon={History}
            title={t('review.revisions.emptyTitle')}
            description={t('review.revisions.emptyDesc')}
            action={
              <Button
                data-testid="review-revisions-empty-add"
                size="sm"
                variant="primary"
                icon={Plus}
                onClick={openModal}
              >
                {t('review.revisions.emptyCta')}
              </Button>
            }
          />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="eyebrow inline-flex items-center gap-1.5">
                <GitCommitHorizontal className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                {t('review.revisions.logAria')}
              </span>
              <Badge variant="warn" size="xs" dot>
                {t('review.revisions.simulatedBadge')}
              </Badge>
            </div>
            <ol data-testid="review-revision-timeline" className="rv-rev-timeline mt-3">
              {log.map((entry, index) => (
                <li key={entry.id} data-testid={'review-revision-' + entry.id}>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <h3 className="min-w-0 break-words text-[12.5px] font-semibold leading-snug text-ink">
                        {entry.summary}
                      </h3>
                      {index === 0 ? (
                        <Badge variant="accent" size="xs">
                          {t('review.revisions.latest')}
                        </Badge>
                      ) : null}
                    </div>
                    <time className="mono shrink-0 text-[10px] text-faint" dateTime={entry.date}>
                      {formatDateTime(entry.date, locale)}
                    </time>
                  </div>
                  {entry.detail ? (
                    <p className="mt-1 whitespace-pre-line break-words text-[11.5px] leading-relaxed text-muted">
                      {entry.detail}
                    </p>
                  ) : (
                    <p className="mt-1 text-[11px] italic text-faint">{t('review.revisions.noDetail')}</p>
                  )}
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
                    {entry.author ? (
                      <span className="inline-flex items-center gap-1 text-[10.5px] text-muted">
                        <UserRound className="h-3 w-3" aria-hidden="true" />
                        {entry.author}
                      </span>
                    ) : null}
                    {(entry.files ?? []).map((file) => (
                      <span
                        key={file}
                        className="mono inline-flex max-w-full items-center gap-1 truncate rounded-sm border border-line bg-surface-2 px-1.5 py-0.5 text-[9.5px] text-ink-2"
                      >
                        <FileCode2 className="h-2.5 w-2.5 shrink-0 text-faint" aria-hidden="true" />
                        {file}
                      </span>
                    ))}
                  </div>
                </li>
              ))}
            </ol>
          </>
        )}
      </div>

      <section className="panel-card mt-3 p-4" aria-label={t('review.revisions.historyTitle')}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <span className="eyebrow inline-flex items-center gap-1.5">
              <GitCommitHorizontal className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              {t('review.revisions.historyTitle')}
            </span>
            <p className="mt-1 text-[10.5px] leading-relaxed text-muted">
              {t('review.revisions.historySubtitle')}
            </p>
          </div>
          <Badge variant="warn" size="xs" dot>
            {t('review.revisions.simulatedBadge')}
          </Badge>
        </div>

        {history.length === 0 ? (
          <p className="mt-3 flex items-start gap-1.5 text-[11px] text-muted">
            <Info className="mt-[1px] h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
            {t('review.revisions.noDetail')}
          </p>
        ) : (
          <ol
            data-testid="review-history-timeline"
            aria-label={t('review.revisions.historyAria')}
            className="rv-history mt-3"
          >
            {history.map((event, index) => {
              const isCurrent = index === currentIndex;
              return (
                <li
                  key={event.id}
                  aria-current={isCurrent ? 'step' : undefined}
                  className={cn(event.done ? 'is-done' : isCurrent ? 'is-current' : undefined)}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span
                        className={cn(
                          'break-words text-[12px] font-medium leading-snug',
                          event.done ? 'text-ink-2' : isCurrent ? 'text-ink' : 'text-muted',
                        )}
                      >
                        {event.label}
                      </span>
                      {event.done ? (
                        <Badge variant="ok" size="xs">
                          {t('review.overview.timelineDone')}
                        </Badge>
                      ) : isCurrent ? (
                        <Badge variant="accent" size="xs">
                          {t('review.overview.timelineCurrent')}
                        </Badge>
                      ) : (
                        <Badge variant="neutral" size="xs">
                          {t('review.overview.timelinePending')}
                        </Badge>
                      )}
                    </div>
                    <time className="mono shrink-0 text-[10px] text-faint" dateTime={event.date}>
                      {formatDateTime(event.date, locale)}
                    </time>
                  </div>
                  {event.note ? (
                    <p className="mt-1 break-words text-[11px] leading-relaxed text-muted">{event.note}</p>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <RevisionFormModal open={modalOpen} onClose={closeModal} submission={submission} />
    </div>
  );
}
