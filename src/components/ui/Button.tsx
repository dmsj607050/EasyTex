import type { ButtonHTMLAttributes, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { LoaderCircle } from 'lucide-react';
import { cn } from '@/lib/cn';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'subtle' | 'outline' | 'danger';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg' | 'icon' | 'icon-sm';

const variants: Record<ButtonVariant, string> = {
  primary:
    'bg-accent text-accent-ink border border-transparent hover:bg-accent-strong shadow-sm disabled:opacity-50',
  secondary:
    'bg-surface-2 text-ink border border-line-strong hover:bg-surface-3 hover:border-muted/60 disabled:opacity-50',
  ghost:
    'bg-transparent text-ink-2 border border-transparent hover:bg-surface-2 hover:text-ink disabled:opacity-40',
  subtle:
    'bg-accent-soft text-accent border border-accent-line/60 hover:bg-accent-softer hover:border-accent-line disabled:opacity-50',
  outline:
    'bg-transparent text-ink border border-line-strong hover:bg-surface-2 hover:border-muted/60 disabled:opacity-40',
  danger:
    'bg-danger-soft text-danger border border-transparent hover:border-danger/40 disabled:opacity-50',
};

const sizes: Record<ButtonSize, string> = {
  xs: 'h-6 px-2 text-[11px] gap-1 rounded-sm',
  sm: 'h-7 px-2.5 text-[12px] gap-1.5 rounded-md',
  md: 'h-8 px-3 text-[12.5px] gap-1.5 rounded-md',
  lg: 'h-9 px-4 text-[13px] gap-2 rounded-md',
  icon: 'h-7 w-7 p-0 rounded-md',
  'icon-sm': 'h-6 w-6 p-0 rounded-sm',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: LucideIcon;
  iconRight?: LucideIcon;
  loading?: boolean;
  active?: boolean;
  children?: ReactNode;
}

export function Button({
  variant = 'secondary',
  size = 'sm',
  icon: Icon,
  iconRight: IconRight,
  loading = false,
  active = false,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        'inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap font-medium transition-colors duration-100',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas',
        'disabled:pointer-events-none',
        variants[variant],
        sizes[size],
        active && 'bg-accent-soft text-accent border-accent-line/70',
        className,
      )}
      {...rest}
    >
      {loading ? (
        <LoaderCircle className="h-3.5 w-3.5 animate-spin-slow" aria-hidden="true" />
      ) : Icon ? (
        <Icon className={cn(size === 'xs' || size === 'icon-sm' ? 'h-3 w-3' : 'h-3.5 w-3.5', 'shrink-0')} aria-hidden="true" />
      ) : null}
      {children}
      {IconRight ? <IconRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : null}
    </button>
  );
}

export interface IconButtonProps extends Omit<ButtonProps, 'children' | 'size'> {
  label: string;
  icon: LucideIcon;
  size?: 'sm' | 'md';
  active?: boolean;
}

export function IconButton({ label, icon: Icon, size = 'md', active, variant = 'ghost', className, ...rest }: IconButtonProps) {
  return (
    <Button
      variant={variant}
      size={size === 'sm' ? 'icon-sm' : 'icon'}
      aria-label={label}
      title={label}
      active={active}
      className={className}
      {...rest}
    >
      <Icon className={size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4'} aria-hidden="true" />
    </Button>
  );
}
