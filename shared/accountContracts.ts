/**
 * EasyTex account contracts (V0.5 account system).
 *
 * Shared by:
 * - the standalone remote account service (server/account/remoteServer.ts),
 * - the local-service account proxy (server/account/localRoutes.ts),
 * - the renderer login/register UI (src/components/account/*, src/services/accountClient.ts).
 */

export interface AccountProfile {
  id: string;
  username: string;
  displayName: string;
  createdAt: string;
  /** Verified email (absent for legacy accounts created before email verification existed). */
  email?: string;
}

export interface AccountSession {
  token: string;
  expiresAt: string;
  profile: AccountProfile;
}

export interface AccountStatusResponse {
  /** Whether this EasyTex instance requires a signed-in account. */
  required: boolean;
  authenticated: boolean;
  /** Remote account service base URL (informational; shown on the login screen). */
  apiBase: string;
  profile?: AccountProfile | null;
  expiresAt?: string;
  /** True when the required account service could not be reached. */
  unreachable?: boolean;
  /** True when the server requires an invite code for registration. */
  inviteRequired?: boolean;
  /** True when the server requires an email verification code for registration/reset. */
  emailCodeRequired?: boolean;
  /** True when the server has a working email sender configured. */
  emailConfigured?: boolean;
}

export interface AccountRegisterRequest {
  username: string;
  displayName?: string;
  password: string;
  inviteCode?: string;
  email?: string;
  emailCode?: string;
}

export type AccountEmailCodePurpose = 'register' | 'reset';

export interface AccountEmailCodeRequest {
  email: string;
  purpose: AccountEmailCodePurpose;
}

export interface AccountEmailCodeResponse {
  ok: true;
  expiresInSeconds: number;
  cooldownSeconds: number;
  message?: string;
}

export interface AccountPasswordResetRequest {
  email: string;
  code: string;
  newPassword: string;
}

export interface AccountPasswordResetResponse {
  ok: true;
}

export interface AccountLoginRequest {
  username: string;
  password: string;
}

export interface AccountPasswordChangeRequest {
  currentPassword: string;
  newPassword: string;
}

export type AccountErrorCode =
  | 'invalid-request'
  | 'invalid-username'
  | 'invalid-display-name'
  | 'invalid-password'
  | 'weak-password'
  | 'invalid-email'
  | 'invalid-email-code'
  | 'email-code-required'
  | 'email-taken'
  | 'email-not-configured'
  | 'email-send-failed'
  | 'invite-required'
  | 'invite-invalid'
  | 'username-taken'
  | 'invalid-credentials'
  | 'account-disabled'
  | 'unauthorized'
  | 'session-expired'
  | 'rate-limited'
  | 'not-found'
  | 'method-not-allowed'
  | 'payload-too-large'
  | 'account-unreachable'
  | 'internal-error';

export interface AccountErrorBody {
  error: {
    code: AccountErrorCode | string;
    message: string;
    retryAfterSeconds?: number;
  };
}

export interface AccountPasswordChangeResponse {
  ok: true;
  revokedSessions: number;
}

export interface AccountLogoutResponse {
  ok: true;
}

export const ACCOUNT_USERNAME_MIN = 3;
export const ACCOUNT_USERNAME_MAX = 32;
export const ACCOUNT_DISPLAY_NAME_MAX = 32;
export const ACCOUNT_PASSWORD_MIN = 8;
export const ACCOUNT_PASSWORD_MAX = 72;
export const ACCOUNT_SESSION_DAYS = 30;
export const ACCOUNT_EMAIL_CODE_LENGTH = 6;
export const ACCOUNT_EMAIL_CODE_TTL_SECONDS = 10 * 60;
export const ACCOUNT_EMAIL_CODE_COOLDOWN_SECONDS = 60;
export const ACCOUNT_DEFAULT_API_BASE = 'https://nucrobot.online/eastex-api';
export const ACCOUNT_API_PREFIX = '/eastex-api';

export function normalizeAccountUsername(raw: unknown): string {
  return String(raw ?? '').trim().normalize('NFC');
}

export function usernameKey(username: string): string {
  return username.toLowerCase();
}

/** Validate a username; returns a canonical error code or null when valid. */
export function validateAccountUsername(raw: unknown): { value: string; error: AccountErrorCode | null } {
  const value = normalizeAccountUsername(raw);
  if (value.length < ACCOUNT_USERNAME_MIN || value.length > ACCOUNT_USERNAME_MAX) {
    return { value, error: 'invalid-username' };
  }
  // Letters (incl. Chinese), digits, underscore and hyphen only. No spaces/control chars.
  if (!/^[\p{L}\p{N}_-]+$/u.test(value)) return { value, error: 'invalid-username' };
  if (/^(admin|administrator|root|system|eastex|support|official)$/i.test(value)) {
    return { value, error: 'invalid-username' };
  }
  return { value, error: null };
}

export function normalizeAccountDisplayName(raw: unknown, fallback: string): { value: string; error: AccountErrorCode | null } {
  if (raw === undefined || raw === null || String(raw).trim() === '') return { value: fallback, error: null };
  const value = String(raw).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!value) return { value: fallback, error: null };
  if (value.length > ACCOUNT_DISPLAY_NAME_MAX) return { value, error: 'invalid-display-name' };
  return { value, error: null };
}

const WEAK_PASSWORDS = new Set([
  '12345678',
  '123456789',
  '1234567890',
  'password',
  'password1',
  'password123',
  'qwerty123',
  'qwertyui',
  'abc12345',
  '11111111',
  '00000000',
  '88888888',
  'iloveyou',
  'admin123',
  'eastex123',
]);

/** Validate a password; returns a canonical error code or null when valid. */
export function validateAccountPassword(raw: unknown, username?: string): { value: string; error: AccountErrorCode | null } {
  const value = String(raw ?? '');
  if (value.length < ACCOUNT_PASSWORD_MIN || value.length > ACCOUNT_PASSWORD_MAX) {
    return { value, error: 'invalid-password' };
  }
  if (/\s/.test(value) || /[\u0000-\u001f\u007f]/.test(value)) return { value, error: 'invalid-password' };
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) return { value, error: 'weak-password' };
  if (WEAK_PASSWORDS.has(value.toLowerCase())) return { value, error: 'weak-password' };
  const key = username ? usernameKey(username) : '';
  if (key.length >= 3 && value.toLowerCase().includes(key)) return { value, error: 'weak-password' };
  return { value, error: null };
}

export function accountInitials(profile: Pick<AccountProfile, 'username' | 'displayName'> | null | undefined): string {
  if (!profile) return 'LC';
  const source = (profile.displayName || profile.username || '').trim();
  if (!source) return 'U';
  // For CJK names, use the last character (common convention) or first two chars for two-char names.
  if (/^[\u3400-\u9fff]+$/.test(source)) {
    return source.length <= 2 ? source : source.slice(-2);
  }
  const parts = source.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return source.slice(0, 2).toUpperCase();
}

/** Normalize an email address for storage/lookup (trim + lowercase). */
export function normalizeAccountEmail(raw: unknown): string {
  return String(raw ?? '').trim().toLowerCase();
}

const EMAIL_RE = /^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

/** Validate and normalize an email address; returns null error when valid. */
export function validateAccountEmail(raw: unknown): { value: string; error: AccountErrorCode | null } {
  const value = normalizeAccountEmail(raw);
  if (!value || value.length > 254) return { value, error: 'invalid-email' };
  const at = value.indexOf('@');
  if (at <= 0 || at > 64 || value.length - at - 1 > 253) return { value, error: 'invalid-email' };
  if (!EMAIL_RE.test(value)) return { value, error: 'invalid-email' };
  return { value, error: null };
}

export function isValidEmailCode(raw: unknown): boolean {
  return /^\d{6}$/.test(String(raw ?? '').trim());
}
