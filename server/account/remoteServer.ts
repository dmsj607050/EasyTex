/**
 * EasyTex remote account service (standalone, Node built-ins only).
 *
 * Deployed behind the existing HTTPS reverse proxy (e.g. nucrobot.online/eastex-api)
 * and managed by pm2. The local EasyTex service proxies desktop/web requests to it;
 * the browser never talks to this service directly (no CORS headers are emitted).
 *
 * Security properties:
 * - Passwords stored as salted scrypt hashes (never plaintext, never returned).
 * - Sessions are random 256-bit bearer tokens; only their SHA-256 hashes are stored.
 * - Login/registration are rate limited per IP and per account.
 * - JSON body size is capped; unknown routes/methods are rejected.
 * - Data file is written atomically (temp file + rename) with 0600 permissions.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import {
  ACCOUNT_DISPLAY_NAME_MAX,
  ACCOUNT_EMAIL_CODE_COOLDOWN_SECONDS,
  ACCOUNT_EMAIL_CODE_LENGTH,
  ACCOUNT_EMAIL_CODE_TTL_SECONDS,
  ACCOUNT_PASSWORD_MAX,
  ACCOUNT_PASSWORD_MIN,
  ACCOUNT_SESSION_DAYS,
  ACCOUNT_USERNAME_MAX,
  ACCOUNT_USERNAME_MIN,
  isValidEmailCode,
  normalizeAccountDisplayName,
  normalizeAccountEmail,
  normalizeAccountUsername,
  usernameKey,
  validateAccountEmail,
  validateAccountPassword,
  validateAccountUsername,
  type AccountEmailCodePurpose,
  type AccountErrorCode,
  type AccountProfile,
  type AccountRegisterRequest,
  type AccountLoginRequest,
} from '../../shared/accountContracts';
import { buildVerificationEmail, createUnconfiguredSender, maskEmail, type EmailSender } from './emailSender';

export interface AccountServerOptions {
  dataFile: string;
  host?: string;
  port?: number;
  /** When set, registration requires this invite code (case-insensitive). */
  inviteCode?: string;
  /** Trust X-Real-IP / X-Forwarded-For from the local nginx reverse proxy. */
  trustProxy?: boolean;
  /** Inject a clock for tests. */
  now?: () => Date;
  /** Optional request logger (method/path/status only; never bodies or secrets). */
  log?: (line: string) => void;
  rateLimits?: Partial<AccountRateLimits>;
  /** Email verification sender. Defaults to an "unconfigured" sender. */
  emailSender?: EmailSender;
  /** Require email + emailed 6-digit code for registration (default: true). */
  emailVerificationRequired?: boolean;
  /** Verification-code lifetime (default 10 min). */
  emailCodeTtlMs?: number;
  /** Minimum gap between code emails to the same address (default 60 s). */
  emailCodeCooldownMs?: number;
}

export interface AccountRateLimits {
  loginMaxPerAccount: number;
  loginWindowMs: number;
  loginMaxPerIp: number;
  ipLoginWindowMs: number;
  registerMaxPerIp: number;
  registerWindowMs: number;
  registerMaxGlobal: number;
  registerGlobalWindowMs: number;
  emailCodeMaxPerEmail: number;
  emailCodeEmailWindowMs: number;
  emailCodeMaxPerIp: number;
  emailCodeIpWindowMs: number;
  emailCodeMaxAttempts: number;
}

export const DEFAULT_ACCOUNT_RATE_LIMITS: AccountRateLimits = {
  loginMaxPerAccount: 8,
  loginWindowMs: 10 * 60 * 1000,
  loginMaxPerIp: 30,
  ipLoginWindowMs: 10 * 60 * 1000,
  registerMaxPerIp: 8,
  registerWindowMs: 60 * 60 * 1000,
  registerMaxGlobal: 200,
  registerGlobalWindowMs: 24 * 60 * 60 * 1000,
  emailCodeMaxPerEmail: 5,
  emailCodeEmailWindowMs: 60 * 60 * 1000,
  emailCodeMaxPerIp: 15,
  emailCodeIpWindowMs: 60 * 60 * 1000,
  emailCodeMaxAttempts: 5,
};

export interface AccountServerHandle {
  server: http.Server;
  port: number;
  baseUrl: string;
  dataFile: string;
  inviteRequired: boolean;
  emailVerificationRequired: boolean;
  emailConfigured: boolean;
  close: () => Promise<void>;
  /** Test/diagnostic helper: count users (never exposes hashes). */
  userCount: () => number;
}

export interface StoredUser {
  id: string;
  username: string;
  usernameKey: string;
  displayName: string;
  passwordHash: string;
  createdAt: string;
  updatedAt: string;
  disabled?: boolean;
  email?: string;
  emailVerifiedAt?: string;
}

/** A pending or consumed email verification code. Only a salted scrypt hash of the code is stored. */
export interface StoredEmailCode {
  id: string;
  email: string;
  purpose: AccountEmailCodePurpose;
  codeHash: string;
  createdAt: string;
  expiresAt: string;
  attempts: number;
  consumedAt?: string;
  requestIp?: string;
}

export interface StoredSession {
  tokenHash: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string;
}

export interface AccountDb {
  version: 1;
  users: StoredUser[];
  sessions: StoredSession[];
  emailCodes: StoredEmailCode[];
}

class AccountHttpError extends Error {
  status: number;
  code: AccountErrorCode;
  retryAfterSeconds?: number;
  constructor(status: number, code: AccountErrorCode, message: string, retryAfterSeconds?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_SESSIONS_PER_USER = 12;

function iso(d: Date): string {
  return d.toISOString();
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: SCRYPT_MAXMEM });
  return 'scrypt$' + SCRYPT_N + '$' + SCRYPT_R + '$' + SCRYPT_P + '$' + salt.toString('hex') + '$' + derived.toString('hex');
}

function verifyPassword(password: string, stored: string): boolean {
  try {
    const parts = String(stored || '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const n = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
    const salt = Buffer.from(parts[4], 'hex');
    const expected = Buffer.from(parts[5], 'hex');
    if (!salt.length || !expected.length) return false;
    const actual = crypto.scryptSync(password, salt, expected.length, { N: n, r, p, maxmem: SCRYPT_MAXMEM });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** Constant-work dummy hash so unknown usernames take roughly the same time to reject. */
const DUMMY_PASSWORD_HASH = hashPassword('EasyTex-Dummy-Password-9f3a');

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function tokenHashFromRequest(req: IncomingMessage): string | null {
  const header = String(req.headers.authorization || '');
  const match = /^Bearer\s+([A-Za-z0-9_-]{20,200})$/.exec(header.trim());
  if (!match) return null;
  return sha256Hex(match[1]);
}

function publicProfile(user: StoredUser): AccountProfile {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    createdAt: user.createdAt,
    ...(user.email ? { email: user.email } : {}),
  };
}

function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  let ip = '';
  if (trustProxy) {
    const real = req.headers['x-real-ip'];
    const forwarded = req.headers['x-forwarded-for'];
    ip = String(real || (Array.isArray(forwarded) ? forwarded[0] : forwarded || '')).split(',')[0].trim();
  }
  if (!ip) ip = req.socket.remoteAddress || 'unknown';
  return ip.replace(/^::ffff:/, '');
}

function setCommonHeaders(res: ServerResponse): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
}

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  if (res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(Buffer.byteLength(payload)), ...extraHeaders });
  res.end(payload);
}

function sendError(res: ServerResponse, status: number, code: AccountErrorCode, message: string, retryAfterSeconds?: number): void {
  const headers: Record<string, string> = {};
  if (retryAfterSeconds !== undefined) headers['Retry-After'] = String(Math.max(1, Math.ceil(retryAfterSeconds)));
  sendJson(res, status, { error: { code, message, ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}) } }, headers);
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        done = true;
        reject(new AccountHttpError(413, 'payload-too-large', '请求内容过大。'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      if (chunks.length === 0) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(new AccountHttpError(400, 'invalid-request', '请求格式不正确。'));
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new AccountHttpError(400, 'invalid-request', '请求不是合法的 JSON。'));
      }
    });
    req.on('error', () => {
      if (done) return;
      done = true;
      reject(new AccountHttpError(400, 'invalid-request', '请求读取失败。'));
    });
  });
}

function loadDb(dataFile: string, now: Date): AccountDb {
  fs.mkdirSync(path.dirname(dataFile), { recursive: true, mode: 0o700 });
  if (!fs.existsSync(dataFile)) {
    return { version: 1, users: [], sessions: [], emailCodes: [] };
  }
  let raw: string;
  try {
    raw = fs.readFileSync(dataFile, 'utf8');
  } catch {
    throw new Error('Account data file is not readable: ' + dataFile);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Account data file is corrupted: ' + dataFile);
  }
  const db = parsed as Partial<AccountDb>;
  if (!db || typeof db !== 'object' || !Array.isArray(db.users) || !Array.isArray(db.sessions)) {
    throw new Error('Account data file has an unsupported shape: ' + dataFile);
  }
  const users: StoredUser[] = [];
  for (const u of db.users) {
    if (!u || typeof u.id !== 'string' || typeof u.username !== 'string' || typeof u.passwordHash !== 'string') continue;
    users.push({
      id: u.id,
      username: u.username,
      usernameKey: typeof u.usernameKey === 'string' ? u.usernameKey : usernameKey(u.username),
      displayName: typeof u.displayName === 'string' && u.displayName ? u.displayName : u.username,
      passwordHash: u.passwordHash,
      createdAt: typeof u.createdAt === 'string' ? u.createdAt : iso(now),
      updatedAt: typeof u.updatedAt === 'string' ? u.updatedAt : iso(now),
      ...(u.disabled === true ? { disabled: true } : {}),
      ...(typeof u.email === 'string' && u.email ? { email: normalizeAccountEmail(u.email) } : {}),
      ...(typeof u.emailVerifiedAt === 'string' ? { emailVerifiedAt: u.emailVerifiedAt } : {}),
    });
  }
  const nowIso = iso(now);
  const sessions = db.sessions.filter(
    (s): s is StoredSession =>
      Boolean(s) && typeof s.tokenHash === 'string' && typeof s.userId === 'string' && typeof s.expiresAt === 'string' && s.expiresAt > nowIso,
  );
  const emailCodes: StoredEmailCode[] = [];
  if (Array.isArray(db.emailCodes)) {
    for (const c of db.emailCodes) {
      if (!c || typeof c.id !== 'string' || typeof c.email !== 'string' || (c.purpose !== 'register' && c.purpose !== 'reset')) continue;
      if (typeof c.codeHash !== 'string' || typeof c.createdAt !== 'string' || typeof c.expiresAt !== 'string') continue;
      emailCodes.push({
        id: c.id,
        email: normalizeAccountEmail(c.email),
        purpose: c.purpose,
        codeHash: c.codeHash,
        createdAt: c.createdAt,
        expiresAt: c.expiresAt,
        attempts: Number.isInteger(c.attempts) ? c.attempts : 0,
        ...(typeof c.consumedAt === 'string' ? { consumedAt: c.consumedAt } : {}),
        ...(typeof c.requestIp === 'string' ? { requestIp: c.requestIp } : {}),
      });
    }
  }
  return { version: 1, users, sessions, emailCodes };
}

export function writeDbAtomic(dataFile: string, db: AccountDb): void {
  const dir = path.dirname(dataFile);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, '.' + path.basename(dataFile) + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp');
  const payload = JSON.stringify(db, null, 2) + '\n';
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeFileSync(fd, payload, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, dataFile);
  } catch (error) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw error;
  }
  try {
    fs.chmodSync(dataFile, 0o600);
  } catch {
    /* best effort on non-POSIX filesystems */
  }
}

class SlidingWindowLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly max: number, private readonly windowMs: number) {}
  /** Returns 0 when allowed, or seconds until retry when limited. */
  check(key: string, nowMs: number): number {
    const arr = (this.hits.get(key) || []).filter((t) => nowMs - t < this.windowMs);
    if (arr.length >= this.max) {
      const retryMs = this.windowMs - (nowMs - arr[0]);
      this.hits.set(key, arr);
      return Math.max(1, Math.ceil(retryMs / 1000));
    }
    this.hits.set(key, arr);
    return 0;
  }
  add(key: string, nowMs: number): void {
    const arr = (this.hits.get(key) || []).filter((t) => nowMs - t < this.windowMs);
    arr.push(nowMs);
    this.hits.set(key, arr);
    if (this.hits.size > 5000) this.prune(nowMs);
  }
  reset(key: string): void {
    this.hits.delete(key);
  }
  prune(nowMs: number): void {
    for (const [k, arr] of this.hits) {
      const kept = arr.filter((t) => nowMs - t < this.windowMs);
      if (kept.length) this.hits.set(k, kept);
      else this.hits.delete(k);
    }
  }
  clear(): void {
    this.hits.clear();
  }
}

export async function startAccountServer(options: AccountServerOptions): Promise<AccountServerHandle> {
  const dataFile = path.resolve(options.dataFile);
  const host = options.host ?? '127.0.0.1';
  const nowFn = options.now ?? (() => new Date());
  const trustProxy = options.trustProxy !== false;
  const inviteCode = (options.inviteCode ?? '').trim();
  const limits: AccountRateLimits = { ...DEFAULT_ACCOUNT_RATE_LIMITS, ...(options.rateLimits ?? {}) };
  const log = options.log ?? (() => undefined);
  const emailVerificationRequired = options.emailVerificationRequired !== false;
  const emailSender: EmailSender = options.emailSender ?? createUnconfiguredSender();
  const emailCodeTtlMs = options.emailCodeTtlMs ?? ACCOUNT_EMAIL_CODE_TTL_SECONDS * 1000;
  const emailCodeCooldownMs = options.emailCodeCooldownMs ?? ACCOUNT_EMAIL_CODE_COOLDOWN_SECONDS * 1000;
  const emailCodeMaxAttempts = limits.emailCodeMaxAttempts;
  let db = loadDb(dataFile, nowFn());
  let writeQueue: Promise<void> = Promise.resolve();

  const loginAccountLimiter = new SlidingWindowLimiter(limits.loginMaxPerAccount, limits.loginWindowMs);
  const loginIpLimiter = new SlidingWindowLimiter(limits.loginMaxPerIp, limits.ipLoginWindowMs);
  const registerIpLimiter = new SlidingWindowLimiter(limits.registerMaxPerIp, limits.registerWindowMs);
  const registerGlobalLimiter = new SlidingWindowLimiter(limits.registerMaxGlobal, limits.registerGlobalWindowMs);
  const emailCodeEmailLimiter = new SlidingWindowLimiter(limits.emailCodeMaxPerEmail, limits.emailCodeEmailWindowMs);
  const emailCodeIpLimiter = new SlidingWindowLimiter(limits.emailCodeMaxPerIp, limits.emailCodeIpWindowMs);
  const emailCooldown = new Map<string, number>();

  const persist = (): Promise<void> => {
    const snapshot: AccountDb = { version: 1, users: db.users, sessions: db.sessions, emailCodes: db.emailCodes };
    writeQueue = writeQueue.then(() => {
      writeDbAtomic(dataFile, snapshot);
    });
    return writeQueue;
  };

  const pruneSessions = (now: Date): void => {
    const nowIso = iso(now);
    db.sessions = db.sessions.filter((s) => s.expiresAt > nowIso);
    db.emailCodes = db.emailCodes.filter((c) => c.expiresAt > nowIso);
  };

  /** Verify a 6-digit code for email+purpose, increment failure attempts, and mark it consumed on success. */
  const verifyEmailCode = async (email: string, purpose: AccountEmailCodePurpose, rawCode: string, now: Date): Promise<StoredEmailCode> => {
    const nowIso = iso(now);
    const code = String(rawCode ?? '').trim();
    const record = db.emailCodes
      .filter((c) => c.email === email && c.purpose === purpose && !c.consumedAt && c.expiresAt > nowIso)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (!record) throw new AccountHttpError(400, 'invalid-email-code', '验证码无效或已过期，请重新获取验证码。');
    if (record.attempts >= emailCodeMaxAttempts) throw new AccountHttpError(400, 'invalid-email-code', '验证码错误次数过多，请重新获取验证码。');
    if (!isValidEmailCode(code) || !verifyPassword(code, record.codeHash)) {
      record.attempts += 1;
      await persist();
      if (record.attempts >= emailCodeMaxAttempts) throw new AccountHttpError(400, 'invalid-email-code', '验证码错误次数过多，请重新获取验证码。');
      throw new AccountHttpError(400, 'invalid-email-code', '验证码不正确，请重新输入。');
    }
    record.consumedAt = nowIso;
    return record;
  };

  const createSession = (user: StoredUser, now: Date): { token: string; expiresAt: string } => {
    pruneSessions(now);
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = iso(new Date(now.getTime() + ACCOUNT_SESSION_DAYS * 24 * 60 * 60 * 1000));
    db.sessions.push({ tokenHash: sha256Hex(token), userId: user.id, createdAt: iso(now), expiresAt, lastUsedAt: iso(now) });
    const userSessions = db.sessions.filter((s) => s.userId === user.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    while (userSessions.length > MAX_SESSIONS_PER_USER) {
      const oldest = userSessions.shift();
      if (oldest) db.sessions = db.sessions.filter((s) => s.tokenHash !== oldest.tokenHash);
    }
    return { token, expiresAt };
  };

  const authedUser = (req: IncomingMessage, now: Date): { user: StoredUser; session: StoredSession } | null => {
    const tokenHash = tokenHashFromRequest(req);
    if (!tokenHash) return null;
    const nowIso = iso(now);
    const session = db.sessions.find((s) => s.tokenHash === tokenHash);
    if (!session || session.expiresAt <= nowIso) return null;
    const user = db.users.find((u) => u.id === session.userId);
    if (!user || user.disabled === true) return null;
    if (nowIso.slice(0, 10) !== session.lastUsedAt.slice(0, 10)) session.lastUsedAt = nowIso;
    return { user, session };
  };

  const requireAuthedUser = (req: IncomingMessage, now: Date): { user: StoredUser; session: StoredSession } => {
    const tokenHash = tokenHashFromRequest(req);
    const nowIso = iso(now);
    if (!tokenHash) throw new AccountHttpError(401, 'unauthorized', '请先登录。');
    const session = db.sessions.find((s) => s.tokenHash === tokenHash);
    if (!session || session.expiresAt <= nowIso) {
      if (session) db.sessions = db.sessions.filter((s) => s !== session);
      throw new AccountHttpError(401, 'session-expired', '登录已过期，请重新登录。');
    }
    const user = db.users.find((u) => u.id === session.userId);
    if (!user) throw new AccountHttpError(401, 'session-expired', '登录已过期，请重新登录。');
    if (user.disabled === true) throw new AccountHttpError(403, 'account-disabled', '账号已被停用，请联系管理员。');
    return { user, session };
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    setCommonHeaders(res);
    const method = (req.method || 'GET').toUpperCase();
    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    } catch {
      sendError(res, 400, 'invalid-request', '请求地址不合法。');
      return;
    }
    const now = nowFn();
    const nowMs = now.getTime();
    const ip = clientIp(req, trustProxy);
    let status = 200;

    try {
      if (method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.url && req.url.length > 2048) throw new AccountHttpError(414 as number, 'invalid-request', '请求地址过长。');

      if (pathname === '/api/health' && method === 'GET') {
        sendJson(res, 200, { ok: true, service: 'eastex-account', version: '1.1.0', time: iso(now), emailConfigured: emailSender.configured });
        return;
      }

      if (pathname === '/api/account/config' && method === 'GET') {
        sendJson(res, 200, {
          inviteRequired: Boolean(inviteCode),
          usernameMin: ACCOUNT_USERNAME_MIN,
          usernameMax: ACCOUNT_USERNAME_MAX,
          displayNameMax: ACCOUNT_DISPLAY_NAME_MAX,
          passwordMin: ACCOUNT_PASSWORD_MIN,
          passwordMax: ACCOUNT_PASSWORD_MAX,
          sessionDays: ACCOUNT_SESSION_DAYS,
          emailRequired: emailVerificationRequired,
          emailConfigured: emailSender.configured,
          emailCodeLength: ACCOUNT_EMAIL_CODE_LENGTH,
          emailCodeTtlSeconds: Math.round(emailCodeTtlMs / 1000),
          emailCodeCooldownSeconds: Math.round(emailCodeCooldownMs / 1000),
          emailCodeMaxAttempts,
        });
        return;
      }

      if (pathname === '/api/account/email-code') {
        if (method !== 'POST') throw new AccountHttpError(405, 'method-not-allowed', '不支持的请求方法。');
        const body = await readJsonBody(req);
        const purposeRaw = String(body.purpose ?? '');
        if (purposeRaw !== 'register' && purposeRaw !== 'reset') {
          throw new AccountHttpError(400, 'invalid-request', '验证码用途不正确。');
        }
        const purpose = purposeRaw as AccountEmailCodePurpose;
        const em = validateAccountEmail(body.email);
        if (em.error) throw new AccountHttpError(400, 'invalid-email', '邮箱格式不正确，请检查后重试。');
        const email = em.value;
        if (!emailSender.configured) {
          throw new AccountHttpError(503, 'email-not-configured', '邮箱验证码服务尚未配置，请联系管理员。');
        }
        const existingUser = db.users.find((u) => u.email === email);
        if (purpose === 'register' && existingUser) {
          throw new AccountHttpError(409, 'email-taken', '该邮箱已注册，请直接登录或使用找回密码。');
        }
        const retryIp = emailCodeIpLimiter.check(ip, nowMs);
        if (retryIp > 0) throw new AccountHttpError(429, 'rate-limited', '验证码发送过于频繁，请稍后再试。', retryIp);
        const retryEmail = emailCodeEmailLimiter.check(email, nowMs);
        if (retryEmail > 0) throw new AccountHttpError(429, 'rate-limited', '该邮箱获取验证码次数过多，请稍后再试。', retryEmail);
        const lastSent = emailCooldown.get(email);
        if (lastSent !== undefined) {
          const remainMs = emailCodeCooldownMs - (nowMs - lastSent);
          if (remainMs > 0) {
            const seconds = Math.max(1, Math.ceil(remainMs / 1000));
            throw new AccountHttpError(429, 'rate-limited', '验证码发送过于频繁，请 ' + seconds + ' 秒后再试。', seconds);
          }
        }
        const user = existingUser;
        const shouldSend = purpose === 'register' || Boolean(user);
        emailCodeIpLimiter.add(ip, nowMs);
        emailCodeEmailLimiter.add(email, nowMs);
        emailCooldown.set(email, nowMs);
        const expiresInSeconds = Math.round(emailCodeTtlMs / 1000);
        const cooldownSeconds = Math.round(emailCodeCooldownMs / 1000);
        const genericResetMessage = '如果该邮箱已注册，验证码已发送，请查收邮箱（含垃圾箱）。';
        if (!shouldSend) {
          // Reset for an unknown email: report the same generic success and send nothing.
          log('[account] password reset code requested for unknown email ' + maskEmail(email));
          sendJson(res, 200, { ok: true, expiresInSeconds, cooldownSeconds, message: genericResetMessage });
          return;
        }
        // Invalidate previous unused codes for the same email+purpose so only the newest works.
        db.emailCodes = db.emailCodes.filter((c) => !(c.email === email && c.purpose === purpose && !c.consumedAt));
        const code = String(crypto.randomInt(0, 1000000)).padStart(ACCOUNT_EMAIL_CODE_LENGTH, '0');
        const record: StoredEmailCode = {
          id: 'code-' + crypto.randomBytes(8).toString('hex'),
          email,
          purpose,
          codeHash: hashPassword(code),
          createdAt: iso(now),
          expiresAt: iso(new Date(now.getTime() + emailCodeTtlMs)),
          attempts: 0,
          requestIp: ip,
        };
        db.emailCodes.push(record);
        try {
          await emailSender.send({ to: email, ...buildVerificationEmail(purpose, code, Math.max(1, Math.round(emailCodeTtlMs / 60000))) });
        } catch (error) {
          db.emailCodes = db.emailCodes.filter((c) => c.id !== record.id);
          emailCooldown.delete(email);
          emailCodeEmailLimiter.reset(email);
          log('[account] email send failed (' + purpose + ') to ' + maskEmail(email) + ': ' + (error instanceof Error ? error.message : String(error)));
          throw new AccountHttpError(502, 'email-send-failed', '验证码邮件发送失败，请稍后再试。');
        }
        await persist();
        log('[account] sent ' + purpose + ' verification code to ' + maskEmail(email));
        sendJson(res, 200, {
          ok: true,
          expiresInSeconds,
          cooldownSeconds,
          message: purpose === 'register' ? '验证码已发送，请查收邮箱（含垃圾箱）。' : genericResetMessage,
        });
        return;
      }

      if (pathname === '/api/account/password/reset') {
        if (method !== 'POST') throw new AccountHttpError(405, 'method-not-allowed', '不支持的请求方法。');
        const body = await readJsonBody(req) as Record<string, unknown>;
        const em = validateAccountEmail(body.email);
        if (em.error) throw new AccountHttpError(400, 'invalid-email', '邮箱格式不正确，请检查后重试。');
        const email = em.value;
        const code = String(body.code ?? '').trim();
        const newPassword = String(body.newPassword ?? '');
        const user = db.users.find((u) => u.email === email);
        const pwd = validateAccountPassword(newPassword, user?.username ?? email.split('@')[0]);
        if (pwd.error === 'invalid-password') throw new AccountHttpError(400, pwd.error, '密码需为 ' + ACCOUNT_PASSWORD_MIN + '–' + ACCOUNT_PASSWORD_MAX + ' 位且不能含空格。');
        if (pwd.error === 'weak-password') throw new AccountHttpError(400, pwd.error, '密码强度不足：至少 8 位，同时包含字母和数字，且不能包含用户名。');
        if (!user || user.disabled === true) {
          // Generic message so the reset flow does not reveal whether an email is registered.
          throw new AccountHttpError(400, 'invalid-email-code', '邮箱或验证码不正确，请重新获取验证码。');
        }
        if (verifyPassword(newPassword, user.passwordHash)) {
          throw new AccountHttpError(400, 'invalid-password', '新密码不能与当前密码相同。');
        }
        await verifyEmailCode(email, 'reset', code, now);
        user.passwordHash = hashPassword(pwd.value);
        user.updatedAt = iso(now);
        db.sessions = db.sessions.filter((s) => s.userId !== user.id);
        db.emailCodes = db.emailCodes.filter((c) => !(c.email === email && c.purpose === 'reset'));
        await persist();
        log('[account] password reset completed for ' + maskEmail(email));
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/api/account/register') {
        if (method !== 'POST') throw new AccountHttpError(405, 'method-not-allowed', '不支持的请求方法。');
        const retryIp = registerIpLimiter.check(ip, nowMs);
        if (retryIp > 0) throw new AccountHttpError(429, 'rate-limited', '注册过于频繁，请稍后再试。', retryIp);
        const retryGlobal = registerGlobalLimiter.check('global', nowMs);
        if (retryGlobal > 0) throw new AccountHttpError(429, 'rate-limited', '当前注册人数较多，请稍后再试。', retryGlobal);
        const body = (await readJsonBody(req)) as Partial<AccountRegisterRequest> & Record<string, unknown>;
        if (inviteCode) {
          const provided = String(body.inviteCode ?? '').trim();
          const a = crypto.createHash('sha256').update(provided.toLowerCase()).digest();
          const b = crypto.createHash('sha256').update(inviteCode.toLowerCase()).digest();
          if (!provided) throw new AccountHttpError(403, 'invite-required', '注册需要邀请码，请向管理员获取。');
          if (!crypto.timingSafeEqual(a, b)) throw new AccountHttpError(403, 'invite-invalid', '邀请码不正确。');
        }
        const uname = validateAccountUsername(body.username);
        if (uname.error) throw new AccountHttpError(400, uname.error, '用户名需为 3–32 位字母、数字、下划线、连字符或中文。');
        const dname = normalizeAccountDisplayName(body.displayName, uname.value);
        if (dname.error) throw new AccountHttpError(400, dname.error, '昵称不能超过 ' + ACCOUNT_DISPLAY_NAME_MAX + ' 个字符。');
        const pwd = validateAccountPassword(body.password, uname.value);
        if (pwd.error === 'invalid-password') throw new AccountHttpError(400, pwd.error, '密码需为 ' + ACCOUNT_PASSWORD_MIN + '–' + ACCOUNT_PASSWORD_MAX + ' 位且不能含空格。');
        if (pwd.error === 'weak-password') throw new AccountHttpError(400, pwd.error, '密码强度不足：至少 8 位，同时包含字母和数字，且不能包含用户名。');
        let email: string | undefined;
        if (emailVerificationRequired) {
          if (!emailSender.configured) {
            throw new AccountHttpError(503, 'email-not-configured', '邮箱验证码服务尚未配置，请联系管理员。');
          }
          const em = validateAccountEmail(body.email);
          if (em.error) throw new AccountHttpError(400, 'invalid-email', '邮箱格式不正确，请检查后重试。');
          email = em.value;
        }
        registerIpLimiter.add(ip, nowMs);
        registerGlobalLimiter.add('global', nowMs);
        if (db.users.some((u) => u.usernameKey === usernameKey(uname.value))) {
          throw new AccountHttpError(409, 'username-taken', '该用户名已被注册，请换一个或直接登录。');
        }
        if (email) {
          if (db.users.some((u) => u.email === email)) {
            throw new AccountHttpError(409, 'email-taken', '该邮箱已注册，请直接登录或使用找回密码。');
          }
          const rawCode = String(body.emailCode ?? '').trim();
          if (!rawCode) throw new AccountHttpError(400, 'email-code-required', '请输入邮箱验证码。');
          await verifyEmailCode(email, 'register', rawCode, now);
        }
        const user: StoredUser = {
          id: 'user-' + crypto.randomBytes(8).toString('hex'),
          username: uname.value,
          usernameKey: usernameKey(uname.value),
          displayName: dname.value,
          passwordHash: hashPassword(pwd.value),
          createdAt: iso(now),
          updatedAt: iso(now),
          ...(email ? { email, emailVerifiedAt: iso(now) } : {}),
        };
        db.users.push(user);
        const session = createSession(user, now);
        await persist();
        status = 201;
        sendJson(res, 201, { token: session.token, expiresAt: session.expiresAt, profile: publicProfile(user) });
        return;
      }

      if (pathname === '/api/account/login') {
        if (method !== 'POST') throw new AccountHttpError(405, 'method-not-allowed', '不支持的请求方法。');
        const body = (await readJsonBody(req)) as Partial<AccountLoginRequest> & Record<string, unknown>;
        const rawUsername = normalizeAccountUsername(body.username);
        const password = String(body.password ?? '');
        if (!rawUsername || !password || rawUsername.length > ACCOUNT_USERNAME_MAX || password.length > ACCOUNT_PASSWORD_MAX) {
          throw new AccountHttpError(400, 'invalid-request', '请填写用户名和密码。');
        }
        const key = usernameKey(rawUsername);
        const ipKey = ip + '|' + key;
        const retryIp = loginIpLimiter.check(ip, nowMs);
        if (retryIp > 0) throw new AccountHttpError(429, 'rate-limited', '尝试次数过多，请稍后再试。', retryIp);
        const retryAccount = loginAccountLimiter.check(ipKey, nowMs);
        if (retryAccount > 0) throw new AccountHttpError(429, 'rate-limited', '登录失败次数过多，请稍后再试。', retryAccount);
        const user = db.users.find((u) => u.usernameKey === key);
        const ok = verifyPassword(password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
        if (!user || !ok) {
          loginIpLimiter.add(ip, nowMs);
          loginAccountLimiter.add(ipKey, nowMs);
          throw new AccountHttpError(401, 'invalid-credentials', '用户名或密码不正确。');
        }
        if (user.disabled === true) throw new AccountHttpError(403, 'account-disabled', '账号已被停用，请联系管理员。');
        loginIpLimiter.reset(ip);
        loginAccountLimiter.reset(ipKey);
        const session = createSession(user, now);
        await persist();
        sendJson(res, 200, { token: session.token, expiresAt: session.expiresAt, profile: publicProfile(user) });
        return;
      }

      if (pathname === '/api/account/lookup' && method === 'GET') {
        // Authenticated directory lookup by exact username, used by the collab
        // service to add project members by account name. Returns only public
        // profile fields (never email/password/session data).
        requireAuthedUser(req, now);
        const lookupUrl = new URL(req.url || '/', 'http://127.0.0.1');
        const query = normalizeAccountUsername(lookupUrl.searchParams.get('username'));
        if (!query || query.length > ACCOUNT_USERNAME_MAX) {
          throw new AccountHttpError(400, 'invalid-username', '请输入要查找的用户名。');
        }
        const found = db.users.find((u) => u.usernameKey === usernameKey(query));
        if (!found || found.disabled === true) {
          throw new AccountHttpError(404, 'not-found', '没有找到该用户名对应的账号。');
        }
        sendJson(res, 200, { profile: publicProfile(found) });
        return;
      }

      if (pathname === '/api/account/me') {
        if (method !== 'GET') throw new AccountHttpError(405, 'method-not-allowed', '不支持的请求方法。');
        const { user, session } = requireAuthedUser(req, now);
        sendJson(res, 200, { profile: publicProfile(user), expiresAt: session.expiresAt });
        return;
      }

      if (pathname === '/api/account/logout') {
        if (method !== 'POST') throw new AccountHttpError(405, 'method-not-allowed', '不支持的请求方法。');
        const tokenHash = tokenHashFromRequest(req);
        if (tokenHash) {
          db.sessions = db.sessions.filter((s) => s.tokenHash !== tokenHash);
          await persist();
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/api/account/password') {
        if (method !== 'POST') throw new AccountHttpError(405, 'method-not-allowed', '不支持的请求方法。');
        const { user, session } = requireAuthedUser(req, now);
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const currentPassword = String(body.currentPassword ?? '');
        const newPassword = String(body.newPassword ?? '');
        if (!verifyPassword(currentPassword, user.passwordHash)) {
          throw new AccountHttpError(400, 'invalid-credentials', '当前密码不正确。');
        }
        const pwd = validateAccountPassword(newPassword, user.username);
        if (pwd.error === 'invalid-password') throw new AccountHttpError(400, pwd.error, '密码需为 ' + ACCOUNT_PASSWORD_MIN + '–' + ACCOUNT_PASSWORD_MAX + ' 位且不能含空格。');
        if (pwd.error === 'weak-password') throw new AccountHttpError(400, pwd.error, '密码强度不足：至少 8 位，同时包含字母和数字，且不能包含用户名。');
        if (verifyPassword(newPassword, user.passwordHash)) throw new AccountHttpError(400, 'invalid-password', '新密码不能与当前密码相同。');
        user.passwordHash = hashPassword(pwd.value);
        user.updatedAt = iso(now);
        const before = db.sessions.length;
        db.sessions = db.sessions.filter((s) => s.userId !== user.id || s.tokenHash === session.tokenHash);
        const revokedSessions = before - db.sessions.length;
        await persist();
        sendJson(res, 200, { ok: true, revokedSessions });
        return;
      }

      throw new AccountHttpError(404, 'not-found', '接口不存在。');
    } catch (error) {
      if (error instanceof AccountHttpError) {
        status = error.status;
        sendError(res, error.status, error.code, error.message, error.retryAfterSeconds);
      } else {
        status = 500;
        log('[account] internal error on ' + method + ' ' + pathname + ': ' + (error instanceof Error ? error.message : String(error)));
        sendError(res, 500, 'internal-error', '账号服务暂时不可用，请稍后再试。');
      }
    } finally {
      if (pathname !== '/api/health') log('[account] ' + method + ' ' + pathname + ' -> ' + status);
    }
  };

  const server = http.createServer((req, res) => {
    void handle(req, res);
  });
  // Bound request headers/keep-alive to resist slowloris-style abuse.
  server.headersTimeout = 15000;
  server.requestTimeout = 20000;
  server.keepAliveTimeout = 5000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, host, () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : (options.port ?? 0);
  const baseUrl = 'http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + port;
  log('[account] listening on ' + baseUrl + ' (data: ' + dataFile + ')');

  const timers: NodeJS.Timeout[] = [];
  const pruneTimer = setInterval(() => {
    try {
      pruneSessions(nowFn());
      loginAccountLimiter.prune(nowFn().getTime());
      loginIpLimiter.prune(nowFn().getTime());
      registerIpLimiter.prune(nowFn().getTime());
      emailCodeEmailLimiter.prune(nowFn().getTime());
      emailCodeIpLimiter.prune(nowFn().getTime());
      const pruneNow = nowFn().getTime();
      for (const [email, sentAt] of emailCooldown) {
        if (pruneNow - sentAt >= emailCodeCooldownMs) emailCooldown.delete(email);
      }
    } catch {
      /* ignore */
    }
  }, 10 * 60 * 1000);
  pruneTimer.unref?.();
  timers.push(pruneTimer);

  return {
    server,
    port,
    baseUrl,
    dataFile,
    inviteRequired: Boolean(inviteCode),
    emailVerificationRequired,
    emailConfigured: emailSender.configured,
    userCount: () => db.users.length,
    close: async () => {
      for (const timer of timers) clearInterval(timer);
      loginAccountLimiter.clear();
      loginIpLimiter.clear();
      registerIpLimiter.clear();
      registerGlobalLimiter.clear();
      emailCodeEmailLimiter.clear();
      emailCodeIpLimiter.clear();
      emailCooldown.clear();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      await writeQueue.catch(() => undefined);
    },
  };
}
