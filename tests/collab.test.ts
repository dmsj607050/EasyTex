import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as Y from 'yjs';
import WebSocket from 'ws';
import { WebsocketProvider } from 'y-websocket';
import { unzipSync, strFromU8 } from 'fflate';
import { startAccountServer } from '../server/account/remoteServer';
import { startCollabServer } from '../server/collab/server';
import { startTestService, closeTestService, TEST_ORIGIN, type TestService } from './helpers/localService';

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanup.length) {
    const fn = cleanup.pop();
    if (!fn) continue;
    try { await fn(); } catch { /* best effort */ }
  }
});

const PASSWORD = 'Anchor2026safe';

interface TestEnv {
  accountBase: string;
  collabBase: string;
  collabWs: string;
  root: string;
  tokens: Record<string, string>;
  ids: Record<string, string>;
  collab: Awaited<ReturnType<typeof startCollabServer>>;
}

let userCounter = 0;

async function call(base: string, pathname: string, init: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { Accept: 'application/json', ...(init.headers ?? {}) };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (init.token) headers.Authorization = 'Bearer ' + init.token;
  const res = await fetch(base + pathname, { method: init.method ?? 'GET', headers, body: init.body !== undefined ? JSON.stringify(init.body) : undefined });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json, text, headers: res.headers };
}

async function createEnv(options: Partial<Parameters<typeof startCollabServer>[0]> = {}): Promise<TestEnv> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eastex-collab-test-'));
  cleanup.push(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }));
  const account = await startAccountServer({ dataFile: path.join(root, 'accounts.json'), port: 0, emailVerificationRequired: false });
  cleanup.push(() => account.close());
  const collab = await startCollabServer({ dataDir: path.join(root, 'collab'), accountBaseUrl: account.baseUrl, port: 0, autoVersionIntervalMs: 0, sessionRecheckMs: 0, compileTimeoutMs: 60_000, ...options });
  cleanup.push(() => collab.close());
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  return { accountBase: account.baseUrl, collabBase: collab.baseUrl, collabWs: collab.baseUrl.replace('http', 'ws'), root, tokens, ids, collab };
}

async function addUser(env: TestEnv, username: string): Promise<{ token: string; id: string; username: string }> {
  const res = await call(env.accountBase, '/api/account/register', { method: 'POST', body: { username, password: PASSWORD, displayName: username.toUpperCase() } });
  if (res.status !== 201) throw new Error('register failed: ' + res.text);
  env.tokens[username] = res.json.token;
  env.ids[username] = res.json.profile.id;
  return { token: res.json.token, id: res.json.profile.id, username };
}

async function createProject(env: TestEnv, token: string, name = 'Collab Paper'): Promise<any> {
  const res = await call(env.collabBase, '/api/projects', { method: 'POST', token, body: { name, template: 'paper' } });
  expect(res.status, res.text).toBe(201);
  return res.json.project;
}

interface YConn { doc: Y.Doc; provider: WebsocketProvider }
function yconnect(env: TestEnv, token: string, projectId: string, fileId: string): YConn {
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(env.collabWs + '/ws/yjs', projectId + '.' + fileId, doc, {
    params: { token }, WebSocketPolyfill: WebSocket as any, disableBc: true,
  });
  cleanup.push(() => { try { provider.destroy(); doc.destroy(); } catch { /* ignore */ } });
  return { doc, provider };
}
async function waitSync(conn: YConn, timeoutMs = 8000): Promise<void> {
  if (conn.provider.synced) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('yjs sync timeout')), timeoutMs);
    const onSync = (isSynced: boolean) => { if (isSynced) { clearTimeout(timer); conn.provider.off('sync', onSync); resolve(); } };
    conn.provider.on('sync', onSync);
  });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean, timeoutMs = 5000, label = 'condition'): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return;
    await sleep(50);
  }
  throw new Error('timeout waiting for ' + label);
}

interface ProjectWs { ws: WebSocket; events: any[]; closed: boolean; closeCode?: number }
function projectSocket(env: TestEnv, token: string, projectId: string): Promise<ProjectWs> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(env.collabWs + '/ws/project/' + projectId + '?token=' + encodeURIComponent(token));
    const state: ProjectWs = { ws, events: [], closed: false };
    ws.on('message', (data) => { try { state.events.push(JSON.parse(data.toString())); } catch { /* ignore */ } });
    ws.on('close', (code) => { state.closed = true; state.closeCode = code; });
    ws.on('error', (e) => reject(e));
    ws.on('open', () => resolve(state));
    cleanup.push(() => { try { ws.terminate(); } catch { /* ignore */ } });
  });
}

describe('V0.6 collab backend: membership, roles, invites, files', () => {
  it('creates projects, enforces membership and roles, supports username/invite member flows', async () => {
    const env = await createEnv();
    const alice = await addUser(env, 'alice');
    const bob = await addUser(env, 'bob');
    const carol = await addUser(env, 'carol');
    const dave = await addUser(env, 'dave');
    const project = await createProject(env, alice.token, 'Alice Paper');
    expect(project.role).toBe('owner');
    expect(project.files.map((f: any) => f.path).sort()).toEqual(['main.tex', 'refs.bib', 'sections/intro.tex']);
    expect(project.versions ?? project.versionCount).toBeTruthy();

    expect((await call(env.collabBase, '/api/projects/' + project.id, { token: bob.token })).status).toBe(404);
    expect((await call(env.collabBase, '/api/projects', { token: bob.token })).json.projects).toHaveLength(0);
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/files/' + project.files[0].id + '/download', { token: bob.token })).status).toBe(404);

    const addBob = await call(env.collabBase, '/api/projects/' + project.id + '/members', { method: 'POST', token: alice.token, body: { username: 'bob', role: 'editor' } });
    expect(addBob.status, addBob.text).toBe(201);
    expect((await call(env.collabBase, '/api/projects/' + project.id, { token: bob.token })).status).toBe(200);
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/members', { method: 'POST', token: bob.token, body: { username: 'carol', role: 'viewer' } })).status).toBe(403);

    // Invite link: preview + accept + maxUses exhausted + revoke.
    const inviteRes = await call(env.collabBase, '/api/projects/' + project.id + '/invites', { method: 'POST', token: alice.token, body: { role: 'viewer', expiresInHours: 2, maxUses: 1 } });
    expect(inviteRes.status, inviteRes.text).toBe(201);
    expect(inviteRes.json.link).toContain('/invite/');
    const token = inviteRes.json.invite.token;
    expect((await call(env.collabBase, '/api/invites/' + token)).status).toBe(401);
    const preview = await call(env.collabBase, '/api/invites/' + token, { token: carol.token });
    expect(preview.status).toBe(200);
    expect(preview.json.invite).toMatchObject({ projectName: 'Alice Paper', role: 'viewer', valid: true });
    const accept = await call(env.collabBase, '/api/invites/accept', { method: 'POST', token: carol.token, body: { token: inviteRes.json.link } });
    expect(accept.status, accept.text).toBe(200);
    expect(accept.json.project.role).toBe('viewer');
    expect((await call(env.collabBase, '/api/invites/accept', { method: 'POST', token: dave.token, body: { token } })).status).toBe(410);

    // Viewer cannot write / comment; editor can write; commenter can comment only.
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/files', { method: 'POST', token: carol.token, body: { path: 'viewer.tex', content: 'x' } })).status).toBe(403);
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/comments', { method: 'POST', token: carol.token, body: { body: 'viewer comment' } })).status).toBe(403);
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/files', { method: 'POST', token: bob.token, body: { path: 'bob.tex', content: 'bob' } })).status).toBe(201);
    // Promote carol to commenter; she can comment but not edit.
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/members/' + carol.id, { method: 'PATCH', token: alice.token, body: { role: 'commenter' } })).status).toBe(200);
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/comments', { method: 'POST', token: carol.token, body: { body: 'commenter comment' } })).status).toBe(201);
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/files', { method: 'POST', token: carol.token, body: { path: 'nope.tex', content: 'x' } })).status).toBe(403);
    // Downgrade bob to viewer: writes now rejected; removal ends access.
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/members/' + bob.id, { method: 'PATCH', token: alice.token, body: { role: 'viewer' } })).status).toBe(200);
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/files', { method: 'POST', token: bob.token, body: { path: 'nope2.tex', content: 'x' } })).status).toBe(403);
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/members/' + bob.id, { method: 'DELETE', token: alice.token })).status).toBe(200);
    expect((await call(env.collabBase, '/api/projects/' + project.id, { token: bob.token })).status).toBe(404);
    expect((await call(env.collabBase, '/api/projects/' + project.id, { method: 'DELETE', token: bob.token })).status).toBe(404);

    // Project owner cannot be removed; only owner can delete project.
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/members/' + alice.id, { method: 'DELETE', token: alice.token })).status).toBe(400);
    expect((await call(env.collabBase, '/api/projects/' + project.id, { method: 'DELETE', token: carol.token })).status).toBe(403);
  });
});

describe('V0.6 collab realtime Yjs editing', () => {
  it('syncs concurrent edits across two users/files, presence, and survives server restart', async () => {
    const env = await createEnv();
    const alice = await addUser(env, 'alice');
    const bob = await addUser(env, 'bob');
    const project = await createProject(env, alice.token);
    await call(env.collabBase, '/api/projects/' + project.id + '/members', { method: 'POST', token: alice.token, body: { username: 'bob', role: 'editor' } });
    const mainId = project.files.find((f: any) => f.path === 'main.tex').id;
    const introId = project.files.find((f: any) => f.path === 'sections/intro.tex').id;

    const wsA = await projectSocket(env, alice.token, project.id);
    const wsB = await projectSocket(env, bob.token, project.id);
    await waitFor(() => wsA.events.some((e) => e.type === 'presence' && e.online.length === 2), 4000, 'presence 2');
    expect((await call(env.collabBase, '/api/projects/' + project.id, { token: alice.token })).json.project.onlineCount).toBe(2);

    const ca = yconnect(env, alice.token, project.id, mainId);
    const cb = yconnect(env, bob.token, project.id, mainId);
    await Promise.all([waitSync(ca), waitSync(cb)]);
    ca.doc.getText('content').insert(0, '% Alice intro\n');
    await waitFor(() => cb.doc.getText('content').toString().startsWith('% Alice intro'), 5000, 'alice edit arrives');
    cb.doc.getText('content').insert(cb.doc.getText('content').length, '\n% Bob appended\n');
    await waitFor(() => ca.doc.getText('content').toString().endsWith('% Bob appended\n'), 5000, 'bob edit arrives');
    expect(ca.doc.getText('content').toString()).toBe(cb.doc.getText('content').toString());

    // Concurrent edits: interleave inserts at different positions.
    ca.doc.getText('content').insert(15, 'ALICE-CONCURRENT ');
    cb.doc.getText('content').insert(10, 'BOB-CONCURRENT ');
    await waitFor(() => ca.doc.getText('content').toString().includes('BOB-CONCURRENT') && cb.doc.getText('content').toString().includes('ALICE-CONCURRENT'), 5000, 'concurrent convergence');
    expect(ca.doc.getText('content').toString()).toBe(cb.doc.getText('content').toString());

    // Second file + file-created event.
    const created = await call(env.collabBase, '/api/projects/' + project.id + '/files', { method: 'POST', token: bob.token, body: { path: 'sections/method.tex', content: '\\section{Method}\n' } });
    expect(created.status).toBe(201);
    await waitFor(() => wsA.events.some((e) => e.type === 'file-created' && e.file.path === 'sections/method.tex'), 4000, 'file-created event');
    const methodId = created.json.file.id;
    const ma = yconnect(env, alice.token, project.id, methodId);
    const mb = yconnect(env, bob.token, project.id, methodId);
    await Promise.all([waitSync(ma), waitSync(mb)]);
    ma.doc.getText('content').insert(ma.doc.getText('content').length, 'Alice method contribution.\n');
    await waitFor(() => mb.doc.getText('content').toString().includes('Alice method contribution'), 5000, 'method sync');

    // Rename event + Yjs connection continues with same fileId.
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/files/' + methodId, { method: 'PATCH', token: alice.token, body: { path: 'sections/approach.tex' } })).status).toBe(200);
    await waitFor(() => wsB.events.some((e) => e.type === 'file-updated' && e.file.path === 'sections/approach.tex'), 4000, 'file rename event');
    mb.doc.getText('content').insert(0, '% renamed\n');
    await waitFor(() => ma.doc.getText('content').toString().startsWith('% renamed'), 5000, 'post-rename edit');

    // Offline edits merge on reconnect.
    ca.provider.disconnect();
    await sleep(200);
    const beforeOffline = cb.doc.getText('content').toString();
    ca.doc.getText('content').insert(ca.doc.getText('content').length, '\n% ALICE OFFLINE\n');
    cb.doc.getText('content').insert(0, '% BOB ONLINE\n');
    await sleep(300);
    ca.provider.connect();
    await waitSync(ca);
    await waitFor(() => cb.doc.getText('content').toString().includes('ALICE OFFLINE') && ca.doc.getText('content').toString().includes('BOB ONLINE'), 8000, 'offline merge');
    expect(ca.doc.getText('content').toString()).toBe(cb.doc.getText('content').toString());

    // Persistence across collab restart.
    for (const c of [ca, cb, ma, mb]) { try { c.provider.destroy(); c.doc.destroy(); } catch { /* ignore */ } }
    wsA.ws.terminate(); wsB.ws.terminate();
    await sleep(600);
    await env.collab.close();
    const collab2 = await startCollabServer({ dataDir: path.join(env.root, 'collab'), accountBaseUrl: env.accountBase, port: 0, autoVersionIntervalMs: 0, sessionRecheckMs: 0 });
    cleanup.push(() => collab2.close());
    env.collab = collab2; env.collabBase = collab2.baseUrl; env.collabWs = collab2.baseUrl.replace('http', 'ws');
    const persisted = await call(collab2.baseUrl, '/api/projects/' + project.id, { token: alice.token });
    expect(persisted.status).toBe(200);
    const afterText = persisted.json.project.files.find((f: any) => f.id === mainId).size;
    expect(afterText).toBeGreaterThan(100);
    const ca2 = yconnect(env, alice.token, project.id, mainId);
    await waitSync(ca2);
    expect(ca2.doc.getText('content').toString()).toContain('ALICE OFFLINE');
    expect(ca2.doc.getText('content').toString()).toContain('BOB ONLINE');
    expect(ca2.doc.getText('content').toString()).toContain('BOB-CONCURRENT');
  }, 40000);

  it('blocks viewer WebSocket document updates while allowing read sync; non-member WS is rejected', async () => {
    const env = await createEnv();
    const alice = await addUser(env, 'alice');
    const viewer = await addUser(env, 'viewer');
    const outsider = await addUser(env, 'outsider');
    const project = await createProject(env, alice.token);
    await call(env.collabBase, '/api/projects/' + project.id + '/members', { method: 'POST', token: alice.token, body: { username: 'viewer', role: 'viewer' } });
    const mainId = project.files.find((f: any) => f.path === 'main.tex').id;
    const ca = yconnect(env, alice.token, project.id, mainId);
    const cv = yconnect(env, viewer.token, project.id, mainId);
    await Promise.all([waitSync(ca), waitSync(cv)]);
    expect(cv.doc.getText('content').toString()).toBe(ca.doc.getText('content').toString());
    const original = ca.doc.getText('content').toString();
    cv.doc.getText('content').insert(0, 'VIEWER-HACK ');
    await sleep(700);
    expect(ca.doc.getText('content').toString()).toBe(original);
    const serverText = (await call(env.collabBase, '/api/projects/' + project.id + '/files/' + mainId, { token: alice.token })).json.text;
    expect(serverText).toBe(original);

    // Non-member WS upgrade rejected.
    await new Promise<void>((resolve) => {
      const ws = new WebSocket(env.collabWs + '/ws/yjs/' + project.id + '.' + mainId + '?token=' + encodeURIComponent(outsider.token));
      ws.on('unexpected-response', () => { resolve(); });
      ws.on('open', () => { ws.terminate(); throw new Error('outsider ws unexpectedly opened'); });
      ws.on('error', () => resolve());
    });
    await new Promise<void>((resolve) => {
      const ws = new WebSocket(env.collabWs + '/ws/yjs/' + project.id + '.' + mainId + '?token=invalid-token');
      ws.on('unexpected-response', () => resolve());
      ws.on('error', () => resolve());
    });
  }, 25000);
});

describe('V0.6 collab comments, versions, files and conflict guard', () => {
  it('supports anchored comments, replies, resolve, anchor relocation/orphaning', async () => {
    const env = await createEnv();
    const alice = await addUser(env, 'alice');
    const bob = await addUser(env, 'bob');
    const project = await createProject(env, alice.token);
    await call(env.collabBase, '/api/projects/' + project.id + '/members', { method: 'POST', token: alice.token, body: { username: 'bob', role: 'editor' } });
    const mainId = project.files.find((f: any) => f.path === 'main.tex').id;
    const text = (await call(env.collabBase, '/api/projects/' + project.id + '/files/' + mainId, { token: alice.token })).json.text as string;
    const quote = 'Collaborative';
    const start = text.indexOf(quote);
    expect(start).toBeGreaterThan(0);
    const add = await call(env.collabBase, '/api/projects/' + project.id + '/comments', { method: 'POST', token: bob.token, body: { body: 'Should we mention ...?', fileId: mainId, anchor: { start, end: start + quote.length, quote } } });
    expect(add.status, add.text).toBe(201);
    const cid = add.json.comment.id;
    expect(add.json.comment.anchorStatus).toBe('valid');
    // Mismatched anchor rejected.
    const bad = await call(env.collabBase, '/api/projects/' + project.id + '/comments', { method: 'POST', token: bob.token, body: { body: 'bad', fileId: mainId, anchor: { start, end: start + 3, quote: 'xxx' } } });
    expect(bad.status).toBe(409);
    const reply = await call(env.collabBase, '/api/projects/' + project.id + '/comments/' + cid + '/replies', { method: 'POST', token: alice.token, body: { body: 'Good point' } });
    expect(reply.status).toBe(201);
    expect(reply.json.comment.replies).toHaveLength(1);
    const resolved = await call(env.collabBase, '/api/projects/' + project.id + '/comments/' + cid + '/resolve', { method: 'POST', token: alice.token, body: { resolved: true } });
    expect(resolved.status).toBe(200);
    expect(resolved.json.comment.resolved).toBe(true);
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/comments?filter=open', { token: alice.token })).json.comments).toHaveLength(0);
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/comments?filter=resolved', { token: alice.token })).json.comments).toHaveLength(1);
    await call(env.collabBase, '/api/projects/' + project.id + '/comments/' + cid + '/resolve', { method: 'POST', token: alice.token, body: { resolved: false } });

    // Shift anchor by inserting text at the beginning via guarded patch.
    const cur = (await call(env.collabBase, '/api/projects/' + project.id + '/files/' + mainId, { token: alice.token })).json.text as string;
    const patch = await call(env.collabBase, '/api/projects/' + project.id + '/files/' + mainId + '/patch', { method: 'POST', token: alice.token, body: { baseTextHash: (await import('../server/collab/store')).sha256Hex(cur), start: 0, end: 0, expectedText: '', newText: 'PREFIX ' } });
    expect(patch.status, patch.text).toBe(200);
    const shifted = (await call(env.collabBase, '/api/projects/' + project.id + '/comments', { token: alice.token })).json.comments.find((c: any) => c.id === cid);
    expect(shifted.anchorStatus).toBe('shifted');
    expect(shifted.resolvedStart).toBe(start + 'PREFIX '.length);

    // Remove quoted text -> orphaned but discussion retained.
    const after = (await call(env.collabBase, '/api/projects/' + project.id + '/files/' + mainId, { token: alice.token })).json.text as string;
    const at = after.indexOf(quote);
    const del = await call(env.collabBase, '/api/projects/' + project.id + '/files/' + mainId + '/patch', { method: 'POST', token: alice.token, body: { baseTextHash: (await import('../server/collab/store')).sha256Hex(after), start: at, end: at + quote.length, expectedText: quote, newText: 'RemovedWord' } });
    expect(del.status).toBe(200);
    const orphan = (await call(env.collabBase, '/api/projects/' + project.id + '/comments', { token: alice.token })).json.comments.find((c: any) => c.id === cid);
    expect(orphan.anchorStatus).toBe('orphaned');
    expect(orphan.replies).toHaveLength(1);
  }, 25000);

  it('creates versions, compares, restores with pre-restore snapshot, and broadcasts version events', async () => {
    const env = await createEnv();
    const alice = await addUser(env, 'alice');
    const bob = await addUser(env, 'bob');
    const project = await createProject(env, alice.token);
    await call(env.collabBase, '/api/projects/' + project.id + '/members', { method: 'POST', token: alice.token, body: { username: 'bob', role: 'editor' } });
    const mainId = project.files.find((f: any) => f.path === 'main.tex').id;
    const ws = await projectSocket(env, bob.token, project.id);
    const ca = yconnect(env, alice.token, project.id, mainId);
    const cb = yconnect(env, bob.token, project.id, mainId);
    await Promise.all([waitSync(ca), waitSync(cb)]);

    ca.doc.getText('content').insert(0, '% VERSION-ONE\n');
    await waitFor(() => cb.doc.getText('content').toString().startsWith('% VERSION-ONE'), 4000, 'v1 sync');
    const v1 = await call(env.collabBase, '/api/projects/' + project.id + '/versions', { method: 'POST', token: alice.token, body: { name: '初稿', note: 'first draft' } });
    expect(v1.status, v1.text).toBe(201);
    expect(v1.json.version.name).toBe('初稿');

    cb.doc.getText('content').insert(cb.doc.getText('content').length, '\n% VERSION-TWO\n');
    await waitFor(() => ca.doc.getText('content').toString().includes('VERSION-TWO'), 4000, 'v2 sync');
    const v2 = await call(env.collabBase, '/api/projects/' + project.id + '/versions', { method: 'POST', token: bob.token, body: { name: '返修版', note: 'second' } });
    expect(v2.status).toBe(201);

    const listed = await call(env.collabBase, '/api/projects/' + project.id + '/versions', { token: alice.token });
    expect(listed.json.versions.length).toBeGreaterThanOrEqual(3);
    expect(listed.json.versions[0].seq).toBeGreaterThan(listed.json.versions[1].seq);
    const compare = await call(env.collabBase, '/api/projects/' + project.id + '/versions/compare/' + v1.json.version.id + '/' + v2.json.version.id, { token: alice.token });
    expect(compare.status).toBe(200);
    const mainDiff = compare.json.files.find((f: any) => f.path === 'main.tex');
    expect(mainDiff.status).toBe('changed');
    expect(mainDiff.oldText).toContain('VERSION-ONE');
    expect(mainDiff.oldText).not.toContain('VERSION-TWO');
    expect(mainDiff.newText).toContain('VERSION-TWO');

    const restore = await call(env.collabBase, '/api/projects/' + project.id + '/versions/' + v1.json.version.id + '/restore', { method: 'POST', token: alice.token, body: { confirm: true } });
    expect(restore.status, restore.text).toBe(200);
    expect(restore.json.preRestoreVersionId).toBeTruthy();
    await waitFor(() => ws.events.some((e) => e.type === 'version-restored' && e.versionId === v1.json.version.id), 5000, 'version-restored event');
    await waitFor(() => ca.doc.getText('content').toString().startsWith('% VERSION-ONE') && !ca.doc.getText('content').toString().includes('VERSION-TWO'), 6000, 'alice restored doc');
    await waitFor(() => cb.doc.getText('content').toString().startsWith('% VERSION-ONE') && !cb.doc.getText('content').toString().includes('VERSION-TWO'), 6000, 'bob restored doc');
    expect(ca.doc.getText('content').toString()).toBe(cb.doc.getText('content').toString());

    const afterList = await call(env.collabBase, '/api/projects/' + project.id + '/versions', { token: alice.token });
    expect(afterList.json.versions.some((v: any) => v.id === restore.json.preRestoreVersionId && v.kind === 'pre-restore')).toBe(true);
    const pre = await call(env.collabBase, '/api/projects/' + project.id + '/versions/' + restore.json.preRestoreVersionId, { token: alice.token });
    expect(pre.json.version.files.find((f: any) => f.path === 'main.tex').text).toContain('VERSION-TWO');
  }, 30000);

  it('guards visual/AI-style patches against concurrent remote edits and handles file ops/export', async () => {
    const env = await createEnv();
    const alice = await addUser(env, 'alice');
    const bob = await addUser(env, 'bob');
    const project = await createProject(env, alice.token);
    await call(env.collabBase, '/api/projects/' + project.id + '/members', { method: 'POST', token: alice.token, body: { username: 'bob', role: 'editor' } });
    const mainId = project.files.find((f: any) => f.path === 'main.tex').id;
    const { sha256Hex } = await import('../server/collab/store');
    const t0 = (await call(env.collabBase, '/api/projects/' + project.id + '/files/' + mainId, { token: alice.token })).json.text as string;
    const target = 'Collaborative';
    const idx = t0.indexOf(target);
    // Alice prepares a candidate based on hash h0; Bob edits the same area first.
    const h0 = sha256Hex(t0);
    const bobPatch = await call(env.collabBase, '/api/projects/' + project.id + '/files/' + mainId + '/patch', { method: 'POST', token: bob.token, body: { baseTextHash: h0, start: idx, end: idx + target.length, expectedText: target, newText: 'Team-Based' } });
    expect(bobPatch.status, bobPatch.text).toBe(200);
    const stale = await call(env.collabBase, '/api/projects/' + project.id + '/files/' + mainId + '/patch', { method: 'POST', token: alice.token, body: { baseTextHash: h0, start: idx, end: idx + target.length, expectedText: target, newText: 'Alice-Wins' } });
    expect(stale.status).toBe(409);
    expect(stale.json.error.code).toBe('conflict');
    expect(stale.json.error.details.currentText).toContain('Team-Based');
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/files/' + mainId, { token: alice.token })).json.text).toContain('Team-Based');
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/files/' + mainId, { token: alice.token })).json.text).not.toContain('Alice-Wins');

    // Path traversal, bad type, duplicate path.
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/files', { method: 'POST', token: alice.token, body: { path: '../evil.tex', content: 'x' } })).status).toBe(400);
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/files', { method: 'POST', token: alice.token, body: { path: '/abs.tex', content: 'x' } })).status).toBe(400);
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/files', { method: 'POST', token: alice.token, body: { path: 'bad.exe', kind: 'binary', contentBase64: Buffer.from('MZ').toString('base64') } })).status).toBe(400);
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/files', { method: 'POST', token: alice.token, body: { path: 'main.tex', content: 'dup' } })).status).toBe(409);

    // Binary upload / download / snapshot inclusion / export zip.
    const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001', 'hex');
    const up = await call(env.collabBase, '/api/projects/' + project.id + '/files', { method: 'POST', token: bob.token, body: { path: 'figures/pixel.png', kind: 'binary', contentBase64: pngBytes.toString('base64'), mime: 'image/png' } });
    expect(up.status, up.text).toBe(201);
    expect(up.json.file.sha256).toBe(sha256Hex(pngBytes));
    const dl = await fetch(env.collabBase + '/api/projects/' + project.id + '/files/' + up.json.file.id + '/download', { headers: { Authorization: 'Bearer ' + alice.token } });
    expect(dl.status).toBe(200);
    expect(Buffer.from(await dl.arrayBuffer()).equals(pngBytes)).toBe(true);
    const exp = await fetch(env.collabBase + '/api/projects/' + project.id + '/export', { headers: { Authorization: 'Bearer ' + alice.token } });
    expect(exp.status).toBe(200);
    const zip = unzipSync(new Uint8Array(await exp.arrayBuffer()));
    expect(Object.keys(zip)).toContain('main.tex');
    expect(Object.keys(zip)).toContain('figures/pixel.png');
    expect(strFromU8(zip['main.tex'])).toContain('Team-Based');

    // Delete / restore file and events.
    const ws = await projectSocket(env, bob.token, project.id);
    const created = await call(env.collabBase, '/api/projects/' + project.id + '/files', { method: 'POST', token: alice.token, body: { path: 'to-delete.tex', content: 'bye' } });
    const fid = created.json.file.id;
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/files/' + fid, { method: 'DELETE', token: bob.token })).status).toBe(200);
    await waitFor(() => ws.events.some((e) => e.type === 'file-deleted' && e.fileId === fid), 4000, 'file-deleted');
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/files/' + fid, { token: alice.token })).status).toBe(404);
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/files/' + fid + '/restore', { method: 'POST', token: alice.token })).status).toBe(200);
    await waitFor(() => ws.events.some((e) => e.type === 'file-restored' && e.file.id === fid), 4000, 'file-restored');
  }, 25000);
});

describe('V0.6 collab shared compile lifecycle', () => {
  it('creates snapshot-bound compile jobs, enforces concurrency/cancel/initiator, marks stale after edits', async () => {
    const env = await createEnv({ compileTimeoutMs: 1500 });
    const alice = await addUser(env, 'alice');
    const bob = await addUser(env, 'bob');
    const project = await createProject(env, alice.token);
    await call(env.collabBase, '/api/projects/' + project.id + '/members', { method: 'POST', token: alice.token, body: { username: 'bob', role: 'editor' } });
    const mainId = project.files.find((f: any) => f.path === 'main.tex').id;
    const jobRes = await call(env.collabBase, '/api/projects/' + project.id + '/compiles', { method: 'POST', token: alice.token, body: { engine: 'pdflatex' } });
    expect(jobRes.status, jobRes.text).toBe(201);
    const job = jobRes.json.job;
    const snapshot = jobRes.json.snapshot;
    expect(snapshot.mainFile).toBe('main.tex');
    expect(snapshot.files.some((f: any) => f.path === 'main.tex' && f.text.includes('\\documentclass'))).toBe(true);
    expect(job.initiator.username).toBe('alice');
    expect(job.status).toBe('running');
    // second concurrent compile rejected
    const busy = await call(env.collabBase, '/api/projects/' + project.id + '/compiles', { method: 'POST', token: bob.token, body: { engine: 'pdflatex' } });
    expect(busy.status).toBe(409);
    expect(busy.json.error.code).toBe('compile-in-progress');
    // non-initiator editor cannot upload result
    const fakePdf = Buffer.from('%PDF-1.4\n% fake test pdf\n').toString('base64');
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/compiles/' + job.id + '/result', { method: 'PUT', token: bob.token, body: { success: true, pdfBase64: fakePdf, log: 'x' } })).status).toBe(403);
    const upload = await call(env.collabBase, '/api/projects/' + project.id + '/compiles/' + job.id + '/result', { method: 'PUT', token: alice.token, body: { success: true, pdfBase64: fakePdf, log: 'fake success log', durationMs: 123, exitCode: 0 } });
    expect(upload.status, upload.text).toBe(200);
    expect(upload.json.job.status).toBe('success');
    expect(upload.json.job.stale).toBe(false);
    const pdf = await fetch(env.collabBase + '/api/projects/' + project.id + '/compiles/' + job.id + '/pdf', { headers: { Authorization: 'Bearer ' + bob.token } });
    expect(pdf.status).toBe(200);
    expect(Buffer.from(await pdf.arrayBuffer()).toString('latin1')).toContain('%PDF-1.4');
    // edit -> stale
    await call(env.collabBase, '/api/projects/' + project.id + '/files/' + mainId + '/patch', { method: 'POST', token: bob.token, body: { baseTextHash: (await import('../server/collab/store')).sha256Hex(snapshot.files.find((f: any) => f.kind === 'text' && f.path === 'main.tex').text), start: 0, end: 0, expectedText: '', newText: '% stale edit\n' } });
    const list = await call(env.collabBase, '/api/projects/' + project.id + '/compiles', { token: alice.token });
    expect(list.json.jobs[0].stale).toBe(true);
    // cancel flow + timeout flow
    const job2 = await call(env.collabBase, '/api/projects/' + project.id + '/compiles', { method: 'POST', token: alice.token, body: {} });
    expect(job2.status).toBe(201);
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/compiles/' + job2.json.job.id + '/cancel', { method: 'POST', token: bob.token })).status).toBe(200);
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/compiles/' + job2.json.job.id + '/result', { method: 'PUT', token: alice.token, body: { success: true, pdfBase64: fakePdf } })).status).toBe(409);
    const job3 = await call(env.collabBase, '/api/projects/' + project.id + '/compiles', { method: 'POST', token: alice.token, body: {} });
    expect(job3.status).toBe(201);
    await sleep(1700);
    const afterTimeout = await call(env.collabBase, '/api/projects/' + project.id + '/compiles/' + job3.json.job.id, { token: alice.token });
    expect(afterTimeout.json.job.status).toBe('timeout');
    expect((await call(env.collabBase, '/api/projects/' + project.id + '/compiles', { method: 'POST', token: alice.token, body: {} })).status).toBe(201);
  }, 25000);

  it('auto-creates periodic snapshots when edits happen', async () => {
    const env = await createEnv({ autoVersionIntervalMs: 120 });
    const alice = await addUser(env, 'alice');
    const project = await createProject(env, alice.token);
    const mainId = project.files.find((f: any) => f.path === 'main.tex').id;
    const c = yconnect(env, alice.token, project.id, mainId);
    await waitSync(c);
    c.doc.getText('content').insert(0, '% AUTO-SNAP-EDIT\n');
    await sleep(700);
    const versions = await call(env.collabBase, '/api/projects/' + project.id + '/versions', { token: alice.token });
    const auto = versions.json.versions.filter((v: any) => v.kind === 'auto');
    expect(auto.length).toBeGreaterThanOrEqual(2); // initial + periodic auto snapshot
    const latest = await call(env.collabBase, '/api/projects/' + project.id + '/versions/' + auto[0].id, { token: alice.token });
    expect(latest.json.version.files.find((f: any) => f.path === 'main.tex').text).toContain('AUTO-SNAP-EDIT');
  }, 15000);
});
