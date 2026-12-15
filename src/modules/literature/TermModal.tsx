import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Languages, Plus, Save } from 'lucide-react';
import { Button, Modal, Segmented } from '@/components/ui';
import { useI18n } from '@/i18n';
import type { Reference, Term, TermStatus } from '@/types';
import { fieldInputClass, fieldTextareaClass } from './styles';
import type { TermFormValues } from './types';
import { TERM_STATUSES, formatAuthorShort, formatRefSourceLabel } from './utils';

interface TermModalProps {
  open: boolean;
  mode: 'add' | 'edit';
  term: Term | null;
  references: Reference[];
  onClose: () => void;
  onSubmit: (values: TermFormValues) => void;
}

const FORM_ID = 'lit-term-form';

function emptyForm(): TermFormValues {
  return {
    zh: '',
    en: '',
    abbr: '',
    sourcePaper: '',
    sourceRefId: '',
    note: '',
    status: 'pending',
  };
}

export function TermModal({ open, mode, term, references, onClose, onSubmit }: TermModalProps) {
  const { t } = useI18n();
  const [form, setForm] = useState<TermFormValues>(emptyForm);
  const [error, setError] = useState('');
  const zhRef = useRef<HTMLInputElement>(null);
  const lastAutoRef = useRef('');

  useEffect(() => {
    if (!open) return;
    setError('');
    lastAutoRef.current = '';
    if (mode === 'edit' && term) {
      setForm({
        zh: term.zh,
        en: term.en,
        abbr: term.abbr && term.abbr !== '—' ? term.abbr : '',
        sourcePaper: term.sourcePaper,
        sourceRefId: term.sourceRefId ?? '',
        note: term.note ?? '',
        status: term.status,
      });
    } else {
      setForm(emptyForm());
    }
    const timer = window.setTimeout(() => zhRef.current?.focus(), 80);
    return () => window.clearTimeout(timer);
  }, [open, mode, term]);

  const update = <K extends keyof TermFormValues>(key: K, value: TermFormValues[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (error) setError('');
  };

  const handleRefChange = (refId: string) => {
    const linked = references.find((item) => item.id === refId);
    const auto = linked ? formatRefSourceLabel(linked, t('literature.common.anon')) : '';
    setForm((prev) => {
      const shouldFill = !prev.sourcePaper.trim() || prev.sourcePaper === lastAutoRef.current;
      if (shouldFill) lastAutoRef.current = auto;
      return { ...prev, sourceRefId: refId, sourcePaper: shouldFill ? auto : prev.sourcePaper };
    });
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const zh = form.zh.trim();
    const en = form.en.trim();
    if (!zh && !en) {
      setError(t('literature.terms.requireOne'));
      window.requestAnimationFrame(() => zhRef.current?.focus());
      return;
    }
    onSubmit({
      zh,
      en,
      abbr: form.abbr.trim(),
      sourcePaper: form.sourcePaper.trim(),
      sourceRefId: form.sourceRefId,
      note: form.note.trim(),
      status: form.status,
    });
  };

  const statusOptions = TERM_STATUSES.map((status) => ({
    value: status,
    label: t(`literature.terms.status.${status}`),
  }));

  const isEdit = mode === 'edit';

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      icon={<Languages className="h-4 w-4" aria-hidden="true" />}
      title={isEdit ? t('literature.terms.modalEditTitle') : t('literature.terms.modalAddTitle')}
      description={isEdit ? t('literature.terms.modalEditDesc') : t('literature.terms.modalAddDesc')}
      footer={
        <>
          <Button variant="ghost" size="sm" data-testid="term-modal-cancel" onClick={onClose}>
            {t('literature.terms.modalCancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={isEdit ? Save : Plus}
            type="submit"
            form={FORM_ID}
            data-testid="term-modal-submit"
          >
            {isEdit ? t('literature.terms.modalSubmitEdit') : t('literature.terms.modalSubmitAdd')}
          </Button>
        </>
      }
    >
      <form id={FORM_ID} data-testid="term-modal" onSubmit={handleSubmit} noValidate className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="term-zh" className="mb-1 block text-[11.5px] font-medium text-ink-2">
              {t('literature.terms.fieldZh')}
            </label>
            <input
              id="term-zh"
              ref={zhRef}
              data-testid="term-input-zh"
              type="text"
              autoComplete="off"
              value={form.zh}
              onChange={(event) => update('zh', event.target.value)}
              placeholder={t('literature.terms.fieldZhPlaceholder')}
              aria-invalid={Boolean(error)}
              aria-describedby="term-bilingual-hint"
              className={fieldInputClass(Boolean(error))}
            />
          </div>
          <div>
            <label htmlFor="term-en" className="mb-1 block text-[11.5px] font-medium text-ink-2">
              {t('literature.terms.fieldEn')}
            </label>
            <input
              id="term-en"
              data-testid="term-input-en"
              type="text"
              autoComplete="off"
              value={form.en}
              onChange={(event) => update('en', event.target.value)}
              placeholder={t('literature.terms.fieldEnPlaceholder')}
              aria-invalid={Boolean(error)}
              aria-describedby="term-bilingual-hint"
              className={fieldInputClass(Boolean(error))}
            />
          </div>
        </div>

        <div id="term-bilingual-hint" aria-live="polite">
          {error ? (
            <p role="alert" className="text-[11px] text-danger">
              {error}
            </p>
          ) : (
            <p className="text-[10.5px] text-faint">{t('literature.terms.requiredOneHint')}</p>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-[140px_minmax(0,1fr)]">
          <div>
            <label htmlFor="term-abbr" className="mb-1 block text-[11.5px] font-medium text-ink-2">
              {t('literature.terms.fieldAbbr')}
            </label>
            <input
              id="term-abbr"
              data-testid="term-input-abbr"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={form.abbr}
              onChange={(event) => update('abbr', event.target.value)}
              placeholder={t('literature.terms.fieldAbbrPlaceholder')}
              className={fieldInputClass(false)}
            />
          </div>
          <div>
            <span className="mb-1 block text-[11.5px] font-medium text-ink-2">{t('literature.terms.fieldStatus')}</span>
            <Segmented
              options={statusOptions}
              value={form.status}
              onChange={(value) => update('status', value as TermStatus)}
              size="md"
              fullWidth
              ariaLabel={t('literature.terms.fieldStatus')}
            />
          </div>
        </div>
        <p className="-mt-1 text-[10.5px] leading-relaxed text-faint">{t('literature.terms.statusHint')}</p>

        <div>
          <label htmlFor="term-source-ref" className="mb-1 block text-[11.5px] font-medium text-ink-2">
            {t('literature.terms.fieldSourceRef')}
          </label>
          <select
            id="term-source-ref"
            data-testid="term-select-ref"
            value={form.sourceRefId}
            onChange={(event) => handleRefChange(event.target.value)}
            className="select-base w-full"
          >
            <option value="">{t('literature.terms.fieldSourceRefNone')}</option>
            {references.map((ref) => (
              <option key={ref.id} value={ref.id}>
                {ref.key} · {formatAuthorShort(ref.authors) || t('literature.common.anon')} {ref.year}
              </option>
            ))}
          </select>
          <p className="mt-1 text-[10.5px] leading-relaxed text-faint">{t('literature.terms.fieldSourceRefHint')}</p>
        </div>

        <div>
          <label htmlFor="term-source-paper" className="mb-1 block text-[11.5px] font-medium text-ink-2">
            {t('literature.terms.fieldSourcePaper')}
          </label>
          <input
            id="term-source-paper"
            data-testid="term-input-source"
            type="text"
            autoComplete="off"
            value={form.sourcePaper}
            onChange={(event) => update('sourcePaper', event.target.value)}
            placeholder={t('literature.terms.fieldSourcePaperPlaceholder')}
            className={fieldInputClass(false)}
          />
        </div>

        <div>
          <label htmlFor="term-note" className="mb-1 block text-[11.5px] font-medium text-ink-2">
            {t('literature.terms.fieldNote')}
          </label>
          <textarea
            id="term-note"
            data-testid="term-input-note"
            rows={3}
            value={form.note}
            onChange={(event) => update('note', event.target.value)}
            placeholder={t('literature.terms.fieldNotePlaceholder')}
            className={fieldTextareaClass}
          />
        </div>

      </form>
    </Modal>
  );
}
