import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { BookPlus, KeyRound, Plus } from 'lucide-react';
import { Button, Modal } from '@/components/ui';
import { useI18n } from '@/i18n';
import type { Reference, ReferenceType } from '@/types';
import { fieldInputClass, fieldTextareaClass } from './styles';
import type { RefFormValues } from './types';
import {
  REFERENCE_TYPES,
  deriveVenueShort,
  ensureUniqueKey,
  generateCitationKey,
  parseAuthors,
  parseTags,
  sanitizeCitationKey,
} from './utils';

interface AddReferenceModalProps {
  open: boolean;
  onClose: () => void;
  existingRefs: Reference[];
  allTags: string[];
  onSubmit: (values: RefFormValues) => void;
}

interface FormState {
  title: string;
  authors: string;
  year: string;
  venue: string;
  venueShort: string;
  type: ReferenceType;
  tags: string;
  abstract: string;
  notes: string;
  doi: string;
  url: string;
  key: string;
  bibtex: string;
}

type FormErrors = { title?: string; year?: string; url?: string };

const FORM_ID = 'lit-add-ref-form';

function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <div className="mb-2.5 flex items-center gap-2">
      <span className="eyebrow">{children}</span>
      <span className="h-px flex-1 bg-line" aria-hidden="true" />
    </div>
  );
}

export function AddReferenceModal({ open, onClose, existingRefs, allTags, onSubmit }: AddReferenceModalProps) {
  const { t } = useI18n();
  const currentYear = new Date().getFullYear();
  const titleRef = useRef<HTMLInputElement>(null);

  const buildInitial = (): FormState => ({
    title: '',
    authors: '',
    year: String(currentYear),
    venue: '',
    venueShort: '',
    type: 'conference',
    tags: '',
    abstract: '',
    notes: '',
    doi: '',
    url: '',
    key: '',
    bibtex: '',
  });

  const [form, setForm] = useState<FormState>(buildInitial);
  const [errors, setErrors] = useState<FormErrors>({});

  const update = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (key === 'title' || key === 'year' || key === 'url') {
      const errorKey = key as keyof FormErrors;
      setErrors((prev) => {
        if (!prev[errorKey]) return prev;
        const next = { ...prev };
        delete next[errorKey];
        return next;
      });
    }
  };

  useEffect(() => {
    if (!open) return;
    setForm(buildInitial());
    setErrors({});
    const timer = window.setTimeout(() => titleRef.current?.focus(), 80);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const parsedAuthors = useMemo(() => parseAuthors(form.authors), [form.authors]);
  const explicitKey = sanitizeCitationKey(form.key);
  const parsedYear = form.year.trim() === '' ? currentYear : Number.parseInt(form.year, 10);
  const safeYear = Number.isInteger(parsedYear) ? parsedYear : currentYear;
  const autoKey = generateCitationKey(parsedAuthors, safeYear, form.title);
  const previewKey = useMemo(
    () => ensureUniqueKey(explicitKey || autoKey, existingRefs.map((ref) => ref.key)),
    [explicitKey, autoKey, existingRefs],
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const title = form.title.trim();
    const rawYear = form.year.trim();
    const year = rawYear === '' ? currentYear : Number.parseInt(rawYear, 10);
    const url = form.url.trim();
    const nextErrors: FormErrors = {};
    if (!title) nextErrors.title = t('literature.addRef.titleRequired');
    if (!Number.isInteger(year) || year < 1900 || year > currentYear + 1) {
      nextErrors.year = t('literature.addRef.yearInvalid', { max: currentYear + 1 });
    }
    if (url && !/^https?:\/\//i.test(url)) nextErrors.url = t('literature.addRef.urlInvalid');
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      const focusId = nextErrors.title ? 'addref-title' : nextErrors.year ? 'addref-year' : 'addref-url';
      window.requestAnimationFrame(() => document.getElementById(focusId)?.focus());
      return;
    }
    const venue = form.venue.trim();
    onSubmit({
      title,
      authors: parsedAuthors,
      year,
      venue,
      venueShort: form.venueShort.trim() || deriveVenueShort(venue),
      type: form.type,
      tags: parseTags(form.tags),
      abstract: form.abstract.trim(),
      notes: form.notes.trim(),
      doi: form.doi.trim() || undefined,
      url: url || undefined,
      key: explicitKey,
      bibtex: form.bibtex.trim(),
    });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      icon={<BookPlus className="h-4 w-4" aria-hidden="true" />}
      title={t('literature.addRef.title')}
      description={t('literature.addRef.description')}
      footer={
        <>
          <Button variant="ghost" size="sm" data-testid="lit-add-ref-cancel" onClick={onClose}>
            {t('literature.addRef.cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={Plus}
            type="submit"
            form={FORM_ID}
            data-testid="lit-add-ref-submit"
          >
            {t('literature.addRef.submit')}
          </Button>
        </>
      }
    >
      <form id={FORM_ID} data-testid="lit-add-ref-modal" onSubmit={handleSubmit} noValidate className="space-y-5">
        {/* Basics */}
        <section>
          <SectionHeading>{t('literature.addRef.sectionBasics')}</SectionHeading>
          <div className="space-y-3">
            <div>
              <label htmlFor="addref-title" className="mb-1 flex items-center gap-1.5 text-[11.5px] font-medium text-ink-2">
                {t('literature.addRef.titleLabel')}
                <span className="text-danger" aria-hidden="true">
                  *
                </span>
                <span className="ml-auto text-[10px] font-normal text-faint">{t('literature.addRef.required')}</span>
              </label>
              <input
                id="addref-title"
                ref={titleRef}
                data-testid="lit-add-ref-title"
                type="text"
                autoComplete="off"
                value={form.title}
                onChange={(event) => update('title', event.target.value)}
                placeholder={t('literature.addRef.titlePlaceholder')}
                aria-required="true"
                aria-invalid={Boolean(errors.title)}
                aria-describedby={errors.title ? 'addref-title-error' : undefined}
                className={fieldInputClass(Boolean(errors.title))}
              />
              {errors.title ? (
                <p id="addref-title-error" role="alert" className="mt-1 text-[11px] text-danger">
                  {errors.title}
                </p>
              ) : null}
            </div>

            <div>
              <label htmlFor="addref-authors" className="mb-1 block text-[11.5px] font-medium text-ink-2">
                {t('literature.addRef.authorsLabel')}
              </label>
              <input
                id="addref-authors"
                data-testid="lit-add-ref-authors"
                type="text"
                autoComplete="off"
                value={form.authors}
                onChange={(event) => update('authors', event.target.value)}
                placeholder={t('literature.addRef.authorsPlaceholder')}
                className={fieldInputClass(false)}
              />
              <p className="mt-1 text-[10.5px] leading-relaxed text-faint">{t('literature.addRef.authorsHint')}</p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="addref-type" className="mb-1 block text-[11.5px] font-medium text-ink-2">
                  {t('literature.addRef.typeLabel')}
                </label>
                <select
                  id="addref-type"
                  data-testid="lit-add-ref-type"
                  value={form.type}
                  onChange={(event) => update('type', event.target.value as ReferenceType)}
                  className="select-base w-full"
                >
                  {REFERENCE_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {t(`literature.refType.${type}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="addref-year" className="mb-1 block text-[11.5px] font-medium text-ink-2">
                  {t('literature.addRef.yearLabel')}
                </label>
                <input
                  id="addref-year"
                  data-testid="lit-add-ref-year"
                  type="number"
                  min={1900}
                  max={currentYear + 1}
                  value={form.year}
                  onChange={(event) => update('year', event.target.value)}
                  aria-invalid={Boolean(errors.year)}
                  aria-describedby={errors.year ? 'addref-year-error' : undefined}
                  className={fieldInputClass(Boolean(errors.year))}
                />
                {errors.year ? (
                  <p id="addref-year-error" role="alert" className="mt-1 text-[11px] text-danger">
                    {errors.year}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_170px]">
              <div>
                <label htmlFor="addref-venue" className="mb-1 block text-[11.5px] font-medium text-ink-2">
                  {t('literature.addRef.venueLabel')}
                </label>
                <input
                  id="addref-venue"
                  data-testid="lit-add-ref-venue"
                  type="text"
                  autoComplete="off"
                  value={form.venue}
                  onChange={(event) => update('venue', event.target.value)}
                  placeholder={t('literature.addRef.venuePlaceholder')}
                  className={fieldInputClass(false)}
                />
              </div>
              <div>
                <label htmlFor="addref-venue-short" className="mb-1 block text-[11.5px] font-medium text-ink-2">
                  {t('literature.addRef.venueShortLabel')}
                </label>
                <input
                  id="addref-venue-short"
                  data-testid="lit-add-ref-venue-short"
                  type="text"
                  autoComplete="off"
                  value={form.venueShort}
                  onChange={(event) => update('venueShort', event.target.value)}
                  placeholder={t('literature.addRef.venueShortPlaceholder')}
                  className={fieldInputClass(false)}
                />
              </div>
            </div>

            <div>
              <label htmlFor="addref-tags" className="mb-1 block text-[11.5px] font-medium text-ink-2">
                {t('literature.addRef.tagsLabel')}
              </label>
              <input
                id="addref-tags"
                data-testid="lit-add-ref-tags"
                type="text"
                autoComplete="off"
                list="addref-tag-suggestions"
                value={form.tags}
                onChange={(event) => update('tags', event.target.value)}
                placeholder={t('literature.addRef.tagsPlaceholder')}
                className={fieldInputClass(false)}
              />
              <datalist id="addref-tag-suggestions">
                {allTags.map((tag) => (
                  <option key={tag} value={tag} />
                ))}
              </datalist>
              <p className="mt-1 text-[10.5px] leading-relaxed text-faint">{t('literature.addRef.tagsHint')}</p>
            </div>

            <div>
              <label htmlFor="addref-abstract" className="mb-1 block text-[11.5px] font-medium text-ink-2">
                {t('literature.addRef.abstractLabel')}
              </label>
              <textarea
                id="addref-abstract"
                data-testid="lit-add-ref-abstract"
                rows={3}
                value={form.abstract}
                onChange={(event) => update('abstract', event.target.value)}
                placeholder={t('literature.addRef.abstractPlaceholder')}
                className={fieldTextareaClass}
              />
            </div>

            <div>
              <label htmlFor="addref-notes" className="mb-1 flex items-center gap-1.5 text-[11.5px] font-medium text-ink-2">
                {t('literature.addRef.notesLabel')}
                <span className="text-[10px] font-normal text-faint">· {t('literature.addRef.optional')}</span>
              </label>
              <textarea
                id="addref-notes"
                data-testid="lit-add-ref-notes"
                rows={2}
                value={form.notes}
                onChange={(event) => update('notes', event.target.value)}
                placeholder={t('literature.addRef.notesPlaceholder')}
                className={fieldTextareaClass}
              />
            </div>
          </div>
        </section>

        {/* Identifiers */}
        <section>
          <SectionHeading>{t('literature.addRef.sectionIdentifiers')}</SectionHeading>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="addref-doi" className="mb-1 block text-[11.5px] font-medium text-ink-2">
                {t('literature.addRef.doiLabel')}
              </label>
              <input
                id="addref-doi"
                data-testid="lit-add-ref-doi"
                type="text"
                autoComplete="off"
                value={form.doi}
                onChange={(event) => update('doi', event.target.value)}
                placeholder={t('literature.addRef.doiPlaceholder')}
                className={fieldInputClass(false)}
              />
            </div>
            <div>
              <label htmlFor="addref-url" className="mb-1 block text-[11.5px] font-medium text-ink-2">
                {t('literature.addRef.urlLabel')}
              </label>
              <input
                id="addref-url"
                data-testid="lit-add-ref-url"
                type="url"
                autoComplete="off"
                value={form.url}
                onChange={(event) => update('url', event.target.value)}
                placeholder={t('literature.addRef.urlPlaceholder')}
                aria-invalid={Boolean(errors.url)}
                aria-describedby={errors.url ? 'addref-url-error' : undefined}
                className={fieldInputClass(Boolean(errors.url))}
              />
              {errors.url ? (
                <p id="addref-url-error" role="alert" className="mt-1 text-[11px] text-danger">
                  {errors.url}
                </p>
              ) : null}
            </div>
          </div>
        </section>

        {/* BibTeX & key */}
        <section>
          <SectionHeading>{t('literature.addRef.sectionBibtex')}</SectionHeading>
          <div className="space-y-3">
            <div>
              <label htmlFor="addref-key" className="mb-1 block text-[11.5px] font-medium text-ink-2">
                {t('literature.addRef.keyLabel')}
              </label>
              <input
                id="addref-key"
                data-testid="lit-add-ref-key"
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={form.key}
                onChange={(event) => update('key', event.target.value)}
                placeholder={previewKey}
                className={`${fieldInputClass(false)} mono`}
              />
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-muted">
                <span className="inline-flex items-center gap-1 font-medium text-ink-2">
                  <KeyRound className="h-3 w-3 text-accent" aria-hidden="true" />
                  {t('literature.addRef.keyPreview', { key: previewKey })}
                </span>
                {!explicitKey ? <span className="text-faint">· {t('literature.addRef.keyAutoNote')}</span> : null}
              </div>
              <p className="mt-1 text-[10.5px] leading-relaxed text-faint">{t('literature.addRef.keyHint')}</p>
            </div>

            <div>
              <label htmlFor="addref-bibtex" className="mb-1 block text-[11.5px] font-medium text-ink-2">
                {t('literature.addRef.bibtexLabel')}
              </label>
              <textarea
                id="addref-bibtex"
                data-testid="lit-add-ref-bibtex"
                rows={4}
                spellCheck={false}
                value={form.bibtex}
                onChange={(event) => update('bibtex', event.target.value)}
                placeholder={t('literature.addRef.bibtexPlaceholder')}
                className={fieldTextareaClass + ' mono text-[11.5px] leading-[1.7]'}
              />
              <p className="mt-1 text-[10.5px] leading-relaxed text-faint">{t('literature.addRef.bibtexHint')}</p>
            </div>
          </div>
        </section>

      </form>
    </Modal>
  );
}
