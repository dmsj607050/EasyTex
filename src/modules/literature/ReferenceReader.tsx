import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Braces,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  KeyRound,
  Landmark,
  NotebookPen,
  Paperclip,
  Plus,
  Quote,
  Tags,
  X,
} from 'lucide-react';
import { Badge, Button } from '@/components/ui';
import type { LiteratureDocument } from '@shared/aiContracts';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { formatNumber } from '@/lib/format';
import { openDocumentTab } from '@/lib/navigation';
import { findMainDocument, insertLatexAtCursor } from '@/lib/sourceInsert';
import { useProjectStore } from '@/store/useProjectStore';
import { toastInfo, toastSuccess } from '@/store/useToastStore';
import type { ReadingStatus, Reference } from '@/types';
import { BibtexView } from './BibtexView';
import { useCopyAction } from './hooks';
import { NotesView } from './NotesView';
import { RatingStars } from './RatingStars';
import { ReadingView } from './ReadingView';
import type { PdfUploadState } from './ReadingView';
import type { ReaderTab } from './types';
import {
  READING_STATUSES,
  doiHref,
  effectiveBibtex,
  formatAuthorsFull,
  formatCitation,
  normalizeTag,
  safeExternalUrl,
} from './utils';

interface ReferenceReaderProps {
  reference: Reference;
  projectId: string;
  pdfUrl?: string;
  allTags: string[];
  /** Provided only in compact (single-pane) mode. */
  onBack?: () => void;
  /** V0.4: persisted project literature document linked to this reference. */
  persistedDoc?: LiteratureDocument | null;
  /** V0.4: session PDF upload state when the reference was imported this session. */
  uploadState?: PdfUploadState;
  uploadError?: string;
  linkedDocMissing?: boolean;
  onOpenPersistedDoc?: (page?: number) => void;
  onRetryUpload?: () => void;
  onExtractDoc?: () => void;
  extractingDoc?: boolean;
}

const READER_TABS: Array<{ id: ReaderTab; icon: typeof BookOpen; labelKey: string }> = [
  { id: 'reading', icon: BookOpen, labelKey: 'literature.reader.tab.reading' },
  { id: 'notes', icon: NotebookPen, labelKey: 'literature.reader.tab.notes' },
  { id: 'bibtex', icon: Braces, labelKey: 'literature.reader.tab.bibtex' },
];

export function ReferenceReader({
  reference,
  projectId,
  pdfUrl,
  allTags,
  onBack,
  persistedDoc,
  uploadState = null,
  uploadError,
  linkedDocMissing = false,
  onOpenPersistedDoc,
  onRetryUpload,
  onExtractDoc,
  extractingDoc = false,
}: ReferenceReaderProps) {
  const { t, locale } = useI18n();
  const copy = useCopyAction();
  const updateReference = useProjectStore((s) => s.updateReference);
  const documents = useProjectStore((s) => s.documents);

  const [tab, setTab] = useState<ReaderTab>('reading');
  const [tagDraft, setTagDraft] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);

  /* The reader pane scrolls as one document with sticky sub-tabs; jump back to the top on tab change. */
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [tab]);

  const mainDoc = useMemo(() => findMainDocument(projectId, documents), [projectId, documents]);
  const typeLabel = t(`literature.refType.${reference.type}`);
  const authors = formatAuthorsFull(reference.authors, t('literature.reader.unknownAuthors'));
  const doiUrl = doiHref(reference.doi);
  const url = safeExternalUrl(reference.url);
  const tagSuggestions = useMemo(
    () => allTags.filter((tag) => !reference.tags.includes(tag)).slice(0, 12),
    [allTags, reference.tags],
  );

  const handleStatusChange = useCallback(
    (next: ReadingStatus) => {
      const now = new Date().toISOString();
      updateReference(reference.id, next === 'unread' ? { status: next } : { status: next, lastReadAt: now });
      toastSuccess(t('literature.toast.statusUpdated'), t(`literature.readingStatus.${next}`));
    },
    [reference.id, t, updateReference],
  );

  const handleRatingChange = useCallback(
    (next: number | undefined) => {
      updateReference(reference.id, { rating: next });
    },
    [reference.id, updateReference],
  );

  const handleCopyCitation = () => {
    copy(formatCitation(reference), 'literature.toast.copiedCite', t('literature.toast.copiedCiteDesc', { key: reference.key }));
  };

  const handleCopyBibtex = () => {
    copy(effectiveBibtex(reference) + '\n', 'literature.toast.copiedBibtex', t('literature.toast.copiedBibtexDesc', { key: reference.key }));
  };

  const handleCopyKey = () => {
    copy(reference.key, 'literature.toast.copiedKey', reference.key);
  };

  const handleInsertCitation = () => {
    if (!mainDoc) {
      toastInfo(t('literature.toast.citationInsertFailed'), t('literature.toast.citationInsertFailedDesc'));
      return;
    }
    const cite = '\\cite{' + reference.key + '}';
    insertLatexAtCursor(projectId, mainDoc.id, cite);
    openDocumentTab(projectId, mainDoc.id);
    toastSuccess(t('literature.toast.citationInserted'), t('literature.toast.citationInsertedDesc', { cite }));
  };

  const addTag = () => {
    const tag = normalizeTag(tagDraft);
    if (!tag) return;
    if (reference.tags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) {
      toastInfo(t('literature.toast.tagExists'), tag);
      return;
    }
    updateReference(reference.id, { tags: [...reference.tags, tag] });
    setTagDraft('');
    toastSuccess(t('literature.toast.tagAdded'), tag);
  };

  const removeTag = (tag: string) => {
    updateReference(reference.id, { tags: reference.tags.filter((item) => item !== tag) });
    toastSuccess(t('literature.toast.tagRemoved'), tag);
  };

  const handleTagSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    addTag();
  };

  const handleTagKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === ',' || event.key === '，') {
      event.preventDefault();
      addTag();
    }
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const currentIndex = READER_TABS.findIndex((item) => item.id === tab);
    let nextIndex = currentIndex;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % READER_TABS.length;
    if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + READER_TABS.length) % READER_TABS.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = READER_TABS.length - 1;
    const nextTab = READER_TABS[nextIndex].id;
    setTab(nextTab);
    window.requestAnimationFrame(() => document.getElementById(`lit-reader-tab-${nextTab}`)?.focus());
  };

  return (
    <div
      ref={scrollRef}
      data-testid="lit-reader-scroll"
      className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden overscroll-contain"
    >
      {/* Reader header: identity, metadata, status/rating, actions, tags */}
      <div className="shrink-0 border-b border-line bg-panel/60 px-4 pb-3 pt-3 lg:px-5">
        {onBack ? (
          <button
            type="button"
            data-testid="lit-reader-back"
            onClick={onBack}
            className="mb-2 inline-flex items-center gap-1 rounded-sm text-[11.5px] font-medium text-muted transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            {t('literature.library.backToList')}
          </button>
        ) : null}

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[10.5px] font-medium text-muted">
          <Badge variant="outline" size="xs">
            {typeLabel}
          </Badge>
          <span className="uppercase tracking-[0.06em]">{reference.venueShort || '—'}</span>
          <span className="text-faint" aria-hidden="true">
            /
          </span>
          <span className="tabular-nums">{reference.year}</span>
          {persistedDoc ? (
            <Badge variant="teal" size="xs" data-testid="lit-persisted-badge">
              <Paperclip className="h-2.5 w-2.5" aria-hidden="true" />
              {t('literature.reader.persistedBadge')}
            </Badge>
          ) : reference.pdfName ? (
            <Badge variant="teal" size="xs">
              <Paperclip className="h-2.5 w-2.5" aria-hidden="true" />
              {t('literature.library.pdfBadge')}
            </Badge>
          ) : null}
          {!persistedDoc && uploadState === 'uploading' ? (
            <Badge variant="info" size="xs" dot data-testid="lit-uploading-badge">
              {t('literature.reader.uploadingBadge')}
            </Badge>
          ) : null}
          {!persistedDoc && uploadState === 'failed' ? (
            <Badge variant="warn" size="xs" dot data-testid="lit-session-fallback-badge">
              {t('literature.reader.sessionFallbackBadge')}
            </Badge>
          ) : null}
          {!persistedDoc && linkedDocMissing ? (
            <Badge variant="warn" size="xs" dot data-testid="lit-doc-missing-badge">
              {t('literature.reader.missingDocBadge')}
            </Badge>
          ) : null}

          <span className="ml-auto flex flex-wrap items-center gap-x-2 gap-y-1">
            <button
              type="button"
              data-testid="lit-copy-key"
              aria-label={t('literature.reader.copyKeyAria', { key: reference.key })}
              title={t('literature.reader.copyKeyAria', { key: reference.key })}
              onClick={handleCopyKey}
              className="mono inline-flex h-[22px] max-w-[220px] items-center gap-1 rounded-sm border border-line bg-surface-2 px-1.5 text-[10.5px] text-ink-2 transition-colors hover:border-accent-line hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <KeyRound className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{reference.key}</span>
            </button>
            {doiUrl ? (
              <a
                href={doiUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="lit-doi-link"
                aria-label={t('literature.reader.doiLinkAria', { doi: reference.doi ?? '' })}
                className="inline-flex items-center gap-0.5 text-[11px] font-medium text-accent hover:underline"
              >
                {t('literature.reader.doiLink')}
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            ) : null}
            {url ? (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="lit-url-link"
                aria-label={t('literature.reader.urlLinkAria')}
                className="inline-flex items-center gap-0.5 text-[11px] font-medium text-accent hover:underline"
              >
                {t('literature.reader.urlLink')}
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            ) : null}
          </span>
        </div>

        <h2
          data-testid="lit-reader-title"
          className="mt-2 text-[17px] font-semibold leading-[1.32] tracking-[-0.018em] text-ink sm:text-[19px]"
        >
          {reference.title}
        </h2>

        <p
          className="mt-1.5 line-clamp-2 text-[12px] leading-relaxed text-ink-2"
          title={reference.authors.length ? reference.authors.join(', ') : undefined}
        >
          {reference.authors.length ? authors : <span className="text-muted">{authors}</span>}
        </p>

        <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-muted">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <Landmark className="h-3 w-3 shrink-0 text-faint" aria-hidden="true" />
            <span className="break-words">{reference.venue.trim() || t('literature.reader.unknownVenue')}</span>
          </span>
          <span className="text-faint" aria-hidden="true">
            ·
          </span>
          <span className="tabular-nums">{reference.year}</span>
          {typeof reference.citationCount === 'number' && reference.citationCount > 0 ? (
            <>
              <span className="text-faint" aria-hidden="true">
                ·
              </span>
              <span className="tabular-nums">
                {t('literature.reader.citations', { count: formatNumber(reference.citationCount, locale) })}
              </span>
            </>
          ) : null}
        </div>

        {/* Status + rating + actions */}
        <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <div className="flex items-center gap-1.5">
            <label htmlFor="lit-status-select" className="eyebrow">
              {t('literature.reader.statusLabel')}
            </label>
            <select
              id="lit-status-select"
              data-testid="lit-status-select"
              value={reference.status}
              onChange={(event) => handleStatusChange(event.target.value as ReadingStatus)}
              className="select-base min-w-[104px]"
            >
              {READING_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {t(`literature.readingStatus.${status}`)}
                </option>
              ))}
            </select>
          </div>

          <span className="hidden h-4 w-px bg-line sm:block" aria-hidden="true" />

          <div className="flex items-center gap-1.5">
            <span className="eyebrow">{t('literature.reader.ratingLabel')}</span>
            <RatingStars value={reference.rating} onChange={handleRatingChange} />
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Button
              variant="secondary"
              size="sm"
              icon={Copy}
              data-testid="lit-copy-cite"
              title={t('literature.reader.copyCitationTitle')}
              onClick={handleCopyCitation}
            >
              {t('literature.reader.copyCitation')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={Copy}
              data-testid="lit-copy-bibtex"
              title={t('literature.reader.copyBibtexTitle')}
              onClick={handleCopyBibtex}
            >
              {t('literature.reader.copyBibtex')}
            </Button>
            {mainDoc ? (
              <Button
                variant="subtle"
                size="sm"
                icon={Quote}
                data-testid="lit-insert-cite"
                title={t('literature.reader.insertCitationTitle')}
                onClick={handleInsertCitation}
              >
                {t('literature.reader.insertCitation')}
              </Button>
            ) : null}
          </div>
        </div>

        {/* Tag editor */}
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-line-soft pt-2.5">
          <span className="eyebrow mr-0.5 inline-flex items-center gap-1">
            <Tags className="h-3 w-3" aria-hidden="true" />
            {t('literature.reader.tagsLabel')}
          </span>
          {reference.tags.length === 0 ? <span className="text-[11px] text-faint">{t('literature.reader.noTags')}</span> : null}
          {reference.tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex h-[21px] items-center gap-0.5 rounded-full border border-line bg-surface-2 pl-1.5 pr-0.5 text-[10px] text-ink-2"
            >
              {tag}
              <button
                type="button"
                data-testid="lit-tag-remove"
                aria-label={t('literature.reader.removeTagAria', { tag })}
                title={t('literature.reader.removeTagAria', { tag })}
                onClick={() => removeTag(tag)}
                className="inline-flex h-4 w-4 items-center justify-center rounded-full text-faint transition-colors hover:bg-danger-soft hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <X className="h-2.5 w-2.5" aria-hidden="true" />
              </button>
            </span>
          ))}
          <form onSubmit={handleTagSubmit} className="inline-flex items-center">
            <input
              data-testid="lit-add-tag"
              list="lit-tag-suggestions"
              value={tagDraft}
              onChange={(event) => setTagDraft(event.target.value)}
              onKeyDown={handleTagKeyDown}
              placeholder={t('literature.reader.addTagPlaceholder')}
              aria-label={t('literature.reader.addTagAria')}
              className="h-[21px] w-[88px] rounded-full border border-dashed border-line-strong bg-transparent px-2 text-[10px] text-ink placeholder:text-faint transition-all focus:w-[128px] focus:border-accent focus:bg-surface focus:outline-none focus:ring-2 focus:ring-accent-soft"
            />
            <button
              type="submit"
              data-testid="lit-add-tag-button"
              aria-label={t('literature.reader.addTagButton')}
              title={t('literature.reader.addTagButton')}
              className="ml-0.5 inline-flex h-[21px] w-[21px] items-center justify-center rounded-full border border-line bg-surface text-muted transition-colors hover:border-accent-line hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
            </button>
          </form>
          {tagSuggestions.length > 0 ? (
            <datalist id="lit-tag-suggestions">
              {tagSuggestions.map((tag) => (
                <option key={tag} value={tag} />
              ))}
            </datalist>
          ) : null}
        </div>
      </div>

      {/* Reader sub-tabs */}
      <div className="sticky top-0 z-20 flex shrink-0 items-center justify-between gap-2 border-b border-line bg-panel px-3 lg:px-4">
        <div
          role="tablist"
          aria-label={t('literature.reader.tabsAria')}
          className="flex items-center gap-1"
          onKeyDown={handleTabKeyDown}
        >
          {READER_TABS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                id={`lit-reader-tab-${item.id}`}
                data-testid={`lit-reader-tab-${item.id}`}
                aria-selected={active}
                aria-controls={`lit-reader-panel-${item.id}`}
                tabIndex={active ? 0 : -1}
                onClick={() => setTab(item.id)}
                className={cn(
                  'relative inline-flex h-9 items-center gap-1.5 px-2.5 text-[12px] font-medium transition-colors',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70',
                  active ? 'text-ink' : 'text-muted hover:text-ink',
                )}
              >
                <Icon className={cn('h-3.5 w-3.5', active ? 'text-accent' : 'text-faint')} aria-hidden="true" />
                {t(item.labelKey)}
                {active ? <span className="absolute inset-x-2 -bottom-px h-[2px] rounded-full bg-accent" aria-hidden="true" /> : null}
              </button>
            );
          })}
        </div>
        <span className="inline-flex shrink-0 items-center gap-1.5 text-[10.5px] text-muted">
          {persistedDoc ? (
            <>
              <FileText className="h-3 w-3 text-ok" aria-hidden="true" />
              {t('literature.reader.persistedShort')}
            </>
          ) : pdfUrl ? (
            <>
              <FileText className="h-3 w-3 text-ok" aria-hidden="true" />
              {t('literature.reader.localPdfShort')}
            </>
          ) : (
            <>
              <Eye className="h-3 w-3 text-warn" aria-hidden="true" />
              {t('literature.reader.demoShort')}
            </>
          )}
        </span>
      </div>

      {/* Reader panels */}
      <div className="flex min-h-[200px] flex-1 flex-col">
        {tab === 'reading' ? (
          persistedDoc || pdfUrl ? (
            <div
              role="tabpanel"
              id="lit-reader-panel-reading"
              aria-labelledby="lit-reader-tab-reading"
              className="flex min-h-[420px] flex-1 flex-col overflow-hidden"
            >
              <ReadingView
                reference={reference}
                pdfUrl={pdfUrl}
                persistedDoc={persistedDoc}
                uploadState={uploadState}
                uploadError={uploadError}
                linkedDocMissing={linkedDocMissing}
                onOpenPersistedDoc={onOpenPersistedDoc}
                onRetryUpload={onRetryUpload}
                onExtractDoc={onExtractDoc}
                extractingDoc={extractingDoc}
              />
            </div>
          ) : (
            <div
              role="tabpanel"
              id="lit-reader-panel-reading"
              aria-labelledby="lit-reader-tab-reading"
              className="min-h-[220px] flex-1"
            >
              <ReadingView
                reference={reference}
                persistedDoc={persistedDoc}
                uploadState={uploadState}
                uploadError={uploadError}
                linkedDocMissing={linkedDocMissing}
                onOpenPersistedDoc={onOpenPersistedDoc}
                onRetryUpload={onRetryUpload}
                onExtractDoc={onExtractDoc}
                extractingDoc={extractingDoc}
              />
            </div>
          )
        ) : null}

        {tab === 'notes' ? (
          <div
            role="tabpanel"
            id="lit-reader-panel-notes"
            aria-labelledby="lit-reader-tab-notes"
            className="min-h-[220px] flex-1"
          >
            <NotesView reference={reference} />
          </div>
        ) : null}

        {tab === 'bibtex' ? (
          <div
            role="tabpanel"
            id="lit-reader-panel-bibtex"
            aria-labelledby="lit-reader-tab-bibtex"
            className="min-h-[220px] flex-1"
          >
            <BibtexView reference={reference} hasSessionPdf={Boolean(pdfUrl)} persistedDoc={persistedDoc} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
