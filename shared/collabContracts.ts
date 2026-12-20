/**
 * EasyTex collaboration contracts (V0.6 MVP).
 *
 * Shared between the standalone collab service (server/collab/*), the local
 * service collab bridge (server/collabLocal.ts) and the renderer workspace
 * (src/modules/collab/*).
 *
 * Authority model:
 *  - Each text file has one authoritative Y.Doc on the collab server; clients
 *    sync via Yjs (y-websocket protocol) and the server persists updates.
 *  - File metadata / members / roles / comments / versions / compile jobs live
 *    in the collab service's durable JSON store.
 *  - A "version" is an immutable textual snapshot; compile jobs reference a
 *    version id + project docVersion, so every PDF is traceable to source.
 *  - Binary files are content-addressed blobs; text files are never stored via
 *    plain-file writes on the server.
 */

export type CollabRole = 'owner' | 'editor' | 'commenter' | 'viewer';

export const COLLAB_ROLE_RANK: Record<CollabRole, number> = {
  owner: 4,
  editor: 3,
  commenter: 2,
  viewer: 1,
};

export function roleAtLeast(role: CollabRole | undefined | null, min: CollabRole): boolean {
  return Boolean(role) && COLLAB_ROLE_RANK[role as CollabRole] >= COLLAB_ROLE_RANK[min];
}

export function canEdit(role: CollabRole | undefined | null): boolean {
  return roleAtLeast(role, 'editor');
}

export function canComment(role: CollabRole | undefined | null): boolean {
  return roleAtLeast(role, 'commenter');
}

export interface CollabUser {
  id: string;
  username: string;
  displayName: string;
}

export interface CollabMember extends CollabUser {
  role: CollabRole;
  joinedAt: string;
  invitedBy?: string;
}

export interface CollabProjectSummary {
  id: string;
  name: string;
  description?: string;
  ownerId: string;
  ownerName?: string;
  role: CollabRole;
  createdAt: string;
  updatedAt: string;
  mainFilePath?: string | null;
  fileCount: number;
  memberCount: number;
  latestVersionLabel?: string | null;
  latestVersionAt?: string | null;
  latestCompile?: {
    id: string;
    status: string;
    success: boolean;
    createdAt: string;
    stale: boolean;
  } | null;
  onlineCount?: number;
}

export interface CollabProjectDetail extends CollabProjectSummary {
  members: CollabMember[];
  files: CollabFileMeta[];
  docVersion: number;
  versionCount: number;
  commentCount: number;
  openCommentCount: number;
}

export type CollabFileKind = 'text' | 'binary';

export interface CollabFileMeta {
  id: string;
  path: string;
  kind: CollabFileKind;
  mime?: string;
  size: number;
  sha256?: string;
  /** Per-file metadata/revision counter (incremented on content upload or rename). */
  version: number;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  updatedBy: string;
  deletedAt?: string | null;
}

export interface CollabInvite {
  id: string;
  token: string;
  role: CollabRole;
  createdAt: string;
  createdBy: string;
  expiresAt: string;
  maxUses: number;
  usedCount: number;
  revokedAt?: string | null;
  note?: string;
}

export interface CollabInvitePreview {
  token: string;
  projectId: string;
  projectName: string;
  role: CollabRole;
  expiresAt: string;
  maxUses: number;
  usedCount: number;
  valid: boolean;
  reason?: string;
}

export interface CollabCommentAnchor {
  start: number;
  end: number;
  quote: string;
}

export interface CollabCommentReply {
  id: string;
  body: string;
  author: CollabUser;
  createdAt: string;
}

export interface CollabComment {
  id: string;
  projectId: string;
  fileId?: string | null;
  filePath?: string | null;
  anchor?: CollabCommentAnchor | null;
  body: string;
  author: CollabUser;
  createdAt: string;
  updatedAt: string;
  resolved: boolean;
  resolvedBy?: CollabUser | null;
  resolvedAt?: string | null;
  replies: CollabCommentReply[];
  /** Server-computed anchor health at read time (source comments only). */
  anchorStatus?: 'valid' | 'shifted' | 'orphaned' | 'none';
  resolvedStart?: number;
  resolvedEnd?: number;
}

export interface CollabVersionFile {
  fileId: string;
  path: string;
  kind: CollabFileKind;
  text?: string;
  sha256?: string;
  size?: number;
  mime?: string;
}

export interface CollabVersionSummary {
  id: string;
  seq: number;
  name?: string;
  note?: string;
  kind: 'auto' | 'manual' | 'restore' | 'pre-restore' | 'compile';
  createdBy: CollabUser | { id: string; username: string; displayName: string };
  createdAt: string;
  fileCount: number;
  totalBytes: number;
  hash: string;
}

export interface CollabVersionDetail extends CollabVersionSummary {
  files: CollabVersionFile[];
}

export interface CollabDiffFile {
  path: string;
  status: 'added' | 'removed' | 'changed' | 'same' | 'binary-changed';
  oldText?: string;
  newText?: string;
}

export interface CollabVersionCompare {
  from: CollabVersionSummary;
  to: CollabVersionSummary;
  files: CollabDiffFile[];
}

export type CollabCompileStatus = 'running' | 'success' | 'error' | 'cancelled' | 'timeout';

export interface CollabCompileJob {
  id: string;
  projectId: string;
  snapshotVersionId: string;
  snapshotSeq: number;
  baseDocVersion: number;
  initiator: CollabUser;
  engine: string;
  mainFile: string;
  status: CollabCompileStatus;
  createdAt: string;
  startedAt: string;
  finishedAt?: string | null;
  durationMs?: number | null;
  exitCode?: number | null;
  log?: string;
  error?: string;
  pdfSha256?: string | null;
  pdfSize?: number | null;
  stale: boolean;
}

export interface CollabCompileSnapshot {
  jobId: string;
  snapshotVersionId: string;
  snapshotSeq: number;
  baseDocVersion: number;
  mainFile: string;
  engine: string;
  files: Array<{ path: string; kind: CollabFileKind; text?: string; contentBase64?: string; mime?: string }>;
}

export interface CollabCompileResultInput {
  success: boolean;
  log?: string;
  pdfBase64?: string;
  durationMs?: number;
  exitCode?: number | null;
  engine?: string;
  error?: string;
}

export interface CollabPresenceUser extends CollabUser {
  role: CollabRole;
  color: string;
  connectionId: string;
  activeFileId?: string | null;
  activeFilePath?: string | null;
  connectedAt: string;
}

export type CollabServerEvent =
  | { type: 'hello'; projectId: string; online: CollabPresenceUser[]; you: { connectionId: string } }
  | { type: 'presence'; online: CollabPresenceUser[] }
  | { type: 'project-updated'; project: CollabProjectDetail }
  | { type: 'file-created'; file: CollabFileMeta }
  | { type: 'file-updated'; file: CollabFileMeta }
  | { type: 'file-deleted'; fileId: string; path: string; by: CollabUser }
  | { type: 'file-restored'; file: CollabFileMeta }
  | { type: 'members-changed'; members: CollabMember[]; reason?: string }
  | { type: 'role-changed'; userId: string; role: CollabRole | null; reason?: string }
  | { type: 'removed'; projectId: string; reason: string }
  | { type: 'project-deleted'; projectId: string; by: CollabUser }
  | { type: 'comment-added'; comment: CollabComment }
  | { type: 'comment-updated'; comment: CollabComment }
  | { type: 'version-created'; version: CollabVersionSummary }
  | { type: 'version-restored'; versionId: string; preRestoreVersionId: string; by: CollabUser }
  | { type: 'compile-updated'; job: CollabCompileJob }
  | { type: 'error'; code: string; message: string };

export interface CollabClientMessage {
  type: 'presence';
  activeFileId?: string | null;
  activeFilePath?: string | null;
}

export interface CollabSessionInfo {
  available: boolean;
  apiBase: string;
  token?: string;
  profile?: CollabUser;
  reason?: string;
}

export interface CollabErrorBody {
  error: { code: string; message: string; retryAfterSeconds?: number; details?: unknown };
}

/* ------------------------------- validation ------------------------------- */

export const COLLAB_TEXT_EXTENSIONS = ['.tex', '.bib', '.sty', '.cls', '.bst', '.csv', '.txt', '.md', '.json', '.yaml', '.yml', '.tikz'];
export const COLLAB_BINARY_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.pdf', '.svg', '.eps', '.zip', '.csv', '.dat', '.bin'];

export function collabFileName(path: string): string {
  const parts = String(path || '').replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

/**
 * Validate a project-relative path. Rejects absolute paths, drive letters,
 * backslashes, dot-segments, control chars and excessive depth/length.
 */
export function validateCollabPath(raw: unknown): { path: string; error: string | null } {
  if (typeof raw !== 'string') return { path: '', error: '路径必须是字符串。' };
  let value = raw.trim();
  if (!value) return { path: '', error: '路径不能为空。' };
  if (value.length > 240) return { path: '', error: '路径过长（最多 240 字符）。' };
  if (/[\u0000-\u001f\u007f]/.test(value)) return { path: '', error: '路径包含非法控制字符。' };
  if (value.includes('\\')) value = value.replace(/\\/g, '/');
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return { path: '', error: '不能使用绝对路径。' };
  const parts = value.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return { path: '', error: '路径不能包含空段、. 或 ..。' };
  if (parts.length > 10) return { path: '', error: '目录层级过深。' };
  if (parts.some((p) => p.length > 120 || /[<>:"|?*]/.test(p))) return { path: '', error: '文件名包含不允许的字符。' };
  value = parts.join('/');
  return { path: value, error: null };
}

export function collabExt(path: string): string {
  const name = collabFileName(path).toLowerCase();
  const index = name.lastIndexOf('.');
  return index >= 0 ? name.slice(index) : '';
}

export function isCollabTextPath(path: string): boolean {
  const ext = collabExt(path);
  return COLLAB_TEXT_EXTENSIONS.includes(ext) || !COLLAB_BINARY_EXTENSIONS.includes(ext);
}

/** Deterministic palette color for a user id (hex). */
export function collabUserColor(userId: string): string {
  const palette = ['#6ea8ff', '#f59e0b', '#34d399', '#f472b6', '#a78bfa', '#22d3ee', '#fb7185', '#a3e635', '#fbbf24', '#4ade80'];
  let hash = 0;
  for (let i = 0; i < userId.length; i++) hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
  return palette[hash % palette.length];
}

export function collabInviteLink(token: string, apiBase?: string): string {
  const base = String(apiBase || '').replace(/\/+$/, '');
  return (base ? base : 'https://nucrobot.online/eastex-collab') + '/invite/' + encodeURIComponent(token);
}

export function parseInviteToken(input: string): string {
  const value = String(input || '').trim();
  if (!value) return '';
  const match = value.match(/\/invite\/([A-Za-z0-9_-]+)/);
  return match ? match[1] : value;
}

export const COLLAB_LIMITS = {
  projectNameMax: 80,
  descriptionMax: 400,
  textFileMaxBytes: 2 * 1024 * 1024,
  binaryFileMaxBytes: 8 * 1024 * 1024,
  projectTotalBytes: 60 * 1024 * 1024,
  versionsPerProject: 60,
  compileLogMaxBytes: 512 * 1024,
  compilePdfMaxBytes: 30 * 1024 * 1024,
  commentBodyMax: 4000,
  commentQuoteMax: 2000,
  inviteMaxUsesMax: 100,
  inviteExpiryHoursMax: 24 * 30,
  maxProjectsPerUser: 30,
} as const;

export function accountIdToCollabUser(profile: { id: string; username: string; displayName: string }): CollabUser {
  return { id: profile.id, username: profile.username, displayName: profile.displayName || profile.username };
}
