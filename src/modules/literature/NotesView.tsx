import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, CircleAlert, Gauge, Lightbulb, Quote, Save } from 'lucide-react';
import { Button, Segmented } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { formatDateTime, formatNumber } from '@/lib/format';
import { useProjectStore } from '@/store/useProjectStore';
import { toastSuccess } from '@/store/useToastStore';
import type { ReadingStatus, Reference } from '@/types';
import { RatingStars } from './RatingStars';
import { READING_STATUSES, countWords } from './utils';

interface NotesViewProps {
  reference: Reference;
}

const NOTES_TEXTAREA_CLASS =
  'w-full resize-y rounded-md border border-line-strong bg-surface px-3 py-2.5 font-serif text-[13.5px] leading-[1.8] text-ink placeholder:font-sans placeholder:text-[12px] placeholder:leading-relaxed placeholder:text-faint transition-colors hover:border-muted focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent-soft';

/**
 * Reading notes + one-line summary. Drafts auto-save on a short debounce, on blur,
 * and are flushed when switching references or tabs.
 */
export function NotesView({ reference }: NotesViewProps) {
  const { t, locale } = useI18n();
  const updateReference = useProjectStore((s) => s.updateReference);

  const [notes, setNotes] = useState(reference.notes ?? '');
  const [summary, setSummary] = useState(reference.summary ?? '');
  const [savedAt, setSavedAt] = useState<string | undefined>(
    () => reference.lastReadAt ?? (reference.notes || reference.summary ? reference.addedAt : undefined),
  );

  const latestRef = useRef(reference);
  latestRef.current = reference;
  const pendingRef = useRef({ notes, summary });
  pendingRef.current = { notes, summary };

  const currentNotes = reference.notes ?? '';
  const currentSummary = reference.summary ?? '';
  const dirty = notes !== currentNotes || summary !== currentSummary;

  const save = useCallback(
    (options?: { silent?: boolean }): boolean => {
      const nextNotes = pendingRef.current.notes;
      const nextSummary = pendingRef.current.summary;
      const current = latestRef.current;
      if (nextNotes === (current.notes ?? '') && nextSummary === (current.summary ?? '')) return false;
      const now = new Date().toISOString();
      updateReference(current.id, { notes: nextNotes, summary: nextSummary, lastReadAt: now });
      setSavedAt(now);
      if (!options?.silent) {
        toastSuccess(t('literature.toast.notesSaved'), t('literature.toast.notesSavedDesc'));
      }
      return true;
    },
    [t, updateReference],
  );

  /* Debounced auto-save while typing. */
  useEffect(() => {
    if (!dirty) return;
    const timer = window.setTimeout(() => {
      save({ silent: true });
    }, 900);
    return () => window.clearTimeout(timer);
  }, [dirty, notes, summary, save]);

  /* Flush unsaved drafts when unmounting (switching reference or reader tab). */
  useEffect(() => {
    return () => {
      const { notes: pendingNotes, summary: pendingSummary } = pendingRef.current;
      const current = latestRef.current;
      if (pendingNotes !== (current.notes ?? '') || pendingSummary !== (current.summary ?? '')) {
        updateReference(current.id, {
          notes: pendingNotes,
          summary: pendingSummary,
          lastReadAt: new Date().toISOString(),
        });
      }
    };
  }, [updateReference]);

  const handleStatusChange = (next: ReadingStatus) => {
    const now = new Date().toISOString();
    updateReference(reference.id, next === 'unread' ? { status: next } : { status: next, lastReadAt: now });
    toastSuccess(t('literature.toast.statusUpdated'), t(`literature.readingStatus.${next}`));
  };

  const showEmptyHint =
    !reference.notes.trim() && !(reference.summary ?? '').trim() && !notes.trim() && !summary.trim();

  const editedLabel = savedAt
    ? t('literature.notes.lastEdited', { time: formatDateTime(savedAt, locale) })
    : t('literature.notes.neverEdited');

  const statusOptions = READING_STATUSES.map((status) => ({
    value: status,
    label: t(`literature.readingStatus.${status}`),
  }));

  return (
    <div className="mx-auto w-full max-w-[760px] space-y-3.5 px-3 py-3 lg:px-4 lg:py-4">
      {/* Reading progress: status + rating stay accessible inside the Notes tab. */}
      <section className="rounded-lg border border-line bg-panel/50 px-3.5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
          <div className="min-w-0">
            <h3 className="eyebrow flex items-center gap-1.5">
              <Gauge className="h-3 w-3" aria-hidden="true" />
              {t('literature.notes.progressLabel')}
            </h3>
            <p className="mt-1 max-w-md text-[11.5px] leading-relaxed text-muted">{t('literature.notes.progressHint')}</p>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex items-center gap-2">
              <span className="eyebrow">{t('literature.reader.statusLabel')}</span>
              <Segmented
                options={statusOptions}
                value={reference.status}
                onChange={handleStatusChange}
                size="sm"
                ariaLabel={t('literature.reader.statusLabel')}
              />
            </div>
            <div className="flex items-center gap-1.5">
              <span className="eyebrow">{t('literature.reader.ratingLabel')}</span>
              <RatingStars
                value={reference.rating}
                onChange={(next) => updateReference(reference.id, { rating: next })}
                showValue
              />
            </div>
          </div>
        </div>
      </section>

      {showEmptyHint ? (
        <div className="flex items-start gap-2.5 rounded-lg border border-dashed border-line-strong bg-surface/40 px-3.5 py-2.5">
          <Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
          <p className="text-[11.5px] leading-relaxed text-muted">{t('literature.notes.emptyHint')}</p>
        </div>
      ) : null}

      {/* One-line summary */}
      <section className="rounded-lg border border-line bg-panel/50">
        <div className="flex items-center justify-between gap-2 px-3.5 pt-3">
          <label htmlFor="lit-summary" className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
            <Quote className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            {t('literature.notes.summaryLabel')}
          </label>
        </div>
        <div className="px-3.5 pb-3 pt-2">
          <textarea
            id="lit-summary"
            data-testid="lit-summary"
            value={summary}
            onChange={(event) => setSummary(event.target.value)}
            onBlur={() => save({ silent: true })}
            rows={2}
            placeholder={t('literature.notes.summaryPlaceholder')}
            aria-label={t('literature.notes.summaryAria')}
            className={cn(NOTES_TEXTAREA_CLASS, 'min-h-[66px]')}
          />
        </div>
      </section>

      {/* Reading notes */}
      <section className="rounded-lg border border-line bg-panel/50">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3.5 pt-3">
          <label htmlFor="lit-notes" className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
            <span className="inline-block h-3.5 w-[3px] rounded-full bg-accent" aria-hidden="true" />
            {t('literature.notes.notesLabel')}
          </label>
          <span className="text-[10.5px] text-faint">{t('literature.notes.autoSaveHint')}</span>
        </div>
        <div className="px-3.5 pb-3 pt-2">
          <textarea
            id="lit-notes"
            data-testid="lit-notes"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            onBlur={() => save({ silent: true })}
            rows={10}
            placeholder={t('literature.notes.notesPlaceholder')}
            aria-label={t('literature.notes.notesAria')}
            className={cn(NOTES_TEXTAREA_CLASS, 'min-h-[200px]')}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line-soft px-3.5 py-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            <span
              role="status"
              aria-live="polite"
              aria-label={t('literature.notes.saveAria')}
              data-testid="lit-save-status"
              className={cn(
                'inline-flex items-center gap-1.5 text-[11px] font-medium',
                dirty ? 'text-warn' : 'text-ok',
              )}
            >
              {dirty ? (
                <CircleAlert className="h-3 w-3" aria-hidden="true" />
              ) : (
                <Check className="h-3 w-3" aria-hidden="true" />
              )}
              {dirty ? t('literature.notes.unsaved') : t('literature.notes.saved')}
            </span>
            <span className="text-[11px] text-muted">
              {dirty ? t('literature.notes.dirtyHint') : editedLabel}
            </span>
          </div>
          <div className="flex items-center gap-2.5">
            <span className="text-[10.5px] tabular-nums text-faint">
              {t('literature.notes.stats', {
                chars: formatNumber(notes.length, locale),
                words: formatNumber(countWords(notes), locale),
              })}
            </span>
            <Button
              variant="secondary"
              size="sm"
              icon={Save}
              data-testid="lit-notes-save"
              disabled={!dirty}
              onClick={() => save()}
            >
              {t('literature.notes.saveNow')}
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
