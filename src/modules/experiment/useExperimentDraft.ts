import { useCallback, useEffect, useRef, useState } from 'react';
import type { Experiment, ExperimentMetric, ExperimentParam, ExperimentStatus } from '@/types';
import { clampProgress, inferDirection, parseMetricInput, type MetricDirection } from './utils';

/* ============================================================
 * Local draft + debounced auto-save for one experiment detail.
 *
 * - Inputs are fully controlled by local draft state, so typing never
 *   depends on store round-trips and focus is never lost.
 * - Text edits are debounced; add/remove/toggle actions persist immediately.
 * - Unmounting (selection change, tab change, project switch, module switch)
 *   flushes any pending patch so no edit is lost.
 * - Invalid metric values never reach the store: the last valid number is
 *   kept and restored on blur.
 * ============================================================ */

export type NoticeKind = 'warning' | 'info' | 'success';
export type NotifyFn = (kind: NoticeKind, key: string, vars?: Record<string, string | number>) => void;

export interface MetricDraftRow {
  key: string;
  name: string;
  value: string;
  unit: string;
  direction: MetricDirection;
  /** Direction follows the metric name until the user picks one explicitly. */
  autoDirection: boolean;
  touched: boolean;
}

export interface ParamDraftRow {
  key: string;
  keyName: string;
  value: string;
  touched: boolean;
}

export interface ExperimentDraft {
  name: string;
  dataset: string;
  backbone: string;
  status: ExperimentStatus;
  notes: string;
  progress: number;
  tags: string[];
  metrics: MetricDraftRow[];
  params: ParamDraftRow[];
}

export type SaveState = 'saved' | 'saving';

export const AUTOSAVE_DELAY = 420;
const MAX_TAG_LENGTH = 28;

function toMetricDraft(metrics: ExperimentMetric[]): MetricDraftRow[] {
  return metrics.map((metric, index) => {
    const explicit: MetricDirection | undefined =
      metric.direction === 'higher' || metric.direction === 'lower' ? metric.direction : undefined;
    return {
      key: `m-${index}-${metric.name}`,
      name: metric.name,
      value: Number.isFinite(metric.value) ? String(metric.value) : '0',
      unit: metric.unit ?? '',
      direction: explicit ?? inferDirection(metric.name),
      autoDirection: explicit === undefined,
      touched: false,
    };
  });
}

function toParamDraft(params: ExperimentParam[]): ParamDraftRow[] {
  return params.map((param, index) => ({
    key: `p-${index}-${param.key}`,
    keyName: param.key,
    value: param.value,
    touched: false,
  }));
}

function initialDraft(experiment: Experiment): ExperimentDraft {
  return {
    name: experiment.name,
    dataset: experiment.dataset ?? '',
    backbone: experiment.backbone ?? '',
    status: experiment.status,
    notes: experiment.notes ?? '',
    progress: clampProgress(
      experiment.progress ?? (experiment.status === 'running' ? 0 : experiment.status === 'completed' ? 100 : 0),
    ),
    tags: [...(experiment.tags ?? [])],
    metrics: toMetricDraft(experiment.metrics ?? []),
    params: toParamDraft(experiment.params ?? []),
  };
}

export interface ExperimentDraftActions {
  changeName: (value: string) => void;
  blurName: () => void;
  changeDataset: (value: string) => void;
  changeBackbone: (value: string) => void;
  changeStatus: (next: ExperimentStatus) => void;
  changeProgress: (value: number) => void;
  changeNotes: (value: string) => void;
  addTag: (raw: string) => boolean;
  removeTag: (tag: string) => void;
  addMetric: () => void;
  removeMetric: (key: string) => void;
  changeMetricName: (key: string, value: string) => void;
  changeMetricValue: (key: string, value: string) => void;
  changeMetricUnit: (key: string, value: string) => void;
  changeMetricDirection: (key: string, direction: MetricDirection) => void;
  blurMetricName: (key: string) => void;
  blurMetricValue: (key: string) => void;
  blurMetricUnit: (key: string) => void;
  addParam: () => void;
  removeParam: (key: string) => void;
  changeParamKey: (key: string, value: string) => void;
  changeParamValue: (key: string, value: string) => void;
  blurParamKey: (key: string) => void;
  blurParamValue: (key: string) => void;
  /** Persist any pending debounced edits right now. */
  flush: () => void;
  /** Drop pending edits (used when deleting the experiment). */
  cancelPending: () => void;
}

export interface UseExperimentDraftResult {
  draft: ExperimentDraft;
  saveState: SaveState;
  savedAt: number;
  autoFocusMetricKey: string | null;
  autoFocusParamKey: string | null;
  hasIncompleteMetrics: boolean;
  hasIncompleteParams: boolean;
  actions: ExperimentDraftActions;
}

export function useExperimentDraft(options: {
  experiment: Experiment;
  updateExperiment: (id: string, patch: Partial<Experiment>) => void;
  notify: NotifyFn;
}): UseExperimentDraftResult {
  const { experiment, updateExperiment, notify } = options;
  const experimentId = experiment.id;

  const [draft, setDraft] = useState<ExperimentDraft>(() => initialDraft(experiment));
  const draftRef = useRef(draft);
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [savedAt, setSavedAt] = useState<number>(() => {
    const parsed = Date.parse(experiment.updatedAt);
    return Number.isNaN(parsed) ? Date.now() : parsed;
  });
  const [autoFocusMetricKey, setAutoFocusMetricKey] = useState<string | null>(null);
  const [autoFocusParamKey, setAutoFocusParamKey] = useState<string | null>(null);

  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  const pendingRef = useRef<Partial<Experiment>>({});
  const timerRef = useRef<number | null>(null);
  const lastValidRef = useRef<Record<string, number>>({});
  const lastValidInitRef = useRef(false);
  const seqRef = useRef(0);

  // Seed the "last valid value" map from the persisted metrics so clearing or
  // typing an invalid value into an existing row restores its real value.
  if (!lastValidInitRef.current) {
    lastValidInitRef.current = true;
    for (const row of draft.metrics) {
      const parsed = parseMetricInput(row.value);
      if (parsed.value !== null) lastValidRef.current[row.key] = parsed.value;
    }
  }

  const commitDraft = useCallback((next: ExperimentDraft) => {
    draftRef.current = next;
    setDraft(next);
  }, []);

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const patch = pendingRef.current;
    if (Object.keys(patch).length === 0) {
      setSaveState('saved');
      return;
    }
    pendingRef.current = {};
    updateExperiment(experimentId, patch);
    setSaveState('saved');
    setSavedAt(Date.now());
  }, [experimentId, updateExperiment]);

  const schedule = useCallback(
    (patch: Partial<Experiment>, immediate = false) => {
      pendingRef.current = { ...pendingRef.current, ...patch };
      setSaveState('saving');
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (immediate) {
        flush();
        return;
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        flush();
      }, AUTOSAVE_DELAY);
    },
    [flush],
  );

  const cancelPending = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pendingRef.current = {};
    setSaveState('saved');
  }, []);

  // Flush on unmount (selection change, tab switch, project switch, module switch).
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const patch = pendingRef.current;
      pendingRef.current = {};
      if (Object.keys(patch).length > 0) updateExperiment(experimentId, patch);
    };
  }, [experimentId, updateExperiment]);

  /* ----------------------------- Payload mapping ----------------------------- */

  const lastValidFor = (row: MetricDraftRow): number => {
    const stored = lastValidRef.current[row.key];
    if (stored !== undefined) return stored;
    const parsed = parseMetricInput(row.value);
    return parsed.value ?? 0;
  };

  const toMetricPayload = (rows: MetricDraftRow[]): ExperimentMetric[] => {
    const payload: ExperimentMetric[] = [];
    for (const row of rows) {
      const name = row.name.trim();
      if (!name) continue; // incomplete rows are never persisted
      const parsed = parseMetricInput(row.value);
      const value = parsed.value !== null ? parsed.value : lastValidFor(row);
      payload.push({ name, value, unit: row.unit.trim() || undefined, direction: row.direction });
    }
    return payload;
  };

  const toParamPayload = (rows: ParamDraftRow[]): ExperimentParam[] => {
    const payload: ExperimentParam[] = [];
    for (const row of rows) {
      const key = row.keyName.trim();
      if (!key) continue;
      payload.push({ key, value: row.value });
    }
    return payload;
  };

  const scheduleMetrics = (rows: MetricDraftRow[], immediate = false) => {
    schedule({ metrics: toMetricPayload(rows) }, immediate);
  };

  const scheduleParams = (rows: ParamDraftRow[], immediate = false) => {
    schedule({ params: toParamPayload(rows) }, immediate);
  };

  /* ----------------------------- Scalar fields ----------------------------- */

  const changeName = (value: string) => {
    const current = draftRef.current;
    commitDraft({ ...current, name: value });
    const trimmed = value.trim();
    if (trimmed) schedule({ name: trimmed });
  };

  const blurName = () => {
    const current = draftRef.current;
    const pendingName = pendingRef.current.name;
    flush();
    if (!current.name.trim()) {
      commitDraft({ ...current, name: pendingName ?? experiment.name });
      notifyRef.current('warning', 'experiment.detail.nameRequired');
    }
  };

  const changeDataset = (value: string) => {
    commitDraft({ ...draftRef.current, dataset: value });
    schedule({ dataset: value.trim() });
  };

  const changeBackbone = (value: string) => {
    commitDraft({ ...draftRef.current, backbone: value });
    schedule({ backbone: value.trim() || undefined });
  };

  const changeNotes = (value: string) => {
    commitDraft({ ...draftRef.current, notes: value });
    schedule({ notes: value });
  };

  const changeStatus = (next: ExperimentStatus) => {
    const current = draftRef.current;
    let nextProgress = current.progress;
    if (next === 'running' && current.status !== 'running') {
      const stored = experiment.progress;
      nextProgress = stored !== undefined && stored > 0 && stored < 100 ? stored : 50;
    } else if (next === 'completed') {
      nextProgress = 100;
    }
    commitDraft({ ...current, status: next, progress: nextProgress });
    const patch: Partial<Experiment> = { status: next };
    if (next === 'running' || next === 'completed') patch.progress = nextProgress;
    schedule(patch, true);
  };

  const changeProgress = (value: number) => {
    const current = draftRef.current;
    const nextProgress = clampProgress(value);
    if (nextProgress === current.progress) return;
    commitDraft({ ...current, progress: nextProgress });
    schedule({ progress: nextProgress });
  };

  /* ----------------------------- Tags ----------------------------- */

  const addTag = (raw: string): boolean => {
    const current = draftRef.current;
    const tag = raw.trim().replace(/^#+/, '').trim().slice(0, MAX_TAG_LENGTH);
    if (!tag) return false;
    if (current.tags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) {
      notifyRef.current('info', 'experiment.detail.tagDuplicate', { tag });
      return false;
    }
    const nextTags = [...current.tags, tag];
    commitDraft({ ...current, tags: nextTags });
    schedule({ tags: nextTags }, true);
    return true;
  };

  const removeTag = (tag: string) => {
    const current = draftRef.current;
    const nextTags = current.tags.filter((item) => item !== tag);
    commitDraft({ ...current, tags: nextTags });
    schedule({ tags: nextTags }, true);
  };

  /* ----------------------------- Metrics ----------------------------- */

  const addMetric = () => {
    const current = draftRef.current;
    seqRef.current += 1;
    const key = `m-new-${seqRef.current}`;
    const row: MetricDraftRow = {
      key,
      name: '',
      value: '0',
      unit: '',
      direction: 'higher',
      autoDirection: true,
      touched: false,
    };
    commitDraft({ ...current, metrics: [...current.metrics, row] });
    setAutoFocusMetricKey(key);
  };

  const removeMetric = (key: string) => {
    const current = draftRef.current;
    const nextRows = current.metrics.filter((row) => row.key !== key);
    delete lastValidRef.current[key];
    commitDraft({ ...current, metrics: nextRows });
    if (autoFocusMetricKey === key) setAutoFocusMetricKey(null);
    scheduleMetrics(nextRows, true);
  };

  const changeMetricName = (key: string, value: string) => {
    const current = draftRef.current;
    const nextRows = current.metrics.map((row) =>
      row.key === key
        ? {
            ...row,
            name: value,
            direction: row.autoDirection ? inferDirection(value) : row.direction,
            touched: true,
          }
        : row,
    );
    commitDraft({ ...current, metrics: nextRows });
    scheduleMetrics(nextRows);
  };

  const changeMetricValue = (key: string, value: string) => {
    const current = draftRef.current;
    const nextRows = current.metrics.map((row) => (row.key === key ? { ...row, value, touched: true } : row));
    const parsed = parseMetricInput(value);
    if (parsed.value !== null) lastValidRef.current[key] = parsed.value;
    commitDraft({ ...current, metrics: nextRows });
    // Invalid / empty transient values are normalized on blur and never persisted.
    if (parsed.value !== null) scheduleMetrics(nextRows);
  };

  const changeMetricUnit = (key: string, value: string) => {
    const current = draftRef.current;
    const nextRows = current.metrics.map((row) => (row.key === key ? { ...row, unit: value, touched: true } : row));
    commitDraft({ ...current, metrics: nextRows });
    scheduleMetrics(nextRows);
  };

  const changeMetricDirection = (key: string, direction: MetricDirection) => {
    const current = draftRef.current;
    const nextRows = current.metrics.map((row) =>
      row.key === key ? { ...row, direction, autoDirection: false, touched: true } : row,
    );
    commitDraft({ ...current, metrics: nextRows });
    scheduleMetrics(nextRows, true);
  };

  const blurMetricName = (key: string) => {
    const row = draftRef.current.metrics.find((item) => item.key === key);
    if (row && row.touched && !row.name.trim()) {
      notifyRef.current('warning', 'experiment.metrics.nameRequired');
    }
    flush();
  };

  const blurMetricUnit = (key: string) => {
    flush();
  };

  const blurMetricValue = (key: string) => {
    const current = draftRef.current;
    const index = current.metrics.findIndex((row) => row.key === key);
    if (index === -1) {
      flush();
      return;
    }
    const row = current.metrics[index];
    const parsed = parseMetricInput(row.value);
    if (parsed.value !== null) {
      lastValidRef.current[key] = parsed.value;
      flush();
      return;
    }
    const fallback = lastValidFor(row);
    const label = row.name.trim() || `#${index + 1}`;
    const nextRows = current.metrics.map((item) =>
      item.key === key ? { ...item, value: String(fallback), touched: true } : item,
    );
    commitDraft({ ...current, metrics: nextRows });
    notifyRef.current('warning', 'experiment.metrics.invalidValue', { name: label });
    scheduleMetrics(nextRows, true);
  };

  /* ----------------------------- Parameters ----------------------------- */

  const addParam = () => {
    const current = draftRef.current;
    seqRef.current += 1;
    const key = `p-new-${seqRef.current}`;
    const row: ParamDraftRow = { key, keyName: '', value: '', touched: false };
    commitDraft({ ...current, params: [...current.params, row] });
    setAutoFocusParamKey(key);
  };

  const removeParam = (key: string) => {
    const current = draftRef.current;
    const nextRows = current.params.filter((row) => row.key !== key);
    commitDraft({ ...current, params: nextRows });
    if (autoFocusParamKey === key) setAutoFocusParamKey(null);
    scheduleParams(nextRows, true);
  };

  const changeParamKey = (key: string, value: string) => {
    const current = draftRef.current;
    const nextRows = current.params.map((row) =>
      row.key === key ? { ...row, keyName: value, touched: true } : row,
    );
    commitDraft({ ...current, params: nextRows });
    scheduleParams(nextRows);
  };

  const changeParamValue = (key: string, value: string) => {
    const current = draftRef.current;
    const nextRows = current.params.map((row) =>
      row.key === key ? { ...row, value, touched: true } : row,
    );
    commitDraft({ ...current, params: nextRows });
    scheduleParams(nextRows);
  };

  const blurParamKey = (key: string) => {
    const row = draftRef.current.params.find((item) => item.key === key);
    if (row && row.touched && !row.keyName.trim()) {
      notifyRef.current('warning', 'experiment.params.keyRequired');
    }
    flush();
  };

  const blurParamValue = (key: string) => {
    flush();
  };

  const hasIncompleteMetrics = draft.metrics.some((row) => !row.name.trim());
  const hasIncompleteParams = draft.params.some((row) => !row.keyName.trim());

  return {
    draft,
    saveState,
    savedAt,
    autoFocusMetricKey,
    autoFocusParamKey,
    hasIncompleteMetrics,
    hasIncompleteParams,
    actions: {
      changeName,
      blurName,
      changeDataset,
      changeBackbone,
      changeStatus,
      changeProgress,
      changeNotes,
      addTag,
      removeTag,
      addMetric,
      removeMetric,
      changeMetricName,
      changeMetricValue,
      changeMetricUnit,
      changeMetricDirection,
      blurMetricName,
      blurMetricValue,
      blurMetricUnit,
      addParam,
      removeParam,
      changeParamKey,
      changeParamValue,
      blurParamKey,
      blurParamValue,
      flush,
      cancelPending,
    },
  };
}
