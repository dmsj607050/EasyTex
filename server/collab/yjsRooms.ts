/**
 * Yjs document rooms for collab text files.
 *
 * Implements the standard y-websocket wire protocol (sync + awareness) on top of
 * plain ws sockets so the stock y-websocket WebsocketProvider + y-monaco can
 * be used in the renderer. One Y.Doc exists per text file; the server room is
 * the single authority and persists Yjs updates to disk.
 *
 * Permission checks happen for EVERY sync message: viewers/commenters may read
 * and exchange awareness (presence/cursors) but their document updates are
 * rejected. Membership is looked up dynamically, so a removed/demoted member
 * loses write access immediately (and is disconnected on removal by the server).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { WebSocket } from 'ws';
import * as Y from 'yjs';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import { canEdit, type CollabRole, type CollabUser } from '../../shared/collabContracts';

export const MESSAGE_SYNC = 0;
export const MESSAGE_AWARENESS = 1;
export const MESSAGE_QUERY_AWARENESS = 3;
const SYNC_UPDATE = 2;

export interface YjsRoomsOptions {
  ydocsDir: string;
  getRole: (projectId: string, userId: string) => CollabRole | null;
  isFileActive: (projectId: string, fileId: string) => boolean;
  onDocUpdate: (projectId: string, fileId: string) => void;
  log?: (line: string) => void;
  saveDebounceMs?: number;
  maxMessageBytes?: number;
}

interface ConnMeta {
  ws: WebSocket;
  userId: string;
  user: CollabUser;
  clientIds: Set<number>;
}

interface Room {
  key: string;
  projectId: string;
  fileId: string;
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  conns: Map<WebSocket, ConnMeta>;
  saveTimer: NodeJS.Timeout | null;
  dirty: boolean;
  createdAt: number;
  lastWriteAt: number;
}

function sleepSync(ms: number): void {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* ignore */ }
}

function send(ws: WebSocket, payload: Uint8Array): void {
  try {
    if (ws.readyState === ws.OPEN) ws.send(payload);
  } catch {
    /* socket closing */
  }
}

function closeSocket(ws: WebSocket, code: number, reason: string): void {
  try {
    ws.close(code, reason.slice(0, 120));
  } catch {
    try { ws.terminate(); } catch { /* ignore */ }
  }
}

export class YjsRooms {
  private readonly ydocsDir: string;
  private readonly getRole: YjsRoomsOptions['getRole'];
  private readonly isFileActive: YjsRoomsOptions['isFileActive'];
  private readonly onDocUpdate: YjsRoomsOptions['onDocUpdate'];
  private readonly log: (line: string) => void;
  private readonly saveDebounceMs: number;
  private readonly maxMessageBytes: number;
  private readonly rooms = new Map<string, Room>();
  private closed = false;

  constructor(options: YjsRoomsOptions) {
    this.ydocsDir = options.ydocsDir;
    this.getRole = options.getRole;
    this.isFileActive = options.isFileActive;
    this.onDocUpdate = options.onDocUpdate;
    this.log = options.log ?? (() => undefined);
    this.saveDebounceMs = options.saveDebounceMs ?? 400;
    this.maxMessageBytes = options.maxMessageBytes ?? 4 * 1024 * 1024;
    fs.mkdirSync(this.ydocsDir, { recursive: true });
  }

  private roomKey(projectId: string, fileId: string): string {
    return projectId + '/' + fileId;
  }

  private filePath(projectId: string, fileId: string): string {
    return path.join(this.ydocsDir, projectId, fileId + '.yjs');
  }

  private ensureRoom(projectId: string, fileId: string): Room {
    const key = this.roomKey(projectId, fileId);
    let room = this.rooms.get(key);
    if (room) return room;
    const doc = new Y.Doc();
    const file = this.filePath(projectId, fileId);
    try {
      if (fs.existsSync(file)) {
        const update = new Uint8Array(fs.readFileSync(file));
        if (update.length) Y.applyUpdate(doc, update, 'load');
      }
    } catch (error) {
      this.log('[yjs] failed to load ' + key + ': ' + (error instanceof Error ? error.message : String(error)));
    }
    const awareness = new awarenessProtocol.Awareness(doc);
    room = {
      key,
      projectId,
      fileId,
      doc,
      awareness,
      conns: new Map(),
      saveTimer: null,
      dirty: false,
      createdAt: Date.now(),
      lastWriteAt: 0,
    };
    this.rooms.set(key, room);
    const currentRoom = room;

    doc.on('update', (update: Uint8Array, origin: unknown) => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      const payload = encoding.toUint8Array(encoder);
      for (const ws of currentRoom.conns.keys()) {
        if (ws !== origin) send(ws, payload);
      }
      this.onDocUpdate(projectId, fileId);
      this.scheduleSave(currentRoom);
    });

    awareness.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      const originConn = origin instanceof Object ? currentRoom.conns.get(origin as WebSocket) : undefined;
      if (originConn) {
        for (const id of added) originConn.clientIds.add(id);
        for (const id of updated) originConn.clientIds.add(id);
        for (const id of removed) originConn.clientIds.delete(id);
      }
      const changed = [...added, ...updated, ...removed];
      if (!changed.length) return;
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(currentRoom.awareness, changed));
      const payload = encoding.toUint8Array(encoder);
      for (const ws of currentRoom.conns.keys()) {
        if (ws !== origin) send(ws, payload);
      }
    });
    return room;
  }

  /** Attach an already-authenticated websocket to a text file room. */
  connect(ws: WebSocket, projectId: string, fileId: string, user: CollabUser): void {
    const role = this.getRole(projectId, user.id);
    if (!role || !this.isFileActive(projectId, fileId)) {
      closeSocket(ws, 4403, 'forbidden');
      return;
    }
    const room = this.ensureRoom(projectId, fileId);
    const meta: ConnMeta = { ws, userId: user.id, user, clientIds: new Set() };
    room.conns.set(ws, meta);

    ws.on('message', (data: Buffer | ArrayBuffer | Buffer[]) => this.onMessage(room, ws, data));
    ws.on('close', () => this.onClose(room, ws));
    ws.on('error', () => {
      try { ws.terminate(); } catch { /* ignore */ }
    });

    const syncEncoder = encoding.createEncoder();
    encoding.writeVarUint(syncEncoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(syncEncoder, room.doc);
    send(ws, encoding.toUint8Array(syncEncoder));

    const states = room.awareness.getStates();
    if (states.size > 0) {
      const awarenessEncoder = encoding.createEncoder();
      encoding.writeVarUint(awarenessEncoder, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(awarenessEncoder, awarenessProtocol.encodeAwarenessUpdate(room.awareness, Array.from(states.keys())));
      send(ws, encoding.toUint8Array(awarenessEncoder));
    }
  }

  private onMessage(room: Room, ws: WebSocket, data: Buffer | ArrayBuffer | Buffer[]): void {
    if (this.closed) return;
    let message: Uint8Array;
    if (data instanceof ArrayBuffer) message = new Uint8Array(data);
    else if (Array.isArray(data)) message = new Uint8Array(Buffer.concat(data));
    else message = new Uint8Array(data);
    if (message.length > this.maxMessageBytes) {
      this.log('[yjs] oversized message, closing socket');
      closeSocket(ws, 4409, 'message-too-large');
      return;
    }
    const meta = room.conns.get(ws);
    if (!meta) return;
    const role = this.getRole(room.projectId, meta.userId);
    if (!role || !this.isFileActive(room.projectId, room.fileId)) {
      closeSocket(ws, 4403, 'forbidden');
      return;
    }
    try {
      const decoder = decoding.createDecoder(message);
      const messageType = decoding.readVarUint(decoder);
      if (messageType === MESSAGE_SYNC) {
        const peek = decoding.clone(decoder);
        const syncSubtype = decoding.readVarUint(peek);
        if (syncSubtype === SYNC_UPDATE && !canEdit(role)) return;
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_SYNC);
        syncProtocol.readSyncMessage(decoder, encoder, room.doc, ws);
        if (encoding.length(encoder) > 1) send(ws, encoding.toUint8Array(encoder));
      } else if (messageType === MESSAGE_AWARENESS) {
        awarenessProtocol.applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(decoder), ws);
      } else if (messageType === MESSAGE_QUERY_AWARENESS) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
        encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(room.awareness, Array.from(room.awareness.getStates().keys())));
        send(ws, encoding.toUint8Array(encoder));
      }
    } catch (error) {
      this.log('[yjs] message error in ' + room.key + ': ' + (error instanceof Error ? error.message : String(error)));
    }
  }

  private onClose(room: Room, ws: WebSocket): void {
    const meta = room.conns.get(ws);
    if (!meta) return;
    room.conns.delete(ws);
    try {
      if (meta.clientIds.size) awarenessProtocol.removeAwarenessStates(room.awareness, Array.from(meta.clientIds), null);
    } catch { /* ignore */ }
    if (room.conns.size === 0) this.scheduleSave(room);
  }

  private scheduleSave(room: Room): void {
    room.dirty = true;
    if (room.saveTimer) return;
    room.saveTimer = setTimeout(() => {
      room.saveTimer = null;
      this.saveRoom(room);
    }, this.saveDebounceMs);
    room.saveTimer.unref?.();
  }

  private saveRoom(room: Room): void {
    if (!room.dirty) return;
    try {
      const dir = path.dirname(this.filePath(room.projectId, room.fileId));
      fs.mkdirSync(dir, { recursive: true });
      const update = Y.encodeStateAsUpdate(room.doc);
      const tmp = this.filePath(room.projectId, room.fileId) + '.' + process.pid + '.' + Math.random().toString(36).slice(2) + '.tmp';
      fs.writeFileSync(tmp, Buffer.from(update));
      let renamed = false;
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        try { fs.renameSync(tmp, this.filePath(room.projectId, room.fileId)); renamed = true; break; } catch (error) { lastError = error; sleepSync(25 * (attempt + 1)); }
      }
      if (!renamed) throw lastError instanceof Error ? lastError : new Error('yjs rename failed');
      room.dirty = false;
      room.lastWriteAt = Date.now();
    } catch (error) {
      this.log('[yjs] failed to save ' + room.key + ': ' + (error instanceof Error ? error.message : String(error)));
    }
  }

  flush(): void {
    for (const room of this.rooms.values()) {
      if (room.saveTimer) {
        clearTimeout(room.saveTimer);
        room.saveTimer = null;
      }
      this.saveRoom(room);
    }
  }

  /** Read current text (materialized from the authoritative Y.Doc). */
  text(projectId: string, fileId: string): string {
    return this.ensureRoom(projectId, fileId).doc.getText('content').toString();
  }

  /** Replace a file's full text in a Yjs transaction (server-origin, broadcast). */
  setText(projectId: string, fileId: string, text: string, origin: unknown = 'server'): void {
    const room = this.ensureRoom(projectId, fileId);
    const ytext = room.doc.getText('content');
    const current = ytext.toString();
    if (current === text) return;
    room.doc.transact(() => {
      if (ytext.length > 0) ytext.delete(0, ytext.length);
      if (text.length > 0) ytext.insert(0, text);
    }, origin);
    this.scheduleSave(room);
  }

  /** Version-guarded range patch used by visual/AI proposal apply endpoints. */
  patchText(projectId: string, fileId: string, start: number, end: number, replacement: string, origin: unknown = 'server'): void {
    const room = this.ensureRoom(projectId, fileId);
    const ytext = room.doc.getText('content');
    const boundedStart = Math.max(0, Math.min(start, ytext.length));
    const boundedEnd = Math.max(boundedStart, Math.min(end, ytext.length));
    room.doc.transact(() => {
      if (boundedEnd > boundedStart) ytext.delete(boundedStart, boundedEnd - boundedStart);
      if (replacement.length > 0) ytext.insert(boundedStart, replacement);
    }, origin);
    this.scheduleSave(room);
  }

  hasRoom(projectId: string, fileId: string): boolean {
    return this.rooms.has(this.roomKey(projectId, fileId));
  }

  closeFile(projectId: string, fileId: string, code = 4004, reason = 'file-deleted'): void {
    const room = this.rooms.get(this.roomKey(projectId, fileId));
    if (!room) return;
    for (const ws of Array.from(room.conns.keys())) closeSocket(ws, code, reason);
    this.saveRoom(room);
  }

  closeProject(projectId: string, code = 4004, reason = 'project-deleted'): void {
    for (const [key, room] of this.rooms) {
      if (room.projectId !== projectId) continue;
      for (const ws of Array.from(room.conns.keys())) { closeSocket(ws, code, reason); try { ws.terminate(); } catch { /* ignore */ } }
      this.saveRoom(room);
      this.rooms.delete(key);
    }
  }

  closeUser(projectId: string, userId: string, code = 4003, reason = 'member-removed'): void {
    for (const room of this.rooms.values()) {
      if (room.projectId !== projectId) continue;
      for (const [ws, meta] of room.conns) {
        if (meta.userId === userId) closeSocket(ws, code, reason);
      }
    }
  }

  unloadProject(projectId: string): void {
    for (const [key, room] of this.rooms) {
      if (room.projectId !== projectId) continue;
      this.saveRoom(room);
      this.rooms.delete(key);
    }
  }

  stats(): { rooms: number; connections: number } {
    let connections = 0;
    for (const room of this.rooms.values()) connections += room.conns.size;
    return { rooms: this.rooms.size, connections };
  }

  close(): void {
    this.closed = true;
    for (const room of this.rooms.values()) {
      if (room.saveTimer) clearTimeout(room.saveTimer);
      room.saveTimer = null;
      for (const ws of Array.from(room.conns.keys())) { closeSocket(ws, 1001, 'server-closing'); try { ws.terminate(); } catch { /* ignore */ } }
      this.saveRoom(room);
    }
    this.rooms.clear();
  }
}
