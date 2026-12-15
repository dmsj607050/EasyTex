import type { ReactNode } from 'react';
import { Badge } from '@/components/ui';
import { cn } from '@/lib/cn';
import { clampPct, initials } from '../helpers';
import type { Collaborator } from '@/types';

/* ----------------------------- Project status ----------------------------- */

import type { BadgeVariant } from '@/components/ui';

export function StatusBadge({
  label,
  variant,
  dot = true,
  pulse = false,
  size = 'xs',
  className,
}: {
  label: string;
  variant: BadgeVariant;
  dot?: boolean;
  pulse?: boolean;
  size?: 'xs' | 'sm';
  className?: string;
}) {
  return (
    <Badge
      variant={variant}
      size={size}
      dot={dot}
      dotClassName={pulse ? 'animate-pulse-soft' : undefined}
      className={className}
    >
      {label}
    </Badge>
  );
}

/* ----------------------------- Avatars ----------------------------- */

const AVATAR_SIZES = {
  xs: 'h-[18px] w-[18px] text-[8px]',
  sm: 'h-[21px] w-[21px] text-[8.5px]',
  md: 'h-6 w-6 text-[9.5px]',
} as const;

export function AvatarStack({
  collaborators,
  max = 4,
  size = 'sm',
  ringClass = 'ring-surface',
  className,
}: {
  collaborators: Collaborator[];
  max?: number;
  size?: keyof typeof AVATAR_SIZES;
  ringClass?: string;
  className?: string;
}) {
  if (!collaborators.length) return null;
  const shown = collaborators.slice(0, max);
  const overflow = collaborators.length - shown.length;
  const names = collaborators.map((c) => c.name).join(', ');
  return (
    <span className={cn('inline-flex shrink-0 items-center', className)} title={names}>
      <span className="flex items-center -space-x-1.5" role="img" aria-label={names}>
        {shown.map((person) => (
          <span
            key={person.id}
            aria-hidden="true"
            className={cn(
              'grid shrink-0 place-items-center rounded-full font-bold leading-none text-[#081120] ring-2',
              AVATAR_SIZES[size],
              ringClass,
            )}
            style={{ backgroundColor: person.color }}
          >
            {person.initials || initials(person.name)}
          </span>
        ))}
        {overflow > 0 ? (
          <span
            aria-hidden="true"
            className={cn(
              'grid shrink-0 place-items-center rounded-full bg-surface-3 font-semibold leading-none text-muted ring-2',
              AVATAR_SIZES[size],
              ringClass,
            )}
          >
            +{overflow}
          </span>
        ) : null}
      </span>
    </span>
  );
}

/* ----------------------------- Progress ring ----------------------------- */

export function ProgressRing({
  value,
  size = 88,
  stroke = 7,
  label,
  children,
  className,
}: {
  value: number;
  size?: number;
  stroke?: number;
  label: string;
  children?: ReactNode;
  className?: string;
}) {
  const pct = clampPct(value);
  const radius = 43;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - pct / 100);
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-label={label}
      className={cn('relative inline-flex shrink-0 items-center justify-center', className)}
      style={{ width: size, height: size }}
    >
      <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90" aria-hidden="true">
        <circle
          cx="50"
          cy="50"
          r={radius}
          fill="none"
          strokeWidth={stroke}
          style={{ stroke: 'var(--surface-3)' }}
        />
        {pct > 0 ? (
          <circle
            cx="50"
            cy="50"
            r={radius}
            fill="none"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            style={{ stroke: 'var(--accent)', transition: 'stroke-dashoffset 520ms cubic-bezier(0.2, 0.8, 0.2, 1)' }}
          />
        ) : null}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
    </div>
  );
}
