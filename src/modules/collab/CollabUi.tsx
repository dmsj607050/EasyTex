import type { ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, LoaderCircle, X } from 'lucide-react';
import { Button, Modal } from '@/components/ui';
import { collabUserColor, type CollabRole } from '@shared/collabContracts';
import { avatarInitials, useCollabT } from './collabUtils';

/* ------------------------------ avatar ------------------------------ */

export function CollabAvatar({
  id,
  name,
  size = 'sm',
  title,
  className = '',
}: {
  id: string;
  name: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  title?: string;
  className?: string;
}) {
  const sizes: Record<string, string> = {
    xs: 'h-5 w-5 text-[8.5px]',
    sm: 'h-6 w-6 text-[9.5px]',
    md: 'h-8 w-8 text-[11px]',
    lg: 'h-10 w-10 text-[13px]',
  };
  const color = collabUserColor(id);
  return (
    <span
      className={'inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold leading-none ' + sizes[size] + ' ' + className}
      style={{ backgroundColor: color, color: '#081120' }}
      title={title ?? name}
      aria-label={title ?? name}
      data-avatar-id={id}
    >
      {avatarInitials(name)}
    </span>
  );
}

/* ------------------------------ role badge ------------------------------ */

const ROLE_STYLE: Record<string, string> = {
  owner: 'border-accent-line bg-accent-soft text-accent',
  editor: 'border-ok/30 bg-ok-soft text-ok',
  commenter: 'border-info/30 bg-info-soft text-info',
  viewer: 'border-line-strong bg-surface-2 text-muted',
};

export function RoleBadge({ role, testId, className = '' }: { role: CollabRole | null | undefined; testId?: string; className?: string }) {
  const t = useCollabT();
  const key = role ?? 'unknown';
  const label = t('collab.role.' + key, undefined, key);
  return (
    <span
      data-testid={testId}
      data-role={role ?? 'unknown'}
      className={
        'inline-flex h-[20px] shrink-0 items-center rounded-full border px-2 text-[10.5px] font-semibold leading-none ' +
        (ROLE_STYLE[key] ?? ROLE_STYLE.viewer) +
        ' ' +
        className
      }
    >
      {label}
    </span>
  );
}

/* ------------------------------ spinner / empty ------------------------------ */

export function CollabSpinner({ label, className = '' }: { label?: string; className?: string }) {
  return (
    <span className={'inline-flex items-center gap-2 text-[12px] text-muted ' + className}>
      <LoaderCircle className="h-3.5 w-3.5 animate-spin-slow" aria-hidden="true" />
      {label ? <span>{label}</span> : null}
    </span>
  );
}

export function CollabEmpty({ icon, title, description, children }: { icon?: ReactNode; title: ReactNode; description?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-8 text-center">
      {icon ? <div className="mb-1 flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-surface-2 text-muted">{icon}</div> : null}
      <div className="text-[12.5px] font-semibold text-ink-2">{title}</div>
      {description ? <div className="max-w-[330px] text-[11.5px] leading-relaxed text-muted">{description}</div> : null}
      {children}
    </div>
  );
}

/* ------------------------------ error / notice banners ------------------------------ */

export function CollabErrorBanner({ message, onDismiss }: { message: string | null; onDismiss?: () => void }) {
  const t = useCollabT();
  if (!message) return null;
  return (
    <div
      data-testid="collab-error"
      role="alert"
      className="flex shrink-0 items-start gap-2 border-b border-danger/30 bg-danger-soft px-4 py-2 text-[12px] leading-snug text-danger"
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{message}</span>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t('collab.errorDismiss')}
          className="-mr-1 rounded-sm p-0.5 text-danger/80 transition-colors hover:bg-danger/15 hover:text-danger"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  );
}

export function CollabNoticeBanner({ message, onDismiss }: { message: string | null; onDismiss?: () => void }) {
  const t = useCollabT();
  if (!message) return null;
  return (
    <div
      data-testid="collab-notice"
      role="status"
      className="flex shrink-0 items-start gap-2 border-b border-ok/30 bg-ok-soft px-4 py-2 text-[12px] leading-snug text-ok"
    >
      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{message}</span>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t('collab.noticeDismiss')}
          className="-mr-1 rounded-sm p-0.5 text-ok/80 transition-colors hover:bg-ok/15 hover:text-ok"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  );
}

export function CollabInfoBanner({ children, tone = 'info', testId }: { children: ReactNode; tone?: 'info' | 'warn'; testId?: string }) {
  const isWarn = tone === 'warn';
  return (
    <div
      data-testid={testId}
      className={
        'flex items-start gap-2 rounded-md border px-2.5 py-2 text-[11px] leading-relaxed ' +
        (isWarn ? 'border-warn/30 bg-warn-soft text-warn' : 'border-line bg-surface-2/70 text-muted')
      }
    >
      {isWarn ? <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/* ------------------------------ confirmation dialog ------------------------------ */

export function CollabConfirmDialog({
  open,
  onClose,
  title,
  description,
  children,
  confirmLabel,
  cancelLabel,
  busy = false,
  confirmDisabled = false,
  confirmTestId,
  danger = false,
  onConfirm,
  size = 'md',
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  busy?: boolean;
  confirmDisabled?: boolean;
  confirmTestId?: string;
  danger?: boolean;
  onConfirm: () => void;
  size?: 'sm' | 'md' | 'lg' | 'xl' | '2xl';
}) {
  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={title}
      description={description}
      size={size}
      footer={
        <>
          <Button variant="ghost" size="md" onClick={onClose} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} size="md" loading={busy} disabled={confirmDisabled} onClick={onConfirm} data-testid={confirmTestId}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
    </Modal>
  );
}

/* ------------------------------ misc helpers ------------------------------ */

export function CollabField({ label, children, hint }: { label: ReactNode; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] font-medium text-muted">{label}</span>
      {children}
      {hint ? <span className="text-[10.5px] leading-snug text-faint">{hint}</span> : null}
    </label>
  );
}

export function CollabBullet({ children }: { children: ReactNode }) {
  return <li className="flex items-start gap-1.5 text-[11.5px] leading-relaxed text-ink-2"><span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" /><span className="min-w-0 flex-1">{children}</span></li>;
}
