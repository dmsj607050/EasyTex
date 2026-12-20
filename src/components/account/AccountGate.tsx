import { useEffect, type ReactNode } from 'react';
import { AlertTriangle, LoaderCircle, RefreshCw, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui';
import { useI18n } from '@/i18n';
import { useAppStore } from '@/store/useAppStore';
import { useAccountStore } from '@/store/useAccountStore';
import { AuthScreen } from './AuthScreen';

/**
 * AccountGate wraps the whole EasyTex shell.
 *
 * - Auth gate disabled (browser/dev/E2E, or EASYTEX_REQUIRE_LOGIN unset): renders
 *   the app immediately; an informational /api/account/status call is made but
 *   no remote account server is contacted.
 * - Packaged desktop app (account.required=true): shows login/register until
 *   the local-service session is validated against the remote account server.
 */
export function AccountGate({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const phase = useAccountStore((s) => s.phase);
  const status = useAccountStore((s) => s.status);
  const error = useAccountStore((s) => s.error);
  const initialize = useAccountStore((s) => s.initialize);
  const theme = useAppStore((s) => s.settings.theme);
  const locale = useAppStore((s) => s.settings.locale);

  useEffect(() => {
    void initialize();
  }, [initialize]);

  useEffect(() => {
    if (phase !== 'loading' && phase !== 'error' && status && !(status.required && !status.authenticated)) return;
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.lang = locale === 'zh' ? 'zh-CN' : 'en';
  }, [phase, status, theme, locale]);

  if (phase === 'idle' || (phase === 'loading' && !status)) {
    return (
      <div data-testid="account-loading" className="flex h-full w-full flex-col items-center justify-center gap-4 bg-canvas text-ink">
        <div className="grid h-12 w-12 place-items-center rounded-xl border border-accent-line/60 bg-accent-soft text-accent shadow-sm">
          <Sparkles className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="flex items-center gap-2 text-[12.5px] font-medium text-ink-2">
          <LoaderCircle className="h-4 w-4 animate-spin text-accent" aria-hidden="true" />
          {t('account.loading')}
        </div>
        <div className="text-[11px] text-faint">EasyTex</div>
      </div>
    );
  }

  if (phase === 'error' || !status) {
    return (
      <div data-testid="account-gate-error" className="flex h-full w-full flex-col items-center justify-center gap-4 bg-canvas px-6 text-ink">
        <div className="grid h-11 w-11 place-items-center rounded-xl border border-warn/40 bg-warn-soft text-warn">
          <AlertTriangle className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="text-center">
          <h1 className="text-[16px] font-semibold tracking-[-0.02em] text-ink">{t('account.gateErrorTitle')}</h1>
          <p className="mt-1 text-[12px] text-muted">{t('account.gateErrorDesc')}</p>
          {error?.message ? <p className="mt-1 max-w-md text-[11px] text-faint">{error.message}</p> : null}
        </div>
        <Button variant="secondary" size="sm" icon={RefreshCw} data-testid="account-gate-retry" onClick={() => void initialize(true)}>
          {t('account.retry')}
        </Button>
      </div>
    );
  }

  if (status.required && !status.authenticated) {
    return <AuthScreen status={status} />;
  }

  return <>{children}</>;
}
