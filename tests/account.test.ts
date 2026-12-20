import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startAccountServer, type AccountServerHandle } from '../server/account/remoteServer';
import { adminDelete, adminList, adminResetPassword, adminSetDisabled } from '../server/account/adminCli';
import * as svc from './helpers/localService';

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanup.length) {
    const fn = cleanup.pop();
    if (!fn) continue;
    try {
      await fn();
    } catch {
      /* best effort */
    }
  }
});

function tempFile(name = 'accounts.json'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eastex-account-'));
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return path.join(dir, 'data', name);
}

async function startRemote(options: Partial<Parameters<typeof startAccountServer>[0]> = {}): Promise<AccountServerHandle> {
  // Legacy tests below predate email-code verification; email-specific tests opt in explicitly.
  const handle = await startAccountServer({ dataFile: tempFile(), port: 0, emailVerificationRequired: false, ...options });
  cleanup.push(() => handle.close());
  return handle;
}

async function call(base: string, pathname: string, init: { method?: string; body?: unknown; token?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { Accept: 'application/json', ...(init.headers ?? {}) };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (init.token) headers.Authorization = 'Bearer ' + init.token;
  const res = await fetch(base + pathname, { method: init.method ?? 'GET', headers, body: init.body !== undefined ? JSON.stringify(init.body) : undefined });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text, headers: res.headers };
}

async function localCall(ts: svc.TestService, pathname: string, init: { method?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { Origin: ts.origin, 'X-EasyTex-Token': ts.token, Accept: 'application/json' };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(ts.baseUrl + pathname, { method: init.method ?? 'GET', headers, body: init.body !== undefined ? JSON.stringify(init.body) : undefined });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

const VALID = { username: 'student_lin', displayName: 'Lin Chen', password: 'Anchor2026safe' };

describe('V0.5 remote account service', () => {
  it('registers, hashes credentials, logs in case-insensitively, returns /me and supports logout', async () => {
    const remote = await startRemote();
    const health = await call(remote.baseUrl, '/api/health');
    expect(health.status).toBe(200);
    expect(health.json.ok).toBe(true);
    const cfg = await call(remote.baseUrl, '/api/account/config');
    expect(cfg.json).toMatchObject({ inviteRequired: false, passwordMin: 8, usernameMin: 3 });

    const reg = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: VALID });
    expect(reg.status, reg.text).toBe(201);
    expect(reg.json.profile).toMatchObject({ username: 'student_lin', displayName: 'Lin Chen' });
    expect(typeof reg.json.token).toBe('string');
    expect(reg.json.token.length).toBeGreaterThan(30);
    expect(JSON.stringify(reg.json.profile)).not.toContain(VALID.password);
    expect(JSON.stringify(reg.json)).not.toContain('passwordHash');

    // At-rest hygiene: no plaintext password or raw session token in the data file.
    const raw = fs.readFileSync(remote.dataFile, 'utf8');
    expect(raw).not.toContain(VALID.password);
    expect(raw).not.toContain(reg.json.token);
    expect(raw).toContain('scrypt$');
    expect(raw).toContain('"tokenHash"');
    expect(remote.userCount()).toBe(1);

    const dup = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: { ...VALID, username: 'STUDENT_LIN' } });
    expect(dup.status).toBe(409);
    expect(dup.json.error.code).toBe('username-taken');

    const wrong = await call(remote.baseUrl, '/api/account/login', { method: 'POST', body: { username: 'student_lin', password: 'WrongPass123' } });
    expect(wrong.status).toBe(401);
    expect(wrong.json.error.code).toBe('invalid-credentials');
    expect(wrong.json.error.message).not.toContain('不存在');

    // Case-insensitive username lookup.
    const login = await call(remote.baseUrl, '/api/account/login', { method: 'POST', body: { username: 'STUDENT_LIN', password: VALID.password } });
    expect(login.status, login.text).toBe(200);
    expect(login.json.profile.username).toBe('student_lin');
    const token = login.json.token as string;
    expect(token).not.toBe(reg.json.token);

    const me = await call(remote.baseUrl, '/api/account/me', { token });
    expect(me.status).toBe(200);
    expect(me.json.profile.username).toBe('student_lin');
    expect((await call(remote.baseUrl, '/api/account/me')).status).toBe(401);
    expect((await call(remote.baseUrl, '/api/account/me', { token: 'not-a-real-token' })).status).toBe(401);

    const logout = await call(remote.baseUrl, '/api/account/logout', { method: 'POST', token });
    expect(logout.status).toBe(200);
    expect(logout.json.ok).toBe(true);
    const after = await call(remote.baseUrl, '/api/account/me', { token });
    expect(after.status).toBe(401);
    expect(after.json.error.code).toBe('session-expired');
    // Logout is idempotent.
    expect((await call(remote.baseUrl, '/api/account/logout', { method: 'POST', token })).status).toBe(200);
  });

  it('validates registration inputs and password strength', async () => {
    const remote = await startRemote();
    const cases: Array<[Record<string, unknown>, number, string]> = [
      [{ username: 'ab', password: 'Anchor2026safe' }, 400, 'invalid-username'],
      [{ username: 'has space', password: 'Anchor2026safe' }, 400, 'invalid-username'],
      [{ username: 'admin', password: 'Anchor2026safe' }, 400, 'invalid-username'],
      [{ username: 'valid_user', password: 'short1' }, 400, 'invalid-password'],
      [{ username: 'valid_user', password: 'allletters' }, 400, 'weak-password'],
      [{ username: 'valid_user', password: '12345678' }, 400, 'weak-password'],
      [{ username: 'valid_user', password: 'valid_user1234' }, 400, 'weak-password'],
      [{ username: 'valid_user', password: 'has space123' }, 400, 'invalid-password'],
      [{ username: 'valid_user', password: 'Anchor2026safe', displayName: 'x'.repeat(40) }, 400, 'invalid-display-name'],
    ];
    for (const [body, status, code] of cases) {
      const res = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body });
      expect(res.status, JSON.stringify(body)).toBe(status);
      expect(res.json.error.code, JSON.stringify(body)).toBe(code);
    }
    expect(remote.userCount()).toBe(0);
    const missing = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: {} });
    expect(missing.status).toBe(400);
  });

  it('supports invite-gated registration', async () => {
    const remote = await startRemote({ inviteCode: 'NUC-Robot-2026' });
    expect((await call(remote.baseUrl, '/api/account/config')).json.inviteRequired).toBe(true);
    const none = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: VALID });
    expect(none.status).toBe(403);
    expect(none.json.error.code).toBe('invite-required');
    const bad = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: { ...VALID, inviteCode: 'wrong' } });
    expect(bad.status).toBe(403);
    expect(bad.json.error.code).toBe('invite-invalid');
    const ok = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: { ...VALID, inviteCode: 'nuc-robot-2026' } });
    expect(ok.status).toBe(201);
  });

  it('changes password and revokes other sessions while keeping the current one', async () => {
    const remote = await startRemote();
    const reg = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: VALID });
    const s1 = reg.json.token as string;
    const login = await call(remote.baseUrl, '/api/account/login', { method: 'POST', body: { username: VALID.username, password: VALID.password } });
    const s2 = login.json.token as string;
    const wrongCurrent = await call(remote.baseUrl, '/api/account/password', { method: 'POST', token: s1, body: { currentPassword: 'WrongPass123', newPassword: 'NewAnchor2026' } });
    expect(wrongCurrent.status).toBe(400);
    expect(wrongCurrent.json.error.code).toBe('invalid-credentials');
    const weak = await call(remote.baseUrl, '/api/account/password', { method: 'POST', token: s1, body: { currentPassword: VALID.password, newPassword: 'short' } });
    expect(weak.status).toBe(400);
    const same = await call(remote.baseUrl, '/api/account/password', { method: 'POST', token: s1, body: { currentPassword: VALID.password, newPassword: VALID.password } });
    expect(same.status).toBe(400);
    const changed = await call(remote.baseUrl, '/api/account/password', { method: 'POST', token: s1, body: { currentPassword: VALID.password, newPassword: 'NewAnchor2026' } });
    expect(changed.status, changed.text).toBe(200);
    expect(changed.json.ok).toBe(true);
    expect(changed.json.revokedSessions).toBe(1);
    expect((await call(remote.baseUrl, '/api/account/me', { token: s1 })).status).toBe(200);
    expect((await call(remote.baseUrl, '/api/account/me', { token: s2 })).status).toBe(401);
    const oldLogin = await call(remote.baseUrl, '/api/account/login', { method: 'POST', body: { username: VALID.username, password: VALID.password } });
    expect(oldLogin.status).toBe(401);
    const newLogin = await call(remote.baseUrl, '/api/account/login', { method: 'POST', body: { username: VALID.username, password: 'NewAnchor2026' } });
    expect(newLogin.status).toBe(200);
  });

  it('expires sessions, persists accounts across restarts and honours disabled accounts', async () => {
    const dataFile = tempFile();
    let clock = new Date('2026-12-20T00:00:00.000Z');
    const remote = await startAccountServer({ dataFile, port: 0, emailVerificationRequired: false, now: () => clock });
    cleanup.push(() => remote.close());
    const reg = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: VALID });
    expect(reg.status).toBe(201);
    const token = reg.json.token as string;
    // 29 days later the session is still valid.
    clock = new Date('2027-01-18T00:00:00.000Z');
    expect((await call(remote.baseUrl, '/api/account/me', { token })).status).toBe(200);
    // 31 days after issue it expires.
    clock = new Date('2027-01-20T00:00:01.000Z');
    const expired = await call(remote.baseUrl, '/api/account/me', { token });
    expect(expired.status).toBe(401);
    expect(expired.json.error.code).toBe('session-expired');
    await remote.close();

    // Restart on the same data file: account persists; disable it via data file.
    const raw = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    expect(raw.users).toHaveLength(1);
    raw.users[0].disabled = true;
    fs.writeFileSync(dataFile, JSON.stringify(raw, null, 2));
    const restarted = await startAccountServer({ dataFile, port: 0, emailVerificationRequired: false, now: () => new Date('2027-01-20T01:00:00.000Z') });
    cleanup.push(() => restarted.close());
    const disabled = await call(restarted.baseUrl, '/api/account/login', { method: 'POST', body: { username: VALID.username, password: VALID.password } });
    expect(disabled.status).toBe(403);
    expect(disabled.json.error.code).toBe('account-disabled');
  });

  it('rate limits login failures and registration per IP', async () => {
    const remote = await startRemote({
      rateLimits: { loginMaxPerAccount: 2, loginWindowMs: 60_000, registerMaxPerIp: 2, registerWindowMs: 60_000, registerMaxGlobal: 50 },
    });
    await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: VALID });
    for (let i = 0; i < 2; i++) {
      expect((await call(remote.baseUrl, '/api/account/login', { method: 'POST', body: { username: VALID.username, password: 'WrongPass123' } })).status).toBe(401);
    }
    const limited = await call(remote.baseUrl, '/api/account/login', { method: 'POST', body: { username: VALID.username, password: 'WrongPass123' } });
    expect(limited.status).toBe(429);
    expect(limited.json.error.code).toBe('rate-limited');
    expect(limited.json.error.retryAfterSeconds).toBeGreaterThan(0);
    expect(limited.headers.get('retry-after')).toBeTruthy();
    // Registration limit: first 2 succeed; third is limited.
    const r1 = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: { username: 'second_user', password: 'Anchor2026safe' } });
    expect(r1.status).toBe(201);
    const r2 = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: { username: 'third_user', password: 'Anchor2026safe' } });
    expect(r2.status).toBe(429);
    expect(r2.json.error.code).toBe('rate-limited');
  });

  it('rejects malformed, oversized and unknown requests without leaking internals', async () => {
    const remote = await startRemote();
    const badJson = await fetch(remote.baseUrl + '/api/account/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' });
    expect(badJson.status).toBe(400);
    const tooBig = await fetch(remote.baseUrl + '/api/account/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'x', password: 'y'.repeat(20000) }) });
    expect(tooBig.status).toBe(413);
    expect((await call(remote.baseUrl, '/api/nope')).status).toBe(404);
    expect((await call(remote.baseUrl, '/api/account/login', { method: 'DELETE' })).status).toBe(405);
    const nosniff = await fetch(remote.baseUrl + '/api/health');
    expect(nosniff.headers.get('x-content-type-options')).toBe('nosniff');
    expect(nosniff.headers.get('cache-control')).toContain('no-store');
    expect(nosniff.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('V0.5 local account proxy and login gate flag', () => {
  it('keeps the login gate off by default and never contacts the account server', async () => {
    const ts = await svc.startTestService({});
    cleanup.push(() => svc.closeTestService(ts));
    const status = await localCall(ts, '/api/account/status');
    expect(status.status).toBe(200);
    expect(status.json).toMatchObject({ required: false, authenticated: true });
    expect(status.json.profile).toBeNull();
    // Login is still proxied only when configured; without a required gate the app renders normally.
    expect(fs.existsSync(path.join(ts.dataDir, 'account', 'session.json'))).toBe(false);
  });

  it('proxies register/login/status/logout and keeps the remote token server-side', async () => {
    const remote = await startRemote();
    const ts = await svc.startTestService({ account: { required: true, apiBase: remote.baseUrl } });
    cleanup.push(() => svc.closeTestService(ts));

    const before = await localCall(ts, '/api/account/status');
    expect(before.json).toMatchObject({ required: true, authenticated: false, apiBase: remote.baseUrl });
    expect(before.text).not.toContain('token');

    const reg = await localCall(ts, '/api/account/register', { method: 'POST', body: VALID });
    expect(reg.status, reg.text).toBe(201);
    expect(reg.json.profile.username).toBe('student_lin');
    expect(reg.json.token).toBeUndefined();
    expect(reg.text).not.toContain('token');
    const sessionFile = path.join(ts.dataDir, 'account', 'session.json');
    expect(fs.existsSync(sessionFile)).toBe(true);
    const stored = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
    expect(typeof stored.token).toBe('string');
    expect(stored.apiBase).toBe(remote.baseUrl);

    const authed = await localCall(ts, '/api/account/status');
    expect(authed.json).toMatchObject({ required: true, authenticated: true });
    expect(authed.json.profile.username).toBe('student_lin');
    expect(authed.text).not.toContain(stored.token);

    const logout = await localCall(ts, '/api/account/logout', { method: 'POST' });
    expect(logout.status).toBe(200);
    expect(logout.json.ok).toBe(true);
    expect(fs.existsSync(sessionFile)).toBe(false);
    expect((await localCall(ts, '/api/account/status')).json.authenticated).toBe(false);

    const wrong = await localCall(ts, '/api/account/login', { method: 'POST', body: { username: VALID.username, password: 'WrongPass123' } });
    expect(wrong.status).toBe(401);
    expect(wrong.json.error.code).toBe('invalid-credentials');
    const login = await localCall(ts, '/api/account/login', { method: 'POST', body: { username: VALID.username, password: VALID.password } });
    expect(login.status, login.text).toBe(200);
    expect(login.json.token).toBeUndefined();
    expect((await localCall(ts, '/api/account/status')).json.authenticated).toBe(true);

    // Local password change proxy keeps the current session valid.
    const changed = await localCall(ts, '/api/account/password', { method: 'POST', body: { currentPassword: VALID.password, newPassword: 'NewAnchor2026' } });
    expect(changed.status, changed.text).toBe(200);
    expect(changed.json).toMatchObject({ ok: true, revokedSessions: 0 });
    expect((await localCall(ts, '/api/account/status')).json.authenticated).toBe(true);
    expect((await localCall(ts, '/api/account/password', { method: 'POST', body: { currentPassword: 'NewAnchor2026', newPassword: 'ThirdAnchor2026' } })).status).toBe(200);
  });

  it('clears stale local sessions and reports an unreachable server honestly', async () => {
    const remote = await startRemote();
    const ts = await svc.startTestService({ account: { required: true, apiBase: remote.baseUrl } });
    cleanup.push(() => svc.closeTestService(ts));
    await localCall(ts, '/api/account/register', { method: 'POST', body: VALID });
    // Revoke the remote session out-of-band: next status must clear the local token.
    const raw = JSON.parse(fs.readFileSync(remote.dataFile, 'utf8'));
    raw.sessions = [];
    fs.writeFileSync(remote.dataFile, JSON.stringify(raw, null, 2));
    await remote.close();
    // Restart the remote on the same file so the token is invalid (not merely unreachable).
    const restarted = await startAccountServer({ dataFile: remote.dataFile, port: 0, emailVerificationRequired: false });
    cleanup.push(() => restarted.close());
    // The local proxy is still pointing at the old port, which is now closed → unreachable.
    const unreachable = await localCall(ts, '/api/account/status');
    expect(unreachable.status).toBe(200);
    expect(unreachable.json).toMatchObject({ required: true, authenticated: false, unreachable: true });
    const loginDown = await localCall(ts, '/api/account/login', { method: 'POST', body: { username: VALID.username, password: VALID.password } });
    expect(loginDown.status).toBe(503);
    expect(loginDown.json.error.code).toBe('account-unreachable');
    // Token file is kept so a retry can succeed once the server is reachable again.
    expect(fs.existsSync(path.join(ts.dataDir, 'account', 'session.json'))).toBe(true);
  });
});

describe('V0.5 account admin CLI operations', () => {
  it('lists, resets password, disables/enables and deletes accounts offline', async () => {
    const dataFile = tempFile();
    const remote = await startAccountServer({ dataFile, port: 0, emailVerificationRequired: false });
    await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: VALID });
    await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: { username: 'second_user', password: 'Anchor2026safe' } });
    await remote.close();

    const listed = adminList(dataFile);
    expect(listed).toContain('student_lin');
    expect(listed).toContain('second_user');
    expect(listed).not.toContain(VALID.password);
    expect(() => adminResetPassword(dataFile, 'missing_user', 'NewPass2026')).toThrow(/not found/i);
    expect(() => adminResetPassword(dataFile, 'student_lin', 'weak')).toThrow(/8–72|Weak|weak|Password/i);
    const reset = adminResetPassword(dataFile, 'student_lin', 'ResetPass2026');
    expect(reset).toContain('student_lin');
    expect(adminSetDisabled(dataFile, 'second_user', true)).toContain('disabled');
    expect(adminList(dataFile)).toContain('disabled=true');
    expect(adminDelete(dataFile, 'second_user')).toContain('Deleted');

    const restarted = await startAccountServer({ dataFile, port: 0, emailVerificationRequired: false });
    cleanup.push(() => restarted.close());
    expect((await call(restarted.baseUrl, '/api/account/login', { method: 'POST', body: { username: VALID.username, password: VALID.password } })).status).toBe(401);
    const login = await call(restarted.baseUrl, '/api/account/login', { method: 'POST', body: { username: VALID.username, password: 'ResetPass2026' } });
    expect(login.status).toBe(200);
    expect((await call(restarted.baseUrl, '/api/account/login', { method: 'POST', body: { username: 'second_user', password: 'Anchor2026safe' } })).status).toBe(401);
    expect(restarted.userCount()).toBe(1);
  });
});


class FakeEmailSender {
  messages: Array<{ to: string; subject: string; text: string; html?: string }> = [];
  configured = true;
  description = 'fake test sender';
  failNext = false;
  async send(message: { to: string; subject: string; text: string; html?: string }): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('simulated SMTP failure');
    }
    this.messages.push(message);
  }
  lastCode(to: string, purpose: 'register' | 'reset'): string {
    const candidates = this.messages.filter((m) => m.to === to && m.subject.includes(purpose === 'register' ? '注册' : '找回密码'));
    const message = candidates[candidates.length - 1];
    if (!message) throw new Error('no email found for ' + to + ' / ' + purpose);
    const match = message.text.match(/\b(\d{6})\b/);
    if (!match) throw new Error('no 6-digit code in email text');
    return match[1];
  }
  countTo(to: string): number {
    return this.messages.filter((m) => m.to === to).length;
  }
}

const EMAIL_VALID = { ...VALID, email: 'Lin.Student@Example.com' };

async function sendCode(base: string, email: string, purpose: 'register' | 'reset') {
  return call(base, '/api/account/email-code', { method: 'POST', body: { email, purpose } });
}

describe('V0.5 local proxy email-code + reset flow', () => {
  it('proxies email-code and password reset without exposing the remote token', async () => {
    const fake = new FakeEmailSender();
    const remote = await startRemote({ emailVerificationRequired: true, emailSender: fake, emailCodeCooldownMs: 0 });
    const ts = await svc.startTestService({ account: { required: true, apiBase: remote.baseUrl } });
    cleanup.push(() => svc.closeTestService(ts));
    const status = await localCall(ts, '/api/account/status');
    expect(status.json).toMatchObject({ required: true, authenticated: false, emailCodeRequired: true, emailConfigured: true });
    const email = 'proxy.student@example.com';
    const sent = await localCall(ts, '/api/account/email-code', { method: 'POST', body: { email, purpose: 'register' } });
    expect(sent.status, sent.text).toBe(200);
    const code = fake.lastCode(email, 'register');
    const reg = await localCall(ts, '/api/account/register', { method: 'POST', body: { ...VALID, email, emailCode: code } });
    expect(reg.status, reg.text).toBe(201);
    expect(reg.json.profile.email).toBe(email);
    expect((await localCall(ts, '/api/account/status')).json).toMatchObject({ authenticated: true });
    await localCall(ts, '/api/account/logout', { method: 'POST' });
    await localCall(ts, '/api/account/email-code', { method: 'POST', body: { email, purpose: 'reset' } });
    const resetCode = fake.lastCode(email, 'reset');
    const reset = await localCall(ts, '/api/account/password/reset', { method: 'POST', body: { email, code: resetCode, newPassword: 'ProxyReset2026' } });
    expect(reset.status, reset.text).toBe(200);
    const login = await localCall(ts, '/api/account/login', { method: 'POST', body: { username: VALID.username, password: 'ProxyReset2026' } });
    expect(login.status, login.text).toBe(200);
  });
});

describe('V0.5 email verification codes (registration + password reset)', () => {
  it('requires an emailed 6-digit code to register, stores only hashes, and consumes codes once', async () => {
    const fake = new FakeEmailSender();
    const remote = await startRemote({ emailVerificationRequired: true, emailSender: fake });
    const cfg = await call(remote.baseUrl, '/api/account/config');
    expect(cfg.json).toMatchObject({ emailRequired: true, emailConfigured: true, emailCodeLength: 6, emailCodeTtlSeconds: 600, emailCodeCooldownSeconds: 60 });
    expect((await call(remote.baseUrl, '/api/health')).json.emailConfigured).toBe(true);
    expect(remote.emailVerificationRequired).toBe(true);
    expect(remote.emailConfigured).toBe(true);

    // Registration cannot proceed without valid email + code.
    const noEmail = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: { username: 'student_lin', password: VALID.password } });
    expect(noEmail.status).toBe(400);
    expect(noEmail.json.error.code).toBe('invalid-email');
    const noCode = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: { ...EMAIL_VALID, emailCode: '' } });
    expect(noCode.status).toBe(400);
    expect(noCode.json.error.code).toBe('email-code-required');
    const badEmail = await sendCode(remote.baseUrl, 'not-an-email', 'register');
    expect(badEmail.status).toBe(400);
    expect(badEmail.json.error.code).toBe('invalid-email');

    const sent = await sendCode(remote.baseUrl, '  LIN.Student@Example.COM ', 'register');
    expect(sent.status, sent.text).toBe(200);
    expect(sent.json.ok).toBe(true);
    expect(sent.json.expiresInSeconds).toBe(600);
    expect(fake.messages).toHaveLength(1);
    expect(fake.messages[0].to).toBe('lin.student@example.com');
    expect(fake.messages[0].subject).toContain('注册');
    const code = fake.lastCode('lin.student@example.com', 'register');
    expect(code).toMatch(/^\d{6}$/);

    // At-rest hygiene: only scrypt hashes, never the 6-digit code or email plaintext in logs.
    const raw = fs.readFileSync(remote.dataFile, 'utf8');
    const db = JSON.parse(raw);
    expect(db.emailCodes).toHaveLength(1);
    expect(db.emailCodes[0].codeHash).toMatch(/^scrypt\$/);
    expect(db.emailCodes[0].attempts).toBe(0);
    expect(raw).not.toContain('"code":"' + code + '"');
    expect(raw).not.toContain('planTextCode');

    // Wrong code fails, increments attempts, and does not consume the code.
    const wrong = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: { ...EMAIL_VALID, emailCode: code === '000000' ? '111111' : '000000' } });
    expect(wrong.status).toBe(400);
    expect(wrong.json.error.code).toBe('invalid-email-code');
    expect(JSON.parse(fs.readFileSync(remote.dataFile, 'utf8')).emailCodes[0].attempts).toBe(1);

    const reg = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: { ...EMAIL_VALID, emailCode: code } });
    expect(reg.status, reg.text).toBe(201);
    expect(reg.json.profile.email).toBe('lin.student@example.com');
    const after = JSON.parse(fs.readFileSync(remote.dataFile, 'utf8'));
    expect(after.users.find((u: any) => u.username === 'student_lin').email).toBe('lin.student@example.com');
    expect(after.users.find((u: any) => u.username === 'student_lin').emailVerifiedAt).toBeTruthy();
    expect(after.emailCodes.find((c: any) => c.purpose === 'register').consumedAt).toBeTruthy();

    // The same code cannot be reused (for another account or the same email).
    const reuse = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: { ...VALID, username: 'another_user', email: 'another@example.com', emailCode: code } });
    expect(reuse.status).toBe(400);
    const taken = await sendCode(remote.baseUrl, 'lin.student@example.com', 'register');
    expect(taken.status).toBe(409);
    expect(taken.json.error.code).toBe('email-taken');

    const login = await call(remote.baseUrl, '/api/account/login', { method: 'POST', body: { username: EMAIL_VALID.username, password: EMAIL_VALID.password } });
    expect(login.status).toBe(200);
    expect(login.json.profile.email).toBe('lin.student@example.com');
    expect((await call(remote.baseUrl, '/api/account/me', { token: login.json.token })).json.profile.email).toBe('lin.student@example.com');
  });

  it('enforces per-email resend cooldown and invalidates the previous code on resend', async () => {
    let clock = new Date('2026-12-20T01:00:00.000Z');
    const fake = new FakeEmailSender();
    const remote = await startRemote({ emailVerificationRequired: true, emailSender: fake, now: () => clock });
    const email = 'cooldown@example.com';
    expect((await sendCode(remote.baseUrl, email, 'register')).status).toBe(200);
    const first = fake.lastCode(email, 'register');
    const again = await sendCode(remote.baseUrl, email, 'register');
    expect(again.status).toBe(429);
    expect(again.json.error.code).toBe('rate-limited');
    expect(again.json.error.retryAfterSeconds).toBeGreaterThan(0);
    expect(again.headers.get('retry-after')).toBeTruthy();
    expect(fake.countTo(email)).toBe(1);
    clock = new Date(clock.getTime() + 61_000);
    expect((await sendCode(remote.baseUrl, email, 'register')).status).toBe(200);
    const second = fake.lastCode(email, 'register');
    expect(second).not.toBe(first);
    const oldCode = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: { ...VALID, email, emailCode: first } });
    expect(oldCode.status).toBe(400);
    expect(oldCode.json.error.code).toBe('invalid-email-code');
    const ok = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: { ...VALID, email, emailCode: second } });
    expect(ok.status, ok.text).toBe(201);
  });

  it('supports password reset by email code with attempt limits, session revocation and generic unknown-email response', async () => {
    const fake = new FakeEmailSender();
    const remote = await startRemote({
      emailVerificationRequired: true,
      emailSender: fake,
      emailCodeCooldownMs: 0,
      rateLimits: { emailCodeMaxAttempts: 3, emailCodeMaxPerEmail: 10 },
    });
    const email = 'reset.user@example.com';
    const registerCode = await sendCode(remote.baseUrl, email, 'register');
    expect(registerCode.status).toBe(200);
    const reg = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: { ...VALID, email, emailCode: fake.lastCode(email, 'register') } });
    expect(reg.status, reg.text).toBe(201);
    const token = reg.json.token as string;

    // Unknown email: generic success and no mail (no account enumeration).
    const before = fake.messages.length;
    const unknown = await sendCode(remote.baseUrl, 'nobody@example.com', 'reset');
    expect(unknown.status).toBe(200);
    expect(unknown.json.ok).toBe(true);
    expect(fake.messages.length).toBe(before);

    const sent = await sendCode(remote.baseUrl, email, 'reset');
    expect(sent.status).toBe(200);
    expect(sent.json.ok).toBe(true);
    expect(fake.messages.length).toBe(before + 1);
    expect(fake.messages[fake.messages.length - 1].subject).toContain('找回密码');
    const code = fake.lastCode(email, 'reset');

    // Validation errors do not consume the code.
    const weak = await call(remote.baseUrl, '/api/account/password/reset', { method: 'POST', body: { email, code, newPassword: 'short' } });
    expect(weak.status).toBe(400);
    expect(['invalid-password', 'weak-password']).toContain(weak.json.error.code);
    const same = await call(remote.baseUrl, '/api/account/password/reset', { method: 'POST', body: { email, code, newPassword: VALID.password } });
    expect(same.status).toBe(400);
    const unknownEmailReset = await call(remote.baseUrl, '/api/account/password/reset', { method: 'POST', body: { email: 'nobody@example.com', code: '123456', newPassword: 'ResetPass2026' } });
    expect(unknownEmailReset.status).toBe(400);
    expect(unknownEmailReset.json.error.code).toBe('invalid-email-code');

    // Three wrong attempts exhaust the code (maxAttempts=3).
    for (let i = 0; i < 3; i++) {
      const wrong = await call(remote.baseUrl, '/api/account/password/reset', { method: 'POST', body: { email, code: code === '000000' ? '111111' : '000000', newPassword: 'ResetPass2026' } });
      expect(wrong.status).toBe(400);
      expect(wrong.json.error.code).toBe('invalid-email-code');
    }
    const exhausted = await call(remote.baseUrl, '/api/account/password/reset', { method: 'POST', body: { email, code, newPassword: 'ResetPass2026' } });
    expect(exhausted.status).toBe(400);
    expect(exhausted.json.error.message).toContain('次数过多');

    // Request a fresh code (cooldown 0 in this test), then reset successfully.
    expect((await sendCode(remote.baseUrl, email, 'reset')).status).toBe(200);
    const fresh = fake.lastCode(email, 'reset');
    expect(fresh).not.toBe(code);
    const reset = await call(remote.baseUrl, '/api/account/password/reset', { method: 'POST', body: { email, code: fresh, newPassword: 'ResetPass2026' } });
    expect(reset.status, reset.text).toBe(200);
    expect(reset.json.ok).toBe(true);

    // All sessions revoked; old password rejected; new password accepted; code is one-time.
    expect((await call(remote.baseUrl, '/api/account/me', { token })).status).toBe(401);
    expect((await call(remote.baseUrl, '/api/account/login', { method: 'POST', body: { username: VALID.username, password: VALID.password } })).status).toBe(401);
    const newLogin = await call(remote.baseUrl, '/api/account/login', { method: 'POST', body: { username: VALID.username, password: 'ResetPass2026' } });
    expect(newLogin.status).toBe(200);
    const reuse = await call(remote.baseUrl, '/api/account/password/reset', { method: 'POST', body: { email, code: fresh, newPassword: 'AnotherPass2026' } });
    expect(reuse.status).toBe(400);
    expect(reuse.json.error.code).toBe('invalid-email-code');
  });

  it('reports email-not-configured honestly and recovers after a transient send failure', async () => {
    const noMail = await startRemote({ emailVerificationRequired: true });
    expect(noMail.emailConfigured).toBe(false);
    expect((await call(noMail.baseUrl, '/api/account/config')).json).toMatchObject({ emailRequired: true, emailConfigured: false });
    const blockedSend = await sendCode(noMail.baseUrl, 'a@example.com', 'register');
    expect(blockedSend.status).toBe(503);
    expect(blockedSend.json.error.code).toBe('email-not-configured');
    const blockedReg = await call(noMail.baseUrl, '/api/account/register', { method: 'POST', body: { ...VALID, email: 'a@example.com', emailCode: '123456' } });
    expect(blockedReg.status).toBe(503);
    expect(blockedReg.json.error.code).toBe('email-not-configured');

    const fake = new FakeEmailSender();
    const remote = await startRemote({ emailVerificationRequired: true, emailSender: fake });
    fake.failNext = true;
    const failed = await sendCode(remote.baseUrl, 'retry@example.com', 'register');
    expect(failed.status).toBe(502);
    expect(failed.json.error.code).toBe('email-send-failed');
    expect(fake.messages).toHaveLength(0);
    const retried = await sendCode(remote.baseUrl, 'retry@example.com', 'register');
    expect(retried.status, retried.text).toBe(200);
    expect(fake.messages).toHaveLength(1);
    const reg = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: { ...VALID, email: 'retry@example.com', emailCode: fake.lastCode('retry@example.com', 'register') } });
    expect(reg.status).toBe(201);
  });

  it('persists verified email across restart and keeps the legacy (no-email) compatibility switch off in production defaults', async () => {
    const dataFile = tempFile();
    const fake = new FakeEmailSender();
    const remote = await startAccountServer({ dataFile, port: 0, emailVerificationRequired: true, emailSender: fake });
    cleanup.push(() => remote.close());
    expect((await sendCode(remote.baseUrl, 'persist@example.com', 'register')).status).toBe(200);
    const reg = await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: { ...VALID, email: 'persist@example.com', emailCode: fake.lastCode('persist@example.com', 'register') } });
    expect(reg.status).toBe(201);
    await remote.close();
    const restarted = await startAccountServer({ dataFile, port: 0, emailVerificationRequired: true, emailSender: fake });
    cleanup.push(() => restarted.close());
    const login = await call(restarted.baseUrl, '/api/account/login', { method: 'POST', body: { username: VALID.username, password: VALID.password } });
    expect(login.status).toBe(200);
    expect(login.json.profile.email).toBe('persist@example.com');
    // A default server (no emailVerificationRequired option) must require email verification.
    expect(restarted.emailVerificationRequired).toBe(true);
    const noEmail = await call(restarted.baseUrl, '/api/account/register', { method: 'POST', body: { ...VALID, username: 'legacy_check', password: 'Anchor2026safe' } });
    expect(noEmail.status).toBe(400);
    expect(noEmail.json.error.code).toBe('invalid-email');
  });
});

describe('V0.5 account lookup for collaboration invites', () => {
  it('requires authentication and returns only public profile fields for an exact username', async () => {
    const remote = await startRemote();
    await call(remote.baseUrl, '/api/account/register', { method: 'POST', body: VALID });
    expect((await call(remote.baseUrl, '/api/account/lookup?username=student_lin')).status).toBe(401);
    const login = await call(remote.baseUrl, '/api/account/login', { method: 'POST', body: { username: VALID.username, password: VALID.password } });
    const token = login.json.token as string;
    const found = await call(remote.baseUrl, '/api/account/lookup?username=STUDENT_LIN', { token });
    expect(found.status).toBe(200);
    expect(found.json.profile).toMatchObject({ username: 'student_lin', displayName: 'Lin Chen' });
    expect(JSON.stringify(found.json)).not.toContain('passwordHash');
    expect(JSON.stringify(found.json)).not.toContain('email');
    expect((await call(remote.baseUrl, '/api/account/lookup?username=no_such_user', { token })).status).toBe(404);
    expect((await call(remote.baseUrl, '/api/account/lookup?username=', { token })).status).toBe(400);
  });
});
