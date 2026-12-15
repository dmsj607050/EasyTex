import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  CircleDot,
  Clock,
  Copy,
  Download,
  Info,
  ListFilter,
  PenLine,
  Plus,
  Save,
} from 'lucide-react';
import type { ReviewComment, Submission } from '@/types';
import { useI18n } from '@/i18n';
import { Badge, Button } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useProjectStore } from '@/store/useProjectStore';
import { toastError, toastInfo, toastSuccess } from '@/store/useToastStore';
import {
  REBUTTAL_STARTER,
  REBUTTAL_TEMPLATES,
  REBUTTAL_TEMPLATE_ORDER,
  type RebuttalTemplateKey,
} from './rebuttalTemplates';
import {
  buildMarkers,
  copyText,
  countWords,
  formatTime,
  localizedCommentBody,
  rebuttalFileName,
  severityVariant,
} from './reviewUtils';

interface RebuttalTabProps {
  submission: Submission;
  comments: ReviewComment[];
}

interface MarkerCopyPayload {
  marker: string;
  reviewer: string;
}

export function RebuttalTab({ submission, comments }: RebuttalTabProps) {
  const { locale, t } = useI18n();
  const updateSubmission = useProjectStore((state) => state.updateSubmission);
  const subId = submission.id;
  const initial = submission.rebuttal ?? '';

  const [draft, setDraft] = useState(initial);
  const [savedValue, setSavedValue] = useState(initial);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  const draftRef = useRef(draft);
  const savedRef = useRef(savedValue);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  draftRef.current = draft;
  savedRef.current = savedValue;

  const dirty = draft !== savedValue;
  const isEmpty = draft.trim().length === 0;

  /* Persist explicitly, on debounce, on blur and when leaving the tab. */
  const save = useCallback(
    (value: string, options?: { toast?: boolean }) => {
      updateSubmission(subId, { rebuttal: value });
      setSavedValue(value);
      setSavedAt(Date.now());
      if (options?.toast) {
        toastSuccess(t('review.rebuttal.savedToast'), t('review.rebuttal.savedToastDesc'));
      }
    },
    [subId, updateSubmission, t],
  );

  useEffect(() => {
    if (draft === savedValue) return undefined;
    const timer = window.setTimeout(() => {
      save(draft);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [draft, savedValue, save]);

  useEffect(() => {
    return () => {
      if (draftRef.current !== savedRef.current) {
        useProjectStore.getState().updateSubmission(subId, { rebuttal: draftRef.current });
      }
    };
  }, [subId]);

  const focusTextareaAtEnd = (length: number) => {
    requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(length, length);
    });
  };

  const handleSaveClick = () => {
    save(draft, { toast: true });
  };

  const handleCopy = async () => {
    if (!draft.trim()) return;
    const ok = await copyText(draft);
    if (ok) {
      toastSuccess(t('review.rebuttal.copyToast'), t('review.rebuttal.copyToastDesc'));
    } else {
      toastError(t('review.rebuttal.copyFailed'), t('review.rebuttal.copyFailedDesc'));
    }
  };

  const handleDownload = () => {
    if (!draft.trim()) return;
    const file = rebuttalFileName(submission);
    const blob = new Blob([draft], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = file;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    toastSuccess(t('review.rebuttal.downloadToast'), t('review.rebuttal.downloadToastDesc', { file }));
  };

  const appendTemplate = (key: RebuttalTemplateKey) => {
    const body = REBUTTAL_TEMPLATES[key].body;
    const next = draft.trim().length === 0 ? body : draft.replace(/\s+$/, '') + '\n\n' + body;
    setDraft(next);
    save(next);
    toastInfo(
      t('review.rebuttal.tplAppended', { name: t('review.rebuttal.tpl.' + key) }),
      t('review.rebuttal.tplAppendedDesc'),
    );
    focusTextareaAtEnd(next.length);
  };

  const startDrafting = () => {
    const next = draft.trim().length === 0 ? REBUTTAL_STARTER : REBUTTAL_TEMPLATES.opening.body;
    setDraft(next);
    save(next);
    toastSuccess(t('review.rebuttal.startToast'), t('review.rebuttal.startToastDesc'));
    focusTextareaAtEnd(next.length);
  };

  const allComments = useMemo(
    () => comments.filter((comment) => comment.submissionId === submission.id),
    [comments, submission.id],
  );
  const markers = useMemo(() => buildMarkers(allComments), [allComments]);
  const openComments = useMemo(
    () => allComments.filter((comment) => comment.status === 'open' || comment.status === 'in_progress'),
    [allComments],
  );

  const handleMarkerCopy = async (payload: MarkerCopyPayload) => {
    const ok = await copyText(payload.marker);
    if (ok) {
      toastSuccess(
        t('review.rebuttal.refCopied', { marker: payload.marker }),
        t('review.rebuttal.refCopiedDesc', { reviewer: payload.reviewer }),
      );
    } else {
      toastError(t('review.rebuttal.copyFailed'), t('review.rebuttal.copyFailedDesc'));
    }
  };

  const words = countWords(draft);
  const chars = draft.length;
  const statusContent = dirty ? (
    <>
      <CircleDot className="h-3 w-3" aria-hidden="true" />
      {t('review.rebuttal.statusDirty')}
    </>
  ) : savedAt ? (
    <>
      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
      {t('review.rebuttal.statusSaved', { time: formatTime(savedAt, locale) })}
    </>
  ) : (
    <>
      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
      {t('review.rebuttal.statusClean')}
    </>
  );

  return (
    <div className="mt-3">
      <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted">
        <Info className="mt-[1px] h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
        <span>{t('review.rebuttal.intro')}</span>
      </p>

      <div className="rv-rebuttal-layout mt-2.5">
        <div className="min-w-0 space-y-2.5">
          {/* Toolbar */}
          <div className="panel-card p-3" role="toolbar" aria-label={t('review.rebuttal.toolbarAria')}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-line bg-surface-2 text-accent">
                  <PenLine className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h2 className="text-[13px] font-semibold text-ink">{t('review.rebuttal.title')}</h2>
                    <Badge variant="warn" size="xs" dot>
                      {t('review.rebuttal.demoBadge')}
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-[10.5px] text-muted">{t('review.rebuttal.autosaveHint')}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  data-testid="review-rebuttal-status"
                  aria-live="polite"
                  className={cn(
                    'inline-flex items-center gap-1 text-[10.5px] font-medium',
                    dirty ? 'text-warn' : 'text-ok',
                  )}
                >
                  {statusContent}
                </span>
                <Button
                  data-testid="review-rebuttal-save"
                  size="sm"
                  variant="primary"
                  icon={Save}
                  onClick={handleSaveClick}
                >
                  {t('review.rebuttal.save')}
                </Button>
              </div>
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-line pt-2.5">
              <span className="eyebrow mr-0.5 inline-flex items-center gap-1">
                <Plus className="h-3 w-3" aria-hidden="true" />
                {t('review.rebuttal.structure')}
              </span>
              {REBUTTAL_TEMPLATE_ORDER.map((key) => (
                <Button
                  key={key}
                  data-testid={'review-rebuttal-tpl-' + key}
                  size="xs"
                  variant="secondary"
                  title={t('review.rebuttal.tplTitle.' + key)}
                  onClick={() => appendTemplate(key)}
                >
                  {t('review.rebuttal.tpl.' + key)}
                </Button>
              ))}
              <span className="mx-1 hidden h-4 w-px bg-line sm:block" aria-hidden="true" />
              <Button
                data-testid="review-rebuttal-copy"
                size="xs"
                variant="ghost"
                icon={Copy}
                onClick={handleCopy}
                disabled={!draft.trim()}
              >
                {t('review.rebuttal.copy')}
              </Button>
              <Button
                data-testid="review-rebuttal-download"
                size="xs"
                variant="ghost"
                icon={Download}
                onClick={handleDownload}
                disabled={!draft.trim()}
              >
                {t('review.rebuttal.download')}
              </Button>
            </div>
          </div>

          {/* Empty-state guidance */}
          {isEmpty ? (
            <div
              data-testid="review-rebuttal-empty"
              className="panel-card flex flex-wrap items-start gap-3 border-dashed p-3.5"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line bg-surface-2 text-accent">
                <PenLine className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1 basis-[240px]">
                <h3 className="text-[12.5px] font-semibold text-ink">{t('review.rebuttal.emptyTitle')}</h3>
                <p className="mt-1 text-[11.5px] leading-relaxed text-muted">{t('review.rebuttal.emptyDesc')}</p>
                <p className="mt-1 text-[10px] text-faint">{t('review.rebuttal.startHint')}</p>
              </div>
              <Button
                data-testid="review-rebuttal-start"
                size="sm"
                variant="primary"
                icon={PenLine}
                onClick={startDrafting}
              >
                {t('review.rebuttal.start')}
              </Button>
            </div>
          ) : null}

          {/* Editorial paper sheet */}
          <div className="rv-paper overflow-hidden rounded-lg border border-line bg-[var(--paper-bg)] shadow-sm transition-shadow focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--paper-rule)] px-5 py-2">
              <span className="text-[9.5px] font-semibold uppercase tracking-[0.12em] text-[var(--paper-muted)]">
                {t('review.rebuttal.paperLabel')}
              </span>
              <span className="mono text-[9.5px] text-[var(--paper-muted)]">
                {submission.venueShort} · {t('review.rebuttal.paperMeta')}
              </span>
            </div>
            <textarea
              ref={textareaRef}
              data-testid="review-rebuttal"
              aria-label={t('review.rebuttal.editorAria')}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={() => {
                if (draftRef.current !== savedRef.current) save(draftRef.current);
              }}
              placeholder={t('review.rebuttal.placeholder')}
              spellCheck={false}
              className="block min-h-[420px] w-full resize-y bg-transparent px-5 py-4 font-serif text-[14.5px] leading-[1.85] text-[var(--paper-ink)]"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--paper-rule)] px-5 py-2 text-[10px] text-[var(--paper-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-3 w-3" aria-hidden="true" />
                {t('review.rebuttal.autosaveHint')}
              </span>
              <span
                data-testid="review-rebuttal-count"
                className="tabular-nums"
              >
                {t('review.rebuttal.words', { count: words })} · {t('review.rebuttal.chars', { count: chars })}
              </span>
            </div>
          </div>
        </div>

        {/* Reviewer quick reference */}
        <aside className="rv-rebuttal-side min-w-0">
          <div className="panel-card p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="eyebrow inline-flex items-center gap-1.5">
                <ListFilter className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                {t('review.rebuttal.refTitle')}
              </span>
              <Badge variant={openComments.length > 0 ? 'warn' : 'ok'} size="xs">
                {openComments.length}
              </Badge>
            </div>
            <p className="mt-1 text-[10px] leading-relaxed text-faint">{t('review.rebuttal.refHint')}</p>

            {openComments.length === 0 ? (
              <p className="mt-2.5 rounded-md border border-dashed border-line px-2.5 py-3 text-center text-[11px] leading-relaxed text-muted">
                {allComments.length === 0 ? t('review.rebuttal.emptyOpenPoints') : t('review.rebuttal.refEmpty')}
              </p>
            ) : (
              <div className="rv-ref-list mt-2">
                {openComments.map((comment) => {
                  const marker = markers[comment.id] ?? comment.id;
                  const body = localizedCommentBody(comment, locale);
                  return (
                    <button
                      key={comment.id}
                      type="button"
                      data-testid={'review-rebuttal-ref-' + comment.id}
                      aria-label={t('review.rebuttal.refAria', { marker, reviewer: comment.reviewer })}
                      title={t('review.rebuttal.refCopyTitle', { marker })}
                      onClick={() => handleMarkerCopy({ marker, reviewer: comment.reviewer })}
                      className="group w-full rounded-md border border-line bg-surface px-2.5 py-2 text-left transition-colors hover:border-accent-line hover:bg-accent-softer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="mono rounded-sm bg-accent-soft px-1.5 py-0.5 text-[9.5px] font-semibold leading-none text-accent">
                          {marker}
                        </span>
                        <span className="truncate text-[10.5px] font-medium text-ink-2">{comment.reviewer}</span>
                        <Badge variant={severityVariant(comment.severity)} size="xs" className="ml-auto">
                          {t('review.severity.' + comment.severity)}
                        </Badge>
                      </div>
                      <p className="mt-1 line-clamp-2 break-words text-[10.5px] leading-snug text-muted">{body}</p>
                      <span className="mt-1 inline-flex items-center gap-1 text-[9.5px] text-faint transition-colors group-hover:text-accent">
                        <Copy className="h-2.5 w-2.5" aria-hidden="true" />
                        {t('review.rebuttal.refCopyShort')}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="mt-2.5 border-t border-line pt-2 text-[10px] text-faint">
              {t('review.rebuttal.refOpenCount', { open: openComments.length, total: allComments.length })}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
