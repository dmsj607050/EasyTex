import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { Languages, LibraryBig, Plus, Sparkles, Upload } from 'lucide-react';
import type {
  LiteratureDocument,
  LiteratureExtractTermsResponse,
  LiteratureSearchHit,
  LiteratureSearchResponse,
  TermExtractionResult,
  TermRecord,
} from '@shared/aiContracts';
import { Badge, Button, PageHeader } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { dispatchAiCopilot } from '@/lib/eventBridge';
import { uid } from '@/lib/format';
import {
  deleteLiterature,
  extractTerms,
  extractTermsFromLiterature,
  listLiterature,
  listTerms,
  searchLiterature,
  updateLiterature,
  uploadLiteraturePdf,
} from '@/services/aiClient';
import { errorMessage } from '@/services/localServiceClient';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { toastError, toastInfo, toastSuccess, toastWarning } from '@/store/useToastStore';
import type { Reference } from '@/types';
import { AddReferenceModal } from './AddReferenceModal';
import { registerLiteratureEventHandler } from './eventBuffer';
import { useElementWidth } from './hooks';
import { ImportPdfModal } from './ImportPdfModal';
import { LibraryTab } from './LibraryTab';
import { LiteraturePdfReader } from './LiteraturePdfReader';
import { ProjectTerminologyPanel } from './ProjectTerminologyPanel';
import { TermBankTab } from './TermBankTab';
import type { PdfUploadState } from './ReadingView';
import {
  DEFAULT_LIBRARY_FILTERS,
  type LibraryFilters,
  type LiteratureOpenDetail,
  type RefFormValues,
  type TermConflictInfo,
  type WorkspaceTab,
} from './types';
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

type ExtractScope = 'selected' | 'current' | 'all' | 'none' | 'needs-ocr';

export default function LiteratureWorkspace() {
  const { t } = useI18n();
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const allRefs = useProjectStore((s) => s.references);
  const allTerms = useProjectStore((s) => s.terms);
  const projects = useProjectStore((s) => s.projects);
  const addReference = useProjectStore((s) => s.addReference);
  const updateReference = useProjectStore((s) => s.updateReference);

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

  /* ------------------------- V0.4 persisted literature state ------------------------- */
  const [docs, setDocs] = useState<LiteratureDocument[]>([]);
  const [docsLoading, setDocsLoading] = useState(false);
  const [docsError, setDocsError] = useState<string | null>(null);
  const [uploadingByRef, setUploadingByRef] = useState<Record<string, string>>({});
  const [uploadErrorByRef, setUploadErrorByRef] = useState<Record<string, string>>({});
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);
  const [extractingDocId, setExtractingDocId] = useState<string | null>(null);
  const [extractingBatch, setExtractingBatch] = useState(false);
  const [readerState, setReaderState] = useState<{ docId: string; page?: number; query?: string; nonce: number } | null>(null);

  const [fulltextQuery, setFulltextQuery] = useState('');
  const [fulltextSearching, setFulltextSearching] = useState(false);
  const [fulltextError, setFulltextError] = useState<string | null>(null);
  const [fulltextResult, setFulltextResult] = useState<LiteratureSearchResponse | null>(null);

  const [termBankTerms, setTermBankTerms] = useState<TermRecord[]>([]);
  const [termBankConflicts, setTermBankConflicts] = useState<TermConflictInfo[]>([]);
  const [termBankLoading, setTermBankLoading] = useState(false);
  const [termBankError, setTermBankError] = useState<string | null>(null);
  const [termBankLoadedFor, setTermBankLoadedFor] = useState<string | null>(null);

  const pdfInputRef = useRef<HTMLInputElement>(null);
  const pdfUrlsRef = useRef<Record<string, string>>({});
  const docsRef = useRef<LiteratureDocument[]>(docs);
  docsRef.current = docs;
  const selectedDocIdsRef = useRef<string[]>(selectedDocIds);
  selectedDocIdsRef.current = selectedDocIds;
  const docsRequestRef = useRef(0);
  const uploadFilesRef = useRef<Map<string, { file: File; name: string }>>(new Map());
  const readerNonceRef = useRef(0);
  const fulltextSeqRef = useRef(0);
  const fulltextLastQueryRef = useRef('');
  const termBankRequestRef = useRef(0);
  const activeProjectRef = useRef(activeProjectId);
  activeProjectRef.current = activeProjectId;
  const openLiteratureRef = useRef<(detail: LiteratureOpenDetail) => Promise<void>>(async () => undefined);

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

  /* ------------------------- data loading ------------------------- */

  const refreshDocs = useCallback(async (projectIdArg?: string): Promise<void> => {
    const pid = projectIdArg ?? useAppStore.getState().activeProjectId;
    const seq = ++docsRequestRef.current;
    setDocsLoading(true);
    try {
      const res = await listLiterature(pid);
      if (seq !== docsRequestRef.current || useAppStore.getState().activeProjectId !== pid) return;
      const list = Array.isArray(res?.documents) ? res.documents : [];
      setDocs(list);
      docsRef.current = list;
      setDocsError(null);
      setSelectedDocIds((prev) => prev.filter((id) => list.some((doc) => doc.id === id)));
    } catch (err) {
      if (seq !== docsRequestRef.current || useAppStore.getState().activeProjectId !== pid) return;
      setDocsError(errorMessage(err));
    } finally {
      if (seq === docsRequestRef.current) setDocsLoading(false);
    }
  }, []);

  const refreshTermBank = useCallback(
    async (projectIdArg?: string, opts?: { silent?: boolean; conflictsFallback?: TermConflictInfo[] }): Promise<void> => {
      const pid = projectIdArg ?? useAppStore.getState().activeProjectId;
      const seq = ++termBankRequestRef.current;
      if (!opts?.silent) setTermBankLoading(true);
      try {
        const res = await listTerms(pid);
        if (seq !== termBankRequestRef.current || useAppStore.getState().activeProjectId !== pid) return;
        const list = Array.isArray(res?.terms) ? res.terms : [];
        const listConflicts = Array.isArray(res?.conflicts) ? (res.conflicts as TermConflictInfo[]) : [];
        setTermBankTerms(list);
        setTermBankConflicts(listConflicts.length > 0 ? listConflicts : opts?.conflictsFallback ?? []);
        setTermBankError(null);
        setTermBankLoadedFor(pid);
      } catch (err) {
        if (seq !== termBankRequestRef.current || useAppStore.getState().activeProjectId !== pid) return;
        setTermBankError(errorMessage(err));
      } finally {
        if (seq === termBankRequestRef.current) setTermBankLoading(false);
      }
    },
    [],
  );

  /* Open the persisted PDF reader (modal). */
  const openReader = useCallback((docId: string, page?: number, query?: string) => {
    readerNonceRef.current += 1;
    setReaderState({ docId, page, query, nonce: readerNonceRef.current });
  }, []);

  const handleDocUpdated = useCallback((updated: LiteratureDocument) => {
    setDocs((prev) => prev.map((doc) => (doc.id === updated.id ? updated : doc)));
  }, []);

  const resolveDoc = useCallback(async (literatureId: string): Promise<LiteratureDocument | null> => {
    const pid = useAppStore.getState().activeProjectId;
    const current = docsRef.current.find((doc) => doc.id === literatureId);
    if (current) return current;
    try {
      const res = await listLiterature(pid);
      if (useAppStore.getState().activeProjectId !== pid) return null;
      const list = Array.isArray(res?.documents) ? res.documents : [];
      docsRef.current = list;
      setDocs(list);
      setDocsError(null);
      return list.find((doc) => doc.id === literatureId) ?? null;
    } catch {
      return null;
    }
  }, []);

  /*
   * Citation / search jump entry point ('eastex:literature-open'):
   *  - literatureId (or id that matches a persisted doc) -> open reader at page;
   *  - referenceId/id matching a reference -> select it and open its persisted doc when available;
   *  - query fallback -> prefill full-text search; otherwise show a clear warning.
   */
  const openLiterature = useCallback(
    async (detail: LiteratureOpenDetail): Promise<void> => {
      const pid = useAppStore.getState().activeProjectId;
      const page = typeof detail.page === 'number' && detail.page >= 1 ? Math.floor(detail.page) : undefined;
      const query = detail.query?.trim() || undefined;
      const idAsDoc = detail.id && docsRef.current.some((doc) => doc.id === detail.id) ? detail.id : undefined;
      const litId = detail.literatureId ?? idAsDoc ?? (detail.id?.startsWith('lit-') ? detail.id : undefined);
      const storeRefs = useProjectStore.getState().references.filter((ref) => ref.projectId === pid);
      const selectReference = (ref: Reference) => {
        setActiveTab('library');
        setFilters(DEFAULT_LIBRARY_FILTERS);
        setSelectedId(ref.id);
        setShowReader(true);
      };

      if (litId) {
        const doc = await resolveDoc(litId);
        if (useAppStore.getState().activeProjectId !== pid) return;
        if (doc) {
          const linkedRef =
            storeRefs.find((ref) => ref.literatureId === doc.id) ??
            (doc.linkedReferenceId ? storeRefs.find((ref) => ref.id === doc.linkedReferenceId) : undefined);
          if (linkedRef) selectReference(linkedRef);
          else setActiveTab('library');
          openReader(doc.id, page, query);
          return;
        }
      }

      const refId = detail.referenceId ?? detail.id;
      const ref =
        (refId ? storeRefs.find((item) => item.id === refId) : undefined) ??
        (litId ? storeRefs.find((item) => item.literatureId === litId) : undefined) ??
        null;
      if (ref) {
        selectReference(ref);
        if (ref.literatureId) {
          const doc = await resolveDoc(ref.literatureId);
          if (useAppStore.getState().activeProjectId !== pid) return;
          if (doc) openReader(doc.id, page, query);
        }
        return;
      }

      if (query) {
        setActiveTab('library');
        setFulltextQuery(query);
        return;
      }
      toastWarning(t('literature.toast.openDocMissingTitle'), t('literature.toast.openDocMissingDesc'));
    },
    [openReader, resolveDoc, t],
  );
  openLiteratureRef.current = openLiterature;

  /* ------------------------- effects ------------------------- */

  /* Reset project-scoped UI state whenever the active project changes. */
  useEffect(() => {
    setFilters(DEFAULT_LIBRARY_FILTERS);
    setSelectedId(null);
    setShowReader(false);
    setAddRefOpen(false);
    setImportHintOpen(false);
    /* V0.4 resets */
    setDocs([]);
    docsRef.current = [];
    setDocsError(null);
    setDocsLoading(false);
    setSelectedDocIds([]);
    setReaderState(null);
    setUploadingByRef({});
    setUploadErrorByRef({});
    uploadFilesRef.current.clear();
    setDeletingDocId(null);
    setExtractingDocId(null);
    setExtractingBatch(false);
    setFulltextQuery('');
    setFulltextResult(null);
    setFulltextError(null);
    setFulltextSearching(false);
    fulltextLastQueryRef.current = '';
    fulltextSeqRef.current += 1;
    setTermBankTerms([]);
    setTermBankConflicts([]);
    setTermBankError(null);
    setTermBankLoading(false);
    setTermBankLoadedFor(null);
    termBankRequestRef.current += 1;
    void refreshDocs(activeProjectId);
  }, [activeProjectId, refreshDocs]);

  /* Lazy-load the project terminology bank the first time its tab is opened. */
  useEffect(() => {
    if (activeTab !== 'project-terms') return;
    if (termBankLoadedFor === activeProjectId) return;
    void refreshTermBank(activeProjectId);
  }, [activeTab, activeProjectId, termBankLoadedFor, refreshTermBank]);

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
      if (payload.open) {
        setActiveTab('library');
        void openLiteratureRef.current(payload.open);
      }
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

  /* Debounced full-text search while typing (Enter / Search button forces an immediate run). */
  useEffect(() => {
    const q = fulltextQuery.trim();
    if (!q) return;
    const timer = window.setTimeout(() => {
      void runFulltextSearchRef.current(q);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [fulltextQuery]);

  /* ------------------------- handlers: existing library flows ------------------------- */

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
    const order: WorkspaceTab[] = ['library', 'project-terms', 'terms'];
    const index = order.indexOf(activeTab);
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    const next = order[(index + delta + order.length) % order.length];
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

  /* ------------------------- V0.4 upload / dedupe / fallback ------------------------- */

  const uploadPdfForRef = useCallback(
    async (ref: Reference, file: File): Promise<void> => {
      const pid = ref.projectId;
      setUploadingByRef((prev) => ({ ...prev, [ref.id]: file.name }));
      setUploadErrorByRef((prev) => {
        if (!(ref.id in prev)) return prev;
        const next = { ...prev };
        delete next[ref.id];
        return next;
      });
      try {
        const res = await uploadLiteraturePdf(pid, file, { referenceId: ref.id, title: ref.title, year: ref.year });
        if (!res || !res.document || !res.document.id) {
          throw new Error(t('literature.kb.uploadInvalidResponse'));
        }
        let doc = res.document;
        if (useAppStore.getState().activeProjectId === pid) {
          updateReference(ref.id, { literatureId: doc.id, pdfName: file.name });
        }
        if (res.deduped && !doc.linkedReferenceId) {
          try {
            const patched = await updateLiterature(pid, doc.id, { linkedReferenceId: ref.id });
            if (patched?.document) doc = patched.document;
          } catch {
            /* non-fatal: the reference link is stored on the reference side */
          }
        }
        if (useAppStore.getState().activeProjectId !== pid) return;
        uploadFilesRef.current.delete(ref.id);
        setUploadingByRef((prev) => {
          const next = { ...prev };
          delete next[ref.id];
          return next;
        });
        setDocs((prev) => {
          const exists = prev.some((item) => item.id === doc.id);
          const next = exists ? prev.map((item) => (item.id === doc.id ? doc : item)) : [doc, ...prev];
          next.sort((a, b) => (a.importedAt < b.importedAt ? 1 : a.importedAt > b.importedAt ? -1 : a.id.localeCompare(b.id)));
          docsRef.current = next;
          return next;
        });
        setDocsError(null);
        if (res.deduped) {
          toastInfo(
            t('literature.toast.pdfDedupedTitle'),
            t('literature.toast.pdfDedupedDesc', { title: doc.title }),
          );
          openReader(doc.id, doc.readPosition?.page);
        } else {
          const descKey =
            doc.textStatus === 'needs-ocr'
              ? 'literature.toast.pdfUploadOcrDesc'
              : doc.textStatus === 'ok'
                ? 'literature.toast.pdfUploadedDesc'
                : 'literature.toast.pdfUploadUnavailableDesc';
          toastSuccess(
            t('literature.toast.pdfUploaded'),
            t(descKey, { name: file.name, pages: doc.pageCount, chunks: doc.chunkCount }),
          );
        }
      } catch (err) {
        if (useAppStore.getState().activeProjectId !== pid) return;
        const message = errorMessage(err);
        setUploadErrorByRef((prev) => ({ ...prev, [ref.id]: message }));
        setUploadingByRef((prev) => {
          const next = { ...prev };
          delete next[ref.id];
          return next;
        });
        toastWarning(
          t('literature.toast.pdfUploadFailedTitle'),
          t('literature.toast.pdfUploadFailedDesc', { message }),
        );
      }
    },
    [openReader, t, updateReference],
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

    /* Keep the V0.2 session object-URL fallback available even before/without persistence. */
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
    uploadFilesRef.current.set(ref.id, { file, name: file.name });
    setImportHintOpen(false);
    setActiveTab('library');
    setFilters(DEFAULT_LIBRARY_FILTERS);
    setSelectedId(ref.id);
    setShowReader(true);

    if (url) {
      toastInfo(t('literature.toast.pdfImported'), t('literature.toast.pdfUploadingDesc', { name: file.name }));
    } else {
      toastWarning(t('literature.toast.pdfPreviewUnavailable'), t('literature.toast.pdfPreviewUnavailableDesc'));
    }

    /* Upload the bytes to the project literature store (async; falls back to the session preview on failure). */
    void uploadPdfForRef(ref, file);
  };

  const handleRetryUpload = useCallback(
    (ref: Reference) => {
      const pending = uploadFilesRef.current.get(ref.id);
      if (!pending) {
        toastWarning(
          t('literature.toast.pdfUploadRetryUnavailableTitle'),
          t('literature.toast.pdfUploadRetryUnavailableDesc'),
        );
        return;
      }
      void uploadPdfForRef(ref, pending.file);
    },
    [t, uploadPdfForRef],
  );

  const handleImportChoose = () => {
    pdfInputRef.current?.click();
    setImportHintOpen(false);
  };

  /* ------------------------- V0.4 persisted docs: open / delete ------------------------- */

  const handleOpenDocFromList = useCallback(
    (doc: LiteratureDocument, page?: number) => {
      const linkedRef =
        projectRefs.find((ref) => ref.literatureId === doc.id) ??
        (doc.linkedReferenceId ? projectRefs.find((ref) => ref.id === doc.linkedReferenceId) : undefined);
      if (linkedRef) {
        setFilters(DEFAULT_LIBRARY_FILTERS);
        setSelectedId(linkedRef.id);
        setShowReader(true);
      }
      openReader(doc.id, page ?? doc.readPosition?.page);
    },
    [openReader, projectRefs],
  );

  const handleToggleDocSelected = useCallback((docId: string) => {
    setSelectedDocIds((prev) => (prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId]));
  }, []);

  const handleDeleteDoc = useCallback(
    async (doc: LiteratureDocument): Promise<void> => {
      const pid = useAppStore.getState().activeProjectId;
      setDeletingDocId(doc.id);
      try {
        const res = await deleteLiterature(pid, doc.id);
        if (useAppStore.getState().activeProjectId !== pid) return;
        setDocs((prev) => {
          const next = prev.filter((item) => item.id !== doc.id);
          docsRef.current = next;
          return next;
        });
        setSelectedDocIds((prev) => prev.filter((id) => id !== doc.id));
        setFulltextResult((prev) =>
          prev ? { ...prev, hits: prev.hits.filter((hit) => hit.literatureId !== doc.id) } : prev,
        );
        /* Keep the user's reference; only clear its link to the removed document/index. */
        const store = useProjectStore.getState();
        const linkedRefs = store.references.filter(
          (ref) => ref.projectId === pid && (ref.literatureId === doc.id || ref.id === doc.linkedReferenceId),
        );
        for (const ref of linkedRefs) store.updateReference(ref.id, { literatureId: undefined });
        setReaderState((prev) => (prev?.docId === doc.id ? null : prev));
        const removedChunks = Number(res?.removedChunks ?? doc.chunkCount) || doc.chunkCount;
        toastSuccess(t('literature.kb.deletedTitle'), t('literature.kb.deletedDesc', { title: doc.title, chunks: removedChunks }));
      } catch (err) {
        if (useAppStore.getState().activeProjectId !== pid) return;
        toastError(t('literature.kb.deleteFailed'), t('literature.kb.deleteFailedDesc', { message: errorMessage(err) }));
        void refreshDocs(pid);
      } finally {
        setDeletingDocId(null);
      }
    },
    [refreshDocs, t],
  );

  /* ------------------------- V0.4 full-text search ------------------------- */

  const runFulltextSearch = useCallback(
    async (rawQuery?: string, opts?: { force?: boolean }): Promise<void> => {
      const pid = useAppStore.getState().activeProjectId;
      const q = (rawQuery ?? fulltextQuery).trim();
      if (!q) {
        fulltextLastQueryRef.current = '';
        fulltextSeqRef.current += 1;
        setFulltextResult(null);
        setFulltextError(null);
        setFulltextSearching(false);
        return;
      }
      if (!opts?.force && fulltextLastQueryRef.current === q) return;
      fulltextLastQueryRef.current = q;
      const seq = ++fulltextSeqRef.current;
      setFulltextSearching(true);
      setFulltextError(null);
      try {
        /* Optional scope: when documents are checked, search only those documents. */
        const checkedIds = selectedDocIdsRef.current.filter((id) => docsRef.current.some((doc) => doc.id === id));
        const res = await searchLiterature(pid, q, checkedIds.length ? { literatureIds: checkedIds } : undefined);
        if (seq !== fulltextSeqRef.current || useAppStore.getState().activeProjectId !== pid) return;
        setFulltextResult(res);
      } catch (err) {
        if (seq !== fulltextSeqRef.current || useAppStore.getState().activeProjectId !== pid) return;
        setFulltextResult(null);
        setFulltextError(errorMessage(err));
      } finally {
        if (seq === fulltextSeqRef.current) setFulltextSearching(false);
      }
    },
    [fulltextQuery],
  );
  const runFulltextSearchRef = useRef(runFulltextSearch);
  runFulltextSearchRef.current = runFulltextSearch;

  const handleFulltextQueryChange = useCallback((value: string) => {
    setFulltextQuery(value);
    if (!value.trim()) {
      fulltextLastQueryRef.current = '';
      fulltextSeqRef.current += 1;
      setFulltextResult(null);
      setFulltextError(null);
      setFulltextSearching(false);
    }
  }, []);

  const handleFulltextSubmit = useCallback(() => {
    void runFulltextSearchRef.current(undefined, { force: true });
  }, []);

  const handleFulltextClear = useCallback(() => {
    fulltextLastQueryRef.current = '';
    fulltextSeqRef.current += 1;
    setFulltextQuery('');
    setFulltextResult(null);
    setFulltextError(null);
    setFulltextSearching(false);
  }, []);

  const handleOpenHit = useCallback(
    (hit: LiteratureSearchHit) => {
      const linkedRef = projectRefs.find((ref) => ref.literatureId === hit.literatureId);
      if (linkedRef) {
        setFilters(DEFAULT_LIBRARY_FILTERS);
        setSelectedId(linkedRef.id);
        setShowReader(true);
      }
      const doc = docsRef.current.find((item) => item.id === hit.literatureId);
      if (doc) openReader(doc.id, hit.page);
      else void openLiteratureRef.current({ literatureId: hit.literatureId, page: hit.page });
    },
    [openReader, projectRefs],
  );

  /* ------------------------- V0.4 extraction + Q&A ------------------------- */

  const extractTarget = useMemo((): { scope: ExtractScope; docs: LiteratureDocument[]; ids: string[] } => {
    const selectedDocs = selectedDocIds.length
      ? docs.filter((doc) => selectedDocIds.includes(doc.id))
      : [];
    if (selectedDocs.length > 0) {
      const okDocs = selectedDocs.filter((doc) => doc.textStatus === 'ok');
      if (okDocs.length > 0) return { scope: 'selected', docs: okDocs, ids: okDocs.map((doc) => doc.id) };
      return { scope: 'needs-ocr', docs: [], ids: [] };
    }
    if (selectedRef?.literatureId) {
      const doc = docs.find((item) => item.id === selectedRef.literatureId);
      if (doc) {
        if (doc.textStatus === 'ok') return { scope: 'current', docs: [doc], ids: [doc.id] };
        return { scope: 'needs-ocr', docs: [], ids: [] };
      }
    }
    const okDocs = docs.filter((doc) => doc.textStatus === 'ok');
    if (okDocs.length > 0) return { scope: 'all', docs: okDocs, ids: okDocs.map((doc) => doc.id) };
    if (docs.length > 0) return { scope: 'needs-ocr', docs: [], ids: [] };
    return { scope: 'none', docs: [], ids: [] };
  }, [docs, selectedDocIds, selectedRef]);

  const extractScopeLabel = useMemo(() => {
    switch (extractTarget.scope) {
      case 'selected':
        return t('literature.kb.scopeSelected', { count: extractTarget.docs.length });
      case 'current':
        return t('literature.kb.scopeCurrent', { title: extractTarget.docs[0]?.title ?? '' });
      case 'all':
        return t('literature.kb.scopeAll', { count: extractTarget.docs.length });
      case 'needs-ocr':
        return t('literature.kb.scopeNeedsOcr');
      default:
        return t('literature.kb.scopeNone');
    }
  }, [extractTarget, t]);

  const handleExtractDocs = useCallback(
    async (targets: LiteratureDocument[], switchTab = true): Promise<void> => {
      const pid = useAppStore.getState().activeProjectId;
      if (!targets.length || extractingBatch) return;
      setExtractingBatch(true);
      let result: { created: number; updated: number; skipped: number; candidates: number; conflicts: TermConflictInfo[]; warnings: string[] } | null = null;
      try {
        if (targets.length === 1) {
          const target = targets[0];
          setExtractingDocId(target.id);
          const res = (await extractTermsFromLiterature(pid, target.id)) as LiteratureExtractTermsResponse & {
            skipped?: number;
            warnings?: string[];
          };
          if (useAppStore.getState().activeProjectId !== pid) return;
          const candidates = Array.isArray(res?.candidates) ? res.candidates : [];
          result = {
            created: Number(res?.created ?? 0) || 0,
            updated: Number(res?.updated ?? 0) || 0,
            skipped: Number(res?.skipped ?? 0) || 0,
            candidates: candidates.length,
            conflicts: Array.isArray(res?.conflicts) ? (res.conflicts as TermConflictInfo[]) : [],
            warnings: Array.isArray(res?.warnings) ? res.warnings.filter((w) => typeof w === 'string') : [],
          };
          const updatedDoc = res?.document;
          if (updatedDoc && updatedDoc.id) {
            setDocs((prev) => {
              const next = prev.map((item) => (item.id === updatedDoc.id ? updatedDoc : item));
              docsRef.current = next;
              return next;
            });
          }
        } else {
          const res = (await extractTerms(pid, targets.map((doc) => doc.id))) as TermExtractionResult & {
            created?: number;
            updated?: number;
            skipped?: number;
            warnings?: string[];
          };
          if (useAppStore.getState().activeProjectId !== pid) return;
          const candidates = Array.isArray(res?.candidates) ? res.candidates : [];
          result = {
            created: Number(res?.created ?? 0) || 0,
            updated: Number(res?.updated ?? 0) || 0,
            skipped: Number(res?.skipped ?? 0) || 0,
            candidates: candidates.length,
            conflicts: Array.isArray(res?.conflicts) ? (res.conflicts as TermConflictInfo[]) : [],
            warnings: Array.isArray(res?.warnings) ? res.warnings.filter((w) => typeof w === 'string') : [],
          };
        }
        await refreshTermBank(pid, { silent: true, conflictsFallback: result.conflicts });
        if (useAppStore.getState().activeProjectId !== pid) return;
        if (switchTab) setActiveTab('project-terms');
        if (result.candidates === 0 && result.created === 0 && result.updated === 0) {
          toastWarning(
            t('literature.kb.extractingEmptyTitle'),
            result.warnings[0] || t('literature.kb.extractingEmptyDesc'),
          );
        } else {
          toastSuccess(
            t('literature.kb.extractingDoneTitle'),
            t('literature.kb.extractingDoneDesc', {
              created: result.created,
              updated: result.updated,
              candidates: result.candidates,
            }),
          );
        }
      } catch (err) {
        if (useAppStore.getState().activeProjectId !== pid) return;
        toastError(
          t('literature.kb.extractingFailedTitle'),
          t('literature.kb.extractingFailedDesc', { message: errorMessage(err) }),
        );
      } finally {
        setExtractingBatch(false);
        setExtractingDocId(null);
      }
    },
    [extractingBatch, refreshTermBank, t],
  );

  const handleExtractSelected = useCallback(() => {
    if (extractingBatch) return;
    if (extractTarget.scope === 'none') {
      toastWarning(t('literature.kb.needDocsTitle'), t('literature.kb.needDocsDesc'));
      return;
    }
    if (extractTarget.scope === 'needs-ocr') {
      toastWarning(t('literature.kb.noExtractableTitle'), t('literature.kb.noExtractableDesc'));
      return;
    }
    void handleExtractDocs(extractTarget.docs, true);
  }, [extractTarget, extractingBatch, handleExtractDocs, t]);

  const handleExtractDoc = useCallback(
    (doc: LiteratureDocument) => {
      if (extractingBatch) return;
      if (doc.textStatus !== 'ok') {
        toastWarning(t('literature.kb.noExtractableTitle'), t('literature.kb.noExtractableDesc'));
        return;
      }
      void handleExtractDocs([doc], true);
    },
    [extractingBatch, handleExtractDocs, t],
  );

  const handleAskSelected = useCallback(() => {
    let targets: LiteratureDocument[] = [];
    if (selectedDocIds.length) {
      targets = docs.filter((doc) => selectedDocIds.includes(doc.id));
    }
    if (targets.length === 0 && selectedRef?.literatureId) {
      const doc = docs.find((item) => item.id === selectedRef.literatureId);
      if (doc) targets = [doc];
    }
    if (targets.length === 0) targets = docs;
    const literatureIds = targets.map((doc) => doc.id);
    const picks: { kind: string; id: string; label?: string; literatureId?: string }[] = targets.map((doc) => ({
      kind: 'literature',
      id: doc.id,
      label: doc.title,
      literatureId: doc.id,
    }));
    if (picks.length === 0 && selectedRef) {
      picks.push({ kind: 'reference', id: selectedRef.id, label: selectedRef.title });
    }
    const contextDocs = targets.length > 0 ? targets : selectedRef ? [selectedRef] : [];
    const lines = contextDocs.map((item) => `- ${item.title}${item.year ? ` (${item.year})` : ''}`);
    const prompt =
      targets.length > 0
        ? t('literature.kb.askPrompt', { docs: lines.join('\n') })
        : t('literature.kb.askPromptNoDocs', { docs: lines.join('\n') });
    dispatchAiCopilot({
      mode: 'literature-qa',
      prompt,
      ...(literatureIds.length ? { literatureIds } : {}),
      ...(picks.length ? { picks } : {}),
      autoSend: false,
    });
    if (targets.length > 0) {
      toastInfo(t('literature.kb.askSentTitle'), t('literature.kb.askSentDesc', { count: targets.length }));
    } else if (selectedRef) {
      toastInfo(t('literature.kb.askNoDocsTitle'), t('literature.kb.askNoDocsDesc'));
    } else {
      toastInfo(t('literature.kb.askEmptyTitle'), t('literature.kb.askEmptyDesc'));
    }
  }, [docs, selectedDocIds, selectedRef, t]);

  /* ------------------------- V0.4 project term bank handlers ------------------------- */

  const applyTermBankTerms = useCallback((nextTerms: TermRecord[], conflicts?: TermConflictInfo[]) => {
    setTermBankTerms(nextTerms);
    if (conflicts) setTermBankConflicts(conflicts);
    setTermBankError(null);
    setTermBankLoadedFor(useAppStore.getState().activeProjectId);
  }, []);

  const handleRefreshTermBank = useCallback(
    (conflictsFallback?: TermConflictInfo[]) =>
      refreshTermBank(undefined, { silent: termBankTerms.length > 0, conflictsFallback }),
    [refreshTermBank, termBankTerms.length],
  );

  const handleLegacyTermSynced = useCallback(() => {
    if (termBankLoadedFor === useAppStore.getState().activeProjectId) {
      void refreshTermBank(undefined, { silent: true });
    }
  }, [refreshTermBank, termBankLoadedFor]);

  const handleOpenTermSource = useCallback(
    (detail: { literatureId?: string; page?: number }) => {
      setActiveTab('library');
      void openLiteratureRef.current(detail);
    },
    [],
  );

  /* ------------------------- derived view data ------------------------- */

  const readerDoc = useMemo(() => {
    if (!readerState) return null;
    return docs.find((doc) => doc.id === readerState.docId) ?? null;
  }, [docs, readerState]);

  const uploadStateByRef = useMemo(() => {
    const out: Record<string, PdfUploadState> = {};
    for (const refId of Object.keys(uploadingByRef)) out[refId] = 'uploading';
    for (const refId of Object.keys(uploadErrorByRef)) out[refId] = 'failed';
    return out;
  }, [uploadingByRef, uploadErrorByRef]);

  const projectTermsCount =
    termBankLoadedFor === activeProjectId
      ? termBankTerms.filter((term) => term.reviewStatus !== 'merged').length
      : null;

  const tabs: Array<{
    id: WorkspaceTab;
    label: string;
    icon: typeof LibraryBig;
    count: number | null;
    ariaKey: string;
  }> = [
    { id: 'library', label: t('literature.tabs.library'), icon: LibraryBig, count: projectRefs.length, ariaKey: 'literature.tabs.libraryAria' },
    {
      id: 'project-terms',
      label: t('literature.tabs.projectTerms'),
      icon: Sparkles,
      count: projectTermsCount,
      ariaKey: 'literature.tabs.projectTermsAria',
    },
    { id: 'terms', label: t('literature.tabs.terms'), icon: Languages, count: projectTerms.length, ariaKey: 'literature.tabs.termsAria' },
  ];

  const kbPanelProps = {
    documents: docs,
    docsLoading,
    docsError,
    selectedDocIds,
    uploadingFiles: Object.values(uploadingByRef),
    deletingDocId,
    extractingDocId,
    extracting: extractingBatch,
    fulltextQuery,
    fulltextSearching,
    fulltextError,
    fulltextResult,
    extractionScopeLabel: extractScopeLabel,
    extractionDisabled: extractingBatch || extractTarget.scope === 'none' || extractTarget.scope === 'needs-ocr',
    onToggleDocSelected: handleToggleDocSelected,
    onRefreshDocs: () => void refreshDocs(),
    onOpenDoc: handleOpenDocFromList,
    onDeleteDoc: (doc: LiteratureDocument) => void handleDeleteDoc(doc),
    onExtractDoc: handleExtractDoc,
    onExtractSelected: handleExtractSelected,
    onAskSelected: handleAskSelected,
    onFulltextQueryChange: handleFulltextQueryChange,
    onFulltextSubmit: handleFulltextSubmit,
    onFulltextClear: handleFulltextClear,
    onOpenHit: handleOpenHit,
  };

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
                    aria-label={tab.count !== null ? t(tab.ariaKey, { count: tab.count }) : tab.label}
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
                    {tab.count !== null ? (
                      <span
                        className={cn(
                          'rounded-full px-1.5 py-px text-[10px] font-semibold leading-[14px] tabular-nums',
                          active ? 'bg-accent-soft text-accent' : 'bg-surface-2 text-muted',
                        )}
                      >
                        {tab.count}
                      </span>
                    ) : null}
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
              kbPanel={kbPanelProps}
              persistedDocs={docs}
              uploadStateByRef={uploadStateByRef}
              uploadErrorByRef={uploadErrorByRef}
              extractingDocId={extractingDocId}
              onOpenPersistedDoc={handleOpenDocFromList}
              onRetryUpload={handleRetryUpload}
              onExtractDoc={handleExtractDoc}
            />
          </div>
        ) : activeTab === 'project-terms' ? (
          <div
            id="lit-panel-project-terms"
            data-testid="lit-panel-project-terms"
            role="tabpanel"
            aria-labelledby="lit-tab-project-terms"
            className="flex min-h-0 flex-1 flex-col"
          >
            <ProjectTerminologyPanel
              key={activeProjectId}
              projectId={activeProjectId}
              terms={termBankTerms}
              conflicts={termBankConflicts}
              loading={termBankLoading}
              error={termBankError}
              documents={docs}
              extractLiteratureIds={extractTarget.scope === 'all' ? [] : extractTarget.ids}
              extractScope={extractTarget.scope}
              extractScopeLabel={extractScopeLabel}
              compact={compact}
              onRefresh={handleRefreshTermBank}
              onApplyTerms={applyTermBankTerms}
              onOpenLiterature={handleOpenTermSource}
              onGoLibrary={() => handleTabSelect('library')}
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
              onProjectBankChanged={handleLegacyTermSynced}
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

      {/* V0.4 real PDF reader modal for persisted project literature */}
      {readerDoc && readerState ? (
        <LiteraturePdfReader
          key={`${readerDoc.id}:${readerState.nonce}`}
          projectId={activeProjectId}
          document={readerDoc}
          initialPage={readerState.page}
          initialQuery={readerState.query}
          extracting={extractingDocId === readerDoc.id || extractingBatch}
          onClose={() => setReaderState(null)}
          onDocUpdated={handleDocUpdated}
          onExtractTerms={(doc) => {
            setReaderState(null);
            void handleExtractDocs([doc], true);
          }}
        />
      ) : null}
    </div>
  );
}
