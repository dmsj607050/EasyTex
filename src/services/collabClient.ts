/**
 * EasyTex collaboration client (V0.6 MVP).
 *
 * Typed browser-side helper for the standalone collaboration service:
 *  - REST requests with bearer auth and structured CollabApiError reporting;
 *  - binary downloads (files, ZIP, compile PDF) as Blobs;
 *  - project WebSocket URL + Yjs WebsocketProvider factory;
 *  - the local-service bridge call that actually runs TeX for shared compile
 *    snapshots (POST /api/collab/local-compile via localServiceClient).
 *
 * The account token is obtained from GET /api/collab/session (local service);
 * it is kept in memory only and never persisted by this module.
 */
import type {
  CollabComment,
  CollabCommentAnchor,
  CollabCompileJob,
  CollabCompileResultInput,
  CollabCompileSnapshot,
  CollabErrorBody,
  CollabFileMeta,
  CollabInvite,
  CollabInvitePreview,
  CollabMember,
  CollabProjectDetail,
  CollabProjectSummary,
  CollabRole,
  CollabSessionInfo,
  CollabVersionCompare,
  CollabVersionDetail,
  CollabVersionSummary,
} from '@shared/collabContracts';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { getJson, postJson } from './localServiceClient';

export class CollabApiError extends Error {
  code: string;
  status: number;
  details?: unknown;
  retryAfterSeconds?: number;

  constructor(message: string, code = 'collab-error', status = 0, details?: unknown, retryAfterSeconds?: number) {
    super(message);
    this.name = 'CollabApiError';
    this.code = code;
    this.status = status;
    this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function isCollabAbortError(error: unknown): boolean {
  return Boolean(error) && (error as { name?: string }).name === 'AbortError';
}

export interface CollabClientOptions {
  apiBase: string;
  token: string;
}

export interface CollabInviteWithMeta extends CollabInvite {
  link?: string;
  valid?: boolean;
}

export interface CollabFileInput {
  path: string;
  kind?: 'text' | 'binary';
  content?: string;
  contentBase64?: string;
  mime?: string;
}

export interface CollabFilePatchInput {
  baseTextHash: string;
  start: number;
  end: number;
  expectedText: string;
  newText: string;
}

export interface CollabImportResult {
  created: CollabFileMeta[];
  skipped: Array<{ path: string; reason: string }>;
}

export interface CollabCommentInput {
  body: string;
  fileId?: string | null;
  anchor?: CollabCommentAnchor | null;
}

export interface CollabInviteInput {
  role: Exclude<CollabRole, 'owner'>;
  expiresInHours: number;
  maxUses: number;
  note?: string;
}

export interface CollabVersionRestoreResult {
  ok: boolean;
  restoredVersionId: string;
  preRestoreVersionId: string;
  project: CollabProjectDetail;
}

export interface CollabActivityEntry {
  id: string;
  at: string;
  actor: { id: string; username: string; displayName: string };
  action: string;
  target?: string;
  detail?: string;
}

/** Local-service result for POST /api/collab/local-compile. */
export interface CollabLocalCompileOutcome {
  success: boolean;
  engine?: string;
  exitCode?: number | null;
  timedOut?: boolean;
  durationMs?: number;
  log?: string;
  pdfBase64?: string;
  error?: string;
}

function trimBase(apiBase: string): string {
  return String(apiBase || '').replace(/\/+$/, '');
}

async function parseHttpError(res: Response): Promise<CollabApiError> {
  let code = 'http-' + res.status;
  let message = '协作服务请求失败（' + res.status + '）。';
  let details: unknown;
  let retryAfterSeconds: number | undefined;
  try {
    const data = (await res.json()) as CollabErrorBody | { error?: { code?: string; message?: string; details?: unknown; retryAfterSeconds?: number } };
    if (data && data.error) {
      if (data.error.code) code = data.error.code;
      if (data.error.message) message = data.error.message;
      details = data.error.details;
      if (typeof data.error.retryAfterSeconds === 'number') retryAfterSeconds = data.error.retryAfterSeconds;
    }
  } catch {
    /* response was not JSON — keep the generic message */
  }
  return new CollabApiError(message, code, res.status, details, retryAfterSeconds);
}

/**
 * Typed collaboration REST client. All calls send Authorization: Bearer token
 * and resolve to parsed JSON (or a Blob for download endpoints).
 */
export class CollabClient {
  readonly apiBase: string;
  readonly token: string;

  constructor(options: CollabClientOptions) {
    this.apiBase = trimBase(options.apiBase);
    this.token = options.token;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const url = this.apiBase + path;
    const headers = new Headers(init.headers);
    headers.set('Authorization', 'Bearer ' + this.token);
    headers.set('Accept', 'application/json');
    if (init.body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    let res: Response;
    try {
      res = await fetch(url, { ...init, headers });
    } catch (error) {
      if (isCollabAbortError(error)) throw error;
      throw new CollabApiError('无法连接协作服务，请检查网络后重试。', 'network-error', 0);
    }
    if (!res.ok) throw await parseHttpError(res);
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new CollabApiError('协作服务返回了无法解析的数据。', 'invalid-response', res.status);
    }
  }

  private async requestBlob(path: string): Promise<Blob> {
    const url = this.apiBase + path;
    let res: Response;
    try {
      res = await fetch(url, { headers: { Authorization: 'Bearer ' + this.token } });
    } catch (error) {
      if (isCollabAbortError(error)) throw error;
      throw new CollabApiError('无法连接协作服务，请检查网络后重试。', 'network-error', 0);
    }
    if (!res.ok) throw await parseHttpError(res);
    return res.blob();
  }

  private jsonBody(method: string, body?: unknown): RequestInit {
    return { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) };
  }

  /* ------------------------------ invites (pre-membership) ------------------------------ */

  previewInvite(token: string): Promise<CollabInvitePreview> {
    return this.request<{ invite: CollabInvitePreview }>('/api/invites/' + encodeURIComponent(token)).then((r) => r.invite);
  }

  acceptInvite(token: string): Promise<{ project: CollabProjectDetail; alreadyMember: boolean }> {
    return this.request('/api/invites/accept', this.jsonBody('POST', { token }));
  }

  /* ------------------------------ projects ------------------------------ */

  listProjects(): Promise<CollabProjectSummary[]> {
    return this.request<{ projects: CollabProjectSummary[] }>('/api/projects').then((r) => r.projects);
  }

  createProject(input: { name: string; description?: string; template?: 'paper' | 'blank'; mainFilePath?: string }): Promise<{ project: CollabProjectDetail; initialVersion: CollabVersionSummary }> {
    return this.request('/api/projects', this.jsonBody('POST', input));
  }

  getProject(projectId: string): Promise<CollabProjectDetail> {
    return this.request<{ project: CollabProjectDetail }>('/api/projects/' + encodeURIComponent(projectId)).then((r) => r.project);
  }

  updateProject(projectId: string, patch: { name?: string; description?: string; mainFilePath?: string }): Promise<CollabProjectDetail> {
    return this.request<{ project: CollabProjectDetail }>('/api/projects/' + encodeURIComponent(projectId), this.jsonBody('PATCH', patch)).then((r) => r.project);
  }

  async deleteProject(projectId: string): Promise<void> {
    await this.request('/api/projects/' + encodeURIComponent(projectId), this.jsonBody('DELETE'));
  }

  /* ------------------------------ members ------------------------------ */

  listMembers(projectId: string): Promise<CollabMember[]> {
    return this.request<{ members: CollabMember[] }>('/api/projects/' + encodeURIComponent(projectId) + '/members').then((r) => r.members);
  }

  addMember(projectId: string, username: string, role: Exclude<CollabRole, 'owner'>): Promise<CollabMember[]> {
    return this.request<{ members: CollabMember[] }>('/api/projects/' + encodeURIComponent(projectId) + '/members', this.jsonBody('POST', { username, role })).then((r) => r.members);
  }

  updateMemberRole(projectId: string, userId: string, role: Exclude<CollabRole, 'owner'>): Promise<CollabMember[]> {
    return this.request<{ members: CollabMember[] }>('/api/projects/' + encodeURIComponent(projectId) + '/members/' + encodeURIComponent(userId), this.jsonBody('PATCH', { role })).then((r) => r.members);
  }

  async removeMember(projectId: string, userId: string): Promise<void> {
    await this.request('/api/projects/' + encodeURIComponent(projectId) + '/members/' + encodeURIComponent(userId), this.jsonBody('DELETE'));
  }

  /* ------------------------------ invites (owner) ------------------------------ */

  listInvites(projectId: string): Promise<CollabInviteWithMeta[]> {
    return this.request<{ invites: CollabInviteWithMeta[] }>('/api/projects/' + encodeURIComponent(projectId) + '/invites').then((r) => r.invites);
  }

  createInvite(projectId: string, input: CollabInviteInput): Promise<{ invite: CollabInviteWithMeta; link: string }> {
    return this.request('/api/projects/' + encodeURIComponent(projectId) + '/invites', this.jsonBody('POST', input));
  }

  async revokeInvite(projectId: string, inviteId: string): Promise<void> {
    await this.request('/api/projects/' + encodeURIComponent(projectId) + '/invites/' + encodeURIComponent(inviteId), this.jsonBody('DELETE'));
  }

  /* ------------------------------ files ------------------------------ */

  listFiles(projectId: string): Promise<CollabFileMeta[]> {
    return this.request<{ files: CollabFileMeta[] }>('/api/projects/' + encodeURIComponent(projectId) + '/files').then((r) => r.files);
  }

  createFile(projectId: string, input: CollabFileInput): Promise<CollabFileMeta> {
    return this.request<{ file: CollabFileMeta }>('/api/projects/' + encodeURIComponent(projectId) + '/files', this.jsonBody('POST', input)).then((r) => r.file);
  }

  getFile(projectId: string, fileId: string): Promise<{ file: CollabFileMeta; text?: string }> {
    return this.request('/api/projects/' + encodeURIComponent(projectId) + '/files/' + encodeURIComponent(fileId));
  }

  renameFile(projectId: string, fileId: string, path: string): Promise<CollabFileMeta> {
    return this.request<{ file: CollabFileMeta }>('/api/projects/' + encodeURIComponent(projectId) + '/files/' + encodeURIComponent(fileId), this.jsonBody('PATCH', { path })).then((r) => r.file);
  }

  async deleteFile(projectId: string, fileId: string): Promise<void> {
    await this.request('/api/projects/' + encodeURIComponent(projectId) + '/files/' + encodeURIComponent(fileId), this.jsonBody('DELETE'));
  }

  restoreFile(projectId: string, fileId: string): Promise<CollabFileMeta> {
    return this.request<{ file: CollabFileMeta }>('/api/projects/' + encodeURIComponent(projectId) + '/files/' + encodeURIComponent(fileId) + '/restore', this.jsonBody('POST')).then((r) => r.file);
  }

  downloadFile(projectId: string, fileId: string): Promise<Blob> {
    return this.requestBlob('/api/projects/' + encodeURIComponent(projectId) + '/files/' + encodeURIComponent(fileId) + '/download');
  }

  patchFile(projectId: string, fileId: string, input: CollabFilePatchInput): Promise<{ ok: boolean; docVersion: number; hash: string; file: CollabFileMeta }> {
    return this.request('/api/projects/' + encodeURIComponent(projectId) + '/files/' + encodeURIComponent(fileId) + '/patch', this.jsonBody('POST', input));
  }

  importFiles(projectId: string, files: CollabFileInput[]): Promise<CollabImportResult> {
    return this.request('/api/projects/' + encodeURIComponent(projectId) + '/import', this.jsonBody('POST', { files }));
  }

  exportProject(projectId: string): Promise<Blob> {
    return this.requestBlob('/api/projects/' + encodeURIComponent(projectId) + '/export');
  }

  /* ------------------------------ comments ------------------------------ */

  listComments(projectId: string, options?: { filter?: 'all' | 'open' | 'resolved'; fileId?: string }): Promise<CollabComment[]> {
    const params = new URLSearchParams();
    if (options?.filter && options.filter !== 'all') params.set('filter', options.filter);
    if (options?.fileId) params.set('fileId', options.fileId);
    const qs = params.toString();
    return this.request<{ comments: CollabComment[] }>('/api/projects/' + encodeURIComponent(projectId) + '/comments' + (qs ? '?' + qs : '')).then((r) => r.comments);
  }

  createComment(projectId: string, input: CollabCommentInput): Promise<CollabComment> {
    return this.request<{ comment: CollabComment }>('/api/projects/' + encodeURIComponent(projectId) + '/comments', this.jsonBody('POST', input)).then((r) => r.comment);
  }

  addCommentReply(projectId: string, commentId: string, body: string): Promise<CollabComment> {
    return this.request<{ comment: CollabComment }>('/api/projects/' + encodeURIComponent(projectId) + '/comments/' + encodeURIComponent(commentId) + '/replies', this.jsonBody('POST', { body })).then((r) => r.comment);
  }

  resolveComment(projectId: string, commentId: string, resolved: boolean): Promise<CollabComment> {
    return this.request<{ comment: CollabComment }>('/api/projects/' + encodeURIComponent(projectId) + '/comments/' + encodeURIComponent(commentId) + '/resolve', this.jsonBody('POST', { resolved })).then((r) => r.comment);
  }

  /* ------------------------------ versions ------------------------------ */

  listVersions(projectId: string): Promise<CollabVersionSummary[]> {
    return this.request<{ versions: CollabVersionSummary[] }>('/api/projects/' + encodeURIComponent(projectId) + '/versions').then((r) => r.versions);
  }

  createVersion(projectId: string, name: string, note?: string): Promise<CollabVersionSummary> {
    return this.request<{ version: CollabVersionSummary }>('/api/projects/' + encodeURIComponent(projectId) + '/versions', this.jsonBody('POST', { name, ...(note ? { note } : {}) })).then((r) => r.version);
  }

  getVersion(projectId: string, versionId: string): Promise<CollabVersionDetail> {
    return this.request<{ version: CollabVersionDetail }>('/api/projects/' + encodeURIComponent(projectId) + '/versions/' + encodeURIComponent(versionId)).then((r) => r.version);
  }

  compareVersions(projectId: string, fromVersionId: string, toVersionId: string): Promise<CollabVersionCompare> {
    return this.request('/api/projects/' + encodeURIComponent(projectId) + '/versions/compare/' + encodeURIComponent(fromVersionId) + '/' + encodeURIComponent(toVersionId));
  }

  restoreVersion(projectId: string, versionId: string): Promise<CollabVersionRestoreResult> {
    return this.request('/api/projects/' + encodeURIComponent(projectId) + '/versions/' + encodeURIComponent(versionId) + '/restore', this.jsonBody('POST', { confirm: true }));
  }

  /* ------------------------------ shared compile ------------------------------ */

  listCompiles(projectId: string): Promise<CollabCompileJob[]> {
    return this.request<{ jobs: CollabCompileJob[] }>('/api/projects/' + encodeURIComponent(projectId) + '/compiles').then((r) => r.jobs);
  }

  startCompile(projectId: string, input: { engine?: string; mainFile?: string }): Promise<{ job: CollabCompileJob; snapshot: CollabCompileSnapshot }> {
    return this.request('/api/projects/' + encodeURIComponent(projectId) + '/compiles', this.jsonBody('POST', input));
  }

  getCompile(projectId: string, jobId: string): Promise<CollabCompileJob> {
    return this.request<{ job: CollabCompileJob }>('/api/projects/' + encodeURIComponent(projectId) + '/compiles/' + encodeURIComponent(jobId)).then((r) => r.job);
  }

  cancelCompile(projectId: string, jobId: string): Promise<CollabCompileJob> {
    return this.request<{ job: CollabCompileJob }>('/api/projects/' + encodeURIComponent(projectId) + '/compiles/' + encodeURIComponent(jobId) + '/cancel', this.jsonBody('POST')).then((r) => r.job);
  }

  submitCompileResult(projectId: string, jobId: string, result: CollabCompileResultInput): Promise<CollabCompileJob> {
    return this.request<{ job: CollabCompileJob }>('/api/projects/' + encodeURIComponent(projectId) + '/compiles/' + encodeURIComponent(jobId) + '/result', this.jsonBody('PUT', result)).then((r) => r.job);
  }

  fetchCompilePdf(projectId: string, jobId: string): Promise<Blob> {
    return this.requestBlob('/api/projects/' + encodeURIComponent(projectId) + '/compiles/' + encodeURIComponent(jobId) + '/pdf');
  }

  /* ------------------------------ activity ------------------------------ */

  getActivity(projectId: string, limit = 60): Promise<CollabActivityEntry[]> {
    return this.request<{ activity: CollabActivityEntry[] }>('/api/projects/' + encodeURIComponent(projectId) + '/activity?limit=' + encodeURIComponent(String(limit))).then((r) => r.activity);
  }
}

export function createCollabClient(session: Pick<CollabSessionInfo, 'apiBase' | 'token'>): CollabClient {
  return new CollabClient({ apiBase: session.apiBase, token: session.token || '' });
}

/* ------------------------------ session + URLs ------------------------------ */

/** Read the collab session from the local EasyTex service (same-origin /api). */
export async function fetchCollabSession(): Promise<CollabSessionInfo> {
  return getJson<CollabSessionInfo>('/api/collab/session');
}

export function collabWsBase(apiBase: string): string {
  return trimBase(apiBase).replace(/^http/i, 'ws');
}

export function collabProjectSocketUrl(apiBase: string, token: string, projectId: string): string {
  return collabWsBase(apiBase) + '/ws/project/' + encodeURIComponent(projectId) + '?token=' + encodeURIComponent(token);
}

export function collabYjsServerUrl(apiBase: string): string {
  return collabWsBase(apiBase) + '/ws/yjs';
}

export function collabYjsRoomName(projectId: string, fileId: string): string {
  return projectId + '.' + fileId;
}

/**
 * Create the standard y-websocket provider for a collaborative text file.
 * Room = projectId.fileId, token passed via query param, BroadcastChannel off.
 * 4003 (member removed) and 4004 (file/project deleted) are treated as terminal
 * in addition to the library's default permanent 4400–4499 range.
 */
export function createCollabYjsProvider(
  apiBase: string,
  token: string,
  projectId: string,
  fileId: string,
  ydoc: Y.Doc,
): WebsocketProvider {
  return new WebsocketProvider(collabYjsServerUrl(apiBase), collabYjsRoomName(projectId, fileId), ydoc, {
    params: { token },
    disableBc: true,
    shouldReconnect: (event: CloseEvent) => {
      const code = Number(event?.code || 0);
      if (code === 4003 || code === 4004) return false;
      return !(code >= 4400 && code < 4500);
    },
  });
}

/**
 * Run a shared-compile snapshot on the user's local TeX installation through
 * the same-origin local service. The caller must still PUT the result to the
 * collab service (including local failures as { success: false, ... }).
 */
export async function runLocalCollabCompile(snapshot: Pick<CollabCompileSnapshot, 'engine' | 'mainFile' | 'files'>, signal?: AbortSignal): Promise<CollabLocalCompileOutcome> {
  return postJson<CollabLocalCompileOutcome>(
    '/api/collab/local-compile',
    { engine: snapshot.engine, mainFile: snapshot.mainFile, files: snapshot.files },
    signal ? { signal } : undefined,
  );
}
