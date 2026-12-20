#!/usr/bin/env node
/**
 * V0.5 account E2E — register / login / remember / change password / logout against
 * a real isolated EasyTex stack (preview build) and a real remote account service
 * process (server/account/remoteEntry.ts) backed by a temporary accounts file.
 *
 * Run: npm run build && npm run test:e2e:account
 * Isolation: temp dataDir + dedicated ports + temp account DB; repo .eastex is snapshotted.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import {
  ROOT,
  REPO_DATA_DIR,
  snapshotDir,
  summarizeSnapshot,
  finalizeIsolation,
  formatIsolationReport,
  startIsolatedStack,
  formatDuration,
} from './e2e-stack.mjs';

process.chdir(ROOT);
const SHOTS = path.join(ROOT, 'shots', 'account');
fs.mkdirSync(SHOTS, { recursive: true });

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(baseUrl + '/api/health', { signal: AbortSignal.timeout(1000) });
      if (res.ok) return true;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

const startedAt = Date.now();
let stack = null;
let remote = null;
let browser = null;
let remoteRoot = '';
let beforeSnapshot = null;
const checks = [];
let failed = 0;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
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

async function main() {
  const remotePort = await freePort();
  remoteRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'eastex-account-remote-'));
  const accountDataFile = path.join(remoteRoot, 'accounts.json');
  const outboxFile = path.join(remoteRoot, 'email-outbox.jsonl');
  remote = spawn(process.execPath, ['--import', 'tsx', 'server/account/remoteEntry.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(remotePort),
      DATA_FILE: accountDataFile,
      EASYTEX_ACCOUNT_EMAIL_OUTBOX: outboxFile,
      EASYTEX_ACCOUNT_EMAIL_CODE_COOLDOWN_SECONDS: '2',
      EASYTEX_ACCOUNT_EMAIL_CODE_TTL_SECONDS: '600',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let remoteLog = '';
  remote.stdout.on('data', (d) => { remoteLog += String(d); });
  remote.stderr.on('data', (d) => { remoteLog += String(d); });
  const remoteBase = 'http://127.0.0.1:' + remotePort;
  if (!(await waitForHealth(remoteBase, 20000))) throw new Error('remote account server did not become ready: ' + remoteLog.slice(-500));
  console.log('Remote account service ready at ' + remoteBase + ' (data: ' + accountDataFile + ', outbox: ' + outboxFile + ')');
  const readOutboxCode = (to, purpose) => {
    const lines = fs.existsSync(outboxFile) ? fs.readFileSync(outboxFile, 'utf8').trim().split('\n').filter(Boolean) : [];
    const messages = lines.map((line) => JSON.parse(line)).filter((m) => m.to === to && String(m.subject || '').includes(purpose === 'register' ? '注册' : '找回密码'));
    const message = messages[messages.length - 1];
    if (!message) throw new Error('no outbox email for ' + to + ' / ' + purpose);
    const match = String(message.text).match(/\b(\d{6})\b/);
    if (!match) throw new Error('no 6-digit code in outbox email');
    return match[1];
  };

  // Propagate the account configuration to the isolated EasyTex stack (service + preview).
  process.env.EASYTEX_REQUIRE_LOGIN = '1';
  process.env.EASYTEX_ACCOUNT_API_BASE = remoteBase;
  beforeSnapshot = snapshotDir(REPO_DATA_DIR);
  console.log('Repo data snapshot before: ' + summarizeSnapshot(beforeSnapshot));
  stack = await startIsolatedStack({ build: false, keep: false, requireSeedProjects: false });
  console.log('Isolated EasyTex stack ready at ' + stack.baseUrl);

  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 920 } });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    // Expected 401 responses from negative login/password tests surface as resource errors.
    if (/status of (400|401|409)/.test(m.text())) return;
    consoleErrors.push(m.text().slice(0, 200));
  });
  const suffix = Date.now().toString(36).slice(-6);
  const username = 'lin_' + suffix;
  const email = 'lin_' + suffix + '@example.test';
  const password = 'Anchor2026safe';
  const newPassword = 'NewAnchor2026';
  const resetNewPassword = 'ResetAnchor2026';

  await page.goto(stack.baseUrl + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);

  await check('login gate blocks the app until signed in', async () => {
    await page.getByTestId('auth-screen').waitFor({ timeout: 12000 });
    assert((await page.getByTestId('dashboard').count()) === 0, 'dashboard rendered before login');
    const text = await page.getByTestId('auth-screen').innerText();
    assert(text.includes('登录 EasyTex'), 'login title missing');
    assert((await page.getByTestId('auth-server').innerText()).includes(remoteBase), 'account server not shown');
    assert((await page.getByTestId('auth-unreachable').count()) === 0, 'server flagged unreachable');
    assert((await page.getByTestId('auth-forgot-password').count()) === 1, 'forgot-password email link missing');
    await page.screenshot({ path: path.join(SHOTS, 'account-login.png') });
    return 'auth screen visible; app not mounted; server=' + remoteBase;
  });

  await check('auth screen language toggle (zh ↔ en)', async () => {
    const before = await page.getByTestId('auth-title').innerText();
    await page.getByTestId('auth-lang-toggle').click();
    await page.waitForTimeout(350);
    const en = await page.getByTestId('auth-title').innerText();
    assert(before !== en && /EasyTex/.test(en), 'title did not switch');
    await page.getByTestId('auth-lang-toggle').click();
    await page.waitForTimeout(350);
    const zh = await page.getByTestId('auth-title').innerText();
    assert(zh.includes('登录'), 'did not switch back to zh');
    return before + ' -> ' + en + ' -> ' + zh;
  });

  await check('register validation rejects mismatch and weak passwords locally', async () => {
    await page.getByTestId('auth-tab-register').click();
    await page.waitForTimeout(250);
    await page.getByTestId('auth-username').fill(username);
    await page.getByTestId('auth-display-name').fill('Lin Chen');
    await page.getByTestId('auth-email').fill(email);
    await page.getByTestId('auth-email-code').fill('123456');
    await page.getByTestId('auth-password').fill(password);
    await page.getByTestId('auth-confirm-password').fill('Mismatch2026');
    await page.getByTestId('auth-submit').click();
    await page.waitForTimeout(300);
    assert((await page.getByTestId('auth-error').innerText()).includes('不一致'), 'mismatch error missing');
    await page.getByTestId('auth-password').fill('onlyletters');
    await page.getByTestId('auth-confirm-password').fill('onlyletters');
    await page.getByTestId('auth-submit').click();
    await page.waitForTimeout(300);
    assert((await page.getByTestId('auth-error').innerText()).includes('强度不足'), 'weak password error missing');
    await page.screenshot({ path: path.join(SHOTS, 'account-register-validation.png') });
    return 'email + code fields present; mismatch + weak-password validation';
  });

  await check('sends a 6-digit email code (outbox transport), shows cooldown and enforces it', async () => {
    await page.getByTestId('auth-password').fill(password);
    await page.getByTestId('auth-confirm-password').fill(password);
    await page.getByTestId('auth-send-code').click();
    await page.getByTestId('auth-code-message').waitFor({ timeout: 8000 });
    const message = await page.getByTestId('auth-code-message').innerText();
    assert(message.includes('验证码已发送'), 'code sent message missing: ' + message);
    const code = readOutboxCode(email, 'register');
    assert(/^\d{6}$/.test(code), 'outbox code is not 6 digits');
    assert((await page.getByTestId('auth-send-code').isDisabled()), 'resend button should be disabled during cooldown');
    const resendText = await page.getByTestId('auth-send-code').innerText();
    assert(resendText.includes('秒后重发'), 'cooldown text missing: ' + resendText);
    await page.getByTestId('auth-email-code').fill(code);
    return 'email ' + email + ' received code ' + code.slice(0, 2) + '****; cooldown=' + resendText.replace(/\s+/g, ' ');
  });

  await check('register with email code creates account and signs in', async () => {
    await page.getByTestId('auth-submit').click();
    await page.getByTestId('dashboard').waitFor({ timeout: 20000 });
    await page.waitForTimeout(1000);
    assert((await page.getByTestId('auth-screen').count()) === 0, 'auth screen still visible');
    await page.getByTestId('user-menu-button').click();
    await page.waitForTimeout(400);
    assert((await page.getByTestId('user-menu-name').innerText()) === 'Lin Chen', 'display name mismatch');
    assert((await page.getByTestId('user-menu-role').innerText()).includes('@' + username), 'username missing in menu');
    await page.screenshot({ path: path.join(SHOTS, 'account-signed-in.png') });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    return username + ' / Lin Chen / ' + email;
  });

  await check('session token stays server-side (not in DOM storage or cookies)', async () => {
    const storage = await page.evaluate(() => ({
      localStorageKeys: Object.keys(localStorage),
      sessionKeys: Object.keys(sessionStorage),
      cookie: document.cookie,
      html: document.documentElement.outerHTML,
    }));
    const all = JSON.stringify(storage.localStorageKeys) + JSON.stringify(storage.sessionKeys) + storage.cookie;
    assert(!/token|Bearer|passwordHash/i.test(all), 'token-like value in client storage: ' + all);
    assert(!/passwordHash|scrypt\$/.test(storage.html), 'credential material in DOM');
    const sessionFile = path.join(stack.dataDir, 'account', 'session.json');
    assert(fs.existsSync(sessionFile), 'local session file missing');
    const saved = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
    assert(typeof saved.token === 'string' && saved.token.length > 30, 'session file token invalid');
    assert(!storage.html.includes(saved.token), 'remote token leaked into DOM');
    return 'local session file only; no token in localStorage/sessionStorage/cookie/DOM';
  });

  await check('reload keeps the session (remember me)', async () => {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1600);
    await page.getByTestId('dashboard').waitFor({ timeout: 12000 });
    assert((await page.getByTestId('auth-screen').count()) === 0, 'auth screen shown after reload');
    return 'dashboard restored without login';
  });

  await check('change password modal validates current password and updates password', async () => {
    await page.getByTestId('user-menu-button').click();
    await page.waitForTimeout(350);
    await page.getByTestId('menu-user-password').click();
    await page.getByTestId('change-password-modal').waitFor({ timeout: 5000 });
    await page.getByTestId('current-password-input').fill('WrongPass123');
    await page.getByTestId('new-password-input').fill(newPassword);
    await page.getByTestId('confirm-new-password-input').fill(newPassword);
    await page.getByTestId('change-password-submit').click();
    await page.getByTestId('change-password-error').waitFor({ timeout: 6000 });
    assert((await page.getByTestId('change-password-error').innerText()).includes('不正确'), 'wrong current password not rejected');
    await page.getByTestId('current-password-input').fill(password);
    await page.getByTestId('change-password-submit').click();
    await page.getByTestId('change-password-success').waitFor({ timeout: 8000 });
    const success = await page.getByTestId('change-password-success').innerText();
    assert(success.includes('密码已更新'), 'success message missing');
    await page.screenshot({ path: path.join(SHOTS, 'account-password-changed.png') });
    await page.getByTestId('change-password-done').click();
    await page.waitForTimeout(350);
    return success;
  });

  await check('logout returns to login screen and clears the local session', async () => {
    await page.getByTestId('user-menu-button').click();
    await page.waitForTimeout(350);
    await page.getByTestId('menu-user-logout').click();
    await page.getByTestId('auth-screen').waitFor({ timeout: 10000 });
    await page.waitForTimeout(700);
    const sessionFile = path.join(stack.dataDir, 'account', 'session.json');
    assert(!fs.existsSync(sessionFile), 'session file was not removed on logout');
    return 'auth screen shown; session file removed';
  });

  await check('old password rejected, new password signs in after logout', async () => {
    await page.getByTestId('auth-username').fill(username);
    await page.getByTestId('auth-password').fill(password);
    await page.getByTestId('auth-submit').click();
    await page.getByTestId('auth-error').waitFor({ timeout: 8000 });
    assert((await page.getByTestId('auth-error').innerText()).includes('不正确'), 'old password unexpectedly accepted');
    await page.getByTestId('auth-password').fill(newPassword);
    await page.getByTestId('auth-submit').click();
    await page.getByTestId('dashboard').waitFor({ timeout: 15000 });
    await page.waitForTimeout(800);
    return 'old password 401; new password signed in';
  });

  await check('forgot-password flow resets via email code and signs in with the new password', async () => {
    await page.getByTestId('user-menu-button').click();
    await page.waitForTimeout(300);
    await page.getByTestId('menu-user-logout').click();
    await page.getByTestId('auth-screen').waitFor({ timeout: 10000 });
    await page.waitForTimeout(500);
    await page.getByTestId('auth-forgot-password').click();
    await page.waitForTimeout(350);
    assert((await page.getByTestId('auth-title').innerText()).includes('找回密码'), 'reset title missing');
    await page.getByTestId('auth-email').fill(email);
    await page.waitForTimeout(2200); // allow the E2E 2-second resend cooldown from the registration email to expire
    await page.getByTestId('auth-send-code').click();
    await page.getByTestId('auth-code-message').waitFor({ timeout: 8000 });
    assert((await page.getByTestId('auth-code-message').innerText()).includes('如果该邮箱已注册'), 'generic reset message missing');
    const resetCode = readOutboxCode(email, 'reset');
    await page.getByTestId('auth-email-code').fill(resetCode);
    await page.getByTestId('auth-password').fill('WeakPass');
    await page.getByTestId('auth-confirm-password').fill('WeakPass');
    await page.getByTestId('auth-submit').click();
    await page.waitForTimeout(300);
    assert((await page.getByTestId('auth-error').count()) === 1, 'weak reset password accepted locally');
    await page.getByTestId('auth-password').fill(resetNewPassword);
    await page.getByTestId('auth-confirm-password').fill(resetNewPassword);
    await page.getByTestId('auth-submit').click();
    await page.getByTestId('auth-success').waitFor({ timeout: 10000 });
    assert((await page.getByTestId('auth-success').innerText()).includes('密码已重置'), 'reset success missing');
    await page.getByTestId('auth-username').fill(username);
    await page.getByTestId('auth-password').fill(resetNewPassword);
    await page.getByTestId('auth-submit').click();
    await page.getByTestId('dashboard').waitFor({ timeout: 20000 });
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(SHOTS, 'account-reset-success.png') });
    return 'email code reset → new password signed in';
  });

  await check('duplicate registration is rejected after email verification', async () => {
    await page.getByTestId('user-menu-button').click();
    await page.waitForTimeout(300);
    await page.getByTestId('menu-user-logout').click();
    await page.getByTestId('auth-screen').waitFor({ timeout: 10000 });
    await page.waitForTimeout(500);
    await page.getByTestId('auth-tab-register').click();
    await page.getByTestId('auth-username').fill(username);
    await page.getByTestId('auth-display-name').fill('Duplicate');
    const otherEmail = 'other_' + suffix + '@example.test';
    await page.getByTestId('auth-email').fill(otherEmail);
    await page.getByTestId('auth-send-code').click();
    await page.getByTestId('auth-code-message').waitFor({ timeout: 8000 });
    await page.getByTestId('auth-email-code').fill(readOutboxCode(otherEmail, 'register'));
    await page.getByTestId('auth-password').fill(password);
    await page.getByTestId('auth-confirm-password').fill(password);
    await page.getByTestId('auth-submit').click();
    await page.getByTestId('auth-error').waitFor({ timeout: 8000 });
    assert((await page.getByTestId('auth-error').innerText()).includes('已被注册'), 'duplicate username error missing');
    return 'username-taken shown after valid email code';
  });

  await check('no unexpected console errors', async () => {
    assert(consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' || '));
    return '0 unexpected errors';
  });

  await browser.close();
  browser = null;

  // Account data sanity: hashed passwords/codes, no plaintext, verified email present.
  const rawDb = fs.readFileSync(accountDataFile, 'utf8');
  await check('server account DB stores hashed passwords, hashed email codes and the verified email', async () => {
    assert(rawDb.includes('scrypt$'), 'scrypt hash missing');
    assert(!rawDb.includes(password) && !rawDb.includes(newPassword) && !rawDb.includes(resetNewPassword), 'plaintext password found in account DB');
    assert(!/"code"\s*:/.test(rawDb), 'raw CAPTCHA-style code field found in account DB');
    const db = JSON.parse(rawDb);
    assert(db.users.length === 1, 'expected 1 account, got ' + db.users.length);
    assert(db.users[0].email === email && db.users[0].emailVerifiedAt, 'verified email missing from account');
    assert(Array.isArray(db.sessions) && db.sessions.every((s) => typeof s.tokenHash === 'string' && s.tokenHash.length === 64), 'session hashes missing');
    assert(Array.isArray(db.emailCodes), 'emailCodes missing');
    assert(db.emailCodes.every((c) => typeof c.codeHash === 'string' && c.codeHash.startsWith('scrypt$')), 'email code is not hashed');
    return 'users=1, email=' + email + ', scrypt password + ' + db.emailCodes.length + ' email-code hash(es), sessions=' + db.sessions.length;
  });

  const stackRef = stack;
  const report = await finalizeIsolation({ stack: stackRef, beforeSnapshot, requireSeedProjects: false });
  stack = null;
  console.log('\n=== Isolation verification ===');
  console.log(formatIsolationReport({ stack: stackRef, beforeSnapshot, report }));
  console.log('Repo .eastex unchanged during run: ' + (beforeSnapshot.fingerprint === snapshotDir(REPO_DATA_DIR).fingerprint ? 'YES' : 'NO'));
  console.log('Account DB temp dir: ' + remoteRoot + ' (cleaned after run)');
  if (!report.ok) {
    failed += 1;
    console.log('ISOLATION RESULT: FAIL — ' + report.problems.join('; '));
  } else {
    console.log('ISOLATION RESULT: PASS — temp data used and cleaned; repo .eastex untouched');
  }

  const total = checks.length;
  console.log('\n============================================');
  console.log('ACCOUNT E2E RESULT: ' + (total - failed) + ' passed, ' + failed + ' failed');
  console.log('Total elapsed: ' + formatDuration(Date.now() - startedAt));
  fs.writeFileSync(path.join(SHOTS, 'account-e2e-report.json'), JSON.stringify({ passed: total - failed, failed, checks, elapsedMs: Date.now() - startedAt, isolation: report.ok }, null, 2));
  return failed === 0 ? 0 : 1;
}

let exitCode = 1;
try {
  exitCode = await main();
} catch (error) {
  console.error('FATAL:', error instanceof Error ? error.stack || error.message : String(error));
  exitCode = 1;
} finally {
  try { await browser?.close(); } catch { /* ignore */ }
  try { remote?.kill(); } catch { /* ignore */ }
  try { if (remoteRoot) fs.rmSync(remoteRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* ignore */ }
  try { if (stack) await stack.stop(); } catch { /* ignore */ }
}
process.exit(exitCode);
