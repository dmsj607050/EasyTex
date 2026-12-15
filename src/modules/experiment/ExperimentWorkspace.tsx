import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { CircleCheck, FlaskConical, FolderOpen, Plus, Table2, Upload } from 'lucide-react';
import { Badge, Button, EmptyState, PageHeader } from '@/components/ui';
import { useI18n } from '@/i18n';
import { openTableTab } from '@/lib/navigation';
import { useAppStore } from '@/store/useAppStore';
import { useProjectStore } from '@/store/useProjectStore';
import { toastError, toastInfo, toastSuccess, toastWarning } from '@/store/useToastStore';
import type { Experiment } from '@/types';
import { CompareView } from './CompareView';
import { CsvImportModal } from './CsvImportModal';
import { ExperimentDetail } from './ExperimentDetail';
import { ExperimentList } from './ExperimentList';
import { NewExperimentModal } from './NewExperimentModal';
import { StatsStrip } from './StatsStrip';
import { buildComparisonTable, type CompareMatrix } from './compare';
import type { NotifyFn } from './useExperimentDraft';
import './experiment.css';

type WorkbenchTab = 'experiments' | 'compare';

interface CompareSelectionState {
  projectId: string;
  ids: string[];
  touched: boolean;
}

/**
 * Experiment workbench (实验工作台).
 *
 * Owns: header + demo-data warning + stats strip + Experiments / Compare tabs,
 * selection state, modals, Smart Table conversion and CSV import wiring.
 * All experiment data is simulated demo data stored in the local project store.
 */
export default function ExperimentWorkspace() {
  const { t } = useI18n();
  const activeProjectId = useAppStore((state) => state.activeProjectId);
  const projects = useProjectStore((state) => state.projects);
  const experiments = useProjectStore((state) => state.experiments);
  const addExperiment = useProjectStore((state) => state.addExperiment);
  const updateExperiment = useProjectStore((state) => state.updateExperiment);
  const deleteExperiment = useProjectStore((state) => state.deleteExperiment);
  const addTable = useProjectStore((state) => state.addTable);

  const [selectionByProject, setSelectionByProject] = useState<Record<string, string>>({});
  const [compareState, setCompareState] = useState<CompareSelectionState>(() => ({
    projectId: activeProjectId,
    ids: experiments
      .filter((experiment) => experiment.projectId === activeProjectId && experiment.status === 'completed')
      .map((experiment) => experiment.id),
    touched: false,
  }));
  const [tabState, setTabState] = useState<{ projectId: string; tab: WorkbenchTab }>({
    projectId: activeProjectId,
    tab: 'experiments',
  });
  const [newOpen, setNewOpen] = useState(false);
  const [csvOpen, setCsvOpen] = useState(false);

  const project = useMemo(() => projects.find((item) => item.id === activeProjectId), [projects, activeProjectId]);
  const projectExps = useMemo(
    () => experiments.filter((experiment) => experiment.projectId === activeProjectId),
    [experiments, activeProjectId],
  );
  const completedIds = useMemo(
    () => projectExps.filter((experiment) => experiment.status === 'completed').map((experiment) => experiment.id),
    [projectExps],
  );

  // Selected run: remember per project, fall back to the first run when the
  // stored selection was deleted or when switching to a project for the first time.
  const selectedId = useMemo(() => {
    const stored = selectionByProject[activeProjectId];
    if (stored && projectExps.some((experiment) => experiment.id === stored)) return stored;
    return projectExps[0]?.id ?? null;
  }, [selectionByProject, activeProjectId, projectExps]);
  const selectedExperiment = useMemo(
    () => projectExps.find((experiment) => experiment.id === selectedId) ?? null,
    [projectExps, selectedId],
  );

  // Compare selection: defaults to completed runs of the active project; once the
  // user toggles anything, their choice is kept (and pruned if runs disappear).
  // State is keyed by project, so switching projects always derives defaults.
  const effectiveCompareIds = useMemo(() => {
    if (compareState.projectId !== activeProjectId || !compareState.touched) return completedIds;
    return compareState.ids.filter((id) => projectExps.some((experiment) => experiment.id === id));
  }, [compareState, activeProjectId, completedIds, projectExps]);

  const tab: WorkbenchTab = tabState.projectId === activeProjectId ? tabState.tab : 'experiments';

  // Close transient dialogs when the active project changes.
  const prevProjectRef = useRef(activeProjectId);
  useEffect(() => {
    if (prevProjectRef.current === activeProjectId) return;
    prevProjectRef.current = activeProjectId;
    setNewOpen(false);
    setCsvOpen(false);
  }, [activeProjectId]);

  /* ----------------------------- Callbacks ----------------------------- */

  const notify = useCallback<NotifyFn>(
    (kind, key, vars) => {
      const title = t(key, vars);
      if (kind === 'warning') toastWarning(title);
      else if (kind === 'success') toastSuccess(title);
      else toastInfo(title);
    },
    [t],
  );

  const selectExperiment = useCallback(
    (id: string) => {
      setSelectionByProject((prev) => ({ ...prev, [activeProjectId]: id }));
    },
    [activeProjectId],
  );

  const setTab = useCallback(
    (next: WorkbenchTab) => {
      setTabState({ projectId: activeProjectId, tab: next });
    },
    [activeProjectId],
  );

  const toggleCompare = useCallback(
    (id: string) => {
      setCompareState((prev) => {
        const base =
          prev.projectId === activeProjectId && prev.touched
            ? prev.ids.filter((item) => projectExps.some((experiment) => experiment.id === item))
            : completedIds;
        const next = base.includes(id) ? base.filter((item) => item !== id) : [...base, id];
        return { projectId: activeProjectId, ids: next, touched: true };
      });
    },
    [activeProjectId, completedIds, projectExps],
  );

  const selectAllCompare = useCallback(() => {
    setCompareState({ projectId: activeProjectId, ids: projectExps.map((experiment) => experiment.id), touched: true });
  }, [activeProjectId, projectExps]);

  const selectCompletedCompare = useCallback(() => {
    setCompareState({ projectId: activeProjectId, ids: completedIds, touched: true });
  }, [activeProjectId, completedIds]);

  const clearCompare = useCallback(() => {
    setCompareState({ projectId: activeProjectId, ids: [], touched: true });
  }, [activeProjectId]);

  const openNew = useCallback(() => setNewOpen(true), []);
  const openCsv = useCallback(() => setCsvOpen(true), []);
  const closeNew = useCallback(() => setNewOpen(false), []);
  const closeCsv = useCallback(() => setCsvOpen(false), []);

  const handleDelete = useCallback(
    (experimentId: string, displayName: string) => {
      deleteExperiment(experimentId);
      setSelectionByProject((prev) => {
        if (prev[activeProjectId] !== experimentId) return prev;
        const next = { ...prev };
        delete next[activeProjectId];
        return next;
      });
      setCompareState((prev) =>
        prev.projectId === activeProjectId ? { ...prev, ids: prev.ids.filter((id) => id !== experimentId) } : prev,
      );
      toastSuccess(t('experiment.detail.deleted'), t('experiment.detail.deletedDesc', { name: displayName }));
    },
    [activeProjectId, deleteExperiment, t],
  );

  const handleCreate = useCallback(
    (experiment: Experiment) => {
      addExperiment(experiment);
      setSelectionByProject((prev) => ({ ...prev, [activeProjectId]: experiment.id }));
      setTabState({ projectId: activeProjectId, tab: 'experiments' });
      setNewOpen(false);
      toastSuccess(
        t('experiment.new.created'),
        t('experiment.new.createdDesc', { name: experiment.name, runId: experiment.runId }),
      );
    },
    [activeProjectId, addExperiment, t],
  );

  const handleImport = useCallback(
    (incoming: Experiment[]) => {
      if (incoming.length === 0) return;
      const first = incoming[0];
      // addExperiment prepends; add in reverse so CSV row order is preserved at the top.
      for (let index = incoming.length - 1; index >= 0; index -= 1) addExperiment(incoming[index]);
      setSelectionByProject((prev) => ({ ...prev, [activeProjectId]: first.id }));
      setTabState({ projectId: activeProjectId, tab: 'experiments' });
      setCsvOpen(false);
      toastSuccess(
        t('experiment.csv.imported', { count: incoming.length }),
        t('experiment.csv.importedDesc', { count: incoming.length }),
      );
    },
    [activeProjectId, addExperiment, t],
  );

  const handleConvert = useCallback(
    (matrix: CompareMatrix) => {
      try {
        const existingTables = useProjectStore.getState().tables;
        const table = buildComparisonTable({ projectId: activeProjectId, matrix, existingTables });
        if (!table) {
          toastError(t('experiment.compare.convertFailed'));
          return;
        }
        addTable(table);
        toastSuccess(
          t('experiment.compare.converted'),
          t('experiment.compare.convertedDesc', { label: table.label }),
        );
        openTableTab(activeProjectId, table.id);
      } catch {
        toastError(t('experiment.compare.convertFailed'));
      }
    },
    [activeProjectId, addTable, t],
  );

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next: WorkbenchTab = tab === 'experiments' ? 'compare' : 'experiments';
    setTab(next);
    const targetId = next === 'experiments' ? 'exp-tab-btn-list' : 'exp-tab-btn-compare';
    window.requestAnimationFrame(() => document.getElementById(targetId)?.focus());
  };

  // Dataset placeholder: most frequent dataset in the active project.
  const datasetPlaceholder = useMemo(() => {
    const counts = new Map<string, number>();
    for (const experiment of projectExps) {
      const dataset = experiment.dataset.trim();
      if (dataset) counts.set(dataset, (counts.get(dataset) ?? 0) + 1);
    }
    let best = '';
    let bestCount = 0;
    for (const [dataset, count] of counts) {
      if (count > bestCount) {
        best = dataset;
        bestCount = count;
      }
    }
    return best;
  }, [projectExps]);

  const tabClass = (active: boolean) =>
    [
      'inline-flex h-9 items-center gap-1.5 rounded-t-md border-b-2 px-2.5 text-[12.5px] font-medium transition-colors duration-100',
      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
      active
        ? 'border-accent text-ink'
        : 'border-transparent text-muted hover:bg-surface-2/60 hover:text-ink',
    ].join(' ');
  const tabCountClass = (active: boolean) =>
    [
      'inline-flex h-[17px] min-w-[17px] items-center justify-center rounded-sm border px-1 text-[9.5px] font-semibold tabular-nums',
      active ? 'border-accent-line/60 bg-accent-soft text-accent' : 'border-line bg-surface-2 text-muted',
    ].join(' ');

  const renderEmptyDetail = () => {
    const projectEmpty = projectExps.length === 0;
    return (
      <div data-testid="exp-empty-detail" className="min-w-0 space-y-3">
        <EmptyState
          icon={FlaskConical}
          title={projectEmpty ? t('experiment.empty.projectTitle') : t('experiment.empty.title')}
          description={projectEmpty ? t('experiment.empty.projectDesc') : t('experiment.empty.desc')}
          className="bg-surface/40 px-5 py-8"
          action={
            projectEmpty ? (
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button variant="primary" size="sm" icon={Plus} onClick={openNew} data-testid="exp-empty-detail-add">
                  {t('experiment.empty.ctaLog')}
                </Button>
                <Button variant="outline" size="sm" icon={Upload} onClick={openCsv} data-testid="exp-empty-detail-import">
                  {t('experiment.empty.ctaImport')}
                </Button>
              </div>
            ) : undefined
          }
        />
        {projectEmpty ? (
          <div className="panel-card px-3.5 py-3">
            <div className="eyebrow mb-2">{t('experiment.empty.hintsTitle')}</div>
            <ul className="space-y-2 text-[11.5px] leading-relaxed text-ink-2">
              {[
                t('experiment.empty.hintMetrics'),
                t('experiment.empty.hintCompare'),
                t('experiment.empty.hintTable'),
              ].map((hint) => (
                <li key={hint} className="flex items-start gap-2">
                  <CircleCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" aria-hidden="true" />
                  <span>{hint}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2.5 flex items-start gap-1.5 border-t border-line pt-2 text-[10.5px] leading-relaxed text-warn">
              <span className="demo-dot mt-1" aria-hidden="true" />
              {t('experiment.demoNote')}
            </p>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div
      className="exp-root flex h-full min-h-0 w-full flex-col overflow-y-auto overflow-x-hidden bg-canvas"
      data-testid="experiment-workspace"
    >
      <div className="mx-auto w-full max-w-[860px] px-4 py-4">
        <PageHeader
          eyebrow={t('experiment.eyebrow')}
          icon={FlaskConical}
          title={t('experiment.title')}
          description={t('experiment.subtitle')}
          meta={
            <>
              <Badge variant="outline" size="xs" className="gap-1.5" data-testid="exp-project-badge">
                <FolderOpen className="h-3 w-3" aria-hidden="true" />
                {t('experiment.projectLabel')} · {project?.name ?? '—'}
              </Badge>
              <Badge variant="warn" size="xs" dot data-testid="exp-demo-badge">
                {t('experiment.demoBadge')}
              </Badge>
              <span className="text-[11px] leading-relaxed text-warn" data-testid="exp-demo-note">
                {t('experiment.demoNote')}
              </span>
            </>
          }
          actions={
            <>
              <Button variant="primary" size="sm" icon={Plus} onClick={openNew} data-testid="exp-add">
                {t('experiment.action.log')}
              </Button>
              <Button variant="secondary" size="sm" icon={Upload} onClick={openCsv} data-testid="exp-import-csv">
                {t('experiment.action.import')}
              </Button>
            </>
          }
        />

        <StatsStrip experiments={projectExps} />

        {/* ----------------------------- Tabs ----------------------------- */}
        <div className="mt-3 flex items-end justify-between gap-3 border-b border-line">
          <div role="tablist" aria-label={t('experiment.tabs.label')} className="flex items-center gap-0.5">
            <button
              id="exp-tab-btn-list"
              type="button"
              role="tab"
              aria-selected={tab === 'experiments'}
              aria-controls="exp-panel-list"
              tabIndex={tab === 'experiments' ? 0 : -1}
              className={tabClass(tab === 'experiments')}
              data-testid="exp-tab-list"
              onClick={() => setTab('experiments')}
              onKeyDown={handleTabKeyDown}
            >
              <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
              {t('experiment.tabs.experiments')}
              <span className={tabCountClass(tab === 'experiments')}>{projectExps.length}</span>
            </button>
            <button
              id="exp-tab-btn-compare"
              type="button"
              role="tab"
              aria-selected={tab === 'compare'}
              aria-controls="exp-panel-compare"
              tabIndex={tab === 'compare' ? 0 : -1}
              className={tabClass(tab === 'compare')}
              data-testid="exp-tab-compare"
              onClick={() => setTab('compare')}
              onKeyDown={handleTabKeyDown}
            >
              <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
              {t('experiment.tabs.compare')}
              <span className={tabCountClass(tab === 'compare')}>{effectiveCompareIds.length}</span>
            </button>
          </div>
        </div>

        {/* ----------------------------- Tab content ----------------------------- */}
        <div className="mt-3.5">
          {tab === 'experiments' ? (
            <div id="exp-panel-list" role="tabpanel" aria-labelledby="exp-tab-btn-list" className="exp-split">
              <ExperimentList
                key={activeProjectId}
                experiments={projectExps}
                selectedId={selectedId}
                onSelect={selectExperiment}
                onAdd={openNew}
                onImport={openCsv}
              />
              {selectedExperiment ? (
                <ExperimentDetail
                  key={selectedExperiment.id}
                  experiment={selectedExperiment}
                  updateExperiment={updateExperiment}
                  notify={notify}
                  onDelete={handleDelete}
                />
              ) : (
                renderEmptyDetail()
              )}
            </div>
          ) : (
            <div id="exp-panel-compare" role="tabpanel" aria-labelledby="exp-tab-btn-compare">
              <CompareView
                experiments={projectExps}
                selectedIds={effectiveCompareIds}
                onToggle={toggleCompare}
                onSelectAll={selectAllCompare}
                onSelectCompleted={selectCompletedCompare}
                onClear={clearCompare}
                onConvert={handleConvert}
                onAdd={openNew}
                onImport={openCsv}
              />
            </div>
          )}
        </div>

        <footer className="mt-6 flex flex-wrap items-center justify-center gap-1.5 pb-1 text-center text-[10px] leading-relaxed text-faint">
          <span className="demo-dot" aria-hidden="true" />
          {t('experiment.footerNote')}
        </footer>
      </div>

      <NewExperimentModal
        open={newOpen}
        onClose={closeNew}
        projectId={activeProjectId}
        projectColor={project?.color}
        existingExperiments={experiments}
        datasetPlaceholder={datasetPlaceholder || undefined}
        onCreate={handleCreate}
      />
      <CsvImportModal
        open={csvOpen}
        onClose={closeCsv}
        projectId={activeProjectId}
        projectColor={project?.color}
        existingExperiments={experiments}
        onImport={handleImport}
      />
    </div>
  );
}
