import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Link2,
  ShieldCheck,
  Trash2,
  UserPlus,
  UsersRound,
} from 'lucide-react';
import {
  collabInviteLink,
  type CollabInvite,
  type CollabMember,
  type CollabProjectDetail,
  type CollabRole,
} from '@shared/collabContracts';
import { Button } from '@/components/ui';
import type { CollabClient } from '@/services/collabClient';
import type { CollabInviteWithMeta } from '@/services/collabClient';
import { CollabAvatar, CollabInfoBanner, CollabSpinner, RoleBadge } from './CollabUi';
import type { CollabSelf } from './types';
import {
  collabErrorMessage,
  copyTextToClipboard,
  formatDateTime,
  useCollabT,
} from './collabUtils';
import { useI18n } from '@/i18n';

type AssignableRole = Exclude<CollabRole, 'owner'>;
const ASSIGNABLE_ROLES: AssignableRole[] = ['editor', 'commenter', 'viewer'];

interface MembersPanelProps {
  client: CollabClient;
  projectId: string;
  detail: CollabProjectDetail;
  self: CollabSelf | null;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  onRefreshDetail: () => Promise<void> | void;
}

function inviteStatus(invite: CollabInvite): 'valid' | 'revoked' | 'expired' | 'exhausted' {
  if (invite.revokedAt) return 'revoked';
  if (new Date(invite.expiresAt).getTime() <= Date.now()) return 'expired';
  if (invite.usedCount >= invite.maxUses) return 'exhausted';
  return 'valid';
}

export function MembersPanel({ client, projectId, detail, self, onNotice, onError, onRefreshDetail }: MembersPanelProps) {
  const t = useCollabT();
  const { locale } = useI18n();
  const isOwner = detail.role === 'owner';

  const [members, setMembers] = useState<CollabMember[]>(detail.members);
  useEffect(() => {
    setMembers(detail.members);
  }, [detail.members]);

  const [addUsername, setAddUsername] = useState('');
  const [addRole, setAddRole] = useState<AssignableRole>('editor');
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const [pendingMember, setPendingMember] = useState<string | null>(null);
  const [pendingRole, setPendingRole] = useState<string | null>(null);

  /* --------------------------------- invites --------------------------------- */
  const [invites, setInvites] = useState<CollabInviteWithMeta[] | null>(null);
  const [invitesLoading, setInvitesLoading] = useState(false);
  const [invitesError, setInvitesError] = useState<string | null>(null);
  const [inviteRole, setInviteRole] = useState<AssignableRole>('editor');
  const [inviteExpires, setInviteExpires] = useState('72');
  const [inviteMaxUses, setInviteMaxUses] = useState('1');
  const [inviteCreating, setInviteCreating] = useState(false);
  const [inviteFormError, setInviteFormError] = useState<string | null>(null);
  const [lastInvite, setLastInvite] = useState<{ invite: CollabInviteWithMeta; link: string } | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const loadInvites = useCallback(async () => {
    if (!isOwner) return;
    setInvitesLoading(true);
    try {
      const list = await client.listInvites(projectId);
      setInvites(list);
      setInvitesError(null);
    } catch (err) {
      setInvitesError(t('collab.members.loadInvitesFailed', { message: collabErrorMessage(t, err) }));
    } finally {
      setInvitesLoading(false);
    }
  }, [client, projectId, isOwner, t]);

  useEffect(() => {
    if (!isOwner) {
      setInvites(null);
      setLastInvite(null);
      return;
    }
    void loadInvites();
  }, [isOwner, loadInvites]);

  const ownerName = useMemo(() => {
    const owner = members.find((m) => m.role === 'owner') ?? members.find((m) => m.id === detail.ownerId);
    return owner ? owner.displayName || owner.username : detail.ownerName || '';
  }, [members, detail.ownerId, detail.ownerName]);

  /* --------------------------------- member actions --------------------------------- */
  const addMember = async () => {
    const username = addUsername.trim();
    if (!username) {
      setAddError(t('collab.members.usernameRequired'));
      return;
    }
    setAdding(true);
    setAddError(null);
    try {
      const next = await client.addMember(projectId, username, addRole);
      setMembers(next);
      setAddUsername('');
      onNotice(t('collab.members.added'));
      void onRefreshDetail();
    } catch (err) {
      setAddError(collabErrorMessage(t, err));
    } finally {
      setAdding(false);
    }
  };

  const changeRole = async (member: CollabMember, role: AssignableRole) => {
    if (role === member.role) return;
    setPendingRole(member.id);
    setAddError(null);
    try {
      const next = await client.updateMemberRole(projectId, member.id, role);
      setMembers(next);
      onNotice(t('collab.members.updated'));
      void onRefreshDetail();
    } catch (err) {
      onError(collabErrorMessage(t, err));
    } finally {
      setPendingRole(null);
    }
  };

  const removeMember = async (member: CollabMember) => {
    setPendingMember(member.id);
    try {
      await client.removeMember(projectId, member.id);
      setMembers((prev) => prev.filter((m) => m.id !== member.id));
      onNotice(t('collab.members.removed'));
      void onRefreshDetail();
    } catch (err) {
      onError(collabErrorMessage(t, err));
    } finally {
      setPendingMember(null);
    }
  };

  /* --------------------------------- invite actions --------------------------------- */
  const createInvite = async () => {
    const hours = Number(inviteExpires);
    const maxUses = Number(inviteMaxUses);
    if (!Number.isFinite(hours) || hours < 1 || hours > 720) {
      setInviteFormError(t('collab.members.invalidExpiry'));
      return;
    }
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100) {
      setInviteFormError(t('collab.members.invalidMaxUses'));
      return;
    }
    setInviteCreating(true);
    setInviteFormError(null);
    try {
      const res = await client.createInvite(projectId, { role: inviteRole, expiresInHours: Math.round(hours), maxUses });
      const link = res.link || collabInviteLink(res.invite.token, client.apiBase);
      const inviteWithLink: CollabInviteWithMeta = { ...res.invite, link, valid: true };
      setLastInvite({ invite: inviteWithLink, link });
      setInvites((prev) => [inviteWithLink, ...(prev ?? [])]);
      onNotice(t('collab.members.inviteCreated'));
    } catch (err) {
      setInviteFormError(collabErrorMessage(t, err));
    } finally {
      setInviteCreating(false);
    }
  };

  const revokeInvite = async (invite: CollabInviteWithMeta) => {
    setRevokingId(invite.id);
    try {
      await client.revokeInvite(projectId, invite.id);
      setInvites((prev) => (prev ?? []).map((i) => (i.id === invite.id ? { ...i, revokedAt: new Date().toISOString(), valid: false } : i)));
      setLastInvite((prev) => (prev && prev.invite.id === invite.id ? null : prev));
      onNotice(t('collab.members.inviteRevoked'));
    } catch (err) {
      onError(collabErrorMessage(t, err));
    } finally {
      setRevokingId(null);
    }
  };

  const copyInviteValue = async (value: string) => {
    const ok = await copyTextToClipboard(value);
    if (ok) onNotice(t('collab.members.copied'));
    else onError(t('collab.members.copyFailed'));
  };

  return (
    <div className="collab-scroll h-full min-h-0 px-3 py-3">
      <div className="mb-2 flex items-center gap-1.5">
        <UsersRound className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
        <h3 className="text-[12.5px] font-semibold text-ink">{t('collab.members.listTitle', { count: members.length })}</h3>
        <span className="ml-auto inline-flex items-center gap-1 text-[10px] text-faint">
          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
          {t('collab.role.' + detail.role)}
        </span>
      </div>

      <ul className="flex flex-col gap-1.5" data-testid="collab-member-list">
        {members.map((member) => {
          const name = member.displayName || member.username;
          const isSelf = self ? member.id === self.id : false;
          const canManageThis = isOwner && member.role !== 'owner';
          const rowBusy = pendingMember === member.id || pendingRole === member.id;
          return (
            <li
              key={member.id}
              data-testid="collab-member-row"
              data-user-id={member.id}
              data-role={member.role}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-2"
            >
              <CollabAvatar id={member.id} name={name} size="md" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-[12.5px] font-semibold text-ink">{name}</span>
                  {isSelf ? (
                    <span className="rounded-sm bg-accent-soft px-1 text-[9.5px] font-medium text-accent">{t('collab.members.you')}</span>
                  ) : null}
                  {member.role === 'owner' ? <span className="text-[10px] text-faint">· {ownerName}</span> : null}
                </div>
                <div className="truncate text-[10.5px] text-faint">@{member.username}</div>
              </div>
              {canManageThis ? (
                <>
                  <select
                    className="collab-select h-7 w-[108px] text-[11px]"
                    aria-label={t('collab.members.memberRoleAria', { name })}
                    data-testid="collab-member-role-select"
                    value={member.role}
                    disabled={rowBusy}
                    onChange={(e) => void changeRole(member, e.target.value as AssignableRole)}
                  >
                    {ASSIGNABLE_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {t('collab.role.' + role)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    data-testid="collab-member-remove"
                    title={t('collab.members.remove')}
                    aria-label={t('collab.members.remove') + ': ' + name}
                    disabled={rowBusy}
                    onClick={() => void removeMember(member)}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-line bg-surface text-muted transition-colors hover:border-danger/40 hover:bg-danger-soft hover:text-danger disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </>
              ) : (
                <RoleBadge role={member.role} />
              )}
            </li>
          );
        })}
      </ul>

      {isOwner ? (
        <section className="mt-3 rounded-lg border border-line bg-surface p-2.5">
          <div className="mb-1.5 flex items-center gap-1.5">
            <UserPlus className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <h4 className="text-[12px] font-semibold text-ink">{t('collab.members.addTitle')}</h4>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              data-testid="collab-add-member-username"
              className="collab-input h-7 min-w-[130px] flex-1 text-[11.5px]"
              value={addUsername}
              placeholder={t('collab.members.usernamePlaceholder')}
              onChange={(e) => {
                setAddUsername(e.target.value);
                if (addError) setAddError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !adding) void addMember();
              }}
              autoComplete="off"
              spellCheck={false}
            />
            <select
              className="collab-select h-7 w-[108px] text-[11px]"
              aria-label={t('collab.members.roleLabel')}
              data-testid="collab-add-member-role"
              value={addRole}
              onChange={(e) => setAddRole(e.target.value as AssignableRole)}
            >
              {ASSIGNABLE_ROLES.map((role) => (
                <option key={role} value={role}>
                  {t('collab.role.' + role)}
                </option>
              ))}
            </select>
            <Button
              variant="secondary"
              size="sm"
              loading={adding}
              onClick={() => void addMember()}
              data-testid="collab-add-member-submit"
            >
              {adding ? t('collab.members.adding') : t('collab.members.add')}
            </Button>
          </div>
          {addError ? <div className="mt-1.5 text-[11px] leading-relaxed text-danger">{addError}</div> : null}
        </section>
      ) : (
        <div className="mt-3">
          <CollabInfoBanner>{t('collab.members.ownerOnly')}</CollabInfoBanner>
        </div>
      )}

      {isOwner ? (
        <section className="mt-3 border-t border-line pt-3">
          <div className="mb-2 flex items-center gap-1.5">
            <Link2 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <h4 className="text-[12px] font-semibold text-ink">{t('collab.members.inviteCreateTitle')}</h4>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-medium text-muted">{t('collab.members.inviteRole')}</span>
              <select
                data-testid="collab-invite-role"
                className="collab-select h-7 w-full text-[11px]"
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as AssignableRole)}
              >
                {ASSIGNABLE_ROLES.map((role) => (
                  <option key={role} value={role}>
                    {t('collab.role.' + role)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-medium text-muted">{t('collab.members.inviteExpires')}</span>
              <input
                data-testid="collab-invite-expires"
                type="number"
                min={1}
                max={720}
                className="collab-input h-7 font-mono text-[11px]"
                value={inviteExpires}
                onChange={(e) => setInviteExpires(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-medium text-muted">{t('collab.members.inviteMaxUses')}</span>
              <input
                data-testid="collab-invite-maxuses"
                type="number"
                min={1}
                max={100}
                className="collab-input h-7 font-mono text-[11px]"
                value={inviteMaxUses}
                onChange={(e) => setInviteMaxUses(e.target.value)}
              />
            </label>
          </div>
          <div className="mt-2 flex items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              loading={inviteCreating}
              onClick={() => void createInvite()}
              data-testid="collab-invite-create"
            >
              {inviteCreating ? t('collab.members.inviteCreating') : t('collab.members.inviteCreate')}
            </Button>
            {inviteFormError ? <span className="min-w-0 flex-1 text-[10.5px] leading-snug text-danger">{inviteFormError}</span> : null}
          </div>

          {lastInvite ? (
            <div className="collab-fade-in mt-2 rounded-lg border border-accent-line/70 bg-accent-soft p-2.5" data-testid="collab-invite-result">
              <div className="flex items-center gap-1.5 text-[10.5px] font-semibold text-accent">
                <Check className="h-3 w-3" aria-hidden="true" />
                {t('collab.members.inviteCode')}
                <span className="ml-auto text-[10px] font-normal text-muted">
                  {t('collab.role.' + lastInvite.invite.role)} · {lastInvite.invite.maxUses}× · {formatDateTime(lastInvite.invite.expiresAt, locale)}
                </span>
              </div>
              <div className="mt-1.5 flex items-center gap-1.5">
                <code data-testid="collab-invite-code" className="min-w-0 flex-1 select-all break-all rounded-sm border border-line bg-surface px-2 py-1 font-mono text-[11px] text-ink">
                  {lastInvite.invite.token}
                </code>
                <button
                  type="button"
                  data-testid="collab-invite-copy-code"
                  onClick={() => void copyInviteValue(lastInvite.invite.token)}
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-line-strong bg-surface px-2 text-[10.5px] font-medium text-ink-2 hover:bg-surface-2"
                >
                  <Copy className="h-3 w-3" aria-hidden="true" />
                  {t('collab.members.copyCode')}
                </button>
              </div>
              <div className="mt-1.5 flex items-center gap-1.5">
                <input
                  data-testid="collab-invite-link"
                  className="collab-input h-7 min-w-0 flex-1 font-mono text-[10.5px]"
                  readOnly
                  value={lastInvite.link}
                  onFocus={(e) => e.currentTarget.select()}
                />
                <button
                  type="button"
                  data-testid="collab-invite-copy-link"
                  onClick={() => void copyInviteValue(lastInvite.link)}
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-line-strong bg-surface px-2 text-[10.5px] font-medium text-ink-2 hover:bg-surface-2"
                >
                  <Copy className="h-3 w-3" aria-hidden="true" />
                  {t('collab.members.copyLink')}
                </button>
              </div>
              <div className="mt-1 text-[10px] text-faint">{t('collab.members.inviteUsage', { used: lastInvite.invite.usedCount, max: lastInvite.invite.maxUses, time: formatDateTime(lastInvite.invite.expiresAt, locale) })}</div>
            </div>
          ) : null}

          <div className="mb-1.5 mt-3 flex items-center gap-1.5">
            <h4 className="text-[11.5px] font-semibold text-ink">{t('collab.members.invitesTitle')}</h4>
            <span className="rounded-full bg-surface-2 px-1.5 text-[10px] text-muted">{invites?.length ?? 0}</span>
            <button
              type="button"
              onClick={() => void loadInvites()}
              className="ml-auto text-[10.5px] font-medium text-accent hover:underline"
            >
              {t('collab.list.refresh')}
            </button>
          </div>

          {invitesError ? <div className="mb-1.5 text-[11px] text-danger">{invitesError}</div> : null}

          {invitesLoading && invites === null ? (
            <div className="py-3 text-center"><CollabSpinner /></div>
          ) : !invites || invites.length === 0 ? (
            <div className="rounded-md border border-dashed border-line px-2 py-3 text-center text-[11px] text-faint">{t('collab.members.invitesEmpty')}</div>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {invites.map((invite) => {
                const status = inviteStatus(invite);
                return (
                  <li key={invite.id} data-testid="collab-invite-row" className="rounded-md border border-line bg-surface-2/60 px-2 py-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <RoleBadge role={invite.role} />
                      <span
                        className={
                          'rounded-full border px-1.5 text-[9.5px] font-medium ' +
                          (status === 'valid' ? 'border-ok/30 bg-ok-soft text-ok' : status === 'revoked' ? 'border-line bg-surface text-faint' : 'border-warn/30 bg-warn-soft text-warn')
                        }
                      >
                        {status === 'valid'
                          ? t('collab.members.inviteValidLabel')
                          : status === 'revoked'
                            ? t('collab.members.inviteRevokedLabel')
                            : status === 'expired'
                              ? t('collab.members.inviteExpiredLabel')
                              : t('collab.members.inviteExhaustedLabel')}
                      </span>
                      <code className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted" title={invite.token}>
                        {invite.token}
                      </code>
                      {status === 'valid' ? (
                        <button
                          type="button"
                          data-testid="collab-invite-revoke"
                          disabled={revokingId === invite.id}
                          onClick={() => void revokeInvite(invite)}
                          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-sm border border-line bg-surface px-1.5 text-[10px] font-medium text-muted hover:border-danger/40 hover:bg-danger-soft hover:text-danger disabled:opacity-40"
                        >
                          <Trash2 className="h-2.5 w-2.5" aria-hidden="true" />
                          {revokingId === invite.id ? t('collab.members.inviteRevoking') : t('collab.members.inviteRevoke')}
                        </button>
                      ) : null}
                    </div>
                    <div className="mt-1 text-[10px] text-faint">
                      {t('collab.members.inviteUsage', { used: invite.usedCount, max: invite.maxUses, time: formatDateTime(invite.expiresAt, locale) })}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}
