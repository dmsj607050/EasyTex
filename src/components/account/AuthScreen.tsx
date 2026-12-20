import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  Mail,
  Send,
  Server,
  ShieldCheck,
  Sparkles,
  UserPlus,
  UserRound,
  WifiOff,
} from 'lucide-react';
import { Button } from '@/components/ui';
import { useI18n } from '@/i18n';
import { useAppStore } from '@/store/useAppStore';
import { accountErrorMessage, useAccountStore } from '@/store/useAccountStore';
import { cn } from '@/lib/cn';
import { validateAccountEmail, type AccountStatusResponse } from '@shared/accountContracts';

type AuthMode = 'login' | 'register' | 'reset';

const INPUT_CLASS =
  'h-10 w-full rounded-lg border border-line-strong bg-surface px-3 text-[13px] text-ink placeholder:text-faint transition-colors hover:border-muted focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent-soft disabled:cursor-not-allowed disabled:opacity-60';

function localPasswordIssue(password: string, username: string): string | null {
  if (!password) return 'required';
  if (password.length < 8 || password.length > 72 || /\s/.test(password)) return 'invalid';
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) return 'weak';
  if (username.trim().length >= 3 && password.toLowerCase().includes(username.trim().toLowerCase())) return 'weak';
  return null;
}

export function AuthScreen({ status }: { status: AccountStatusResponse }) {
  const { t, locale } = useI18n();
  const theme = useAppStore((s) => s.settings.theme);
  const setLocale = useAppStore((s) => s.setLocale);
  const busy = useAccountStore((s) => s.busy);
  const initialize = useAccountStore((s) => s.initialize);
  const login = useAccountStore((s) => s.login);
  const register = useAccountStore((s) => s.register);
  const sendEmailCode = useAccountStore((s) => s.sendEmailCode);
  const resetPassword = useAccountStore((s) => s.resetPassword);

  const [mode, setMode] = useState<AuthMode>('login');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<{ code?: string; message?: string } | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [codeBusy, setCodeBusy] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [codeMessage, setCodeMessage] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<{ code?: string; message?: string } | null>(null);
  const [retrying, setRetrying] = useState(false);

  const inviteRequired = status.inviteRequired === true;
  const unreachable = status.unreachable === true;
  const emailCodeRequired = status.emailCodeRequired === true;
  const emailConfigured = status.emailConfigured !== false;
  const isRegister = mode === 'register';
  const isReset = mode === 'reset';
  const requiresEmail = (isRegister || isReset) && emailCodeRequired;

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.lang = locale === 'zh' ? 'zh-CN' : 'en';
    document.title = t(isReset ? 'account.resetTitle' : isRegister ? 'account.registerTitle' : 'account.loginTitle') + ' · EasyTex';
  }, [theme, locale, isRegister, isReset, t]);

  // One-second ticking cooldown for the "resend code" button.
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  const errorText = useMemo(() => {
    if (localError) {
      if (localError === 'username') return t('account.validation.usernameRequired');
      if (localError === 'password') return t('account.validation.passwordRequired');
      if (localError === 'mismatch') return t('account.validation.passwordMismatch');
      if (localError === 'invite') return t('account.validation.inviteRequired');
      if (localError === 'email') return t('account.validation.emailRequired');
      if (localError === 'email-invalid') return t('account.validation.emailInvalid');
      if (localError === 'code') return t('account.validation.codeRequired');
      if (localError === 'code-format') return t('account.validation.codeFormat');
      if (localError === 'invalid-password') return t('account.err.invalid-password');
      if (localError === 'weak-password') return t('account.err.weak-password');
      return localError;
    }
    return serverError ? accountErrorMessage(t, serverError) : '';
  }, [localError, serverError, t]);

  const codeErrorText = useMemo(() => (codeError ? accountErrorMessage(t, codeError) : ''), [codeError, t]);

  const switchMode = (next: AuthMode) => {
    if (busy || codeBusy) return;
    setMode(next);
    setLocalError(null);
    setServerError(null);
    setSuccessMessage(null);
    setPassword('');
    setConfirmPassword('');
    setEmailCode('');
    setInviteCode('');
    setShowPassword(false);
    setCodeMessage(null);
    setCodeError(null);
    setCooldown(0);
  };

  const toggleLocale = () => {
    setLocale(locale === 'zh' ? 'en' : 'zh');
  };

  const retry = async () => {
    setRetrying(true);
    setServerError(null);
    try {
      await initialize(true);
    } finally {
      setRetrying(false);
    }
  };

  const sendCode = async () => {
    if (busy || codeBusy || cooldown > 0) return;
    setLocalError(null);
    setServerError(null);
    setCodeError(null);
    setCodeMessage(null);
    const address = email.trim();
    if (!address) {
      setLocalError('email');
      return;
    }
    if (validateAccountEmail(address).error) {
      setLocalError('email-invalid');
      return;
    }
    if (!emailConfigured) {
      setCodeError({ code: 'email-not-configured' });
      return;
    }
    setCodeBusy(true);
    try {
      const res = await sendEmailCode({ email: address, purpose: isRegister ? 'register' : 'reset' });
      setCooldown(Math.max(0, res.cooldownSeconds ?? 60));
      setCodeMessage(t(isRegister ? 'account.codeSent' : 'account.codeSentReset'));
    } catch (error) {
      const e = error as { code?: string; message?: string };
      setCodeError({ code: e.code, message: e.message });
      if (e.code === 'rate-limited') {
        const match = /(\d+)\s*秒/.exec(e.message || '');
        if (match) setCooldown(Number(match[1]));
      }
    } finally {
      setCodeBusy(false);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setServerError(null);
    setLocalError(null);

    if (isReset) {
      const address = email.trim();
      if (!address) return setLocalError('email');
      if (validateAccountEmail(address).error) return setLocalError('email-invalid');
      if (!emailCode.trim()) return setLocalError('code');
      if (!/^\d{6}$/.test(emailCode.trim())) return setLocalError('code-format');
      if (!password) return setLocalError('password');
      const issue = localPasswordIssue(password, '');
      if (issue === 'invalid') return setLocalError('invalid-password');
      if (issue === 'weak') return setLocalError('weak-password');
      if (password !== confirmPassword) return setLocalError('mismatch');
      try {
        await resetPassword({ email: address, code: emailCode.trim(), newPassword: password });
        setMode('login');
        setSuccessMessage(t('account.resetSuccess'));
        setPassword('');
        setConfirmPassword('');
        setEmailCode('');
        setCodeMessage(null);
        setCodeError(null);
        setCooldown(0);
      } catch (error) {
        setServerError({ code: (error as { code?: string })?.code, message: (error as { message?: string })?.message });
      }
      return;
    }

    const name = username.trim();
    if (!name) return setLocalError('username');
    if (!password) return setLocalError('password');
    if (isRegister) {
      if (requiresEmail) {
        if (!email.trim()) return setLocalError('email');
        if (validateAccountEmail(email.trim()).error) return setLocalError('email-invalid');
        if (!emailCode.trim()) return setLocalError('code');
        if (!/^\d{6}$/.test(emailCode.trim())) return setLocalError('code-format');
      }
      if (inviteRequired && !inviteCode.trim()) return setLocalError('invite');
      const issue = localPasswordIssue(password, name);
      if (issue === 'invalid') return setLocalError('invalid-password');
      if (issue === 'weak') return setLocalError('weak-password');
      if (password !== confirmPassword) return setLocalError('mismatch');
    }
    try {
      if (isRegister) {
        await register({
          username: name,
          displayName: displayName.trim() || undefined,
          password,
          inviteCode: inviteCode.trim() || undefined,
          ...(requiresEmail ? { email: email.trim(), emailCode: emailCode.trim() } : {}),
        });
      } else {
        await login({ username: name, password });
      }
    } catch (error) {
      setServerError({ code: (error as { code?: string })?.code, message: (error as { message?: string })?.message });
    }
  };

  return (
    <div data-testid="auth-screen" className="relative h-full min-h-0 w-full overflow-y-auto bg-canvas text-ink">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(1100px 480px at 12% -8%, color-mix(in oklab, var(--accent) 16%, transparent), transparent 62%), radial-gradient(900px 520px at 100% 108%, color-mix(in oklab, var(--accent) 10%, transparent), transparent 60%)',
        }}
      />
      <div className="relative mx-auto flex min-h-full w-full max-w-[1080px] flex-col items-center justify-center gap-6 px-5 py-8 lg:flex-row lg:items-center lg:gap-16 lg:px-8">
        {/* Brand panel */}
        <div className="hidden w-full max-w-[440px] shrink-0 flex-col lg:flex" data-testid="auth-brand">
          <div className="flex items-center gap-3">
            <span className="grid h-11 w-11 place-items-center rounded-xl border border-accent-line/60 bg-accent-soft text-accent shadow-sm">
              <Sparkles className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <div className="flex items-baseline gap-2">
                <span className="text-[24px] font-semibold tracking-[-0.03em] text-ink">EasyTex</span>
                <span className="rounded-full border border-line-strong bg-surface/70 px-2 py-0.5 text-[10px] font-medium text-muted">V0.5</span>
              </div>
              <div className="text-[11.5px] text-muted">{t('account.brandTagline')}</div>
            </div>
          </div>
          <p className="mt-5 max-w-[400px] text-[13px] leading-relaxed text-ink-2">{t('account.brandDesc')}</p>
          <ul className="mt-6 space-y-2.5 text-[12px] text-ink-2">
            {[
              locale === 'zh' ? '本地 LaTeX 编译与真实 PDF 排版验证' : 'Local LaTeX compilation with real PDF layout verification',
              locale === 'zh' ? '项目级 AI 研究助手、文献知识库与受保护写作' : 'Project-scoped AI copilot, literature KB and protected writing',
              locale === 'zh' ? '账号只做访问验证，论文与项目留在本机' : 'Your account only gates access; papers and projects stay local',
            ].map((item) => (
              <li key={item} className="flex items-start gap-2">
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" aria-hidden="true" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
          <div className="mt-7 inline-flex max-w-[400px] items-center gap-2 rounded-lg border border-line bg-surface/45 px-3 py-2 text-[10.5px] leading-snug text-faint">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
            <span>{t('account.localOnlyNote')}</span>
          </div>
        </div>

        {/* Auth card */}
        <div className="w-full max-w-[430px] shrink-0">
          <div className="mb-4 flex items-center justify-between lg:hidden">
            <div className="flex items-center gap-2.5">
              <span className="grid h-9 w-9 place-items-center rounded-lg border border-accent-line/60 bg-accent-soft text-accent">
                <Sparkles className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <div className="text-[17px] font-semibold tracking-[-0.02em] text-ink">EasyTex</div>
                <div className="text-[10px] text-muted">{t('account.brandTagline')}</div>
              </div>
            </div>
            <button
              type="button"
              data-testid="auth-lang-toggle-mobile"
              onClick={toggleLocale}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line bg-surface/70 px-2 text-[11px] text-muted transition-colors hover:border-line-strong hover:text-ink"
            >
              <Globe className="h-3.5 w-3.5" aria-hidden="true" />
              {locale === 'zh' ? 'English' : '中文'}
            </button>
          </div>

          <div className="rounded-2xl border border-line-strong bg-panel/95 p-5 shadow-[var(--shadow-lg)] backdrop-blur-sm sm:p-6">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h1 className="text-[19px] font-semibold tracking-[-0.025em] text-ink" data-testid="auth-title">
                  {isReset ? t('account.resetTitle') : isRegister ? t('account.registerTitle') : t('account.loginTitle')}
                </h1>
                <p className="mt-1 text-[11.5px] leading-relaxed text-muted">
                  {isReset ? t('account.resetSubtitle') : isRegister ? t('account.registerSubtitle') : t('account.loginSubtitle')}
                </p>
              </div>
              <button
                type="button"
                data-testid="auth-lang-toggle"
                onClick={toggleLocale}
                className="hidden h-7 shrink-0 items-center gap-1.5 rounded-md border border-line bg-surface/60 px-2 text-[11px] text-muted transition-colors hover:border-line-strong hover:text-ink lg:inline-flex"
                title={locale === 'zh' ? 'Switch to English' : '切换到中文'}
              >
                <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                {locale === 'zh' ? 'English' : '中文'}
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-1 rounded-lg border border-line bg-surface/50 p-1" role="tablist" aria-label={t('account.tabLogin') + ' / ' + t('account.tabRegister')}>
              {(['login', 'register'] as AuthMode[]).map((item) => {
                const active = mode === item;
                return (
                  <button
                    key={item}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={'auth-tab-' + item}
                    disabled={busy}
                    onClick={() => switchMode(item)}
                    className={cn(
                      'inline-flex h-8 items-center justify-center gap-1.5 rounded-md text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 disabled:opacity-60',
                      active ? 'bg-panel text-ink shadow-sm ring-1 ring-line-strong' : 'text-muted hover:text-ink',
                    )}
                  >
                    {item === 'login' ? <KeyRound className="h-3.5 w-3.5" aria-hidden="true" /> : <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />}
                    {item === 'login' ? t('account.tabLogin') : t('account.tabRegister')}
                  </button>
                );
              })}
            </div>

            {unreachable ? (
              <div data-testid="auth-unreachable" className="mt-4 flex items-start gap-2.5 rounded-lg border border-warn/30 bg-warn-soft px-3 py-2.5 text-[11.5px] leading-relaxed text-ink-2" role="alert">
                <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-warn" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-ink">{t('account.unreachableTitle')}</div>
                  <div className="mt-0.5 text-muted">{t('account.unreachableDesc', { server: status.apiBase })}</div>
                  <button
                    type="button"
                    data-testid="auth-retry"
                    disabled={retrying}
                    onClick={() => void retry()}
                    className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline disabled:opacity-60"
                  >
                    {retrying ? <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" /> : null}
                    {t('account.retry')}
                  </button>
                </div>
              </div>
            ) : null}

            {successMessage ? (
              <div data-testid="auth-success" role="status" className="mt-4 rounded-lg border border-ok/35 bg-ok-soft px-3 py-2.5 text-[11.5px] leading-relaxed text-ink-2">
                {successMessage}
              </div>
            ) : null}

            {requiresEmail && !emailConfigured && !unreachable ? (
              <div data-testid="auth-email-not-configured" role="alert" className="mt-4 rounded-lg border border-warn/30 bg-warn-soft px-3 py-2.5 text-[11.5px] leading-relaxed text-ink-2">
                {t('account.emailNotConfigured')}
              </div>
            ) : null}

            {errorText ? (
              <div data-testid="auth-error" role="alert" className="mt-4 rounded-lg border border-danger/35 bg-danger-soft px-3 py-2.5 text-[11.5px] leading-relaxed text-danger">
                {errorText}
              </div>
            ) : null}

            <form className="mt-4 space-y-3" onSubmit={(event) => void submit(event)} noValidate>
              {!isReset ? (
              <div>
                <label htmlFor="auth-username" className="mb-1 block text-[11.5px] font-medium text-ink-2">
                  {t('account.username')}
                </label>
                <div className="relative">
                  <UserRound className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" aria-hidden="true" />
                  <input
                    id="auth-username"
                    data-testid="auth-username"
                    name="username"
                    type="text"
                    autoComplete="username"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    disabled={busy}
                    value={username}
                    onChange={(event) => {
                      setUsername(event.target.value);
                      setLocalError(null);
                      setServerError(null);
                    }}
                    placeholder={t('account.usernamePlaceholder')}
                    className={cn(INPUT_CLASS, 'pl-9')}
                  />
                </div>
                {isRegister ? <p className="mt-1 text-[10.5px] leading-snug text-faint">{t('account.usernameHint')}</p> : null}
              </div>
              ) : null}

              {isRegister ? (
                <div>
                  <label htmlFor="auth-display-name" className="mb-1 block text-[11.5px] font-medium text-ink-2">
                    {t('account.displayName')}
                  </label>
                  <input
                    id="auth-display-name"
                    data-testid="auth-display-name"
                    name="displayName"
                    type="text"
                    autoComplete="name"
                    disabled={busy}
                    value={displayName}
                    onChange={(event) => {
                      setDisplayName(event.target.value);
                      setLocalError(null);
                      setServerError(null);
                    }}
                    placeholder={t('account.displayNamePlaceholder')}
                    className={INPUT_CLASS}
                  />
                </div>
              ) : null}

              {requiresEmail ? (
                <>
                  <div>
                    <label htmlFor="auth-email" className="mb-1 block text-[11.5px] font-medium text-ink-2">
                      {t('account.email')}
                    </label>
                    <div className="relative">
                      <Mail className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" aria-hidden="true" />
                      <input
                        id="auth-email"
                        data-testid="auth-email"
                        name="email"
                        type="email"
                        autoComplete="email"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        disabled={busy}
                        value={email}
                        onChange={(event) => {
                          setEmail(event.target.value);
                          setLocalError(null);
                          setServerError(null);
                          setCodeError(null);
                          setCodeMessage(null);
                          setCooldown(0);
                          setEmailCode('');
                        }}
                        placeholder={isReset ? t('account.emailResetPlaceholder') : t('account.emailPlaceholder')}
                        className={cn(INPUT_CLASS, 'pl-9')}
                      />
                    </div>
                    {isRegister ? <p className="mt-1 text-[10.5px] leading-snug text-faint">{t('account.emailHint')}</p> : null}
                  </div>
                  <div>
                    <label htmlFor="auth-email-code" className="mb-1 block text-[11.5px] font-medium text-ink-2">
                      {t('account.emailCode')}
                    </label>
                    <div className="flex items-start gap-2">
                      <input
                        id="auth-email-code"
                        data-testid="auth-email-code"
                        name="emailCode"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        disabled={busy}
                        value={emailCode}
                        onChange={(event) => {
                          setEmailCode(event.target.value.replace(/\D/g, '').slice(0, 6));
                          setLocalError(null);
                          setServerError(null);
                          setCodeError(null);
                        }}
                        placeholder={t('account.emailCodePlaceholder')}
                        className={cn(INPUT_CLASS, 'flex-1 tracking-[0.14em]')}
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        size="md"
                        data-testid="auth-send-code"
                        disabled={busy || codeBusy || cooldown > 0 || !emailConfigured}
                        onClick={() => void sendCode()}
                        className="h-10 shrink-0 gap-1.5 px-3 text-[12px]"
                      >
                        {codeBusy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Send className="h-3.5 w-3.5" aria-hidden="true" />}
                        {codeBusy ? t('account.sendingCode') : cooldown > 0 ? t('account.resendIn', { seconds: cooldown }) : t('account.sendCode')}
                      </Button>
                    </div>
                    {codeMessage ? (
                      <p data-testid="auth-code-message" className="mt-1 text-[10.5px] leading-snug text-ok">
                        {codeMessage}
                      </p>
                    ) : null}
                    {codeErrorText ? (
                      <p data-testid="auth-code-error" role="alert" className="mt-1 text-[10.5px] leading-snug text-danger">
                        {codeErrorText}
                      </p>
                    ) : null}
                  </div>
                </>
              ) : null}

              <div>
                <label htmlFor="auth-password" className="mb-1 block text-[11.5px] font-medium text-ink-2">
                  {isReset ? t('account.newPassword') : t('account.password')}
                </label>
                <div className="relative">
                  <LockKeyhole className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" aria-hidden="true" />
                  <input
                    id="auth-password"
                    data-testid="auth-password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={isRegister || isReset ? 'new-password' : 'current-password'}
                    disabled={busy}
                    value={password}
                    onChange={(event) => {
                      setPassword(event.target.value);
                      setLocalError(null);
                      setServerError(null);
                    }}
                    placeholder={t('account.passwordPlaceholder')}
                    className={cn(INPUT_CLASS, 'pl-9 pr-10')}
                  />
                  <button
                    type="button"
                    data-testid="auth-toggle-password"
                    onClick={() => setShowPassword((value) => !value)}
                    aria-label={showPassword ? t('account.hidePassword') : t('account.showPassword')}
                    title={showPassword ? t('account.hidePassword') : t('account.showPassword')}
                    className="absolute right-2 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-md text-faint transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                  >
                    {showPassword ? <EyeOff className="h-3.5 w-3.5" aria-hidden="true" /> : <Eye className="h-3.5 w-3.5" aria-hidden="true" />}
                  </button>
                </div>
                {isRegister || isReset ? <p className="mt-1 text-[10.5px] leading-snug text-faint">{t('account.passwordHint')}</p> : null}
              </div>

              {isRegister || isReset ? (
                <>
                  <div>
                    <label htmlFor="auth-confirm-password" className="mb-1 block text-[11.5px] font-medium text-ink-2">
                      {isReset ? t('account.confirmNewPassword') : t('account.confirmPassword')}
                    </label>
                    <input
                      id="auth-confirm-password"
                      data-testid="auth-confirm-password"
                      name="confirmPassword"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      disabled={busy}
                      value={confirmPassword}
                      onChange={(event) => {
                        setConfirmPassword(event.target.value);
                        setLocalError(null);
                        setServerError(null);
                      }}
                      placeholder={t('account.confirmPasswordPlaceholder')}
                      className={INPUT_CLASS}
                    />
                  </div>
                  {inviteRequired ? (
                    <div>
                      <label htmlFor="auth-invite-code" className="mb-1 block text-[11.5px] font-medium text-ink-2">
                        {t('account.inviteCode')}
                      </label>
                      <input
                        id="auth-invite-code"
                        data-testid="auth-invite-code"
                        name="inviteCode"
                        type="text"
                        autoComplete="off"
                        disabled={busy}
                        value={inviteCode}
                        onChange={(event) => {
                          setInviteCode(event.target.value);
                          setLocalError(null);
                          setServerError(null);
                        }}
                        placeholder={t('account.invitePlaceholder')}
                        className={INPUT_CLASS}
                      />
                      <p className="mt-1 text-[10.5px] leading-snug text-faint">{t('account.inviteHint')}</p>
                    </div>
                  ) : null}
                </>
              ) : null}

              <Button
                type="submit"
                variant="primary"
                size="md"
                data-testid="auth-submit"
                disabled={busy}
                className="mt-1 w-full justify-center gap-2"
              >
                {busy ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : isRegister ? (
                  <UserPlus className="h-4 w-4" aria-hidden="true" />
                ) : isReset ? (
                  <KeyRound className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                )}
                {busy
                  ? isRegister
                    ? t('account.registering')
                    : isReset
                      ? t('account.resetting')
                      : t('account.loggingIn')
                  : isRegister
                    ? t('account.registerButton')
                    : isReset
                      ? t('account.resetButton')
                      : t('account.loginButton')}
              </Button>
            </form>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-3 text-[11.5px] text-muted">
              <span>{isRegister || isReset ? t('account.haveAccount') : t('account.needAccount')}</span>
              <button
                type="button"
                data-testid="auth-switch-mode"
                disabled={busy}
                onClick={() => switchMode(isRegister || isReset ? 'login' : 'register')}
                className="inline-flex items-center gap-1 font-medium text-accent hover:underline disabled:opacity-60"
              >
                {isRegister || isReset ? t('account.goLogin') : t('account.goRegister')}
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>

            {mode === 'login' && emailCodeRequired ? (
              <button
                type="button"
                data-testid="auth-forgot-password"
                onClick={() => switchMode('reset')}
                className="mt-2.5 inline-flex items-center gap-1 text-[10.5px] font-medium text-accent hover:underline"
              >
                <ArrowLeft className="h-3 w-3" aria-hidden="true" />
                {t('account.forgotPassword')}
              </button>
            ) : null}
            {mode === 'login' && !emailCodeRequired ? <p className="mt-2.5 text-[10.5px] leading-snug text-faint">{t('account.forgotHint')}</p> : null}
            <p className="mt-2.5 flex items-start gap-1.5 text-[10px] leading-snug text-faint">
              <Server className="mt-[1px] h-3 w-3 shrink-0" aria-hidden="true" />
              <span data-testid="auth-server" className="min-w-0 break-all">
                {t('account.server')}: {status.apiBase}
              </span>
            </p>
          </div>

          <p className="mt-3 px-1 text-center text-[10px] leading-relaxed text-faint">{t('account.sessionNote')}</p>
        </div>
      </div>
    </div>
  );
}
