import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  AlertTriangle,
  Bold,
  Check,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  FileCode2,
  LoaderCircle,
  Lock,
  Play,
  Redo2,
  RotateCcw,
  Sparkles,
  Table2,
  Underline,
  Undo2,
  X,
} from 'lucide-react';
import type {
  LayoutValidationReport,
  MappedFloatGeometry,
  SourcePatch,
  SourceRange,
  TableEditSummary,
  ValidationCheck,
  ValidationStatus,
} from '@shared/visualContracts';
import {
  buildSourceTablePatches,
  columnHasNumericValues,
  getDirectionConfirmations,
  parseSourceTable,
  sourcePatchesSignature,
  type SourceTableDirection,
  type SourceTableDirections,
  type SourceTableHighlight,
  type SourceTableModel,
  type SourceTablePlan,
  type SourceTableRow,
} from '@shared/latexTables';
import { Button, IconButton } from '@/components/ui';
import { useI18n, type TranslateFn } from '@/i18n';
import { cn } from '@/lib/cn';
import { ToolSwitch } from './ToolbarControls';
import './smart-table.css';
import './source-table.css';

export type { SourceTablePlan };

/** Trial payload handed to the editor by the workspace (candidate patches + real-PDF validation). */
export interface SourceTableTrialResult {
  validation: LayoutValidationReport;
  patches: SourcePatch[];
  tableEdit: TableEditSummary;
}

export interface SourceTableEditorProps {
  projectId: string;
  object: MappedFloatGeometry;
  files: { path: string; content: string }[];
  baseJobId: string;
  baseFingerprint: string;
  busy?: boolean;
  trialPending?: boolean;
  trialResult?: SourceTableTrialResult | null;
  onPlanChange?: (plan: SourceTablePlan | null) => void;
  onTrial: (plan: SourceTablePlan) => void;
  onApply: () => void;
  onCancel: () => void;
  onClose: () => void;
  onOpenSource: (file: string, range: SourceRange) => void;
  onUndo?: () => void;
  onRedo?: () => void;
}

type ApplyState =
  | 'no-trial'
  | 'direction-confirm'
  | 'pending'
  | 'busy'
  | 'compile-failed'
  | 'stale'
  | 'review'
  | 'ready';
type TrialState = 'readonly' | 'busy' | 'pending' | 'direction-confirm' | 'no-plan' | 'ready';
type HintTone = 'muted' | 'ok' | 'warn' | 'danger';

const REVIEW_STATUSES: ReadonlySet<ValidationStatus> = new Set(['partial', 'unsatisfied', 'unverifiable']);

const VALIDATION_STATUS_KEYS: Record<ValidationStatus, string> = {
  satisfied: 'smartTable.source.status.satisfied',
  partial: 'smartTable.source.status.partial',
  unsatisfied: 'smartTable.source.status.unsatisfied',
  'compile-failed': 'smartTable.source.status.compileFailed',
  unverifiable: 'smartTable.source.status.unverifiable',
};

const CHECK_STATUS_KEYS: Record<ValidationCheck['status'], string> = {
  pass: 'smartTable.source.checkStatus.pass',
  warn: 'smartTable.source.checkStatus.warn',
  fail: 'smartTable.source.checkStatus.fail',
  unknown: 'smartTable.source.checkStatus.unknown',
};

const EMPTY_VALUES: Record<string, string> = {};
const EMPTY_DIRECTIONS: SourceTableDirections = {};

interface LocalEdits {
  key: string;
  values: Record<string, string>;
  directions: SourceTableDirections;
  highlightEnabled: boolean;
}

function emptyLocal(key: string): LocalEdits {
  return { key, values: EMPTY_VALUES, directions: EMPTY_DIRECTIONS, highlightEnabled: true };
}

/** Small stable fingerprint so local drafts reset when the underlying table source changes. */
function hashSource(text: string): string {
  let h1 = 5381;
  let h2 = 52711;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 = ((h1 << 5) + h1 + code) >>> 0;
    h2 = ((h2 << 5) + h2 + code * 31) >>> 0;
  }
  return h1.toString(36) + '-' + h2.toString(36);
}

function statusLabelOf(t: TranslateFn, status: ValidationStatus): string {
  return t(VALIDATION_STATUS_KEYS[status] ?? 'smartTable.source.status.unverifiable');
}

function markLabelOf(t: TranslateFn, mark: SourceTableHighlight): string {
  if (mark === 'best') return t('smartTable.source.markBest');
  if (mark === 'second') return t('smartTable.source.markSecond');
  return t('smartTable.source.markNone');
}

function directionLabelOf(t: TranslateFn, direction: SourceTableDirection): string {
  if (direction === 'max') return t('smartTable.source.direction.max');
  if (direction === 'min') return t('smartTable.source.direction.min');
  return t('smartTable.source.direction.none');
}

function CheckStatusIcon({ status }: { status: ValidationCheck['status'] }) {
  if (status === 'pass') return <CircleCheck className='h-3.5 w-3.5' aria-hidden='true' />;
  if (status === 'warn') return <AlertTriangle className='h-3.5 w-3.5' aria-hidden='true' />;
  if (status === 'fail') return <CircleAlert className='h-3.5 w-3.5' aria-hidden='true' />;
  return <CircleDashed className='h-3.5 w-3.5' aria-hidden='true' />;
}

/**
 * SourceTableEditor — V0.3 source-backed Smart Table editor.
 *
 * Mount inside the layout inspector drawer (height-constrained surface). It parses the selected
 * float's tabular from the project file snapshot, edits cells/directions locally, previews the
 * minimal source patches + auto-highlights, and gates trial/apply on a real-PDF validation
 * result supplied by the parent. The parent owns trial compilation, apply and history; this
 * component never writes files and never calls the network.
 */
export function SourceTableEditor({
  projectId,
  object,
  files,
  baseJobId,
  baseFingerprint,
  busy = false,
  trialPending = false,
  trialResult = null,
  onPlanChange,
  onTrial,
  onApply,
  onCancel,
  onClose,
  onOpenSource,
  onUndo,
  onRedo,
}: SourceTableEditorProps) {
  const { t } = useI18n();

  /* ----------------------------- Source + model ----------------------------- */

  const resolvedFile = useMemo(() => {
    const rawPath = object?.sourceFile ?? '';
    if (!rawPath) return null;
    const norm = (value: string) => value.replace(/\\/g, '/');
    const target = norm(rawPath);
    const direct = files.find((file) => norm(file.path) === target);
    if (direct) return direct;
    const baseName = target.split('/').pop();
    return files.find((file) => norm(file.path).split('/').pop() === baseName) ?? null;
  }, [files, object]);

  const model = useMemo<SourceTableModel | null>(() => {
    if (!resolvedFile || !object) return null;
    return parseSourceTable({
      projectId,
      file: resolvedFile.path,
      content: resolvedFile.content,
      object,
    });
  }, [projectId, resolvedFile, object]);

  const readonly = Boolean(model && model.editability !== 'full');
  const editableTable = Boolean(model && model.editability === 'full');
  const missingFile = !resolvedFile;
  const parseFailed = Boolean(resolvedFile && !model);
  const hasError = missingFile || parseFailed;

  /* ----------------------------- Local edit state ----------------------------- */

  const tableKey = useMemo(() => {
    if (!model) return '';
    return [
      object?.objectId ?? '',
      model.file,
      model.tableRange.start,
      model.tableRange.end,
      model.raw.length,
      hashSource(model.raw),
    ].join('|');
  }, [model, object]);

  const [local, setLocal] = useState<LocalEdits>(() => emptyLocal(tableKey));
  const activeLocal = local.key === tableKey ? local : emptyLocal(tableKey);
  const updateLocal = (mutate: (prev: LocalEdits) => LocalEdits) => {
    setLocal((prev) => mutate(prev.key === tableKey ? prev : emptyLocal(tableKey)));
  };

  const pending = Boolean(trialPending);
  const busyFlag = Boolean(busy);
  const locked = busyFlag || pending;

  /* ----------------------------- Patch plan ----------------------------- */

  const patchResult = useMemo(() => {
    if (!model || model.editability !== 'full') return null;
    return buildSourceTablePatches({
      model,
      edits: {
        values: activeLocal.values,
        directions: activeLocal.directions,
        highlightEnabled: activeLocal.highlightEnabled,
      },
    });
  }, [model, activeLocal.values, activeLocal.directions, activeLocal.highlightEnabled]);

  const plan = useMemo<SourceTablePlan | null>(() => {
    if (!patchResult || patchResult.noChanges || patchResult.patches.length === 0) return null;
    return {
      table: patchResult.table,
      patches: patchResult.patches,
      tableEdit: patchResult.tableEdit,
      summary: patchResult.summary,
    };
  }, [patchResult]);

  const displayTable = patchResult ? patchResult.table : model;
  const planWarnings = patchResult?.warnings ?? [];
  const editedCellCount = plan?.tableEdit.changedCells.length ?? 0;
  const highlightChangeCount = plan?.tableEdit.highlightChanges.length ?? 0;
  const patchCount = plan?.patches.length ?? 0;

  const planSignature = useMemo(() => (plan ? sourcePatchesSignature(plan.patches) : ''), [plan]);
  const lastPlanSignatureRef = useRef<string | null>(null);
  const onPlanChangeRef = useRef(onPlanChange);
  onPlanChangeRef.current = onPlanChange;

  useEffect(() => {
    if (lastPlanSignatureRef.current === planSignature) return;
    lastPlanSignatureRef.current = planSignature;
    onPlanChangeRef.current?.(plan);
  }, [planSignature, plan]);


  // V0.4: numeric columns whose direction cannot be inferred need an explicit decision
  // (confirm button or direction select) before trial/apply are enabled. Explicit direction
  // overrides ARE the local confirmation state: they are keyed by column, reset with the
  // table state (editability/model changes), and are passed to buildSourceTablePatches as
  // explicit overrides so highlights follow the confirmed direction.
  const directionConfirmations = useMemo(() => {
    const table = displayTable ?? model;
    if (!table) return [];
    return getDirectionConfirmations(table, activeLocal.directions);
  }, [displayTable, model, activeLocal.directions]);
  const requiredDirectionConfirmations = useMemo(
    () => directionConfirmations.filter((entry) => entry.required),
    [directionConfirmations],
  );
  const needsDirectionConfirm = editableTable && requiredDirectionConfirmations.length > 0;
  const pendingConfirmColumns = useMemo(
    () => new Set(requiredDirectionConfirmations.map((entry) => entry.column)),
    [requiredDirectionConfirmations],
  );

  /* ----------------------------- Trial + validation ----------------------------- */

  const trial = trialResult ?? null;
  const validation = trial?.validation ?? null;
  const trialSignature = useMemo(() => (trial ? sourcePatchesSignature(trial.patches) : ''), [trial]);
  const planPatchSignature = useMemo(() => (plan ? sourcePatchesSignature(plan.patches) : ''), [plan]);
  const trialMatches = Boolean(trial && plan && planPatchSignature !== '' && planPatchSignature === trialSignature);
  const compileCheck = validation?.checks.find((check) => /compil/i.test(check.id) || /compil/i.test(check.label)) ?? null;
  const compileOk = validation !== null && validation.status !== 'compile-failed' && compileCheck?.status !== 'fail';
  const stale = Boolean(trial && !pending && !trialMatches);
  const showValidation = pending || trial !== null;
  const validationStatusLabel = validation ? statusLabelOf(t, validation.status) : '';
  const checks = validation?.checks ?? [];
  const newErrors = validation?.newErrors ?? [];
  const newWarnings = validation?.newWarnings ?? [];
  const newOverfull = validation?.newOverfull ?? [];
  const newUndefined = validation?.newUndefinedRefs ?? [];
  const notes = validation?.notes ?? [];
  const hasDiagnostics = newErrors.length + newWarnings.length + newOverfull.length + newUndefined.length > 0;

  let applyState: ApplyState;
  if (pending) applyState = 'pending';
  else if (needsDirectionConfirm) applyState = 'direction-confirm';
  else if (!trial) applyState = 'no-trial';
  else if (busyFlag) applyState = 'busy';
  else if (!compileOk) applyState = 'compile-failed';
  else if (!trialMatches) applyState = 'stale';
  else if (validation && REVIEW_STATUSES.has(validation.status)) applyState = 'review';
  else applyState = 'ready';
  const canApply = applyState === 'ready' || applyState === 'review';

  let trialState: TrialState;
  if (readonly) trialState = 'readonly';
  else if (busyFlag) trialState = 'busy';
  else if (pending) trialState = 'pending';
  else if (needsDirectionConfirm) trialState = 'direction-confirm';
  else if (!plan) trialState = 'no-plan';
  else trialState = 'ready';
  const canTrial = trialState === 'ready';
  const trialTitle =
    trialState === 'readonly'
      ? t('smartTable.source.trialDisabledReadonly')
      : trialState === 'busy'
        ? t('smartTable.source.trialDisabledBusy')
        : trialState === 'pending'
          ? t('smartTable.source.trialDisabledPending')
          : trialState === 'direction-confirm'
            ? t('smartTable.source.trialDisabledDirectionConfirm')
            : trialState === 'no-plan'
              ? t('smartTable.source.trialDisabledNoChanges')
              : t('smartTable.source.trialTitle');

  const canCancel = Boolean((pending || trial) && !busyFlag);
  const cancelTitle = canCancel
    ? t('smartTable.source.cancelTrialTitle')
    : busyFlag
      ? t('smartTable.source.applyHintBusy')
      : t('smartTable.source.cancelDisabled');

  const hasLocalChanges =
    Object.keys(activeLocal.values).length > 0 ||
    Object.keys(activeLocal.directions).length > 0 ||
    !activeLocal.highlightEnabled;
  const canReset = editableTable && !locked && hasLocalChanges;
  const resetTitle = canReset
    ? t('smartTable.source.resetTitle')
    : hasLocalChanges
      ? t('smartTable.source.applyHintBusy')
      : t('smartTable.source.resetDisabled');

  const historyDisabled = Boolean(locked || hasLocalChanges);
  const historyTitle = historyDisabled
    ? hasLocalChanges
      ? t('smartTable.source.historyDisabledLocal')
      : t('smartTable.source.applyHintBusy')
    : '';

  let hintText: string | null = null;
  let hintTone: HintTone = 'muted';
  if (readonly) {
    hintText = t('smartTable.source.planUnavailable');
  } else if (applyState === 'direction-confirm') {
    hintText = t('smartTable.source.applyHintDirectionConfirm', { n: requiredDirectionConfirmations.length });
    hintTone = 'warn';
  } else if (applyState === 'ready') {
    hintText = t('smartTable.source.applyHintReady');
    hintTone = 'ok';
  } else if (applyState === 'review') {
    hintText = t('smartTable.source.applyHintReview', { status: validationStatusLabel });
    hintTone = 'warn';
  } else if (applyState === 'stale') {
    hintText = t('smartTable.source.stale');
    hintTone = 'warn';
  } else if (applyState === 'compile-failed') {
    hintText = t('smartTable.source.applyHintCompileFailed');
    hintTone = 'danger';
  } else if (applyState === 'pending') {
    hintText = t('smartTable.source.applyHintPending');
  } else if (applyState === 'busy') {
    hintText = t('smartTable.source.applyHintBusy');
  } else if (applyState === 'no-trial') {
    hintText = plan ? t('smartTable.source.applyHintNoTrial') : t('smartTable.source.applyHintNoChanges');
  }
  const applyButtonTitle = canApply ? t('smartTable.source.applyTitle') : hintText ?? t('smartTable.source.applyTitle');

  /* ----------------------------- Header metadata ----------------------------- */

  const label = model?.tableLabel ?? object?.label ?? undefined;
  const headerTitle = label || t('smartTable.source.untitled');
  const caption = model?.caption ?? object?.captionText ?? '';
  const filePath = model?.file ?? resolvedFile?.path ?? object?.sourceFile ?? '';
  const sourceLine = model?.tableRange.startLine ?? object?.sourceRange?.startLine;
  const sourcePosition = filePath ? filePath + ':' + (sourceLine ?? '?') : '';

  const sourceTarget = useMemo<{ file: string; range: SourceRange } | null>(() => {
    if (model) return { file: model.file, range: model.tableRange };
    if (object?.sourceFile && object?.sourceRange) return { file: object.sourceFile, range: object.sourceRange };
    return null;
  }, [model, object]);
  const sourceButtonTitle = sourceTarget
    ? t('smartTable.source.openSourceTitle', { file: sourceTarget.file, line: sourceTarget.range.startLine })
    : t('smartTable.source.openSource');

  /* ----------------------------- Columns + highlights ----------------------------- */

  const colCount = model ? Math.max(1, model.columns.length, ...model.rows.map((row) => row.cells.length)) : 1;
  const headerRows = useMemo(() => (model ? model.rows.filter((row) => row.kind === 'header') : []), [model]);
  const dataRows = useMemo(() => (model ? model.rows.filter((row) => row.kind === 'data') : []), [model]);
  const lastHeaderRowIndex = headerRows.length > 0 ? headerRows[headerRows.length - 1].index : null;

  const columnInfo = useMemo(() => {
    const table = displayTable ?? model;
    return Array.from({ length: colCount }, (_, col) => {
      const column = table?.columns[col];
      const hasNumeric = table
        ? table.rows.some((row) => row.kind === 'data' && row.cells.some((cell) => cell.col === col && cell.kind === 'number'))
        : false;
      return {
        headerText: column?.headerText?.trim() ?? '',
        align: column?.align ?? 'l',
        direction: column?.direction ?? 'none',
        directionSource: column?.directionSource ?? 'default',
        directionCertain: column?.directionCertain ?? true,
        directionBasis: column?.directionBasis ?? 'default',
        directionReason: column?.directionReason ?? '',
        hasNumeric,
      };
    });
  }, [displayTable, model, colCount]);


  const markCounts = useMemo(() => {
    let best = 0;
    let second = 0;
    if (displayTable) {
      const numericColumns = new Set<number>();
      for (let col = 0; col < colCount; col += 1) {
        if (columnInfo[col]?.hasNumeric) numericColumns.add(col);
      }
      for (const row of displayTable.rows) {
        if (row.kind !== 'data') continue;
        for (const cell of row.cells) {
          if (!numericColumns.has(cell.col)) continue;
          if (cell.bold) best += 1;
          else if (cell.underline) second += 1;
        }
      }
    }
    return { best, second };
  }, [displayTable, columnInfo, colCount]);

  /* ----------------------------- Handlers ----------------------------- */

  const handleCellChange = (key: string, value: string, baseValue: string) => {
    updateLocal((prev) => {
      const values = { ...prev.values };
      if (value === baseValue) delete values[key];
      else values[key] = value;
      return { ...prev, values };
    });
  };

  const handleDirectionChange = (col: number, value: SourceTableDirection) => {
    const baseColumn = model?.columns[col];
    const baseDirection = baseColumn?.direction ?? 'none';
    const working = displayTable ?? model;
    const workingNumeric = working ? columnHasNumericValues(working, col) : false;
    const naturalDirectionKnown =
      baseColumn?.directionBasis === 'arrow' ||
      baseColumn?.directionBasis === 'metric' ||
      baseColumn?.directionSource === 'explicit';
    // Unknown numeric columns (including text columns that became numeric after edits) always
    // keep an explicit override: selecting the proposed Max counts as confirmation.
    const intrinsicallyUncertain = workingNumeric && !naturalDirectionKnown;
    updateLocal((prev) => {
      const directions = { ...prev.directions };
      if (!intrinsicallyUncertain && value === baseDirection) delete directions[col];
      else directions[col] = value;
      return { ...prev, directions };
    });
  };

  const handleConfirmDirection = (col: number) => {
    const entry = requiredDirectionConfirmations.find((item) => item.column === col);
    const direction: SourceTableDirection = entry?.proposed ?? 'max';
    updateLocal((prev) => {
      const directions = { ...prev.directions };
      directions[col] = direction;
      return { ...prev, directions };
    });
  };

  const handleHighlightToggle = (next: boolean) => {
    updateLocal((prev) => ({ ...prev, highlightEnabled: next }));
  };

  const handleReset = () => {
    if (!canReset) return;
    setLocal(emptyLocal(tableKey));
  };

  const handleOpenSource = () => {
    if (!sourceTarget) return;
    onOpenSource(sourceTarget.file, sourceTarget.range);
  };

  const handleTrial = () => {
    if (!canTrial || !plan) return;
    onTrial(plan);
  };

  const handleApply = () => {
    if (!canApply) return;
    onApply();
  };

  const handleCancel = () => {
    if (!canCancel) return;
    onCancel();
  };

  /* ----------------------------- Plan summary text ----------------------------- */

  const planSummaryText = useMemo(() => {
    if (readonly) return t('smartTable.source.planUnavailable');
    if (!plan) return t('smartTable.source.noChanges');
    const edits = plan.tableEdit.changedCells.length;
    const highlights = plan.tableEdit.highlightChanges.length;
    const parts: string[] = [];
    if (edits > 0) {
      parts.push(edits === 1 ? t('smartTable.source.summaryEditOne') : t('smartTable.source.summaryEditMany', { n: edits }));
    }
    if (highlights > 0) {
      parts.push(
        highlights === 1
          ? t('smartTable.source.summaryHighlightOne')
          : t('smartTable.source.summaryHighlightMany', { n: highlights }),
      );
    }
    return parts.length > 0 ? parts.join(' · ') : plan.summary;
  }, [readonly, plan, t]);

  const patchChip =
    plan && plan.patches.length > 0
      ? plan.patches.length === 1
        ? t('smartTable.source.patchOne')
        : t('smartTable.source.patchMany', { n: plan.patches.length })
      : null;

  /* ----------------------------- Grid renderers ----------------------------- */

  const renderDirectionSelect = (col: number) => {
    const info = columnInfo[col];
    const headerLabel = info.headerText || t('smartTable.source.columnN', { n: col + 1 });
    const override = activeLocal.directions[col];
    const workingColumn = displayTable?.columns[col] ?? model?.columns[col];
    const value: SourceTableDirection = override ?? workingColumn?.direction ?? info.direction ?? 'none';
    const uncertain = Boolean(
      editableTable && workingColumn && workingColumn.directionCertain === false && override === undefined,
    );
    const basis = workingColumn?.directionBasis ?? info.directionBasis ?? 'default';
    const reason = override ? t('smartTable.source.explicitDirectionReason') : workingColumn?.directionReason ?? info.directionReason ?? '';
    const disabled = !editableTable || locked || !info.hasNumeric;
    const title = !editableTable
      ? t('smartTable.source.directionReadonly')
      : !info.hasNumeric
        ? t('smartTable.source.directionDisabled')
        : uncertain
          ? t('smartTable.source.directionUncertainTitle', { reason })
          : t('smartTable.source.directionReasonTitle', { reason });
    return (
      <div className='st-source-dir' key={`dir-${col}`}>
        <select
          data-testid={`source-table-direction-${col}`}
          data-direction={value}
          data-direction-source={override ? 'explicit' : workingColumn?.directionSource ?? 'default'}
          data-direction-basis={basis}
          data-direction-certain={workingColumn?.directionCertain === true ? 'true' : 'false'}
          data-uncertain={uncertain ? 'true' : 'false'}
          data-direction-reason={reason}
          aria-label={t('smartTable.source.directionAria', { column: headerLabel })}
          title={title}
          value={value}
          disabled={disabled}
          onChange={(event) => handleDirectionChange(col, event.target.value as SourceTableDirection)}
          className={cn('st-source-select', uncertain && 'is-uncertain')}
        >
          <option value='max'>{t('smartTable.source.direction.max')}</option>
          <option value='min'>{t('smartTable.source.direction.min')}</option>
          <option value='none'>{t('smartTable.source.direction.none')}</option>
        </select>
        <ChevronDown className='h-3 w-3' aria-hidden='true' />
      </div>
    );
  };

  const renderDataCell = (row: SourceTableRow, col: number) => {
    if (!model) return null;
    const info = columnInfo[col] ?? {
      headerText: '',
      align: 'l' as const,
      direction: 'none' as const,
      directionSource: 'default' as const,
      directionCertain: true,
      directionBasis: 'default' as const,
      directionReason: '',
      hasNumeric: false,
    };
    const baseRow = model.rows.find((item) => item.index === row.index);
    const baseCell = baseRow?.cells.find((item) => item.col === col) ?? null;
    const headerLabel = info.headerText || t('smartTable.source.columnN', { n: col + 1 });
    const textAlign = info.align === 'c' ? 'center' : info.align === 'r' ? 'right' : 'left';
    if (!baseCell) {
      return (
        <div key={col} role='cell' className='st-source-cellwrap'>
          <div className='st-source-cell is-readonly' aria-hidden='true' />
        </div>
      );
    }
    const displayCell =
      displayTable?.rows.find((item) => item.index === row.index)?.cells.find((item) => item.col === col) ?? baseCell;
    const bold = Boolean(displayCell?.bold);
    const underline = Boolean(displayCell?.underline);
    const mark: SourceTableHighlight = bold && !underline ? 'best' : underline && !bold ? 'second' : bold && underline ? 'best' : 'none';
    const managed = info.hasNumeric;
    const highlightAttr = managed ? mark : 'none';
    const cellTestId = `source-table-cell-${row.index}-${col}`;
    const cellEditable = editableTable && baseCell.editable;
    if (cellEditable) {
      const key = row.index + ',' + col;
      const draft = activeLocal.values[key];
      const value = draft !== undefined ? draft : baseCell.value;
      return (
        <div key={col} role='cell' className='st-source-cellwrap'>
          <input
            data-testid={cellTestId}
            data-row={row.index}
            data-col={col}
            data-kind={baseCell.kind}
            data-highlight={highlightAttr}
            data-source-mark={mark}
            data-managed={managed ? 'true' : 'false'}
            value={value}
            disabled={locked}
            spellCheck={false}
            autoComplete='off'
            placeholder={baseCell.kind === 'empty' ? '—' : undefined}
            aria-label={t('smartTable.source.cellAria', { row: row.index, column: col + 1, header: headerLabel })}
            title={baseCell.renderError ?? undefined}
            onChange={(event) => handleCellChange(key, event.target.value, baseCell.value)}
            className={cn(
              'st-source-input',
              bold && 'is-bold',
              underline && 'is-underline',
              managed && mark === 'best' && 'is-best',
              managed && mark === 'second' && 'is-second',
            )}
            style={{ textAlign }}
          />
        </div>
      );
    }
    const isUnsupported = baseCell.kind === 'unsupported';
    const text = isUnsupported ? baseCell.raw.trim() || baseCell.value : baseCell.value;
    return (
      <div key={col} role='cell' className='st-source-cellwrap'>
        <div
          data-testid={cellTestId}
          data-row={row.index}
          data-col={col}
          data-kind={baseCell.kind}
          data-readonly='true'
          data-unsupported={isUnsupported ? 'true' : undefined}
          data-highlight={highlightAttr}
          data-source-mark={mark}
          data-managed={managed ? 'true' : 'false'}
          aria-label={t('smartTable.source.cellAria', { row: row.index, column: col + 1, header: headerLabel })}
          title={baseCell.renderError ? t('smartTable.source.cellUnsupported') + ': ' + baseCell.renderError : undefined}
          className={cn(
            'st-source-cell',
            'is-readonly',
            isUnsupported && 'is-unsupported',
            bold && 'is-bold',
            underline && 'is-underline',
            managed && mark === 'best' && 'is-best',
            managed && mark === 'second' && 'is-second',
          )}
          style={{ textAlign }}
        >
          <span className='st-source-cell-text'>{text === '' ? '—' : text}</span>
          {isUnsupported ? <AlertTriangle className='st-source-cell-warn h-3 w-3' aria-hidden='true' /> : null}
        </div>
      </div>
    );
  };

  const gridStyle: CSSProperties =
    colCount <= 1
      ? { gridTemplateColumns: 'minmax(0, 1fr)' }
      : {
          gridTemplateColumns: `minmax(128px, 1.5fr) repeat(${colCount - 1}, minmax(86px, 1fr))`,
          minWidth: 128 + (colCount - 1) * 86 + (colCount - 1) * 6,
        };

  const legend =
    editableTable && !activeLocal.highlightEnabled ? (
      <span className='st-source-hint' data-testid='source-table-highlight-off'>
        {t('smartTable.source.highlightOff')}
      </span>
    ) : (
      <div className='flex items-center gap-1.5' role='group' aria-label={t('smartTable.source.legendAria')}>
        <span className='st-source-legend is-best'>
          <Bold className='h-3 w-3' aria-hidden='true' />
          {t('smartTable.source.legendBest')}
          <span className='st-source-legend-count'>({markCounts.best})</span>
        </span>
        <span className='st-source-legend is-second'>
          <Underline className='h-3 w-3' aria-hidden='true' />
          {t('smartTable.source.legendSecond')}
          <span className='st-source-legend-count'>({markCounts.second})</span>
        </span>
      </div>
    );

  /* ----------------------------- Render ----------------------------- */

  return (
    <section
      data-testid='source-table-editor'
      data-project-id={projectId}
      data-base-job-id={baseJobId}
      data-base-fingerprint={baseFingerprint}
      data-table-id={model?.tableObjectId ?? object?.objectId ?? ''}
      data-table-label={label ?? ''}
      data-file={filePath}
      data-editable={model ? model.editability : 'error'}
      data-readonly={readonly ? 'true' : 'false'}
      data-plan-state={readonly ? 'unavailable' : plan ? 'ready' : 'none'}
      data-trial-state={pending ? 'pending' : trial ? (stale ? 'stale' : 'matched') : 'idle'}
      data-apply-state={applyState}
      data-patches-count={patchCount}
      data-edited-cells={editedCellCount}
      data-highlight-changes={highlightChangeCount}
      data-stale={stale ? 'true' : 'false'}
      data-direction-confirm={needsDirectionConfirm ? 'true' : 'false'}
      data-uncertain-directions={requiredDirectionConfirmations.length}
      aria-label={t('smartTable.source.aria', { title: headerTitle })}
      className='st-source-editor'
    >
      <header className='st-source-head'>
        <div className='st-source-head-row'>
          <Table2 className='h-3.5 w-3.5' aria-hidden='true' />
          <h2 data-testid='source-table-title' title={headerTitle} className='st-source-title'>
            {headerTitle}
          </h2>
          <span className='st-source-chip' data-testid='source-table-env'>
            {model?.envName ?? object?.envName ?? 'table'}
          </span>
          {readonly ? (
            <span className='st-source-chip is-warn' data-testid='source-table-readonly-badge'>
              {t('smartTable.source.readonlyBadge')}
            </span>
          ) : null}
          <div className='st-source-head-actions'>
            <Button
              size='xs'
              variant='ghost'
              icon={FileCode2}
              data-testid='source-table-source'
              disabled={!sourceTarget}
              title={sourceButtonTitle}
              onClick={handleOpenSource}
              className='st-btn st-btn-ghost'
            >
              <span className='st-source-source-label'>{t('smartTable.source.openSource')}</span>
            </Button>
            {onUndo ? (
              <IconButton
                icon={Undo2}
                size='sm'
                variant='ghost'
                label={t('smartTable.source.undo')}
                title={historyTitle || t('smartTable.source.undoTitle')}
                data-testid='source-table-undo'
                disabled={historyDisabled}
                onClick={() => {
                  if (!historyDisabled) onUndo();
                }}
              />
            ) : null}
            {onRedo ? (
              <IconButton
                icon={Redo2}
                size='sm'
                variant='ghost'
                label={t('smartTable.source.redo')}
                title={historyTitle || t('smartTable.source.redoTitle')}
                data-testid='source-table-redo'
                disabled={historyDisabled}
                onClick={() => {
                  if (!historyDisabled) onRedo();
                }}
              />
            ) : null}
            <IconButton
              icon={X}
              size='sm'
              variant='ghost'
              label={t('smartTable.source.close')}
              title={busyFlag ? t('smartTable.source.closeBusy') : t('smartTable.source.closeTitle')}
              data-testid='source-table-close'
              disabled={busyFlag}
              onClick={onClose}
            />
          </div>
        </div>
        {caption || sourcePosition ? (
          <div className='st-source-sub'>
            {caption ? (
              <span className='st-source-caption' data-testid='source-table-caption' title={caption}>
                {caption}
              </span>
            ) : null}
            {sourcePosition ? (
              <span className='st-source-pos' data-testid='source-table-position'>{sourcePosition}</span>
            ) : null}
          </div>
        ) : null}
      </header>

      {hasError ? (
        <div className='st-source-body thin-scroll'>
          <div className='st-source-banner is-danger' data-testid='source-table-error' role='alert'>
            <AlertTriangle className='h-3.5 w-3.5' aria-hidden='true' />
            <div className='min-w-0'>
              <p className='st-source-banner-title'>
                {missingFile ? t('smartTable.source.missingFileTitle') : t('smartTable.source.parseFailedTitle')}
              </p>
              <p className='st-source-banner-text'>
                {missingFile
                  ? t('smartTable.source.missingFileDesc', { file: object?.sourceFile ?? '—' })
                  : t('smartTable.source.parseFailedDesc')}
              </p>
              <div className='st-source-banner-actions'>
                {sourceTarget ? (
                  <Button
                    size='xs'
                    variant='secondary'
                    icon={FileCode2}
                    data-testid='source-table-error-source'
                    onClick={handleOpenSource}
                    className='st-btn'
                  >
                    {t('smartTable.source.openSource')}
                  </Button>
                ) : null}
                <Button
                  size='xs'
                  variant='ghost'
                  icon={X}
                  data-testid='source-table-error-close'
                  onClick={onClose}
                  className='st-btn st-btn-ghost'
                >
                  {t('smartTable.source.close')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : model ? (
        <>
          <div className='st-source-body thin-scroll'>
            {readonly ? (
              <div className='st-source-banner is-warn' data-testid='source-table-readonly' role='status'>
                <Lock className='h-3.5 w-3.5' aria-hidden='true' />
                <div className='min-w-0'>
                  <p className='st-source-banner-title'>{t('smartTable.source.readonlyTitle')}</p>
                  <p className='st-source-banner-text'>{t('smartTable.source.readonlyBody')}</p>
                  {model.readonlyReasons.length > 0 ? (
                    <>
                      <p className='st-source-reasons-label'>{t('smartTable.source.reasonsTitle')}</p>
                      <ul className='st-source-reasons' data-testid='source-table-reasons'>
                        {model.readonlyReasons.map((reason, index) => (
                          <li key={reason + '-' + index} data-testid={`source-table-reason-${index}`}>
                            {reason}
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                  <p className='st-source-readonly-hint'>{t('smartTable.source.readonlyHint')}</p>
                </div>
              </div>
            ) : null}

            <div className='st-source-toolbar'>
              {legend}
              <div className='st-source-toolbar-actions'>
                {editableTable ? (
                  <Button
                    size='xs'
                    variant='ghost'
                    icon={RotateCcw}
                    data-testid='source-table-reset'
                    disabled={!canReset}
                    title={resetTitle}
                    onClick={handleReset}
                    className='st-btn st-btn-ghost'
                  >
                    {t('smartTable.source.reset')}
                  </Button>
                ) : null}
                <ToolSwitch
                  checked={activeLocal.highlightEnabled}
                  onChange={handleHighlightToggle}
                  label={t('smartTable.source.autoHighlight')}
                  title={t('smartTable.source.autoHighlightTitle')}
                  testId='source-table-highlight-toggle'
                  disabled={!editableTable || locked}
                />
              </div>
            </div>

            {needsDirectionConfirm ? (
              <div
                className='st-source-banner is-warn st-source-direction-confirm'
                data-testid='source-table-direction-confirm'
                role='alert'
              >
                <AlertTriangle className='h-3.5 w-3.5' aria-hidden='true' />
                <div className='min-w-0 flex-1'>
                  <p className='st-source-banner-title'>
                    {t('smartTable.source.directionConfirmTitle', { n: requiredDirectionConfirmations.length })}
                  </p>
                  <p className='st-source-banner-text'>{t('smartTable.source.directionConfirmBody')}</p>
                  <ul className='st-source-confirm-list'>
                    {requiredDirectionConfirmations.map((entry) => {
                      const headerLabel = entry.header || t('smartTable.source.columnN', { n: entry.column + 1 });
                      const proposedLabel = directionLabelOf(t, entry.proposed);
                      return (
                        <li
                          key={entry.column}
                          className='st-source-confirm-row'
                          data-testid={`source-table-direction-confirm-row-${entry.column}`}
                          data-column={entry.column}
                          data-proposed={entry.proposed}
                        >
                          <div className='st-source-confirm-info'>
                            <span className='st-source-confirm-header'>{headerLabel}</span>
                            <span className='st-source-confirm-reason'>{entry.reason}</span>
                          </div>
                          <Button
                            size='xs'
                            variant='secondary'
                            icon={Check}
                            data-testid={`source-table-confirm-direction-${entry.column}`}
                            data-direction={entry.proposed}
                            disabled={locked}
                            title={
                              locked
                                ? t('smartTable.source.applyHintBusy')
                                : t('smartTable.source.confirmDirectionTitle', {
                                    header: headerLabel,
                                    direction: proposedLabel,
                                  })
                            }
                            onClick={() => handleConfirmDirection(entry.column)}
                            className='st-btn'
                          >
                            {t('smartTable.source.confirmDirection', { direction: proposedLabel })}
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                  <p className='st-source-hint'>{t('smartTable.source.directionConfirmHint')}</p>
                </div>
              </div>
            ) : null}

            <div className='st-source-grid-wrap thin-scroll'>
              <div
                className='st-source-grid'
                role='table'
                aria-label={t('smartTable.source.gridAria')}
                data-testid='source-table-grid'
                data-editable={editableTable ? 'true' : 'false'}
                data-columns={colCount}
                data-rows={model.rows.length}
                data-data-rows={dataRows.length}
                style={gridStyle}
              >
                {headerRows.length > 0 ? (
                  headerRows.map((row) => {
                    const isControl = row.index === lastHeaderRowIndex;
                    return (
                      <div key={`h-${row.index}`} role='row' className='st-source-row' data-header-row={row.index}>
                        {Array.from({ length: colCount }, (_, col) => {
                          const cell = row.cells.find((item) => item.col === col) ?? null;
                          const cellLabel = cell ? cell.value || cell.raw.trim() : '';
                          const unsupported = cell?.kind === 'unsupported';
                          return (
                            <div
                              key={col}
                              role='columnheader'
                              className={cn('st-source-hcell', isControl && 'is-control')}
                              data-col={col}
                            >
                              <span
                                className='st-source-hlabel'
                                data-testid={`source-table-header-${row.index}-${col}`}
                                title={cell?.renderError ?? undefined}
                              >
                                {cellLabel === '' ? t('smartTable.source.columnN', { n: col + 1 }) : cellLabel}
                                {unsupported ? (
                                  <AlertTriangle className='h-3 w-3' aria-label={t('smartTable.source.cellUnsupported')} />
                                ) : null}
                                {isControl && pendingConfirmColumns.has(col) ? (
                                  <span title={columnInfo[col].directionReason}>
                                    <AlertTriangle className='h-3 w-3' aria-label={t('smartTable.source.directionUncertain')} />
                                  </span>
                                ) : null}
                              </span>
                              {isControl ? renderDirectionSelect(col) : null}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })
                ) : (
                  <div role='row' className='st-source-row' data-header-row='synthetic'>
                    {Array.from({ length: colCount }, (_, col) => (
                      <div key={col} role='columnheader' className='st-source-hcell is-control' data-col={col}>
                        <span className='st-source-hlabel' data-testid={`source-table-header-synthetic-${col}`}>
                          {columnInfo[col].headerText || t('smartTable.source.columnN', { n: col + 1 })}
                        </span>
                        {renderDirectionSelect(col)}
                      </div>
                    ))}
                  </div>
                )}
                {dataRows.length === 0 ? (
                  <div className='st-source-empty' data-testid='source-table-empty' style={{ gridColumn: '1 / -1' }}>
                    <span>{t('smartTable.source.emptyTable')}</span>
                    <span className='st-source-empty-hint'>{t('smartTable.source.emptyTableHint')}</span>
                  </div>
                ) : (
                  dataRows.map((row) => (
                    <div key={`d-${row.index}`} role='row' className='st-source-row' data-row={row.index}>
                      {Array.from({ length: colCount }, (_, col) => renderDataCell(row, col))}
                    </div>
                  ))
                )}
              </div>
            </div>

            <section className='st-source-panel' data-testid='source-table-plan' aria-label={t('smartTable.source.planTitle')}>
              <div className='st-source-panel-head'>
                <Sparkles className='st-source-panel-icon h-3.5 w-3.5' aria-hidden='true' />
                <span>{t('smartTable.source.planTitle')}</span>
                <span
                  className={cn('st-source-plan-summary', !plan && 'is-empty')}
                  data-testid='source-table-plan-summary'
                  data-edited-cells={editedCellCount}
                  data-highlight-changes={highlightChangeCount}
                  data-patches={patchCount}
                >
                  {planSummaryText}
                </span>
                {patchChip ? (
                  <span className='st-source-plan-chip' data-testid='source-table-patch-count'>
                    {patchChip}
                  </span>
                ) : null}
              </div>
              {editableTable ? (
                <p className='st-source-hint'>{t('smartTable.source.livePreviewHint')}</p>
              ) : null}
              {planWarnings.length > 0 ? (
                <ul className='st-source-warnings' data-testid='source-table-warnings'>
                  {planWarnings.map((warning, index) => (
                    <li key={index}>{warning}</li>
                  ))}
                </ul>
              ) : null}
              {editableTable && plan ? (
                <div className='st-source-changes' data-testid='source-table-changes' aria-label={t('smartTable.source.changesTitle')}>
                  {plan.tableEdit.changedCells.length > 0 ? (
                    <div className='st-source-changes-group'>
                      <div className='st-source-changes-title'>
                        {t('smartTable.source.changedCellsTitle')}
                        <span>({plan.tableEdit.changedCells.length})</span>
                      </div>
                      <ul className='st-source-change-list'>
                        {plan.tableEdit.changedCells.map((change) => (
                          <li
                            key={`v-${change.row}-${change.column}`}
                            data-testid={`source-table-change-${change.row}-${change.column}`}
                            className='st-source-change'
                          >
                            <span className='st-source-change-pos'>
                              {t('smartTable.source.cellPosition', { row: change.row, column: change.column + 1 })}
                            </span>
                            <span className='st-source-change-before'>{change.before || '—'}</span>
                            <span className='st-source-change-arrow' aria-hidden='true'>→</span>
                            <span className='st-source-change-after'>{change.after || '—'}</span>
                            <code className='st-source-code' title={t('smartTable.source.renderedAria')}>
                              {change.rendered.trim() || '∅'}
                            </code>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {plan.tableEdit.highlightChanges.length > 0 ? (
                    <div className='st-source-changes-group'>
                      <div className='st-source-changes-title'>
                        {t('smartTable.source.highlightChangesTitle')}
                        <span>({plan.tableEdit.highlightChanges.length})</span>
                      </div>
                      <ul className='st-source-change-list'>
                        {plan.tableEdit.highlightChanges.map((change) => (
                          <li
                            key={`h-${change.row}-${change.column}`}
                            data-testid={`source-table-highlight-change-${change.row}-${change.column}`}
                            className='st-source-change'
                          >
                            <span className='st-source-change-pos'>
                              {t('smartTable.source.cellPosition', { row: change.row, column: change.column + 1 })}
                            </span>
                            <span className='st-source-change-before'>{markLabelOf(t, change.before)}</span>
                            <span className='st-source-change-arrow' aria-hidden='true'>→</span>
                            <span className='st-source-change-after'>{markLabelOf(t, change.after)}</span>
                            <code className='st-source-code' title={t('smartTable.source.renderedAria')}>
                              {change.rendered.trim() || '—'}
                            </code>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </section>

            {showValidation ? (
              <section
                className='st-source-panel'
                data-testid='source-table-validation'
                data-phase={pending ? 'pending' : 'done'}
                data-status={validation?.status ?? ''}
                data-compile-ok={compileOk ? 'true' : 'false'}
                data-stale={stale ? 'true' : 'false'}
                aria-label={t('smartTable.source.validationTitle')}
              >
                <div className='st-source-panel-head'>
                  {pending ? (
                    <LoaderCircle className='st-source-panel-icon h-3.5 w-3.5 animate-spin' aria-hidden='true' />
                  ) : (
                    <Sparkles className='st-source-panel-icon h-3.5 w-3.5' aria-hidden='true' />
                  )}
                  <span>{t('smartTable.source.validationTitle')}</span>
                  {pending ? (
                    <span className='st-source-status is-partial' data-testid='source-table-trial-status'>
                      {t('smartTable.source.trialRunningShort')}
                    </span>
                  ) : validation ? (
                    <span
                      className={cn('st-source-status', `is-${validation.status}`)}
                      data-testid='source-table-trial-status'
                      data-status={validation.status}
                    >
                      {statusLabelOf(t, validation.status)}
                    </span>
                  ) : null}
                  {trial && !pending ? (
                    <span
                      className={cn('st-source-candidate', !compileOk && 'is-fail')}
                      data-testid='source-table-candidate'
                      data-candidate-ready={compileOk ? 'true' : 'false'}
                    >
                      {compileOk ? (
                        <CircleCheck className='h-3 w-3' aria-hidden='true' />
                      ) : (
                        <CircleAlert className='h-3 w-3' aria-hidden='true' />
                      )}
                      {compileOk ? t('smartTable.source.candidateReady') : t('smartTable.source.candidateFailed')}
                    </span>
                  ) : null}
                </div>
                {pending ? (
                  <>
                    <p className='st-source-hint' data-testid='source-table-trial-pending'>
                      {t('smartTable.source.trialRunning')}
                    </p>
                    <p className='st-source-hint'>{t('smartTable.source.trialRunningHint')}</p>
                  </>
                ) : null}
                {trial && !pending ? (
                  <>
                    {validation?.summary ? (
                      <p className='st-source-validation-summary' data-testid='source-table-validation-summary'>
                        {validation.summary}
                      </p>
                    ) : null}
                    <p className='st-source-hint'>{t('smartTable.source.candidateNotApplied')}</p>
                    {stale ? (
                      <div className='st-source-banner is-warn' data-testid='source-table-stale' role='alert'>
                        <AlertTriangle className='h-3.5 w-3.5' aria-hidden='true' />
                        <span>{t('smartTable.source.stale')}</span>
                      </div>
                    ) : null}
                    {checks.length > 0 ? (
                      <div className='st-source-changes-group' data-testid='source-table-checks'>
                        <div className='st-source-changes-title'>
                          {t('smartTable.source.checksTitle')}
                          <span>({checks.length})</span>
                        </div>
                        <ul className='st-source-checks'>
                          {checks.map((check) => {
                            const beforeText = check.before === undefined || check.before === null ? '—' : String(check.before);
                            const afterText = check.after === undefined || check.after === null ? '—' : String(check.after);
                            const hasDelta =
                              (check.before !== undefined && check.before !== null) ||
                              (check.after !== undefined && check.after !== null);
                            return (
                              <li
                                key={check.id}
                                data-testid={`source-table-check-${check.id}`}
                                data-check-status={check.status}
                                className={cn('st-source-check', `is-${check.status}`)}
                              >
                                <CheckStatusIcon status={check.status} />
                                <div className='st-source-check-body'>
                                  <div className='st-source-check-line'>
                                    <span className='st-source-check-label'>{check.label}</span>
                                    <span className='st-source-check-status'>
                                      {t(CHECK_STATUS_KEYS[check.status] ?? 'smartTable.source.checkStatus.unknown')}
                                    </span>
                                    {hasDelta ? (
                                      <span
                                        className='st-source-check-delta'
                                        title={t('smartTable.source.before') + ': ' + beforeText + ' → ' + t('smartTable.source.after') + ': ' + afterText}
                                      >
                                        {beforeText} → {afterText}
                                      </span>
                                    ) : null}
                                  </div>
                                  {check.detail ? <div className='st-source-check-detail'>{check.detail}</div> : null}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ) : null}
                    {hasDiagnostics ? (
                      <div className='st-source-diags' data-testid='source-table-diagnostics'>
                        {newErrors.length > 0 ? (
                          <div className='st-source-diag is-error' data-testid='source-table-new-errors'>
                            <span>{t('smartTable.source.newErrors', { n: newErrors.length })}</span>
                            <span className='st-source-diag-msg' title={newErrors[0]?.message}>
                              {newErrors[0]?.message ?? ''}
                            </span>
                          </div>
                        ) : null}
                        {newWarnings.length > 0 ? (
                          <div className='st-source-diag is-warn' data-testid='source-table-new-warnings'>
                            <span>{t('smartTable.source.newWarnings', { n: newWarnings.length })}</span>
                            <span className='st-source-diag-msg' title={newWarnings[0]?.message}>
                              {newWarnings[0]?.message ?? ''}
                            </span>
                          </div>
                        ) : null}
                        {newOverfull.length > 0 ? (
                          <div className='st-source-diag' data-testid='source-table-new-overfull'>
                            {t('smartTable.source.newOverfull', { n: newOverfull.length })}
                          </div>
                        ) : null}
                        {newUndefined.length > 0 ? (
                          <div className='st-source-diag' data-testid='source-table-new-undefined'>
                            {t('smartTable.source.newUndefined', { n: newUndefined.length })}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {notes.length > 0 ? (
                      <div className='st-source-changes-group' data-testid='source-table-notes'>
                        <div className='st-source-changes-title'>{t('smartTable.source.notesTitle')}</div>
                        <ul className='st-source-change-list'>
                          {notes.map((note, index) => (
                            <li key={index} className='st-source-change'>
                              {note}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </section>
            ) : null}
          </div>

          <footer className='st-source-foot'>
            {hintText ? (
              <p
                className={cn(
                  'st-source-foot-hint',
                  hintTone === 'ok' && 'is-ready',
                  hintTone === 'warn' && 'is-warn',
                  hintTone === 'danger' && 'is-danger',
                )}
                data-testid='source-table-apply-hint'
                data-apply-state={applyState}
              >
                {hintText}
              </p>
            ) : null}
            <div className='st-source-foot-actions'>
              <Button
                size='sm'
                variant='primary'
                icon={Play}
                loading={pending}
                data-testid='source-table-trial'
                disabled={!canTrial}
                title={trialTitle}
                onClick={handleTrial}
                className='st-btn st-btn-primary'
              >
                {pending ? t('smartTable.source.trialRunningShort') : t('smartTable.source.trial')}
              </Button>
              <Button
                size='sm'
                variant='secondary'
                icon={Check}
                loading={busyFlag}
                data-testid='source-table-apply'
                data-apply-state={applyState}
                disabled={!canApply}
                title={applyButtonTitle}
                onClick={handleApply}
                className='st-btn'
              >
                {t('smartTable.source.apply')}
              </Button>
              <Button
                size='sm'
                variant='ghost'
                icon={X}
                data-testid='source-table-cancel'
                disabled={!canCancel}
                title={cancelTitle}
                onClick={handleCancel}
                className='st-btn st-btn-ghost'
              >
                {t('smartTable.source.cancelTrial')}
              </Button>
            </div>
          </footer>
        </>
      ) : null}
    </section>
  );
}

export default SourceTableEditor;

