/**
 * Standalone entry point for the EasyTex remote account service.
 *
 * Deployed as /var/www/eastex-account/server.mjs and managed by pm2:
 *   PORT=4188 HOST=127.0.0.1 DATA_FILE=/var/www/eastex-account/data/accounts.json pm2 start server.mjs --name eastex-account
 *
 * Optional env:
 *   EASYTEX_ACCOUNT_INVITE_CODE  require this invite code for registration (recommended for private labs)
 *   EASYTEX_ACCOUNT_TRUST_PROXY  "0" to ignore X-Real-IP/X-Forwarded-For (default: trust local nginx)
 */
import { startAccountServer } from './remoteServer';
import { resolveEmailSender } from './emailSender';

async function main(): Promise<void> {
  const port = Number(process.env.PORT || 4188);
  const host = process.env.HOST || '127.0.0.1';
  const dataFile = process.env.DATA_FILE || '/var/www/eastex-account/data/accounts.json';
  const inviteCode = (process.env.EASYTEX_ACCOUNT_INVITE_CODE || process.env.ACCOUNT_INVITE_CODE || '').trim() || undefined;
  const trustProxy = !['0', 'false', 'off', 'no'].includes(String(process.env.EASYTEX_ACCOUNT_TRUST_PROXY || '').trim().toLowerCase());
  const emailVerificationRequired = !['0', 'false', 'off', 'no'].includes(String(process.env.EASYTEX_ACCOUNT_EMAIL_VERIFICATION_REQUIRED || '1').trim().toLowerCase());
  const email = resolveEmailSender({ env: process.env });
  const emailCodeTtlMs = Number(process.env.EASYTEX_ACCOUNT_EMAIL_CODE_TTL_SECONDS || 600) * 1000;
  const emailCodeCooldownMs = Number(process.env.EASYTEX_ACCOUNT_EMAIL_CODE_COOLDOWN_SECONDS || 60) * 1000;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('Invalid PORT: ' + process.env.PORT);
  if (!pathIsAbsolute(dataFile)) throw new Error('DATA_FILE must be an absolute path: ' + dataFile);
  const handle = await startAccountServer({
    dataFile,
    host,
    port,
    inviteCode,
    trustProxy,
    emailSender: email.sender,
    emailVerificationRequired,
    emailCodeTtlMs: Number.isFinite(emailCodeTtlMs) && emailCodeTtlMs > 0 ? emailCodeTtlMs : undefined,
    emailCodeCooldownMs: Number.isFinite(emailCodeCooldownMs) && emailCodeCooldownMs >= 0 ? emailCodeCooldownMs : undefined,
    log: (line) => console.log(line),
  });
  console.log('[eastex-account] ready on ' + handle.baseUrl + ' (users=' + handle.userCount() + ', inviteRequired=' + handle.inviteRequired + ', emailVerificationRequired=' + handle.emailVerificationRequired + ', emailSender=' + email.source + ', emailConfigured=' + handle.emailConfigured + ')');
  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    console.log('[eastex-account] ' + signal + ' received, shutting down');
    void handle.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => console.error('[eastex-account] unhandled rejection:', reason));
}

function pathIsAbsolute(value: string): boolean {
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value);
}

main().catch((error: unknown) => {
  console.error('[eastex-account] failed to start:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
