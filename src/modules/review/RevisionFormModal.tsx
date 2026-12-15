import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Info, Save } from 'lucide-react';
import type { RevisionLogEntry, Submission } from '@/types';
import { useI18n } from '@/i18n';
import { Button, Modal } from '@/components/ui';
import { uid } from '@/lib/format';
import { useProjectStore } from '@/store/useProjectStore';
import { toastSuccess } from '@/store/useToastStore';
import { parseFilesInput } from './reviewUtils';

interface RevisionFormModalProps {
  open: boolean;
  onClose: () => void;
  submission: Submission;
}

const DEFAULT_AUTHOR = 'Lin Chen';

export function RevisionFormModal({ open, onClose, submission }: RevisionFormModalProps) {
  const { t } = useI18n();
  const addRevisionLog = useProjectStore((state) => state.addRevisionLog);
  const fieldId = useId();
  const summaryRef = useRef<HTMLInputElement>(null);

  const [summary, setSummary] = useState('');
  const [detail, setDetail] = useState('');
  const [author, setAuthor] = useState(DEFAULT_AUTHOR);
  const [files, setFiles] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSummary('');
    setDetail('');
    setAuthor(DEFAULT_AUTHOR);
    setFiles('');
    setError(null);
  }, [open]);

  const ids = {
    summary: fieldId + '-summary',
    detail: fieldId + '-detail',
    author: fieldId + '-author',
    files: fieldId + '-files',
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleanSummary = summary.trim();
    if (!cleanSummary) {
      setError(t('review.revisions.form.summaryError'));
      summaryRef.current?.focus();
      return;
    }
    const entry: RevisionLogEntry = {
      id: uid('rev'),
      date: new Date().toISOString(),
      summary: cleanSummary,
      detail: detail.trim() || undefined,
      author: author.trim() || DEFAULT_AUTHOR,
      files: parseFilesInput(files),
    };
    addRevisionLog(submission.id, entry);
    toastSuccess(
      t('review.revisions.form.created'),
      t('review.revisions.form.createdDesc', { summary: cleanSummary }),
    );
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      title={t('review.revisions.form.title')}
      description={t('review.revisions.form.desc', { venue: submission.venueName })}
      icon={<Save className="h-4 w-4" aria-hidden="true" />}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t('review.revisions.form.cancel')}
          </Button>
          <Button
            data-testid="review-revision-submit"
            type="submit"
            form="review-revision-form"
            variant="primary"
            size="sm"
            icon={Save}
          >
            {t('review.revisions.form.submit')}
          </Button>
        </>
      }
    >
      <form
        id="review-revision-form"
        data-testid="review-revision-form"
        onSubmit={handleSubmit}
        noValidate
        className="space-y-3.5"
      >
        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <label htmlFor={ids.summary} className="text-[12px] font-medium text-ink">
              {t('review.revisions.form.summaryLabel')}
              <span className="ml-1 text-danger" aria-hidden="true">*</span>
            </label>
            <span className="text-[10px] text-faint">{t('review.revisions.form.required')}</span>
          </div>
          <input
            ref={summaryRef}
            id={ids.summary}
            data-testid="review-revision-form-summary"
            className="input-base"
            value={summary}
            onChange={(event) => {
              setSummary(event.target.value);
              if (error) setError(null);
            }}
            placeholder={t('review.revisions.form.summaryPlaceholder')}
            aria-required="true"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? ids.summary + '-error' : undefined}
            autoComplete="off"
          />
          {error ? (
            <p id={ids.summary + '-error'} role="alert" className="mt-1 text-[11px] font-medium text-danger">
              {error}
            </p>
          ) : null}
        </div>

        <div>
          <label htmlFor={ids.detail} className="mb-1 block text-[12px] font-medium text-ink">
            {t('review.revisions.form.detailLabel')}
          </label>
          <textarea
            id={ids.detail}
            data-testid="review-revision-form-detail"
            className="input-base min-h-[92px] resize-y py-2 leading-relaxed"
            value={detail}
            onChange={(event) => setDetail(event.target.value)}
            placeholder={t('review.revisions.form.detailPlaceholder')}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={ids.author} className="mb-1 block text-[12px] font-medium text-ink">
              {t('review.revisions.form.authorLabel')}
            </label>
            <input
              id={ids.author}
              data-testid="review-revision-form-author"
              className="input-base"
              value={author}
              onChange={(event) => setAuthor(event.target.value)}
              placeholder={t('review.revisions.form.authorPlaceholder')}
              autoComplete="off"
            />
          </div>
          <div>
            <label htmlFor={ids.files} className="mb-1 block text-[12px] font-medium text-ink">
              {t('review.revisions.form.filesLabel')}
            </label>
            <input
              id={ids.files}
              data-testid="review-revision-form-files"
              className="input-base"
              value={files}
              onChange={(event) => setFiles(event.target.value)}
              placeholder={t('review.revisions.form.filesPlaceholder')}
              aria-describedby={ids.files + '-hint'}
              autoComplete="off"
            />
            <p id={ids.files + '-hint'} className="mt-1 text-[10.5px] text-faint">
              {t('review.revisions.form.filesHint')}
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-1.5 rounded-md border border-line bg-surface-2/60 px-2.5 py-2 text-[10.5px] leading-relaxed text-muted">
          <span className="inline-flex items-start gap-1.5">
            <Info className="mt-[1px] h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
            {t('review.revisions.form.dateNote')}
          </span>
          <span className="inline-flex items-start gap-1.5">
            <Info className="mt-[1px] h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
            {t('review.revisions.form.note')}
          </span>
        </div>
      </form>
    </Modal>
  );
}
