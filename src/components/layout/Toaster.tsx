import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react';
import { useToastStore } from '@/store/useToastStore';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';

const STYLES = {
  success: { icon: CircleCheck, cls: 'text-ok', border: 'border-ok/30' },
  info: { icon: Info, cls: 'text-accent', border: 'border-accent-line/60' },
  warning: { icon: TriangleAlert, cls: 'text-warn', border: 'border-warn/35' },
  error: { icon: CircleAlert, cls: 'text-danger', border: 'border-danger/35' },
};

export function Toaster() {
  const toasts = useToastStore((s) => s.toasts);
  const dismiss = useToastStore((s) => s.dismiss);
  const { t } = useI18n();

  return (
    <div
      aria-live="polite"
      aria-label={t('app.name')}
      className="pointer-events-none fixed bottom-8 right-3 z-[220] flex w-[330px] max-w-[calc(100vw-24px)] flex-col gap-2"
    >
      {toasts.map((toast) => {
        const style = STYLES[toast.kind];
        const Icon = style.icon;
        return (
          <div
            key={toast.id}
            role="status"
            data-testid="toast"
            data-kind={toast.kind}
            className={cn(
              'pointer-events-auto flex animate-slide-in-right items-start gap-2.5 rounded-lg border bg-panel px-3 py-2.5 shadow-[var(--shadow-lg)]',
              style.border,
            )}
          >
            <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', style.cls)} aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="text-[12px] font-semibold leading-snug text-ink">{toast.title}</div>
              {toast.description ? <div className="mt-0.5 text-[11px] leading-relaxed text-muted">{toast.description}</div> : null}
            </div>
            <button
              type="button"
              onClick={() => dismiss(toast.id)}
              aria-label={t('common.close')}
              className="-mr-0.5 -mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-faint transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
