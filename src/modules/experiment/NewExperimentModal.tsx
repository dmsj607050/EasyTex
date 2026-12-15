import { useEffect, useRef, useState, type FormEvent } from 'react';
import { FlaskConical, Plus } from 'lucide-react';
import { Button, Modal } from '@/components/ui';
import { useI18n } from '@/i18n';
import type { Experiment, ExperimentStatus } from '@/types';
import { EXPERIMENT_STATUSES, makeExperimentId, makeRunId } from './utils';

interface NewExperimentModalProps {
  open: boolean;
  onClose: () => void;
  projectId: string;
  projectColor?: string;
  /** Used to generate unique experiment ids and run ids. */
  existingExperiments: Experiment[];
  /** Optional placeholder for the dataset field (most common dataset in the project). */
  datasetPlaceholder?: string;
  onCreate: (experiment: Experiment) => void;
}

const DEFAULT_STATUS: ExperimentStatus = 'running';

/**
 * 'Log experiment' modal. Creates a simulated demo run record; no training
 * is started. Only the name is required; the run id and experiment id are
 * generated and guaranteed unique.
 */
export function NewExperimentModal({
  open,
  onClose,
  projectId,
  projectColor,
  existingExperiments,
  datasetPlaceholder,
  onCreate,
}: NewExperimentModalProps) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [dataset, setDataset] = useState('');
  const [backbone, setBackbone] = useState('');
  const [status, setStatus] = useState<ExperimentStatus>(DEFAULT_STATUS);
  const [notes, setNotes] = useState('');
  const [nameError, setNameError] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  // Reset the form whenever the modal opens, and put focus on the name field.
  useEffect(() => {
    if (!open) return;
    setName('');
    setDataset('');
    setBackbone('');
    setStatus(DEFAULT_STATUS);
    setNotes('');
    setNameError(false);
    const timer = window.setTimeout(() => nameRef.current?.focus(), 40);
    return () => window.clearTimeout(timer);
  }, [open]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setNameError(true);
      nameRef.current?.focus();
      return;
    }
    const usedIds = new Set(existingExperiments.map((item) => item.id));
    const usedRunIds = new Set(existingExperiments.map((item) => item.runId));
    const now = new Date().toISOString();
    const experiment: Experiment = {
      id: makeExperimentId(usedIds),
      projectId,
      name: trimmedName,
      runId: makeRunId(usedRunIds, 'EXP'),
      status,
      dataset: dataset.trim(),
      backbone: backbone.trim() || undefined,
      createdAt: now,
      updatedAt: now,
      progress: status === 'running' ? 0 : undefined,
      notes: notes.trim(),
      metrics: [],
      params: [],
      tags: [],
      color: projectColor,
      isMock: true,
    };
    onCreate(experiment);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('experiment.new.title')}
      description={t('experiment.new.desc')}
      size="md"
      icon={<FlaskConical className="h-4 w-4" aria-hidden="true" />}
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose} data-testid="exp-new-cancel">
            {t('experiment.new.cancel')}
          </Button>
          <Button
            type="submit"
            form="exp-new-form"
            variant="primary"
            size="sm"
            icon={Plus}
            data-testid="exp-new-submit"
          >
            {t('experiment.new.submit')}
          </Button>
        </>
      }
    >
      <form id="exp-new-form" data-testid="exp-new-modal" onSubmit={handleSubmit} noValidate className="space-y-3">
        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <label htmlFor="exp-new-name" className="eyebrow block">
              {t('experiment.new.name')}
            </label>
            <span className="text-[10px] font-medium text-faint">{t('experiment.new.nameRequiredMark')}</span>
          </div>
          <input
            ref={nameRef}
            id="exp-new-name"
            type="text"
            className="input-base"
            value={name}
            placeholder={t('experiment.new.namePlaceholder')}
            autoComplete="off"
            spellCheck={false}
            maxLength={120}
            required
            aria-invalid={nameError || undefined}
            aria-describedby={nameError ? 'exp-new-name-error' : undefined}
            data-testid="exp-new-name"
            onChange={(event) => {
              setName(event.target.value);
              if (nameError && event.target.value.trim()) setNameError(false);
            }}
          />
          {nameError ? (
            <p id="exp-new-name-error" role="alert" className="mt-1 text-[11px] text-danger" data-testid="exp-new-name-error">
              {t('experiment.new.nameRequired')}
            </p>
          ) : null}
        </div>

        <div>
          <label htmlFor="exp-new-dataset" className="eyebrow mb-1 block">
            {t('experiment.new.dataset')}
          </label>
          <input
            id="exp-new-dataset"
            type="text"
            className="input-base"
            value={dataset}
            placeholder={datasetPlaceholder || t('experiment.new.datasetPlaceholder')}
            autoComplete="off"
            spellCheck={false}
            data-testid="exp-new-dataset"
            onChange={(event) => setDataset(event.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="min-w-0">
            <label htmlFor="exp-new-backbone" className="eyebrow mb-1 block">
              {t('experiment.new.backbone')}
            </label>
            <input
              id="exp-new-backbone"
              type="text"
              className="input-base"
              value={backbone}
              placeholder={t('experiment.new.backbonePlaceholder')}
              autoComplete="off"
              spellCheck={false}
              data-testid="exp-new-backbone"
              onChange={(event) => setBackbone(event.target.value)}
            />
          </div>
          <div className="min-w-0">
            <label htmlFor="exp-new-status" className="eyebrow mb-1 block">
              {t('experiment.new.status')}
            </label>
            <select
              id="exp-new-status"
              className="select-base w-full"
              value={status}
              data-testid="exp-new-status"
              onChange={(event) => setStatus(event.target.value as ExperimentStatus)}
            >
              {EXPERIMENT_STATUSES.map((item) => (
                <option key={item} value={item}>
                  {t(`experiment.status.${item}`)}
                </option>
              ))}
            </select>
          </div>
        </div>
        <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted">
          <span className="demo-dot mt-1" aria-hidden="true" />
          {t('experiment.new.statusHint')}
        </p>

        <div>
          <label htmlFor="exp-new-notes" className="eyebrow mb-1 block">
            {t('experiment.new.notes')}
          </label>
          <textarea
            id="exp-new-notes"
            rows={3}
            className="input-base h-auto w-full resize-y py-2 leading-relaxed"
            value={notes}
            placeholder={t('experiment.new.notesPlaceholder')}
            data-testid="exp-new-notes"
            onChange={(event) => setNotes(event.target.value)}
          />
        </div>

        <p className="flex items-start gap-1.5 rounded-md border border-warn/25 bg-warn-soft px-2.5 py-2 text-[11px] leading-relaxed text-warn">
          <span className="demo-dot mt-1" aria-hidden="true" />
          {t('experiment.new.demoNote')}
        </p>
      </form>
    </Modal>
  );
}
