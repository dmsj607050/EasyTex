import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronRight,
  Clock3,
  FileText,
  FolderKanban,
  Plus,
  RefreshCw,
  Trash2,
  UserPlus,
  UsersRound,
  X,
} from 'lucide-react';
import type { CollabProjectSummary, CollabRole } from '@shared/collabContracts';
import { parseInviteToken } from '@shared/collabContracts';
import { Button } from '@/components/ui';
import { useI18n } from '@/i18n';
import type { CollabClient } from '@/services/collabClient';
import {
  CollabConfirmDialog,
  CollabEmpty,
  CollabErrorBanner,
  CollabNoticeBanner,
  CollabSpinner,
  RoleBadge,
  CollabAvatar,
} from './CollabUi';
import { collabErrorMessage, formatClock, useCollabT } from './collabUtils';
import './collab.css';

interface ProjectListProps {
  client: CollabClient;
  profile: { id: string; username: string; displayName: string } | null;
  onOpenProject: (projectId: string) => void;
  onClose: () => void;
}

function projectSummaryFromDetail(project: CollabProjectSummary): CollabProjectSummary {
  return project;
}

function compileStatusText(t: ReturnType<typeof useCollabT>, status: string | undefined): string {
  if (!status) return '';
  const key = 'collab.compile.status.' + status;
  return t(key, undefined, status);
}

function versionDisplayLabel(t: ReturnType<typeof useCollabT>, label: string | null | undefined): string {
  if (!label) return '';
  const key = 'collab.versions.kind.' + label;
  const mapped = t(key, undefined, '');
  return mapped || label;
}

export function CollabProjectList({ client, profile, onOpenProject, onClose }: ProjectListProps) {
  const t = useCollabT();
  const { locale } = useI18n();
  const [projects, setProjects] = useState<CollabProjectSummary[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [template, setTemplate] = useState<'paper' | 'blank'>('paper');
  const [creating, setCreating] = useState(false);

  const [joinValue, setJoinValue] = useState('');
  const [joining, setJoining] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<CollabProjectSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadProjects = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'refresh') setRefreshing(true);
      else setLoading(true);
      try {
        const list = await client.listProjects();
        setProjects(list);
        setError(null);
      } catch (err) {
        setError(collabErrorMessage(t, err));
        setProjects((previous) => previous ?? []);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [client, t],
  );

  useEffect(() => {
    void loadProjects('initial');
  }, [loadProjects]);

  // Clear transient notice after a while.
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const sortedProjects = useMemo(() => {
    const list = projects ?? [];
    return [...list].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }, [projects]);

  const submitCreate = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t('collab.list.nameRequired'));
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const result = await client.createProject({
        name: trimmed,
        description: description.trim() || undefined,
        template,
        mainFilePath: 'main.tex',
      });
      const project = result.project;
      setProjects((prev) => [projectSummaryFromDetail(project), ...(prev ?? [])]);
      setName('');
      setDescription('');
      setTemplate('paper');
      setCreateOpen(false);
      onOpenProject(project.id);
    } catch (err) {
      setError(collabErrorMessage(t, err));
    } finally {
      setCreating(false);
    }
  };

  const submitJoin = async () => {
    const rawToken = parseInviteToken(joinValue);
    if (!rawToken) {
      setError(t('collab.list.joinRequired'));
      return;
    }
    setJoining(true);
    setError(null);
    try {
      const result = await client.acceptInvite(rawToken);
      setJoinValue('');
      onOpenProject(result.project.id);
    } catch (err) {
      setError(collabErrorMessage(t, err));
    } finally {
      setJoining(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setError(null);
    try {
      await client.deleteProject(deleteTarget.id);
      setProjects((prev) => (prev ?? []).filter((p) => p.id !== deleteTarget.id));
      setDeleteTarget(null);
      setNotice(t('collab.list.deleted'));
    } catch (err) {
      setError(collabErrorMessage(t, err));
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="collab-surface flex h-full min-h-0 flex-col" data-testid="collab-project-list">
      <header className="collab-appbar flex shrink-0 flex-wrap items-center gap-3 px-5 py-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-accent-line bg-accent-soft text-accent">
          <UsersRound className="h-4.5 w-4.5" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <h1 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">{t('collab.appTitle')}</h1>
          <p className="truncate text-[11px] text-muted">{t('collab.appSubtitle')}</p>
        </div>

        <div className="flex-1" />

        {profile ? (
          <div className="hidden min-w-0 items-center gap-2 rounded-full border border-line bg-surface px-2 py-1 md:flex" title={t('collab.account')}>
            <CollabAvatar id={profile.id} name={profile.displayName || profile.username} size="xs" />
            <span className="max-w-[150px] truncate text-[11.5px] font-medium text-ink-2">{profile.displayName || profile.username}</span>
            <span className="max-w-[110px] truncate text-[10.5px] text-faint">@{profile.username}</span>
          </div>
        ) : (
          <span className="hidden text-[11px] text-faint md:inline">{t('collab.accountUnavailable')}</span>
        )}

        <Button
          variant="ghost"
          size="sm"
          icon={RefreshCw}
          loading={refreshing}
          onClick={() => void loadProjects('refresh')}
          data-testid="collab-list-refresh"
        >
          {t('collab.list.refresh')}
        </Button>
        <button
          type="button"
          data-testid="collab-close"
          onClick={onClose}
          aria-label={t('collab.close')}
          title={t('collab.close')}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-line-strong bg-surface px-2.5 text-[12px] font-medium text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
          {t('collab.close')}
        </button>
      </header>

      <CollabErrorBanner message={error} onDismiss={() => setError(null)} />
      <CollabNoticeBanner message={notice} onDismiss={() => setNotice(null)} />

      <main className="collab-scroll min-h-0 flex-1 px-5 py-5">
        <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-[17px] font-semibold tracking-[-0.015em] text-ink">{t('collab.list.title')}</h2>
              <p className="mt-0.5 text-[12px] text-muted">{t('collab.list.subtitle')}</p>
            </div>
            <Button
              variant="primary"
              size="md"
              icon={Plus}
              onClick={() => setCreateOpen((v) => !v)}
              active={createOpen}
              data-testid="collab-create-project"
            >
              {t('collab.list.create')}
            </Button>
          </div>

          {createOpen ? (
            <section className="collab-card collab-fade-in p-4" aria-label={t('collab.list.createTitle')}>
              <div className="mb-3 flex items-center gap-2">
                <FolderKanban className="h-4 w-4 text-accent" aria-hidden="true" />
                <h3 className="text-[13px] font-semibold text-ink">{t('collab.list.createTitle')}</h3>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_190px]">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium text-muted">{t('collab.list.name')}</span>
                  <input
                    data-testid="collab-project-name-input"
                    className="collab-input"
                    value={name}
                    autoFocus
                    maxLength={80}
                    placeholder={t('collab.list.namePlaceholder')}
                    onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !creating) void submitCreate();
                    }}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium text-muted">{t('collab.list.description')}</span>
                  <input
                    data-testid="collab-project-description-input"
                    className="collab-input"
                    value={description}
                    maxLength={400}
                    placeholder={t('collab.list.descriptionPlaceholder')}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium text-muted">{t('collab.list.template')}</span>
                  <select
                    data-testid="collab-project-template"
                    className="collab-select w-full"
                    value={template}
                    onChange={(e) => setTemplate(e.target.value === 'blank' ? 'blank' : 'paper')}
                  >
                    <option value="paper">{t('collab.list.templatePaper')}</option>
                    <option value="blank">{t('collab.list.templateBlank')}</option>
                  </select>
                </label>
              </div>
              <div className="mt-3 flex items-center justify-end gap-2">
                <Button variant="ghost" size="md" onClick={() => setCreateOpen(false)} disabled={creating}>
                  {t('collab.cancel')}
                </Button>
                <Button
                  variant="primary"
                  size="md"
                  icon={Plus}
                  loading={creating}
                  onClick={() => void submitCreate()}
                  data-testid="collab-create-submit"
                >
                  {creating ? t('collab.list.creating') : t('collab.list.createSubmit')}
                </Button>
              </div>
            </section>
          ) : null}

          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_330px]">
            <section aria-label={t('collab.list.title')} className="min-w-0">
              {loading && projects === null ? (
                <div className="collab-card flex items-center justify-center p-10">
                  <CollabSpinner label={t('collab.list.loading')} />
                </div>
              ) : sortedProjects.length === 0 ? (
                <div className="collab-card">
                  <CollabEmpty
                    icon={<FolderKanban className="h-4.5 w-4.5" />}
                    title={t('collab.list.emptyTitle')}
                    description={t('collab.list.emptyDesc')}
                  />
                </div>
              ) : (
                <ul className="flex flex-col gap-2.5" data-testid="collab-project-list-items">
                  {sortedProjects.map((project) => (
                    <li key={project.id} className="collab-card collab-card-hover flex items-stretch overflow-hidden">
                      <button
                        type="button"
                        data-testid="collab-project-item"
                        data-project-id={project.id}
                        data-project-name={project.name}
                        onClick={() => onOpenProject(project.id)}
                        className="group flex min-w-0 flex-1 items-start gap-3 px-4 py-3.5 text-left focus-visible:outline-none"
                      >
                        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-line bg-surface-2 text-accent">
                          <FileText className="h-4 w-4" aria-hidden="true" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-[13.5px] font-semibold text-ink group-hover:text-accent">{project.name}</span>
                            <RoleBadge role={project.role} />
                            {(project.onlineCount ?? 0) > 0 ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-ok/25 bg-ok-soft px-1.5 py-0.5 text-[10px] font-medium text-ok">
                                <span className="h-1.5 w-1.5 rounded-full bg-ok" aria-hidden="true" />
                                {t('collab.list.online', { count: project.onlineCount ?? 0 })}
                              </span>
                            ) : null}
                          </span>
                          {project.description ? (
                            <span className="mt-1 block truncate text-[11.5px] text-muted">{project.description}</span>
                          ) : null}
                          <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
                            <span className="inline-flex items-center gap-1">
                              <UsersRound className="h-3 w-3" aria-hidden="true" />
                              {t('collab.list.members', { count: project.memberCount })}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <FileText className="h-3 w-3" aria-hidden="true" />
                              {t('collab.list.files', { count: project.fileCount })}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <Clock3 className="h-3 w-3" aria-hidden="true" />
                              {t('collab.list.updated', { time: formatClock(project.updatedAt, locale) })}
                            </span>
                          </span>
                          <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
                            <span className="min-w-0 truncate">
                              {project.latestVersionLabel
                                ? t('collab.list.latestVersion', { label: versionDisplayLabel(t, project.latestVersionLabel) })
                                : t('collab.list.noVersion')}
                              {project.latestVersionAt ? ' · ' + formatClock(project.latestVersionAt, locale) : ''}
                            </span>
                            <span className="min-w-0 truncate">
                              {project.latestCompile
                                ? t('collab.list.latestCompile', { status: compileStatusText(t, project.latestCompile.status) }) +
                                  (project.latestCompile.stale ? ' · ' + t('collab.list.stale') : '')
                                : t('collab.list.noCompile')}
                            </span>
                          </span>
                        </span>
                        <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-accent" aria-hidden="true" />
                      </button>
                      {project.role === 'owner' ? (
                        <div className="flex shrink-0 items-center border-l border-line px-1.5">
                          <button
                            type="button"
                            data-testid="collab-project-delete"
                            onClick={() => setDeleteTarget(project)}
                            title={t('collab.list.delete')}
                            aria-label={t('collab.list.delete') + ': ' + project.name}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-faint transition-colors hover:bg-danger-soft hover:text-danger"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <aside className="flex flex-col gap-4">
              <section className="collab-card p-4">
                <div className="mb-2 flex items-center gap-2">
                  <UserPlus className="h-4 w-4 text-accent" aria-hidden="true" />
                  <h3 className="text-[12.5px] font-semibold text-ink">{t('collab.list.joinTitle')}</h3>
                </div>
                <div className="flex flex-col gap-2">
                  <input
                    data-testid="collab-join-input"
                    className="collab-input"
                    value={joinValue}
                    placeholder={t('collab.list.joinPlaceholder')}
                    onChange={(e) => setJoinValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !joining) void submitJoin();
                    }}
                    spellCheck={false}
                  />
                  <Button
                    variant="secondary"
                    size="md"
                    icon={UserPlus}
                    loading={joining}
                    onClick={() => void submitJoin()}
                    data-testid="collab-join-submit"
                  >
                    {joining ? t('collab.list.joining') : t('collab.list.joinSubmit')}
                  </Button>
                </div>
                <p className="mt-2 text-[10.5px] leading-relaxed text-faint">{t('collab.list.joinHelp')}</p>
              </section>

              <section className="rounded-lg border border-line bg-surface-2/50 px-4 py-3">
                <p className="text-[11px] leading-relaxed text-muted">{t('collab.appSubtitle')}</p>
                <ul className="mt-2 flex flex-col gap-1 text-[10.5px] leading-relaxed text-faint">
                  <li>• {t('collab.versions.autoNote')}</li>
                  <li>• {t('collab.compile.intro')}</li>
                </ul>
              </section>
            </aside>
          </div>
        </div>
      </main>

      <CollabConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        title={t('collab.list.deleteTitle')}
        description={deleteTarget ? t('collab.list.deleteDesc', { name: deleteTarget.name }) : undefined}
        confirmLabel={deleting ? t('collab.files.deleting') : t('collab.list.deleteConfirm')}
        cancelLabel={t('collab.list.deleteCancel')}
        busy={deleting}
        danger
        confirmTestId="collab-project-delete-confirm"
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
