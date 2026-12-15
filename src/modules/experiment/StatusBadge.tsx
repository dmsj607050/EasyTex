import { Badge } from '@/components/ui';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import type { ExperimentStatus } from '@/types';

const VARIANTS: Record<ExperimentStatus, 'ok' | 'accent' | 'neutral' | 'danger'> = {
  completed: 'ok',
  running: 'accent',
  queued: 'neutral',
  failed: 'danger',
};

interface ExperimentStatusBadgeProps {
  status: ExperimentStatus;
  /** Shown after the label for running runs (e.g. 62%). */
  progress?: number;
  size?: 'xs' | 'sm';
  className?: string;
}

/**
 * Status pill shared by the run list, CSV preview and comparison chips.
 * completed = ok, running = accent + progress %, queued = neutral, failed = danger.
 */
export function ExperimentStatusBadge({ status, progress, size = 'sm', className }: ExperimentStatusBadgeProps) {
  const { t } = useI18n();
  const isRunning = status === 'running';
  const percent = Math.min(100, Math.max(0, Math.round(progress ?? 0)));
  return (
    <Badge
      variant={VARIANTS[status]}
      size={size}
      dot
      dotClassName={isRunning ? 'animate-pulse-soft' : undefined}
      className={cn('tabular-nums', className)}
      data-testid={`exp-status-badge-${status}`}
      data-status={status}
    >
      {t(`experiment.status.${status}`)}
      {isRunning ? ` ${percent}%` : ''}
    </Badge>
  );
}
