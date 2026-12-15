import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { Languages, LibraryBig, Plus, Upload } from 'lucide-react';
import { Badge, Button, PageHeader } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { uid } from '@/lib/format';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { toastError, toastSuccess, toastWarning } from '@/store/useToastStore';
import type { Reference } from '@/types';
import { AddReferenceModal } from './AddReferenceModal';
import { registerLiteratureEventHandler } from './eventBuffer';
import { useElementWidth } from './hooks';
import { ImportPdfModal } from './ImportPdfModal';
import { LibraryTab } from './LibraryTab';
import { TermBankTab } from './TermBankTab';
import { DEFAULT_LIBRARY_FILTERS, type LibraryFilters, type RefFormValues, type WorkspaceTab } from './types';
import {
  COMPACT_BREAKPOINT,
  MAX_PDF_BYTES,
  collectTags,
  deriveVenueShort,
  ensureUniqueKey,
  filterReferences,
  generateBibtex,
  generateCitationKey,
  titleFromPdfName,
} from './utils';

export default function LiteratureWorkspace() {
  const { t } = useI18n();
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const allRefs = useProjectStore((s) => s.references);
  const allTerms = useProjectStore((s) => s.terms);
  const projects = useProjectStore((s) => s.projects);
  const addReference = useProjectStore((s) => s.addReference);

  const project = useMemo(() => projects.find((p) => p.id === activeProjectId), [projects, activeProjectId]);
  const projectRefs = useMemo(
    () => allRefs.filter((ref) => ref.projectId === activeProjectId),
    [allRefs, activeProjectId],
  );
  const projectTerms = useMemo(
    () => allTerms.filter((term) => term.projectId === activeProjectId),
    [allTerms, activeProjectId],
  );

  const [rootRef, width] = useElementWidth<HTMLDivElement>();
  const compact = width > 0 && width < COMPACT_BREAKPOINT;

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('library');
  const [filters, setFilters] = useState<LibraryFilters>(DEFAULT_LIBRARY_FILTERS);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showReader, setShowReader] = useState(false);
  const [addRefOpen, setAddRefOpen] = useState(false);
  const [importHintOpen, setImportHintOpen] = useState(false);
  const [pdfUrls, setPdfUrls] = useState<Record<string, string>>({});

  const pdfInputRef = useRef<HTMLInputElement>(null);
  const pdfUrlsRef = useRef<Record<string, string>>({});

  const allTags = useMemo(() => collectTags(projectRefs), [projectRefs]);
  const filteredRefs = useMemo(() => filterReferences(projectRefs, filters), [projectRefs, filters]);
  const selectedRef = useMemo(
    () => filteredRefs.find((ref) => ref.id === selectedId) ?? filteredRefs[0] ?? null,
    [filteredRefs, selectedId],
  );
  const hasDemoContent = useMemo(
    () => projectRefs.some((ref) => ref.isMock && !ref.pdfName),
    [projectRefs],
  );

  /* Reset project-scoped UI state whenever the active project changes. */
  useEffect(() => {
    setFilters(DEFAULT_LIBRARY_FILTERS);
    setSelectedId(null);
    setShowReader(false);
    setAddRefOpen(false);
    setImportHintOpen(false);
  }, [activeProjectId]);

  /* Keep the selection valid as filters change; auto-select the first visible reference. */
  useEffect(() => {
    if (filteredRefs.length === 0) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (!selectedId || !filteredRefs.some((ref) => ref.id === selectedId)) {
      setSelectedId(filteredRefs[0].id);
    }
  }, [filteredRefs, selectedId]);

  /* Drop a tag filter whose tag no longer exists on any project reference. */
  useEffect(() => {
    if (filters.tag && !allTags.includes(filters.tag)) {
      setFilters((prev) => ({ ...prev, tag: null }));
    }
  }, [filters.tag, allTags]);

  /* Compact mode: return to the list if nothing is selected any more. */
  useEffect(() => {
    if (!selectedRef && showReader) setShowReader(false);
  }, [selectedRef, showReader]);

  /* External navigation events from the shell/menu/sidebar (buffered until mount). */
  useEffect(() => {
    return registerLiteratureEventHandler((payload) => {
      if (payload.tab) {
        setActiveTab(payload.tab);
        if (payload.tab === 'library') setShowReader(false);
      }
      if (payload.selectId) {
        const id = payload.selectId;
        const app = useAppStore.getState();
        const store = useProjectStore.getState();
        const exists = store.references.some((ref) => ref.id === id && ref.projectId === app.activeProjectId);
        if (exists) {
          setActiveTab('library');
          setFilters(DEFAULT_LIBRARY_FILTERS);
          setSelectedId(id);
          setShowReader(true);
        }
      }
      if (payload.addRef) setAddRefOpen(true);
      if (payload.importHint) setImportHintOpen(true);
    });
  }, []);

  /* Revoke temporary object URLs when the workspace unmounts. */
  useEffect(() => {
    const map = pdfUrlsRef.current;
    return () => {
      Object.values(map).forEach((url) => {
        try {
          URL.revokeObjectURL(url);
        } catch {
          /* ignore revoke failures */
        }
      });
      Object.keys(map).forEach((key) => {
        delete map[key];
      });
    };
  }, []);

  const handleFiltersChange = useCallback((patch: Partial<LibraryFilters>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleResetFilters = useCallback(() => {
    setFilters(DEFAULT_LIBRARY_FILTERS);
  }, []);

  const handleSelect = useCallback((id: string) => {
    setSelectedId(id);
    setShowReader(true);
  }, []);

  const handleTabSelect = useCallback((next: WorkspaceTab) => {
    setActiveTab(next);
    if (next === 'library') setShowReader(false);
  }, []);

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next: WorkspaceTab = activeTab === 'library' ? 'terms' : 'library';
    handleTabSelect(next);
    window.requestAnimationFrame(() => document.getElementById('lit-tab-' + next)?.focus());
  };

  const triggerImport = useCallback(() => {
    pdfInputRef.current?.click();
  }, []);

  const handleCreateReference = useCallback(
    (values: RefFormValues) => {
      const now = new Date().toISOString();
      const autoKey = generateCitationKey(values.authors, values.year, values.title);
      const key = ensureUniqueKey(values.key || autoKey, projectRefs.map((ref) => ref.key));
      const venue = values.venue.trim();
      const venueShort = values.venueShort.trim() || deriveVenueShort(venue);
      const ref: Reference = {
        id: uid('ref'),
        projectId: activeProjectId,
        key,
        title: values.title,
        authors: values.authors,
        year: values.year,
        venue,
        venueShort,
        type: values.type,
        abstract: values.abstract,
        tags: values.tags,
        notes: values.notes,
        summary: '',
        status: 'unread',
        bibtex:
          values.bibtex.trim() ||
          generateBibtex({
            key,
            title: values.title,
            authors: values.authors,
            year: values.year,
            venue,
            venueShort,
            type: values.type,
            tags: values.tags,
            doi: values.doi,
            url: values.url,
          }),
        doi: values.doi,
        url: values.url,
        addedAt: now,
        isMock: false,
      };
      addReference(ref);
      setAddRefOpen(false);
      setActiveTab('library');
      setFilters(DEFAULT_LIBRARY_FILTERS);
      setSelectedId(ref.id);
      setShowReader(true);
      toastSuccess(t('literature.toast.refAdded'), t('literature.toast.refAddedDesc', { title: ref.title }));
    },
    [activeProjectId, addReference, projectRefs, t],
  );

  const handlePdfChange = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (!isPdf) {
      toastError(t('literature.toast.pdfInvalid'), t('literature.toast.pdfInvalidDesc'));
      return;
    }
    if (file.size > MAX_PDF_BYTES) {
      toastError(t('literature.toast.pdfTooLarge'), t('literature.toast.pdfTooLargeDesc'));
      return;
    }

    const now = new Date().toISOString();
    const title = titleFromPdfName(file.name);
    const year = new Date().getFullYear();
    const key = ensureUniqueKey(generateCitationKey([], year, title), projectRefs.map((ref) => ref.key));
    const importedTags = ['imported'];
    const ref: Reference = {
      id: uid('ref'),
      projectId: activeProjectId,
      key,
      title,
      authors: [],
      year,
      venue: 'Imported PDF',
      venueShort: 'PDF',
      type: 'preprint',
      abstract: '',
      tags: importedTags,
      notes: '',
      summary: '',
      status: 'unread',
      bibtex: generateBibtex({
        key,
        title,
        authors: [],
        year,
        venue: 'Imported PDF',
        venueShort: 'PDF',
        type: 'preprint',
        tags: importedTags,
      }),
      pdfName: file.name,
      addedAt: now,
      isMock: true,
    };

    let objectUrl: string | null = null;
    try {
      objectUrl = URL.createObjectURL(file);
    } catch {
      objectUrl = null;
    }
    const url = objectUrl;
    if (url) {
      pdfUrlsRef.current[ref.id] = url;
      setPdfUrls((prev) => ({ ...prev, [ref.id]: url }));
    }

    addReference(ref);
    setImportHintOpen(false);
    setActiveTab('library');
    setFilters(DEFAULT_LIBRARY_FILTERS);
    setSelectedId(ref.id);
    setShowReader(true);

    if (url) {
      toastSuccess(t('literature.toast.pdfImported'), t('literature.toast.pdfImportedDesc', { name: file.name }));
    } else {
      toastWarning(t('literature.toast.pdfPreviewUnavailable'), t('literature.toast.pdfPreviewUnavailableDesc'));
    }
  };

  const handleImportChoose = () => {
    pdfInputRef.current?.click();
    setImportHintOpen(false);
  };

  const tabs: Array<{ id: WorkspaceTab; label: string; icon: typeof LibraryBig; count: number }> = [
    { id: 'library', label: t('literature.tabs.library'), icon: LibraryBig, count: projectRefs.length },
    { id: 'terms', label: t('literature.tabs.terms'), icon: Languages, count: projectTerms.length },
  ];

  return (
    <div
      ref={rootRef}
      data-testid="literature-workspace"
      className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-canvas text-ink"
    >
      <input
        ref={pdfInputRef}
        data-testid="lit-pdf-input"
        type="file"
        accept=".pdf,application/pdf"
        aria-label={t('literature.pdfInputAria')}
        tabIndex={-1}
        className="sr-only"
        onChange={handlePdfChange}
      />

      {/* Header */}
      <header className="shrink-0 bg-panel">
        <div className="mx-auto w-full max-w-[1440px] px-4 pt-3 lg:px-5">
          <PageHeader
            icon={LibraryBig}
            eyebrow={t('literature.eyebrow')}
            title={t('literature.title')}
            description={t('literature.subtitle')}
            meta={
              <>
                <span
                  data-testid="lit-project-chip"
                  title={t('literature.projectChipAria')}
                  className="inline-flex h-[24px] items-center gap-1.5 rounded-full border border-line-strong bg-surface-2 pl-2 pr-2.5 text-[11.5px] font-medium text-ink-2"
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: project?.color ?? 'var(--accent)' }}
                    aria-hidden="true"
                  />
                  <span className="max-w-[180px] truncate">{project?.name ?? t('literature.noProject')}</span>
                </span>
                <span data-testid="lit-counts" className="text-[11.5px] tabular-nums text-muted">
                  {t('literature.counts', { refs: projectRefs.length, terms: projectTerms.length })}
                </span>
                {hasDemoContent ? (
                  <Badge variant="warn" size="xs" dot>
                    {t('literature.demoBadge')}
                  </Badge>
                ) : null}
              </>
            }
            actions={
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={Upload}
                  data-testid="lit-import-pdf"
                  title={t('literature.actions.importPdfTitle')}
                  onClick={triggerImport}
                >
                  {t('literature.actions.importPdf')}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  icon={Plus}
                  data-testid="lit-add-ref"
                  onClick={() => setAddRefOpen(true)}
                >
                  {t('literature.actions.addReference')}
                </Button>
                <Button
                  variant={activeTab === 'terms' ? 'subtle' : 'ghost'}
                  size="sm"
                  icon={Languages}
                  data-testid="lit-open-terms"
                  active={activeTab === 'terms'}
                  onClick={() => handleTabSelect('terms')}
                >
                  {t('literature.actions.openTerms')}
                </Button>
              </>
            }
          />
        </div>

        <div className="mt-2 border-b border-line">
          <div className="mx-auto w-full max-w-[1440px] px-4 lg:px-5">
            <div
              role="tablist"
              aria-label={t('literature.tabs.aria')}
              className="flex items-center gap-5"
              onKeyDown={handleTabKeyDown}
            >
              {tabs.map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    id={`lit-tab-${tab.id}`}
                    data-testid={`lit-tab-${tab.id}`}
                    aria-selected={active}
                    aria-controls={`lit-panel-${tab.id}`}
                    aria-label={t(
                      tab.id === 'library' ? 'literature.tabs.libraryAria' : 'literature.tabs.termsAria',
                      { count: tab.count },
                    )}
                    tabIndex={active ? 0 : -1}
                    onClick={() => handleTabSelect(tab.id)}
                    className={cn(
                      'relative inline-flex h-9 items-center gap-1.5 text-[12.5px] font-medium transition-colors',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                      active ? 'text-ink' : 'text-muted hover:text-ink-2',
                    )}
                  >
                    <Icon className={cn('h-3.5 w-3.5', active ? 'text-accent' : 'text-faint')} aria-hidden="true" />
                    {tab.label}
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-px text-[10px] font-semibold leading-[14px] tabular-nums',
                        active ? 'bg-accent-soft text-accent' : 'bg-surface-2 text-muted',
                      )}
                    >
                      {tab.count}
                    </span>
                    {active ? (
                      <span
                        className="absolute inset-x-0 -bottom-px h-[2px] rounded-full bg-accent"
                        aria-hidden="true"
                      />
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </header>

      {/* Demo data notice */}
      {hasDemoContent ? (
        <div data-testid="lit-demo-notice" className="shrink-0 border-b border-line bg-surface/45">
          <div className="mx-auto flex w-full max-w-[1440px] items-start gap-2 px-4 py-1.5 lg:px-5">
            <Badge variant="warn" size="xs" dot className="mt-[1px] shrink-0">
              {t('literature.demoBadge')}
            </Badge>
            <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-muted">{t('literature.demoNotice')}</p>
          </div>
        </div>
      ) : null}

      {/* Tabs */}
      <div className="flex min-h-0 flex-1 flex-col">
        {activeTab === 'library' ? (
          <div
            id="lit-panel-library"
            data-testid="lit-panel-library"
            role="tabpanel"
            aria-labelledby="lit-tab-library"
            className="flex min-h-0 flex-1 flex-col"
          >
            <LibraryTab
              projectId={activeProjectId}
              projectRefs={projectRefs}
              filteredRefs={filteredRefs}
              selectedRef={selectedRef}
              filters={filters}
              onFiltersChange={handleFiltersChange}
              onResetFilters={handleResetFilters}
              onSelect={handleSelect}
              allTags={allTags}
              pdfUrls={pdfUrls}
              compact={compact}
              showReader={showReader}
              onShowReader={setShowReader}
              onOpenAddRef={() => setAddRefOpen(true)}
              onTriggerImport={triggerImport}
            />
          </div>
        ) : (
          <div
            id="lit-panel-terms"
            data-testid="lit-panel-terms"
            role="tabpanel"
            aria-labelledby="lit-tab-terms"
            className="flex min-h-0 flex-1 flex-col"
          >
            <TermBankTab
              key={activeProjectId}
              projectId={activeProjectId}
              terms={projectTerms}
              references={projectRefs}
              compact={compact}
            />
          </div>
        )}
      </div>

      <AddReferenceModal
        open={addRefOpen}
        onClose={() => setAddRefOpen(false)}
        existingRefs={projectRefs}
        allTags={allTags}
        onSubmit={handleCreateReference}
      />

      {/* Import hints for the shell's "Import PDF" menu action */}
      <ImportPdfModal
        open={importHintOpen}
        onClose={() => setImportHintOpen(false)}
        onChoose={handleImportChoose}
      />
    </div>
  );
}
