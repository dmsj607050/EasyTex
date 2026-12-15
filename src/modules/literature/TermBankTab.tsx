import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  FilterX,
  Languages,
  Link2,
  Plus,
  RotateCcw,
  Search,
  SearchX,
  Trash2,
  X,
} from 'lucide-react';
import { Badge, Button, EmptyState, Modal } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { uid } from '@/lib/format';
import { createTerm, listTerms, updateTerm as updateProjectTerm } from '@/services/aiClient';
import { LocalServiceError } from '@/services/localServiceClient';
import { useProjectStore } from '@/store/useProjectStore';
import { toastSuccess } from '@/store/useToastStore';
import type { Reference, Term, TermStatus } from '@/types';
import { TermModal } from './TermModal';
import { TermRow } from './TermRow';
import type { TermFormValues, TermStatusFilter } from './types';
import {
  TERM_STATUSES,
  filterTerms,
  formatRefSourceLabel,
  termLabel,
  termStatusVariant,
} from './utils';

interface TermBankTabProps {
  projectId: string;
  terms: Term[];
  references: Reference[];
  compact: boolean;
  /** V0.4: called after a best-effort sync of a legacy term into the server project bank. */
  onProjectBankChanged?: () => void;
}

type TermModalState = { mode: 'add' } | { mode: 'edit'; term: Term } | null;

const SEARCH_INPUT_CLASS =
  'h-8 w-full rounded-md border border-line-strong bg-surface pl-8 pr-8 text-[12px] text-ink placeholder:text-faint transition-colors hover:border-muted focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent-soft';

export function TermBankTab({ projectId, terms, references, compact, onProjectBankChanged }: TermBankTabProps) {
  const { t } = useI18n();
  const addTerm = useProjectStore((s) => s.addTerm);
  const updateTerm = useProjectStore((s) => s.updateTerm);
  const deleteTerm = useProjectStore((s) => s.deleteTerm);

  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<TermStatusFilter>('all');
  const [modal, setModal] = useState<TermModalState>(null);
  const [deleteTarget, setDeleteTarget] = useState<Term | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const highlightTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (highlightTimer.current) window.clearTimeout(highlightTimer.current);
    };
  }, []);

  const flash = useCallback((id: string) => {
    setHighlightId(id);
    if (highlightTimer.current) window.clearTimeout(highlightTimer.current);
    highlightTimer.current = window.setTimeout(() => setHighlightId(null), 2400);
  }, []);

  const refById = useMemo(() => new Map(references.map((ref) => [ref.id, ref])), [references]);

  const counts = useMemo(
    () => ({
      total: terms.length,
      approved: terms.filter((term) => term.status === 'approved').length,
      pending: terms.filter((term) => term.status === 'pending').length,
      needs_review: terms.filter((term) => term.status === 'needs_review').length,
    }),
    [terms],
  );

  const filtered = useMemo(() => filterTerms(terms, query, statusFilter), [terms, query, statusFilter]);
  const hasFilters = query.trim() !== '' || statusFilter !== 'all';
  const linkedDeleteRef = deleteTarget?.sourceRefId ? refById.get(deleteTarget.sourceRefId) : undefined;

  const clearFilters = () => {
    setQuery('');
    setStatusFilter('all');
  };

  const handleStatusChange = (term: Term, next: TermStatus) => {
    if (term.status === next) return;
    updateTerm(term.id, { status: next });
    toastSuccess(
      t('literature.toast.termStatusUpdated'),
      t('literature.toast.termStatusUpdatedDesc', {
        term: termLabel(term),
        status: t(`literature.terms.status.${next}`),
      }),
    );
  };

  const handleModalSubmit = (values: TermFormValues) => {
    const now = new Date().toISOString();
    const linked = values.sourceRefId ? refById.get(values.sourceRefId) : undefined;
    const sourcePaper = values.sourcePaper || (linked ? formatRefSourceLabel(linked, t('literature.common.anon')) : '');
    const shared = {
      zh: values.zh,
      en: values.en,
      abbr: values.abbr || undefined,
      sourcePaper,
      sourceRefId: values.sourceRefId || undefined,
      note: values.note || undefined,
      status: values.status,
    };

    if (modal?.mode === 'edit') {
      const target = modal.term;
      updateTerm(target.id, { ...shared, updatedAt: now });
      flash(target.id);
      toastSuccess(
        t('literature.toast.termUpdated'),
        t('literature.toast.termUpdatedDesc', { term: termLabel(values) }),
      );
    } else {
      const term: Term = { id: uid('term'), projectId, ...shared, updatedAt: now };
      addTerm(term);
      setQuery('');
      setStatusFilter('all');
      flash(term.id);
      toastSuccess(t('literature.toast.termAdded'), t('literature.toast.termAddedDesc', { term: termLabel(term) }));
      /* V0.4: best-effort sync into the persisted project terminology bank (dedupe by English). */
      void syncLegacyTermToProjectBank(term);
    }
    setModal(null);
  };

  const syncLegacyTermToProjectBank = useCallback(
    async (term: Term) => {
      const english = term.en.trim();
      if (!english) return;
      const chinese = term.zh.trim();
      const abbreviation = term.abbr && term.abbr !== '—' ? term.abbr.trim() : '';
      const notes = [term.note?.trim(), term.sourcePaper?.trim()].filter(Boolean).join(' · ');
      const patch = {
        ...(chinese ? { chinese } : {}),
        ...(abbreviation ? { abbreviation } : {}),
        ...(notes ? { notes } : {}),
        origin: 'user' as const,
        reviewStatus: 'approved' as const,
      };
      /* Dedupe by normalized English before creating, so re-adding a term updates the existing
       * project term instead of triggering a 409 duplicate response (which logs a console error). */
      const englishKey = (value: string) =>
        value
          .toLowerCase()
          .replace(/[\u2010-\u2015\u2212]/g, '-')
          .replace(/[^a-z0-9\u3400-\u9fff]+/g, ' ')
          .trim();
      const targetKey = englishKey(english);
      try {
        const listed = await listTerms(projectId);
        const existing = (Array.isArray(listed?.terms) ? listed.terms : []).find(
          (item) => item.reviewStatus !== 'merged' && item.reviewStatus !== 'rejected' && englishKey(item.english) === targetKey,
        );
        if (existing) {
          await updateProjectTerm(projectId, existing.termId, patch);
        } else {
          await createTerm(projectId, { english, ...patch });
        }
        onProjectBankChanged?.();
      } catch (error) {
        // Fallback for a race: duplicate English → update the existing project term instead of creating a second one.
        if (error instanceof LocalServiceError && error.code === 'duplicate-term') {
          const existingId = (error.details as { existingTermId?: string } | undefined)?.existingTermId;
          if (existingId) {
            try {
              await updateProjectTerm(projectId, existingId, patch);
              onProjectBankChanged?.();
            } catch {
              /* best-effort: keep the local demo term working even when the service is unavailable */
            }
          }
        }
        /* best-effort: service unavailable or validation failure never breaks the demo term bank */
      }
    },
    [projectId, onProjectBankChanged],
  );

  const handleDeleteConfirm = () => {
    if (!deleteTarget) return;
    deleteTerm(deleteTarget.id);
    toastSuccess(
      t('literature.toast.termDeleted'),
      t('literature.toast.termDeletedDesc', { term: termLabel(deleteTarget) }),
    );
    setDeleteTarget(null);
  };

  const summaryCards: Array<{ key: TermStatusFilter; label: string; count: number; dot: string }> = [
    { key: 'all', label: t('literature.terms.total'), count: counts.total, dot: 'bg-accent' },
    { key: 'approved', label: t('literature.terms.approved'), count: counts.approved, dot: 'bg-ok' },
    { key: 'pending', label: t('literature.terms.pending'), count: counts.pending, dot: 'bg-warn' },
    { key: 'needs_review', label: t('literature.terms.needsReview'), count: counts.needs_review, dot: 'bg-danger' },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Summary strip (also acts as status filter chips) + toolbar */}
      <div className="shrink-0 border-b border-line bg-panel/40 px-3.5 pb-3 pt-3 lg:px-4">
        <div
          role="group"
          aria-label={t('literature.terms.summaryAria')}
          title={t('literature.terms.summaryHint')}
          data-testid="term-summary"
          className={cn('grid gap-1.5', compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-4')}
        >
          {summaryCards.map((card) => {
            const active = statusFilter === card.key;
            return (
              <button
                key={card.key}
                type="button"
                data-testid={`term-chip-${card.key}`}
                aria-pressed={active}
                onClick={() => setStatusFilter(card.key)}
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

        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1 basis-[190px]">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint"
              aria-hidden="true"
            />
            <input
              data-testid="term-search"
              type="text"
              inputMode="search"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('literature.terms.searchPlaceholder')}
              aria-label={t('literature.terms.searchAria')}
              className={SEARCH_INPUT_CLASS}
            />
            {query ? (
              <button
                type="button"
                aria-label={t('literature.terms.clearSearch')}
                title={t('literature.terms.clearSearch')}
                onClick={() => setQuery('')}
                className="absolute right-1.5 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-sm text-faint transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            ) : null}
          </div>

          <select
            data-testid="term-status-filter"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as TermStatusFilter)}
            aria-label={t('literature.terms.statusFilterAria')}
            title={t('literature.terms.statusFilterAria')}
            className="select-base shrink-0"
          >
            <option value="all">{t('literature.terms.statusAll')}</option>
            {TERM_STATUSES.map((status) => (
              <option key={status} value={status}>
                {t(`literature.terms.status.${status}`)}
              </option>
            ))}
          </select>

          <Button
            variant="ghost"
            size="sm"
            icon={FilterX}
            data-testid="term-clear-filters"
            disabled={!hasFilters}
            onClick={clearFilters}
            className="shrink-0"
          >
            {t('literature.terms.clearFilters')}
          </Button>

          <Button
            variant="primary"
            size="sm"
            icon={Plus}
            data-testid="term-add"
            onClick={() => setModal({ mode: 'add' })}
            className="shrink-0"
          >
            {t('literature.terms.add')}
          </Button>
        </div>
      </div>

      {/* Result meta */}
      <div className="flex shrink-0 items-center justify-between gap-3 px-3.5 pb-1.5 pt-2 lg:px-4">
        <span
          data-testid="term-result-count"
          aria-live="polite"
          className="shrink-0 text-[11px] tabular-nums text-muted"
        >
          {t('literature.terms.resultCount', { shown: filtered.length, total: terms.length })}
        </span>
        <span className="hidden truncate text-[10.5px] text-faint sm:inline">{t('literature.terms.localNote')}</span>
      </div>

      {/* Table or empty state */}
      {filtered.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-5 lg:p-8">
          {terms.length === 0 ? (
            <EmptyState
              icon={Languages}
              title={t('literature.terms.emptyTitle')}
              description={t('literature.terms.emptyDesc')}
              className="w-full max-w-md border-solid bg-panel"
              action={
                <Button variant="primary" size="sm" icon={Plus} data-testid="term-add-empty" onClick={() => setModal({ mode: 'add' })}>
                  {t('literature.terms.add')}
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={SearchX}
              title={t('literature.terms.emptyFilteredTitle')}
              description={t('literature.terms.emptyFilteredDesc')}
              className="w-full max-w-md border-solid bg-panel"
              action={
                <Button variant="secondary" size="sm" icon={RotateCcw} onClick={clearFilters}>
                  {t('literature.terms.clearFilters')}
                </Button>
              }
            />
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto overscroll-contain bg-panel/20">
          <table
            data-testid="term-table"
            aria-label={t('literature.terms.tableAria')}
            className="w-full min-w-[640px] table-fixed border-collapse text-left"
          >
            <thead className="sticky top-0 z-10 bg-panel">
              <tr>
                <th scope="col" className="w-[26%] border-b border-line px-3.5 py-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-faint lg:px-4">
                  {t('literature.terms.col.term')}
                </th>
                <th scope="col" className="w-[68px] border-b border-line px-2 py-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-faint">
                  {t('literature.terms.col.abbr')}
                </th>
                <th scope="col" className="w-[16%] border-b border-line px-2 py-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-faint">
                  {t('literature.terms.col.source')}
                </th>
                <th scope="col" className="border-b border-line px-2 py-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-faint">
                  {t('literature.terms.col.note')}
                </th>
                <th scope="col" className="w-[116px] border-b border-line px-2 py-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-faint">
                  {t('literature.terms.col.status')}
                </th>
                <th scope="col" className="w-[84px] border-b border-line px-2 py-2 text-right text-[10px] font-semibold uppercase tracking-[0.08em] text-faint">
                  {t('literature.terms.col.actions')}
                </th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((term) => (
                <TermRow
                  key={term.id}
                  term={term}
                  linkedRef={term.sourceRefId ? refById.get(term.sourceRefId) : undefined}
                  highlighted={highlightId === term.id}
                  onStatusChange={handleStatusChange}
                  onEdit={(target) => setModal({ mode: 'edit', term: target })}
                  onDelete={setDeleteTarget}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Add / edit term modal */}
      <TermModal
        open={modal !== null}
        mode={modal?.mode ?? 'add'}
        term={modal?.mode === 'edit' ? modal.term : null}
        references={references}
        onClose={() => setModal(null)}
        onSubmit={handleModalSubmit}
      />

      {/* Delete confirmation modal */}
      <Modal
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        size="sm"
        icon={<Trash2 className="h-4 w-4" aria-hidden="true" />}
        title={t('literature.terms.deleteModalTitle')}
        description={t('literature.terms.deleteModalDesc')}
        footer={
          <>
            <Button variant="ghost" size="sm" data-testid="term-delete-cancel" onClick={() => setDeleteTarget(null)}>
              {t('literature.terms.deleteCancel')}
            </Button>
            <Button variant="danger" size="sm" icon={Trash2} data-testid="term-delete-confirm" onClick={handleDeleteConfirm}>
              {t('literature.terms.deleteConfirm')}
            </Button>
          </>
        }
      >
        {deleteTarget ? (
          <div data-testid="term-delete-modal" className="space-y-2.5">
            <div className="rounded-md border border-line bg-surface/70 px-3 py-2.5">
              <p className="text-[13px] font-medium text-ink">{deleteTarget.zh || deleteTarget.en}</p>
              {deleteTarget.zh && deleteTarget.en ? (
                <p className="mt-0.5 text-[11.5px] text-muted">{deleteTarget.en}</p>
              ) : null}
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <Badge variant={termStatusVariant[deleteTarget.status]} size="xs" dot>
                  {t(`literature.terms.status.${deleteTarget.status}`)}
                </Badge>
                {deleteTarget.sourcePaper ? (
                  <span className="text-[11px] text-faint">{deleteTarget.sourcePaper}</span>
                ) : null}
              </div>
            </div>
            {linkedDeleteRef ? (
              <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted">
                <Link2 className="mt-0.5 h-3 w-3 shrink-0 text-faint" aria-hidden="true" />
                {t('literature.terms.deleteLinkedNote', { title: linkedDeleteRef.title })}
              </p>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
