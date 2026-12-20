/** Server-side account directory client for the collab service. */
import type { CollabUser } from '../../shared/collabContracts';

export interface AccountDirectoryOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  /** Profile cache TTL (ms). Token validity is re-checked after this window. */
  cacheTtlMs?: number;
  timeoutMs?: number;
}

interface CacheEntry { user: CollabUser; at: number }

export class AccountDirectory {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly cacheTtlMs: number;
  private readonly timeoutMs: number;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(options: AccountDirectoryOptions) {
    this.baseUrl = String(options.baseUrl).replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.cacheTtlMs = options.cacheTtlMs ?? 15_000;
    this.timeoutMs = options.timeoutMs ?? 8000;
  }

  /** Validate an account bearer token. Returns null for invalid/expired tokens. */
  async me(token: string): Promise<CollabUser | null> {
    const clean = String(token || '').trim();
    if (!clean) return null;
    const cached = this.cache.get(clean);
    if (cached && Date.now() - cached.at < this.cacheTtlMs) return cached.user;
    try {
      const res = await this.fetchImpl(this.baseUrl + '/api/account/me', {
        headers: { Authorization: 'Bearer ' + clean, Accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) this.cache.delete(clean);
        return null;
      }
      const body = (await res.json()) as { profile?: { id?: string; username?: string; displayName?: string } };
      if (!body?.profile?.id || !body.profile.username) return null;
      const user: CollabUser = {
        id: String(body.profile.id),
        username: String(body.profile.username),
        displayName: String(body.profile.displayName || body.profile.username),
      };
      this.cache.set(clean, { user, at: Date.now() });
      return user;
    } catch {
      return null;
    }
  }

  /** Authenticated exact-username lookup via the account service. */
  async lookup(token: string, username: string): Promise<CollabUser | null> {
    try {
      const res = await this.fetchImpl(this.baseUrl + '/api/account/lookup?username=' + encodeURIComponent(username), {
        headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { profile?: { id?: string; username?: string; displayName?: string } };
      if (!body?.profile?.id || !body.profile.username) return null;
      return { id: String(body.profile.id), username: String(body.profile.username), displayName: String(body.profile.displayName || body.profile.username) };
    } catch {
      return null;
    }
  }

  invalidate(token: string): void {
    this.cache.delete(token);
  }

  clear(): void {
    this.cache.clear();
  }
}
