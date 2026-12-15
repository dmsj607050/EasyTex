import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  CircleAlert,
  CircleCheck,
  Download,
  FileSpreadsheet,
  LoaderCircle,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { Badge, Button, Modal } from '@/components/ui';
import { useI18n } from '@/i18n';
import { toastError, toastInfo, toastSuccess, toastWarning } from '@/store/useToastStore';
import type { Experiment } from '@/types';
import {
  CSV_SAMPLE,
  CSV_TEMPLATE,
  CSV_TEMPLATE_FILENAME,
  parseExperimentCsv,
  type CsvParseError,
} from './csv';
import { ExperimentStatusBadge } from './StatusBadge';
import { formatMetricNumber, makeExperimentId, makeRunId } from './utils';

interface CsvImportModalProps {
  open: boolean;
  onClose: () => void;
  projectId: string;
  projectColor?: string;
  existingExperiments: Experiment[];
  onImport: (experiments: Experiment[]) => void;
}

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const PREVIEW_LIMIT = 5;
const ALLOWED_EXTENSIONS = ['.csv', '.txt'];

/** Stable-ish signature of the current error set, used to avoid duplicate toasts. */
function errorSignature(errors: CsvParseError[]): string {
  const first = errors[0];
  return `${errors.length}:${first?.code ?? ''}:${first?.row ?? ''}:${first?.column ?? ''}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.max(1, Math.round(kb))} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

function describeError(error: CsvParseError, t: ReturnType<typeof useI18n>['t']): string {
  switch (error.code) {
    case 'empty':
      return t('experiment.csv.errorEmpty');
    case 'missing-name':
      return t('experiment.csv.errorMissingName');
    case 'no-rows':
      return t('experiment.csv.errorNoRows');
    case 'empty-header':
      return t('experiment.csv.errorEmptyHeader', { column: error.column ?? '?' });
    case 'duplicate-header':
      return t('experiment.csv.errorDuplicateHeader', { column: error.column ?? '' });
    case 'column-count':
      return t('experiment.csv.errorColumnCount', {
        row: error.row ?? '?',
        expected: error.expected ?? '?',
        got: error.got ?? '?',
      });
    case 'name-required':
      return t('experiment.csv.errorNameRequired', { row: error.row ?? '?' });
    case 'invalid-status':
      return t('experiment.csv.errorInvalidStatus', { row: error.row ?? '?', value: error.value ?? '' });
    case 'invalid-number':
      return t('experiment.csv.errorInvalidNumber', {
        row: error.row ?? '?',
        column: error.column ?? '',
        value: error.value ?? '',
      });
    default:
      return String(error.code);
  }
}

/**
 * CSV import modal: upload a .csv/.txt file or paste text, see a live parsed
 * preview with validation errors, and import every row as a simulated
 * experiment tagged ['csv-import'] and loggedBy 'CSV Import'.
 */
export function CsvImportModal({
  open,
  onClose,
  projectId,
  projectColor,
  existingExperiments,
  onImport,
}: CsvImportModalProps) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);
  const [fileInfo, setFileInfo] = useState<{ name: string; size: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const tokenRef = useRef(0);
  const lastErrorToastRef = useRef('');

  // Reset everything each time the modal opens; cancel stale file reads on close.
  useEffect(() => {
    if (!open) return;
    tokenRef.current += 1;
    setText('');
    setFileError(null);
    setFileInfo(null);
    setLoading(false);
    lastErrorToastRef.current = '';
    if (fileInputRef.current) fileInputRef.current.value = '';
    const timer = window.setTimeout(() => fileInputRef.current?.focus(), 40);
    return () => {
      window.clearTimeout(timer);
      tokenRef.current += 1;
    };
  }, [open]);

  const parsed = useMemo(() => (text.trim() ? parseExperimentCsv(text) : null), [text]);
  const errors = parsed?.errors ?? [];
  const rows = parsed?.rows ?? [];
  const metricColumns = parsed?.metricColumns ?? [];
  const canImport = Boolean(parsed) && errors.length === 0 && rows.length > 0;
  const previewRows = rows.slice(0, PREVIEW_LIMIT);
  const remaining = Math.max(0, rows.length - previewRows.length);
  const errorRows = useMemo(() => new Set(errors.map((error) => error.row).filter((row): row is number => typeof row === 'number')), [errors]);
  const errorMessages = useMemo(() => errors.map((error, index) => ({ key: `${error.code}-${error.row ?? 'h'}-${error.column ?? ''}-${index}`, message: describeError(error, t) })), [errors, t]);

  const resetFileInput = () => {
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = ''; // allow selecting the same file again
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (!ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
      const message = t('experiment.csv.fileTypeError');
      setFileError(message);
      setFileInfo(null);
      toastError(message, file.name);
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      const message = t('experiment.csv.fileTooLarge');
      setFileError(message);
      setFileInfo(null);
      toastError(message, file.name);
      return;
    }
    const token = ++tokenRef.current;
    setLoading(true);
    setFileError(null);
    try {
      const content = await file.text();
      if (token !== tokenRef.current) return;
      if (!content.trim()) {
        const message = t('experiment.csv.fileEmpty');
        setFileError(message);
        setFileInfo(null);
        toastError(message, file.name);
        return;
      }
      setText(content);
      setFileInfo({ name: file.name, size: formatBytes(file.size) });
      lastErrorToastRef.current = '';
      window.setTimeout(() => {
        if (textareaRef.current) textareaRef.current.scrollTop = 0;
      }, 40);
      const check = parseExperimentCsv(content);
      if (check.errors.length > 0) {
        lastErrorToastRef.current = errorSignature(check.errors);
        toastWarning(t('experiment.csv.errorsTitle', { count: check.errors.length }), t('experiment.csv.errorFix'));
      }
    } catch {
      if (token !== tokenRef.current) return;
      const message = t('experiment.csv.fileError');
      setFileError(message);
      setFileInfo(null);
      toastError(message, file.name);
    } finally {
      if (token === tokenRef.current) setLoading(false);
    }
  };

  const handleTextChange = (value: string) => {
    setText(value);
    lastErrorToastRef.current = '';
    if (fileError) setFileError(null);
    if (fileInfo) setFileInfo(null);
  };

  // Pasting invalid CSV shouldn't toast on every keystroke; validate on blur instead.
  const handleTextBlur = () => {
    if (!parsed || parsed.errors.length === 0) {
      lastErrorToastRef.current = '';
      return;
    }
    const signature = errorSignature(parsed.errors);
    if (lastErrorToastRef.current === signature) return;
    lastErrorToastRef.current = signature;
    toastWarning(t('experiment.csv.errorsTitle', { count: parsed.errors.length }), t('experiment.csv.errorFix'));
  };

  const handleFillSample = () => {
    setText(CSV_SAMPLE);
    setFileError(null);
    setFileInfo(null);
    lastErrorToastRef.current = '';
    resetFileInput();
    window.setTimeout(() => {
      if (textareaRef.current) textareaRef.current.scrollTop = 0;
    }, 40);
    toastInfo(t('experiment.csv.sampleLoaded'), t('experiment.csv.previewCount', { count: parseExperimentCsv(CSV_SAMPLE).rows.length }));
  };

  const handleClear = () => {
    setText('');
    setFileError(null);
    setFileInfo(null);
    lastErrorToastRef.current = '';
    resetFileInput();
    textareaRef.current?.focus();
  };

  const handleDownloadTemplate = () => {
    try {
      const blob = new Blob(['\uFEFF' + CSV_TEMPLATE], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = CSV_TEMPLATE_FILENAME;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toastSuccess(t('experiment.csv.templateDownloaded'), t('experiment.csv.templateDownloadedDesc'));
    } catch {
      toastError(t('experiment.csv.templateFailed'));
    }
  };

  const buildExperiments = (): Experiment[] => {
    const usedIds = new Set(existingExperiments.map((experiment) => experiment.id));
    const usedRunIds = new Set(existingExperiments.map((experiment) => experiment.runId));
    const now = new Date().toISOString();
    return rows.map((row, index) => ({
      id: makeExperimentId(usedIds),
      projectId,
      name: row.name,
      runId: row.runId || makeRunId(usedRunIds, 'CSV', index),
      status: row.status,
      dataset: row.dataset,
      backbone: row.backbone || undefined,
      createdAt: now,
      updatedAt: now,
      duration: row.status === 'running' ? '—' : undefined,
      progress: row.status === 'running' ? 0 : undefined,
      notes: row.notes,
      metrics: row.metrics,
      params: [],
      tags: ['csv-import'],
      color: projectColor,
      isMock: true,
      loggedBy: 'CSV Import',
    }));
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canImport) {
      toastError(errors.length > 0 ? t('experiment.csv.errorConfirm') : t('experiment.csv.errorEmpty'));
      return;
    }
    onImport(buildExperiments());
  };

  const confirmLabel = rows.length > 0 ? t('experiment.csv.confirm', { count: rows.length }) : t('experiment.csv.confirmEmpty');
  const hint = canImport ? '' : errors.length > 0 ? t('experiment.csv.errorFix') : t('experiment.csv.errorEmpty');

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('experiment.csv.title')}
      description={t('experiment.csv.desc')}
      size="xl"
      icon={<Upload className="h-4 w-4" aria-hidden="true" />}
      footer={
        <>
          {hint ? (
            <span className="mr-auto flex min-w-0 items-center gap-1.5 text-[11px] leading-snug text-muted" data-testid="exp-csv-hint">
              <CircleAlert className="h-3 w-3 shrink-0 text-warn" aria-hidden="true" />
              <span>{hint}</span>
            </span>
          ) : null}
          <Button variant="secondary" size="sm" onClick={onClose} data-testid="exp-csv-cancel">
            {t('experiment.csv.cancel')}
          </Button>
          <Button
            type="submit"
            form="exp-csv-form"
            variant="primary"
            size="sm"
            icon={Upload}
            disabled={!canImport}
            data-testid="exp-csv-confirm"
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form id="exp-csv-form" data-testid="exp-csv-modal" onSubmit={handleSubmit} noValidate className="space-y-3">
        {/* Schema help */}
        <div className="rounded-md border border-line bg-surface-2/50 px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-ink">
            <FileSpreadsheet className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            {t('experiment.csv.schemaTitle')}
          </div>
          <ul className="mt-1.5 grid gap-1 text-[11px] leading-relaxed text-muted sm:grid-cols-2 sm:gap-x-4">
            <li className="flex gap-1.5">
              <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-faint" aria-hidden="true" />
              <span>{t('experiment.csv.schemaRequired')}</span>
            </li>
            <li className="flex gap-1.5">
              <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-faint" aria-hidden="true" />
              <span>{t('experiment.csv.schemaOptional')}</span>
            </li>
            <li className="flex gap-1.5">
              <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-faint" aria-hidden="true" />
              <span>{t('experiment.csv.schemaMetrics')}</span>
            </li>
            <li className="flex gap-1.5">
              <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-faint" aria-hidden="true" />
              <span>{t('experiment.csv.schemaDirection')}</span>
            </li>
          </ul>
        </div>

        {/* File input */}
        <div>
          <label htmlFor="exp-csv-file" className="eyebrow mb-1 block">
            {t('experiment.csv.fileLabel')}
          </label>
          <input
            ref={fileInputRef}
            id="exp-csv-file"
            type="file"
            accept=".csv,.txt,text/csv,text/plain"
            className="block w-full cursor-pointer rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-[11.5px] text-muted transition-colors file:mr-2.5 file:cursor-pointer file:rounded-sm file:border file:border-line-strong file:bg-surface-2 file:px-2.5 file:py-1 file:text-[11.5px] file:font-medium file:text-ink hover:border-muted hover:file:bg-surface-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            aria-describedby={fileError ? 'exp-csv-file-error' : 'exp-csv-file-hint'}
            aria-invalid={fileError ? true : undefined}
            disabled={loading}
            data-testid="exp-csv-file"
            onChange={handleFile}
          />
          {fileError ? (
            <p id="exp-csv-file-error" role="alert" className="mt-1 flex items-start gap-1.5 text-[11px] leading-relaxed text-danger" data-testid="exp-csv-file-error">
              <CircleAlert className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{fileError}</span>
            </p>
          ) : (
            <p id="exp-csv-file-hint" className="mt-1 flex items-start gap-1.5 text-[11px] leading-relaxed text-muted">
              {loading ? (
                <LoaderCircle className="mt-0.5 h-3 w-3 shrink-0 animate-spin-slow text-accent" aria-hidden="true" />
              ) : fileInfo ? (
                <CircleCheck className="mt-0.5 h-3 w-3 shrink-0 text-ok" aria-hidden="true" />
              ) : null}
              <span data-testid="exp-csv-file-status">
                {loading
                  ? t('experiment.csv.fileLoading')
                  : fileInfo
                    ? t('experiment.csv.fileLoaded', { name: fileInfo.name, size: fileInfo.size })
                    : t('experiment.csv.fileHint')}
              </span>
            </p>
          )}
        </div>

        {/* Paste textarea + actions */}
        <div>
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="exp-csv-text" className="eyebrow block">
              {t('experiment.csv.pasteLabel')}
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button variant="subtle" size="xs" icon={Sparkles} onClick={handleFillSample} data-testid="exp-csv-sample">
                {t('experiment.csv.sample')}
              </Button>
              <Button variant="ghost" size="xs" icon={Download} onClick={handleDownloadTemplate} data-testid="exp-csv-template">
                {t('experiment.csv.downloadTemplate')}
              </Button>
              {text ? (
                <Button variant="ghost" size="xs" icon={X} onClick={handleClear} data-testid="exp-csv-clear">
                  {t('experiment.csv.clear')}
                </Button>
              ) : null}
            </div>
          </div>
          <textarea
            ref={textareaRef}
            id="exp-csv-text"
            rows={5}
            value={text}
            placeholder={t('experiment.csv.pastePlaceholder')}
            spellCheck={false}
            autoComplete="off"
            className="input-base h-auto w-full resize-y py-2 font-mono text-[11px] leading-relaxed"
            aria-describedby="exp-csv-schema-note"
            data-testid="exp-csv-text"
            onChange={(event) => handleTextChange(event.target.value)}
            onBlur={handleTextBlur}
          />
          <p id="exp-csv-schema-note" className="mt-1.5 flex items-start gap-1.5 text-[10.5px] leading-relaxed text-warn">
            <span className="demo-dot mt-1" aria-hidden="true" />
            {t('experiment.csv.demoNote')}
          </p>
        </div>

        {/* Preview + validation */}
        <div className="border-t border-line pt-3" data-testid="exp-csv-preview">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-[12.5px] font-semibold text-ink">{t('experiment.csv.previewTitle')}</h3>
              {parsed ? (
                <Badge variant="neutral" size="xs" className="tabular-nums" data-testid="exp-csv-count">
                  {t('experiment.csv.previewCount', { count: rows.length })}
                </Badge>
              ) : null}
            </div>
            {parsed ? (
              errors.length > 0 ? (
                <Badge variant="danger" size="xs" dot data-testid="exp-csv-validation">
                  {t('experiment.csv.errorsTitle', { count: errors.length })}
                </Badge>
              ) : (
                <Badge variant="ok" size="xs" dot data-testid="exp-csv-validation">
                  {t('experiment.csv.valid')}
                </Badge>
              )
            ) : null}
          </div>

          {!parsed ? (
            <div className="mt-2 rounded-md border border-dashed border-line-strong bg-surface-2/40 px-3 py-5 text-center text-[11.5px] leading-relaxed text-muted">
              {t('experiment.csv.previewEmpty')}
            </div>
          ) : (
            <div className="mt-2 space-y-2.5">
              {errors.length > 0 ? (
                <div className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2.5" role="alert" data-testid="exp-csv-errors">
                  <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-danger">
                    <CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    {t('experiment.csv.errorsTitle', { count: errors.length })}
                  </div>
                  <ul className="mt-1.5 max-h-[120px] space-y-1 overflow-y-auto pr-1 text-[11px] leading-relaxed text-danger">
                    {errorMessages.map((item) => (
                      <li key={item.key} className="flex gap-1.5" data-testid="exp-csv-error">
                        <span className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-danger" aria-hidden="true" />
                        <span>{item.message}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1.5 text-[10.5px] text-danger/90">{t('experiment.csv.errorFix')}</p>
                </div>
              ) : null}

              {rows.length > 0 ? (
                <div className="overflow-hidden rounded-md border border-line">
                  <div className="max-h-[260px] overflow-auto">
                    <table className="w-full border-collapse text-[11.5px]">
                      <caption className="sr-only">{t('experiment.csv.previewTitle')}</caption>
                      <thead>
                        <tr>
                          {[
                            t('experiment.csv.previewColName'),
                            t('experiment.csv.previewColStatus'),
                            t('experiment.csv.previewColDataset'),
                            ...metricColumns.map((column) =>
                              column.unit && column.unit.toLowerCase() !== column.name.toLowerCase()
                                ? `${column.name} (${column.unit})`
                                : column.name,
                            ),
                          ].map((labelText, columnIndex) => (
                            <th
                              key={`${labelText}-${columnIndex}`}
                              scope="col"
                              className="sticky top-0 z-10 whitespace-nowrap border-b border-line bg-surface-2 px-2.5 py-1.5 text-left text-[10.5px] font-semibold tracking-[0.01em] text-muted"
                            >
                              {labelText}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {previewRows.map((row) => {
                          const hasError = errorRows.has(row.rowNumber);
                          return (
                            <tr
                              key={row.rowNumber}
                              data-testid={`exp-csv-preview-row-${row.rowNumber - 2}`}
                              data-has-error={hasError ? 'true' : undefined}
                              className={hasError ? 'bg-danger-soft/70' : undefined}
                            >
                              <td className="border-b border-line px-2.5 py-1.5 align-top">
                                <div className="max-w-[240px] font-medium text-ink">
                                  {row.name || <span className="text-danger">—</span>}
                                </div>
                                {row.runId ? (
                                  <div className="mt-0.5 font-mono text-[10px] text-faint">{row.runId}</div>
                                ) : null}
                              </td>
                              <td className="border-b border-line px-2.5 py-1.5 align-top">
                                <ExperimentStatusBadge status={row.status} progress={0} size="xs" />
                              </td>
                              <td className="max-w-[180px] border-b border-line px-2.5 py-1.5 align-top text-[11px] text-ink-2">
                                <span className="line-clamp-2">{row.dataset || '—'}</span>
                              </td>
                              {metricColumns.map((column, columnIndex) => {
                                const metric = row.metrics.find((item) => item.name === column.name);
                                return (
                                  <td
                                    key={`${column.name}-${columnIndex}`}
                                    className="border-b border-line px-2.5 py-1.5 text-right align-top tabular-nums text-ink-2"
                                  >
                                    {metric ? formatMetricNumber(metric.value) : '—'}
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {remaining > 0 ? (
                    <p className="border-t border-line bg-surface-2/50 px-2.5 py-1.5 text-[10.5px] text-muted">
                      {t('experiment.csv.previewMore', { shown: previewRows.length, rest: remaining })}
                    </p>
                  ) : null}
                </div>
              ) : (
                <div className="rounded-md border border-dashed border-line-strong bg-surface-2/40 px-3 py-4 text-center text-[11.5px] leading-relaxed text-muted">
                  {t('experiment.csv.errorNoRows')}
                </div>
              )}
            </div>
          )}
        </div>
      </form>
    </Modal>
  );
}
