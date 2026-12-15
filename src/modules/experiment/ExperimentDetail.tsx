import { useCallback, useState } from 'react';
import {
  Activity,
  Copy,
  FileText,
  LoaderCircle,
  Plus,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { Badge, Button, IconButton, Modal, ProgressBar } from '@/components/ui';
import { useI18n } from '@/i18n';
import { formatDateTime } from '@/lib/format';
import { toastSuccess, toastWarning } from '@/store/useToastStore';
import type { Experiment, ExperimentStatus } from '@/types';
import { MetricSection } from './MetricSection';
import { ParamSection } from './ParamSection';
import { EXPERIMENT_STATUSES } from './utils';
import { useExperimentDraft, type NotifyFn } from './useExperimentDraft';

interface ExperimentDetailProps {
  experiment: Experiment;
  updateExperiment: (id: string, patch: Partial<Experiment>) => void;
  notify: NotifyFn;
  onDelete: (experimentId: string, displayName: string) => void;
}

/**
 * Right-hand detail pane for the selected experiment.
 * Rendered with key={experiment.id} by the workspace: selection changes
 * unmount this component, which flushes any pending auto-save patch.
 */
export function ExperimentDetail({ experiment, updateExperiment, notify, onDelete }: ExperimentDetailProps) {
  const { t, locale } = useI18n();
  const { draft, saveState, savedAt, autoFocusMetricKey, autoFocusParamKey, hasIncompleteMetrics, hasIncompleteParams, actions } =
    useExperimentDraft({ experiment, updateExperiment, notify });

  const [tagInput, setTagInput] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);

  const closeDelete = useCallback(() => setDeleteOpen(false), []);

  const savedTitle = t('experiment.detail.saveTitle', {
    time: formatDateTime(new Date(savedAt).toISOString(), locale),
  });

  const handleCopyRunId = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(experiment.runId);
      toastSuccess(t('experiment.detail.runIdCopied'), experiment.runId);
    } catch {
      toastWarning(t('experiment.detail.copyFailed'));
    }
  };

  const handleAddTag = () => {
    if (actions.addTag(tagInput)) setTagInput('');
  };

  const handleConfirmDelete = () => {
    actions.cancelPending();
    setDeleteOpen(false);
    onDelete(experiment.id, draft.name.trim() || experiment.name);
  };

  const isRunning = draft.status === 'running';
  const metaItems: { key: string; label: string; value: string; dateTime?: string; testId: string }[] = [
    { key: 'created', label: t('experiment.detail.metaCreated'), value: formatDateTime(experiment.createdAt, locale), dateTime: experiment.createdAt, testId: 'exp-meta-created' },
    { key: 'updated', label: t('experiment.detail.metaUpdated'), value: formatDateTime(experiment.updatedAt, locale), dateTime: experiment.updatedAt, testId: 'exp-meta-updated' },
    { key: 'duration', label: t('experiment.detail.metaDuration'), value: experiment.duration?.trim() || '—', testId: 'exp-meta-duration' },
    { key: 'seed', label: t('experiment.detail.metaSeed'), value: experiment.seed !== undefined ? String(experiment.seed) : '—', testId: 'exp-meta-seed' },
  ];
  if (experiment.loggedBy) {
    metaItems.push({ key: 'loggedBy', label: t('experiment.detail.metaLoggedBy'), value: experiment.loggedBy, testId: 'exp-meta-loggedby' });
  }

  return (
    <div className="min-w-0 space-y-3" data-testid="exp-detail" data-experiment-id={experiment.id}>
      {/* ----------------------------- Header card ----------------------------- */}
      <section className="panel-card overflow-hidden" aria-label={t('experiment.detail.nameLabel')}>
        <div className="px-3.5 py-3">
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <label htmlFor="exp-detail-name" className="eyebrow mb-1 block">
                {t('experiment.detail.nameLabel')}
              </label>
              <input
                id="exp-detail-name"
                type="text"
                className="input-base h-9 text-[14px] font-semibold tracking-[-0.01em]"
                value={draft.name}
                placeholder={t('experiment.detail.namePlaceholder')}
                maxLength={120}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={!draft.name.trim() || undefined}
                data-testid="exp-name"
                onChange={(event) => actions.changeName(event.target.value)}
                onBlur={actions.blurName}
              />
            </div>
            <Button
              variant="ghost"
              size="sm"
              icon={Trash2}
              className="mb-0.5 text-danger hover:bg-danger-soft hover:text-danger"
              data-testid="exp-delete"
              onClick={() => setDeleteOpen(true)}
            >
              {t('experiment.detail.delete')}
            </Button>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1.5">
            <span className="mono text-[11px] font-medium text-ink-2" data-testid="exp-runid">
              {experiment.runId}
            </span>
            <IconButton
              label={t('experiment.detail.copyRunId')}
              icon={Copy}
              size="sm"
              className="-ml-0.5 h-5 w-5 text-faint hover:text-ink"
              data-testid="exp-copy-runid"
              onClick={handleCopyRunId}
            />
            <Badge
              variant="warn"
              size="xs"
              dot
              title={t('experiment.detail.demoNote')}
              data-testid="exp-detail-demo-badge"
            >
              {t('experiment.detail.demoBadge')}
            </Badge>
            <span
              className="ml-auto inline-flex items-center gap-1.5 text-[10.5px] font-medium text-muted"
              data-testid="exp-save-indicator"
              data-state={saveState}
              role="status"
              aria-live="polite"
              title={savedTitle}
            >
              {saveState === 'saving' ? (
                <LoaderCircle className="h-3 w-3 animate-spin-slow text-accent" aria-hidden="true" />
              ) : (
                <Save className="h-3 w-3 text-ok" aria-hidden="true" />
              )}
              {saveState === 'saving' ? t('experiment.detail.saving') : t('experiment.detail.saveIndicator')}
            </span>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2.5">
            <div className="min-w-0">
              <label htmlFor="exp-detail-status" className="eyebrow mb-1 block">
                {t('experiment.detail.statusLabel')}
              </label>
              <select
                id="exp-detail-status"
                className="select-base w-full"
                value={draft.status}
                data-testid="exp-status"
                onChange={(event) => actions.changeStatus(event.target.value as ExperimentStatus)}
              >
                {EXPERIMENT_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {t(`experiment.status.${status}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-0">
              <label htmlFor="exp-detail-backbone" className="eyebrow mb-1 block">
                {t('experiment.detail.backboneLabel')}
              </label>
              <input
                id="exp-detail-backbone"
                type="text"
                className="input-base"
                value={draft.backbone}
                placeholder={t('experiment.detail.backbonePlaceholder')}
                autoComplete="off"
                spellCheck={false}
                data-testid="exp-backbone"
                onChange={(event) => actions.changeBackbone(event.target.value)}
                onBlur={actions.flush}
              />
            </div>
          </div>

          <div className="mt-2.5 min-w-0">
            <label htmlFor="exp-detail-dataset" className="eyebrow mb-1 block">
              {t('experiment.detail.datasetLabel')}
            </label>
            <input
              id="exp-detail-dataset"
              type="text"
              className="input-base"
              value={draft.dataset}
              placeholder={t('experiment.detail.datasetPlaceholder')}
              autoComplete="off"
              spellCheck={false}
              data-testid="exp-dataset"
              onChange={(event) => actions.changeDataset(event.target.value)}
              onBlur={actions.flush}
            />
          </div>

          {/* Tags */}
          <div className="mt-2.5 min-w-0">
            <span className="eyebrow mb-1 block">{t('experiment.detail.tagsLabel')}</span>
            <div className="flex flex-wrap gap-1.5" data-testid="exp-tags">
              {draft.tags.length === 0 ? (
                <span className="text-[11px] text-faint">{t('experiment.detail.tagsEmpty')}</span>
              ) : (
                draft.tags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex h-6 items-center gap-1 rounded-sm border border-line bg-surface-2 pl-2 pr-1 text-[11px] text-ink-2"
                    data-testid={`exp-tag-${tag}`}
                  >
                    {tag}
                    <button
                      type="button"
                      aria-label={t('experiment.detail.tagRemove', { tag })}
                      title={t('experiment.detail.tagRemove', { tag })}
                      className="flex h-4 w-4 items-center justify-center rounded-sm text-faint transition-colors hover:bg-danger-soft hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                      data-testid={`exp-tag-remove-${tag}`}
                      onClick={() => actions.removeTag(tag)}
                    >
                      <X className="h-2.5 w-2.5" aria-hidden="true" />
                    </button>
                  </span>
                ))
              )}
            </div>
            <div className="mt-1.5 flex items-center gap-1.5">
              <input
                type="text"
                className="exp-field min-w-0 flex-1"
                value={tagInput}
                placeholder={t('experiment.detail.tagsPlaceholder')}
                aria-label={t('experiment.detail.tagsLabel')}
                autoComplete="off"
                spellCheck={false}
                maxLength={40}
                data-testid="exp-tag-input"
                onChange={(event) => setTagInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    handleAddTag();
                  }
                }}
              />
              <Button
                variant="secondary"
                size="sm"
                icon={Plus}
                disabled={!tagInput.trim()}
                data-testid="exp-tag-add"
                onClick={handleAddTag}
              >
                {t('experiment.detail.tagAdd')}
              </Button>
            </div>
          </div>

          {isRunning ? (
            <div className="mt-3 rounded-md border border-accent-line/50 bg-accent-soft px-3 py-2.5" data-testid="exp-progress">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-ink">
                  <Activity className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  {t('experiment.detail.progressLabel')}
                </div>
                <span className="tabular-nums text-[12px] font-semibold text-accent" data-testid="exp-progress-value">
                  {draft.progress}%
                </span>
              </div>
              <ProgressBar
                value={draft.progress}
                tone="accent"
                size="sm"
                className="mt-2"
                label={t('experiment.detail.progressAria')}
              />
              <div className="mt-2 flex items-center gap-2">
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={draft.progress}
                  className="exp-range min-w-0 flex-1"
                  aria-label={t('experiment.detail.progressAria')}
                  data-testid="exp-progress-range"
                  onChange={(event) => actions.changeProgress(Number(event.target.value))}
                  onBlur={actions.flush}
                />
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  value={draft.progress}
                  className="exp-field w-[52px] shrink-0 text-right tabular-nums"
                  aria-label={t('experiment.detail.progressInputAria')}
                  data-testid="exp-progress-input"
                  onChange={(event) => {
                    if (event.target.value === '') return;
                    actions.changeProgress(Number(event.target.value));
                  }}
                  onBlur={actions.flush}
                />
                <span className="text-[11px] text-muted">%</span>
              </div>
              <p className="mt-1.5 text-[10.5px] leading-relaxed text-muted">{t('experiment.detail.progressHint')}</p>
            </div>
          ) : null}

          <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-2 border-t border-line pt-2.5">
            {metaItems.map((item) => (
              <div key={item.key} className="min-w-0" data-testid={item.testId}>
                <dt className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-faint">{item.label}</dt>
                <dd className="mt-0.5 truncate text-[11.5px] text-ink-2 tabular-nums">
                  {item.dateTime ? (
                    <time dateTime={item.dateTime}>{item.value}</time>
                  ) : (
                    item.value
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {/* ----------------------------- Metrics ----------------------------- */}
      <MetricSection
        rows={draft.metrics}
        autoFocusKey={autoFocusMetricKey}
        hasIncomplete={hasIncompleteMetrics}
        actions={actions}
      />

      {/* ----------------------------- Parameters ----------------------------- */}
      <ParamSection
        rows={draft.params}
        autoFocusKey={autoFocusParamKey}
        hasIncomplete={hasIncompleteParams}
        actions={actions}
      />

      {/* ----------------------------- Notes ----------------------------- */}
      <section className="panel-card overflow-hidden" aria-labelledby="exp-notes-heading">
        <header className="flex items-center gap-2.5 border-b border-line px-3.5 py-2.5">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-line bg-surface-2 text-violet">
            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 id="exp-notes-heading" className="text-[13px] font-semibold tracking-[-0.01em] text-ink">
              {t('experiment.notes.title')}
            </h2>
            <p className="mt-0.5 text-[11px] leading-relaxed text-muted">{t('experiment.notes.desc')}</p>
          </div>
        </header>
        <div className="px-3.5 py-3">
          <label htmlFor="exp-detail-notes" className="sr-only">
            {t('experiment.notes.label')}
          </label>
          <textarea
            id="exp-detail-notes"
            rows={4}
            className="input-base h-auto min-h-[88px] w-full resize-y py-2 leading-relaxed"
            value={draft.notes}
            placeholder={t('experiment.notes.placeholder')}
            data-testid="exp-notes"
            onChange={(event) => actions.changeNotes(event.target.value)}
            onBlur={actions.flush}
          />
        </div>
      </section>

      {/* ----------------------------- Delete confirm ----------------------------- */}
      <Modal
        open={deleteOpen}
        onClose={closeDelete}
        title={t('experiment.detail.deleteTitle')}
        size="sm"
        icon={<Trash2 className="h-4 w-4" aria-hidden="true" />}
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={closeDelete} data-testid="exp-delete-cancel">
              {t('experiment.detail.deleteCancel')}
            </Button>
            <Button variant="danger" size="sm" icon={Trash2} onClick={handleConfirmDelete} data-testid="exp-delete-confirm">
              {t('experiment.detail.deleteConfirm')}
            </Button>
          </>
        }
      >
        <p className="text-[12.5px] leading-relaxed text-ink-2">
          {t('experiment.detail.deleteDesc', {
            name: draft.name.trim() || experiment.name,
            runId: experiment.runId,
          })}
        </p>
        <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-warn">
          <span className="demo-dot mt-1" aria-hidden="true" />
          {t('experiment.detail.demoNote')}
        </p>
      </Modal>
    </div>
  );
}
