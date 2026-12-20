#!/usr/bin/env node
/**
 * V0.6 collab E2E — two real browser contexts (alice owner, bob editor, carol viewer)
 * against an isolated account server + collab server + isolated EasyTex preview stack.
 *
 * Covers: login gate, collab workspace, create project by UI, add member by UI,
 * realtime Monaco edits, remote cursor, offline edit merge, comments/replies,
 * versions compare/restore, shared compile (real local TeX) + PDF, viewer read-only,
 * removal banner. Temporary data dirs + ports; repo .eastex snapshotted.
 *
 * Run: npm run build && npm run test:e2e:collab
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import {
  ROOT, REPO_DATA_DIR, snapshotDir, summarizeSnapshot, finalizeIsolation,
  formatIsolationReport, startIsolatedStack, formatDuration,
} from './e2e-stack.mjs';

process.chdir(ROOT);
const SHOTS = path.join(ROOT, 'shots', 'collab');
fs.mkdirSync(SHOTS, { recursive: true });
const PASSWORD = 'Anchor2026safe';
const checks = [];
let failed = 0;
let accountProc = null;
let collabProc = null;
let stack = null;
const stacks = [];
let stackA = null;
let stackB = null;
let stackC = null;
let browser = null;
let tmpRoot = '';
let accountBase = '';
let collabBase = '';
let beforeSnapshot = null;
const tokens = {};
const ids = {};
let accountLog = '';
let collabLog = '';

function assert(cond, message) { if (!cond) throw new Error(message); }
async function check(name, fn) {
  try {
    const detail = (await fn()) || '';
    checks.push({ name, ok: true, detail });
    console.log('  PASS  ' + name + (detail ? ' — ' + detail : ''));
  } catch (error) {
    failed += 1;
    const message = error instanceof Error ? error.message : String(error);
    checks.push({ name, ok: false, detail: message });
    console.log('  FAIL  ' + name + ' — ' + message);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(fn, timeoutMs = 15000, label = 'condition') {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeoutMs) {
    try { if (await fn()) return; } catch (e) { lastError = e; }
    await sleep(120);
  }
  throw new Error('timeout waiting for ' + label + (lastError ? ' (' + lastError.message + ')' : ''));
}
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}
async function waitHttp(url, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(1000) }); if (r.ok) return true; } catch { /* retry */ }
    await sleep(200);
  }
  return false;
}
async function httpJson(url, init = {}) {
  const headers = { Accept: 'application/json', ...(init.token ? { Authorization: 'Bearer ' + init.token } : {}) };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, { method: init.method || 'GET', headers, body: init.body !== undefined ? JSON.stringify(init.body) : undefined });
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  return { status: res.status, json, text, headers: res.headers };
}
async function collabApi(token, p, init = {}) {
  return httpJson(collabBase + p, { ...init, token });
}
async function getFileText(projectId, fileId, token = tokens.alice) {
  const r = await collabApi(token, '/api/projects/' + projectId + '/files/' + fileId);
  if (r.status !== 200) throw new Error('getFileText ' + r.status + ': ' + r.text.slice(0, 200));
  return r.json.text;
}
async function waitText(projectId, fileId, needles, timeoutMs = 15000, token = tokens.alice) {
  if (typeof needles === 'string') needles = [needles];
  await waitUntil(async () => {
    const t = await getFileText(projectId, fileId, token);
    return needles.every((n) => t.includes(n));
  }, timeoutMs, 'server text containing ' + needles.join(' / '));
  return getFileText(projectId, fileId, token);
}
async function addUser(username, displayName) {
  const r = await httpJson(accountBase + '/api/account/register', { method: 'POST', body: { username, password: PASSWORD, displayName } });
  if (r.status !== 201) throw new Error('register ' + username + ' failed: ' + r.text.slice(0, 300));
  tokens[username] = r.json.token;
  ids[username] = r.json.profile.id;
}
async function login(page, username, baseUrl) {
  await page.goto(baseUrl + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(700);
  await page.getByTestId('auth-screen').waitFor({ timeout: 20000 });
  await page.getByTestId('auth-username').fill(username);
  await page.getByTestId('auth-password').fill(PASSWORD);
  await page.getByTestId('auth-submit').click();
  await page.getByTestId('menu-bar').waitFor({ timeout: 25000 });
  await page.waitForTimeout(700);
}
async function openCollab(page) {
  await page.getByTestId('collab-open-button').click();
  await page.getByTestId('collab-workspace').waitFor({ timeout: 20000 });
  await page.waitForTimeout(1200);
}
async function readEditorText(page) {
  const root = page.locator('[data-testid="collab-editor"] .monaco-editor').first();
  await root.waitFor({ timeout: 15000 });
  await root.click({ position: { x: 80, y: 120 } });
  const sentinel = '__EASYTEX_CLIPBOARD_SENTINEL_' + Date.now() + '__';
  await page.evaluate((v) => navigator.clipboard.writeText(v), sentinel);
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Control+C');
  let text = sentinel;
  const start = Date.now();
  while (Date.now() - start < 4000) {
    text = await page.evaluate(() => navigator.clipboard.readText());
    if (text !== sentinel) break;
    await sleep(80);
  }
  await page.keyboard.press('ArrowRight');
  return text.replace(/\r\n/g, '\n');
}
function firstDiff(a, b) { const n = Math.min(a.length, b.length); for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i; return n; }
async function focusEditorAtEnd(page) {
  const root = page.locator('[data-testid="collab-editor"] .monaco-editor').first();
  await root.waitFor({ timeout: 15000 });
  await root.click({ position: { x: 80, y: 120 } });
  await page.keyboard.press('Control+End');
}
async function appendMarker(page, marker) {
  await focusEditorAtEnd(page);
  await page.keyboard.press('Enter');
  await page.keyboard.type('% ' + marker + ' E2E marker');
  await page.keyboard.press('Enter');
}
async function openFile(page, filePath) {
  const item = page.locator('[data-testid="collab-file-item"][data-path="' + filePath + '"]').first();
  await item.waitFor({ timeout: 15000 });
  await item.click();
  await page.waitForTimeout(1200);
}

async function main() {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'eastex-collab-e2e-'));
  const accountPort = await freePort();
  const collabPort = await freePort();
  accountBase = 'http://127.0.0.1:' + accountPort;
  collabBase = 'http://127.0.0.1:' + collabPort;
  accountProc = spawn(process.execPath, ['--import', 'tsx', 'server/account/remoteEntry.ts'], {
    cwd: ROOT,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(accountPort), DATA_FILE: path.join(tmpRoot, 'accounts.json'), EASYTEX_ACCOUNT_EMAIL_VERIFICATION_REQUIRED: '0', EASYTEX_ACCOUNT_EMAIL_OUTBOX: path.join(tmpRoot, 'outbox.jsonl') },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  accountProc.stdout.on('data', (d) => { accountLog += String(d); });
  accountProc.stderr.on('data', (d) => { accountLog += String(d); });
  if (!(await waitHttp(accountBase + '/api/health'))) throw new Error('account server not ready: ' + accountLog.slice(-600));
  collabProc = spawn(process.execPath, ['--import', 'tsx', 'server/collab/entry.ts'], {
    cwd: ROOT,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(collabPort), DATA_DIR: path.join(tmpRoot, 'collab'), EASYTEX_ACCOUNT_INTERNAL_URL: accountBase, EASYTEX_COLLAB_PUBLIC_URL: collabBase, EASYTEX_COLLAB_AUTO_VERSION_MS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  collabProc.stdout.on('data', (d) => { collabLog += String(d); });
  collabProc.stderr.on('data', (d) => { collabLog += String(d); });
  if (!(await waitHttp(collabBase + '/api/health'))) throw new Error('collab server not ready: ' + collabLog.slice(-600));
  console.log('Isolated account: ' + accountBase + '; collab: ' + collabBase);

  await addUser('alice', 'Alice Owner');
  await addUser('bob', 'Bob Editor');
  await addUser('carol', 'Carol Viewer');

  process.env.EASYTEX_REQUIRE_LOGIN = '1';
  process.env.EASYTEX_ACCOUNT_API_BASE = accountBase;
  process.env.EASYTEX_COLLAB_API_BASE = collabBase;
  beforeSnapshot = snapshotDir(REPO_DATA_DIR);
  console.log('Repo data snapshot before: ' + summarizeSnapshot(beforeSnapshot));
  stackA = await startIsolatedStack({ build: false, keep: false, requireSeedProjects: false, ports: { web: 4183, service: 4327 } });
  stacks.push(stackA);
  console.log('Isolated stack A (alice) ready at ' + stackA.baseUrl);
  stackB = await startIsolatedStack({ build: false, keep: false, requireSeedProjects: false, ports: { web: 4184, service: 4328 } });
  stacks.push(stackB);
  console.log('Isolated stack B (bob) ready at ' + stackB.baseUrl);
  stackC = await startIsolatedStack({ build: false, keep: false, requireSeedProjects: false, ports: { web: 4185, service: 4329 } });
  stacks.push(stackC);
  console.log('Isolated stack C (carol) ready at ' + stackC.baseUrl);

  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const newCtx = () => browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const ctxA = await newCtx(); const ctxB = await newCtx(); const ctxC = await newCtx();
  const pageA = await ctxA.newPage(); const pageB = await ctxB.newPage(); const pageC = await ctxC.newPage();
  const errors = { A: [], B: [], C: [] };
  for (const [k, p] of [['A', pageA], ['B', pageB], ['C', pageC]]) {
    p.on('console', (m) => {
      if (m.type() !== 'error') return;
      if (/status of (400|401|403|404|409|410|413|429)/.test(m.text())) return;
      if (/ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|WebSocket connection to/.test(m.text())) return;
      errors[k].push(m.text().slice(0, 220));
    });
  }
  let projectId = '';
  let mainFileId = '';
  let introFileId = '';
  let versionOneName = 'E2E 初稿';

  await check('alice logs in through account gate and opens collaboration workspace', async () => {
    await login(pageA, 'alice', stackA.baseUrl);
    await openCollab(pageA);
    await pageA.getByTestId('collab-project-list').waitFor({ timeout: 15000 });
    await pageA.screenshot({ path: path.join(SHOTS, 'collab-e2e-01-list.png') });
    return 'account gate → menu → collab list';
  });

  await check('creates a collaborative paper project from the UI', async () => {
    await pageA.getByTestId('collab-create-project').click();
    await pageA.getByTestId('collab-project-name-input').fill('Collab E2E Paper');
    await pageA.getByTestId('collab-create-submit').click();
    await pageA.waitForTimeout(2500);
    await pageA.screenshot({ path: path.join(SHOTS, 'collab-create-debug.png') });
    if (!(await pageA.getByTestId('collab-file-tree').count())) {
      const err = (await pageA.getByTestId('collab-error').allInnerTexts()).join(' | ').slice(0, 500);
      const notice = (await pageA.getByTestId('collab-notice').allInnerTexts()).join(' | ').slice(0, 300);
      const bodyText = (await pageA.locator('body').innerText()).replace(/\n+/g, ' | ').slice(0, 1200);
      throw new Error('after create: error=' + err + ' notice=' + notice + ' body=' + bodyText);
    }
    await pageA.getByTestId('collab-file-tree').waitFor({ timeout: 20000 });
    await pageA.waitForFunction(() => document.querySelectorAll('[data-testid="collab-file-item"]').length >= 3, null, { timeout: 12000 });
    const fileItemsNow = await pageA.locator('[data-testid="collab-file-item"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-path')));
    console.log('    file items:', JSON.stringify(fileItemsNow));
    await pageA.waitForTimeout(900);
    const list = await collabApi(tokens.alice, '/api/projects');
    const project = list.json.projects.find((p) => p.name === 'Collab E2E Paper');
    assert(project, 'project not in API list');
    projectId = project.id;
    const detail = await collabApi(tokens.alice, '/api/projects/' + projectId);
    mainFileId = detail.json.project.files.find((f) => f.path === 'main.tex').id;
    introFileId = detail.json.project.files.find((f) => f.path === 'sections/intro.tex').id;
    await openFile(pageA, 'main.tex');
    await pageA.getByTestId('collab-editor').waitFor({ timeout: 15000 });
    await pageA.waitForTimeout(1600);
    await pageA.screenshot({ path: path.join(SHOTS, 'collab-e2e-02-project.png') });
    return projectId + ' / main.tex + ' + introFileId.slice(0, 10);
  });

  await check('owner adds bob (editor) by username from members panel', async () => {
    await pageA.getByTestId('collab-panel-members').click();
    await pageA.waitForTimeout(500);
    await pageA.getByTestId('collab-add-member-username').fill('bob');
    await pageA.getByTestId('collab-add-member-role').selectOption('editor');
    await pageA.getByTestId('collab-add-member-submit').click();
    await waitUntil(async () => (await pageA.getByTestId('collab-member-row').count()) >= 2, 8000, 'bob member row');
    const detail = await collabApi(tokens.alice, '/api/projects/' + projectId);
    assert(detail.json.project.members.some((m) => m.username === 'bob' && m.role === 'editor'), 'bob not editor in API');
    return 'bob added as editor';
  });

  await check('bob logs in, opens the invited project and both open main.tex', async () => {
    await login(pageB, 'bob', stackB.baseUrl);
    await openCollab(pageB);
    await pageB.getByTestId('collab-project-list').waitFor({ timeout: 15000 });
    let item = pageB.locator('[data-testid="collab-project-item"]', { hasText: 'Collab E2E Paper' }).first();
    if (!(await item.count())) {
      const refresh = pageB.getByTestId('collab-list-refresh');
      if (await refresh.count()) await refresh.click();
      await pageB.waitForTimeout(900);
      item = pageB.locator('[data-testid="collab-project-item"]', { hasText: 'Collab E2E Paper' }).first();
    }
    await item.waitFor({ timeout: 12000 });
    await item.click();
    await pageB.getByTestId('collab-file-tree').waitFor({ timeout: 15000 });
    await openFile(pageB, 'main.tex');
    await pageB.getByTestId('collab-editor').waitFor({ timeout: 15000 });
    await pageB.waitForTimeout(1800);
    return 'bob opened main.tex';
  });

  await check('realtime: alice edits → bob sees; bob edits → alice sees; both converge', async () => {
    await appendMarker(pageA, 'E2E_ALICE_REALTIME');
    await waitText(projectId, mainFileId, 'E2E_ALICE_REALTIME');
    await waitUntil(async () => (await readEditorText(pageB)).includes('E2E_ALICE_REALTIME'), 12000, 'bob sees alice marker');
    await appendMarker(pageB, 'E2E_BOB_REALTIME');
    await waitText(projectId, mainFileId, ['E2E_ALICE_REALTIME', 'E2E_BOB_REALTIME']);
    await waitUntil(async () => (await readEditorText(pageA)).includes('E2E_BOB_REALTIME'), 12000, 'alice sees bob marker');
    const textA = await readEditorText(pageA); const textB = await readEditorText(pageB);
    const serverText = await getFileText(projectId, mainFileId);
    if (textA !== textB) throw new Error('editor texts differ after sync: lenA=' + textA.length + ' lenB=' + textB.length + ' at=' + firstDiff(textA, textB) + ' A=' + JSON.stringify(textA.slice(Math.max(0, firstDiff(textA, textB) - 30), firstDiff(textA, textB) + 40)) + ' B=' + JSON.stringify(textB.slice(Math.max(0, firstDiff(textA, textB) - 30), firstDiff(textA, textB) + 40)) + ' serverLen=' + serverText.length);
    assert(textA === serverText, 'editor A text differs from server text: at=' + firstDiff(textA, serverText) + ' lenA=' + textA.length + ' server=' + serverText.length);
    await pageA.screenshot({ path: path.join(SHOTS, 'collab-e2e-03-realtime.png') });
    return 'both editors converged (' + textA.length + ' chars)';
  });

  await check('remote selection: alice selects text and bob sees a y-monaco remote selection', async () => {
    const root = pageA.locator('[data-testid="collab-editor"] .monaco-editor').first();
    await root.click({ position: { x: 80, y: 120 } });
    await pageA.keyboard.press('Control+Home');
    await pageA.keyboard.press('Shift+End');
    await waitUntil(async () => (await pageB.locator('.yRemoteSelection, .yRemoteSelectionHead').count()) > 0, 10000, 'remote selection decoration in bob editor');
    const n = await pageB.locator('.yRemoteSelection, .yRemoteSelectionHead').count();
    await pageA.keyboard.press('ArrowRight');
    return n + ' remote-selection decoration(s) visible';
  });

  await check('offline: alice edits offline while bob edits online; reconnect merges both without loss', async () => {
    await ctxA.setOffline(true);
    await sleep(1800);
    const banner = await pageA.getByTestId('collab-offline-banner').count();
    await appendMarker(pageA, 'E2E_ALICE_OFFLINE');
    await appendMarker(pageB, 'E2E_BOB_ONLINE');
    await sleep(600);
    await ctxA.setOffline(false);
    await waitText(projectId, mainFileId, ['E2E_ALICE_OFFLINE', 'E2E_BOB_ONLINE'], 25000);
    await waitUntil(async () => (await readEditorText(pageA)).includes('E2E_BOB_ONLINE'), 15000, 'alice receives bob online edit');
    await waitUntil(async () => (await readEditorText(pageB)).includes('E2E_ALICE_OFFLINE'), 15000, 'bob receives alice offline edit');
    const ta = await readEditorText(pageA); const tb = await readEditorText(pageB);
    if (ta !== tb) throw new Error('texts differ after reconnect: lenA=' + ta.length + ' lenB=' + tb.length + ' at=' + firstDiff(ta, tb));
    const st = await getFileText(projectId, mainFileId);
    assert(ta === st, 'editor text differs from server after reconnect: at=' + firstDiff(ta, st));
    return 'offline banner=' + banner + '; merged ' + ta.length + ' chars';
  });

  await check('comments: alice adds a source-range comment, bob sees it and replies; resolve works', async () => {
    const root = pageA.locator('[data-testid="collab-editor"] .monaco-editor').first();
    await root.click({ position: { x: 80, y: 120 } });
    await pageA.keyboard.press('Control+Home');
    await pageA.keyboard.press('Shift+End');
    await pageA.getByTestId('collab-panel-comments').click();
    await pageA.waitForTimeout(400);
    const commentText = 'E2E 评论：请检查这段开头。';
    await pageA.getByTestId('collab-comment-input').fill(commentText);
    await pageA.getByTestId('collab-comment-add').click();
    await waitUntil(async () => (await pageA.getByTestId('collab-comment-item').count()) >= 1, 8000, 'alice comment item');
    await pageA.waitForTimeout(500);
    await pageB.getByTestId('collab-panel-comments').click();
    await pageB.waitForTimeout(500);
    const bItem = pageB.locator('[data-testid="collab-comment-item"]', { hasText: commentText }).first();
    await bItem.waitFor({ timeout: 10000 });
    await bItem.getByTestId('collab-comment-reply-input').fill('E2E 回复：收到，稍后改。');
    await bItem.getByTestId('collab-comment-reply-submit').click();
    await waitUntil(async () => (await bItem.innerText()).includes('E2E 回复'), 8000, 'bob reply visible');
    await pageB.screenshot({ path: path.join(SHOTS, 'collab-e2e-04-comments.png') });
    await bItem.getByTestId('collab-comment-resolve').click();
    await waitUntil(async () => (await bItem.innerText()).includes('重新打开') || (await pageB.getByTestId('collab-comment-reopen').count()) > 0, 6000, 'comment resolved');
    return 'comment + reply + resolve';
  });

  await check('versions: create manual version, continue editing, compare and restore; bob sees restored text', async () => {
    await pageA.getByTestId('collab-panel-versions').click();
    await pageA.waitForTimeout(300);
    await pageA.getByTestId('collab-version-name').fill(versionOneName);
    await pageA.getByTestId('collab-version-create').click();
    await waitUntil(async () => (await pageA.getByTestId('collab-version-item').count()) >= 1, 8000, 'version created in UI');
    await appendMarker(pageB, 'E2E_AFTER_VERSION1');
    await waitText(projectId, mainFileId, 'E2E_AFTER_VERSION1');
    await pageA.getByTestId('collab-version-name').fill('E2E 返修版');
    await pageA.getByTestId('collab-version-create').click();
    await waitUntil(async () => (await pageA.getByTestId('collab-version-item').count()) >= 2, 8000, 'second version');
    const firstItem = pageA.locator('[data-testid="collab-version-item"]', { hasText: versionOneName }).first();
    await firstItem.getByTestId('collab-version-select-a').click();
    await pageA.waitForTimeout(250);
    const secondItem = pageA.locator('[data-testid="collab-version-item"]', { hasText: 'E2E 返修版' }).first();
    await secondItem.getByTestId('collab-version-select-b').click();
    await pageA.getByTestId('collab-version-compare').click();
    await pageA.getByTestId('collab-diff-panel').waitFor({ timeout: 10000 });
    assert((await pageA.getByTestId('collab-diff-panel').innerText()).includes('E2E_AFTER_VERSION1'), 'diff does not show added marker');
    await pageA.screenshot({ path: path.join(SHOTS, 'collab-e2e-05-versions.png') });
    await firstItem.getByTestId('collab-version-restore').click();
    await pageA.getByTestId('collab-confirm-restore').waitFor({ timeout: 5000 });
    await pageA.getByTestId('collab-confirm-restore').click();
    await waitUntil(async () => !(await getFileText(projectId, mainFileId)).includes('E2E_AFTER_VERSION1'), 15000, 'restore applied on server');
    await waitUntil(async () => !(await readEditorText(pageB)).includes('E2E_AFTER_VERSION1'), 12000, 'bob editor sees restored text');
    return 'created 2 versions, compared, restored; bob converged';
  });

  await check('shared compile: alice compiles snapshot with local TeX; PDF shared with bob; stale after edit', async () => {
    await pageA.getByTestId('collab-panel-compile').click();
    await pageA.waitForTimeout(400);
    await pageA.getByTestId('collab-compile-button').click();
    await waitUntil(async () => {
      const r = await collabApi(tokens.alice, '/api/projects/' + projectId + '/compiles');
      const latest = r.json && r.json.jobs && r.json.jobs[0];
      return latest && latest.status !== 'running';
    }, 90000, 'compile job finished (real pdflatex)');
    const jobs = await collabApi(tokens.alice, '/api/projects/' + projectId + '/compiles');
    const latest = jobs.json.jobs[0];
    assert(latest.status === 'success', 'compile status ' + latest.status + ' log=' + String(latest.log || '').slice(-1500));
    assert(latest.pdfSha256 && latest.pdfSize > 1000, 'missing shared pdf');
    const pdfRes = await fetch(collabBase + '/api/projects/' + projectId + '/compiles/' + latest.id + '/pdf', { headers: { Authorization: 'Bearer ' + tokens.bob } });
    assert(pdfRes.status === 200, 'bob cannot fetch pdf');
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert(pdfBuf.subarray(0, 5).toString('latin1') === '%PDF-', 'not a PDF');
    await pageA.waitForTimeout(1200);
    await pageA.getByTestId('collab-compile-pdf').first().waitFor({ timeout: 12000 });
    await pageB.getByTestId('collab-panel-compile').click();
    await pageB.waitForTimeout(800);
    await waitUntil(async () => (await pageB.getByTestId('collab-compile-item').count()) >= 1, 8000, 'bob compile list');
    await pageA.screenshot({ path: path.join(SHOTS, 'collab-e2e-06-compile.png') });
    // Edit after compile → stale.
    await appendMarker(pageB, 'E2E_AFTER_COMPILE');
    await waitText(projectId, mainFileId, 'E2E_AFTER_COMPILE');
    await waitUntil(async () => {
      const r = await collabApi(tokens.alice, '/api/projects/' + projectId + '/compiles');
      return r.json.jobs[0].stale === true;
    }, 8000, 'stale job after edit');
    return 'pdf ' + latest.pdfSize + ' bytes, job ' + latest.id + '; stale after edit';
  });

  await check('viewer: carol added as viewer opens project, sees read-only banner; cannot change source via API', async () => {
    const add = await collabApi(tokens.alice, '/api/projects/' + projectId + '/members', { method: 'POST', body: { username: 'carol', role: 'viewer' } });
    assert(add.status === 201, 'add carol: ' + add.text.slice(0, 200));
    await login(pageC, 'carol', stackC.baseUrl);
    await openCollab(pageC);
    await pageC.getByTestId('collab-project-list').waitFor({ timeout: 18000 });
    const item = pageC.locator('[data-testid="collab-project-item"]', { hasText: 'Collab E2E Paper' }).first();
    await item.waitFor({ timeout: 12000 });
    await item.click();
    await pageC.getByTestId('collab-file-tree').waitFor({ timeout: 15000 });
    await openFile(pageC, 'main.tex');
    await pageC.getByTestId('collab-editor').waitFor({ timeout: 15000 });
    await pageC.waitForTimeout(900);
    assert((await pageC.getByTestId('collab-readonly-banner').count()) >= 1, 'readonly banner missing');
    const before = await getFileText(projectId, mainFileId);
    const denied = await collabApi(tokens.carol, '/api/projects/' + projectId + '/files/' + mainFileId + '/patch', { method: 'POST', body: { baseTextHash: 'x', start: 0, end: 0, expectedText: '', newText: 'VIEWER' } });
    assert(denied.status === 403, 'viewer patch expected 403 got ' + denied.status);
    assert((await getFileText(projectId, mainFileId)) === before, 'viewer changed text');
    await pageC.screenshot({ path: path.join(SHOTS, 'collab-e2e-07-viewer.png') });
    return 'readonly banner visible; API write 403; text unchanged';
  });

  await check('removal: owner removes bob; bob sees removed banner and keeps local text; API access revoked', async () => {
    const del = await collabApi(tokens.alice, '/api/projects/' + projectId + '/members/' + ids.bob, { method: 'DELETE' });
    assert(del.status === 200, 'remove bob: ' + del.text.slice(0, 200));
    await pageB.getByTestId('collab-removed-banner').waitFor({ timeout: 12000 });
    await pageB.waitForTimeout(500);
    const denied = await collabApi(tokens.bob, '/api/projects/' + projectId);
    assert(denied.status === 404, 'removed bob should get 404, got ' + denied.status);
    assert((await pageB.getByTestId('collab-local-export').count()) >= 1, 'local export button missing');
    await pageB.screenshot({ path: path.join(SHOTS, 'collab-e2e-08-removed.png') });
    return 'removed banner + local export; API 404';
  });

  await check('no unexpected console errors', async () => {
    const all = [...errors.A, ...errors.B, ...errors.C];
    assert(all.length === 0, all.slice(0, 4).join(' || '));
    return '0 unexpected errors';
  });

  await browser.close(); browser = null;
  console.log('\n=== Isolation verification ===');
  let allOk = true;
  for (const st of stacks) {
    const report = await finalizeIsolation({ stack: st, beforeSnapshot, requireSeedProjects: false });
    console.log(formatIsolationReport({ stack: st, beforeSnapshot, report }));
    if (!report.ok) { allOk = false; failed += 1; console.log('ISOLATION FAIL: ' + report.problems.join('; ')); }
  }
  stacks.length = 0;
  const report = { ok: allOk };
  const total = checks.length;
  console.log('\n============================================');
  console.log('COLLAB E2E RESULT: ' + (total - failed) + ' passed, ' + failed + ' failed');
  fs.writeFileSync(path.join(SHOTS, 'collab-e2e-report.json'), JSON.stringify({ passed: total - failed, failed, checks, isolation: report.ok, elapsedMs: Date.now() - startTs }, null, 2));
  return failed === 0 ? 0 : 1;
}

const startTs = Date.now();
let exitCode = 1;
try { exitCode = await main(); }
catch (error) { console.error('FATAL:', error instanceof Error ? error.stack || error.message : String(error)); fs.writeFileSync(path.join(SHOTS, 'collab-e2e-fatal.log'), (error && error.stack) || String(error)); exitCode = 1; }
finally {
  try { await browser?.close(); } catch { /* ignore */ }
  for (const st of stacks) { try { await st.stop(); } catch { /* ignore */ } }
  try { accountProc?.kill(); collabProc?.kill(); } catch { /* ignore */ }
  await sleep(500);
  try { if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); } catch { /* ignore */ }
  try { fs.writeFileSync(path.join(SHOTS, 'collab-e2e-serverlog.txt'), 'ACCOUNT:\n' + accountLog.slice(-3000) + '\n\nCOLLAB:\n' + collabLog.slice(-4000)); } catch { /* ignore */ }
}
process.exit(exitCode);
