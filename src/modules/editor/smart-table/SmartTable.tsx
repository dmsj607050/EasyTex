import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, FileText, Table2 } from 'lucide-react';
import type { OptimizationDirection, PaperTable, TableColumn } from '@/types';
import { useI18n } from '@/i18n';
import { useProjectStore } from '@/store/useProjectStore';
import { useAppStore } from '@/store/useAppStore';
import { toastError, toastSuccess } from '@/store/useToastStore';
import { openMainEditor } from '@/lib/navigation';
import { insertGeneratedTable } from '@/lib/sourceInsert';
import { uid } from '@/lib/format';
import { Badge, Button, EmptyState } from '@/components/ui';
import { analyzeTableHighlights } from './highlights';
import { generateTableLatex } from './latex';
import { tableDraftOf, useTableHistory, type TableDraft } from './useTableHistory';
import { copyTextToClipboard } from './clipboard';
import { TableToolbar } from './TableToolbar';
import { TableGrid } from './TableGrid';
import { TablePreview } from './TablePreview';
import { CodePanel } from './CodePanel';
import './smart-table.css';

/** Data label for newly appended metric columns (table content stays English data). */
const NEW_COLUMN_LABEL = 'New metric';
/** Data label used when the first column of an empty table is created. */
const FIRST_COLUMN_LABEL = 'Method';
const COPY_FEEDBACK_MS = 1600;
const GENERATE_FLASH_MS = 1100;

function useLiveTable(tableId: string): PaperTable | undefined {
  return useProjectStore((s) => s.tables.find((item) => item.id === tableId));
}

function readLiveTable(tableId: string): PaperTable | undefined {
  return useProjectStore.getState().tables.find((item) => item.id === tableId);
}

/**
 * Smart Table entry point rendered by EditorWorkspace for table tabs:
 *   <SmartTable tableId={tab.tableId} />
 *
 * Loads the PaperTable from useProjectStore, persists every accepted change via
 * updateTable, and keys the editor by table id so history resets per table.
 */
export function SmartTable({ tableId }: { tableId: string }) {
  const table = useLiveTable(tableId);
  if (!table) return <SmartTableMissing tableId={tableId} />;
  return <SmartTableEditor key={table.id} table={table} />;
}

function SmartTableMissing({ tableId }: { tableId: string }) {
  const { t } = useI18n();
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const canOpenMain = useProjectStore((s) =>
    s.documents.some(
      (doc) => doc.projectId === activeProjectId && (doc.path === 'main.tex' || doc.kind === 'tex'),
    ),
  );

  return (
    <section
      data-testid="smart-table"
      aria-label={t('smartTable.title')}
      className="flex h-full min-h-0 items-center justify-center overflow-y-auto p-6"
    >
      <div className="w-full max-w-md">
        <EmptyState
          icon={Table2}
          title={t('smartTable.missing.title')}
          description={t('smartTable.missing.desc')}
          action={
            canOpenMain ? (
              <Button
                size="sm"
                variant="secondary"
                icon={FileText}
                onClick={() => openMainEditor(activeProjectId)}
                data-testid="st-open-main"
                className="st-btn"
              >
                {t('smartTable.missing.openMain')}
              </Button>
            ) : undefined
          }
        />
        <p className="mt-3 text-center font-mono text-[10.5px] text-faint">
          {t('smartTable.missing.idLabel', { id: tableId })}
        </p>
      </div>
    </section>
  );
}

function SmartTableEditor({ table }: { table: PaperTable }) {
  const { t } = useI18n();
  const updateTable = useProjectStore((s) => s.updateTable);
  const history = useTableHistory();
  const { record, endCoalesce, undo, redo } = history;

  const [copied, setCopied] = useState(false);
  const [flash, setFlash] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const codeSectionRef = useRef<HTMLElement | null>(null);
  const codeRef = useRef<HTMLPreElement | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  const columns = Array.isArray(table.columns) ? table.columns : [];
  const hasColumns = columns.length > 0;
  const highlights = useMemo(() => analyzeTableHighlights(table), [table]);
  const latex = useMemo(() => generateTableLatex(table), [table]);

  /* Clear the transient "copied" state whenever the generated output changes. */
  useEffect(() => {
    setCopied(false);
  }, [latex]);

  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    },
    [],
  );

  const commit = useCallback(
    (patch: Partial<TableDraft>, coalesceKey: string | null = null) => {
      const live = readLiveTable(table.id);
      if (!live) return;
      record(tableDraftOf(live), coalesceKey);
      updateTable(table.id, patch);
    },
    [record, table.id, updateTable],
  );

  /* ----------------------------- Metadata ----------------------------- */

  const handleCaptionChange = (value: string) => {
    const live = readLiveTable(table.id);
    if (!live || live.caption === value) return;
    commit({ caption: value }, 'caption');
  };

  const handleLabelChange = (value: string) => {
    const live = readLiveTable(table.id);
    if (!live || live.label === value) return;
    commit({ label: value }, 'label');
  };

  /* ----------------------------- Cells & columns ----------------------------- */

  const handleCellChange = (rowId: string, columnId: string, value: string) => {
    const live = readLiveTable(table.id);
    if (!live) return;
    const row = live.rows.find((item) => item.id === rowId);
    if (!row || (row.cells?.[columnId] ?? '') === value) return;
    const rows = live.rows.map((item) =>
      item.id === rowId ? { ...item, cells: { ...item.cells, [columnId]: value } } : item,
    );
    commit({ rows }, `cell:${rowId}:${columnId}`);
  };

  const handleColumnLabelChange = (columnId: string, value: string) => {
    const live = readLiveTable(table.id);
    if (!live) return;
    const column = live.columns.find((item) => item.id === columnId);
    if (!column || column.label === value) return;
    const columnsNext = live.columns.map((item) =>
      item.id === columnId ? { ...item, label: value } : item,
    );
    commit({ columns: columnsNext }, `col-label:${columnId}`);
  };

  const handleColumnDirectionChange = (columnId: string, direction: OptimizationDirection) => {
    const live = readLiveTable(table.id);
    if (!live) return;
    const index = live.columns.findIndex((item) => item.id === columnId);
    if (index <= 0) return; // the first column is always the label column
    const nextDirection: OptimizationDirection =
      direction === 'higher' || direction === 'lower' ? direction : 'none';
    if (live.columns[index].direction === nextDirection) return;
    const columnsNext = live.columns.map((item) =>
      item.id === columnId ? { ...item, direction: nextDirection } : item,
    );
    commit({ columns: columnsNext }, null);
  };

  const handleAddRow = () => {
    const live = readLiveTable(table.id);
    if (!live || live.columns.length === 0) return;
    let nextId = uid('row');
    while (live.rows.some((item) => item.id === nextId)) nextId = uid('row');
    const cells: Record<string, string> = {};
    for (const column of live.columns) cells[column.id] = '';
    commit({ rows: [...live.rows, { id: nextId, cells }] }, null);
  };

  const handleAddColumn = () => {
    const live = readLiveTable(table.id);
    if (!live) return;
    let nextId = uid('col');
    while (live.columns.some((item) => item.id === nextId)) nextId = uid('col');
    const isFirstColumn = live.columns.length === 0;
    const column: TableColumn = isFirstColumn
      ? { id: nextId, label: FIRST_COLUMN_LABEL, direction: 'none', align: 'left' }
      : { id: nextId, label: NEW_COLUMN_LABEL, direction: 'higher', align: 'center' };
    const columnsNext = [...live.columns, column];
    const rowsNext = live.rows.map((row) => ({ ...row, cells: { ...row.cells, [nextId]: '' } }));
    commit({ columns: columnsNext, rows: rowsNext }, null);
  };

  const handleDeleteRow = (rowId: string) => {
    const live = readLiveTable(table.id);
    if (!live || live.rows.length <= 1) return;
    if (!live.rows.some((item) => item.id === rowId)) return;
    commit({ rows: live.rows.filter((item) => item.id !== rowId) }, null);
  };

  const handleDeleteColumn = (columnId: string) => {
    const live = readLiveTable(table.id);
    if (!live) return;
    const index = live.columns.findIndex((item) => item.id === columnId);
    if (index <= 0) return; // label column is protected
    if (live.columns.length - 1 <= 1) return; // keep at least one metric column
    const columnsNext = live.columns.filter((item) => item.id !== columnId);
    const rowsNext = live.rows.map((row) => {
      const cells = { ...row.cells };
      delete cells[columnId];
      return { ...row, cells };
    });
    commit({ columns: columnsNext, rows: rowsNext }, null);
  };

  /* ----------------------------- Toggles ----------------------------- */

  const handleAutoHighlightChange = (value: boolean) => {
    const live = readLiveTable(table.id);
    if (!live || live.autoHighlight === value) return;
    commit({ autoHighlight: value }, null);
  };

  const handleSecondBestChange = (value: boolean) => {
    const live = readLiveTable(table.id);
    if (!live || live.markSecondBest === value) return;
    commit({ markSecondBest: value }, null);
  };

  const handleStyleChange = (value: PaperTable['style']) => {
    const live = readLiveTable(table.id);
    if (!live || live.style === value) return;
    commit({ style: value }, null);
  };

  const handlePlacementChange = (value: PaperTable['placement']) => {
    const live = readLiveTable(table.id);
    if (!live || live.placement === value) return;
    commit({ placement: value }, null);
  };

  /* ----------------------------- Undo / redo ----------------------------- */

  const handleUndo = useCallback(() => {
    const live = readLiveTable(table.id);
    if (!live) return;
    const target = undo(tableDraftOf(live));
    if (target) updateTable(table.id, target);
  }, [table.id, undo, updateTable]);

  const handleRedo = useCallback(() => {
    const live = readLiveTable(table.id);
    if (!live) return;
    const target = redo(tableDraftOf(live));
    if (target) updateTable(table.id, target);
  }, [redo, table.id, updateTable]);

  /* Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y inside the Smart Table workspace. */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey) return;
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      const root = rootRef.current;
      if (!root || root.getClientRects().length === 0) return;
      const target = event.target instanceof Node ? event.target : null;
      const active = document.activeElement;
      const insideRoot =
        (target !== null && root.contains(target)) || (active !== null && root.contains(active));
      const onBody = !active || active === document.body || active === document.documentElement;
      if (!insideRoot && !onBody) return;
      if (onBody && document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      if (key === 'y' || (key === 'z' && event.shiftKey)) handleRedo();
      else handleUndo();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo]);

  /* ----------------------------- Generate / copy / insert ----------------------------- */

  const handleGenerate = () => {
    if (!hasColumns) return;
    setFlash(true);
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => {
      setFlash(false);
      flashTimerRef.current = null;
    }, GENERATE_FLASH_MS);
    const reduceMotion =
      (typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) ||
      useAppStore.getState().settings.reduceMotion;
    codeSectionRef.current?.scrollIntoView({
      behavior: reduceMotion ? 'auto' : 'smooth',
      block: 'nearest',
    });
    window.requestAnimationFrame(() => {
      codeRef.current?.focus({ preventScroll: true });
    });
    toastSuccess(t('smartTable.toast.generated'), t('smartTable.toast.generatedDesc'));
  };

  const handleCopy = async () => {
    if (!hasColumns) return;
    const ok = await copyTextToClipboard(latex);
    if (!ok) {
      setCopied(false);
      toastError(t('smartTable.toast.copyFailed'), t('smartTable.toast.copyFailedDesc'));
      return;
    }
    setCopied(true);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copiedTimerRef.current = null;
    }, COPY_FEEDBACK_MS);
    toastSuccess(t('smartTable.toast.copied'), t('smartTable.toast.copiedDesc'));
  };

  const handleInsert = () => {
    if (!hasColumns) return;
    /* Trailing newline keeps the closing marker on its own line when the editor replaces the block. */
    const result = insertGeneratedTable(table.projectId, `${latex}\n`);
    if (result.ok) {
      toastSuccess(t('smartTable.toast.inserted'), t('smartTable.toast.insertedDesc'));
    } else {
      toastError(t('smartTable.toast.insertFailed'), t('smartTable.toast.insertFailedDesc'));
    }
  };

  /* ----------------------------- Render ----------------------------- */

  return (
    <div
      ref={rootRef}
      data-testid="smart-table"
      className="h-full min-h-0 overflow-x-hidden overflow-y-auto"
    >
      <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-3 px-4 py-4 sm:px-5">
        <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="flex min-w-0 items-start gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-accent-line/60 bg-accent-soft text-accent">
              <Table2 className="h-[18px] w-[18px]" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <h1 className="text-[18px] font-semibold leading-tight tracking-[-0.02em] text-ink">
                  {t('smartTable.title')}
                </h1>
                <Badge variant="warn" size="xs" dot title={t('smartTable.demoHint')}>
                  {t('smartTable.demoBadge')}
                </Badge>
              </div>
              <p className="mt-1 max-w-[640px] text-[12px] leading-relaxed text-muted">
                {t('smartTable.subtitle')}
              </p>
            </div>
          </div>
          <span
            title={t('smartTable.autosaveHint')}
            className="inline-flex items-center gap-1.5 pt-1 text-[10.5px] text-faint"
          >
            <CheckCircle2 className="h-3 w-3 text-ok" aria-hidden="true" />
            {t('smartTable.autosaveHint')}
          </span>
        </header>

        <TableToolbar
          table={table}
          canUndo={history.canUndo}
          canRedo={history.canRedo}
          hasColumns={hasColumns}
          copied={copied}
          onCaptionChange={handleCaptionChange}
          onLabelChange={handleLabelChange}
          onEndCoalesce={endCoalesce}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onAddRow={handleAddRow}
          onAddColumn={handleAddColumn}
          onAutoHighlightChange={handleAutoHighlightChange}
          onSecondBestChange={handleSecondBestChange}
          onStyleChange={handleStyleChange}
          onPlacementChange={handlePlacementChange}
          onGenerate={handleGenerate}
          onCopy={() => {
            void handleCopy();
          }}
          onInsert={handleInsert}
        />

        <TableGrid
          table={table}
          highlights={highlights}
          onCellChange={handleCellChange}
          onColumnLabelChange={handleColumnLabelChange}
          onColumnDirectionChange={handleColumnDirectionChange}
          onDeleteRow={handleDeleteRow}
          onDeleteColumn={handleDeleteColumn}
          onAddRow={handleAddRow}
          onAddColumn={handleAddColumn}
          onEndCoalesce={endCoalesce}
        />

        <div
          className="grid items-start gap-3.5"
          style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 552px), 1fr))' }}
        >
          <TablePreview table={table} highlights={highlights} />
          <CodePanel
            latex={latex}
            copied={copied}
            flash={flash}
            codeRef={codeRef}
            sectionRef={codeSectionRef}
            onCopy={() => {
              void handleCopy();
            }}
          />
        </div>

      </div>
    </div>
  );
}
