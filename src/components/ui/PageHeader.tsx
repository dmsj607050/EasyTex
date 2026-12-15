import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/cn';

interface PageHeaderProps {
  title: string;
  description?: string;
  eyebrow?: string;
  icon?: LucideIcon;
  actions?: ReactNode;
  meta?: ReactNode;
  className?: string;
}

export function PageHeader({ title, description, eyebrow, icon: Icon, actions, meta, className }: PageHeaderProps) {
  return (
    <header className={cn('flex flex-wrap items-start justify-between gap-4', className)}>
      <div className="min-w-0 flex-1">
        {eyebrow ? (
          <div className="mb-1.5 flex items-center gap-2">
            {Icon ? <Icon className="h-3.5 w-3.5 text-accent" aria-hidden="true" /> : null}
            <span className="eyebrow">{eyebrow}</span>
          </div>
        ) : null}
        <h1 className="text-[21px] font-semibold leading-tight tracking-[-0.025em] text-ink">{title}</h1>
        {description ? <p className="mt-1.5 max-w-2xl text-[12.5px] leading-relaxed text-muted">{description}</p> : null}
        {meta ? <div className="mt-2.5 flex flex-wrap items-center gap-2">{meta}</div> : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
