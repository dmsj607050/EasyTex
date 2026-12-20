/**
 * Collab service durable store (embedded JSON document store + content-addressed
 * blobs + Yjs doc files). Chosen for the low-volume lab deployment: no external
 * database infrastructure is available on the current single server, and the
 * account service already uses an atomic JSON store. All mutations are
 * serialized by the single Node event loop and flushed atomically (tmp+rename).
 *
 * Migration: db.json has a version field; future SQLite/Postgres migration can
 * import this shape. Backups are plain files (db.json + blobs/ + ydocs/).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  COLLAB_LIMITS,
  type CollabComment,
  type CollabCompileJob,
  type CollabFileMeta,
  type CollabInvite,
  type CollabMember,
  type CollabRole,
  type CollabUser,
  type CollabVersionFile,
  type CollabVersionSummary,
} from '../../shared/collabContracts';

export interface CollabVersionRecord extends CollabVersionSummary {
  files: CollabVersionFile[];
}

export interface CollabAuditEntry {
  id: string;
  at: string;
  actor: CollabUser;
  action: string;
  target?: string;
  detail?: string;
}

export interface CollabProjectRecord {
  id: string;
  name: string;
  description: string;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
  mainFileId: string | null;
  docVersion: number;
  members: CollabMember[];
  files: CollabFileMeta[];
  invites: CollabInvite[];
  comments: CollabComment[];
  versions: CollabVersionRecord[];
  nextVersionSeq: number;
  compileJobs: CollabCompileJob[];
  audit: CollabAuditEntry[];
  deletedAt?: string | null;
}

export interface CollabStoreData {
  version: 1;
  projects: CollabProjectRecord[];
}

function sleepSync(ms: number): void {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* ignore */ }
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(prefix: string, bytes = 8): string {
  return prefix + '_' + crypto.randomBytes(bytes).toString('hex');
}

export function sha256Hex(data: string | Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function buildProjectSeed(template: 'paper' | 'blank' = 'paper', projectName = 'Untitled'): Array<{ path: string; content: string }> {
  if (template === 'blank') {
    return [{ path: 'main.tex', content: '\\documentclass[11pt]{article}\n\\begin{document}\nHello, EasyTex!\n\\end{document}\n' }];
  }
  const main = [
    '\\documentclass[11pt]{article}',
    '\\usepackage[margin=1in]{geometry}',
    '\\usepackage{amsmath,amssymb}',
    '\\usepackage{graphicx}',
    '\\usepackage{booktabs}',
    '',
    '\\title{' + projectName.replace(/[{}%#&_$\\^~]/g, ' ') + '}',
    '\\author{EasyTex Collaborative Authors}',
    '\\date{}',
    '',
    '\\begin{document}',
    '\\maketitle',
    '',
    '\\begin{abstract}',
    'This manuscript is being written collaboratively in EasyTex. Every paragraph is a shared, versioned source document.',
    '\\end{abstract}',
    '',
    '\\input{sections/intro}',
    '',
    '\\bibliographystyle{plain}',
    '\\bibliography{refs}',
    '\\end{document}',
    '',
  ].join('\n');
  const intro = [
    '% Shared introduction — edits by multiple authors converge via Yjs.',
    '\\section{Introduction}',
    'Collaborative research writing requires a single source of truth: the shared LaTeX files.',
    'Each sentence can be traced to a saved project version and to the compile snapshot that produced the PDF.\\cite{eastex-collab}',
    '',
    '\\subsection{Contributions}',
    '\\begin{itemize}',
    '  \\item Real-time, multi-file editing with author presence and cursors.',
    '  \\item Versioned snapshots, review comments and shared compile results.',
    '\\end{itemize}',
    '',
  ].join('\n');
  const bib = [
    '@misc{eastex-collab,',
    '  title = {EasyTex Collaborative Writing: A Versioned LaTeX Workspace},',
    '  author = {EasyTex Team},',
    '  year = {2026},',
    '  note = {Project documentation and collaborative editing design}',
    '}',
    '',
  ].join('\n');
  return [
    { path: 'main.tex', content: main },
    { path: 'sections/intro.tex', content: intro },
    { path: 'refs.bib', content: bib },
  ];
}

export class CollabStore {
  readonly dataDir: string;
  readonly dbFile: string;
  readonly blobsDir: string;
  readonly ydocsDir: string;
  data: CollabStoreData;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.dbFile = path.join(this.dataDir, 'db.json');
    this.blobsDir = path.join(this.dataDir, 'blobs');
    this.ydocsDir = path.join(this.dataDir, 'ydocs');
    fs.mkdirSync(this.blobsDir, { recursive: true });
    fs.mkdirSync(this.ydocsDir, { recursive: true });
    this.data = this.load();
  }

  private load(): CollabStoreData {
    if (!fs.existsSync(this.dbFile)) return { version: 1, projects: [] };
    const parsed = JSON.parse(fs.readFileSync(this.dbFile, 'utf8')) as CollabStoreData;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.projects)) {
      throw new Error('Unsupported collab store format: ' + this.dbFile);
    }
    for (const p of parsed.projects) {
      p.files ||= [];
      p.members ||= [];
      p.invites ||= [];
      p.comments ||= [];
      p.versions ||= [];
      p.compileJobs ||= [];
      p.audit ||= [];
      p.nextVersionSeq ||= p.versions.length + 1;
      p.docVersion ||= 0;
    }
    return parsed;
  }

  save(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = this.dbFile + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
    const payload = JSON.stringify(this.data, null, 2);
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeFileSync(fd, payload, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    // Windows: antivirus/indexer can briefly lock the target; retry the atomic rename.
    let renamed = false;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try { fs.renameSync(tmp, this.dbFile); renamed = true; break; } catch (error) { lastError = error; sleepSync(25 * (attempt + 1)); }
    }
    if (!renamed) {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      throw lastError instanceof Error ? lastError : new Error('Failed to replace db.json');
    }
    try { fs.chmodSync(this.dbFile, 0o600); } catch { /* best effort */ }
  }

  scheduleSave(ms = 300): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try { this.save(); } catch { /* logged by caller on next save */ }
    }, ms);
    this.saveTimer.unref?.();
  }

  flush(): void {
    this.save();
  }

  stamp(): string {
    return nowIso();
  }

  findProject(projectId: string): CollabProjectRecord | undefined {
    return this.data.projects.find((p) => p.id === projectId);
  }

  /** Active (non-deleted) project. */
  findActiveProject(projectId: string): CollabProjectRecord | undefined {
    const p = this.findProject(projectId);
    return p && !p.deletedAt ? p : undefined;
  }

  roleOf(project: CollabProjectRecord, userId: string): CollabRole | null {
    const member = project.members.find((m) => m.id === userId);
    return member ? member.role : null;
  }

  isMember(project: CollabProjectRecord, userId: string): boolean {
    return project.members.some((m) => m.id === userId);
  }

  activeFile(project: CollabProjectRecord, fileId: string): CollabFileMeta | undefined {
    const f = project.files.find((x) => x.id === fileId);
    return f && !f.deletedAt ? f : undefined;
  }

  fileByPath(project: CollabProjectRecord, filePath: string): CollabFileMeta | undefined {
    return project.files.find((f) => !f.deletedAt && f.path === filePath);
  }

  addAudit(project: CollabProjectRecord, actor: CollabUser, action: string, target?: string, detail?: string): void {
    project.audit.unshift({
      id: newId('aud', 5),
      at: nowIso(),
      actor: { id: actor.id, username: actor.username, displayName: actor.displayName },
      action,
      ...(target ? { target } : {}),
      ...(detail ? { detail: detail.slice(0, 500) } : {}),
    });
    if (project.audit.length > 300) project.audit.length = 300;
  }

  writeBlob(data: Uint8Array): { sha256: string; size: number; path: string } {
    const sha256 = sha256Hex(data);
    const file = path.join(this.blobsDir, sha256);
    if (!fs.existsSync(file)) {
      const tmp = file + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, file);
    }
    return { sha256, size: data.byteLength, path: file };
  }

  readBlob(sha256: string): Buffer | null {
    if (!/^[a-f0-9]{64}$/.test(sha256)) return null;
    const file = path.join(this.blobsDir, sha256);
    try {
      return fs.readFileSync(file);
    } catch {
      return null;
    }
  }

  newProject(input: {
    name: string;
    description: string;
    owner: CollabUser;
    mainFilePath: string;
    files: Array<{ path: string; content: string }>;
  }): CollabProjectRecord {
    const now = isoNow();
    const project: CollabProjectRecord = {
      id: newId('proj', 8),
      name: input.name,
      description: input.description,
      ownerId: input.owner.id,
      createdAt: now,
      updatedAt: now,
      mainFileId: null,
      docVersion: 0,
      members: [{ id: input.owner.id, username: input.owner.username, displayName: input.owner.displayName, role: 'owner', joinedAt: now }],
      files: [],
      invites: [],
      comments: [],
      versions: [],
      nextVersionSeq: 1,
      compileJobs: [],
      audit: [],
    };
    for (const f of input.files) {
      const bytes = Buffer.byteLength(f.content, 'utf8');
      const meta: CollabFileMeta = {
        id: newId('file', 8),
        path: f.path,
        kind: 'text',
        mime: 'text/plain; charset=utf-8',
        size: bytes,
        sha256: sha256Hex(f.content),
        version: 1,
        createdAt: now,
        updatedAt: now,
        createdBy: input.owner.id,
        updatedBy: input.owner.id,
      };
      project.files.push(meta);
      if (f.path === input.mainFilePath) project.mainFileId = meta.id;
    }
    if (!project.mainFileId) project.mainFileId = project.files.find((f) => f.path.endsWith('.tex'))?.id ?? project.files[0]?.id ?? null;
    this.data.projects.push(project);
    return project;
  }

  /** Add a version snapshot (prunes old auto/compile snapshots beyond limit). */
  addVersion(
    project: CollabProjectRecord,
    input: { kind: CollabVersionRecord['kind']; name?: string; note?: string; actor: CollabUser; files: CollabVersionFile[] },
  ): CollabVersionRecord {
    const seq = project.nextVersionSeq++;
    const totalBytes = input.files.reduce((sum, f) => sum + (f.kind === 'text' ? Buffer.byteLength(f.text || '', 'utf8') : (f.size || 0)), 0);
    const hash = sha256Hex(JSON.stringify(input.files.map((f) => ({ path: f.path, kind: f.kind, text: f.text, sha256: f.sha256 }))));
    const record: CollabVersionRecord = {
      id: newId('ver', 8),
      seq,
      ...(input.name ? { name: input.name } : {}),
      ...(input.note ? { note: input.note } : {}),
      kind: input.kind,
      createdBy: { id: input.actor.id, username: input.actor.username, displayName: input.actor.displayName },
      createdAt: nowIso(),
      fileCount: input.files.length,
      totalBytes,
      hash,
      files: input.files,
    };
    project.versions.push(record);
    this.pruneVersions(project);
    project.updatedAt = nowIso();
    return record;
  }

  private pruneVersions(project: CollabProjectRecord): void {
    const max = COLLAB_LIMITS.versionsPerProject;
    while (project.versions.length > max) {
      const idx = project.versions.findIndex((v) => v.kind === 'auto' || v.kind === 'compile');
      if (idx < 0) break;
      project.versions.splice(idx, 1);
    }
    // keep the list sorted by sequence for display (oldest first)
    project.versions.sort((a, b) => a.seq - b.seq);
  }
}

function isoNow(): string {
  return new Date().toISOString();
}

export function versionSummary(v: CollabVersionRecord): CollabVersionSummary {
  const { files: _files, ...summary } = v;
  return summary;
}
