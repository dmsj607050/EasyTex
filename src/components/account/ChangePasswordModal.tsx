import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { KeyRound, LoaderCircle } from 'lucide-react';
import { Button, Modal } from '@/components/ui';
import { useI18n } from '@/i18n';
import { useAccountStore } from '@/store/useAccountStore';
import { cn } from '@/lib/cn';

const INPUT_CLASS =
  'h-9 w-full rounded-lg border border-line-strong bg-surface px-3 text-[12.5px] text-ink placeholder:text-faint transition-colors hover:border-muted focus:border-accent focus:outline-none focus:ring-[3px] focus:ring-accent-soft disabled:cursor-not-allowed disabled:opacity-60';

function localIssue(password: string, username: string): 'required' | 'invalid' | 'weak' | null {
  if (!password) return 'required';
  if (password.length < 8 || password.length > 72 || /\s/.test(password)) return 'invalid';
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) return 'weak';
  if (username.trim().length >= 3 && password.toLowerCase().includes(username.trim().toLowerCase())) return 'weak';
  return null;
}

export function ChangePasswordModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const changePassword = useAccountStore((s) => s.changePassword);
  const profile = useAccountStore((s) => s.status?.profile);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ revokedSessions: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    setCurrent('');
    setNext('');
    setConfirm('');
    setError('');
    setDone(null);
    setBusy(false);
  }, [open]);

  const errorText = useMemo(() => {
    if (!error) return '';
    if (error === 'current') return t('account.currentPasswordRequired');
    if (error === 'new') return t('account.newPasswordRequired');
    if (error === 'same') return t('account.newPasswordSame');
    if (error === 'mismatch') return t('account.validation.passwordMismatch');
    if (error === 'invalid') return t('account.err.invalid-password');
    if (error === 'weak') return t('account.err.weak-password');
    return error;
  }, [error, t]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError('');
    if (!current) return setError('current');
    if (!next) return setError('new');
    if (next === current) return setError('same');
    const issue = localIssue(next, profile?.username ?? '');
    if (issue === 'invalid') return setError('invalid');
    if (issue === 'weak') return setError('weak');
    if (next !== confirm) return setError('mismatch');
    setBusy(true);
    try {
      const res = await changePassword({ currentPassword: current, newPassword: next });
      setDone(res);
      setCurrent('');
      setNext('');
      setConfirm('');
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'invalid-credentials') setError(t('account.err.invalid-credentials'));
      else if (code === 'invalid-password' || code === 'weak-password') setError(t('account.err.' + code));
      else setError((err as { message?: string })?.message || t('account.err.internal-error'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={t('account.changePasswordTitle')}
      description={t('account.changePasswordDesc')}
      size="sm"
      icon={<KeyRound className="h-4 w-4" aria-hidden="true" />}
      footer={
        done ? (
          <Button variant="primary" size="sm" data-testid="change-password-done" onClick={onClose}>
            {t('account.close')}
          </Button>
        ) : (
          <>
            <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>
              {t('account.cancel')}
            </Button>
            <Button variant="primary" size="sm" form="change-password-form" type="submit" disabled={busy} data-testid="change-password-submit">
              {busy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
              {busy ? t('account.changingPassword') : t('account.changePasswordSubmit')}
            </Button>
          </>
        )
      }
    >
      <div data-testid="change-password-modal">
        {done ? (
          <div data-testid="change-password-success" className="rounded-lg border border-ok/35 bg-ok-soft px-3 py-2.5 text-[12px] leading-relaxed text-ink-2">
            {done.revokedSessions > 0 ? t('account.passwordChangedRevoked', { count: done.revokedSessions }) : t('account.passwordChanged')}
          </div>
        ) : (
          <form id="change-password-form" className="space-y-3" onSubmit={(event) => void submit(event)} noValidate>
            {errorText ? (
              <div data-testid="change-password-error" role="alert" className="rounded-lg border border-danger/35 bg-danger-soft px-3 py-2 text-[11.5px] leading-relaxed text-danger">
                {errorText}
              </div>
            ) : null}
            <div>
              <label htmlFor="change-current-password" className="mb-1 block text-[11.5px] font-medium text-ink-2">{t('account.currentPassword')}</label>
              <input
                id="change-current-password"
                data-testid="current-password-input"
                type="password"
                autoComplete="current-password"
                disabled={busy}
                value={current}
                onChange={(event) => {
                  setCurrent(event.target.value);
                  setError('');
                }}
                className={INPUT_CLASS}
              />
            </div>
            <div>
              <label htmlFor="change-new-password" className="mb-1 block text-[11.5px] font-medium text-ink-2">{t('account.newPassword')}</label>
              <input
                id="change-new-password"
                data-testid="new-password-input"
                type="password"
                autoComplete="new-password"
                disabled={busy}
                value={next}
                onChange={(event) => {
                  setNext(event.target.value);
                  setError('');
                }}
                placeholder={t('account.passwordPlaceholder')}
                className={cn(INPUT_CLASS)}
              />
              <p className="mt-1 text-[10.5px] leading-snug text-faint">{t('account.passwordHint')}</p>
            </div>
            <div>
              <label htmlFor="change-confirm-password" className="mb-1 block text-[11.5px] font-medium text-ink-2">{t('account.confirmNewPassword')}</label>
              <input
                id="change-confirm-password"
                data-testid="confirm-new-password-input"
                type="password"
                autoComplete="new-password"
                disabled={busy}
                value={confirm}
                onChange={(event) => {
                  setConfirm(event.target.value);
                  setError('');
                }}
                className={INPUT_CLASS}
              />
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}
