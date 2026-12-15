import { cn } from '@/lib/cn';

interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  description?: string;
  disabled?: boolean;
  id?: string;
  className?: string;
  size?: 'sm' | 'md';
}

export function Switch({ checked, onChange, label, description, disabled, id, className, size = 'md' }: SwitchProps) {
  const button = (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex shrink-0 items-center rounded-full border transition-colors duration-150',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
        size === 'sm' ? 'h-4 w-7' : 'h-[18px] w-8',
        checked ? 'border-accent bg-accent' : 'border-line-strong bg-surface-3',
        disabled && 'cursor-not-allowed opacity-50',
      )}
    >
      <span
        className={cn(
          'pointer-events-none block rounded-full bg-white shadow-sm transition-transform duration-150',
          size === 'sm' ? 'h-2.5 w-2.5' : 'h-3 w-3',
          checked ? (size === 'sm' ? 'translate-x-[13px]' : 'translate-x-[14px]') : 'translate-x-[2px]',
          checked && 'bg-accent-ink',
        )}
        aria-hidden="true"
      />
    </button>
  );

  if (!label && !description) return <span className={className}>{button}</span>;

  return (
    <div className={cn('flex items-start justify-between gap-4', className)}>
      <div className="min-w-0">
        {label ? (
          <label htmlFor={id} className="block cursor-pointer text-[12.5px] font-medium text-ink" onClick={() => !disabled && onChange(!checked)}>
            {label}
          </label>
        ) : null}
        {description ? <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted">{description}</p> : null}
      </div>
      {button}
    </div>
  );
}
