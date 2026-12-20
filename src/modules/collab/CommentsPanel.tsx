import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  CornerDownRight,
  MapPin,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Send,
  XCircle,
} from 'lucide-react';
import type { CollabComment, CollabFileMeta } from '@shared/collabContracts';
import { canComment as roleCanComment } from '@shared/collabContracts';
import { Button } from '@/components/ui';
import type { CollabClient } from '@/services/collabClient';
import { CollabApiError } from '@/services/collabClient';
import { CollabAvatar, CollabEmpty, CollabInfoBanner, CollabSpinner } from './CollabUi';
import type { CollabSelectionInfo, CollabSelf } from './types';
import { collabErrorMessage, formatDateTime, truncate, useCollabT } from './collabUtils';
import { useI18n } from '@/i18n';

interface CommentsPanelProps {
  client: CollabClient;
  projectId: string;
  files: CollabFileMeta[];
  self: CollabSelf | null;
  role: string;
  selection: CollabSelectionInfo | null;
  /** Bumps on any project WS event so the list can refresh. */
  eventSeq: number;
  /** Bumps after document edits so anchorStatus can be recomputed by the server. */
  activityTick: number;
  onLocateComment: (comment: CollabComment) => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
}

type AnchorStatus = NonNullable<CollabComment['anchorStatus']>;

function anchorStatusLabel(t: ReturnType<typeof useCollabT>, status: AnchorStatus | undefined): string {
  switch (status) {
    case 'valid':
      return t('collab.comments.anchor.valid');
    case 'shifted':
      return t('collab.comments.anchor.shifted');
    case 'orphaned':
      return t('collab.comments.anchor.orphaned');
    default:
      return t('collab.comments.anchor.none');
  }
}

function anchorStatusStyle(status: AnchorStatus | undefined): string {
  switch (status) {
    case 'valid':
      return 'border-ok/30 bg-ok-soft text-ok';
    case 'shifted':
      return 'border-warn/30 bg-warn-soft text-warn';
    case 'orphaned':
      return 'border-danger/30 bg-danger-soft text-danger';
    default:
      return 'border-line bg-surface-2 text-muted';
  }
}

export function CommentsPanel({
  client,
  projectId,
  files,
  self,
  role,
  selection,
  eventSeq,
  activityTick,
  onLocateComment,
  onNotice,
  onError,
}: CommentsPanelProps) {
  const t = useCollabT();
  const { locale } = useI18n();
  const canComment = roleCanComment(role as never);

  const [comments, setComments] = useState<CollabComment[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadSeq = useRef(0);

  const [body, setBody] = useState('');
  const [adding, setAdding] = useState<null | 'range' | 'project'>(null);
  const [composerError, setComposerError] = useState<string | null>(null);

  const [openOnly, setOpenOnly] = useState(false);
  const [fileFilter, setFileFilter] = useState<string>('all');
  const [authorFilter, setAuthorFilter] = useState<string>('all');

  const loadComments = useCallback(
    async (mode: 'initial' | 'refresh' = 'refresh') => {
      const seq = ++loadSeq.current;
      if (mode === 'initial') setLoading(true);
      try {
        const list = await client.listComments(projectId);
        if (seq !== loadSeq.current) return;
        setComments(list);
        setLoadError(null);
      } catch (err) {
        if (seq !== loadSeq.current) return;
        setLoadError(collabErrorMessage(t, err));
        setComments((prev) => prev ?? []);
      } finally {
        if (seq === loadSeq.current) setLoading(false);
      }
    },
    [client, projectId, t],
  );

  useEffect(() => {
    void loadComments('initial');
  }, [loadComments]);

  useEffect(() => {
    if (eventSeq === 0 && activityTick === 0) return;
    void loadComments('refresh');
  }, [eventSeq, activityTick, loadComments]);

  useEffect(() => {
    setComposerError(null);
  }, [selection?.fileId, selection?.start, selection?.end]);

  const filePathFor = useCallback(
    (comment: CollabComment): string => {
      if (comment.fileId) {
        return files.find((f) => f.id === comment.fileId)?.path ?? comment.filePath ?? t('collab.comments.deletedFile');
      }
      return '';
    },
    [files, t],
  );

  const authors = useMemo(() => {
    const map = new Map<string, { id: string; name: string; username: string }>();
    for (const comment of comments ?? []) {
      map.set(comment.author.id, { id: comment.author.id, name: comment.author.displayName || comment.author.username, username: comment.author.username });
      for (const reply of comment.replies ?? []) {
        if (!map.has(reply.author.id)) map.set(reply.author.id, { id: reply.author.id, name: reply.author.displayName || reply.author.username, username: reply.author.username });
      }
    }
    return Array.from(map.values());
  }, [comments]);

  const fileOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const file of files) map.set(file.id, file.path);
    for (const comment of comments ?? []) {
      if (comment.fileId && !map.has(comment.fileId)) {
        map.set(comment.fileId, (comment.filePath ?? comment.fileId) + ' (' + t('collab.comments.deletedFile') + ')');
      }
    }
    return Array.from(map.entries());
  }, [files, comments, t]);

  const filtered = useMemo(() => {
    return (comments ?? []).filter((comment) => {
      if (openOnly && comment.resolved) return false;
      if (fileFilter === '__project__') {
        if (comment.fileId) return false;
      } else if (fileFilter !== 'all') {
        if (comment.fileId !== fileFilter) return false;
      }
      if (authorFilter !== 'all' && comment.author.id !== authorFilter) return false;
      return true;
    });
  }, [comments, openOnly, fileFilter, authorFilter]);

  const replaceComment = (updated: CollabComment) => {
    setComments((prev) => (prev ?? []).map((c) => (c.id === updated.id ? updated : c)));
  };

  const submitComment = async (kind: 'range' | 'project') => {
    const text = body.trim();
    if (!text) {
      setComposerError(t('collab.comments.inputRequired'));
      return;
    }
    if (!canComment) {
      setComposerError(t('collab.comments.readOnly'));
      return;
    }
    if (kind === 'range') {
      if (!selection) {
        setComposerError(t('collab.comments.rangeNeedSelection'));
        return;
      }
    }
    setAdding(kind);
    setComposerError(null);
    try {
      const created =
        kind === 'range' && selection
          ? await client.createComment(projectId, {
              body: text,
              fileId: selection.fileId,
              anchor: { start: selection.start, end: selection.end, quote: selection.quote },
            })
          : await client.createComment(projectId, { body: text });
      setBody('');
      setComments((prev) => {
        const list = prev ?? [];
        return list.some((c) => c.id === created.id) ? list : [created, ...list];
      });
      onNotice(t('collab.comments.added'));
      await loadComments('refresh');
    } catch (err) {
      if (err instanceof CollabApiError && err.code === 'anchor-mismatch') {
        setComposerError(t('collab.comments.anchorMismatch'));
        onError(t('collab.comments.anchorMismatch'));
      } else if (err instanceof CollabApiError && err.code === 'forbidden') {
        setComposerError(collabErrorMessage(t, err));
        onError(collabErrorMessage(t, err));
      } else {
        const message = t('collab.comments.addFailed', { message: collabErrorMessage(t, err) });
        setComposerError(message);
        onError(message);
      }
    } finally {
      setAdding(null);
    }
  };

  const hasActiveFilter = openOnly || fileFilter !== 'all' || authorFilter !== 'all';

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="collab-scroll min-h-0 flex-1 px-3 pb-4 pt-3">
        {/* composer */}
        <section className="rounded-lg border border-line bg-surface p-2.5">
          <div className="mb-1.5 flex items-center gap-1.5">
            <MessageSquare className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <h3 className="text-[12px] font-semibold text-ink">{t('collab.comments.composerTitle')}</h3>
            {!canComment ? <span className="ml-auto text-[10px] text-faint">{t('collab.comments.readOnly')}</span> : null}
          </div>

          {selection ? (
            <div className="mb-1.5 rounded-md border border-accent-line/60 bg-accent-soft px-2 py-1.5">
              <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-accent">
                <MapPin className="h-3 w-3" aria-hidden="true" />
                {t('collab.comments.selectionPrefix')}
                <span className="ml-auto font-mono font-normal tracking-normal text-muted">
                  {selection.start}–{selection.end}
                </span>
              </div>
              <div className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-[11px] leading-snug text-ink-2">
                {truncate(selection.quote.replace(/\s+/g, ' '), 180)}
              </div>
              <div className="mt-1 truncate font-mono text-[10px] text-faint">
                {files.find((f) => f.id === selection.fileId)?.path ?? selection.fileId}
              </div>
            </div>
          ) : (
            <div className="mb-1.5 rounded-md border border-dashed border-line bg-surface-2/50 px-2 py-1.5 text-[10.5px] leading-relaxed text-faint">
              {t('collab.comments.selectionEmpty')}
            </div>
          )}

          <textarea
            data-testid="collab-comment-input"
            className="collab-input"
            rows={2}
            value={body}
            maxLength={4000}
            placeholder={t('collab.comments.inputPlaceholder')}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                void submitComment(selection ? 'range' : 'project');
              }
            }}
            disabled={adding !== null || !canComment}
          />

          {composerError ? (
            <div className="mt-1.5 flex items-start gap-1.5 rounded-md border border-danger/30 bg-danger-soft px-2 py-1.5 text-[11px] leading-snug text-danger" role="alert" data-testid="collab-comment-error">
              <XCircle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1">{composerError}</span>
            </div>
          ) : null}

          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <Button
              variant="primary"
              size="sm"
              icon={MessageSquare}
              loading={adding === 'range'}
              disabled={adding !== null || !canComment}
              onClick={() => void submitComment('range')}
              data-testid="collab-comment-add"
            >
              {t('collab.comments.addRange')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={adding === 'project'}
              disabled={adding !== null || !canComment}
              onClick={() => void submitComment('project')}
              data-testid="collab-comment-project-add"
            >
              {t('collab.comments.addProject')}
            </Button>
          </div>
        </section>

        {/* filters */}
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="collab-comment-filter-open"
            aria-pressed={openOnly}
            data-active={openOnly}
            onClick={() => setOpenOnly((v) => !v)}
            className={
              'inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors ' +
              (openOnly ? 'border-accent-line bg-accent-soft text-accent' : 'border-line bg-surface text-muted hover:bg-surface-2 hover:text-ink')
            }
          >
            <span className={'inline-flex h-3 w-3 items-center justify-center rounded-[3px] border ' + (openOnly ? 'border-accent bg-accent text-accent-ink' : 'border-line-strong')} aria-hidden="true">
              {openOnly ? '✓' : ''}
            </span>
            {t('collab.comments.filterOpen')}
          </button>
          <select
            className="collab-select h-7 min-w-0 flex-1 text-[11px]"
            value={fileFilter}
            onChange={(e) => setFileFilter(e.target.value)}
            aria-label={t('collab.comments.filterAll')}
            data-testid="collab-comment-filter-file"
          >
            <option value="all">{t('collab.comments.filterAll')}</option>
            <option value="__project__">{t('collab.comments.projectBadge')}</option>
            {fileOptions.map(([id, path]) => (
              <option key={id} value={id}>
                {path}
              </option>
            ))}
          </select>
          <select
            className="collab-select h-7 min-w-0 flex-1 text-[11px]"
            value={authorFilter}
            onChange={(e) => setAuthorFilter(e.target.value)}
            aria-label={t('collab.comments.filterAuthor')}
            data-testid="collab-comment-filter-author"
          >
            <option value="all">{t('collab.comments.filterAuthor')}</option>
            {authors.map((author) => (
              <option key={author.id} value={author.id}>
                {author.id === self?.id ? t('collab.comments.you') + ' · ' : ''}
                {author.name} (@{author.username})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void loadComments('refresh')}
            title={t('collab.comments.refresh')}
            aria-label={t('collab.comments.refresh')}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-line bg-surface text-muted transition-colors hover:bg-surface-2 hover:text-ink"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-2 flex items-center justify-between text-[10.5px] text-faint">
          <span>
            {comments === null
              ? ''
              : hasActiveFilter
                ? t('collab.comments.count', { count: filtered.length })
                : t('collab.comments.count', { count: comments.length })}
          </span>
          <span>
            {comments ? t('collab.comments.openCount', { count: comments.filter((c) => !c.resolved).length }) : ''}
          </span>
        </div>

        {loadError ? (
          <div className="mt-2 rounded-md border border-danger/30 bg-danger-soft px-2.5 py-2 text-[11px] leading-snug text-danger" data-testid="collab-comments-error">
            {loadError}
          </div>
        ) : null}

        {loading && comments === null ? (
          <div className="flex justify-center py-8">
            <CollabSpinner label={t('collab.comments.loading')} />
          </div>
        ) : comments !== null && comments.length === 0 ? (
          <CollabEmpty icon={<MessageSquare className="h-4 w-4" />} title={t('collab.comments.empty')} />
        ) : comments !== null && filtered.length === 0 ? (
          <CollabEmpty icon={<MessageSquare className="h-4 w-4" />} title={t('collab.comments.emptyFiltered')}>
            {hasActiveFilter ? (
              <button
                type="button"
                className="text-[11px] font-medium text-accent hover:underline"
                onClick={() => {
                  setOpenOnly(false);
                  setFileFilter('all');
                  setAuthorFilter('all');
                }}
              >
                {t('collab.comments.filterAll')}
              </button>
            ) : null}
          </CollabEmpty>
        ) : (
          <ul className="mt-2 flex flex-col gap-2">
            {filtered.map((comment) => (
              <CommentCard
                key={comment.id}
                comment={comment}
                filePath={filePathFor(comment)}
                hasFile={Boolean(comment.fileId && files.some((f) => f.id === comment.fileId))}
                selfId={self?.id ?? null}
                canComment={canComment}
                locale={locale}
                onUpdated={replaceComment}
                onLocate={onLocateComment}
                onError={onError}
                client={client}
                projectId={projectId}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/* --------------------------------- one comment card --------------------------------- */

interface CommentCardProps {
  comment: CollabComment;
  filePath: string;
  hasFile: boolean;
  selfId: string | null;
  canComment: boolean;
  locale: string;
  client: CollabClient;
  projectId: string;
  onUpdated: (comment: CollabComment) => void;
  onLocate: (comment: CollabComment) => void;
  onError: (message: string) => void;
}

function CommentCard({ comment, filePath, hasFile, selfId, canComment, locale, client, projectId, onUpdated, onLocate, onError }: CommentCardProps) {
  const t = useCollabT();
  const [replyText, setReplyText] = useState('');
  const [replyBusy, setReplyBusy] = useState(false);
  const [resolveBusy, setResolveBusy] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);

  const status = comment.anchorStatus ?? (comment.anchor ? 'orphaned' : 'none');
  const canJump = Boolean(comment.fileId && comment.anchor && (status === 'valid' || status === 'shifted') && hasFile);
  const hasAnchor = Boolean(comment.anchor);
  const authorName = comment.author.displayName || comment.author.username;

  const submitReply = async () => {
    const text = replyText.trim();
    if (!text || replyBusy) return;
    setReplyBusy(true);
    setReplyError(null);
    try {
      const updated = await client.addCommentReply(projectId, comment.id, text);
      setReplyText('');
      onUpdated(updated);
    } catch (err) {
      const message = t('collab.comments.replyFailed', { message: collabErrorMessage(t, err) });
      setReplyError(message);
      onError(message);
    } finally {
      setReplyBusy(false);
    }
  };

  const toggleResolved = async () => {
    if (resolveBusy) return;
    setResolveBusy(true);
    setReplyError(null);
    try {
      const updated = await client.resolveComment(projectId, comment.id, !comment.resolved);
      onUpdated(updated);
    } catch (err) {
      const message = t('collab.comments.resolveFailed', { message: collabErrorMessage(t, err) });
      setReplyError(message);
      onError(message);
    } finally {
      setResolveBusy(false);
    }
  };

  return (
    <li
      data-testid="collab-comment-item"
      data-comment-id={comment.id}
      data-resolved={comment.resolved ? 'true' : 'false'}
      data-anchor-status={status}
      className={'rounded-lg border px-2.5 py-2.5 ' + (comment.resolved ? 'border-line bg-surface-2/50' : 'border-line bg-surface')}
    >
      <div className="flex items-start gap-2">
        <CollabAvatar id={comment.author.id} name={authorName} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span className="truncate text-[12px] font-semibold text-ink">{authorName}</span>
            {comment.author.id === selfId ? (
              <span className="rounded-sm bg-accent-soft px-1 text-[9.5px] font-medium text-accent">{t('collab.comments.you')}</span>
            ) : null}
            <span className="truncate text-[10.5px] text-faint">@{comment.author.username}</span>
            <span className="ml-auto shrink-0 text-[10px] text-faint">{formatDateTime(comment.createdAt, locale)}</span>
          </div>

          {comment.fileId ? (
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <span className="inline-flex max-w-full items-center gap-1 truncate font-mono text-[10px] text-muted" title={filePath}>
                <MessageSquare className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                {filePath}
              </span>
              <span className={'inline-flex h-[18px] items-center rounded-full border px-1.5 text-[9.5px] font-semibold ' + anchorStatusStyle(status)}>
                {anchorStatusLabel(t, status)}
              </span>
              {comment.resolved ? (
                <span className="inline-flex items-center gap-1 text-[9.5px] font-medium text-ok">
                  <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                  {t('collab.comments.resolved')}
                </span>
              ) : null}
            </div>
          ) : (
            <div className="mt-1 flex items-center gap-1.5">
              <span className="inline-flex h-[18px] items-center rounded-full border border-line bg-surface-2 px-1.5 text-[9.5px] font-semibold text-muted">
                {t('collab.comments.projectBadge')}
              </span>
              {comment.resolved ? (
                <span className="inline-flex items-center gap-1 text-[9.5px] font-medium text-ok">
                  <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                  {t('collab.comments.resolved')}
                </span>
              ) : null}
            </div>
          )}

          <div className="mt-1.5 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-ink">{comment.body}</div>

          {hasAnchor && comment.anchor ? (
            canJump ? (
              <button
                type="button"
                data-testid="collab-comment-anchor"
                onClick={() => onLocate(comment)}
                title={status === 'shifted' ? t('collab.comments.anchor.shiftedTitle') : t('collab.comments.anchor.validTitle')}
                className="mt-1.5 flex w-full items-start gap-1.5 rounded-md border border-line bg-surface-2/70 px-2 py-1.5 text-left transition-colors hover:border-accent-line hover:bg-accent-soft"
              >
                <CornerDownRight className="mt-0.5 h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 whitespace-pre-wrap break-words font-mono text-[10.5px] leading-snug text-ink-2">
                    {truncate(comment.anchor.quote.replace(/\s+/g, ' '), 220)}
                  </span>
                  <span className="mt-1 flex items-center gap-1 text-[9.5px] font-medium text-accent">
                    <MapPin className="h-2.5 w-2.5" aria-hidden="true" />
                    {status === 'shifted' ? t('collab.comments.anchor.shiftedTitle') : t('collab.comments.anchor.validTitle')}
                  </span>
                </span>
              </button>
            ) : (
              <div className="mt-1.5 rounded-md border border-dashed border-line bg-surface-2/40 px-2 py-1.5">
                <div className="line-clamp-2 whitespace-pre-wrap break-words font-mono text-[10.5px] leading-snug text-muted">
                  “{truncate(comment.anchor.quote.replace(/\s+/g, ' '), 220)}”
                </div>
                <div className="mt-1 text-[9.5px] text-faint">
                  {!hasFile ? t('collab.comments.anchorMissingFile') : t('collab.comments.anchorLostHint')}
                </div>
              </div>
            )
          ) : null}

          {comment.replies.length > 0 ? (
            <ul className="mt-2 flex flex-col gap-1.5 border-l-2 border-line pl-2">
              {comment.replies.map((reply) => {
                const replyName = reply.author.displayName || reply.author.username;
                return (
                  <li key={reply.id} className="flex items-start gap-1.5">
                    <CollabAvatar id={reply.author.id} name={replyName} size="xs" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-[11px] font-semibold text-ink-2">{replyName}</span>
                        <span className="text-[9.5px] text-faint">@{reply.author.username}</span>
                        <span className="ml-auto text-[9.5px] text-faint">{formatDateTime(reply.createdAt, locale)}</span>
                      </div>
                      <div className="whitespace-pre-wrap break-words text-[11.5px] leading-relaxed text-ink-2">{reply.body}</div>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : null}

          {comment.resolved && comment.resolvedBy ? (
            <div className="mt-1.5 text-[10px] text-ok">
              {t('collab.comments.resolvedBy', { name: comment.resolvedBy.displayName || comment.resolvedBy.username })}
              {comment.resolvedAt ? ' · ' + formatDateTime(comment.resolvedAt, locale) : ''}
            </div>
          ) : null}

          {replyError ? <div className="mt-1.5 text-[10.5px] leading-snug text-danger">{replyError}</div> : null}

          {canComment ? (
            <>
              <div className="mt-2 flex items-center gap-1.5">
                <input
                  data-testid="collab-comment-reply-input"
                  className="collab-input h-7 flex-1 text-[11.5px]"
                  value={replyText}
                  placeholder={t('collab.comments.replyPlaceholder')}
                  onChange={(e) => setReplyText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void submitReply();
                    }
                  }}
                  disabled={replyBusy}
                />
                <button
                  type="button"
                  data-testid="collab-comment-reply-submit"
                  onClick={() => void submitReply()}
                  disabled={replyBusy || !replyText.trim()}
                  title={t('collab.comments.replySubmit')}
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-line-strong bg-surface px-2 text-[11px] font-medium text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink disabled:pointer-events-none disabled:opacity-45"
                >
                  <Send className="h-3 w-3" aria-hidden="true" />
                  {replyBusy ? t('collab.comments.replying') : t('collab.comments.replySubmit')}
                </button>
              </div>
              <div className="mt-1.5 flex items-center justify-end">
                {comment.resolved ? (
                  <button
                    type="button"
                    data-testid="collab-comment-reopen"
                    onClick={() => void toggleResolved()}
                    disabled={resolveBusy}
                    className="inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-[10.5px] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-50"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    {t('collab.comments.reopen')}
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="collab-comment-resolve"
                    onClick={() => void toggleResolved()}
                    disabled={resolveBusy}
                    className="inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-[10.5px] font-medium text-ok transition-colors hover:bg-ok-soft disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                    {t('collab.comments.resolve')}
                  </button>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </li>
  );
}
