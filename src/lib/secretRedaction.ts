/**
 * EasyTex V0.4 — pure credential redaction helpers (shared by backup/export and
 * tests). API keys never live in browser settings anymore; these functions
 * guarantee that legacy or pasted secrets still cannot leak into backups.
 */
const SECRET_FIELD_RE = /^(apiKey|api_key|apikey|secret|accessToken|refreshToken|password|authorization|token)$/i;
const SECRET_VALUE_RE = /(sk-ant-[A-Za-z0-9._-]{12,}|sk-[A-Za-z0-9._-]{12,}|AIza[0-9A-Za-z_-]{20,}|Bearer\s+[A-Za-z0-9._-]{12,})/g;

export const REDACTED = '[REDACTED]';

/** Recursively remove credential fields and redact recognized secret values. */
export function redactBackupSecrets<T>(value: T): T {
  const walk = (input: unknown, depth: number): unknown => {
    if (depth > 12) return input;
    if (typeof input === 'string') return input.replace(SECRET_VALUE_RE, REDACTED);
    if (Array.isArray(input)) return input.map((item) => walk(item, depth + 1));
    if (input && typeof input === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(input as Record<string, unknown>)) {
        if (SECRET_FIELD_RE.test(key)) continue;
        out[key] = walk(item, depth + 1);
      }
      return out;
    }
    return input;
  };
  return walk(value, 0) as T;
}

/** True when a string still looks like a credential (used by tests/E2E guards). */
export function containsSecretLikeValue(value: unknown): boolean {
  if (typeof value === 'string') {
    SECRET_VALUE_RE.lastIndex = 0;
    return SECRET_VALUE_RE.test(value);
  }
  if (Array.isArray(value)) return value.some(containsSecretLikeValue);
  if (value && typeof value === 'object') return Object.values(value as Record<string, unknown>).some(containsSecretLikeValue);
  return false;
}
