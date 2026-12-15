import { useCallback, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Download,
  FilterX,
  GitMerge,
  Languages,
  LoaderCircle,
  Pencil,
  Quote,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import type {
  LiteratureDocument,
  TermConsistencyReport,
  TermExtractionResult,
  TermImportResult,
  TermRecord,
  TermReviewStatus,
  TermSourceReference,
} from '@shared/aiContracts';
import { Badge, Button, EmptyState } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import {
  checkTermConsistency,
  exportTerms,
  extractTerms,
  importTerms,
  reviewTerm,
  updateTerm,
} from '@/services/aiClient';
import { LocalServiceError, errorMessage } from '@/services/localServiceClient';
import { toastError, toastSuccess, toastWarning } from '@/store/useToastStore';
import type { TermConflictInfo } from './types';
import {
  downloadTextFile,
  formatConfidencePercent,
  parseAliasesInput,
  truncateText,
} from './utils';

type ProjectTermFilter = 'all' | 'pending' | 'approved' | 'rejected';
type ExtractScope = 'selected' | 'current' | 'all' | 'none' | 'needs-ocr';
type MutatingAction = 'approve' | 'reject' | 'merge';

interface EditDraft {
  chinese: string;
  preferredTranslation: string;
  abbreviation: string;
  definition: string;
  aliases: string;
}

interface ExtractOutcome {
  kind: 'done' | 'empty';
  text: string;
  warnings: string[];
}

export interface ProjectTerminologyPanelProps {
  projectId: string;
  terms: TermRecord[];
  conflicts: TermConflictInfo[];
  loading: boolean;
  error: string | null;
  documents: LiteratureDocument[];
  /** Literature ids to extract from when the scope is `selected` / `current`. */
  extractLiteratureIds: string[];
  extractScope: ExtractScope;
  extractScopeLabel: string;
  compact: boolean;
  onRefresh: (conflictsFallback?: TermConflictInfo[]) => Promise<void> | void;
  onApplyTerms: (terms: TermRecord[], conflicts?: TermConflictInfo[]) => void;
  onOpenLiterature: (detail: { literatureId?: string; page?: number }) => void;
  onGoLibrary: () => void;
}

const SEARCH_INPUT_CLASS =
  'h-8 w-full rounded-md border border-line-strong bg-surface pl-8 pr-8 text-[12px] text-ink placeholder:text-faint transition-colors hover:border-muted focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent-soft';

const FILTERS: ProjectTermFilter[] = ['all', 'pending', 'approved', 'rejected'];
const STATUS_ORDER: Record<TermReviewStatus, number> = { pending: 0, approved: 1, rejected: 2, merged: 3 };

/**
 * V0.4 project terminology bank (server-persisted).
 *
 * Candidate review (approve / reject / edit / merge), source references that
 * jump into the persisted PDF reader, abbreviation/alias conflict banner,
 * LaTeX consistency report, candidate extraction from literature, CSV/JSON
 * import & export. Approved terms are what the AI translation/writing pipeline
 * uses as confirmed translations (handled server-side).
 */
export function ProjectTerminologyPanel({
  projectId,
  terms,
  conflicts,
  loading,
  error,
  documents,
  extractLiteratureIds,
  extractScope,
  extractScopeLabel,
  compact,
  onRefresh,
  onApplyTerms,
  onOpenLiterature,
  onGoLibrary,
}: ProjectTerminologyPanelProps) {
  const { t } = useI18n();
  const [filter, setFilter] = useState<ProjectTermFilter>('all');
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraft | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ termId: string; action: MutatingAction } | null>(null);
  const [mergingId, setMergingId] = useState<string | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);

  const [extracting, setExtracting] = useState(false);
  const [extractOutcome, setExtractOutcome] = useState<ExtractOutcome | null>(null);
  const [extractError, setExtractError] = useState<string | null>(null);

  const [checking, setChecking] = useState(false);
  const [report, setReport] = useState<TermConsistencyReport | null>(null);
  const [consistencyError, setConsistencyError] = useState<string | null>(null);

  const [exporting, setExporting] = useState<'csv' | 'json' | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<TermImportResult | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  const activeTerms = useMemo(() => terms.filter((term) => term.reviewStatus !== 'merged'), [terms]);
  const mergedCount = terms.length - activeTerms.length;

  const counts = useMemo(() => {
    const pending = activeTerms.filter((term) => term.reviewStatus === 'pending').length;
    const approved = activeTerms.filter((term) => term.reviewStatus === 'approved').length;
    const rejected = activeTerms.filter((term) => term.reviewStatus === 'rejected').length;
    return { all: activeTerms.length, pending, approved, rejected };
  }, [activeTerms]);

  const termById = useMemo(() => new Map(activeTerms.map((term) => [term.termId, term])), [activeTerms]);

  /* Fall back to the per-term conflict annotations when the list endpoint omits the aggregate list. */
  const effectiveConflicts = useMemo<TermConflictInfo[]>(() => {
    if (conflicts.length > 0) return conflicts;
    const derived: TermConflictInfo[] = [];
    const seen = new Set<string>();
    for (const term of activeTerms) {
      const abbrValues = term.conflict?.abbreviation ?? [];
      if (abbrValues.length > 0) {
        const key = 'abbr:' + [...abbrValues].sort().join('|');
        if (!seen.has(key)) {
          seen.add(key);
          const ids = activeTerms
            .filter((item) => item.abbreviation && abbrValues.includes(item.abbreviation))
            .map((item) => item.termId);
          derived.push({ kind: 'abbreviation-conflict', message: '', termIds: ids.length ? ids : [term.termId] });
        }
      }
      const related = term.conflict?.terms ?? [];
      if (related.length > 1) {
        const key = 'alias:' + [...related].sort().join('|');
        if (!seen.has(key)) {
          seen.add(key);
          derived.push({ kind: 'alias-conflict', message: '', termIds: related });
        }
      }
    }
    return derived;
  }, [conflicts, activeTerms]);

  const describeConflict = useCallback(
    (conflict: TermConflictInfo): string => {
      const names = conflict.termIds
        .map((id) => termById.get(id)?.english)
        .filter((name): name is string => Boolean(name));
      const joined = names.length ? names.join(t('literature.projectTerms.listSeparator')) : conflict.termIds.join(', ');
      if (conflict.kind === 'abbreviation-conflict') {
        const abbrs = conflict.termIds
          .map((id) => termById.get(id)?.abbreviation)
          .filter((value): value is string => Boolean(value));
        const abbr = Array.from(new Set(abbrs))[0];
        return abbr
          ? t('literature.projectTerms.conflictAbbr', { abbr, terms: joined })
          : t('literature.projectTerms.conflictAbbrGeneric', { terms: joined });
      }
      if (conflict.kind === 'alias-conflict') return t('literature.projectTerms.conflictAlias', { terms: joined });
      return conflict.message || t('literature.projectTerms.conflictGeneric', { terms: joined });
    },
    [termById, t],
  );

  const filtered = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return activeTerms
      .filter((term) => filter === 'all' || term.reviewStatus === filter)
      .filter((term) => {
        if (!tokens.length) return true;
        const haystack = [
          term.english,
          term.chinese,
          term.preferredTranslation,
          term.abbreviation,
          term.aliases.join(' '),
          term.definition,
          term.notes,
          ...term.sourceReferences.map((source) => source.literatureTitle ?? ''),
        ]
          .join(' ')
          .toLowerCase();
        return tokens.every((token) => haystack.includes(token));
      })
      .sort(
        (a, b) =>
          (STATUS_ORDER[a.reviewStatus] ?? 9) - (STATUS_ORDER[b.reviewStatus] ?? 9) ||
          (b.confidence || 0) - (a.confidence || 0) ||
          a.english.localeCompare(b.english),
      );
  }, [activeTerms, filter, query]);

  const hasFilters = query.trim() !== '' || filter !== 'all';
  const clearFilters = () => {
    setQuery('');
    setFilter('all');
  };

  const applyMutationResult = useCallback(
    async (res: { terms?: TermRecord[]; conflicts?: TermConflictInfo[] } | null | undefined) => {
      if (Array.isArray(res?.terms)) {
        onApplyTerms(res.terms, Array.isArray(res.conflicts) ? res.conflicts : undefined);
        if (!Array.isArray(res.conflicts)) void onRefresh();
      } else {
        await onRefresh();
      }
    },
    [onApplyTerms, onRefresh],
  );

  const reportActionError = useCallback(
    (message: string, toastTitleKey = 'literature.projectTerms.actionFailedTitle') => {
      setActionError(message);
      toastError(t(toastTitleKey), message);
    },
    [t],
  );

  /* ------------------------------ review actions ------------------------------ */

  const handleApprove = async (term: TermRecord) => {
    setBusy({ termId: term.termId, action: 'approve' });
    setActionError(null);
    try {
      const res = await reviewTerm(projectId, term.termId, { action: 'approve' });
      await applyMutationResult(res as { terms?: TermRecord[]; conflicts?: TermConflictInfo[] });
      toastSuccess(
        t('literature.projectTerms.approveDone', { term: term.english }),
        t('literature.projectTerms.approvedDesc'),
      );
    } catch (err) {
      if (err instanceof LocalServiceError && (err.code === 'term-version-conflict' || err.code === 'term-merged')) {
        setActionError(t('literature.projectTerms.versionConflict'));
        void onRefresh();
      } else {
        reportActionError(t('literature.projectTerms.actionFailed', { message: errorMessage(err) }));
      }
    } finally {
      setBusy(null);
    }
  };

  const handleReject = async (term: TermRecord) => {
    setBusy({ termId: term.termId, action: 'reject' });
    setActionError(null);
    try {
      const res = await reviewTerm(projectId, term.termId, { action: 'reject' });
      await applyMutationResult(res as { terms?: TermRecord[]; conflicts?: TermConflictInfo[] });
      toastSuccess(t('literature.projectTerms.rejectDone', { term: term.english }));
    } catch (err) {
      if (err instanceof LocalServiceError && (err.code === 'term-version-conflict' || err.code === 'term-merged')) {
        setActionError(t('literature.projectTerms.versionConflict'));
        void onRefresh();
      } else {
        reportActionError(t('literature.projectTerms.actionFailed', { message: errorMessage(err) }));
      }
    } finally {
      setBusy(null);
    }
  };

  const startEdit = (term: TermRecord) => {
    setEditingId(term.termId);
    setEditDraft({
      chinese: term.chinese,
      preferredTranslation: term.preferredTranslation,
      abbreviation: term.abbreviation,
      definition: term.definition,
      aliases: term.aliases.join(', '),
    });
    setMergingId(null);
    setMergeTargetId('');
    setActionError(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditDraft(null);
  };

  const handleSaveEdit = async (term: TermRecord, event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (!editDraft || savingId) return;
    setSavingId(term.termId);
    setActionError(null);
    try {
      const res = await updateTerm(projectId, term.termId, {
        chinese: editDraft.chinese.trim(),
        preferredTranslation: editDraft.preferredTranslation.trim(),
        abbreviation: editDraft.abbreviation.trim(),
        definition: editDraft.definition.trim(),
        aliases: parseAliasesInput(editDraft.aliases),
        version: term.version,
      });
      await applyMutationResult(res as { terms?: TermRecord[]; conflicts?: TermConflictInfo[] });
      setEditingId(null);
      setEditDraft(null);
      toastSuccess(t('literature.projectTerms.saveDone', { term: term.english }));
    } catch (err) {
      if (err instanceof LocalServiceError && err.code === 'term-version-conflict') {
        setActionError(t('literature.projectTerms.versionConflict'));
        cancelEdit();
        void onRefresh();
      } else {
        reportActionError(t('literature.projectTerms.saveFailed', { message: errorMessage(err) }));
      }
    } finally {
      setSavingId(null);
    }
  };

  const startMerge = (term: TermRecord) => {
    setMergingId(term.termId);
    setMergeTargetId('');
    setEditingId(null);
    setEditDraft(null);
    setActionError(null);
  };

  const cancelMerge = () => {
    setMergingId(null);
    setMergeTargetId('');
  };

  const mergeTargetsFor = (term: TermRecord): TermRecord[] =>
    activeTerms.filter((item) => item.termId !== term.termId && item.reviewStatus !== 'rejected');

  const handleMerge = async (term: TermRecord) => {
    if (!mergeTargetId || mergeTargetId === term.termId) return;
    setBusy({ termId: term.termId, action: 'merge' });
    setActionError(null);
    try {
      const res = await reviewTerm(projectId, term.termId, { action: 'merge', targetTermId: mergeTargetId });
      await applyMutationResult(res as { terms?: TermRecord[]; conflicts?: TermConflictInfo[] });
      const target = activeTerms.find((item) => item.termId === mergeTargetId);
      setMergingId(null);
      setMergeTargetId('');
      toastSuccess(t('literature.projectTerms.mergeDone', { target: target?.english ?? mergeTargetId }));
    } catch (err) {
      reportActionError(t('literature.projectTerms.mergeFailed', { message: errorMessage(err) }));
    } finally {
      setBusy(null);
    }
  };

  /* ------------------------------ extraction ------------------------------ */

  const handleExtract = async () => {
    if (extracting) return;
    setExtractError(null);
    setExtractOutcome(null);
    if (extractScope === 'none') {
      setExtractOutcome({ kind: 'empty', text: t('literature.projectTerms.extractNoDocs'), warnings: [] });
      return;
    }
    if (extractScope === 'needs-ocr') {
      setExtractOutcome({ kind: 'empty', text: t('literature.projectTerms.extractNeedsOcr'), warnings: [] });
      return;
    }
    setExtracting(true);
    try {
      const ids = extractScope === 'all' ? undefined : extractLiteratureIds;
      const res = (await extractTerms(projectId, ids)) as TermExtractionResult & {
        created?: number;
        updated?: number;
        skipped?: number;
        warnings?: string[];
      };
      const candidates = Array.isArray(res?.candidates) ? res.candidates : [];
      const created = Number(res?.created ?? 0) || 0;
      const updated = Number(res?.updated ?? 0) || 0;
      const skipped = Number(res?.skipped ?? 0) || 0;
      const warnings = Array.isArray(res?.warnings) ? res.warnings.filter((w) => typeof w === 'string') : [];
      const resConflicts = Array.isArray(res?.conflicts) ? (res.conflicts as TermConflictInfo[]) : [];
      // Refresh the bank; pass extraction conflicts as a fallback for endpoints that omit them.
      await onRefresh(resConflicts);
      if (candidates.length === 0 && created === 0 && updated === 0) {
        setExtractOutcome({ kind: 'empty', text: t('literature.projectTerms.extractEmpty'), warnings });
      } else {
        setExtractOutcome({
          kind: 'done',
          text: t('literature.projectTerms.extractDone', {
            created,
            updated,
            skipped,
            candidates: candidates.length,
          }),
          warnings,
        });
        toastSuccess(t('literature.projectTerms.extractDoneTitle'), t('literature.projectTerms.extractDoneShort', { created, updated, candidates: candidates.length }));
      }
    } catch (err) {
      setExtractError(t('literature.projectTerms.extractFailed', { message: errorMessage(err) }));
      toastError(t('literature.projectTerms.extractFailedTitle'), t('literature.projectTerms.extractFailed', { message: errorMessage(err) }));
    } finally {
      setExtracting(false);
    }
  };

  /* ------------------------------ consistency ------------------------------ */

  const handleCheckConsistency = async () => {
    if (checking) return;
    setChecking(true);
    setConsistencyError(null);
    try {
      const result = await checkTermConsistency(projectId);
      setReport(result);
      if (result.issues.length === 0) toastSuccess(t('literature.projectTerms.consistencyDoneOk'));
      else toastWarning(t('literature.projectTerms.consistencyDoneIssues', { count: result.issues.length }));
    } catch (err) {
      setReport(null);
      setConsistencyError(t('literature.projectTerms.consistencyFailed', { message: errorMessage(err) }));
    } finally {
      setChecking(false);
    }
  };

  /* ------------------------------ import / export ------------------------------ */

  const handleExport = async (format: 'csv' | 'json') => {
    setExporting(format);
    setExportError(null);
    try {
      const res = await exportTerms(projectId, format);
      if (!res || typeof res.content !== 'string') throw new Error(t('literature.projectTerms.exportEmpty'));
      const filename = res.filename || `eastex-terms-${projectId}.${format}`;
      const mime = format === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8';
      downloadTextFile(filename, res.content, mime);
      toastSuccess(t('literature.projectTerms.exportDone', { format: format.toUpperCase(), filename }));
    } catch (err) {
      setExportError(t('literature.projectTerms.exportFailed', { message: errorMessage(err) }));
      toastError(t('literature.projectTerms.exportFailedTitle'), t('literature.projectTerms.exportFailed', { message: errorMessage(err) }));
    } finally {
      setExporting(null);
    }
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file || importing) return;
    setImporting(true);
    setImportError(null);
    setImportResult(null);
    try {
      const text = await file.text();
      if (!text.trim()) throw new Error(t('literature.projectTerms.importEmptyFile'));
      const isJson = /\.json$/i.test(file.name) || /^\s*[\[{]/.test(text);
      const format: 'csv' | 'json' = isJson ? 'json' : 'csv';
      const result = await importTerms(projectId, format, text);
      const safe: TermImportResult = {
        imported: Number(result?.imported ?? 0) || 0,
        updated: Number(result?.updated ?? 0) || 0,
        skipped: Number(result?.skipped ?? 0) || 0,
        errors: Array.isArray(result?.errors) ? result.errors.filter((item) => typeof item === 'string') : [],
      };
      setImportResult(safe);
      await onRefresh();
      toastSuccess(
        t('literature.projectTerms.importDoneTitle'),
        t('literature.projectTerms.importDoneShort', { imported: safe.imported, updated: safe.updated, skipped: safe.skipped }),
      );
    } catch (err) {
      setImportError(t('literature.projectTerms.importFailed', { message: errorMessage(err) }));
      toastError(t('literature.projectTerms.importFailedTitle'), t('literature.projectTerms.importFailed', { message: errorMessage(err) }));
    } finally {
      setImporting(false);
    }
  };

  /* ------------------------------ sources ------------------------------ */

  const handleSourceClick = (source: TermSourceReference) => {
    if (!source.literatureId) {
      toastWarning(t('literature.projectTerms.sourceOpenUnavailable'));
      return;
    }
    onOpenLiterature({ literatureId: source.literatureId, page: source.page });
  };

  const summaryCards: Array<{ key: ProjectTermFilter; label: string; count: number; dot: string }> = [
    { key: 'all', label: t('literature.projectTerms.filter.all'), count: counts.all, dot: 'bg-accent' },
    { key: 'pending', label: t('literature.projectTerms.filter.pending'), count: counts.pending, dot: 'bg-warn' },
    { key: 'approved', label: t('literature.projectTerms.filter.approved'), count: counts.approved, dot: 'bg-ok' },
    { key: 'rejected', label: t('literature.projectTerms.filter.rejected'), count: counts.rejected, dot: 'bg-danger' },
  ];

  const showInitialLoading = loading && terms.length === 0;
  const showInitialError = Boolean(error) && terms.length === 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Summary + toolbar */}
      <div className="shrink-0 border-b border-line bg-panel/40 px-3.5 pb-3 pt-3 lg:px-4">
        <div
          role="group"
          aria-label={t('literature.projectTerms.summaryAria')}
          className={cn('grid gap-1.5', compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-4')}
        >
          {summaryCards.map((card) => {
            const active = filter === card.key;
            return (
              <button
                key={card.key}
                type="button"
                data-testid={`project-term-filter-${card.key}`}
                aria-pressed={active}
                onClick={() => setFilter(card.key)}
                className={cn(
                  'flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-left transition-colors',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                  active
                    ? 'border-accent-line bg-accent-soft'
                    : 'border-line bg-surface/60 hover:border-line-strong hover:bg-surface-2/70',
                )}
              >
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 text-[10.5px] font-medium text-muted">
                    <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', card.dot)} aria-hidden="true" />
                    <span className="truncate">{card.label}</span>
                  </span>
                  <span className="mt-1 block text-[18px] font-semibold leading-none tabular-nums tracking-[-0.02em] text-ink">
                    {card.count}
                  </span>
                </span>
                {active ? <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" /> : null}
              </button>
            );
          })}
        </div>

        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <div className="relative min-w-[170px] flex-1 basis-[190px]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" aria-hidden="true" />
            <input
              data-testid="project-term-search"
              type="text"
              inputMode="search"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('literature.projectTerms.searchPlaceholder')}
              aria-label={t('literature.projectTerms.searchAria')}
              className={SEARCH_INPUT_CLASS}
            />
            {query ? (
              <button
                type="button"
                aria-label={t('literature.projectTerms.clearSearch')}
                title={t('literature.projectTerms.clearSearch')}
                onClick={() => setQuery('')}
                className="absolute right-1.5 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-sm text-faint transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            ) : null}
          </div>

          <Button
            variant="ghost"
            size="sm"
            icon={FilterX}
            data-testid="project-term-clear-filters"
            disabled={!hasFilters}
            onClick={clearFilters}
            className="shrink-0"
          >
            {t('literature.projectTerms.clearFilters')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon={RefreshCw}
            data-testid="project-term-refresh"
            loading={loading && terms.length > 0}
            onClick={() => void onRefresh()}
            className="shrink-0"
          >
            {t('literature.projectTerms.refresh')}
          </Button>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Button
            variant="primary"
            size="sm"
            icon={Sparkles}
            data-testid="term-extract-candidates"
            loading={extracting}
            onClick={() => void handleExtract()}
            title={extractScopeLabel}
          >
            {extracting ? t('literature.projectTerms.extracting') : t('literature.projectTerms.extract')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={ShieldAlert}
            data-testid="term-consistency-check"
            loading={checking}
            onClick={() => void handleCheckConsistency()}
          >
            {checking ? t('literature.projectTerms.consistencyChecking') : t('literature.projectTerms.consistencyCheck')}
          </Button>
          <span className="hidden h-4 w-px bg-line sm:block" aria-hidden="true" />
          <Button
            variant="secondary"
            size="sm"
            icon={Download}
            data-testid="term-export-csv"
            loading={exporting === 'csv'}
            disabled={exporting !== null}
            onClick={() => void handleExport('csv')}
          >
            {t('literature.projectTerms.exportCsv')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={Download}
            data-testid="term-export-json"
            loading={exporting === 'json'}
            disabled={exporting !== null}
            onClick={() => void handleExport('json')}
          >
            {t('literature.projectTerms.exportJson')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={Upload}
            data-testid="term-import-btn"
            loading={importing}
            onClick={() => importInputRef.current?.click()}
          >
            {t('literature.projectTerms.import')}
          </Button>
          <input
            ref={importInputRef}
            data-testid="term-import-file"
            type="file"
            accept=".csv,.json,text/csv,application/json"
            aria-label={t('literature.projectTerms.importAria')}
            tabIndex={-1}
            className="sr-only"
            onChange={(event) => void handleImportFile(event)}
          />
        </div>

        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px] text-muted">
          <span data-testid="project-term-scope">{extractScopeLabel}</span>
          <span className="hidden sm:inline">{t('literature.projectTerms.approvedHint')}</span>
          {mergedCount > 0 ? (
            <span data-testid="project-term-merged-note">
              {t('literature.projectTerms.mergedNote', { count: mergedCount })}
            </span>
          ) : null}
        </div>
      </div>

      {/* Scrollable body */}
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain bg-panel/20 px-3.5 py-2.5 lg:px-4">
        {showInitialLoading ? (
          <div data-testid="project-term-loading" className="flex items-center justify-center gap-2 py-10 text-[12px] text-muted">
            <LoaderCircle className="h-4 w-4 animate-spin-slow text-accent" aria-hidden="true" />
            {t('literature.projectTerms.loading')}
          </div>
        ) : null}

        {showInitialError ? (
          <div
            data-testid="project-term-error"
            className="flex flex-wrap items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-[11.5px] font-medium text-ink">{t('literature.projectTerms.loadErrorTitle')}</p>
              <p className="mt-0.5 break-words text-[11px] leading-relaxed text-muted">
                {t('literature.projectTerms.loadErrorDesc', { message: error ?? '' })}
              </p>
              <p className="mt-0.5 text-[10.5px] leading-relaxed text-faint">{t('literature.projectTerms.unavailable')}</p>
            </div>
            <Button variant="secondary" size="sm" icon={RefreshCw} data-testid="project-term-retry" onClick={() => void onRefresh()}>
              {t('literature.projectTerms.retry')}
            </Button>
          </div>
        ) : null}

        {error && terms.length > 0 ? (
          <div
            data-testid="project-term-stale-warning"
            className="flex items-start gap-2 rounded-md border border-warn/30 bg-warn-soft px-3 py-2 text-[11px] leading-relaxed text-ink-2"
          >
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-warn" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">{t('literature.projectTerms.staleWarning', { message: error })}</span>
            <Button variant="secondary" size="xs" icon={RefreshCw} onClick={() => void onRefresh()}>
              {t('literature.projectTerms.retry')}
            </Button>
          </div>
        ) : null}

        {actionError ? (
          <div
            data-testid="project-term-action-error"
            className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[11.5px] leading-relaxed text-danger"
          >
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">{actionError}</span>
            <button
              type="button"
              aria-label={t('literature.projectTerms.dismiss')}
              onClick={() => setActionError(null)}
              className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-sm hover:bg-danger/10"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {/* Abbreviation / alias conflicts */}
        {effectiveConflicts.length > 0 ? (
          <section
            data-testid="project-term-conflicts"
            aria-label={t('literature.projectTerms.conflictsTitle', { count: effectiveConflicts.length })}
            className="rounded-md border border-danger/25 bg-danger-soft/60 px-3 py-2"
          >
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-danger">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {t('literature.projectTerms.conflictsTitle', { count: effectiveConflicts.length })}
            </div>
            <ul className="mt-1 space-y-0.5">
              {effectiveConflicts.map((conflict, index) => (
                <li
                  key={`${conflict.kind}-${index}`}
                  data-testid={`project-term-conflict-${index}`}
                  className="flex items-start gap-1.5 text-[11px] leading-snug text-ink-2"
                >
                  <span className="mt-[5px] h-1 w-1 shrink-0 rounded-full bg-danger" aria-hidden="true" />
                  <span className="min-w-0 break-words">{describeConflict(conflict)}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {/* Extraction outcome / errors */}
        {extractError ? (
          <div
            data-testid="project-term-extract-error"
            className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[11.5px] leading-relaxed text-danger"
          >
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">{extractError}</span>
          </div>
        ) : null}
        {extractOutcome ? (
          <div
            data-testid="project-term-extract-status"
            className={cn(
              'flex flex-wrap items-start gap-2 rounded-md border px-3 py-2 text-[11.5px] leading-relaxed',
              extractOutcome.kind === 'done' ? 'border-ok/25 bg-ok-soft text-ink-2' : 'border-warn/30 bg-warn-soft text-ink-2',
            )}
          >
            {extractOutcome.kind === 'done' ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" aria-hidden="true" />
            ) : (
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
            )}
            <div className="min-w-0 flex-1">
              <p className="break-words">{extractOutcome.text}</p>
              {extractOutcome.warnings.length > 0 ? (
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[10.5px] text-muted">
                  {extractOutcome.warnings.slice(0, 6).map((warning, index) => (
                    <li key={index} className="break-words">
                      {warning}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            {extractOutcome.kind === 'empty' && documents.length === 0 ? (
              <Button variant="secondary" size="xs" icon={Languages} onClick={onGoLibrary}>
                {t('literature.projectTerms.goLibrary')}
              </Button>
            ) : null}
            <button
              type="button"
              aria-label={t('literature.projectTerms.dismiss')}
              onClick={() => setExtractOutcome(null)}
              className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-surface-2 hover:text-ink"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {/* Consistency report */}
        {consistencyError ? (
          <div
            data-testid="term-consistency-error"
            className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[11.5px] leading-relaxed text-danger"
          >
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">{consistencyError}</span>
          </div>
        ) : null}
        {report ? (
          <section
            data-testid="term-consistency-report"
            aria-label={t('literature.projectTerms.consistencyTitle')}
            className="rounded-md border border-line bg-panel px-3 py-2"
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Badge variant={report.issues.length === 0 ? 'ok' : 'warn'} size="xs" dot>
                {report.issues.length === 0
                  ? t('literature.projectTerms.consistencyOkBadge')
                  : t('literature.projectTerms.consistencyIssuesBadge', { count: report.issues.length })}
              </Badge>
              <span className="text-[11.5px] font-semibold text-ink">{t('literature.projectTerms.consistencyTitle')}</span>
              <span className="text-[10.5px] text-muted">
                {t('literature.projectTerms.consistencySummary', {
                  files: report.checkedFiles.length,
                  issues: report.issues.length,
                })}
              </span>
              <button
                type="button"
                data-testid="term-consistency-close"
                aria-label={t('literature.projectTerms.dismiss')}
                title={t('literature.projectTerms.dismiss')}
                onClick={() => setReport(null)}
                className="ml-auto inline-flex h-5 w-5 items-center justify-center rounded-sm text-faint transition-colors hover:bg-surface-2 hover:text-ink"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
            {report.checkedFiles.length > 0 ? (
              <p className="mt-1 truncate text-[10.5px] text-faint" title={report.checkedFiles.join(', ')}>
                {t('literature.projectTerms.consistencyFiles', { files: report.checkedFiles.join(', ') })}
              </p>
            ) : (
              <p className="mt-1 text-[10.5px] text-faint">{t('literature.projectTerms.consistencyNoFiles')}</p>
            )}
            {report.issues.length === 0 ? (
              <p data-testid="term-consistency-ok" className="mt-1.5 flex items-center gap-1.5 text-[11.5px] text-ok">
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                {t('literature.projectTerms.consistencyOk')}
              </p>
            ) : (
              <ul data-testid="term-consistency-issues" className="mt-1.5 max-h-[190px] space-y-1 overflow-y-auto pr-1">
                {report.issues.map((issue, index) => (
                  <li
                    key={index}
                    data-testid={`term-consistency-issue-${index}`}
                    className="rounded-sm border border-line-soft bg-surface/60 px-2 py-1.5"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant={issue.severity === 'error' ? 'danger' : issue.severity === 'warn' ? 'warn' : 'info'}
                        size="xs"
                      >
                        {t(`literature.projectTerms.severity.${issue.severity}`)}
                      </Badge>
                      <span className="text-[10.5px] font-medium text-muted">
                        {t(`literature.projectTerms.consistencyIssueKind.${issue.kind}`)}
                      </span>
                      {issue.file ? (
                        <span className="mono text-[10px] text-accent">
                          {issue.line
                            ? t('literature.projectTerms.issueLocation', { file: issue.file, line: issue.line })
                            : t('literature.projectTerms.issueLocationNoLine', { file: issue.file })}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 break-words text-[11.5px] leading-snug text-ink-2">{issue.message}</p>
                    {issue.suggestion ? (
                      <p className="mt-0.5 break-words text-[11px] leading-snug text-muted">
                        {t('literature.projectTerms.consistencySuggestion', { suggestion: issue.suggestion })}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : null}

        {/* Import result / errors */}
        {importError ? (
          <div
            data-testid="project-term-import-error"
            className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[11.5px] leading-relaxed text-danger"
          >
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">{importError}</span>
          </div>
        ) : null}
        {importResult ? (
          <div
            data-testid="project-term-import-result"
            className={cn(
              'rounded-md border px-3 py-2 text-[11.5px] leading-relaxed',
              importResult.errors.length > 0 ? 'border-warn/30 bg-warn-soft' : 'border-ok/25 bg-ok-soft',
            )}
          >
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className="font-medium text-ink">
                  {t('literature.projectTerms.importDone', {
                    imported: importResult.imported,
                    updated: importResult.updated,
                    skipped: importResult.skipped,
                  })}
                </p>
                {importResult.errors.length > 0 ? (
                  <div data-testid="project-term-import-errors" className="mt-1">
                    <p className="text-[11px] font-medium text-warn">
                      {t('literature.projectTerms.importErrors', { count: importResult.errors.length })}
                    </p>
                    <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-[10.5px] text-ink-2">
                      {importResult.errors.slice(0, 12).map((item, index) => (
                        <li key={index} className="break-words">
                          {item}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                aria-label={t('literature.projectTerms.dismiss')}
                onClick={() => setImportResult(null)}
                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-surface-2 hover:text-ink"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          </div>
        ) : null}
        {exportError ? (
          <div
            data-testid="project-term-export-error"
            className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[11.5px] leading-relaxed text-danger"
          >
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">{exportError}</span>
          </div>
        ) : null}

        {/* Result meta */}
        {!showInitialLoading && !showInitialError ? (
          <div className="flex items-center justify-between gap-3">
            <span data-testid="project-term-result-count" aria-live="polite" className="text-[11px] tabular-nums text-muted">
              {t('literature.projectTerms.resultCount', { shown: filtered.length, total: activeTerms.length })}
            </span>
            <span className="hidden text-[10.5px] text-faint sm:inline">{t('literature.projectTerms.conflictsHint')}</span>
          </div>
        ) : null}

        {/* Rows / empty states */}
        {!showInitialLoading && !showInitialError && activeTerms.length === 0 ? (
          <div data-testid="project-term-empty" className="flex items-center justify-center py-6">
            <EmptyState
              icon={Languages}
              title={t('literature.projectTerms.emptyTitle')}
              description={t('literature.projectTerms.emptyDesc')}
              className="w-full max-w-md border-solid bg-panel"
              action={
                <>
                  <Button variant="primary" size="sm" icon={Sparkles} loading={extracting} onClick={() => void handleExtract()}>
                    {t('literature.projectTerms.extract')}
                  </Button>
                  <Button variant="secondary" size="sm" icon={Upload} onClick={() => importInputRef.current?.click()}>
                    {t('literature.projectTerms.import')}
                  </Button>
                </>
              }
            />
          </div>
        ) : null}

        {!showInitialLoading && !showInitialError && activeTerms.length > 0 && filtered.length === 0 ? (
          <div data-testid="project-term-empty-filtered" className="flex items-center justify-center py-6">
            <EmptyState
              icon={Search}
              title={t('literature.projectTerms.emptyFilteredTitle')}
              description={t('literature.projectTerms.emptyFilteredDesc')}
              className="w-full max-w-md border-solid bg-panel"
              action={
                <Button variant="secondary" size="sm" icon={RotateCcw} onClick={clearFilters}>
                  {t('literature.projectTerms.clearFilters')}
                </Button>
              }
            />
          </div>
        ) : null}

        {!showInitialLoading && !showInitialError && filtered.length > 0 ? (
          <div
            data-testid="project-term-table"
            role="table"
            aria-label={t('literature.projectTerms.tableAria')}
            className="space-y-1.5"
          >
            {filtered.map((term) => {
              const isEditing = editingId === term.termId && editDraft !== null;
              const isMerging = mergingId === term.termId;
              const isBusy = busy?.termId === term.termId;
              const isSaving = savingId === term.termId;
              const confidence = formatConfidencePercent(term.confidence);
              const isAiSuggestion = Boolean(term.chinese) && (term.origin === 'ai' || term.origin === 'literature');
              const hasRowConflict = Boolean(
                (term.conflict?.abbreviation && term.conflict.abbreviation.length > 0) ||
                  (term.conflict?.terms && term.conflict.terms.length > 1),
              );
              const mergeTargets = mergeTargetsFor(term);
              return (
                <div
                  key={term.termId}
                  data-testid={`project-term-row-${term.termId}`}
                  data-status={term.reviewStatus}
                  data-origin={term.origin}
                  role="row"
                  className={cn(
                    'rounded-md border bg-panel px-3 py-2.5 transition-colors',
                    isEditing || isMerging ? 'border-accent-line' : 'border-line hover:border-line-strong',
                    term.reviewStatus === 'approved' && 'border-l-2 border-l-ok',
                    term.reviewStatus === 'rejected' && 'opacity-75',
                  )}
                >
                  <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                    <div className="min-w-0 flex-1 basis-[300px]">
                      {/* English + badges */}
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                        <span
                          data-testid={`project-term-english-${term.termId}`}
                          className="break-words text-[13px] font-semibold leading-snug tracking-[-0.005em] text-ink"
                        >
                          {term.english}
                        </span>
                        {term.abbreviation ? (
                          <span className="mono inline-flex h-[19px] items-center rounded-sm border border-line bg-surface-2 px-1.5 text-[10.5px] leading-none text-ink-2">
                            {term.abbreviation}
                          </span>
                        ) : null}
                        <Badge variant={originVariant(term.origin)} size="xs">
                          {t(`literature.projectTerms.origin.${term.origin}`)}
                        </Badge>
                        <Badge variant={reviewVariant(term.reviewStatus)} size="xs" dot>
                          {term.reviewStatus === 'approved'
                            ? t('literature.projectTerms.userConfirmed')
                            : t(`literature.projectTerms.status.${term.reviewStatus}`)}
                        </Badge>
                        {hasRowConflict ? (
                          <Badge variant="danger" size="xs" data-testid={`project-term-conflict-badge-${term.termId}`}>
                            <ShieldAlert className="h-2.5 w-2.5" aria-hidden="true" />
                            {t('literature.projectTerms.rowAbbrConflict')}
                          </Badge>
                        ) : null}
                        {confidence ? (
                          <span className="text-[10px] tabular-nums text-faint">
                            {t('literature.projectTerms.confidenceShort', { percent: confidence })}
                          </span>
                        ) : null}
                      </div>

                      {/* Chinese / preferred / aliases / definition */}
                      {!isEditing ? (
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-2">
                          <span className="inline-flex flex-wrap items-center gap-1">
                            <span className="text-faint">{t('literature.projectTerms.chineseLabel')}：</span>
                            {term.chinese ? (
                              <span data-testid={`project-term-chinese-view-${term.termId}`} className="text-ink">
                                {term.chinese}
                              </span>
                            ) : (
                              <span className="text-faint">{t('literature.projectTerms.chineseEmpty')}</span>
                            )}
                            {isAiSuggestion ? (
                              <Badge variant="violet" size="xs" data-testid={`project-term-ai-badge-${term.termId}`}>
                                <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                                {t('literature.projectTerms.aiSuggestion')}
                              </Badge>
                            ) : null}
                          </span>
                          {term.preferredTranslation ? (
                            <span className="inline-flex flex-wrap items-center gap-1">
                              <span className="text-faint">{t('literature.projectTerms.preferredLabel')}：</span>
                              <span data-testid={`project-term-preferred-view-${term.termId}`} className="font-medium text-ink">
                                {term.preferredTranslation}
                              </span>
                              <Badge variant="accent" size="xs">
                                {t('literature.projectTerms.preferredBadge')}
                              </Badge>
                            </span>
                          ) : null}
                          {term.aliases.length > 0 ? (
                            <span className="inline-flex min-w-0 flex-wrap items-center gap-1">
                              <span className="text-faint">{t('literature.projectTerms.aliasesLabel')}：</span>
                              <span className="break-words">{term.aliases.join(t('literature.projectTerms.listSeparator'))}</span>
                            </span>
                          ) : null}
                        </div>
                      ) : null}

                      {!isEditing && term.definition ? (
                        <p className="mt-1 line-clamp-2 break-words text-[11px] leading-relaxed text-muted" title={term.definition}>
                          {t('literature.projectTerms.definitionLabel')}：{term.definition}
                        </p>
                      ) : null}

                      {/* Source references */}
                      {!isEditing && term.sourceReferences.length > 0 ? (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1">
                          <span className="eyebrow mr-0.5 inline-flex items-center gap-1">
                            <Quote className="h-3 w-3" aria-hidden="true" />
                            {t('literature.projectTerms.sourcesLabel')}
                          </span>
                          {term.sourceReferences.map((source, index) => (
                            <button
                              key={index}
                              type="button"
                              data-testid={`project-term-source-${term.termId}-${index}`}
                              data-page={source.page}
                              data-literature-id={source.literatureId ?? ''}
                              title={source.quote}
                              aria-label={
                                source.literatureId
                                  ? t('literature.projectTerms.sourceOpenAria', {
                                      title: source.literatureTitle ?? t('literature.projectTerms.sourceNoLit'),
                                      page: source.page ?? 1,
                                    })
                                  : t('literature.projectTerms.sourceNoLit')
                              }
                              onClick={() => handleSourceClick(source)}
                              className={cn(
                                'inline-flex max-w-full items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] leading-none transition-colors',
                                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
                                source.literatureId
                                  ? 'border-line bg-surface-2 text-ink-2 hover:border-accent-line hover:text-accent'
                                  : 'border-dashed border-line bg-transparent text-muted',
                              )}
                            >
                              <span className="max-w-[150px] truncate font-medium">
                                {source.literatureTitle || t('literature.projectTerms.sourceNoLit')}
                              </span>
                              {source.page ? (
                                <span className="mono shrink-0 text-accent">
                                  {t('literature.projectTerms.sourcePage', { page: source.page })}
                                </span>
                              ) : null}
                              {source.quote ? (
                                <span className="hidden max-w-[180px] truncate text-muted sm:inline">
                                  “{truncateText(source.quote, 56)}”
                                </span>
                              ) : null}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>

                    {/* Row actions */}
                    {!isEditing ? (
                      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                        <Button
                          variant={term.reviewStatus === 'approved' ? 'subtle' : 'secondary'}
                          size="xs"
                          icon={Check}
                          data-testid={`project-term-approve-${term.termId}`}
                          aria-label={t('literature.projectTerms.approveAria', { term: term.english })}
                          disabled={isBusy || term.reviewStatus === 'approved'}
                          loading={busy?.termId === term.termId && busy.action === 'approve'}
                          onClick={() => void handleApprove(term)}
                        >
                          {t('literature.projectTerms.approve')}
                        </Button>
                        <Button
                          variant={term.reviewStatus === 'rejected' ? 'danger' : 'ghost'}
                          size="xs"
                          icon={XCircle}
                          data-testid={`project-term-reject-${term.termId}`}
                          aria-label={t('literature.projectTerms.rejectAria', { term: term.english })}
                          disabled={isBusy || term.reviewStatus === 'rejected'}
                          loading={busy?.termId === term.termId && busy.action === 'reject'}
                          onClick={() => void handleReject(term)}
                        >
                          {t('literature.projectTerms.reject')}
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          icon={Pencil}
                          data-testid={`project-term-edit-${term.termId}`}
                          aria-label={t('literature.projectTerms.editAria', { term: term.english })}
                          disabled={isBusy}
                          onClick={() => startEdit(term)}
                        >
                          {t('literature.projectTerms.edit')}
                        </Button>
                        <Button
                          variant={isMerging ? 'subtle' : 'ghost'}
                          size="xs"
                          icon={GitMerge}
                          data-testid={`project-term-merge-${term.termId}`}
                          aria-label={t('literature.projectTerms.mergeAria', { term: term.english })}
                          disabled={isBusy}
                          onClick={() => (isMerging ? cancelMerge() : startMerge(term))}
                        >
                          {t('literature.projectTerms.merge')}
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  {/* Inline edit form */}
                  {isEditing && editDraft ? (
                    <form
                      data-testid={`project-term-edit-form-${term.termId}`}
                      onSubmit={(event) => void handleSaveEdit(term, event)}
                      className="mt-2.5 space-y-2 rounded-md border border-accent-line/60 bg-surface/60 p-2.5"
                    >
                      <div className="grid gap-2 sm:grid-cols-2">
                        <div>
                          <label htmlFor={`pt-chinese-${term.termId}`} className="mb-1 block text-[10.5px] font-medium text-ink-2">
                            {t('literature.projectTerms.editChinese')}
                          </label>
                          <input
                            id={`pt-chinese-${term.termId}`}
                            data-testid={`project-term-chinese-${term.termId}`}
                            type="text"
                            autoComplete="off"
                            value={editDraft.chinese}
                            onChange={(event) => setEditDraft((prev) => (prev ? { ...prev, chinese: event.target.value } : prev))}
                            placeholder={t('literature.projectTerms.editChinesePlaceholder')}
                            className={fieldInput}
                          />
                        </div>
                        <div>
                          <label htmlFor={`pt-preferred-${term.termId}`} className="mb-1 block text-[10.5px] font-medium text-ink-2">
                            {t('literature.projectTerms.editPreferred')}
                          </label>
                          <input
                            id={`pt-preferred-${term.termId}`}
                            data-testid={`project-term-preferred-${term.termId}`}
                            type="text"
                            autoComplete="off"
                            value={editDraft.preferredTranslation}
                            onChange={(event) => setEditDraft((prev) => (prev ? { ...prev, preferredTranslation: event.target.value } : prev))}
                            placeholder={t('literature.projectTerms.editPreferredPlaceholder')}
                            className={fieldInput}
                          />
                        </div>
                        <div>
                          <label htmlFor={`pt-abbr-${term.termId}`} className="mb-1 block text-[10.5px] font-medium text-ink-2">
                            {t('literature.projectTerms.editAbbr')}
                          </label>
                          <input
                            id={`pt-abbr-${term.termId}`}
                            data-testid={`project-term-abbr-${term.termId}`}
                            type="text"
                            autoComplete="off"
                            value={editDraft.abbreviation}
                            onChange={(event) => setEditDraft((prev) => (prev ? { ...prev, abbreviation: event.target.value } : prev))}
                            placeholder={t('literature.projectTerms.editAbbrPlaceholder')}
                            className={fieldInput}
                          />
                        </div>
                        <div>
                          <label htmlFor={`pt-aliases-${term.termId}`} className="mb-1 block text-[10.5px] font-medium text-ink-2">
                            {t('literature.projectTerms.editAliases')}
                          </label>
                          <input
                            id={`pt-aliases-${term.termId}`}
                            data-testid={`project-term-aliases-${term.termId}`}
                            type="text"
                            autoComplete="off"
                            value={editDraft.aliases}
                            onChange={(event) => setEditDraft((prev) => (prev ? { ...prev, aliases: event.target.value } : prev))}
                            placeholder={t('literature.projectTerms.editAliasesPlaceholder')}
                            className={fieldInput}
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label htmlFor={`pt-def-${term.termId}`} className="mb-1 block text-[10.5px] font-medium text-ink-2">
                            {t('literature.projectTerms.editDefinition')}
                          </label>
                          <textarea
                            id={`pt-def-${term.termId}`}
                            data-testid={`project-term-definition-${term.termId}`}
                            rows={2}
                            value={editDraft.definition}
                            onChange={(event) => setEditDraft((prev) => (prev ? { ...prev, definition: event.target.value } : prev))}
                            placeholder={t('literature.projectTerms.editDefinitionPlaceholder')}
                            className={fieldTextarea}
                          />
                        </div>
                      </div>
                      <p className="text-[10.5px] leading-relaxed text-faint">{t('literature.projectTerms.editHint')}</p>
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <Button variant="ghost" size="sm" data-testid={`project-term-cancel-${term.termId}`} onClick={cancelEdit}>
                          {t('literature.projectTerms.cancel')}
                        </Button>
                        <Button
                          type="submit"
                          variant="primary"
                          size="sm"
                          icon={Check}
                          data-testid={`project-term-save-${term.termId}`}
                          loading={isSaving}
                          disabled={isSaving}
                        >
                          {isSaving ? t('literature.projectTerms.saving') : t('literature.projectTerms.save')}
                        </Button>
                      </div>
                    </form>
                  ) : null}

                  {/* Inline merge chooser */}
                  {isMerging ? (
                    <div
                      data-testid={`project-term-merge-panel-${term.termId}`}
                      className="mt-2.5 rounded-md border border-accent-line/60 bg-surface/60 p-2.5"
                    >
                      <p className="text-[11.5px] font-medium text-ink">
                        {t('literature.projectTerms.mergeTitle', { term: term.english })}
                      </p>
                      {mergeTargets.length === 0 ? (
                        <p className="mt-1 text-[11px] text-muted">{t('literature.projectTerms.mergeNoTargets')}</p>
                      ) : (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <select
                            data-testid={`project-term-merge-target-${term.termId}`}
                            value={mergeTargetId}
                            onChange={(event) => setMergeTargetId(event.target.value)}
                            aria-label={t('literature.projectTerms.mergeTargetAria')}
                            className="select-base min-w-[180px] flex-1"
                          >
                            <option value="">{t('literature.projectTerms.mergeTargetPlaceholder')}</option>
                            {mergeTargets.map((target) => (
                              <option key={target.termId} value={target.termId}>
                                {target.english}
                                {target.chinese ? ` · ${target.chinese}` : ''}
                                {target.abbreviation ? ` (${target.abbreviation})` : ''}
                              </option>
                            ))}
                          </select>
                          <Button
                            variant="ghost"
                            size="sm"
                            data-testid={`project-term-merge-cancel-${term.termId}`}
                            onClick={cancelMerge}
                          >
                            {t('literature.projectTerms.mergeCancel')}
                          </Button>
                          <Button
                            variant="primary"
                            size="sm"
                            icon={GitMerge}
                            data-testid={`project-term-merge-confirm-${term.termId}`}
                            disabled={!mergeTargetId || isBusy}
                            loading={busy?.termId === term.termId && busy.action === 'merge'}
                            onClick={() => void handleMerge(term)}
                          >
                            {t('literature.projectTerms.mergeConfirm')}
                          </Button>
                        </div>
                      )}
                      {mergeTargets.length === 0 ? (
                        <div className="mt-1.5">
                          <Button variant="ghost" size="sm" data-testid={`project-term-merge-cancel-${term.termId}`} onClick={cancelMerge}>
                            {t('literature.projectTerms.mergeCancel')}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}

const fieldInput =
  'h-8 w-full rounded-md border border-line-strong bg-surface px-2.5 text-[12.5px] text-ink placeholder:text-faint transition-colors hover:border-muted focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent-soft';
const fieldTextarea =
  'w-full resize-y rounded-md border border-line-strong bg-surface px-2.5 py-2 text-[12.5px] leading-relaxed text-ink placeholder:text-faint transition-colors hover:border-muted focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent-soft';

function originVariant(origin: TermRecord['origin']): 'violet' | 'teal' | 'accent' | 'neutral' {
  switch (origin) {
    case 'ai':
      return 'violet';
    case 'literature':
      return 'teal';
    case 'user':
      return 'accent';
    default:
      return 'neutral';
  }
}

function reviewVariant(status: TermReviewStatus): 'ok' | 'warn' | 'danger' | 'neutral' {
  switch (status) {
    case 'approved':
      return 'ok';
    case 'pending':
      return 'warn';
    case 'rejected':
      return 'danger';
    default:
      return 'neutral';
  }
}

export default ProjectTerminologyPanel;
