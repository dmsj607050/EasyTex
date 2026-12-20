/**
 * Local-service account proxy.
 *
 * The renderer talks only to the local service (/api/account/*, protected by the
 * per-session local token + allowlisted Origin). This module proxies account
 * operations to the remote EasyTex account service and keeps the remote session
 * token in a 0600 file inside the local data directory — the remote token never
 * reaches the renderer, localStorage or logs.
 *
 * Login gating is opt-in via LocalServiceOptions.account.required (the packaged
 * desktop app enables it; browser/dev/E2E runs keep it disabled unless
 * EASYTEX_REQUIRE_LOGIN=1 is set so existing local-first behavior and tests are
 * unaffected).
 */
import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import {
  ACCOUNT_DEFAULT_API_BASE,
  type AccountErrorBody,
  type AccountErrorCode,
  type AccountPasswordChangeResponse,
  type AccountProfile,
  type AccountStatusResponse,
} from '../../shared/accountContracts';

export interface AccountProxyOptions {
  dataDir: string;
  required: boolean;
  apiBase?: string;
  /** Test hook: inject fetch. */
  fetchImpl?: typeof fetch;
  /** Test hook: request timeout for remote calls. */
  timeoutMs?: number;
}

interface StoredLocalSession {
  token: string;
  apiBase: string;
  savedAt: string;
}

interface RemoteResult {
  ok: boolean;
  status: number;
  body: any;
  unreachable?: boolean;
}

const MAX_BODY_BYTES = 24 * 1024;
const DEFAULT_TIMEOUT_MS = 10000;

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  if (res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(Buffer.byteLength(payload)), 'Cache-Control': 'no-store', ...extraHeaders });
  res.end(payload);
}

function sendAccountError(res: ServerResponse, status: number, code: AccountErrorCode | string, message: string, extra?: Partial<AccountErrorBody['error']> & { retryAfterSeconds?: number }): void {
  const headers: Record<string, string> = {};
  if (extra?.retryAfterSeconds !== undefined) headers['Retry-After'] = String(Math.max(1, Math.ceil(extra.retryAfterSeconds)));
  sendJson(res, status, { error: { code, message, ...(extra?.retryAfterSeconds !== undefined ? { retryAfterSeconds: extra.retryAfterSeconds } : {}) } }, headers);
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
        reject(Object.assign(new Error('payload too large'), { status: 413, code: 'payload-too-large' }));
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
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(Object.assign(new Error('invalid request body'), { status: 400, code: 'invalid-request' }));
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(Object.assign(new Error('invalid JSON body'), { status: 400, code: 'invalid-request' }));
      }
    });
    req.on('error', () => {
      if (done) return;
      done = true;
      reject(Object.assign(new Error('request read failed'), { status: 400, code: 'invalid-request' }));
    });
  });
}

function normalizeBase(raw: string | undefined): string {
  return String(raw || ACCOUNT_DEFAULT_API_BASE).trim().replace(/\/+$/, '');
}

export class AccountProxy {
  private readonly dataDir: string;
  private readonly required: boolean;
  private readonly apiBase: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly sessionFile: string;
  private session: StoredLocalSession | null = null;
  private configCache: { at: number; inviteRequired: boolean; emailCodeRequired: boolean; emailConfigured: boolean } | null = null;

  constructor(options: AccountProxyOptions) {
    this.dataDir = options.dataDir;
    this.required = options.required;
    this.apiBase = normalizeBase(options.apiBase);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.sessionFile = path.join(this.dataDir, 'account', 'session.json');
    this.session = this.loadSession();
  }

  get isRequired(): boolean {
    return this.required;
  }

  get remoteBase(): string {
    return this.apiBase;
  }

  /** Account bearer token held by the local service (used only by the local collab bridge). */
  get sessionToken(): string | null {
    return this.session?.token ?? null;
  }

  private loadSession(): StoredLocalSession | null {
    try {
      if (!fs.existsSync(this.sessionFile)) return null;
      const parsed = JSON.parse(fs.readFileSync(this.sessionFile, 'utf8')) as Partial<StoredLocalSession>;
      if (!parsed || typeof parsed.token !== 'string' || parsed.token.length < 20) return null;
      if (typeof parsed.apiBase === 'string' && normalizeBase(parsed.apiBase) !== this.apiBase) {
        // Do not send a token issued by a different account server to the current one.
        return null;
      }
      return { token: parsed.token, apiBase: this.apiBase, savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date().toISOString() };
    } catch {
      return null;
    }
  }

  private saveSession(token: string): void {
    const dir = path.dirname(this.sessionFile);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(dir, '.session.' + process.pid + '.' + Math.random().toString(36).slice(2) + '.tmp');
    const payload = JSON.stringify({ token, apiBase: this.apiBase, savedAt: new Date().toISOString() }, null, 2) + '\n';
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeFileSync(fd, payload, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, this.sessionFile);
    try {
      fs.chmodSync(this.sessionFile, 0o600);
    } catch {
      /* best effort */
    }
    this.session = { token, apiBase: this.apiBase, savedAt: new Date().toISOString() };
  }

  private clearSession(): void {
    this.session = null;
    try {
      if (fs.existsSync(this.sessionFile)) fs.unlinkSync(this.sessionFile);
    } catch {
      /* ignore */
    }
  }

  private async remote(pathname: string, init: { method?: string; body?: unknown; token?: string | null; timeoutMs?: number } = {}): Promise<RemoteResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? this.timeoutMs);
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (init.body !== undefined) headers['Content-Type'] = 'application/json';
      if (init.token) headers['Authorization'] = 'Bearer ' + init.token;
      const res = await this.fetchImpl(this.apiBase + pathname, {
        method: init.method ?? 'GET',
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: controller.signal,
      });
      const text = await res.text();
      let body: any = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null;
      }
      return { ok: res.ok, status: res.status, body };
    } catch {
      return { ok: false, status: 503, body: null, unreachable: true };
    } finally {
      clearTimeout(timer);
    }
  }

  private async config(): Promise<{ inviteRequired: boolean; emailCodeRequired: boolean; emailConfigured: boolean; unreachable: boolean }> {
    const now = Date.now();
    if (this.configCache && now - this.configCache.at < 60_000) {
      return { ...this.configCache, unreachable: false };
    }
    const res = await this.remote('/api/account/config', { timeoutMs: 5000 });
    if (res.unreachable || !res.ok || !res.body) {
      return {
        inviteRequired: this.configCache?.inviteRequired ?? false,
        emailCodeRequired: this.configCache?.emailCodeRequired ?? false,
        emailConfigured: this.configCache?.emailConfigured ?? false,
        unreachable: res.unreachable === true,
      };
    }
    const inviteRequired = res.body.inviteRequired === true;
    const emailCodeRequired = res.body.emailRequired === true;
    const emailConfigured = res.body.emailConfigured === true;
    this.configCache = { at: now, inviteRequired, emailCodeRequired, emailConfigured };
    return { inviteRequired, emailCodeRequired, emailConfigured, unreachable: false };
  }

  private forwardRemoteError(res: ServerResponse, result: RemoteResult): void {
    if (result.unreachable) {
      sendAccountError(res, 503, 'account-unreachable', '无法连接账号服务器，请检查网络后重试。');
      return;
    }
    const err = result.body?.error;
    const code = typeof err?.code === 'string' ? err.code : result.status === 429 ? 'rate-limited' : 'internal-error';
    const message = typeof err?.message === 'string' && err.message ? err.message : '账号服务请求失败，请稍后重试。';
    const retryAfterSeconds = typeof err?.retryAfterSeconds === 'number' ? err.retryAfterSeconds : undefined;
    sendAccountError(res, result.status >= 400 ? result.status : 502, code, message, retryAfterSeconds !== undefined ? { retryAfterSeconds } : undefined);
  }

  async handle(req: IncomingMessage, res: ServerResponse, pathname: string, method: string): Promise<boolean> {
    if (!pathname.startsWith('/api/account/')) return false;
    try {
      if (pathname === '/api/account/status' && method === 'GET') {
        await this.handleStatus(res);
        return true;
      }

      if (pathname === '/api/account/register') {
        if (method !== 'POST') return this.methodNotAllowed(res);
        const body = await readJsonBody(req);
        const result = await this.remote('/api/account/register', {
          method: 'POST',
          body: {
            username: body.username,
            displayName: body.displayName,
            password: body.password,
            inviteCode: body.inviteCode,
            email: body.email,
            emailCode: body.emailCode,
          },
        });
        if (!result.ok || !result.body?.token) return this.forwardRemoteError(res, result), true;
        this.saveSession(String(result.body.token));
        if (this.configCache) this.configCache = { ...this.configCache, at: Date.now() };
        sendJson(res, 201, { profile: result.body.profile, expiresAt: result.body.expiresAt });
        return true;
      }

      if (pathname === '/api/account/login') {
        if (method !== 'POST') return this.methodNotAllowed(res);
        const body = await readJsonBody(req);
        const result = await this.remote('/api/account/login', { method: 'POST', body: { username: body.username, password: body.password } });
        if (!result.ok || !result.body?.token) return this.forwardRemoteError(res, result), true;
        this.saveSession(String(result.body.token));
        sendJson(res, 200, { profile: result.body.profile, expiresAt: result.body.expiresAt });
        return true;
      }

      if (pathname === '/api/account/email-code') {
        if (method !== 'POST') return this.methodNotAllowed(res);
        const body = await readJsonBody(req);
        const result = await this.remote('/api/account/email-code', { method: 'POST', body: { email: body.email, purpose: body.purpose } });
        if (!result.ok) return this.forwardRemoteError(res, result), true;
        sendJson(res, 200, result.body ?? { ok: true });
        return true;
      }

      if (pathname === '/api/account/password/reset') {
        if (method !== 'POST') return this.methodNotAllowed(res);
        const body = await readJsonBody(req);
        const result = await this.remote('/api/account/password/reset', { method: 'POST', body: { email: body.email, code: body.code, newPassword: body.newPassword } });
        if (!result.ok || result.body?.ok !== true) return this.forwardRemoteError(res, result), true;
        sendJson(res, 200, { ok: true });
        return true;
      }

      if (pathname === '/api/account/logout') {
        if (method !== 'POST') return this.methodNotAllowed(res);
        const token = this.session?.token;
        if (token) {
          await this.remote('/api/account/logout', { method: 'POST', token });
        }
        this.clearSession();
        sendJson(res, 200, { ok: true });
        return true;
      }

      if (pathname === '/api/account/password') {
        if (method !== 'POST') return this.methodNotAllowed(res);
        if (!this.session) return sendAccountError(res, 401, 'unauthorized', '请先登录。'), true;
        const body = await readJsonBody(req);
        const result = await this.remote('/api/account/password', {
          method: 'POST',
          token: this.session.token,
          body: { currentPassword: body.currentPassword, newPassword: body.newPassword },
        });
        if (!result.ok) return this.forwardRemoteError(res, result), true;
        const out: AccountPasswordChangeResponse = { ok: true, revokedSessions: Number(result.body?.revokedSessions ?? 0) };
        sendJson(res, 200, out);
        return true;
      }

      sendAccountError(res, 404, 'not-found', '接口不存在。');
      return true;
    } catch (error) {
      const status = Number((error as { status?: number })?.status) || 500;
      const code = String((error as { code?: string })?.code) || (status === 500 ? 'internal-error' : 'invalid-request');
      const message = status === 413 ? '请求内容过大。' : status === 400 ? '请求格式不正确。' : '账号服务暂时不可用，请稍后再试。';
      sendAccountError(res, status, code, message);
      return true;
    }
  }

  private methodNotAllowed(res: ServerResponse): true {
    sendAccountError(res, 405, 'method-not-allowed', '不支持的请求方法。');
    return true;
  }

  private async handleStatus(res: ServerResponse): Promise<void> {
    if (!this.required) {
      const body: AccountStatusResponse = { required: false, authenticated: true, apiBase: this.apiBase, profile: null, inviteRequired: false, emailCodeRequired: false, emailConfigured: false };
      sendJson(res, 200, body);
      return;
    }
    const cfg = await this.config();
    if (!this.session) {
      const body: AccountStatusResponse = {
        required: true,
        authenticated: false,
        apiBase: this.apiBase,
        inviteRequired: cfg.inviteRequired,
        emailCodeRequired: cfg.emailCodeRequired,
        emailConfigured: cfg.emailConfigured,
        ...(cfg.unreachable ? { unreachable: true } : {}),
      };
      sendJson(res, 200, body);
      return;
    }
    const me = await this.remote('/api/account/me', { token: this.session.token });
    if (me.ok && me.body?.profile) {
      const body: AccountStatusResponse = {
        required: true,
        authenticated: true,
        apiBase: this.apiBase,
        profile: me.body.profile as AccountProfile,
        expiresAt: typeof me.body.expiresAt === 'string' ? me.body.expiresAt : undefined,
        inviteRequired: cfg.inviteRequired,
        emailCodeRequired: cfg.emailCodeRequired,
        emailConfigured: cfg.emailConfigured,
      };
      sendJson(res, 200, body);
      return;
    }
    if (me.unreachable || me.status >= 500) {
      const body: AccountStatusResponse = { required: true, authenticated: false, apiBase: this.apiBase, inviteRequired: cfg.inviteRequired, emailCodeRequired: cfg.emailCodeRequired, emailConfigured: cfg.emailConfigured, unreachable: true };
      sendJson(res, 200, body);
      return;
    }
    // 401/403: stale token or disabled account → clear and require a fresh login.
    this.clearSession();
    const body: AccountStatusResponse = { required: true, authenticated: false, apiBase: this.apiBase, inviteRequired: cfg.inviteRequired, emailCodeRequired: cfg.emailCodeRequired, emailConfigured: cfg.emailConfigured };
    sendJson(res, 200, body);
  }
}

export function createAccountProxy(options: AccountProxyOptions): AccountProxy {
  return new AccountProxy(options);
}
