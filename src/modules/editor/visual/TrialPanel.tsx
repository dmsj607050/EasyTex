import { useEffect, useMemo, useRef } from 'react';
import {
  AlertTriangle,
  Check,
  CircleAlert,
  CircleCheck,
  GitCompare,
  Info,
  LoaderCircle,
  Play,
  Redo2,
  RotateCcw,
  Undo2,
  X,
} from 'lucide-react';
import type {
  CompileLogLine,
} from '@shared/contracts';
import type {
  LayoutValidationReport,
  ObjectGeometrySummary,
  TrialResult,
  ValidationCheck,
} from '@shared/visualContracts';
import { Button } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { safeTestId } from '@/lib/visual/intent';
import { CheckStatusIcon, ValidationStatusBadge, formatPercent, formatPt, formatRect } from './visualUi';

export type TrialPhase = 'idle' | 'preparing' | 'running' | 'done' | 'error';

export interface TrialPanelProps {
  phase: TrialPhase;
  candidateId: string | null;
  candidateReady: boolean;
  trialResult: TrialResult | null;
  trialError: string | null;
  logs: CompileLogLine[];
  intentTitle?: string | null;
  intentDetail?: string | null;
  tableEditSummary?: string | null;
  patchesCount: number;
  applying: boolean;
  cancelling?: boolean;
  historyVisible: boolean;
  historyBusy: boolean;
  onCancel: () => void;
  onRetry: () => void;
  onDiscard: () => void;
  /** Controlled confirmation state for partial/unsatisfied/unverifiable results. */
  confirmOpen: boolean;
  onRequestConfirm: () => void;
  onCancelConfirm: () => void;
  onApply: () => void;
  onOpenDiff: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

const STATUS_KEYS: Record<string, string> = {
  satisfied: 'visual.validation.status.satisfied',
  partial: 'visual.validation.status.partial',
  unsatisfied: 'visual.validation.status.unsatisfied',
  'compile-failed': 'visual.validation.status.compileFailed',
  unverifiable: 'visual.validation.status.unverifiable',
};

const CHECK_STATUS_KEYS: Record<ValidationCheck['status'], string> = {
  pass: 'visual.validation.checkStatus.pass',
  warn: 'visual.validation.checkStatus.warn',
  fail: 'visual.validation.checkStatus.fail',
  unknown: 'visual.validation.checkStatus.unknown',
};

function GeometryCard({ title, data, badge, testId }: { title: string; data: ObjectGeometrySummary | null; badge?: string; testId: string }) {
  const { t } = useI18n();
  return (
    <div className="vis-geom-card" data-testid={testId}>
      <div className="vis-geom-card-head">
        {title}
        {badge ? <span className="vis-badge">{badge}</span> : null}
      </div>
      {data ? (
        <div className="vis-geom-card-list">
          <div className="vis-geom-line"><span>{t('visual.validation.page')}</span><span>{t('visual.inspector.pageOf', { page: data.page, total: data.pageCount })}</span></div>
          <div className="vis-geom-line"><span>{t('visual.validation.env')}</span><span className="vis-mono">{data.envName} · [{data.placement || '—'}] · {data.column}</span></div>
          <div className="vis-geom-line"><span>{t('visual.validation.rect')}</span><span className="vis-mono">{formatRect(data.rect)}</span></div>
          <div className="vis-geom-line"><span>{t('visual.validation.size')}</span><span className="vis-mono">{formatPt(data.rect.width)} × {formatPt(data.rect.height)} pt · {formatPercent(data.widthRatio)}</span></div>
          <div className="vis-geom-line"><span>{t('visual.validation.source')}</span><span className="vis-mono">{data.sourceFile}:{data.sourceLine}</span></div>
        </div>
      ) : (
        <div className="vis-hint">{t('visual.validation.geometryUnavailable')}</div>
      )}
    </div>
  );
}

/**
 * Docked trial / validation panel. Shows live trial logs, the candidate PDF
 * status, the geometry/diagnostics validation report, diff entry and the
 * apply / confirm / discard / retry actions.
 */
export function TrialPanel({
  phase,
  candidateId,
  candidateReady,
  trialResult,
  trialError,
  logs,
  intentTitle,
  intentDetail,
  tableEditSummary,
  patchesCount,
  applying,
  cancelling,
  historyVisible,
  historyBusy,
  onCancel,
  onRetry,
  onDiscard,
  confirmOpen,
  onRequestConfirm,
  onCancelConfirm,
  onApply,
  onOpenDiff,
  onUndo,
  onRedo,
}: TrialPanelProps) {
  const { t } = useI18n();
  const logEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (phase === 'running' || phase === 'preparing') logEndRef.current?.scrollIntoView({ block: 'nearest' });
  }, [logs, phase]);

  const validation: LayoutValidationReport | null = trialResult?.validation ?? null;
  const pending = phase === 'preparing' || phase === 'running';
  const done = phase === 'done' && Boolean(trialResult);
  const failed = phase === 'error' || (!pending && !done);
  const status = validation?.status ?? null;
  const compileFailed =
    !trialResult ||
    status === 'compile-failed' ||
    !trialResult.ok ||
    (trialResult.status !== 'success' && trialResult.status !== 'warning');
  const requiresConfirm = Boolean(status && ['partial', 'unsatisfied', 'unverifiable'].includes(status));
  const canApply = done && !compileFailed && !applying && !pending;
  const applyDisabled = !canApply;
  const applyDisabledReason = !trialResult
    ? t('visual.trial.applyDisabledNoResult')
    : compileFailed
      ? t('visual.trial.applyDisabledCompileFailed')
      : pending
        ? t('visual.trial.applyDisabledPending')
        : applying
          ? t('visual.trial.applying')
          : '';
  const newErrors = validation?.newErrors ?? [];
  const newWarnings = validation?.newWarnings ?? [];
  const newOverfull = validation?.newOverfull ?? [];
  const newUndefined = validation?.newUndefinedRefs ?? [];
  const hasDiagnostics = newErrors.length + newWarnings.length + newOverfull.length + newUndefined.length > 0;

  const statusLabel = done && validation
    ? t(STATUS_KEYS[validation.status] ?? 'visual.validation.status.unverifiable')
    : failed
      ? t('visual.trial.statusError')
      : t('visual.trial.statusRunning');

  const phaseLabel =
    phase === 'idle'
      ? '—'
      : phase === 'preparing'
      ? t('visual.trial.phasePreparing')
      : phase === 'running'
        ? t('visual.trial.phaseCompiling')
        : phase === 'done'
          ? t('visual.trial.phaseDone')
          : t('visual.trial.phaseFailed');

  const handleApplyClick = () => {
    if (!canApply) return;
    if (requiresConfirm) {
      onRequestConfirm();
      return;
    }
    onApply();
  };

  return (
    <section
      className="vis-trial-panel"
      data-testid="layout-trial-panel"
      data-phase={phase}
      data-validation-status={status ?? ''}
      aria-label={t('visual.trial.title')}
    >
      <div className="vis-trial-head">
        <div className="vis-trial-heading">
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t('visual.trial.title')}</span>
        </div>
        <span
          className={cn(
            'vis-badge',
            done && validation?.status === 'satisfied' && 'is-ok',
            done && status === 'partial' && 'is-warn',
            done && (status === 'unsatisfied' || status === 'compile-failed') && 'is-danger',
            done && status === 'unverifiable' && 'is-warn',
            pending && 'is-accent',
            failed && 'is-danger',
          )}
          data-testid="layout-trial-status"
          data-status={status ?? phase}
        >
          {pending ? <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" /> : null}
          {statusLabel}
        </span>
        {candidateReady ? <span className="vis-badge is-accent">{t('visual.trial.candidateBadge')}</span> : null}
        {intentTitle || intentDetail || tableEditSummary ? (
          <div className="vis-trial-intent" title={(intentDetail ?? '') + (tableEditSummary ? ' · ' + tableEditSummary : '')}>
            <span>
              {intentTitle ? <strong>{intentTitle}</strong> : null}
              {intentDetail ? ' · ' + intentDetail : ''}
              {tableEditSummary ? ' · ' + tableEditSummary : ''}
            </span>
          </div>
        ) : null}
        <div className="vis-trial-actions">
          <Button
            size="xs"
            variant="ghost"
            icon={GitCompare}
            data-testid="layout-diff-open"
            disabled={patchesCount === 0 || applying}
            title={patchesCount === 0 ? t('visual.trial.diffDisabled') : t('visual.trial.diffOpen')}
            onClick={onOpenDiff}
          >
            {t('visual.trial.diffOpen')}
          </Button>
          {historyVisible ? (
            <>
              <button
                type="button"
                className="vis-icon-btn"
                data-testid="layout-undo"
                title={t('visual.inspector.undoTitle')}
                aria-label={t('visual.inspector.undo')}
                disabled={historyBusy || applying || pending}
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
                disabled={historyBusy || applying || pending}
                onClick={onRedo}
              >
                <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </>
          ) : null}
          <Button
            size="xs"
            variant="ghost"
            icon={Play}
            data-testid="layout-retry"
            disabled={pending || applying || historyBusy}
            title={t('visual.trial.retryTitle')}
            onClick={onRetry}
          >
            {t('visual.trial.retry')}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            icon={X}
            data-testid="layout-discard"
            disabled={applying}
            title={t('visual.trial.discardTitle')}
            onClick={onDiscard}
          >
            {pending ? t('visual.trial.cancelAction') : t('visual.trial.discard')}
          </Button>
        </div>
      </div>

      <div className="vis-trial-body">
        {phase === 'done' && candidateReady ? (
          <div className="vis-candidate-banner" data-testid="layout-candidate-banner" role="status">
            <Info className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              <strong>{t('visual.trial.candidateBadge')}</strong> · {t('visual.trial.candidateBanner')}
            </span>
            <span className="vis-badge is-accent" data-testid="layout-candidate-id">
              {candidateId ? t('visual.trial.candidateId', { id: candidateId.slice(0, 14) }) : t('visual.trial.candidateBadge')}
            </span>
          </div>
        ) : null}

        {failed ? (
          <div className="vis-notice is-danger" data-testid="layout-trial-error" role="alert">
            <CircleAlert className="h-3.5 w-3.5" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <strong>{t('visual.trial.errorTitle')}</strong>
              <div className="mt-0.5">{trialError || t('visual.trial.errorFallback')}</div>
              {logs.length > 0 ? (
                <div className="vis-trial-logs mt-2" data-testid="layout-trial-logs">
                  {logs.map((line, index) => (
                    <div key={index} className={cn('vis-trial-log-line', 'is-' + line.level)}>
                      <span className="vis-log-time">{line.time}</span>
                      <span>{line.text}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {pending ? (
          <div className="vis-trial-progress" data-testid="layout-trial-progress">
            <div className="vis-progress-row">
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              <span>{phase === 'preparing' ? t('visual.trial.preparing') : t('visual.trial.running')}</span>
              <span className="vis-progress-phase">{t('visual.trial.phaseLabel', { phase: phaseLabel })}</span>
              <Button
                size="xs"
                variant="secondary"
                data-testid="layout-trial-cancel"
                loading={cancelling}
                disabled={cancelling}
                onClick={onCancel}
              >
                {cancelling ? t('visual.trial.cancelling') : t('visual.trial.cancel')}
              </Button>
            </div>
            <div className="vis-trial-logs" data-testid="layout-trial-logs" role="log" aria-live="polite">
              {logs.length === 0 ? (
                <div className="vis-trial-log-empty">{t('visual.trial.logsEmpty')}</div>
              ) : (
                logs.map((line, index) => (
                  <div key={index} className={cn('vis-trial-log-line', 'is-' + line.level)}>
                    <span className="vis-log-time">{line.time}</span>
                    <span>{line.text}</span>
                  </div>
                ))
              )}
              <div ref={logEndRef} />
            </div>
          </div>
        ) : null}

        {done && validation ? (
          <div className="vis-validation" data-testid="layout-validation" data-validation-status={validation.status}>
            <div className="vis-validation-head">
              <span className="vis-validation-status" data-testid="layout-validation-status" data-status={validation.status}>
                {t('visual.validation.title')} · {statusLabel}
              </span>
              <ValidationStatusBadge status={validation.status} />
              <div className="vis-validation-summary" data-testid="layout-validation-summary">{validation.summary}</div>
              <Button
                size="xs"
                variant="ghost"
                icon={GitCompare}
                data-testid="layout-diff-open-inline"
                disabled={patchesCount === 0 || applying}
                onClick={onOpenDiff}
              >
                {t('visual.trial.diffOpen')}
              </Button>
            </div>

            {validation.status === 'unverifiable' ? (
              <div className="vis-notice is-warn" data-testid="layout-validation-unverifiable">
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                <div>{t('visual.validation.unverifiableHint')}</div>
              </div>
            ) : null}

            <div className="vis-validation-grid">
              <GeometryCard
                title={t('visual.validation.before')}
                data={validation.before}
                badge={validation.before ? t('visual.validation.baseline') : undefined}
                testId="layout-validation-before"
              />
              <GeometryCard
                title={t('visual.validation.after')}
                data={validation.after}
                badge={validation.after ? t('visual.validation.candidate') : undefined}
                testId="layout-validation-after"
              />
            </div>

            <div className="vis-delta-row" data-testid="layout-validation-deltas">
              <span
                className={cn(
                  'vis-delta-chip',
                  validation.pageCountAfter > validation.pageCountBefore ? 'is-warn' : 'is-ok',
                )}
                data-testid="layout-validation-page-delta"
              >
                {t('visual.trial.pageDelta', { before: validation.pageCountBefore, after: validation.pageCountAfter })}
              </span>
              <span className={cn('vis-delta-chip', newErrors.length > 0 ? 'is-bad' : 'is-ok')} data-testid="layout-validation-new-errors" data-count={newErrors.length}>
                {t('visual.trial.deltaErrors', { n: newErrors.length })}
              </span>
              <span className={cn('vis-delta-chip', newWarnings.length > 0 ? 'is-warn' : 'is-ok')} data-testid="layout-validation-new-warnings" data-count={newWarnings.length}>
                {t('visual.trial.deltaWarnings', { n: newWarnings.length })}
              </span>
              <span className={cn('vis-delta-chip', newOverfull.length > 0 ? 'is-warn' : 'is-ok')} data-testid="layout-validation-new-overfull" data-count={newOverfull.length}>
                {t('visual.trial.deltaOverfull', { n: newOverfull.length })}
              </span>
              <span className={cn('vis-delta-chip', newUndefined.length > 0 ? 'is-bad' : 'is-ok')} data-testid="layout-validation-new-undefined" data-count={newUndefined.length}>
                {t('visual.trial.deltaUndefined', { n: newUndefined.length })}
              </span>
            </div>

            {hasDiagnostics ? (
              <details className="vis-diag-details" data-testid="layout-validation-diagnostics">
                <summary>{t('visual.validation.diagnosticsDetails')}</summary>
                <div className="vis-diag-groups">
                  {newErrors.map((diag, index) => (
                    <div key={'e' + index} className="vis-diag-item is-error"><strong>{t('visual.validation.newErrors')}</strong> {diag.message}</div>
                  ))}
                  {newUndefined.map((diag, index) => (
                    <div key={'u' + index} className="vis-diag-item is-error"><strong>{t('visual.validation.newUndefinedRefs')}</strong> {diag.message}</div>
                  ))}
                  {newWarnings.map((diag, index) => (
                    <div key={'w' + index} className="vis-diag-item is-warn"><strong>{t('visual.validation.newWarnings')}</strong> {diag.message}</div>
                  ))}
                  {newOverfull.map((diag, index) => (
                    <div key={'o' + index} className="vis-diag-item is-warn"><strong>{t('visual.validation.newOverfull')}</strong> {diag.message}</div>
                  ))}
                </div>
              </details>
            ) : null}

            {validation.checks.length > 0 ? (
              <div>
                <div className="vis-subsection-title">
                  {t('visual.validation.checks')}
                  <span className="vis-count">({validation.checks.length})</span>
                </div>
                <div className="vis-checks" data-testid="layout-validation-checks">
                  {validation.checks.map((check) => (
                    <div
                      key={check.id}
                      className={cn('vis-check', 'is-' + check.status)}
                      data-testid={'layout-validation-check-' + safeTestId(check.id)}
                      data-status={check.status}
                    >
                      <CheckStatusIcon status={check.status} />
                      <div className="vis-check-main">
                        <div className="vis-check-label">
                          <span>{check.label}</span>
                          <span className="vis-check-status">{t(CHECK_STATUS_KEYS[check.status])}</span>
                        </div>
                        {check.detail ? <div className="vis-check-detail">{check.detail}</div> : null}
                        {check.before !== undefined && check.before !== null || check.after !== undefined && check.after !== null ? (
                          <div className="vis-check-values">
                            {check.before !== undefined && check.before !== null ? <span>{t('visual.validation.before')}: {String(check.before)}</span> : null}
                            {check.after !== undefined && check.after !== null ? <span>{t('visual.validation.after')}: {String(check.after)}</span> : null}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {validation.movedObjects.length > 0 ? (
              <div data-testid="layout-validation-moved">
                <div className="vis-subsection-title">
                  {t('visual.validation.movedObjects')}
                  <span className="vis-count">({validation.movedObjects.length})</span>
                </div>
                <ul className="vis-moved-list">
                  {validation.movedObjects.map((moved, index) => (
                    <li key={index}>
                      {t('visual.validation.movedItem', {
                        name: (moved.label ? moved.label : moved.objectId) + ' (' + (moved.type === 'table' ? t('visual.object.table') : t('visual.object.figure')) + ')',
                        before: moved.beforePage,
                        after: moved.afterPage,
                      })}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {validation.templateViolations.length > 0 ? (
              <div data-testid="layout-validation-template">
                <div className="vis-subsection-title">{t('visual.validation.templateViolations')}</div>
                <ul className="vis-error-list">
                  {validation.templateViolations.map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            {validation.notes.length > 0 ? (
              <div data-testid="layout-validation-notes">
                <div className="vis-subsection-title">{t('visual.validation.notes')}</div>
                <ul className="vis-notes-list">
                  {validation.notes.map((note, index) => (
                    <li key={index}>{note}</li>
                  ))}
                </ul>
              </div>
            ) : null}

          </div>
        ) : null}
      </div>
      {done && validation ? (
        <div className="vis-trial-foot" data-testid="layout-trial-foot">
          {confirmOpen ? (
            <div className="vis-apply-confirm" data-testid="layout-apply-confirm-row" role="alertdialog" aria-label={t('visual.trial.applyConfirmTitle')}>
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              <div className="vis-apply-confirm-text">
                <strong>{t('visual.trial.applyConfirmTitle')}</strong>
                <div>{t('visual.trial.applyConfirmDetail', { status: statusLabel })}</div>
              </div>
              <div className="vis-apply-confirm-btns">
                <Button size="xs" variant="ghost" data-testid="layout-apply-cancel" onClick={onCancelConfirm}>
                  {t('visual.trial.applyCancel')}
                </Button>
                <Button
                  size="xs"
                  variant="primary"
                  loading={applying}
                  disabled={applying}
                  data-testid="layout-apply-confirm"
                  onClick={onApply}
                >
                  {applying ? t('visual.trial.applying') : t('visual.trial.applyConfirm')}
                </Button>
              </div>
            </div>
          ) : null}
          <div className="vis-apply-row">
            <div
              className={cn(
                'vis-apply-note',
                compileFailed && 'is-danger',
                requiresConfirm && !compileFailed && 'is-warn',
              )}
              data-testid="layout-apply-note"
            >
              {compileFailed
                ? t('visual.trial.applyDisabledCompileFailed')
                : requiresConfirm
                  ? t('visual.trial.applyNeedsConfirm', { status: statusLabel })
                  : t('visual.trial.applyReady')}
            </div>
            <div className="vis-apply-spacer" />
            <Button
              size="sm"
              variant="secondary"
              icon={RotateCcw}
              data-testid="layout-retry-bottom"
              disabled={pending || applying || historyBusy}
              onClick={onRetry}
            >
              {t('visual.trial.retry')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={X}
              data-testid="layout-discard-bottom"
              disabled={applying}
              onClick={onDiscard}
            >
              {t('visual.trial.discard')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={Check}
              loading={applying}
              data-testid="layout-apply"
              disabled={applyDisabled || confirmOpen}
              title={applyDisabled ? applyDisabledReason : requiresConfirm ? t('visual.trial.applyConfirmTitle') : t('visual.trial.applyTitle')}
              onClick={handleApplyClick}
            >
              {applying ? t('visual.trial.applying') : t('visual.trial.apply')}
            </Button>
          </div>
          {applying ? (
            <div className="vis-hint" role="status">{t('visual.trial.applyingHint')}</div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export { CircleCheck };
