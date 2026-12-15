import { useMemo } from 'react';
import {
  AlertTriangle,
  Crosshair,
  Info,
  LoaderCircle,
  Play,
  Redo2,
  RotateCcw,
  SlidersHorizontal,
  Table2,
  Undo2,
  X,
} from 'lucide-react';
import type { DocumentObjectMap, MappedFloatGeometry, TemplateProfile } from '@shared/visualContracts';
import { Button } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import {
  WIDTH_PRESETS,
  canEditCaption,
  canEditCentering,
  canEditLayout,
  canEditPlacement,
  changedDraftFields,
  confidenceLabel,
  createDraftForObject,
  describeIntent,
  draftToIntent,
  draftWithCaption,
  draftWithCentering,
  draftWithLayout,
  draftWithPlacement,
  draftWithWidth,
  getObjectCurrentValues,
  getWidthCapability,
  isLowConfidence,
  isPlausibleWidthExpression,
  layoutModeLabel,
  manualWarningKind,
  objectDisplayName,
  placementOptions,
  placementToSelectValue,
  plainLatexPreview,
  resolvePomObject,
  templateNotes,
  type LayoutDraft,
  type ObjectCurrentValues,
} from '@/lib/visual/intent';
import type { LayoutPlan } from '@/lib/visual/patches';
import { ObjectPicker } from './ObjectPicker';
import { ConfidenceBadge, ObjectTypeIcon, formatPercent, formatPt, formatRect } from './visualUi';

export interface PaperLayoutInspectorProps {
  map: DocumentObjectMap;
  selectedObjectId: string | null;
  selectedMapped: MappedFloatGeometry | null;
  current: ObjectCurrentValues | null;
  draft: LayoutDraft | null;
  plan: LayoutPlan | null;
  /** Trial / apply / undo / redo in flight (fields are locked). */
  busy: boolean;
  /** Candidate trial compile is streaming. */
  trialPending: boolean;
  /** Render undo/redo in the header (kept single-instance with TrialPanel). */
  historyVisible: boolean;
  historyBusy: boolean;
  onSelectObject: (objectId: string) => void;
  onClose: () => void;
  onOpenSource: () => void;
  onOpenTable: () => void;
  onDraftChange: (draft: LayoutDraft) => void;
  onResetDraft: () => void;
  onStartTrial: () => void;
  onClearTarget: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

/** On-demand layout inspector: object picker, selected object properties, intent & trial. */
export function PaperLayoutInspector({
  map,
  selectedObjectId,
  selectedMapped,
  current,
  draft,
  plan,
  busy,
  trialPending,
  historyVisible,
  historyBusy,
  onSelectObject,
  onClose,
  onOpenSource,
  onOpenTable,
  onDraftChange,
  onResetDraft,
  onStartTrial,
  onClearTarget,
  onUndo,
  onRedo,
}: PaperLayoutInspectorProps) {
  const { t } = useI18n();
  const template: TemplateProfile = map.template ?? map.model?.template;
  const editingDisabled = busy || trialPending;
  const mappedCount = (map.objects ?? []).filter((item) => item.mapped).length;
  const unmappedCount = (map.objects ?? []).length - mappedCount;

  const pom = resolvePomObject(map, selectedMapped);
  const fields = current && draft ? changedDraftFields(draft, current) : [];
  const hasSelection = Boolean(selectedMapped && current && draft);
  const manualKind = manualWarningKind(selectedMapped);

  const liveIntent = useMemo(() => {
    if (!draft || !current) return null;
    return draftToIntent(draft, map, current, t);
  }, [current, draft, map, t]);
  const summary = useMemo(() => {
    if (!liveIntent || !current) return null;
    return describeIntent(liveIntent, current, map, t);
  }, [current, liveIntent, map, t]);

  const templateLines = useMemo(() => (template ? templateNotes(template, t) : []), [t, template]);
  const planViolations = plan?.violations ?? [];
  const planWarnings = plan?.warnings ?? [];
  const planError = plan?.error ?? null;
  const patchesCount = plan?.patches.length ?? 0;
  const localViolations = useMemo(() => {
    if (!draft || !current) return [];
    const out: string[] = [];
    if (draft.widthExpression !== null && !isPlausibleWidthExpression(draft.widthExpression)) {
      out.push(t('visual.inspector.widthInvalid'));
    }
    if (draft.target.kind !== 'keep' && !draft.target.anchor && (draft.target.kind === 'paragraph' || draft.target.kind === 'section')) {
      out.push(t('visual.inspector.targetMissingAnchor'));
    }
    return out;
  }, [current, draft, t]);
  const violations = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const message of [...localViolations, ...planViolations]) {
      const text = (message ?? '').trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      out.push(text);
    }
    return out;
  }, [localViolations, planViolations]);
  const warnings = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const message of [...planWarnings, ...(selectedMapped?.warnings ?? [])]) {
      const text = (message ?? '').trim();
      if (!text || seen.has(text) || violations.includes(text)) continue;
      seen.add(text);
      out.push(text);
    }
    return out;
  }, [planWarnings, selectedMapped?.warnings, violations]);

  const trialBusy = busy || trialPending;
  const trialDisabled =
    trialBusy ||
    !hasSelection ||
    fields.length === 0 ||
    Boolean(planError) ||
    violations.length > 0 ||
    patchesCount === 0 ||
    Boolean(plan?.noop);
  const trialDisabledReason = trialBusy
    ? t('visual.inspector.applyBlocked')
    : !hasSelection
      ? t('visual.inspector.noSelection')
      : fields.length === 0
        ? t('visual.inspector.noChanges')
        : violations.length > 0
          ? t('visual.inspector.trialBlockedViolations')
          : planError
            ? planError
            : t('visual.inspector.noChanges');

  const widthCap = current ? getWidthCapability(current, template) : { editable: false, reasonKey: 'visual.inspector.widthDisabledTable' as const };
  const captionEditable = Boolean(current && canEditCaption(current));
  const centeringEditable = Boolean(current && canEditCentering(current, template));
  const placementEditable = Boolean(current && canEditPlacement(current, template));
  const layoutEditable = Boolean(current && canEditLayout(current));
  const placements = current ? placementOptions(current, template) : [];
  const tableWarnings = (selectedMapped?.warnings ?? []).filter((warning) => /overfull|overflow|column|width|超|溢出/i.test(warning));
  const tableOverfullRatio =
    selectedMapped?.type === 'table' &&
    ((selectedMapped.measured.widthRatio ?? 0) > 1.02 ||
      (selectedMapped.measured.columnSpanRatio ?? 0) > 1.02);

  const captionValue = draft && current ? draft.caption ?? current.currentCaption : '';
  const widthValue = draft && current ? draft.widthExpression ?? current.currentWidthExpression : '';
  const layoutValue = draft && current ? (draft.layout === 'preserve' ? current.currentLayout : draft.layout) : 'single';
  const centeringValue = draft && current ? draft.centering ?? current.currentCentering : false;
  const placementValue = draft && current ? placementToSelectValue(draft, current) : '__preserve__';
  const label = pom?.label?.name ?? selectedMapped?.label ?? '';
  const envName = pom?.envName ?? selectedMapped?.envName ?? '';
  const imagePath = pom?.image?.path ?? selectedMapped?.imagePath ?? '';
  const sourceRange = pom?.range ?? selectedMapped?.sourceRange;
  const hasTableTabular = Boolean(selectedMapped?.type === 'table' && (selectedMapped.tabular || pom?.tabular));
  const canOpenTable = hasTableTabular && template.allowTableEdit;
  const tableComplex = Boolean(selectedMapped?.tabular?.complex || pom?.tabular?.complex);
  const tabularReasons = selectedMapped?.tabular?.complexReasons ?? pom?.tabular?.complexReasons ?? [];

  const patched = (next: LayoutDraft) => onDraftChange(next);

  return (
    <aside className="vis-inspector" data-testid="layout-inspector" aria-label={t('visual.inspector.title')}>
      <div className="vis-insp-head">
        <div className="vis-insp-title">
          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t('visual.inspector.title')}</span>
        </div>
        {historyVisible ? (
          <>
            <button
              type="button"
              className="vis-icon-btn"
              data-testid="layout-undo"
              title={t('visual.inspector.undoTitle')}
              aria-label={t('visual.inspector.undo')}
              disabled={historyBusy}
              onClick={onUndo}
            >
              <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              className="vis-icon-btn"
              data-testid="layout-redo"
              title={t('visual.inspector.redoTitle')}
              aria-label={t('visual.inspector.redo')}
              disabled={historyBusy}
              onClick={onRedo}
            >
              <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </>
        ) : null}
        <button
          type="button"
          className="vis-icon-btn"
          data-testid="layout-inspector-close"
          title={t('visual.inspector.close')}
          aria-label={t('visual.inspector.close')}
          onClick={onClose}
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <div className="vis-insp-scroll">
        <ObjectPicker map={map} selectedObjectId={selectedObjectId} onSelect={onSelectObject} />

        {!hasSelection || !selectedMapped || !current || !draft ? (
          <>
            <div className="vis-notice is-info" data-testid="layout-selection-hint">
              <Info className="h-3.5 w-3.5" aria-hidden="true" />
              <div>
                <strong>{t('visual.inspector.noSelection')}</strong>
                <div className="mt-0.5">{t('visual.inspector.noSelectionHint')}</div>
              </div>
            </div>
            {unmappedCount > 0 ? (
              <div className="vis-notice is-warn" data-testid="layout-unmapped-hint">
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                <div>{t('visual.inspector.unmappedHint', { count: unmappedCount })}</div>
              </div>
            ) : null}
          </>
        ) : (
          <>
            <section className="vis-section" data-testid="layout-selected-header">
              <div className="vis-section-body">
                <div className="vis-object-summary">
                  <div className="vis-object-title-row">
                    <span className="vis-object-icon">
                      <ObjectTypeIcon type={selectedMapped.type} />
                    </span>
                    <span className="vis-object-name">
                      <span data-testid="layout-selected-name">{objectDisplayName(selectedMapped, pom, t)}</span>
                    </span>
                    <span className="vis-badge">{envName || (selectedMapped.type === 'table' ? 'table' : 'figure')}</span>
                  </div>
                  <div className="vis-intent-meta">
                    <ConfidenceBadge mapped={selectedMapped} />
                    <span className="vis-badge">{t('visual.inspector.method')}: {selectedMapped.method}</span>
                    {label ? <span className="vis-badge is-accent" data-testid="layout-prop-label">{label}</span> : null}
                  </div>
                  <dl className="vis-kv-grid">
                    <dt>{t('visual.inspector.source')}</dt>
                    <dd className="vis-kv-mono">
                      {selectedMapped.sourceFile}:{selectedMapped.sourceRange.startLine}
                      {sourceRange && sourceRange.endLine > sourceRange.startLine ? '–' + sourceRange.endLine : ''}
                    </dd>
                    <dt>{t('visual.inspector.page')}</dt>
                    <dd>{t('visual.inspector.pageOf', { page: selectedMapped.page, total: map.pageCount })}</dd>
                    <dt>{t('visual.inspector.rect')}</dt>
                    <dd className="vis-kv-mono" data-testid="layout-prop-rect">{formatRect(selectedMapped.rect)}</dd>
                  </dl>
                  <div className="vis-insp-actions">
                    <Button
                      size="xs"
                      variant="secondary"
                      icon={Crosshair}
                      data-testid="layout-source-open"
                      onClick={onOpenSource}
                      title={t('visual.inspector.sourceOpenTitle')}
                    >
                      {t('visual.inspector.sourceOpen')}
                    </Button>
                    <span className="vis-grow" />
                    <span className="vis-hint">{selectedMapped.mapped ? t('visual.inspector.manualSelectHintShort') : t('visual.inspector.objectUnmapped')}</span>
                  </div>
                </div>
                {manualKind ? (
                  <div className="vis-notice is-warn" data-testid="layout-manual-warning" data-warning-kind={manualKind}>
                    <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                    <div>
                      {manualKind === 'unmapped'
                        ? t('visual.inspector.manualWarningUnmapped')
                        : t('visual.inspector.manualWarning')}
                      <div className="mt-0.5 text-muted">{t('visual.inspector.manualWarningHint')}</div>
                    </div>
                  </div>
                ) : null}
                {selectedMapped.warnings?.length ? (
                  <div className="vis-notice is-warn" data-testid="layout-map-warnings">
                    <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                    <div>
                      <strong>{t('visual.inspector.warnings')}</strong>
                      <ul>
                        {selectedMapped.warnings.map((warning, index) => (
                          <li key={index}>{warning}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                ) : null}
              </div>
            </section>

            <section className="vis-section" data-testid="layout-actual-geometry">
              <div className="vis-section-head">
                {t('visual.inspector.actualGeometry')}
                <span className="vis-section-meta">{t('visual.inspector.actualPage', { page: selectedMapped.page })}</span>
              </div>
              <div className="vis-section-body">
                <div className="vis-geom-grid">
                  <div className="vis-geom-cell">
                    <dt>{t('visual.inspector.actualSize')}</dt>
                    <dd className="vis-mono">{formatPt(selectedMapped.rect.width)} × {formatPt(selectedMapped.rect.height)} pt</dd>
                  </div>
                  <div className="vis-geom-cell">
                    <dt>{t('visual.inspector.column')}</dt>
                    <dd data-testid="layout-prop-column">{layoutModeLabel(selectedMapped.column === 'double' ? 'double' : selectedMapped.sourceColumns, t)}</dd>
                  </div>
                  <div className="vis-geom-cell">
                    <dt>{t('visual.inspector.actualWidthRatio')}</dt>
                    <dd>{formatPercent(selectedMapped.measured.widthRatio)}</dd>
                  </div>
                  <div className="vis-geom-cell">
                    <dt>{t('visual.inspector.actualColumnSpan')}</dt>
                    <dd>{formatPercent(selectedMapped.measured.columnSpanRatio)}</dd>
                  </div>
                </div>
                <p className="vis-hint">
                  {t('visual.inspector.actualSummary', {
                    page: selectedMapped.page,
                    column: layoutModeLabel(selectedMapped.column === 'double' ? 'double' : selectedMapped.sourceColumns, t),
                    w: formatPt(selectedMapped.measured.bodyWidth ?? selectedMapped.rect.width),
                    h: formatPt(selectedMapped.measured.bodyHeight ?? selectedMapped.rect.height),
                    ratio: formatPercent(selectedMapped.measured.widthRatio),
                  })}
                </p>
                {selectedMapped.type === 'table' && (tableOverfullRatio || tableWarnings.length > 0) ? (
                  <div className="vis-notice is-warn" data-testid="layout-table-overfull">
                    <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                    <div>
                      <strong>{t('visual.inspector.tableOverfullTitle')}</strong>
                      <div className="mt-0.5">{t('visual.inspector.tableOverfullGeneric')}</div>
                      {tableWarnings.length > 0 ? (
                        <ul>
                          {tableWarnings.map((warning, index) => (
                            <li key={index}>{warning}</li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            </section>

            <section className="vis-section" data-testid="layout-properties">
              <div className="vis-section-head">
                {t('visual.inspector.properties')}
                <span className="vis-section-meta">{selectedMapped.type === 'table' ? t('visual.object.table') : t('visual.object.figure')}</span>
              </div>
              <div className="vis-section-body">
                {selectedMapped.type === 'figure' ? (
                  <div className="vis-field">
                    <div className="vis-field-label-row">
                      <span className="vis-field-label">{t('visual.inspector.imagePath')}</span>
                      <span className="vis-field-badge">{t('visual.inspector.readonly')}</span>
                    </div>
                    <code className="vis-readonly-value" data-testid="layout-prop-image">{imagePath || '—'}</code>
                  </div>
                ) : null}

                <div className="vis-field">
                  <div className="vis-field-label-row">
                    <label className="vis-field-label" htmlFor="vis-caption-input">{t('visual.inspector.caption')}</label>
                    <span className="vis-field-badge">{t('visual.inspector.rawLatex')}</span>
                  </div>
                  <textarea
                    id="vis-caption-input"
                    className={cn('vis-textarea vis-mono', !captionEditable && 'opacity-60')}
                    data-testid="layout-caption-input"
                    value={captionValue}
                    disabled={editingDisabled || !captionEditable}
                    spellCheck={false}
                    placeholder={t('visual.inspector.captionPlaceholder')}
                    onChange={(event) => patched(draftWithCaption(draft, current, event.target.value))}
                    rows={3}
                  />
                  <div className="vis-caption-preview" data-testid="layout-caption-preview">
                    {plainLatexPreview(captionValue) || t('visual.inspector.captionEmpty')}
                  </div>
                  {!captionEditable ? (
                    <p className="vis-field-hint is-warn">{t('visual.inspector.captionDisabled')}</p>
                  ) : (
                    <p className="vis-field-hint">{t('visual.inspector.captionHint')}</p>
                  )}
                </div>

                {selectedMapped.type === 'figure' ? (
                  <div className="vis-field">
                    <div className="vis-field-label-row">
                      <label className="vis-field-label" htmlFor="vis-width-input">{t('visual.inspector.width')}</label>
                      <span className="vis-field-badge">{t('visual.inspector.current')}: {current.currentWidthExpression || t('visual.inspector.widthNotSet')}</span>
                    </div>
                    <input
                      id="vis-width-input"
                      type="text"
                      className="vis-input vis-mono"
                      data-testid="layout-width-input"
                      value={widthValue}
                      disabled={editingDisabled || !widthCap.editable}
                      spellCheck={false}
                      placeholder={t('visual.inspector.widthPlaceholder')}
                      onChange={(event) => patched(draftWithWidth(draft, current, event.target.value))}
                    />
                    <div className="vis-presets" aria-label={t('visual.inspector.widthPresets')}>
                      {WIDTH_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          className={cn(
                            'vis-preset-btn',
                            (draft.widthExpression ?? current.currentWidthExpression) === preset.expression && 'is-active',
                          )}
                          data-testid={'layout-width-preset-' + preset.id}
                          disabled={editingDisabled || !widthCap.editable}
                          title={preset.expression}
                          onClick={() => patched(draftWithWidth(draft, current, preset.expression))}
                        >
                          {preset.expression}
                        </button>
                      ))}
                    </div>
                    {!widthCap.editable && widthCap.reasonKey ? (
                      <p className="vis-field-hint is-warn" data-testid="layout-width-disabled-reason">{t(widthCap.reasonKey)}</p>
                    ) : (
                      <p className="vis-field-hint">{t('visual.inspector.widthHint')}</p>
                    )}
                  </div>
                ) : null}

                <div className="vis-field">
                  <div className="vis-field-label-row">
                    <span className="vis-field-label">{t('visual.inspector.layout')}</span>
                    <span className="vis-field-badge">{t('visual.inspector.current')}: {envName || (current.currentLayout === 'double' ? 'figure*' : 'figure')}</span>
                  </div>
                  <div className="vis-seg" data-testid="layout-prop-layout" role="group" aria-label={t('visual.inspector.layout')}>
                    <button
                      type="button"
                      className={cn('vis-seg-btn', layoutValue === 'single' && 'is-active')}
                      data-testid="layout-prop-layout-single"
                      aria-pressed={layoutValue === 'single'}
                      disabled={editingDisabled || !layoutEditable}
                      onClick={() => patched(draftWithLayout(draft, current, 'single'))}
                    >
                      {t('visual.inspector.layoutSingle')}
                    </button>
                    <button
                      type="button"
                      className={cn('vis-seg-btn', layoutValue === 'double' && 'is-active')}
                      data-testid="layout-prop-layout-double"
                      aria-pressed={layoutValue === 'double'}
                      disabled={
                        editingDisabled ||
                        !layoutEditable ||
                        (!template.allowStar && current.currentLayout === 'single')
                      }
                      title={!template.allowStar && current.currentLayout === 'single' ? t('visual.inspector.layoutStarDisabled') : undefined}
                      onClick={() => patched(draftWithLayout(draft, current, 'double'))}
                    >
                      {t('visual.inspector.layoutDouble')}
                    </button>
                  </div>
                  {!template.allowStar && current.currentLayout === 'single' ? (
                    <p className="vis-field-hint is-warn">{t('visual.inspector.layoutStarDisabled')}</p>
                  ) : !layoutEditable ? (
                    <p className="vis-field-hint is-warn">{t('visual.inspector.layoutDisabled')}</p>
                  ) : null}
                </div>

                <div className="vis-switch-row">
                  <div>
                    <label className="vis-switch-label" htmlFor="vis-centering-switch">{t('visual.inspector.centering')}</label>
                    {!centeringEditable ? <p className="vis-field-hint is-warn">{t('visual.inspector.centeringDisabled')}</p> : null}
                  </div>
                  <button
                    id="vis-centering-switch"
                    type="button"
                    role="switch"
                    aria-checked={centeringValue}
                    aria-label={t('visual.inspector.centering')}
                    data-testid="layout-prop-centering"
                    disabled={editingDisabled || !centeringEditable}
                    onClick={() => patched(draftWithCentering(draft, current, !centeringValue))}
                    className={cn(
                      'relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full border transition-colors duration-150',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
                      centeringValue ? 'border-accent bg-accent' : 'border-line-strong bg-surface-3',
                      (editingDisabled || !centeringEditable) && 'cursor-not-allowed opacity-50',
                    )}
                  >
                    <span
                      className={cn(
                        'pointer-events-none block h-3 w-3 rounded-full shadow-sm transition-transform duration-150',
                        centeringValue ? 'translate-x-[14px] bg-accent-ink' : 'translate-x-[2px] bg-white',
                      )}
                      aria-hidden="true"
                    />
                  </button>
                </div>

                <div className="vis-field">
                  <div className="vis-field-label-row">
                    <label className="vis-field-label" htmlFor="vis-placement-select">{t('visual.inspector.placement')}</label>
                    <span className="vis-field-badge">{t('visual.inspector.current')}: {current.currentPlacement || t('visual.inspector.placementNone')}</span>
                  </div>
                  <select
                    id="vis-placement-select"
                    className="vis-select"
                    data-testid="layout-prop-placement"
                    value={placementValue}
                    disabled={editingDisabled || !placementEditable}
                    onChange={(event) => patched(draftWithPlacement(draft, current, event.target.value))}
                  >
                    <option value="__preserve__">
                      {current.currentPlacement
                        ? t('visual.inspector.placementPreserve', { current: current.currentPlacement })
                        : t('visual.inspector.placementPreserveEmpty')}
                    </option>
                    {current.currentPlacement ? <option value="__remove__">{t('visual.inspector.placementRemove')}</option> : null}
                    {placements.map((option) => (
                      <option key={option.token} value={option.token}>
                        [{option.token}]{option.token === current.currentPlacement ? ' · ' + t('visual.inspector.current') : ''}
                      </option>
                    ))}
                  </select>
                  {!placementEditable ? (
                    <p className="vis-field-hint is-warn">{t('visual.inspector.placementDisabled')}</p>
                  ) : (
                    <p className="vis-field-hint">{t('visual.inspector.placementHint')}</p>
                  )}
                </div>

                {selectedMapped.type === 'table' ? (
                  <div className="vis-field">
                    <div className="vis-field-label-row">
                      <span className="vis-field-label">{t('visual.inspector.tableSource')}</span>
                      <span className="vis-field-badge">{t('visual.inspector.tableWidthNote')}</span>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={Table2}
                      data-testid="layout-open-table"
                      disabled={editingDisabled || !canOpenTable}
                      title={canOpenTable ? t('visual.inspector.openTableTitle') : t('visual.inspector.openTableDisabled')}
                      onClick={onOpenTable}
                    >
                      {t('visual.inspector.openTable')}
                    </Button>
                    {!canOpenTable ? (
                      <p className="vis-field-hint is-warn" data-testid="layout-open-table-disabled">
                        {hasTableTabular && !template.allowTableEdit
                          ? t('visual.inspector.openTableDisabledTemplate')
                          : t('visual.inspector.openTableDisabled')}
                      </p>
                    ) : tableComplex ? (
                      <p className="vis-field-hint is-warn" data-testid="layout-table-complex">
                        {t('visual.inspector.openTableComplex', { reasons: tabularReasons.join('; ') || t('visual.inspector.openTableComplexShort') })}
                      </p>
                    ) : (
                      <p className="vis-field-hint">{t('visual.inspector.openTableHint')}</p>
                    )}
                  </div>
                ) : null}

                {draft.target.kind !== 'keep' ? (
                  <div className="vis-field">
                    <div className="vis-field-label-row">
                      <span className="vis-field-label">{t('visual.inspector.targetLabel')}</span>
                      <span className="vis-field-badge">{t('visual.inspector.fromDrag')}</span>
                    </div>
                    <div className="vis-notice is-info" data-testid="layout-draft-target">
                      <Info className="h-3.5 w-3.5" aria-hidden="true" />
                      <div className="min-w-0 flex-1">
                        <div>{summary?.targetLabel || draft.reason}</div>
                        <div className="mt-0.5 text-muted">{t('visual.inspector.targetHint')}</div>
                      </div>
                    </div>
                    <div>
                      <Button size="xs" variant="ghost" onClick={onClearTarget} data-testid="layout-clear-target">
                        {t('visual.inspector.resetTarget')}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            </section>

            <section className="vis-section" data-testid="layout-template-notes">
              <div className="vis-section-head">
                {t('visual.inspector.templateNotes')}
                <span className="vis-section-meta">
                  {template?.source === 'eastex-template.md' ? t('visual.inspector.templateSourceFile') : t('visual.inspector.templateSourceDefault')}
                </span>
              </div>
              <div className="vis-section-body">
                <div className="vis-template-head">
                  <span>{template?.name ?? 'default'}</span>
                </div>
                <ul className="vis-note-list">
                  {templateLines.map((line, index) => (
                    <li key={index}>{line}</li>
                  ))}
                </ul>
              </div>
            </section>

            <section className="vis-section" data-testid="layout-intent-section">
              <div className="vis-section-head">
                {t('visual.inspector.intentTitle')}
                <span className="vis-section-meta">{t('visual.inspector.intentChangedCount', { n: fields.length })}</span>
              </div>
              <div className="vis-section-body">
                <div className="vis-intent-summary" data-testid="layout-intent-summary">
                  <div className="vis-intent-title">
                    <span>{summary?.title || t('visual.inspector.noSelection')}</span>
                  </div>
                  {fields.length > 0 ? (
                    <>
                      <div className="vis-intent-detail">{summary?.detail || ''}</div>
                      <div className="vis-intent-meta">
                        {summary?.targetLabel ? <span className="vis-badge is-info" data-testid="layout-intent-target">{summary.targetLabel}</span> : null}
                        {fields.map((field) => (
                          <span key={field} className="vis-badge is-accent">{t(FIELD_KEYS[field])}</span>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="vis-intent-detail">{t('visual.inspector.intentEmpty')}</div>
                  )}
                </div>
                {draft.reasonKind === 'drop' && draft.reason ? (
                  <div className="vis-hint">{t('visual.inspector.dragReason', { reason: draft.reason })}</div>
                ) : null}
                {violations.length > 0 ? (
                  <ul className="vis-error-list" data-testid="layout-template-errors">
                    {violations.map((message, index) => (
                      <li key={index}>{message}</li>
                    ))}
                  </ul>
                ) : null}
                {planError && violations.length === 0 ? (
                  <ul className="vis-error-list" data-testid="layout-template-errors">
                    <li>{planError}</li>
                  </ul>
                ) : null}
                {warnings.length > 0 ? (
                  <ul className="vis-error-list vis-warn-list" data-testid="layout-plan-warnings">
                    {warnings.map((message, index) => (
                      <li key={index}>{message}</li>
                    ))}
                  </ul>
                ) : null}
                {fields.length > 0 && violations.length === 0 && !planError && (plan?.noop || patchesCount === 0) ? (
                  <div className="vis-notice" data-testid="layout-noop-hint">
                    <Info className="h-3.5 w-3.5" aria-hidden="true" />
                    <div>{t('visual.inspector.noopHint')}</div>
                  </div>
                ) : null}
                <p className="vis-hint">{t('visual.inspector.draftNotAppliedHint')}</p>
              </div>
            </section>
          </>
        )}
      </div>

      {hasSelection ? (
        <div className="vis-insp-foot">
          <Button
            size="sm"
            variant="ghost"
            icon={RotateCcw}
            data-testid="layout-reset"
            disabled={editingDisabled || fields.length === 0}
            title={t('visual.inspector.reset')}
            onClick={onResetDraft}
          >
            {t('visual.inspector.resetShort')}
          </Button>
          <span className="vis-grow" />
          <Button
            size="sm"
            variant="primary"
            icon={trialPending || busy ? LoaderCircle : Play}
            loading={trialPending}
            data-testid="layout-trial"
            disabled={trialDisabled}
            title={trialDisabled ? trialDisabledReason : t('visual.inspector.trialTitle')}
            onClick={onStartTrial}
          >
            {trialPending ? t('visual.inspector.trialRunning') : t('visual.inspector.trial')}
          </Button>
        </div>
      ) : null}
    </aside>
  );
}

const FIELD_KEYS: Record<string, string> = {
  caption: 'visual.inspector.fieldCaption',
  width: 'visual.inspector.fieldWidth',
  layout: 'visual.inspector.fieldLayout',
  placement: 'visual.inspector.fieldPlacement',
  centering: 'visual.inspector.fieldCentering',
  target: 'visual.inspector.fieldTarget',
};

export { createDraftForObject, getObjectCurrentValues };
export type { ObjectCurrentValues };
