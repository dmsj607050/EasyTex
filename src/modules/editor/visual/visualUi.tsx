import { CircleAlert, CircleCheck, CircleDashed, Image as ImageIcon, Table2, TriangleAlert } from 'lucide-react';
import type { Confidence, MappedFloatGeometry, ValidationStatus } from '@shared/visualContracts';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { confidenceLabel } from '@/lib/visual/intent';

export function ObjectTypeIcon({ type, className }: { type: 'figure' | 'table'; className?: string }) {
  return type === 'table' ? (
    <Table2 className={cn('h-3.5 w-3.5', className)} aria-hidden="true" />
  ) : (
    <ImageIcon className={cn('h-3.5 w-3.5', className)} aria-hidden="true" />
  );
}

export function ConfidenceDot({ confidence, mapped, className }: { confidence: Confidence; mapped?: boolean; className?: string }) {
  if (mapped === false) return <span className={cn('vis-object-dot is-unmapped', className)} aria-hidden="true" />;
  return (
    <span
      className={cn(
        'vis-object-dot',
        confidence === 'medium' && 'is-medium',
        confidence === 'low' && 'is-low',
        className,
      )}
      aria-hidden="true"
    />
  );
}

export function ConfidenceBadge({ mapped }: { mapped: MappedFloatGeometry }) {
  const { t } = useI18n();
  if (!mapped.mapped) {
    return <span className="vis-badge is-warn-dashed" data-testid="layout-confidence-badge">{t('visual.inspector.objectUnmapped')}</span>;
  }
  const variant = mapped.confidence === 'high' ? 'is-ok' : mapped.confidence === 'medium' ? 'is-warn' : 'is-danger';
  return (
    <span className={cn('vis-badge', variant)} data-testid="layout-confidence-badge">
      {confidenceLabel(mapped.confidence, t)}
      {mapped.ambiguous ? ' · ' + t('visual.inspector.ambiguousShort') : ''}
    </span>
  );
}

export function ValidationStatusBadge({ status, className }: { status: ValidationStatus; className?: string }) {
  const { t } = useI18n();
  const map: Record<ValidationStatus, { variant: string; key: string }> = {
    satisfied: { variant: 'is-ok', key: 'visual.validation.status.satisfied' },
    partial: { variant: 'is-warn', key: 'visual.validation.status.partial' },
    unsatisfied: { variant: 'is-danger', key: 'visual.validation.status.unsatisfied' },
    'compile-failed': { variant: 'is-danger', key: 'visual.validation.status.compileFailed' },
    unverifiable: { variant: 'is-warn', key: 'visual.validation.status.unverifiable' },
  };
  const entry = map[status] ?? { variant: '', key: 'visual.validation.status.unverifiable' };
  return (
    <span className={cn('vis-badge', entry.variant, className)} data-status={status}>
      {t(entry.key)}
    </span>
  );
}

export function CheckStatusIcon({ status }: { status: 'pass' | 'warn' | 'fail' | 'unknown' }) {
  if (status === 'pass') return <CircleCheck className="vis-check-icon h-3.5 w-3.5" aria-hidden="true" />;
  if (status === 'warn') return <TriangleAlert className="vis-check-icon h-3.5 w-3.5" aria-hidden="true" />;
  if (status === 'fail') return <CircleAlert className="vis-check-icon h-3.5 w-3.5" aria-hidden="true" />;
  return <CircleDashed className="vis-check-icon h-3.5 w-3.5" aria-hidden="true" />;
}

export function formatPt(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(1);
}

export function formatRect(rect: { x: number; y: number; width: number; height: number } | null | undefined): string {
  if (!rect) return '—';
  return formatPt(rect.width) + ' × ' + formatPt(rect.height) + ' pt @ (' + formatPt(rect.x) + ', ' + formatPt(rect.y) + ')';
}

export function formatPercent(ratio: number | null | undefined): string {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return '—';
  return Math.round(ratio * 100) + '%';
}
