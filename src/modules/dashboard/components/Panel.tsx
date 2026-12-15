import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/cn';

export type PanelTone = 'accent' | 'teal' | 'violet' | 'warn' | 'info' | 'neutral';

export const PANEL_TONE_STYLES: Record<PanelTone, string> = {
  accent: 'border-accent-line/50 bg-accent-soft text-accent',
  teal: 'border-teal/25 bg-teal-soft text-teal',
  violet: 'border-violet/25 bg-violet-soft text-violet',
  warn: 'border-warn/25 bg-warn-soft text-warn',
  info: 'border-info/25 bg-info-soft text-info',
  neutral: 'border-line bg-surface-2 text-muted',
};

export function DashboardPanel({ className, children, ...rest }: HTMLAttributes<HTMLElement>) {
  return (
    <section
      className={cn(
        'flex h-full min-w-0 flex-col rounded-lg border border-line bg-surface shadow-sm',
        className,
      )}
      {...rest}
    >
      {children}
    </section>
  );
}

export function DemoTag({ label, tooltip }: { label: string; tooltip?: string }) {
  return (
    <span
      title={tooltip}
      className="inline-flex h-[17px] shrink-0 items-center gap-1 rounded-sm border border-line bg-surface-2 px-1.5 text-[9.5px] font-medium leading-none text-faint"
    >
      <span className="h-1 w-1 rounded-full bg-warn" aria-hidden="true" />
      {label}
    </span>
  );
}

export interface PanelHeaderProps {
  icon: LucideIcon;
  title: string;
  tone?: PanelTone;
  /** Short count or status, e.g. “共 11 项 · 10 项待办”. */
  meta?: ReactNode;
  /** Optional line under the title. */
  subtitle?: ReactNode;
  /** Micro badge marking simulated / demo content. */
  demo?: string;
  demoTooltip?: string;
  action?: ReactNode;
}

export function PanelHeader({
  icon: Icon,
  title,
  tone = 'neutral',
  meta,
  subtitle,
  demo,
  demoTooltip,
  action,
}: PanelHeaderProps) {
  return (
    <header className="flex shrink-0 items-start justify-between gap-2 border-b border-line-soft px-4 py-2.5">
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <span
          className={cn(
            'mt-[1px] grid h-[22px] w-[22px] shrink-0 place-items-center rounded-md border',
            PANEL_TONE_STYLES[tone],
          )}
          aria-hidden="true"
        >
          <Icon className="h-3 w-3" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className="whitespace-nowrap text-[13px] font-semibold leading-[22px] tracking-[-0.01em] text-ink">
              {title}
            </h2>
            {meta ? (
              <span className="text-[10.5px] leading-[22px] tabular-nums text-faint">{meta}</span>
            ) : null}
            {demo ? <DemoTag label={demo} tooltip={demoTooltip} /> : null}
          </div>
          {subtitle ? <p className="mt-0.5 text-[10.5px] leading-snug text-muted">{subtitle}</p> : null}
        </div>
      </div>
      {action ? <div className="flex shrink-0 items-center gap-1">{action}</div> : null}
    </header>
  );
}

export function PanelFooter({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <footer
      className={cn(
        'mt-auto flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-line-soft px-4 py-2.5 text-[10px] leading-snug text-faint',
        className,
      )}
    >
      {children}
    </footer>
  );
}

export interface ActionLinkProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: LucideIcon;
  iconRight?: LucideIcon;
  accent?: boolean;
}

/** Compact text button used for panel actions and footer links. */
export function ActionLink({ icon: Icon, iconRight: IconRight, accent, className, children, ...rest }: ActionLinkProps) {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1 rounded-sm px-1.5 text-[11px] font-medium transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-surface',
        accent
          ? 'text-accent hover:bg-accent-soft'
          : 'text-muted hover:bg-surface-2 hover:text-ink',
        className,
      )}
      {...rest}
    >
      {Icon ? <Icon className="h-3 w-3" aria-hidden="true" /> : null}
      {children}
      {IconRight ? <IconRight className="h-3 w-3" aria-hidden="true" /> : null}
    </button>
  );
}
