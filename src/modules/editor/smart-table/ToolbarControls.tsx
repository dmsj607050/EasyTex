import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/cn';

export interface ToolSegmentedOption<T extends string> {
  value: T;
  label: string;
  testId: string;
  title?: string;
  icon?: LucideIcon;
}

interface ToolSegmentedProps<T extends string> {
  options: ToolSegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
}

/**
 * Compact segmented control matching src/components/ui/Segmented visuals.
 * Local variant because the shared Segmented does not forward per-option data-testid
 * (Smart Table e2e relies on st-style-* and st-placement-* test ids).
 */
export function ToolSegmented<T extends string>({ options, value, onChange, ariaLabel }: ToolSegmentedProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="inline-flex items-center rounded-md border border-line bg-surface-2/70 p-0.5"
    >
      {options.map((option) => {
        const Icon = option.icon;
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            data-testid={option.testId}
            title={option.title}
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              'st-seg-btn inline-flex h-6 items-center justify-center gap-1.5 whitespace-nowrap rounded-[5px] px-2 transition-colors duration-100',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
              active ? 'bg-surface shadow-sm ring-1 ring-line-strong' : 'hover:bg-surface/60',
            )}
          >
            {Icon ? <Icon className="h-3.5 w-3.5" aria-hidden="true" /> : null}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

interface ToolSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  testId: string;
  title?: string;
  disabled?: boolean;
}

/**
 * Inline switch matching src/components/ui/Switch visuals; the track and label form a
 * single role="switch" button so the data-testid lands on the real control.
 */
export function ToolSwitch({ checked, onChange, label, testId, title, disabled = false }: ToolSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-testid={testId}
      title={title ?? label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'st-switch group inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-1 transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
        disabled && 'cursor-not-allowed',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors duration-150',
          checked ? 'border-accent bg-accent' : 'border-line-strong bg-surface-3',
          disabled && 'opacity-50',
        )}
      >
        <span
          className={cn(
            'pointer-events-none block h-2.5 w-2.5 rounded-full shadow-sm transition-transform duration-150',
            checked ? 'translate-x-[13px] bg-accent-ink' : 'translate-x-[2px] bg-white',
          )}
        />
      </span>
      <span className="whitespace-nowrap">{label}</span>
    </button>
  );
}
