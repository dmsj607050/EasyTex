import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { AlertTriangle, LogIn, RefreshCw, UsersRound, X } from 'lucide-react';
import type { CollabSessionInfo } from '@shared/collabContracts';
import { createCollabClient, fetchCollabSession, type CollabClient } from '@/services/collabClient';
import { useAccountStore } from '@/store/useAccountStore';
import { useCollabStore } from '@/store/useCollabStore';
import { CollabProjectList } from './CollabProjectList';
import { ProjectWorkspace } from './ProjectWorkspace';
import { Button } from '@/components/ui';
import { useCollabT } from './collabUtils';
import './collab.css';

/**
 * Full-screen collaboration workspace (mounted by AppShell when useCollabStore.open).
 * Resolves the local-service collab session (account token + API base), then shows
 * the project list or the active collaborative project. Everything is scoped by
 * projectId so switching projects destroys Yjs/WS/Monaco resources in ProjectWorkspace.
 */
export function CollabWorkspace({ onClose }: { onClose: () => void }) {
  const t = useCollabT();
  const openProjectId = useCollabStore((s) => s.openProjectId);
  const setOpenProjectId = useCollabStore((s) => s.setOpenProjectId);
  const accountProfile = useAccountStore((s) => s.status?.profile ?? null);

  const [session, setSession] = useState<CollabSessionInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const tRef = useRef(t);
  tRef.current = t;

  const loadSession = useCallback(async (_mode: 'initial' | 'retry' = 'initial') => {
    setLoading(true);
    setSessionError(null);
    try {
      const info = await fetchCollabSession();
      setSession(info);
    } catch (err) {
      setSession(null);
      setSessionError(tRef.current('collab.sessionError', { message: err instanceof Error ? err.message : String(err) }));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  const handleClose = useCallback(() => {
    // Reset store state even if the host's onClose only hides the overlay.
    useCollabStore.getState().setOpen(false);
    onClose();
  }, [onClose]);

  const handleBack = useCallback(() => {
    setOpenProjectId(null);
  }, [setOpenProjectId]);

  const handleOpenProject = useCallback((projectId: string) => {
    useCollabStore.getState().openProject(projectId);
  }, []);

  const client = useMemo<CollabClient | null>(() => {
    if (!session || !session.available || !session.token) return null;
    return createCollabClient({ apiBase: session.apiBase, token: session.token });
    // Recreate the client only when its connection parameters actually change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.available, session?.apiBase, session?.token]);

  const profile = useMemo(() => {
    if (session?.profile) return session.profile;
    if (accountProfile) {
      return { id: accountProfile.id, username: accountProfile.username, displayName: accountProfile.displayName || accountProfile.username };
    }
    return null;
  }, [session?.profile, accountProfile]);

  const header = (
    <header className="collab-appbar flex shrink-0 items-center gap-3 px-5 py-3">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-accent-line bg-accent-soft text-accent">
        <UsersRound className="h-4.5 w-4.5" aria-hidden="true" />
      </div>
      <div className="min-w-0">
        <h1 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">{t('collab.appTitle')}</h1>
        <p className="truncate text-[11px] text-muted">{t('collab.appSubtitle')}</p>
      </div>
      <div className="flex-1" />
      <button
        type="button"
        data-testid="collab-close"
        onClick={handleClose}
        aria-label={t('collab.close')}
        title={t('collab.close')}
        className="inline-flex h-7 items-center gap-1 rounded-md border border-line-strong bg-surface px-2.5 text-[12px] font-medium text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
        {t('collab.close')}
      </button>
    </header>
  );

  let body: ReactNode;

  if (loading && !session) {
    body = (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="flex flex-col items-center gap-2 text-[12px] text-muted">
          <span className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-line bg-surface">
            <RefreshCw className="h-4 w-4 animate-spin-slow" aria-hidden="true" />
          </span>
          {t('collab.loadingSession')}
        </div>
      </div>
    );
  } else if (sessionError && !session) {
    body = (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="collab-card flex max-w-[560px] flex-col items-center gap-3 p-6 text-center">
          <AlertTriangle className="h-5 w-5 text-danger" aria-hidden="true" />
          <div className="text-[13px] font-semibold text-ink">{t('collab.sessionUnavailableTitle')}</div>
          <div data-testid="collab-error" role="alert" className="max-w-[470px] whitespace-pre-wrap break-words text-[12px] leading-relaxed text-danger">
            {sessionError}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="md" icon={RefreshCw} loading={loading} onClick={() => void loadSession('retry')} data-testid="collab-session-retry">
              {t('collab.retry')}
            </Button>
            <Button variant="ghost" size="md" onClick={handleClose}>
              {t('collab.close')}
            </Button>
          </div>
        </div>
      </div>
    );
  } else if (!session || !session.available || !session.token || !client) {
    const reasonKey = session?.reason ? 'collab.sessionReason.' + session.reason : '';
    const mappedReason = reasonKey ? t(reasonKey, undefined, '') : '';
    const reasonText = mappedReason || session?.reason || t('collab.sessionReason.generic');
    body = (
      <div className="flex flex-1 items-center justify-center p-6" data-testid="collab-session-unavailable">
        <div className="collab-card flex max-w-[560px] flex-col items-center gap-3 p-6 text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-accent-line bg-accent-soft text-accent">
            <LogIn className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="text-[14px] font-semibold text-ink">{t('collab.sessionUnavailableTitle')}</div>
          <div className="max-w-[470px] text-[12px] leading-relaxed text-muted">{t('collab.sessionUnavailableDesc')}</div>
          <div className="max-w-[470px] rounded-md border border-warn/30 bg-warn-soft px-3 py-2 text-[11.5px] leading-relaxed text-warn">
            {reasonText}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="md" icon={RefreshCw} loading={loading} onClick={() => void loadSession('retry')} data-testid="collab-session-retry">
              {t('collab.retry')}
            </Button>
            <Button variant="ghost" size="md" onClick={handleClose}>
              {t('collab.close')}
            </Button>
          </div>
        </div>
      </div>
    );
  } else if (openProjectId) {
    body = (
      <ProjectWorkspace
        key={openProjectId}
        client={client}
        apiBase={session.apiBase}
        token={session.token}
        projectId={openProjectId}
        profile={profile}
        onBack={handleBack}
        onClose={handleClose}
      />
    );
  } else {
    body = <CollabProjectList client={client} profile={profile} onOpenProject={handleOpenProject} onClose={handleClose} />;
  }

  const rootProps = {
    className: 'collab-root',
    'data-testid': 'collab-workspace',
    role: 'dialog' as const,
    'aria-modal': true as const,
    'aria-label': t('collab.appTitle'),
  };

  if (client && session?.available && session.token && openProjectId) {
    return <div {...rootProps}>{body}</div>;
  }
  if (client && session?.available && session.token) {
    return (
      <div {...rootProps}>
        <CollabProjectList client={client} profile={profile} onOpenProject={handleOpenProject} onClose={handleClose} />
      </div>
    );
  }
  return (
    <div {...rootProps}>
      <div className="collab-surface flex h-full min-h-0 flex-col">
        {header}
        {body}
      </div>
    </div>
  );
}
