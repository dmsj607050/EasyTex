import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/cn';

export type BadgeVariant = 'neutral' | 'accent' | 'ok' | 'warn' | 'danger' | 'info' | 'violet' | 'teal' | 'outline';

const variants: Record<BadgeVariant, string> = {
  neutral: 'bg-surface-2 text-muted border-line',
  accent: 'bg-accent-soft text-accent border-accent-line/60',
  ok: 'bg-ok-soft text-ok border-ok/25',
  warn: 'bg-warn-soft text-warn border-warn/25',
  danger: 'bg-danger-soft text-danger border-danger/25',
  info: 'bg-info-soft text-info border-info/25',
  violet: 'bg-violet-soft text-violet border-violet/25',
  teal: 'bg-teal-soft text-teal border-teal/25',
  outline: 'bg-transparent text-ink-2 border-line-strong',
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
  size?: 'xs' | 'sm';
  dot?: boolean;
  dotClassName?: string;
  children?: ReactNode;
}

export function Badge({ variant = 'neutral', size = 'sm', dot, dotClassName, className, children, ...rest }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm border font-medium leading-none',
        size === 'xs' ? 'h-[18px] px-1.5 text-[10px]' : 'h-[21px] px-2 text-[10.5px]',
        variants[variant],
        className,
      )}
      {...rest}
    >
      {dot ? <span className={cn('h-1.5 w-1.5 rounded-full bg-current', dotClassName)} aria-hidden="true" /> : null}
      {children}
    </span>
  );
}
