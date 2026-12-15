import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CircleAlert,
  Eye,
  ExternalLink,
  FileDiff,
  Info,
  Play,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { AiEditPlan, AiPlanApplyResponse, DirectionConfirmation } from '@shared/aiContracts';
import type { LayoutValidationReport, ValidationCheck } from '@shared/visualContracts';
import { useI18n } from '@/i18n';
import { Badge, Button, Modal } from '@/components/ui';
import { cn } from '@/lib/cn';
import {
  applyAiPlan,
  confirmAiPlanDirections,
  discardAiPlan,
  fetchCandidatePdfBytes,
} from '@/services/aiClient';
import type { ToastMessage } from '@/types';
import {
  candidatePdfUrlForPlan,
  classifyAiError,
  diffPatchLines,
  isStalePlanErrorCode,
  planApplyGate,
  planDirectionsNeedingConfirmation,
  planNeedsDirectionConfirmation,
  planValidation,
} from './aiHelpers';

type DirectionValue = 'max' | 'min' | 'none';
type BusyKind = 'confirm' | 'apply' | 'discard' | 'pdf';

export interface AiPlanCardProps {
  plan: AiEditPlan;
  projectId: string;
  isLatest: boolean;
  onReplacePlan: (nextPlan: AiEditPlan, options?: { previousPlanId?: string; supersededPlanId?: string }) => void;
  onApplied: (plan: AiEditPlan, response: AiPlanApplyResponse) => void;
  onDiscarded: (plan: AiEditPlan) => void;
  onNotify: (kind: ToastMessage['kind'], title: string, description?: string) => void;
}

const DIRECTION_VALUES: DirectionValue[] = ['max', 'min', 'none'];

function initialDirections(plan: AiEditPlan): Record<string, DirectionValue> {
  const out: Record<string, DirectionValue> = {};
  for (const entry of plan.directionConfirmations ?? []) {
    const key = String(entry.column);
    if (entry.confirmed) out[key] = entry.direction;
    else if (!entry.required && entry.certain) out[key] = entry.direction;
  }
  return out;
}

function planKindKey(kind: AiEditPlan['kind']): string {
  return 'ai.plan.kind.' + kind.replace(/-/g, '');
}

function planStatusKey(status: AiEditPlan['status']): string {
  return 'ai.plan.status.' + status;
}

function planCreatedByKey(createdBy: AiEditPlan['createdBy']): string {
  if (createdBy === 'ai-writing') return 'ai.plan.createdBy.aiWriting';
  if (createdBy === 'compile-assistant') return 'ai.plan.createdBy.compileAssistant';
  return 'ai.plan.createdBy.aiTool';
}

function planStatusVariant(status: AiEditPlan['status']): 'neutral' | 'info' | 'ok' | 'warn' | 'danger' | 'violet' {
  switch (status) {
    case 'trial-ready':
      return 'ok';
    case 'trial-failed':
      return 'danger';
    case 'applied':
      return 'ok';
    case 'expired':
      return 'warn';
    case 'discarded':
      return 'neutral';
    default:
      return 'info';
  }
}

function validationVariant(status: LayoutValidationReport['status'] | 'none' | undefined): 'neutral' | 'ok' | 'warn' | 'danger' | 'info' {
  switch (status) {
    case 'satisfied':
      return 'ok';
    case 'partial':
      return 'warn';
    case 'unsatisfied':
      return 'danger';
    case 'compile-failed':
      return 'danger';
    case 'unverifiable':
      return 'info';
    default:
      return 'neutral';
  }
}

function checkIcon(status: ValidationCheck['status']) {
  if (status === 'pass') return CheckCircle2;
  if (status === 'fail') return XCircle;
  return CircleAlert;
}

function checkClass(status: ValidationCheck['status']): string {
  if (status === 'pass') return 'text-ok';
  if (status === 'fail') return 'text-danger';
  if (status === 'warn') return 'text-warn';
  return 'text-faint';
}

export function AiPlanCard({ plan, projectId, isLatest, onReplacePlan, onApplied, onDiscarded, onNotify }: AiPlanCardProps) {
  const { t } = useI18n();
  const [directions, setDirections] = useState<Record<string, DirectionValue>>(() => initialDirections(plan));
  const [busy, setBusy] = useState<BusyKind | null>(null);
  const [error, setError] = useState<{ code?: string; message: string; stale?: boolean } | null>(null);
  const [showDiff, setShowDiff] = useState(true);
  const [pdfOpen, setPdfOpen] = useState(false);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const pdfUrlRef = useRef<string | null>(null);

  const planSignature = plan.planId + '|' + plan.updatedAt + '|' + plan.status + '|' + (plan.directionConfirmations ?? []).map((entry) => entry.column + ':' + entry.direction + ':' + (entry.confirmed ? '1' : '0')).join(',');
  useEffect(() => {
    setDirections(initialDirections(plan));
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planSignature]);

  useEffect(() => {
    return () => {
      if (pdfUrlRef.current) {
        URL.revokeObjectURL(pdfUrlRef.current);
        pdfUrlRef.current = null;
      }
    };
  }, []);

  const validation = planValidation(plan);
  const trial = plan.trial ?? null;
  const gate = planApplyGate(plan);
  const needsConfirm = planNeedsDirectionConfirmation(plan);
  const confirmations = plan.directionConfirmations ?? [];
  const selectable = confirmations.filter((entry) => (entry.required || !entry.certain) && !entry.confirmed);
  const allSelected = selectable.every((entry) => Boolean(directions[String(entry.column)]));
  const canApply = gate.canApply && !needsConfirm && !busy;
  const candidateUrl = candidatePdfUrlForPlan(plan, projectId);
  const isApplied = plan.status === 'applied';
  const isDiscarded = plan.status === 'discarded';
  const isExpired = plan.status === 'expired';
  const isClosed = isApplied || isDiscarded || isExpired;

  const patchLines = useMemo(
    () =>
      (plan.patches ?? []).map((patch) => ({
        patch,
        lines: diffPatchLines(patch.originalText, patch.newText),
      })),
    [plan.patches],
  );

  const directionLabel = useCallback((value: DirectionValue): string => t('ai.plan.direction.' + value), [t]);

  const resolveDirectionPayload = useCallback((): Record<string, DirectionValue> => {
    const out: Record<string, DirectionValue> = {};
    for (const entry of plan.directionConfirmations ?? []) {
      const key = String(entry.column);
      const chosen = directions[key] ?? (entry.confirmed ? entry.direction : undefined) ?? (!entry.required && entry.certain ? entry.direction : undefined);
      if (chosen) out[key] = chosen;
    }
    return out;
  }, [directions, plan.directionConfirmations]);

  const closePdf = useCallback(() => {
    setPdfOpen(false);
    if (pdfUrlRef.current) {
      URL.revokeObjectURL(pdfUrlRef.current);
      pdfUrlRef.current = null;
    }
    setPdfUrl(null);
  }, []);

  const handlePreviewPdf = async (): Promise<void> => {
    if (!candidateUrl || busy) return;
    setBusy('pdf');
    setError(null);
    try {
      const bytes = await fetchCandidatePdfBytes(candidateUrl);
      const blob = new Blob([bytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      if (pdfUrlRef.current) URL.revokeObjectURL(pdfUrlRef.current);
      pdfUrlRef.current = url;
      setPdfUrl(url);
      setPdfOpen(true);
    } catch (err) {
      const classified = classifyAiError(err);
      setError({ code: String(classified.code), message: classified.message });
      onNotify('error', t('ai.plan.pdfFailed'), classified.message);
    } finally {
      setBusy(null);
    }
  };

  const handleConfirmDirections = async (): Promise<void> => {
    if (!allSelected || busy) return;
    setBusy('confirm');
    setError(null);
    try {
      const confirmedDirections = resolveDirectionPayload();
      const result = await confirmAiPlanDirections(plan.planId, { projectId, confirmedDirections, autoTrial: true });
      if (result && result.ok && result.plan) {
        const nextPlan: AiEditPlan =
          result.trial && !result.plan.trial ? { ...result.plan, trial: result.trial } : result.plan;
        onReplacePlan(nextPlan, {
          previousPlanId: plan.planId,
          supersededPlanId: result.supersededPlanId ?? plan.planId,
        });
        onNotify(
          'success',
          t('ai.plan.directionsConfirmed'),
          result.warnings && result.warnings.length ? result.warnings.join(' · ') : t('ai.plan.directionsConfirmedDesc'),
        );
      } else {
        const err = result?.error;
        const stale = isStalePlanErrorCode(err?.code);
        setError({ code: err?.code, message: err?.message ?? t('ai.plan.confirmFailed'), stale });
        onNotify('error', stale ? t('ai.plan.staleTitle') : t('ai.plan.confirmFailed'), err?.message);
      }
    } catch (err) {
      const classified = classifyAiError(err);
      const stale = isStalePlanErrorCode(String(classified.code));
      setError({ code: String(classified.code), message: classified.message, stale });
      onNotify('error', stale ? t('ai.plan.staleTitle') : t('ai.plan.confirmFailed'), classified.message);
    } finally {
      setBusy(null);
    }
  };

  const handleApply = async (): Promise<void> => {
    if (!canApply) return;
    setBusy('apply');
    setError(null);
    try {
      const confirmedDirections = resolveDirectionPayload();
      const response = (await applyAiPlan(plan.planId, {
        projectId,
        confirm: true,
        ...(Object.keys(confirmedDirections).length ? { confirmedDirections } : {}),
      })) as AiPlanApplyResponse & { plan?: AiEditPlan };
      if (!response || response.ok !== true) {
        const code = response?.error?.code;
        const stale = isStalePlanErrorCode(code);
        setError({ code, message: response?.message || t('ai.plan.applyFailed'), stale });
        onNotify('error', stale ? t('ai.plan.staleTitle') : t('ai.plan.applyFailed'), response?.message);
        return;
      }
      const nextPlan: AiEditPlan = response.plan ?? {
        ...plan,
        status: 'applied',
        appliedAt: new Date().toISOString(),
        transactionId: response.transactionId,
        requiresDirectionConfirmation: false,
        directionConfirmations: confirmations.map((entry) => ({
          ...entry,
          confirmed: true,
          direction: directions[String(entry.column)] ?? entry.direction,
        })),
      };
      onApplied(nextPlan, response);
    } catch (err) {
      const classified = classifyAiError(err);
      const stale = isStalePlanErrorCode(String(classified.code));
      setError({ code: String(classified.code), message: classified.message, stale });
      onNotify('error', stale ? t('ai.plan.staleTitle') : t('ai.plan.applyFailed'), classified.message);
    } finally {
      setBusy(null);
    }
  };

  const handleDiscard = async (): Promise<void> => {
    if (busy || isClosed) return;
    setBusy('discard');
    setError(null);
    try {
      const result = await discardAiPlan(plan.planId, projectId);
      if (result && result.ok !== false) {
        const nextPlan: AiEditPlan = result.plan ?? { ...plan, status: 'discarded', updatedAt: new Date().toISOString() };
        onDiscarded(nextPlan);
        onNotify('info', t('ai.plan.discardedToast'), t('ai.plan.discardedToastDesc'));
      } else {
        const err = (result as unknown as { error?: { code?: string; message?: string } })?.error;
        setError({ code: err?.code, message: err?.message ?? t('ai.plan.discardFailed') });
        onNotify('error', t('ai.plan.discardFailed'), err?.message);
      }
    } catch (err) {
      const classified = classifyAiError(err);
      setError({ code: String(classified.code), message: classified.message });
      onNotify('error', t('ai.plan.discardFailed'), classified.message);
    } finally {
      setBusy(null);
    }
  };

  const applyGateText = (() => {
    switch (gate.reason) {
      case 'directions':
        return t('ai.plan.gate.directions');
      case 'trial-required':
        return t('ai.plan.gate.trialRequired');
      case 'trial-failed':
        return t('ai.plan.gate.trialFailed');
      case 'protected':
        return t('ai.plan.gate.protected');
      case 'applied':
        return t('ai.plan.gate.applied');
      case 'discarded':
        return t('ai.plan.gate.discarded');
      case 'expired':
        return t('ai.plan.gate.expired');
      default:
        return t('ai.plan.gate.ready');
    }
  })();

  const protection = plan.protectedContentCheck;
  const protectionBadge = protection
    ? !protection.ok
      ? { label: t('ai.plan.protection.failed'), variant: 'danger' as const }
      : protection.mode === 'suggestion'
        ? { label: t('ai.plan.protection.suggestion'), variant: 'warn' as const }
        : { label: t('ai.plan.protection.ok'), variant: 'ok' as const }
    : null;

  return (
    <div
      data-testid="ai-plan-card"
      data-plan-id={plan.planId}
      data-plan-kind={plan.kind}
      data-plan-status={plan.status}
      className={cn(
        'mt-2.5 overflow-hidden rounded-lg border bg-panel/95 shadow-[var(--shadow-sm)]',
        isApplied ? 'border-ok/40' : isDiscarded || isExpired ? 'border-line' : 'border-accent-line/60',
      )}
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line bg-surface/70 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <FileDiff className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
            <span className="text-[12px] font-semibold leading-snug text-ink">{plan.title}</span>
            <Badge variant="neutral" size="xs">{t(planKindKey(plan.kind))}</Badge>
            <Badge variant={planStatusVariant(plan.status)} size="xs" dot>{t(planStatusKey(plan.status))}</Badge>
            {plan.model ? (
              <Badge variant={plan.model.isTest ? 'violet' : 'neutral'} size="xs">
                {plan.model.isTest ? t('ai.plan.modelTest') : t('ai.plan.modelReal')}
              </Badge>
            ) : null}
            {!isLatest ? <Badge variant="outline" size="xs">{t('ai.plan.older')}</Badge> : null}
          </div>
          {plan.summary ? <p className="mt-1 text-[11px] leading-relaxed text-muted">{plan.summary}</p> : null}
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[9.5px] text-faint">
            <span className="mono">{plan.planId}</span>
            {plan.createdBy ? <span>· {t(planCreatedByKey(plan.createdBy))}</span> : null}
          </div>
        </div>
      </div>

      {/* Explicit "nothing applied yet" state */}
      <div
        data-testid="ai-plan-not-applied"
        className={cn(
          'flex items-start gap-2 border-b border-line/70 px-3 py-2 text-[10.5px] leading-snug',
          isApplied ? 'bg-ok-soft/60 text-ink-2' : isDiscarded || isExpired ? 'bg-surface-2/60 text-muted' : 'bg-info-soft/40 text-ink-2',
        )}
      >
        {isApplied ? (
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" aria-hidden="true" />
        ) : isDiscarded || isExpired ? (
          <X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" aria-hidden="true" />
        ) : (
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-info" aria-hidden="true" />
        )}
        <span>
          {isApplied
            ? t('ai.plan.appliedNotice', { tx: plan.transactionId ?? '—' })
            : isDiscarded
              ? t('ai.plan.discardedNotice')
              : isExpired
                ? t('ai.plan.expiredNotice')
                : t('ai.plan.notAppliedNotice')}
        </span>
      </div>

      <div className="space-y-2.5 px-3 py-2.5">
        {/* Warnings */}
        {plan.warnings && plan.warnings.length > 0 ? (
          <div data-testid="ai-plan-warnings" className="rounded-md border border-warn/25 bg-warn-soft/50 px-2.5 py-2">
            <div className="flex items-center gap-1.5 text-[10.5px] font-semibold text-warn">
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              {t('ai.plan.warningsTitle', { count: plan.warnings.length })}
            </div>
            <ul className="mt-1 space-y-0.5">
              {plan.warnings.map((warning, index) => (
                <li key={index} className="flex items-start gap-1.5 text-[10.5px] leading-snug text-ink-2">
                  <span className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-warn" aria-hidden="true" />
                  <span className="break-words">{warning}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {/* Protected content check */}
        {protection && protectionBadge ? (
          <div data-testid="ai-plan-protection" data-ok={protection.ok ? 'true' : 'false'} data-mode={protection.mode} className="rounded-md border border-line bg-surface/50 px-2.5 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {protection.ok ? (
                <ShieldCheck className="h-3.5 w-3.5 text-ok" aria-hidden="true" />
              ) : (
                <ShieldAlert className="h-3.5 w-3.5 text-danger" aria-hidden="true" />
              )}
              <span className="text-[11px] font-semibold text-ink-2">{t('ai.plan.protection.title')}</span>
              <Badge variant={protectionBadge.variant} size="xs" dot>{protectionBadge.label}</Badge>
            </div>
            {protection.summary ? <div className="mt-1 text-[10.5px] leading-snug text-muted">{protection.summary}</div> : null}
            {protection.violations && protection.violations.length > 0 ? (
              <ul className="mt-1 space-y-1">
                {protection.violations.slice(0, 6).map((violation, index) => (
                  <li key={index} className="rounded-sm border border-danger/20 bg-danger-soft/40 px-1.5 py-1 text-[10px] leading-snug">
                    <span className="mono font-medium text-danger">{violation.kind}</span>
                    <span className="text-ink-2"> · {violation.message}</span>
                    {violation.before || violation.after ? (
                      <div className="mono mt-0.5 flex flex-wrap gap-1 text-[9.5px] text-faint">
                        {violation.before ? <span className="rounded-sm bg-danger-soft px-1 line-through">{violation.before.slice(0, 80)}</span> : null}
                        {violation.after ? <span className="rounded-sm bg-ok-soft px-1">{violation.after.slice(0, 80)}</span> : null}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        {/* Direction confirmations */}
        {confirmations.length > 0 ? (
          <div data-testid="ai-plan-directions" className="rounded-md border border-line bg-surface/50 px-2.5 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold text-ink-2">{t('ai.plan.directionsTitle')}</span>
              {needsConfirm ? (
                <Badge variant="warn" size="xs" dot>{t('ai.plan.directionsRequiredBadge')}</Badge>
              ) : (
                <Badge variant="ok" size="xs" dot>{t('ai.plan.directionsDoneBadge')}</Badge>
              )}
            </div>
            <p className="mt-0.5 text-[10px] leading-snug text-faint">
              {needsConfirm ? t('ai.plan.directionsHint') : t('ai.plan.directionsDoneHint')}
            </p>
            <div className="mt-1.5 space-y-1.5">
              {confirmations.map((entry: DirectionConfirmation) => {
                const key = String(entry.column);
                const canSelect = (entry.required || !entry.certain) && !entry.confirmed && needsConfirm && !isClosed;
                const current = directions[key] ?? (entry.confirmed ? entry.direction : undefined) ?? (!entry.required && entry.certain ? entry.direction : undefined);
                return (
                  <div
                    key={entry.column}
                    data-testid={'ai-plan-direction-row-' + entry.column}
                    className={cn(
                      'rounded-md border px-2 py-1.5',
                      entry.required && !entry.confirmed ? 'border-warn/35 bg-warn-soft/30' : 'border-line bg-panel/60',
                    )}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11.5px] font-medium text-ink">{entry.header}</span>
                      <span className="mono rounded-sm border border-line bg-surface px-1 py-[1px] text-[9px] text-faint">#{entry.column}</span>
                      {entry.confirmed ? (
                        <Badge variant="ok" size="xs">{t('ai.plan.direction.confirmedBadge')}</Badge>
                      ) : entry.required ? (
                        <Badge variant="warn" size="xs" dot>{t('ai.plan.direction.requiredBadge')}</Badge>
                      ) : (
                        <Badge variant="neutral" size="xs">{t('ai.plan.direction.autoBadge')}</Badge>
                      )}
                      <span className="text-[10px] text-faint">
                        {t('ai.plan.direction.proposed', { direction: directionLabel(entry.direction) })}
                      </span>
                    </div>
                    {entry.reason ? <div className="mt-0.5 text-[10px] leading-snug text-faint">{entry.reason}</div> : null}
                    {canSelect ? (
                      <div className="mt-1 flex items-center gap-1.5">
                        <label htmlFor={'ai-plan-direction-' + entry.column} className="sr-only">
                          {t('ai.plan.direction.selectLabel', { header: entry.header })}
                        </label>
                        <select
                          id={'ai-plan-direction-' + entry.column}
                          data-testid={'ai-plan-direction-' + entry.column}
                          aria-label={t('ai.plan.direction.selectLabel', { header: entry.header })}
                          className="select-base h-7 min-w-0 flex-1 text-[11px]"
                          value={directions[key] ?? ''}
                          onChange={(event) => {
                            const value = event.target.value as DirectionValue | '';
                            setDirections((prev) => {
                              const next = { ...prev };
                              if (value) next[key] = value;
                              else delete next[key];
                              return next;
                            });
                            setError(null);
                          }}
                        >
                          <option value="">{t('ai.plan.direction.choose')}</option>
                          <option value="max">{t('ai.plan.direction.max')}</option>
                          <option value="min">{t('ai.plan.direction.min')}</option>
                          <option value="none">{t('ai.plan.direction.none')}</option>
                        </select>
                      </div>
                    ) : current && (entry.confirmed || !entry.required || !needsConfirm) ? (
                      <div className="mt-1 text-[10.5px] text-ink-2">
                        {t('ai.plan.direction.effective', { direction: directionLabel(current) })}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
            {needsConfirm ? (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <span className={cn('text-[10px] leading-snug', allSelected ? 'text-ok' : 'text-warn')}>
                  {allSelected ? t('ai.plan.direction.readyHint') : t('ai.plan.direction.selectHint')}
                </span>
                <Button
                  data-testid="ai-plan-confirm-directions"
                  size="xs"
                  variant="primary"
                  loading={busy === 'confirm'}
                  disabled={!allSelected || Boolean(busy) || isClosed}
                  onClick={() => void handleConfirmDirections()}
                >
                  {t('ai.plan.direction.confirm')}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Patch diff */}
        <div>
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <span className="eyebrow flex items-center gap-1.5">
              <FileDiff className="h-3 w-3 text-accent" aria-hidden="true" />
              {t('ai.plan.diffTitle')}
              <Badge variant="neutral" size="xs">{t('ai.plan.patchesCount', { count: plan.patches?.length ?? 0 })}</Badge>
            </span>
            <button
              type="button"
              onClick={() => setShowDiff((value) => !value)}
              aria-expanded={showDiff}
              className="rounded-sm px-1 py-0.5 text-[10px] text-faint transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              {showDiff ? t('ai.plan.hideDiff') : t('ai.plan.showDiff')}
            </button>
          </div>
          {showDiff ? (
            <div data-testid="ai-plan-diff" className="overflow-hidden rounded-md border border-line bg-canvas/60">
              {patchLines.length === 0 ? (
                <div className="px-2.5 py-2.5 text-[10.5px] leading-snug text-faint">{t('ai.plan.noPatches')}</div>
              ) : (
                patchLines.map(({ patch, lines }, index) => (
                  <div key={index} className="border-b border-line/60 last:border-b-0">
                    <div className="flex flex-wrap items-center gap-1.5 bg-surface-2/70 px-2 py-1 text-[10px] text-muted">
                      <span className="mono font-medium text-ink-2">{patch.file}</span>
                      <span className="mono text-faint">[{patch.start}, {patch.end})</span>
                      {patch.reason ? <span className="min-w-0 truncate text-faint">· {patch.reason}</span> : null}
                    </div>
                    <div className="max-h-[240px] overflow-auto p-1.5 font-mono text-[10.5px] leading-[1.55]">
                      {lines.length === 0 ? (
                        <div className="px-1 text-[10px] text-faint">{t('ai.plan.diffEmpty')}</div>
                      ) : (
                        lines.slice(0, 180).map((line, lineIndex) => (
                          <div
                            key={lineIndex}
                            className={cn(
                              'whitespace-pre-wrap break-words rounded-sm px-1',
                              line.kind === 'add'
                                ? 'bg-ok-soft/70 text-ok'
                                : line.kind === 'del'
                                  ? 'bg-danger-soft/70 text-danger'
                                  : 'text-muted',
                            )}
                          >
                            <span className="mr-1 select-none opacity-60" aria-hidden="true">
                              {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                            </span>
                            {line.text || ' '}
                          </div>
                        ))
                      )}
                      {lines.length > 180 ? (
                        <div className="px-1 pt-1 text-[10px] text-faint">{t('ai.plan.diffTruncated', { count: lines.length - 180 })}</div>
                      ) : null}
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : null}
        </div>

        {/* Trial & layout validation */}
        <div
          data-testid="ai-plan-validation"
          data-status={validation?.status ?? 'none'}
          data-trial-status={trial?.status ?? 'none'}
          className="rounded-md border border-line bg-surface/50 px-2.5 py-2"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-ink-2">{t('ai.plan.validationTitle')}</span>
            {validation ? (
              <Badge variant={validationVariant(validation.status)} size="xs" dot>
                {t('ai.plan.validationStatus.' + validation.status)}
              </Badge>
            ) : (
              <Badge variant="neutral" size="xs" dot>
                {t('ai.plan.validationStatus.none')}
              </Badge>
            )}
            {trial ? (
              <Badge variant={trial.ok ? 'ok' : 'danger'} size="xs">
                {t('ai.plan.trialInfo', { pages: trial.pages, errors: trial.errors, warnings: trial.warnings })}
              </Badge>
            ) : null}
          </div>

          {validation ? (
            <>
              <div className="mt-1 text-[10.5px] leading-snug text-muted">{validation.summary}</div>
              <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[9.5px] text-faint">
                <span>{t('ai.plan.pageCount', { before: validation.pageCountBefore, after: validation.pageCountAfter })}</span>
                <span>· {t('ai.plan.newDiagnostics', { errors: validation.newErrors.length, warnings: validation.newWarnings.length })}</span>
                {trial?.candidateId ? <span className="mono">· {trial.candidateId}</span> : null}
              </div>
              {validation.checks && validation.checks.length > 0 ? (
                <ul className="mt-1.5 space-y-1">
                  {validation.checks.map((check) => {
                    const Icon = checkIcon(check.status);
                    return (
                      <li key={check.id} data-testid={'ai-plan-check-' + check.id} data-check-status={check.status} className="flex items-start gap-1.5 text-[10.5px] leading-snug">
                        <Icon className={cn('mt-0.5 h-3 w-3 shrink-0', checkClass(check.status))} aria-hidden="true" />
                        <div className="min-w-0 flex-1">
                          <span className="font-medium text-ink-2">{check.label}</span>
                          {check.before !== undefined && check.before !== null || check.after !== undefined && check.after !== null ? (
                            <span className="mono ml-1 text-[9.5px] text-faint">
                              {check.before !== undefined && check.before !== null ? String(check.before) : '—'} → {check.after !== undefined && check.after !== null ? String(check.after) : '—'}
                            </span>
                          ) : null}
                          {check.detail ? <div className="text-[10px] leading-snug text-faint">{check.detail}</div> : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </>
          ) : (
            <div className="mt-1 text-[10.5px] leading-snug text-muted">
              {plan.status === 'trial-failed' || trial?.ok === false
                ? t('ai.plan.validationTrialFailed')
                : t('ai.plan.validationNone')}
            </div>
          )}

          {plan.tableEdit && plan.tableEdit.changedCells?.length ? (
            <div className="mt-1.5 text-[10px] leading-snug text-faint">
              {t('ai.plan.tableEditSummary', { cells: plan.tableEdit.changedCells.length, highlights: plan.tableEdit.highlightChanges?.length ?? 0 })}
            </div>
          ) : null}
          {plan.textEdit ? (
            <div className="mt-1 text-[10px] leading-snug text-faint">
              {t('ai.plan.textEditSummary', { file: plan.textEdit.file, action: plan.textEdit.action ?? plan.textEdit.kind })}
            </div>
          ) : null}
          {!validation && plan.status !== 'trial-failed' ? (
            <div className="mt-1 rounded-sm border border-dashed border-line px-2 py-1 text-[10px] leading-snug text-faint">
              {t('ai.plan.trialRequiredHint')}
            </div>
          ) : null}
        </div>

        {/* Error (stale/conflict/apply failure) */}
        {error ? (
          <div
            data-testid="ai-plan-error"
            data-code={error.code ?? ''}
            data-stale={error.stale ? 'true' : 'false'}
            role="alert"
            className={cn(
              'flex items-start gap-2 rounded-md border px-2.5 py-2 text-[10.5px] leading-snug',
              error.stale ? 'border-warn/40 bg-warn-soft/60 text-ink-2' : 'border-danger/35 bg-danger-soft/50 text-danger',
            )}
          >
            {error.stale ? <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" /> : <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
            <div className="min-w-0 flex-1">
              <div className="font-semibold">
                {error.stale ? t('ai.plan.staleTitle') : t('ai.plan.errorTitle')}
                {error.code ? <span className="mono ml-1 text-[9.5px] font-normal opacity-75">{error.code}</span> : null}
              </div>
              <div className="mt-0.5 break-words">{error.stale ? t('ai.plan.staleDesc') + ' ' + error.message : error.message}</div>
              {error.stale ? <div className="mt-0.5 text-[10px] text-faint">{t('ai.plan.staleHint')}</div> : null}
            </div>
            <button type="button" aria-label={t('common.dismiss')} className="shrink-0 rounded-sm p-0.5 hover:bg-black/10" onClick={() => setError(null)}>
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            data-testid="ai-plan-apply"
            size="sm"
            variant="primary"
            icon={Play}
            loading={busy === 'apply'}
            disabled={!canApply || Boolean(busy)}
            onClick={() => void handleApply()}
            title={applyGateText}
          >
            {t('ai.plan.apply')}
          </Button>
          <Button
            data-testid="ai-plan-preview-pdf"
            size="sm"
            variant="secondary"
            icon={Eye}
            loading={busy === 'pdf'}
            disabled={!candidateUrl || Boolean(busy)}
            onClick={() => void handlePreviewPdf()}
            title={candidateUrl ? t('ai.plan.previewPdfHint') : t('ai.plan.noCandidatePdf')}
          >
            {t('ai.plan.previewPdf')}
          </Button>
          <Button
            data-testid="ai-plan-discard"
            size="sm"
            variant="ghost"
            icon={Trash2}
            loading={busy === 'discard'}
            disabled={Boolean(busy) || isClosed}
            onClick={() => void handleDiscard()}
          >
            {t('ai.plan.discard')}
          </Button>
          <span className={cn('ml-auto text-right text-[9.5px] leading-snug', gate.canApply ? 'text-ok' : 'text-faint')}>{applyGateText}</span>
        </div>
      </div>

      <Modal
        open={pdfOpen}
        onClose={closePdf}
        title={t('ai.plan.previewPdfTitle')}
        description={t('ai.plan.previewPdfDesc', { plan: plan.planId })}
        size="xl"
        icon={<Eye className="h-4 w-4" />}
        footer={
          <>
            <Button
              size="sm"
              variant="secondary"
              icon={ExternalLink}
              disabled={!pdfUrl}
              onClick={() => {
                if (pdfUrl) window.open(pdfUrl, '_blank', 'noopener,noreferrer');
              }}
            >
              {t('ai.plan.openInNewTab')}
            </Button>
            <Button size="sm" variant="primary" onClick={closePdf}>
              {t('common.close')}
            </Button>
          </>
        }
      >
        {pdfUrl ? (
          <iframe
            data-testid="ai-plan-pdf-frame"
            title={t('ai.plan.previewPdfTitle')}
            src={pdfUrl}
            className="h-[68vh] w-full rounded-md border border-line bg-white"
          />
        ) : (
          <div className="flex h-[40vh] items-center justify-center text-[12px] text-muted">{t('ai.plan.pdfFailed')}</div>
        )}
      </Modal>
    </div>
  );
}
