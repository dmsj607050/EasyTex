import { cn } from '@/lib/cn';

/** Compact form control styling shared by literature modals and toolbars. */
export function fieldInputClass(invalid = false): string {
  return cn(
    'h-8 w-full rounded-md border bg-surface px-2.5 text-[12.5px] text-ink placeholder:text-faint transition-colors focus:outline-none focus:ring-[3px] focus:ring-accent-soft',
    invalid
      ? 'border-danger hover:border-danger focus:border-danger'
      : 'border-line-strong hover:border-muted focus:border-accent',
  );
}

export const fieldTextareaClass =
  'w-full resize-y rounded-md border border-line-strong bg-surface px-2.5 py-2 text-[12.5px] leading-relaxed text-ink placeholder:text-faint transition-colors hover:border-muted focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent-soft';

/** Shared small chip used for tag filters and inline tag pills. */
export function chipClass(active: boolean): string {
  return cn(
    'inline-flex h-[20px] items-center whitespace-nowrap rounded-full border px-1.5 text-[10px] font-medium leading-none transition-colors',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70',
    active
      ? 'border-accent-line bg-accent-soft text-accent'
      : 'border-line bg-surface/70 text-muted hover:border-line-strong hover:text-ink-2',
  );
}
