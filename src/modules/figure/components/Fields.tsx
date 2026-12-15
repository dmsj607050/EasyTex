import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/cn';

export function Field({
  label,
  htmlFor,
  hint,
  trailing,
  children,
  className,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  trailing?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('min-w-0', className)}>
      <div className="mb-1.5 flex min-h-[18px] items-center justify-between gap-2">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="truncate text-[11.5px] font-medium text-ink-2">
            {label}
          </label>
        ) : (
          <span className="truncate text-[11.5px] font-medium text-ink-2">{label}</span>
        )}
        {trailing ? <span className="shrink-0 text-[10.5px] tabular-nums text-muted">{trailing}</span> : null}
      </div>
      {children}
      {hint ? <p className="mt-1 text-[10.5px] leading-relaxed text-faint">{hint}</p> : null}
    </div>
  );
}

export function ToggleRow({
  label,
  description,
  checked,
  onChange,
  testId,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  testId: string;
}) {
  const labelId = 'figure-toggle-label-' + testId;
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-line bg-surface-2/40 px-2.5 py-2">
      <div className="min-w-0">
        <div id={labelId} className="text-[12px] font-medium text-ink">
          {label}
        </div>
        {description ? <p className="mt-0.5 text-[10.5px] leading-snug text-muted">{description}</p> : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        data-testid={testId}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full border transition-colors duration-150',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
          checked ? 'border-accent bg-accent' : 'border-line-strong bg-surface-3',
        )}
      >
        <span
          className={cn(
            'pointer-events-none block h-3 w-3 rounded-full shadow-sm transition-transform duration-150',
            checked ? 'translate-x-[14px] bg-accent-ink' : 'translate-x-[2px] bg-white',
          )}
          aria-hidden="true"
        />
      </button>
    </div>
  );
}

export function CardSection({
  icon: Icon,
  title,
  subtitle,
  action,
  children,
  className,
  bodyClassName,
  testId,
}: {
  icon?: LucideIcon;
  title: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  testId?: string;
}) {
  return (
    <section className={cn('panel-card min-w-0 overflow-hidden', className)} data-testid={testId}>
      <header className="flex items-center justify-between gap-2 border-b border-line px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {Icon ? <Icon className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" /> : null}
          <h3 className="truncate text-[12px] font-semibold tracking-[-0.005em] text-ink">{title}</h3>
          {subtitle ? <span className="truncate text-[10.5px] text-faint">{subtitle}</span> : null}
        </div>
        {action ? <div className="flex shrink-0 items-center gap-1.5">{action}</div> : null}
      </header>
      <div className={cn('p-3.5', bodyClassName)}>{children}</div>
    </section>
  );
}
