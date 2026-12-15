import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface AuthContext {
  token: string;
  allowedOrigins: string[];
}

export interface AuthResult {
  ok: boolean;
  status?: number;
  code?: string;
  message?: string;
  origin?: string;
}

export function createToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function createAuthContext(allowedOrigins: string[]): AuthContext {
  return { token: createToken(), allowedOrigins: allowedOrigins.map((o) => o.replace(/\/$/, '')) };
}

export function timingSafeTokenMatch(expected: string, provided: string | undefined): boolean {
  if (!provided) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function originOfReferer(referer: string | undefined): string | null {
  if (!referer) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
}

/** Browser request origin (Origin header, falling back to Referer origin). */
export function requestOrigin(req: IncomingMessage): string | null {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.replace(/\/$/, '') : null;
  if (origin) return origin;
  return originOfReferer(typeof req.headers.referer === 'string' ? req.headers.referer : undefined);
}

export function hostHeaderAllowed(req: IncomingMessage): boolean {
  const host = String(req.headers.host || '').toLowerCase();
  if (!host) return false;
  const hostname = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
}

export function checkAllowedOrigin(req: IncomingMessage, ctx: AuthContext): AuthResult {
  if (!hostHeaderAllowed(req)) {
    return { ok: false, status: 403, code: 'forbidden-host', message: 'Requests must target the local loopback host.' };
  }
  const origin = requestOrigin(req);
  if (!origin) {
    return { ok: false, status: 403, code: 'missing-origin', message: 'Missing Origin/Referer. Only the EasyTex local web app may call this service.' };
  }
  if (!ctx.allowedOrigins.includes(origin)) {
    return { ok: false, status: 403, code: 'forbidden-origin', message: 'Origin is not in the local EasyTex allowlist.' };
  }
  return { ok: true, origin };
}

/**
 * Validate a protected request: Origin/Referer must be allowlisted and the
 * per-session bearer token must match. Browser calls obtain the token from
 * POST /api/auth; tokens are never stored in cookies or served to other origins.
 */
export function checkAuthorizedRequest(req: IncomingMessage, ctx: AuthContext, options?: { requireOrigin?: boolean }): AuthResult {
  if (!hostHeaderAllowed(req)) {
    return { ok: false, status: 403, code: 'forbidden-host', message: 'Requests must target the local loopback host.' };
  }
  const origin = requestOrigin(req);
  // Non-browser local clients (tests, CLI) may omit Origin, but browsers always
  // send Origin or Referer. If an Origin is present it must be allowlisted.
  if (origin && !ctx.allowedOrigins.includes(origin)) {
    return { ok: false, status: 403, code: 'forbidden-origin', message: 'Origin is not in the local EasyTex allowlist.' };
  }
  if (options?.requireOrigin && !origin) {
    return { ok: false, status: 403, code: 'missing-origin', message: 'Missing Origin/Referer.' };
  }
  const token = typeof req.headers['x-easytex-token'] === 'string' ? req.headers['x-easytex-token'] : undefined;
  if (!timingSafeTokenMatch(ctx.token, token)) {
    return { ok: false, status: 401, code: 'unauthorized', message: 'Missing or invalid local service token. Re-authenticate from the EasyTex app.' };
  }
  return { ok: true, origin: origin ?? undefined };
}

export function applyCors(req: IncomingMessage, res: ServerResponse, ctx: AuthContext): void {
  const origin = requestOrigin(req);
  if (origin && ctx.allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-EasyTex-Token');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Max-Age', '600');
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
}
