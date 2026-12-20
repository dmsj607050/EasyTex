/**
 * EasyTex collaboration service (V0.6 MVP).
 *
 * Standalone Node service (behind nginx /eastex-collab/):
 *  - REST: projects, members, invites, files, comments, versions, compiles, audit.
 *  - WebSocket: project presence/events (/ws/project/:id) and Yjs rooms
 *    (/ws/yjs/<projectId>.<fileId>), standard y-websocket sync protocol.
 *  - Auth: account bearer token validated against the account service (/me,
 *    /lookup). Every HTTP request and WS message is checked for project role.
 *  - Storage: embedded JSON store + content-addressed blobs + Yjs doc files.
 *
 * Compilation note: the server has no TeX and does NOT execute LaTeX. Shared
 * compile jobs use a server-created snapshot; an editor client compiles that
 * snapshot locally (trusted desktop) and uploads the PDF + logs. Every result
 * is bound to its snapshot version and project docVersion.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { zipSync, strToU8 } from 'fflate';
import {
  COLLAB_LIMITS,
  canComment,
  canEdit,
  collabExt,
  collabInviteLink,
  collabUserColor,
  isCollabTextPath,
  parseInviteToken,
  roleAtLeast,
  validateCollabPath,
  type CollabComment,
  type CollabCommentAnchor,
  type CollabCompileJob,
  type CollabCompileResultInput,
  type CollabCompileSnapshot,
  type CollabDiffFile,
  type CollabFileMeta,
  type CollabInvite,
  type CollabInvitePreview,
  type CollabMember,
  type CollabPresenceUser,
  type CollabProjectDetail,
  type CollabProjectSummary,
  type CollabRole,
  type CollabServerEvent,
  type CollabUser,
  type CollabVersionDetail,
  type CollabVersionFile,
  type CollabVersionSummary,
} from '../../shared/collabContracts';
import { AccountDirectory } from './accountDirectory';
import { CollabStore, buildProjectSeed, nowIso, newId, sha256Hex, versionSummary, type CollabProjectRecord, type CollabVersionRecord } from './store';
import { YjsRooms } from './yjsRooms';

export interface CollabServerOptions {
  dataDir: string;
  accountBaseUrl: string;
  host?: string;
  port?: number;
  /** Public base for invite links, default https://nucrobot.online/eastex-collab */
  publicBaseUrl?: string;
  allowedOrigins?: string[];
  log?: (line: string) => void;
  autoVersionIntervalMs?: number;
  compileTimeoutMs?: number;
  sessionRecheckMs?: number;
  maxBodyBytes?: number;
}

export interface CollabServerHandle {
  server: http.Server;
  wss: WebSocketServer;
  port: number;
  baseUrl: string;
  dataDir: string;
  store: CollabStore;
  rooms: YjsRooms;
  close: () => Promise<void>;
  stats: () => { rooms: number; yjsConnections: number; projectConnections: number; projects: number };
}

class HttpError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

interface AuthContext { user: CollabUser; token: string }

interface ProjectConn {
  ws: WebSocket;
  connectionId: string;
  userId: string;
  user: CollabUser;
  token: string;
  connectedAt: string;
  activeFileId?: string | null;
  activeFilePath?: string | null;
}

const ROLE_VALUES: CollabRole[] = ['owner', 'editor', 'commenter', 'viewer'];

function isRole(value: unknown): value is CollabRole {
  return typeof value === 'string' && (ROLE_VALUES as string[]).includes(value);
}

function roleErrorMessage(role: CollabRole | null): string {
  if (!role) return '你不是该项目成员或已被移除。';
  if (role === 'viewer') return '当前角色为只读（Viewer），不能执行此操作。';
  if (role === 'commenter') return '当前角色为评论者（Commenter），不能修改源码或项目文件。';
  return '权限不足。';
}

function normalizeTextBody(value: unknown, max: number, label: string): string {
  const text = String(value ?? '').trim();
  if (!text) throw new HttpError(400, 'invalid-request', label + '不能为空。');
  if (text.length > max) throw new HttpError(400, 'invalid-request', label + '过长（最多 ' + max + ' 字符）。');
  return text;
}

function decodeBase64Strict(value: unknown): Buffer {
  const raw = String(value ?? '');
  if (!raw) return Buffer.alloc(0);
  if (!/^[A-Za-z0-9+/=\s]+$/.test(raw)) throw new HttpError(400, 'invalid-request', '文件内容不是合法的 Base64。');
  const buf = Buffer.from(raw, 'base64');
  if (buf.length === 0 && raw.trim().length > 0) throw new HttpError(400, 'invalid-request', '文件内容不是合法的 Base64。');
  return buf;
}

function safeMime(value: unknown, fallback: string): string {
  const mime = String(value ?? '').trim();
  if (!mime || mime.length > 120 || !/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+/.test(mime)) return fallback;
  return mime;
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.eps': 'application/postscript', '.zip': 'application/zip',
  '.csv': 'text/csv', '.dat': 'application/octet-stream', '.bin': 'application/octet-stream',
};

export async function startCollabServer(options: CollabServerOptions): Promise<CollabServerHandle> {
  const dataDir = path.resolve(options.dataDir);
  const host = options.host ?? '127.0.0.1';
  const log = options.log ?? (() => undefined);
  const publicBaseUrl = (options.publicBaseUrl || 'https://nucrobot.online/eastex-collab').replace(/\/+$/, '');
  const autoVersionIntervalMs = options.autoVersionIntervalMs ?? 120_000;
  const compileTimeoutMs = options.compileTimeoutMs ?? 5 * 60 * 1000;
  const sessionRecheckMs = options.sessionRecheckMs ?? 30_000;
  const maxBodyBytes = options.maxBodyBytes ?? 48 * 1024 * 1024;
  const allowedOrigins = options.allowedOrigins ?? ['http://127.0.0.1:43880', 'http://127.0.0.1:5173', 'http://127.0.0.1:4173', 'http://127.0.0.1:4183'];
  const allowLoopback = (origin: string): boolean => /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin);

  const store = new CollabStore(dataDir);
  const account = new AccountDirectory({ baseUrl: options.accountBaseUrl });
  const projectConnections = new Map<string, Set<ProjectConn>>();
  const dirtyForAuto = new Set<string>();
  const pendingInviteTokens = new Map<string, string>(); // token -> projectId (for invite preview)

  const rooms = new YjsRooms({
    ydocsDir: store.ydocsDir,
    getRole: (projectId, userId) => {
      const p = store.findActiveProject(projectId);
      return p ? store.roleOf(p, userId) : null;
    },
    isFileActive: (projectId, fileId) => {
      const p = store.findActiveProject(projectId);
      return Boolean(p && store.activeFile(p, fileId));
    },
    onDocUpdate: (projectId) => {
      const p = store.findActiveProject(projectId);
      if (!p) return;
      p.docVersion += 1;
      p.updatedAt = nowIso();
      dirtyForAuto.add(projectId);
      store.scheduleSave(350);
    },
    log,
  });

  /* ------------------------------ helpers ------------------------------ */

  function originAllowed(origin: string | undefined): boolean {
    if (!origin) return true; // non-browser clients (tests, local service) still need a valid bearer token
    return allowedOrigins.includes(origin) || allowLoopback(origin);
  }

  function corsHeaders(req: IncomingMessage): Record<string, string> {
    const origin = req.headers.origin;
    const headers: Record<string, string> = {
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    };
    if (origin && originAllowed(origin)) headers['Access-Control-Allow-Origin'] = origin;
    return headers;
  }

  function sendJson(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
    if (res.writableEnded) return;
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(payload)),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extra,
    });
    res.end(payload);
  }

  function sendError(res: ServerResponse, status: number, code: string, message: string, details?: unknown): void {
    sendJson(res, status, { error: { code, message, ...(details !== undefined ? { details } : {}) } });
  }

  function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const declared = Number(req.headers['content-length'] || 0);
      if (declared > maxBodyBytes) return reject(new HttpError(413, 'payload-too-large', '请求内容过大。'));
      const chunks: Buffer[] = [];
      let total = 0;
      let done = false;
      req.on('data', (chunk: Buffer) => {
        if (done) return;
        total += chunk.length;
        if (total > maxBodyBytes) {
          done = true;
          reject(new HttpError(413, 'payload-too-large', '请求内容过大。'));
          req.resume();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (done) return;
        done = true;
        if (!chunks.length) return resolve({});
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return reject(new HttpError(400, 'invalid-request', '请求格式不正确。'));
          resolve(parsed as Record<string, unknown>);
        } catch {
          reject(new HttpError(400, 'invalid-request', '请求不是合法的 JSON。'));
        }
      });
      req.on('error', () => { if (!done) { done = true; reject(new HttpError(400, 'invalid-request', '请求读取失败。')); } });
    });
  }

  async function authenticate(req: IncomingMessage): Promise<AuthContext> {
    const header = String(req.headers.authorization || '');
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (!match) throw new HttpError(401, 'unauthorized', '请先登录 EasyTex 账号。');
    const token = match[1].trim();
    const user = await account.me(token);
    if (!user) throw new HttpError(401, 'unauthorized', '账号登录已失效，请重新登录。');
    return { user, token };
  }

  function memberOf(project: CollabProjectRecord, user: CollabUser): CollabMember {
    return project.members.find((m) => m.id === user.id) as CollabMember;
  }

  function requireProject(projectId: string, user: CollabUser, minRole?: CollabRole): { project: CollabProjectRecord; role: CollabRole } {
    const project = store.findActiveProject(projectId);
    if (!project) throw new HttpError(404, 'not-found', '项目不存在或已被删除。');
    const role = store.roleOf(project, user.id);
    if (!role) throw new HttpError(404, 'not-found', '项目不存在或你不是项目成员。');
    if (minRole && !roleAtLeast(role, minRole)) throw new HttpError(403, 'forbidden', roleErrorMessage(role));
    return { project, role };
  }

  function activeFiles(project: CollabProjectRecord): CollabFileMeta[] {
    return project.files.filter((f) => !f.deletedAt);
  }

  function fileWithSize(project: CollabProjectRecord, file: CollabFileMeta): CollabFileMeta {
    if (file.kind !== 'text') return file;
    const text = rooms.text(project.id, file.id);
    return { ...file, size: Buffer.byteLength(text, 'utf8'), sha256: sha256Hex(text) };
  }

  function filesForClient(project: CollabProjectRecord): CollabFileMeta[] {
    return activeFiles(project).map((f) => fileWithSize(project, f)).sort((a, b) => a.path.localeCompare(b.path));
  }

  function latestVersion(project: CollabProjectRecord): CollabVersionSummary | null {
    if (!project.versions.length) return null;
    return versionSummary(project.versions[project.versions.length - 1]);
  }

  function decorateJob(project: CollabProjectRecord, job: CollabCompileJob): CollabCompileJob {
    const stale = job.baseDocVersion !== project.docVersion;
    let status = job.status;
    let finishedAt = job.finishedAt ?? null;
    if (status === 'running' && Date.now() - new Date(job.startedAt).getTime() > compileTimeoutMs) {
      status = 'timeout';
      finishedAt = nowIso();
    }
    return { ...job, stale, status, finishedAt };
  }

  function latestCompile(project: CollabProjectRecord): CollabProjectSummary['latestCompile'] {
    if (!project.compileJobs.length) return null;
    const job = project.compileJobs[project.compileJobs.length - 1];
    const decorated = decorateJob(project, job);
    return { id: job.id, status: decorated.status, success: decorated.status === 'success', createdAt: job.createdAt, stale: decorated.stale };
  }

  function onlineFor(projectId: string): CollabPresenceUser[] {
    const conns = projectConnections.get(projectId);
    if (!conns) return [];
    const project = store.findActiveProject(projectId);
    const result: CollabPresenceUser[] = [];
    for (const c of conns) {
      const role = project ? store.roleOf(project, c.userId) : null;
      if (!role) continue;
      result.push({
        ...c.user,
        role,
        color: collabUserColor(c.userId),
        connectionId: c.connectionId,
        connectedAt: c.connectedAt,
        ...(c.activeFileId ? { activeFileId: c.activeFileId } : {}),
        ...(c.activeFilePath ? { activeFilePath: c.activeFilePath } : {}),
      });
    }
    return result;
  }

  function onlineUniqueCount(projectId: string): number {
    const conns = projectConnections.get(projectId);
    if (!conns) return 0;
    return new Set(Array.from(conns).map((c) => c.userId)).size;
  }

  function summaryFor(project: CollabProjectRecord, role: CollabRole): CollabProjectSummary {
    const latest = latestVersion(project);
    const owner = project.members.find((m) => m.id === project.ownerId);
    const latestJob = latestCompile(project);
    return {
      id: project.id,
      name: project.name,
      ...(project.description ? { description: project.description } : {}),
      ownerId: project.ownerId,
      ownerName: owner ? (owner.displayName || owner.username) : undefined,
      role,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      mainFilePath: project.mainFileId ? project.files.find((f) => f.id === project.mainFileId)?.path ?? null : null,
      fileCount: activeFiles(project).length,
      memberCount: project.members.length,
      latestVersionLabel: latest ? (latest.name || latest.kind) : null,
      latestVersionAt: latest ? latest.createdAt : null,
      latestCompile: latestJob,
      onlineCount: onlineUniqueCount(project.id),
    };
  }

  function detailFor(project: CollabProjectRecord, role: CollabRole): CollabProjectDetail {
    const summary = summaryFor(project, role);
    return {
      ...summary,
      members: project.members.map((m) => ({ ...m })),
      files: filesForClient(project),
      docVersion: project.docVersion,
      versionCount: project.versions.length,
      commentCount: project.comments.length,
      openCommentCount: project.comments.filter((c) => !c.resolved).length,
    };
  }

  function sendToProject(projectId: string, event: CollabServerEvent, filter?: (conn: ProjectConn) => boolean): void {
    const conns = projectConnections.get(projectId);
    if (!conns) return;
    const payload = JSON.stringify(event);
    for (const conn of conns) {
      if (filter && !filter(conn)) continue;
      try { if (conn.ws.readyState === WebSocket.OPEN) conn.ws.send(payload); } catch { /* ignore */ }
    }
  }

  function broadcastPresence(projectId: string): void {
    sendToProject(projectId, { type: 'presence', online: onlineFor(projectId) });
  }

  function broadcastProjectUpdated(project: CollabProjectRecord): void {
    const conns = projectConnections.get(project.id);
    if (!conns || !conns.size) return;
    for (const conn of conns) {
      const role = store.roleOf(project, conn.userId);
      if (!role) continue;
      try {
        if (conn.ws.readyState === WebSocket.OPEN) {
          conn.ws.send(JSON.stringify({ type: 'project-updated', project: detailFor(project, role) } satisfies CollabServerEvent));
        }
      } catch { /* ignore */ }
    }
  }

  function broadcastMembersChanged(project: CollabProjectRecord, reason?: string): void {
    sendToProject(project.id, { type: 'members-changed', members: project.members.map((m) => ({ ...m })), ...(reason ? { reason } : {}) });
  }

  function broadcastRoleChanged(projectId: string, userId: string, role: CollabRole | null, reason?: string): void {
    sendToProject(projectId, { type: 'role-changed', userId, role, ...(reason ? { reason } : {}) });
  }

  function filesSnapshot(project: CollabProjectRecord, includeBinaryData = false): CollabVersionFile[] {
    const out: CollabVersionFile[] = [];
    for (const f of activeFiles(project).sort((a, b) => a.path.localeCompare(b.path))) {
      if (f.kind === 'text') {
        out.push({ fileId: f.id, path: f.path, kind: 'text', text: rooms.text(project.id, f.id) });
      } else {
        out.push({ fileId: f.id, path: f.path, kind: 'binary', ...(f.sha256 ? { sha256: f.sha256 } : {}), ...(f.size !== undefined ? { size: f.size } : {}), ...(f.mime ? { mime: f.mime } : {}) });
      }
    }
    return out;
  }

  function createVersionRecord(project: CollabProjectRecord, kind: CollabVersionRecord['kind'], actor: CollabUser, name?: string, note?: string): CollabVersionRecord {
    const record = store.addVersion(project, { kind, ...(name ? { name } : {}), ...(note ? { note } : {}), actor, files: filesSnapshot(project) });
    store.save();
    return record;
  }

  function sendVersionCreated(projectId: string, record: CollabVersionRecord): void {
    sendToProject(projectId, { type: 'version-created', version: versionSummary(record) });
  }

  function commentView(project: CollabProjectRecord, comment: CollabComment): CollabComment {
    if (!comment.anchor || !comment.fileId) return { ...comment, anchorStatus: 'none' };
    const file = project.files.find((f) => f.id === comment.fileId);
    if (!file || file.deletedAt) return { ...comment, anchorStatus: 'orphaned' };
    const text = rooms.text(project.id, comment.fileId);
    const { start, end, quote } = comment.anchor;
    if (start >= 0 && end <= text.length && text.slice(start, end) === quote) {
      return { ...comment, anchorStatus: 'valid', resolvedStart: start, resolvedEnd: end };
    }
    const index = text.indexOf(quote);
    if (index >= 0) {
      return { ...comment, anchorStatus: 'shifted', resolvedStart: index, resolvedEnd: index + quote.length };
    }
    return { ...comment, anchorStatus: 'orphaned' };
  }

  function audit(project: CollabProjectRecord, actor: CollabUser, action: string, target?: string, detail?: string): void {
    store.addAudit(project, actor, action, target, detail);
  }

  /* ----------------------------- invite lookup ---------------------------- */

  function findInvite(token: string): { project: CollabProjectRecord; invite: CollabInvite } | null {
    for (const project of store.data.projects) {
      if (project.deletedAt) continue;
      const invite = project.invites.find((i) => i.token === token);
      if (invite) return { project, invite };
    }
    return null;
  }

  function inviteValidity(project: CollabProjectRecord, invite: CollabInvite): { valid: boolean; reason?: string } {
    if (project.deletedAt) return { valid: false, reason: '项目已删除' };
    if (invite.revokedAt) return { valid: false, reason: '邀请已被撤销' };
    if (new Date(invite.expiresAt).getTime() <= Date.now()) return { valid: false, reason: '邀请已过期' };
    if (invite.usedCount >= invite.maxUses) return { valid: false, reason: '邀请使用次数已用完' };
    return { valid: true };
  }

  /* --------------------------- file creation core -------------------------- */

  function totalProjectBytes(project: CollabProjectRecord): number {
    let total = 0;
    for (const f of activeFiles(project)) {
      if (f.kind === 'text') total += Buffer.byteLength(rooms.text(project.id, f.id), 'utf8');
      else total += f.size || 0;
    }
    return total;
  }

  function createFileCore(
    project: CollabProjectRecord,
    actor: CollabUser,
    input: { path?: unknown; kind?: unknown; content?: unknown; contentBase64?: unknown; mime?: unknown },
  ): CollabFileMeta {
    const pathCheck = validateCollabPath(input.path);
    if (pathCheck.error) throw new HttpError(400, 'invalid-path', pathCheck.error);
    const filePath = pathCheck.path;
    if (store.fileByPath(project, filePath)) throw new HttpError(409, 'path-exists', '同名文件已存在：' + filePath);
    if (activeFiles(project).length >= 300) throw new HttpError(400, 'project-limit', '项目文件数量已达上限（300）。');
    let kind: 'text' | 'binary';
    if (input.kind === 'text' || input.kind === 'binary') kind = input.kind;
    else if (input.contentBase64 !== undefined) kind = 'binary';
    else kind = isCollabTextPath(filePath) ? 'text' : 'binary';
    const ext = collabExt(filePath);
    const now = nowIso();
    if (kind === 'text') {
      if (input.contentBase64 !== undefined && input.content === undefined) throw new HttpError(400, 'invalid-request', '文本文件请使用 content 字段。');
      const content = String(input.content ?? '');
      const bytes = Buffer.byteLength(content, 'utf8');
      if (bytes > COLLAB_LIMITS.textFileMaxBytes) throw new HttpError(413, 'file-too-large', '文本文件超过 2 MB 上限。');
      if (totalProjectBytes(project) + bytes > COLLAB_LIMITS.projectTotalBytes) throw new HttpError(413, 'project-limit', '项目总大小超过 60 MB 上限。');
      const file: CollabFileMeta = {
        id: newId('file', 8), path: filePath, kind, mime: 'text/plain; charset=utf-8', size: bytes, sha256: sha256Hex(content), version: 1,
        createdAt: now, updatedAt: now, createdBy: actor.id, updatedBy: actor.id,
      };
      project.files.push(file);
      rooms.setText(project.id, file.id, content, 'server');
      project.updatedAt = now;
      return file;
    }
    if (!ext || !['.png', '.jpg', '.jpeg', '.gif', '.webp', '.pdf', '.svg', '.eps', '.zip', '.csv', '.dat', '.bin'].includes(ext)) {
      throw new HttpError(400, 'unsupported-file-type', '不支持的二进制文件类型：' + (ext || '(无扩展名)'));
    }
    const buf = decodeBase64Strict(input.contentBase64);
    if (buf.length > COLLAB_LIMITS.binaryFileMaxBytes) throw new HttpError(413, 'file-too-large', '资源文件超过 8 MB 上限。');
    if (totalProjectBytes(project) + buf.length > COLLAB_LIMITS.projectTotalBytes) throw new HttpError(413, 'project-limit', '项目总大小超过 60 MB 上限。');
    const blob = store.writeBlob(buf);
    const file: CollabFileMeta = {
      id: newId('file', 8), path: filePath, kind: 'binary', mime: safeMime(input.mime, MIME_BY_EXT[ext] || 'application/octet-stream'),
      size: blob.size, sha256: blob.sha256, version: 1, createdAt: now, updatedAt: now, createdBy: actor.id, updatedBy: actor.id,
    };
    project.files.push(file);
    project.updatedAt = now;
    return file;
  }

  /* ------------------------------- HTTP routes ------------------------------ */

  async function handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const cors = corsHeaders(req);
    for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    const method = (req.method || 'GET').toUpperCase();
    let url: URL;
    try { url = new URL(req.url || '/', 'http://127.0.0.1'); } catch { sendError(res, 400, 'invalid-request', '请求地址不合法。'); return; }
    const pathname = url.pathname;
    if (method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    if (req.headers.origin && !originAllowed(String(req.headers.origin))) {
      sendError(res, 403, 'origin-forbidden', '不允许的请求来源。');
      return;
    }
    if (!pathname.startsWith('/api/')) { sendError(res, 404, 'not-found', '接口不存在。'); return; }

    try {
      if (pathname === '/api/health' && method === 'GET') {
        sendJson(res, 200, { ok: true, service: 'eastex-collab', version: '0.1.0', time: nowIso(), ...rooms.stats(), projects: store.data.projects.filter((p) => !p.deletedAt).length });
        return;
      }

      const seg = pathname.split('/').filter(Boolean);
      // seg[0] = 'api'

      // ---- invite preview (authenticated but not necessarily a member) ----
      if (seg[1] === 'invites' && seg.length === 3 && method === 'GET') {
        await authenticate(req);
        const found = findInvite(decodeURIComponent(seg[2]));
        if (!found) throw new HttpError(404, 'not-found', '邀请不存在或已失效。');
        const validity = inviteValidity(found.project, found.invite);
        const preview: CollabInvitePreview = {
          token: found.invite.token, projectId: found.project.id, projectName: found.project.name, role: found.invite.role,
          expiresAt: found.invite.expiresAt, maxUses: found.invite.maxUses, usedCount: found.invite.usedCount,
          valid: validity.valid, ...(validity.reason ? { reason: validity.reason } : {}),
        };
        sendJson(res, 200, { invite: preview });
        return;
      }
      if (seg[1] === 'invites' && seg[2] === 'accept' && seg.length === 3 && method === 'POST') {
        const auth = await authenticate(req);
        const body = await readJson(req);
        const token = parseInviteToken(String(body.token ?? '').trim());
        if (!token) throw new HttpError(400, 'invalid-request', '请输入邀请码或邀请链接。');
        const found = findInvite(token);
        if (!found) throw new HttpError(404, 'invite-not-found', '邀请不存在或已失效。');
        const validity = inviteValidity(found.project, found.invite);
        if (!validity.valid) throw new HttpError(410, 'invite-invalid', validity.reason || '邀请已失效。');
        const { project, invite } = found;
        if (store.isMember(project, auth.user.id)) {
          sendJson(res, 200, { project: detailFor(project, store.roleOf(project, auth.user.id) as CollabRole), alreadyMember: true });
          return;
        }
        project.members.push({
          id: auth.user.id, username: auth.user.username, displayName: auth.user.displayName,
          role: invite.role, joinedAt: nowIso(), invitedBy: invite.createdBy,
        });
        invite.usedCount += 1;
        project.updatedAt = nowIso();
        audit(project, auth.user, 'invite.accept', auth.user.username, 'role=' + invite.role);
        store.save();
        broadcastMembersChanged(project, 'invite-accepted');
        broadcastProjectUpdated(project);
        sendJson(res, 200, { project: detailFor(project, invite.role), alreadyMember: false });
        return;
      }

      // ---- everything else requires an authenticated account ----
      const auth = await authenticate(req);
      const { user, token } = auth;

      // ---- project collection ----
      if (seg[1] === 'projects' && seg.length === 2) {
        if (method === 'GET') {
          const projects = store.data.projects.filter((p) => !p.deletedAt && store.isMember(p, user.id))
            .map((p) => summaryFor(p, store.roleOf(p, user.id) as CollabRole))
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
          sendJson(res, 200, { projects });
          return;
        }
        if (method === 'POST') {
          const body = await readJson(req);
          const name = normalizeTextBody(body.name, COLLAB_LIMITS.projectNameMax, '项目名称');
          const description = String(body.description ?? '').trim();
          if (description.length > COLLAB_LIMITS.descriptionMax) throw new HttpError(400, 'invalid-request', '项目说明过长。');
          const owned = store.data.projects.filter((p) => !p.deletedAt && p.ownerId === user.id).length;
          if (owned >= COLLAB_LIMITS.maxProjectsPerUser) throw new HttpError(400, 'project-limit', '你创建的协作项目已达上限（' + COLLAB_LIMITS.maxProjectsPerUser + '）。');
          const template = body.template === 'blank' ? 'blank' : 'paper';
          const seed = buildProjectSeed(template, name);
          const mainPath = String(body.mainFilePath || 'main.tex');
          if (!seed.some((s) => s.path === mainPath)) throw new HttpError(400, 'invalid-request', '主文件不存在于初始模板中。');
          const project = store.newProject({ name, description, owner: user, mainFilePath: mainPath, files: seed });
          for (const s of seed) {
            const f = project.files.find((x) => x.path === s.path);
            if (f) rooms.setText(project.id, f.id, s.content, 'seed');
          }
          audit(project, user, 'project.create', project.name);
          const initial = createVersionRecord(project, 'auto', user, '初始版本');
          store.save();
          sendJson(res, 201, { project: detailFor(project, 'owner'), initialVersion: versionSummary(initial) });
          return;
        }
      }

      // ---- project detail ----
      if (seg[1] === 'projects' && seg.length === 3) {
        const projectId = seg[2];
        if (method === 'GET') {
          const { project, role } = requireProject(projectId, user);
          sendJson(res, 200, { project: detailFor(project, role) });
          return;
        }
        if (method === 'PATCH') {
          const { project } = requireProject(projectId, user, 'owner');
          const body = await readJson(req);
          if (body.name !== undefined) project.name = normalizeTextBody(body.name, COLLAB_LIMITS.projectNameMax, '项目名称');
          if (body.description !== undefined) {
            project.description = String(body.description || '').trim().slice(0, COLLAB_LIMITS.descriptionMax);
          }
          if (body.mainFilePath !== undefined) {
            const pc = validateCollabPath(body.mainFilePath);
            if (pc.error) throw new HttpError(400, 'invalid-path', pc.error);
            const f = store.fileByPath(project, pc.path);
            if (!f || f.kind !== 'text') throw new HttpError(400, 'invalid-request', '主文件必须是项目中的文本文件。');
            project.mainFileId = f.id;
          }
          project.updatedAt = nowIso();
          audit(project, user, 'project.update');
          store.save();
          broadcastProjectUpdated(project);
          sendJson(res, 200, { project: detailFor(project, 'owner') });
          return;
        }
        if (method === 'DELETE') {
          const { project } = requireProject(projectId, user, 'owner');
          project.deletedAt = nowIso();
          project.updatedAt = nowIso();
          audit(project, user, 'project.delete', project.name);
          store.save();
          sendToProject(project.id, { type: 'project-deleted', projectId: project.id, by: user });
          for (const conn of Array.from(projectConnections.get(project.id) ?? [])) {
            try { conn.ws.close(4004, 'project-deleted'); } catch { /* ignore */ }
          }
          projectConnections.delete(project.id);
          rooms.closeProject(project.id);
          sendJson(res, 200, { ok: true });
          return;
        }
      }

      // ---- project members ----
      if (seg[1] === 'projects' && seg[3] === 'members') {
        const projectId = seg[2];
        if (seg.length === 4 && method === 'GET') {
          const { project } = requireProject(projectId, user);
          sendJson(res, 200, { members: project.members });
          return;
        }
        if (seg.length === 4 && method === 'POST') {
          const { project } = requireProject(projectId, user, 'owner');
          const body = await readJson(req);
          const username = String(body.username ?? '').trim();
          if (!username) throw new HttpError(400, 'invalid-request', '请输入要添加的账号用户名。');
          if (!isRole(body.role) || body.role === 'owner') throw new HttpError(400, 'invalid-request', '角色必须是 editor / commenter / viewer。');
          const profile = await account.lookup(token, username);
          if (!profile) throw new HttpError(404, 'account-not-found', '没有找到用户名为 “' + username + '” 的账号。');
          if (store.isMember(project, profile.id)) throw new HttpError(409, 'already-member', '该用户已经是项目成员。');
          project.members.push({ id: profile.id, username: profile.username, displayName: profile.displayName, role: body.role, joinedAt: nowIso(), invitedBy: user.id });
          project.updatedAt = nowIso();
          audit(project, user, 'member.add', profile.username, 'role=' + body.role);
          store.save();
          broadcastMembersChanged(project, 'member-added');
          broadcastProjectUpdated(project);
          sendJson(res, 201, { members: project.members });
          return;
        }
        if (seg.length === 5 && method === 'PATCH') {
          const { project } = requireProject(projectId, user, 'owner');
          const targetId = decodeURIComponent(seg[4]);
          const target = project.members.find((m) => m.id === targetId);
          if (!target) throw new HttpError(404, 'not-found', '成员不存在。');
          if (target.id === project.ownerId) throw new HttpError(400, 'invalid-request', '不能修改项目所有者的角色。');
          const body = await readJson(req);
          if (!isRole(body.role) || body.role === 'owner') throw new HttpError(400, 'invalid-request', '角色必须是 editor / commenter / viewer。');
          const before = target.role;
          target.role = body.role;
          project.updatedAt = nowIso();
          audit(project, user, 'member.role', target.username, before + ' -> ' + body.role);
          store.save();
          broadcastRoleChanged(project.id, target.id, target.role, 'role-updated');
          broadcastMembersChanged(project, 'role-updated');
          broadcastProjectUpdated(project);
          sendJson(res, 200, { members: project.members });
          return;
        }
        if (seg.length === 5 && method === 'DELETE') {
          const { project } = requireProject(projectId, user, 'owner');
          const targetId = decodeURIComponent(seg[4]);
          const target = project.members.find((m) => m.id === targetId);
          if (!target) throw new HttpError(404, 'not-found', '成员不存在。');
          if (target.id === project.ownerId) throw new HttpError(400, 'invalid-request', '不能移除项目所有者。');
          project.members = project.members.filter((m) => m.id !== targetId);
          project.updatedAt = nowIso();
          audit(project, user, 'member.remove', target.username);
          store.save();
          for (const conn of Array.from(projectConnections.get(project.id) ?? [])) {
            if (conn.userId === targetId) {
              try { conn.ws.send(JSON.stringify({ type: 'removed', projectId: project.id, reason: '你已被移出该项目。' } satisfies CollabServerEvent)); } catch { /* ignore */ }
              try { conn.ws.close(4003, 'member-removed'); } catch { /* ignore */ }
            }
          }
          rooms.closeUser(project.id, targetId, 4003, 'member-removed');
          broadcastMembersChanged(project, 'member-removed');
          broadcastPresence(project.id);
          broadcastProjectUpdated(project);
          sendJson(res, 200, { ok: true });
          return;
        }
      }

      // ---- project invites ----
      if (seg[1] === 'projects' && seg[3] === 'invites') {
        const projectId = seg[2];
        if (seg.length === 4 && method === 'GET') {
          const { project } = requireProject(projectId, user, 'owner');
          const invites = project.invites.map((i) => ({ ...i, link: collabInviteLink(i.token, publicBaseUrl), valid: inviteValidity(project, i).valid }));
          sendJson(res, 200, { invites });
          return;
        }
        if (seg.length === 4 && method === 'POST') {
          const { project } = requireProject(projectId, user, 'owner');
          const body = await readJson(req);
          if (!isRole(body.role) || body.role === 'owner') throw new HttpError(400, 'invalid-request', '邀请角色必须是 editor / commenter / viewer。');
          const hours = body.expiresInHours === undefined ? 72 : Number(body.expiresInHours);
          if (!Number.isFinite(hours) || hours < 1 || hours > COLLAB_LIMITS.inviteExpiryHoursMax) throw new HttpError(400, 'invalid-request', '有效期必须在 1–720 小时之间。');
          const maxUses = body.maxUses === undefined ? 1 : Number(body.maxUses);
          if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > COLLAB_LIMITS.inviteMaxUsesMax) throw new HttpError(400, 'invalid-request', '使用次数必须在 1–100 之间。');
          const invite: CollabInvite = {
            id: newId('inv', 6), token: crypto.randomBytes(18).toString('base64url'), role: body.role,
            createdAt: nowIso(), createdBy: user.id, expiresAt: new Date(Date.now() + hours * 3600 * 1000).toISOString(),
            maxUses, usedCount: 0, ...(body.note ? { note: String(body.note).slice(0, 200) } : {}),
          };
          project.invites.push(invite);
          project.updatedAt = nowIso();
          audit(project, user, 'invite.create', invite.id, 'role=' + invite.role + ', maxUses=' + maxUses);
          store.save();
          sendJson(res, 201, { invite, link: collabInviteLink(invite.token, publicBaseUrl) });
          return;
        }
        if (seg.length === 5 && method === 'DELETE') {
          const { project } = requireProject(projectId, user, 'owner');
          const invite = project.invites.find((i) => i.id === seg[4]);
          if (!invite) throw new HttpError(404, 'not-found', '邀请不存在。');
          invite.revokedAt = nowIso();
          audit(project, user, 'invite.revoke', invite.id);
          store.save();
          sendJson(res, 200, { ok: true, invite });
          return;
        }
      }

      // ---- project files ----
      if (seg[1] === 'projects' && seg[3] === 'files') {
        const projectId = seg[2];
        if (seg.length === 4 && method === 'GET') {
          const { project } = requireProject(projectId, user);
          sendJson(res, 200, { files: filesForClient(project) });
          return;
        }
        if (seg.length === 4 && method === 'POST') {
          const { project, role } = requireProject(projectId, user, 'editor');
          const body = await readJson(req);
          const file = createFileCore(project, user, body);
          audit(project, user, 'file.create', file.path, file.kind);
          store.save();
          sendToProject(project.id, { type: 'file-created', file: fileWithSize(project, file) });
          sendJson(res, 201, { file: fileWithSize(project, file) });
          return;
        }
        if (seg.length === 5) {
          const fileId = seg[4];
          if (method === 'GET') {
            const { project } = requireProject(projectId, user);
            const file = store.activeFile(project, fileId);
            if (!file) throw new HttpError(404, 'not-found', '文件不存在或已删除。');
            const out: Record<string, unknown> = { file: fileWithSize(project, file) };
            if (file.kind === 'text') out.text = rooms.text(project.id, file.id);
            sendJson(res, 200, out);
            return;
          }
          if (method === 'PATCH') {
            const { project } = requireProject(projectId, user, 'editor');
            const file = store.activeFile(project, fileId);
            if (!file) throw new HttpError(404, 'not-found', '文件不存在或已删除。');
            const body = await readJson(req);
            if (body.path !== undefined) {
              const pc = validateCollabPath(body.path);
              if (pc.error) throw new HttpError(400, 'invalid-path', pc.error);
              const existing = store.fileByPath(project, pc.path);
              if (existing && existing.id !== file.id) throw new HttpError(409, 'path-exists', '目标路径已有同名文件。');
              const from = file.path;
              file.path = pc.path;
              file.version += 1;
              file.updatedAt = nowIso();
              file.updatedBy = user.id;
              audit(project, user, 'file.rename', from + ' -> ' + pc.path);
            }
            project.updatedAt = nowIso();
            store.save();
            sendToProject(project.id, { type: 'file-updated', file: fileWithSize(project, file) });
            sendJson(res, 200, { file: fileWithSize(project, file) });
            return;
          }
          if (method === 'DELETE') {
            const { project } = requireProject(projectId, user, 'editor');
            const file = store.activeFile(project, fileId);
            if (!file) throw new HttpError(404, 'not-found', '文件不存在或已删除。');
            const now = nowIso();
            file.deletedAt = now;
            file.version += 1;
            file.updatedAt = now;
            file.updatedBy = user.id;
            if (project.mainFileId === file.id) {
              project.mainFileId = activeFiles(project).find((f) => f.kind === 'text' && f.path.toLowerCase().endsWith('.tex'))?.id ?? null;
            }
            project.updatedAt = now;
            audit(project, user, 'file.delete', file.path);
            store.save();
            rooms.closeFile(project.id, file.id, 4004, 'file-deleted');
            sendToProject(project.id, { type: 'file-deleted', fileId: file.id, path: file.path, by: user });
            broadcastProjectUpdated(project);
            sendJson(res, 200, { ok: true });
            return;
          }
        }
        if (seg.length === 6 && seg[5] === 'restore' && method === 'POST') {
          const { project } = requireProject(projectId, user, 'editor');
          const file = project.files.find((f) => f.id === seg[4]);
          if (!file || !file.deletedAt) throw new HttpError(404, 'not-found', '没有可恢复的已删除文件。');
          const collision = store.fileByPath(project, file.path);
          if (collision) throw new HttpError(409, 'path-exists', '原路径已有同名文件，无法恢复。');
          file.deletedAt = null;
          file.version += 1;
          file.updatedAt = nowIso();
          file.updatedBy = user.id;
          project.updatedAt = nowIso();
          audit(project, user, 'file.restore', file.path);
          store.save();
          sendToProject(project.id, { type: 'file-restored', file: fileWithSize(project, file) });
          sendJson(res, 200, { file: fileWithSize(project, file) });
          return;
        }
        if (seg.length === 6 && seg[5] === 'download' && method === 'GET') {
          const { project } = requireProject(projectId, user);
          const file = store.activeFile(project, seg[4]);
          if (!file) throw new HttpError(404, 'not-found', '文件不存在或已删除。');
          if (file.kind === 'text') {
            const text = rooms.text(project.id, file.id);
            const buf = Buffer.from(text, 'utf8');
            res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': String(buf.length), 'Content-Disposition': 'attachment; filename="' + encodeURIComponent(file.path.split('/').pop() || 'file.txt') + '"', 'Cache-Control': 'no-store' });
            res.end(buf);
            return;
          }
          const blob = file.sha256 ? store.readBlob(file.sha256) : null;
          if (!blob) throw new HttpError(404, 'blob-missing', '文件内容不存在。');
          res.writeHead(200, { 'Content-Type': file.mime || 'application/octet-stream', 'Content-Length': String(blob.length), 'Content-Disposition': 'attachment; filename="' + encodeURIComponent(file.path.split('/').pop() || 'file.bin') + '"', 'Cache-Control': 'no-store' });
          res.end(blob);
          return;
        }
        if (seg.length === 6 && seg[5] === 'patch' && method === 'POST') {
          const { project, role } = requireProject(projectId, user, 'editor');
          const file = store.activeFile(project, seg[4]);
          if (!file || file.kind !== 'text') throw new HttpError(404, 'not-found', '文本文件不存在。');
          const body = await readJson(req);
          const baseHash = String(body.baseTextHash ?? '');
          const start = Number(body.start);
          const end = Number(body.end);
          const expectedText = String(body.expectedText ?? '');
          const newText = String(body.newText ?? '');
          if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) throw new HttpError(400, 'invalid-request', '补丁范围不合法。');
          if (Buffer.byteLength(newText, 'utf8') > COLLAB_LIMITS.textFileMaxBytes) throw new HttpError(413, 'file-too-large', '补丁过大。');
          const current = rooms.text(project.id, file.id);
          const currentHash = sha256Hex(current);
          if (!baseHash || baseHash !== currentHash) {
            throw new HttpError(409, 'conflict', '文件内容已变化，请基于最新版本重新生成修改。', { currentHash, currentDocVersion: project.docVersion, currentText: current });
          }
          if (end > current.length || current.slice(start, end) !== expectedText) {
            throw new HttpError(409, 'conflict', '目标区域已被其他作者修改，请重新解析后生成候选。', { currentHash, currentDocVersion: project.docVersion, currentText: current });
          }
          rooms.patchText(project.id, file.id, start, end, newText, 'server');
          const after = rooms.text(project.id, file.id);
          file.sha256 = sha256Hex(after);
          file.size = Buffer.byteLength(after, 'utf8');
          file.version += 1;
          file.updatedAt = nowIso();
          file.updatedBy = user.id;
          project.updatedAt = nowIso();
          audit(project, user, 'patch.apply', file.path, String(body.reason ?? '').slice(0, 120));
          store.save();
          sendToProject(project.id, { type: 'file-updated', file: fileWithSize(project, file) });
          sendJson(res, 200, { ok: true, docVersion: project.docVersion, hash: sha256Hex(after), file: fileWithSize(project, file) });
          return;
        }
      }

      // ---- bulk import (local project migration) ----
      if (seg[1] === 'projects' && seg[3] === 'import' && seg.length === 4 && method === 'POST') {
        const { project } = requireProject(projectId(seg), user, 'editor');
        const body = await readJson(req);
        const incoming = Array.isArray(body.files) ? body.files : [];
        if (incoming.length > 200) throw new HttpError(400, 'invalid-request', '一次最多导入 200 个文件。');
        const created: CollabFileMeta[] = [];
        const skipped: Array<{ path: string; reason: string }> = [];
        for (const item of incoming) {
          if (!item || typeof item !== 'object') { skipped.push({ path: '', reason: '格式错误' }); continue; }
          const raw = item as Record<string, unknown>;
          const p = typeof raw.path === 'string' ? raw.path : '';
          if (store.fileByPath(project, p)) { skipped.push({ path: p, reason: '路径已存在' }); continue; }
          try {
            const file = createFileCore(project, user, raw);
            created.push(fileWithSize(project, file));
          } catch (error) {
            skipped.push({ path: p, reason: error instanceof Error ? error.message : '导入失败' });
          }
        }
        audit(project, user, 'project.import', undefined, 'created=' + created.length + ', skipped=' + skipped.length);
        store.save();
        for (const f of created) sendToProject(project.id, { type: 'file-created', file: f });
        broadcastProjectUpdated(project);
        sendJson(res, 200, { created, skipped });
        return;
      }

      // ---- project comments ----
      if (seg[1] === 'projects' && seg[3] === 'comments') {
        const projectId = seg[2];
        if (seg.length === 4 && method === 'GET') {
          const { project } = requireProject(projectId, user);
          const filter = url.searchParams.get('filter') || 'all';
          let comments = project.comments.map((c) => commentView(project, c));
          if (filter === 'open') comments = comments.filter((c) => !c.resolved);
          if (filter === 'resolved') comments = comments.filter((c) => c.resolved);
          const fileFilter = url.searchParams.get('fileId');
          if (fileFilter) comments = comments.filter((c) => c.fileId === fileFilter);
          comments.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          sendJson(res, 200, { comments });
          return;
        }
        if (seg.length === 4 && method === 'POST') {
          const { project } = requireProject(projectId, user, 'commenter');
          const body = await readJson(req);
          const text = normalizeTextBody(body.body, COLLAB_LIMITS.commentBodyMax, '评论内容');
          const fileId = body.fileId ? String(body.fileId) : null;
          let anchor: CollabCommentAnchor | null = null;
          let file: CollabFileMeta | undefined;
          if (fileId) {
            file = store.activeFile(project, fileId);
            if (!file || file.kind !== 'text') throw new HttpError(404, 'not-found', '评论关联的文件不存在。');
            if (body.anchor !== undefined && body.anchor !== null) {
              const raw = body.anchor as Record<string, unknown>;
              const start = Number(raw.start), end = Number(raw.end);
              const quote = String(raw.quote ?? '');
              if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) throw new HttpError(400, 'invalid-request', '评论选区不合法。');
              if (quote.length > COLLAB_LIMITS.commentQuoteMax) throw new HttpError(400, 'invalid-request', '选区引用过长。');
              const docText = rooms.text(project.id, file.id);
              if (end > docText.length || docText.slice(start, end) !== quote) {
                throw new HttpError(409, 'anchor-mismatch', '选中的源码已经变化，请重新选择后评论。');
              }
              anchor = { start, end, quote };
            }
          }
          const comment: CollabComment = {
            id: newId('cmt', 8), projectId: project.id, fileId, filePath: file ? file.path : null, anchor,
            body: text, author: { id: user.id, username: user.username, displayName: user.displayName },
            createdAt: nowIso(), updatedAt: nowIso(), resolved: false, resolvedBy: null, resolvedAt: null, replies: [],
          };
          project.comments.push(comment);
          project.updatedAt = nowIso();
          audit(project, user, 'comment.add', file ? file.path : project.name);
          store.save();
          const view = commentView(project, comment);
          sendToProject(project.id, { type: 'comment-added', comment: view });
          sendJson(res, 201, { comment: view });
          return;
        }
        if (seg.length === 6 && seg[5] === 'replies' && method === 'POST') {
          const { project } = requireProject(projectId, user, 'commenter');
          const comment = project.comments.find((c) => c.id === seg[4]);
          if (!comment) throw new HttpError(404, 'not-found', '评论不存在。');
          const body = await readJson(req);
          const text = normalizeTextBody(body.body, COLLAB_LIMITS.commentBodyMax, '回复内容');
          comment.replies.push({ id: newId('rep', 6), body: text, author: { id: user.id, username: user.username, displayName: user.displayName }, createdAt: nowIso() });
          comment.updatedAt = nowIso();
          project.updatedAt = nowIso();
          store.save();
          const view = commentView(project, comment);
          sendToProject(project.id, { type: 'comment-updated', comment: view });
          sendJson(res, 201, { comment: view });
          return;
        }
        if (seg.length === 6 && seg[5] === 'resolve' && method === 'POST') {
          const { project } = requireProject(projectId, user, 'commenter');
          const comment = project.comments.find((c) => c.id === seg[4]);
          if (!comment) throw new HttpError(404, 'not-found', '评论不存在。');
          const body = await readJson(req);
          const resolved = body.resolved !== false;
          comment.resolved = resolved;
          comment.resolvedBy = resolved ? { id: user.id, username: user.username, displayName: user.displayName } : null;
          comment.resolvedAt = resolved ? nowIso() : null;
          comment.updatedAt = nowIso();
          project.updatedAt = nowIso();
          audit(project, user, resolved ? 'comment.resolve' : 'comment.reopen', comment.id);
          store.save();
          const view = commentView(project, comment);
          sendToProject(project.id, { type: 'comment-updated', comment: view });
          sendJson(res, 200, { comment: view });
          return;
        }
      }

      // ---- project versions ----
      if (seg[1] === 'projects' && seg[3] === 'versions') {
        const projectId = seg[2];
        if (seg.length === 4 && method === 'GET') {
          const { project } = requireProject(projectId, user);
          const versions = [...project.versions].sort((a, b) => b.seq - a.seq).map(versionSummary);
          sendJson(res, 200, { versions });
          return;
        }
        if (seg.length === 4 && method === 'POST') {
          const { project } = requireProject(projectId, user, 'editor');
          const body = await readJson(req);
          const name = normalizeTextBody(body.name, 80, '版本名称');
          const note = body.note !== undefined ? String(body.note).trim().slice(0, 400) : undefined;
          const record = createVersionRecord(project, 'manual', user, name, note);
          audit(project, user, 'version.create', record.name || record.id);
          store.save();
          sendVersionCreated(project.id, record);
          sendJson(res, 201, { version: versionSummary(record) });
          return;
        }
        if (seg.length === 5 && method === 'GET') {
          const { project } = requireProject(projectId, user);
          const rec = project.versions.find((v) => v.id === seg[4]);
          if (!rec) throw new HttpError(404, 'not-found', '版本不存在。');
          sendJson(res, 200, { version: rec });
          return;
        }
        if (seg.length === 7 && seg[4] === 'compare') {
          const { project } = requireProject(projectId, user);
          const from = project.versions.find((v) => v.id === decodeURIComponent(seg[5]));
          const to = project.versions.find((v) => v.id === decodeURIComponent(seg[6]));
          if (!from || !to) throw new HttpError(404, 'not-found', '版本不存在。');
          const files = compareVersions(from, to);
          sendJson(res, 200, { from: versionSummary(from), to: versionSummary(to), files });
          return;
        }
        if (seg.length === 6 && seg[5] === 'restore' && method === 'POST') {
          const { project } = requireProject(projectId, user, 'editor');
          const target = project.versions.find((v) => v.id === seg[4]);
          if (!target) throw new HttpError(404, 'not-found', '版本不存在。');
          const pre = createVersionRecord(project, 'pre-restore', user, '恢复前自动保存');
          applyVersionFiles(project, target.files, user);
          project.updatedAt = nowIso();
          audit(project, user, 'version.restore', target.name || ('#' + target.seq), 'pre=' + pre.id);
          store.save();
          sendVersionCreated(project.id, pre);
          sendToProject(project.id, { type: 'version-restored', versionId: target.id, preRestoreVersionId: pre.id, by: user });
          broadcastProjectUpdated(project);
          sendJson(res, 200, { ok: true, restoredVersionId: target.id, preRestoreVersionId: pre.id, project: detailFor(project, store.roleOf(project, user.id) as CollabRole) });
          return;
        }
      }

      // ---- project compiles ----
      if (seg[1] === 'projects' && seg[3] === 'compiles') {
        const projectId = seg[2];
        if (seg.length === 4 && method === 'GET') {
          const { project } = requireProject(projectId, user);
          const jobs = [...project.compileJobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((j) => decorateJob(project, j));
          sendJson(res, 200, { jobs });
          return;
        }
        if (seg.length === 4 && method === 'POST') {
          const { project } = requireProject(projectId, user, 'editor');
          const body = await readJson(req);
          const engine = String(body.engine || 'pdflatex').slice(0, 40);
          if (!['pdflatex', 'xelatex', 'lualatex'].includes(engine)) throw new HttpError(400, 'invalid-request', '不支持的编译引擎。');
          const running = project.compileJobs.find((j) => j.status === 'running' && Date.now() - new Date(j.startedAt).getTime() <= compileTimeoutMs);
          if (running) throw new HttpError(409, 'compile-in-progress', '已有共享编译任务在进行中，请等待完成或取消。', { job: decorateJob(project, running) });
          for (const j of project.compileJobs) {
            if (j.status === 'running') { j.status = 'timeout'; j.finishedAt = nowIso(); }
          }
          let mainFile = '';
          if (body.mainFile) {
            const pc = validateCollabPath(body.mainFile);
            if (pc.error) throw new HttpError(400, 'invalid-path', pc.error);
            const f = store.fileByPath(project, pc.path);
            if (!f || f.kind !== 'text') throw new HttpError(400, 'invalid-request', '主文件不存在。');
            mainFile = f.path;
          } else {
            mainFile = project.mainFileId ? project.files.find((f) => f.id === project.mainFileId)?.path || '' : '';
          }
          if (!mainFile) throw new HttpError(400, 'invalid-request', '项目未设置主文件。');
          const version = createVersionRecord(project, 'compile', user, '编译快照 · ' + new Date().toLocaleString('zh-CN', { hour12: false }));
          const job: CollabCompileJob = {
            id: newId('cmp', 8), projectId: project.id, snapshotVersionId: version.id, snapshotSeq: version.seq,
            baseDocVersion: project.docVersion, initiator: { id: user.id, username: user.username, displayName: user.displayName },
            engine, mainFile, status: 'running', createdAt: nowIso(), startedAt: nowIso(), finishedAt: null, durationMs: null, exitCode: null,
            log: '', error: '', pdfSha256: null, pdfSize: null, stale: false,
          };
          project.compileJobs.push(job);
          audit(project, user, 'compile.start', job.id, engine + ' snapshot=' + version.seq);
          store.save();
          sendVersionCreated(project.id, version);
          sendToProject(project.id, { type: 'compile-updated', job: decorateJob(project, job) });
          const snapshot = buildCompileSnapshot(project, job, version);
          sendJson(res, 201, { job: decorateJob(project, job), snapshot });
          return;
        }
        if (seg.length === 5 && method === 'GET') {
          const { project } = requireProject(projectId, user);
          const job = project.compileJobs.find((j) => j.id === seg[4]);
          if (!job) throw new HttpError(404, 'not-found', '编译任务不存在。');
          sendJson(res, 200, { job: decorateJob(project, job) });
          return;
        }
        if (seg.length === 6 && seg[5] === 'cancel' && method === 'POST') {
          const { project } = requireProject(projectId, user, 'editor');
          const job = project.compileJobs.find((j) => j.id === seg[4]);
          if (!job) throw new HttpError(404, 'not-found', '编译任务不存在。');
          if (job.status !== 'running') throw new HttpError(409, 'compile-not-running', '编译任务已结束，无法取消。');
          job.status = 'cancelled';
          job.finishedAt = nowIso();
          job.error = '已取消';
          project.updatedAt = nowIso();
          audit(project, user, 'compile.cancel', job.id);
          store.save();
          sendToProject(project.id, { type: 'compile-updated', job: decorateJob(project, job) });
          sendJson(res, 200, { job: decorateJob(project, job) });
          return;
        }
        if (seg.length === 6 && seg[5] === 'result' && method === 'PUT') {
          const { project } = requireProject(projectId, user, 'editor');
          const job = project.compileJobs.find((j) => j.id === seg[4]);
          if (!job) throw new HttpError(404, 'not-found', '编译任务不存在。');
          if (job.status !== 'running') throw new HttpError(409, 'compile-not-running', '编译任务已结束或已取消，结果未被接受。', { job: decorateJob(project, job) });
          if (job.initiator.id !== user.id && store.roleOf(project, user.id) !== 'owner') throw new HttpError(403, 'forbidden', '只有发起者或项目所有者可以提交本次编译结果。');
          const body = (await readJson(req)) as Partial<CollabCompileResultInput>;
          const success = body.success === true;
          let pdfSha: string | null = null;
          let pdfSize: number | null = null;
          if (success) {
            const pdf = decodeBase64Strict(body.pdfBase64);
            if (pdf.length < 5 || pdf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new HttpError(400, 'invalid-pdf', '上传的结果不是有效 PDF。');
            if (pdf.length > COLLAB_LIMITS.compilePdfMaxBytes) throw new HttpError(413, 'file-too-large', 'PDF 超过 30 MB 上限。');
            const blob = store.writeBlob(pdf);
            pdfSha = blob.sha256;
            pdfSize = blob.size;
          }
          const logText = String(body.log ?? '');
          if (Buffer.byteLength(logText, 'utf8') > COLLAB_LIMITS.compileLogMaxBytes) throw new HttpError(413, 'file-too-large', '编译日志超过 512 KB 上限。');
          job.status = success ? 'success' : 'error';
          job.log = logText;
          job.pdfSha256 = pdfSha;
          job.pdfSize = pdfSize;
          job.durationMs = typeof body.durationMs === 'number' && Number.isFinite(body.durationMs) ? Math.max(0, Math.round(body.durationMs)) : null;
          job.exitCode = typeof body.exitCode === 'number' ? body.exitCode : null;
          job.error = success ? '' : String(body.error || '编译失败').slice(0, 2000);
          if (body.engine) job.engine = String(body.engine).slice(0, 40);
          job.finishedAt = nowIso();
          project.updatedAt = nowIso();
          audit(project, user, 'compile.finish', job.id, job.status);
          store.save();
          sendToProject(project.id, { type: 'compile-updated', job: decorateJob(project, job) });
          sendJson(res, 200, { job: decorateJob(project, job) });
          return;
        }
        if (seg.length === 6 && seg[5] === 'pdf' && method === 'GET') {
          const { project } = requireProject(projectId, user);
          const job = project.compileJobs.find((j) => j.id === seg[4]);
          if (!job) throw new HttpError(404, 'not-found', '编译任务不存在。');
          if (!job.pdfSha256) throw new HttpError(404, 'pdf-missing', '该编译任务没有可用的 PDF。');
          const blob = store.readBlob(job.pdfSha256);
          if (!blob) throw new HttpError(404, 'pdf-missing', 'PDF 文件不存在。');
          res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': String(blob.length), 'Content-Disposition': 'inline; filename="eastex-' + job.id + '.pdf"', 'Cache-Control': 'no-store' });
          res.end(blob);
          return;
        }
      }

      // ---- project export (complete LaTeX ZIP) ----
      if (seg[1] === 'projects' && seg[3] === 'export' && seg.length === 4 && method === 'GET') {
        const { project } = requireProject(projectId(seg), user);
        const zipInput: Record<string, Uint8Array> = {};
        for (const f of activeFiles(project)) {
          if (f.kind === 'text') zipInput[f.path] = strToU8(rooms.text(project.id, f.id));
          else {
            const blob = f.sha256 ? store.readBlob(f.sha256) : null;
            if (blob) zipInput[f.path] = new Uint8Array(blob);
          }
        }
        const zipped = zipSync(zipInput, { level: 6 });
        const buf = Buffer.from(zipped);
        audit(project, user, 'project.export');
        store.save();
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(buf.length), 'Content-Disposition': 'attachment; filename="' + encodeURIComponent(project.name.replace(/[^\w\u4e00-\u9fa5 -]/g, '_')) + '.zip"', 'Cache-Control': 'no-store' });
        res.end(buf);
        return;
      }

      // ---- activity ----
      if (seg[1] === 'projects' && seg[3] === 'activity' && seg.length === 4 && method === 'GET') {
        const { project } = requireProject(projectId(seg), user);
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 60)));
        sendJson(res, 200, { activity: project.audit.slice(0, limit) });
        return;
      }

      throw new HttpError(404, 'not-found', '接口不存在。');
    } catch (error) {
      if (error instanceof HttpError) {
        sendError(res, error.status, error.code, error.message, error.details);
      } else {
        log('[collab] internal error ' + method + ' ' + pathname + ': ' + (error instanceof Error ? error.stack || error.message : String(error)));
        sendError(res, 500, 'internal-error', '协作服务暂时不可用，请稍后重试。');
      }
    }
  }

  // Small convenience used by a couple of route guards above.
  function projectId(seg: string[]): string {
    return seg[2];
  }

  function compareVersions(from: CollabVersionRecord, to: CollabVersionRecord): CollabDiffFile[] {
    const all = new Set<string>([...from.files.map((f) => f.path), ...to.files.map((f) => f.path)]);
    const out: CollabDiffFile[] = [];
    for (const p of Array.from(all).sort()) {
      const a = from.files.find((f) => f.path === p);
      const b = to.files.find((f) => f.path === p);
      if (!a && b) { out.push({ path: p, status: 'added', oldText: '', newText: b.kind === 'text' ? b.text || '' : undefined }); continue; }
      if (a && !b) { out.push({ path: p, status: 'removed', oldText: a.kind === 'text' ? a.text || '' : undefined, newText: '' }); continue; }
      if (!a || !b) continue;
      if (a.kind !== b.kind) { out.push({ path: p, status: 'changed', oldText: a.text || '', newText: b.text || '' }); continue; }
      if (a.kind === 'text') {
        if ((a.text || '') !== (b.text || '')) out.push({ path: p, status: 'changed', oldText: a.text || '', newText: b.text || '' });
      } else if (a.sha256 !== b.sha256) {
        out.push({ path: p, status: 'binary-changed' });
      }
    }
    return out;
  }

  function applyVersionFiles(project: CollabProjectRecord, snapshot: CollabVersionFile[], actor: CollabUser): void {
    const now = nowIso();
    const snapIds = new Set(snapshot.map((f) => f.fileId));
    for (const snap of snapshot) {
      let file = project.files.find((f) => f.id === snap.fileId);
      if (!file) file = project.files.find((f) => f.path === snap.path && !f.deletedAt);
      if (!file) {
        file = {
          id: snap.fileId, path: snap.path, kind: snap.kind, mime: snap.mime || (snap.kind === 'text' ? 'text/plain; charset=utf-8' : 'application/octet-stream'),
          size: snap.size || 0, ...(snap.sha256 ? { sha256: snap.sha256 } : {}), version: 1, createdAt: now, updatedAt: now, createdBy: actor.id, updatedBy: actor.id,
        };
        project.files.push(file);
      }
      file.path = snap.path;
      file.kind = snap.kind;
      file.deletedAt = null;
      file.version += 1;
      file.updatedAt = now;
      file.updatedBy = actor.id;
      if (snap.kind === 'text') {
        rooms.setText(project.id, file.id, snap.text || '', 'server');
        file.mime = 'text/plain; charset=utf-8';
      } else {
        file.mime = snap.mime || 'application/octet-stream';
        file.size = snap.size || 0;
        file.sha256 = snap.sha256 || '';
      }
    }
    for (const f of project.files) {
      if (!f.deletedAt && !snapIds.has(f.id) && !snapshot.some((s) => s.path === f.path)) {
        f.deletedAt = now;
        f.updatedAt = now;
        f.updatedBy = actor.id;
        rooms.closeFile(project.id, f.id, 4004, 'version-restore');
      }
    }
    const mainStill = project.mainFileId ? activeFiles(project).some((f) => f.id === project.mainFileId) : false;
    if (!mainStill) project.mainFileId = activeFiles(project).find((f) => f.kind === 'text' && f.path.endsWith('.tex'))?.id ?? null;
    project.docVersion += 1;
  }

  function buildCompileSnapshot(project: CollabProjectRecord, job: CollabCompileJob, version: CollabVersionRecord): CollabCompileSnapshot {
    const files = version.files.map((f) => {
      if (f.kind === 'text') return { path: f.path, kind: 'text' as const, text: f.text || '' };
      const blob = f.sha256 ? store.readBlob(f.sha256) : null;
      return { path: f.path, kind: 'binary' as const, ...(f.mime ? { mime: f.mime } : {}), ...(blob ? { contentBase64: blob.toString('base64') } : {}) };
    });
    return { jobId: job.id, snapshotVersionId: version.id, snapshotSeq: version.seq, baseDocVersion: job.baseDocVersion, mainFile: job.mainFile, engine: job.engine, files };
  }

  /* ------------------------------- HTTP server ----------------------------- */

  const server = http.createServer((req, res) => { void handleHttp(req, res); });
  server.headersTimeout = 20000;
  server.requestTimeout = 120000;
  server.keepAliveTimeout = 5000;

  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });

  function rejectUpgrade(socket: import('node:stream').Duplex, status: number, message: string): void {
    try {
      socket.write('HTTP/1.1 ' + status + ' ' + message + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
    } catch { /* ignore */ }
  }

  function attachProjectSocket(ws: WebSocket, projectId: string, auth: AuthContext, connectionId: string): void {
    const project = store.findActiveProject(projectId);
    if (!project || !store.isMember(project, auth.user.id)) { try { ws.close(4403, 'forbidden'); } catch { /* ignore */ } return; }
    const conn: ProjectConn = { ws, connectionId, userId: auth.user.id, user: auth.user, token: auth.token, connectedAt: nowIso(), activeFileId: null, activeFilePath: null };
    let set = projectConnections.get(projectId);
    if (!set) { set = new Set(); projectConnections.set(projectId, set); }
    set.add(conn);
    try { ws.send(JSON.stringify({ type: 'hello', projectId, online: onlineFor(projectId), you: { connectionId } } satisfies CollabServerEvent)); } catch { /* ignore */ }
    broadcastPresence(projectId);
    ws.on('message', (data) => {
      try {
        const text = typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.from(data as ArrayBuffer).toString('utf8');
        if (text.length > 8192) return;
        const msg = JSON.parse(text) as { type?: string; activeFileId?: string | null; activeFilePath?: string | null };
        if (msg && msg.type === 'presence') {
          conn.activeFileId = msg.activeFileId ? String(msg.activeFileId).slice(0, 80) : null;
          conn.activeFilePath = msg.activeFilePath ? String(msg.activeFilePath).slice(0, 300) : null;
          broadcastPresence(projectId);
        }
      } catch { /* ignore malformed client messages */ }
    });
    ws.on('close', () => {
      const conns = projectConnections.get(projectId);
      if (conns) { conns.delete(conn); if (!conns.size) projectConnections.delete(projectId); }
      broadcastPresence(projectId);
    });
    ws.on('error', () => { try { ws.terminate(); } catch { /* ignore */ } });
  }

  server.on('upgrade', async (req, socket, head) => {
    try {
      if (!originAllowed(req.headers.origin)) { rejectUpgrade(socket, 403, 'Forbidden'); return; }
      let url: URL;
      try { url = new URL(req.url || '/', 'http://127.0.0.1'); } catch { rejectUpgrade(socket, 400, 'Bad Request'); return; }
      let token = url.searchParams.get('token') || '';
      if (!token) {
        const header = String(req.headers.authorization || '');
        const m = /^Bearer\s+(.+)$/i.exec(header.trim());
        if (m) token = m[1];
      }
      const user = token ? await account.me(token) : null;
      if (!user) { rejectUpgrade(socket, 401, 'Unauthorized'); return; }
      const auth: AuthContext = { user, token };

      const projectMatch = /^\/ws\/project\/([A-Za-z0-9_]+)$/.exec(url.pathname);
      if (projectMatch) {
        const projectId = projectMatch[1];
        const project = store.findActiveProject(projectId);
        if (!project || !store.isMember(project, user.id)) { rejectUpgrade(socket, 403, 'Forbidden'); return; }
        wss.handleUpgrade(req, socket, head, (ws) => {
          attachProjectSocket(ws, projectId, auth, newId('conn', 5));
        });
        return;
      }
      const yjsMatch = /^\/ws\/yjs\/([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)$/.exec(url.pathname);
      if (yjsMatch) {
        const projectId = yjsMatch[1], fileId = yjsMatch[2];
        const project = store.findActiveProject(projectId);
        if (!project || !store.isMember(project, user.id) || !store.activeFile(project, fileId)) { rejectUpgrade(socket, 403, 'Forbidden'); return; }
        wss.handleUpgrade(req, socket, head, (ws) => {
          rooms.connect(ws, projectId, fileId, user);
        });
        return;
      }
      rejectUpgrade(socket, 404, 'Not Found');
    } catch (error) {
      log('[collab] upgrade error: ' + (error instanceof Error ? error.message : String(error)));
      rejectUpgrade(socket, 500, 'Internal Server Error');
    }
  });

  /* --------------------------- periodic maintenance ------------------------- */

  const timers: NodeJS.Timeout[] = [];
  if (autoVersionIntervalMs > 0) {
    const autoTimer = setInterval(() => {
      try {
        for (const pid of Array.from(dirtyForAuto)) {
          const project = store.findActiveProject(pid);
          dirtyForAuto.delete(pid);
          if (!project) continue;
          const latest = project.versions[project.versions.length - 1];
          const files = filesSnapshot(project);
          const hash = sha256Hex(JSON.stringify(files.map((f) => ({ path: f.path, kind: f.kind, text: f.text, sha256: f.sha256 }))));
          if (latest && latest.hash === hash) continue;
          if (!files.length) continue;
          const rec = createVersionRecord(project, 'auto', { id: 'system', username: 'system', displayName: 'EasyTex 自动保存' } as CollabUser, '自动快照');
          sendVersionCreated(project.id, rec);
        }
      } catch (error) {
        log('[collab] auto-version tick error: ' + (error instanceof Error ? error.message : String(error)));
      }
    }, autoVersionIntervalMs);
    autoTimer.unref?.();
    timers.push(autoTimer);
  }

  if (sessionRecheckMs > 0) {
    const recheckTimer = setInterval(() => {
      void (async () => {
        try {
          for (const [projectId, conns] of Array.from(projectConnections.entries())) {
            for (const conn of Array.from(conns)) {
              const user = await account.me(conn.token);
              const project = store.findActiveProject(projectId);
              if (!user || !project || !store.isMember(project, user.id)) {
                try { conn.ws.close(4401, 'session-expired'); } catch { /* ignore */ }
                conns.delete(conn);
              }
            }
            if (!conns.size) projectConnections.delete(projectId);
          }
          for (const project of store.data.projects) {
            if (project.deletedAt) continue;
            for (const job of project.compileJobs) {
              if (job.status === 'running' && Date.now() - new Date(job.startedAt).getTime() > compileTimeoutMs) {
                job.status = 'timeout';
                job.finishedAt = nowIso();
                job.error = '编译超时（' + Math.round(compileTimeoutMs / 1000) + ' 秒）';
                store.scheduleSave(100);
                sendToProject(project.id, { type: 'compile-updated', job: decorateJob(project, job) });
              }
            }
          }
        } catch (error) {
          log('[collab] session recheck error: ' + (error instanceof Error ? error.message : String(error)));
        }
      })();
    }, sessionRecheckMs);
    recheckTimer.unref?.();
    timers.push(recheckTimer);
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, host, () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : (options.port ?? 0);
  const baseUrl = 'http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + port;
  log('[collab] listening on ' + baseUrl + ' (data: ' + dataDir + ', account: ' + options.accountBaseUrl + ')');

  return {
    server,
    wss,
    port,
    baseUrl,
    dataDir,
    store,
    rooms,
    stats: () => {
      const y = rooms.stats();
      return { rooms: y.rooms, yjsConnections: y.connections, projectConnections: Array.from(projectConnections.values()).reduce((n, s2) => n + s2.size, 0), projects: store.data.projects.filter((p) => !p.deletedAt).length };
    },
    close: async () => {
      for (const timer of timers) clearInterval(timer);
      for (const conns of projectConnections.values()) for (const c of conns) { try { c.ws.close(1001, 'server-closing'); c.ws.terminate(); } catch { /* ignore */ } }
      projectConnections.clear();
      rooms.close();
      store.flush();
      for (const client of wss.clients) { try { client.terminate(); } catch { /* ignore */ } }
      await new Promise<void>((resolve) => { wss.close(() => resolve()); server.close(() => resolve()); server.closeAllConnections?.(); });
    },
  };
}
