import { useId, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { CheckCircle2 } from 'lucide-react';
import { cn } from '@/lib/cn';

/* ----------------------------- Section shell ----------------------------- */

interface SettingsSectionProps {
  id: string;
  icon: LucideIcon;
  title: string;
  description: string;
  children: ReactNode;
}

export function SettingsSection({ id, icon: Icon, title, description, children }: SettingsSectionProps) {
  return (
    <section
      id={'settings-section-' + id}
      data-testid={'settings-section-' + id}
      tabIndex={-1}
      aria-labelledby={'settings-heading-' + id}
      className="st-section"
    >
      <header className="mb-2.5 flex items-start gap-2.5">
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-line bg-surface text-accent">
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2
            id={'settings-heading-' + id}
            className="text-[14.5px] font-semibold tracking-[-0.01em] text-ink"
          >
            {title}
          </h2>
          <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted">{description}</p>
        </div>
      </header>
      <div className="space-y-2.5">{children}</div>
    </section>
  );
}

/* ----------------------------- Cards & rows ----------------------------- */

export function SettingsCard({
  children,
  className,
  divided = true,
}: {
  children: ReactNode;
  className?: string;
  divided?: boolean;
}) {
  return (
    <div
      className={cn(
        'panel-card overflow-hidden',
        divided && 'divide-y divide-line',
        className,
      )}
    >
      {children}
    </div>
  );
}

interface SettingRowProps {
  label: string;
  description?: string;
  htmlFor?: string;
  children?: ReactNode;
  className?: string;
  controlClassName?: string;
  badge?: ReactNode;
}

export function SettingRow({
  label,
  description,
  htmlFor,
  children,
  className,
  controlClassName,
  badge,
}: SettingRowProps) {
  return (
    <div className={cn('flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-3', className)}>
      <div className="min-w-0 flex-1 basis-[220px]">
        <div className="flex flex-wrap items-center gap-1.5">
          {htmlFor ? (
            <label htmlFor={htmlFor} className="block text-[12.5px] font-medium text-ink">
              {label}
            </label>
          ) : (
            <span className="block text-[12.5px] font-medium text-ink">{label}</span>
          )}
          {badge}
        </div>
        {description ? (
          <p className="mt-0.5 max-w-[52ch] text-[11.5px] leading-relaxed text-muted">{description}</p>
        ) : null}
      </div>
      <div className={cn('flex min-w-0 shrink-0 flex-wrap items-center gap-2', controlClassName)}>
        {children}
      </div>
    </div>
  );
}

/* ----------------------------- Switch ----------------------------- */

interface SettingsSwitchProps {
  testId: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
  className?: string;
}

/** Same visual language as the shared Switch primitive, with a direct
 *  data-testid on the switch control (the shared primitive does not forward it). */
export function SettingsSwitch({
  testId,
  checked,
  onChange,
  label,
  description,
  disabled = false,
  className,
}: SettingsSwitchProps) {
  const labelId = useId();
  const descId = useId();
  return (
    <div className={cn('flex items-start justify-between gap-3 px-4 py-3', className)}>
      <div className="min-w-0 flex-1">
        <span id={labelId} className="block text-[12.5px] font-medium text-ink">
          {label}
        </span>
        {description ? (
          <p id={descId} className="mt-0.5 max-w-[60ch] text-[11.5px] leading-relaxed text-muted">
            {description}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={description ? descId : undefined}
        data-testid={testId}
        disabled={disabled}
        onClick={() => {
          if (!disabled) onChange(!checked);
        }}
        className={cn(
          'relative mt-0.5 inline-flex h-[18px] w-8 shrink-0 items-center rounded-full border transition-colors duration-150',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
          checked ? 'border-accent bg-accent' : 'border-line-strong bg-surface-3',
          disabled && 'cursor-not-allowed opacity-50',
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

/* ----------------------------- Option pills ----------------------------- */

export interface PillOption<T extends string> {
  value: T;
  label: string;
  testId?: string;
}

interface OptionPillsProps<T extends string> {
  options: PillOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  testId?: string;
  className?: string;
}

export function OptionPills<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  testId,
  className,
}: OptionPillsProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      data-testid={testId}
      className={cn(
        'inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-md border border-line bg-surface-2/70 p-0.5',
        className,
      )}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            data-testid={option.testId}
            onClick={() => onChange(option.value)}
            className={cn(
              'inline-flex h-7 items-center justify-center gap-1.5 whitespace-nowrap rounded-[5px] px-2.5 text-[12px] font-medium transition-colors duration-100',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
              active
                ? 'bg-surface text-ink shadow-sm ring-1 ring-line-strong'
                : 'text-muted hover:bg-surface/60 hover:text-ink',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/* ----------------------------- Callout ----------------------------- */

type CalloutTone = 'info' | 'warn' | 'ok' | 'neutral';

const CALLOUT_TONES: Record<CalloutTone, string> = {
  info: 'border-info/25 bg-info-soft',
  warn: 'border-warn/25 bg-warn-soft',
  ok: 'border-ok/25 bg-ok-soft',
  neutral: 'border-line bg-surface-2/60',
};

const CALLOUT_ICON_TONES: Record<CalloutTone, string> = {
  info: 'text-info',
  warn: 'text-warn',
  ok: 'text-ok',
  neutral: 'text-muted',
};

interface CalloutProps {
  tone?: CalloutTone;
  icon?: LucideIcon;
  title?: string;
  children: ReactNode;
  testId?: string;
  className?: string;
}

export function Callout({ tone = 'info', icon: Icon, title, children, testId, className }: CalloutProps) {
  return (
    <div
      data-testid={testId}
      className={cn('flex items-start gap-2.5 rounded-lg border px-3.5 py-3', CALLOUT_TONES[tone], className)}
    >
      {Icon ? (
        <Icon className={cn('mt-0.5 h-3.5 w-3.5 shrink-0', CALLOUT_ICON_TONES[tone])} aria-hidden="true" />
      ) : null}
      <div className="min-w-0">
        {title ? <h3 className="text-[12px] font-semibold leading-snug text-ink">{title}</h3> : null}
        <div className={cn('text-[11.5px] leading-relaxed text-muted', title && 'mt-0.5')}>{children}</div>
      </div>
    </div>
  );
}

/* ----------------------------- Saved indicator ----------------------------- */

interface SavedIndicatorProps {
  justSaved: boolean;
  idleLabel: string;
  savedLabel: string;
  testId?: string;
  live?: boolean;
  className?: string;
}

export function SavedIndicator({
  justSaved,
  idleLabel,
  savedLabel,
  testId,
  live = true,
  className,
}: SavedIndicatorProps) {
  return (
    <span
      data-testid={testId}
      aria-live={live ? 'polite' : undefined}
      aria-hidden={live ? undefined : true}
      className={cn(
        'inline-flex items-center gap-1.5 text-[10.5px] font-medium transition-colors',
        justSaved ? 'text-ok' : 'text-muted',
        className,
      )}
    >
      <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
      {justSaved ? savedLabel : idleLabel}
    </span>
  );
}
