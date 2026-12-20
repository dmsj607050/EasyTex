import { BookOpen, FilterX, LibraryBig, Plus, RotateCcw, Search, Tags, Upload, X } from 'lucide-react';
import type { LiteratureDocument } from '@shared/aiContracts';
import { Button, EmptyState } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import type { Reference } from '@/types';
import { PersistedDocsPanel, type PersistedDocsPanelProps } from './PersistedDocsPanel';
import { WritingArchitecture } from './WritingArchitecture';
import { ReferenceList } from './ReferenceList';
import { ReferenceReader } from './ReferenceReader';
import type { PdfUploadState } from './ReadingView';
import { chipClass } from './styles';
import type { LibraryFilters, LibrarySort, StatusFilter } from './types';
import { LIBRARY_SORTS, READING_STATUSES } from './utils';

interface LibraryTabProps {
  projectId: string;
  projectRefs: Reference[];
  filteredRefs: Reference[];
  selectedRef: Reference | null;
  filters: LibraryFilters;
  onFiltersChange: (patch: Partial<LibraryFilters>) => void;
  onResetFilters: () => void;
  onSelect: (id: string) => void;
  allTags: string[];
  pdfUrls: Record<string, string>;
  compact: boolean;
  showReader: boolean;
  onShowReader: (show: boolean) => void;
  onOpenAddRef: () => void;
  onTriggerImport: () => void;
  /** V0.4 project literature knowledge base strip (persisted docs, full-text search, Q&A). */
  kbPanel: PersistedDocsPanelProps;
  persistedDocs: LiteratureDocument[];
  uploadStateByRef: Record<string, PdfUploadState>;
  uploadErrorByRef: Record<string, string>;
  onOpenPersistedDoc: (doc: LiteratureDocument, page?: number) => void;
  onRetryUpload: (ref: Reference) => void;
}

interface ToolbarProps {
  filters: LibraryFilters;
  allTags: string[];
  shown: number;
  total: number;
  hasFilters: boolean;
  onFiltersChange: (patch: Partial<LibraryFilters>) => void;
  onResetFilters: () => void;
}

function LibraryToolbar({ filters, allTags, shown, total, hasFilters, onFiltersChange, onResetFilters }: ToolbarProps) {
  const { t } = useI18n();

  return (
    <div className="shrink-0 border-b border-line bg-panel/40 px-3.5 py-2 lg:px-4">
      <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
        <div className="relative min-w-0 flex-1 basis-[190px]">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint"
            aria-hidden="true"
          />
          <input
            data-testid="lit-search"
            type="text"
            inputMode="search"
            autoComplete="off"
            spellCheck={false}
            value={filters.query}
            onChange={(event) => onFiltersChange({ query: event.target.value })}
            placeholder={t('literature.library.searchPlaceholder')}
            aria-label={t('literature.library.searchAria')}
            className="h-8 w-full rounded-md border border-line-strong bg-surface pl-8 pr-8 text-[12px] text-ink placeholder:text-faint transition-colors hover:border-muted focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent-soft"
          />
          {filters.query ? (
            <button
              type="button"
              aria-label={t('literature.library.clearSearch')}
              title={t('literature.library.clearSearch')}
              onClick={() => onFiltersChange({ query: '' })}
              className="absolute right-1.5 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-sm text-faint transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <select
          data-testid="lit-status-filter"
          value={filters.status}
          onChange={(event) => onFiltersChange({ status: event.target.value as StatusFilter })}
          aria-label={t('literature.library.statusLabel')}
          title={t('literature.library.statusLabel')}
          className="select-base shrink-0"
        >
          <option value="all">{t('literature.library.statusAll')}</option>
          {READING_STATUSES.map((status) => (
            <option key={status} value={status}>
              {t(`literature.readingStatus.${status}`)}
            </option>
          ))}
        </select>

        <select
          data-testid="lit-sort"
          value={filters.sort}
          onChange={(event) => onFiltersChange({ sort: event.target.value as LibrarySort })}
          aria-label={t('literature.library.sortLabel')}
          title={t('literature.library.sortLabel')}
          className="select-base shrink-0"
        >
          {LIBRARY_SORTS.map((sort) => (
            <option key={sort} value={sort}>
              {t(`literature.library.sort.${sort}`)}
            </option>
          ))}
        </select>

        <Button
          variant="ghost"
          size="sm"
          icon={FilterX}
          data-testid="lit-clear-filters"
          disabled={!hasFilters}
          onClick={onResetFilters}
          className="shrink-0"
        >
          {t('literature.library.clearFilters')}
        </Button>
      </div>

      <div className="mt-1.5 flex items-start gap-2">
        <span className="eyebrow inline-flex h-[20px] shrink-0 items-center gap-1">
          <Tags className="h-3 w-3" aria-hidden="true" />
          {t('literature.library.tagsLabel')}
        </span>
        <div
          role="group"
          aria-label={t('literature.library.tagsLabel')}
          data-testid="lit-tag-filter"
          className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-1"
        >
          <button
            type="button"
            data-testid="lit-tag-chip-all"
            aria-pressed={filters.tag === null}
            onClick={() => onFiltersChange({ tag: null })}
            className={chipClass(filters.tag === null)}
          >
            {t('literature.library.tagsAll')}
          </button>
          {allTags.map((tag) => {
            const active = filters.tag === tag;
            return (
              <button
                key={tag}
                type="button"
                data-testid={`lit-tag-chip-${tag}`}
                aria-pressed={active}
                onClick={() => onFiltersChange({ tag: active ? null : tag })}
                className={chipClass(active)}
              >
                {tag}
              </button>
            );
          })}
        </div>
        <span
          data-testid="lit-result-count"
          aria-live="polite"
          className="shrink-0 self-center whitespace-nowrap text-[11px] tabular-nums text-muted"
        >
          {t('literature.library.resultCount', { shown, total })}
        </span>
      </div>
    </div>
  );
}

export function LibraryTab({
  projectId,
  projectRefs,
  filteredRefs,
  selectedRef,
  filters,
  onFiltersChange,
  onResetFilters,
  onSelect,
  allTags,
  pdfUrls,
  compact,
  showReader,
  onShowReader,
  onOpenAddRef,
  onTriggerImport,
  kbPanel,
  persistedDocs,
  uploadStateByRef,
  uploadErrorByRef,
  onOpenPersistedDoc,
  onRetryUpload,
}: LibraryTabProps) {
  const { t } = useI18n();
  const hasFilters = filters.query.trim() !== '' || filters.status !== 'all' || filters.tag !== null;

  /* V0.4 persisted-document context for the selected reference. */
  const selectedPersistedDoc = selectedRef
    ? persistedDocs.find((doc) => doc.id === selectedRef.literatureId) ?? null
    : null;
  const selectedLinkedDocMissing = Boolean(selectedRef?.literatureId && !selectedPersistedDoc);
  const selectedUploadState = selectedRef ? uploadStateByRef[selectedRef.id] ?? null : null;
  const selectedUploadError = selectedRef ? uploadErrorByRef[selectedRef.id] : undefined;
  const readerExtras = selectedRef
    ? {
        persistedDoc: selectedPersistedDoc,
        uploadState: selectedUploadState,
        uploadError: selectedUploadError,
        linkedDocMissing: selectedLinkedDocMissing,
        onOpenPersistedDoc: selectedPersistedDoc
          ? (page?: number) => onOpenPersistedDoc(selectedPersistedDoc, page ?? selectedPersistedDoc.readPosition?.page)
          : undefined,
        onRetryUpload: () => onRetryUpload(selectedRef),
      }
    : {};

  /* New project: one generous empty state with both ways to add literature. */
  if (projectRefs.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <WritingArchitecture key={projectId} projectId={projectId} documents={persistedDocs} />
        <PersistedDocsPanel {...kbPanel} />
        <div data-testid="lit-list" className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-5 lg:p-8">
          <EmptyState
            icon={LibraryBig}
            title={t('literature.library.emptyTitle')}
            description={t('literature.library.emptyDesc')}
            className="w-full max-w-lg border-solid bg-panel"
            action={
              <>
                <Button variant="primary" size="sm" icon={Plus} data-testid="lit-empty-add" onClick={onOpenAddRef}>
                  {t('literature.actions.addReference')}
                </Button>
                <Button variant="secondary" size="sm" icon={Upload} data-testid="lit-empty-import" onClick={onTriggerImport}>
                  {t('literature.actions.importPdf')}
                </Button>
              </>
            }
          />
        </div>
      </div>
    );
  }

  /* Compact (narrow centre column): list and reader become single-pane views. */
  if (compact) {
    if (showReader && selectedRef) {
      return (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <section
            data-testid="lit-reader"
            aria-label={t('literature.reader.aria')}
            className="flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas"
          >
            <ReferenceReader
              key={selectedRef.id}
              reference={selectedRef}
              projectId={projectId}
              pdfUrl={pdfUrls[selectedRef.id]}
              allTags={allTags}
              onBack={() => onShowReader(false)}
              {...readerExtras}
            />
          </section>
        </div>
      );
    }
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <WritingArchitecture key={projectId} projectId={projectId} documents={persistedDocs} />
        <PersistedDocsPanel {...kbPanel} />
        <LibraryToolbar
          filters={filters}
          allTags={allTags}
          shown={filteredRefs.length}
          total={projectRefs.length}
          hasFilters={hasFilters}
          onFiltersChange={onFiltersChange}
          onResetFilters={onResetFilters}
        />
        <section aria-label={t('literature.library.listAria')} className="flex min-h-0 flex-1 flex-col bg-panel/30">
          <ReferenceList
            refs={filteredRefs}
            selectedId={selectedRef?.id ?? null}
            onSelect={onSelect}
            onResetFilters={onResetFilters}
          />
        </section>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WritingArchitecture key={projectId} projectId={projectId} documents={persistedDocs} />
        <PersistedDocsPanel {...kbPanel} />
      <LibraryToolbar
        filters={filters}
        allTags={allTags}
        shown={filteredRefs.length}
        total={projectRefs.length}
        hasFilters={hasFilters}
        onFiltersChange={onFiltersChange}
        onResetFilters={onResetFilters}
      />

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(244px,36%)_minmax(0,1fr)] overflow-hidden 2xl:grid-cols-[420px_minmax(0,1fr)]">
        <section
          aria-label={t('literature.library.listAria')}
          className="flex min-h-0 min-w-0 flex-col border-r border-line bg-panel/30"
        >
          <ReferenceList
            refs={filteredRefs}
            selectedId={selectedRef?.id ?? null}
            onSelect={onSelect}
            onResetFilters={onResetFilters}
          />
        </section>

        <section
          data-testid="lit-reader"
          aria-label={t('literature.reader.aria')}
          className="flex min-h-0 min-w-0 flex-col overflow-hidden bg-canvas"
        >
          {selectedRef ? (
            <ReferenceReader
              key={selectedRef.id}
              reference={selectedRef}
              projectId={projectId}
              pdfUrl={pdfUrls[selectedRef.id]}
              allTags={allTags}
              {...readerExtras}
            />
          ) : (
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6">
              <EmptyState
                icon={hasFilters ? FilterX : BookOpen}
                title={hasFilters ? t('literature.library.emptyReaderFilteredTitle') : t('literature.library.emptyReaderTitle')}
                description={
                  hasFilters ? t('literature.library.emptyReaderFilteredDesc') : t('literature.library.emptyReaderDesc')
                }
                className="w-full max-w-md border-solid bg-panel"
                action={
                  hasFilters ? (
                    <Button variant="secondary" size="sm" icon={RotateCcw} onClick={onResetFilters}>
                      {t('literature.library.clearFilters')}
                    </Button>
                  ) : (
                    <Button variant="secondary" size="sm" icon={Plus} onClick={onOpenAddRef}>
                      {t('literature.actions.addReference')}
                    </Button>
                  )
                }
              />
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
