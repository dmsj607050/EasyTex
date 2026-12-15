import { cn } from '@/lib/cn';

interface ProgressBarProps {
  value: number;
  tone?: 'accent' | 'ok' | 'warn' | 'danger';
  size?: 'xs' | 'sm' | 'md';
  className?: string;
  label?: string;
}

const tones = {
  accent: 'bg-accent',
  ok: 'bg-ok',
  warn: 'bg-warn',
  danger: 'bg-danger',
};

export function ProgressBar({ value, tone = 'accent', size = 'sm', className, label }: ProgressBarProps) {
  const clamped = Math.min(100, Math.max(0, value));
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
      aria-label={label}
      className={cn(
        'w-full overflow-hidden rounded-full bg-surface-3',
        size === 'xs' && 'h-1',
        size === 'sm' && 'h-1.5',
        size === 'md' && 'h-2',
        className,
      )}
    >
      <div className={cn('h-full rounded-full transition-[width] duration-500 ease-out', tones[tone])} style={{ width: clamped + '%' }} />
    </div>
  );
}
