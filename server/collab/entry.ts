/**
 * Standalone entry for the EasyTex collab service.
 * Deployed: /var/www/eastex-collab/server.mjs (pm2 eastex-collab, 127.0.0.1:4190)
 * Nginx: location /eastex-collab/ -> http://127.0.0.1:4190/ (WS upgrade).
 */
import { startCollabServer } from './server';

async function main(): Promise<void> {
  const port = Number(process.env.PORT || 4190);
  const host = process.env.HOST || '127.0.0.1';
  const dataDir = process.env.DATA_DIR || '/var/www/eastex-collab/data';
  const accountBaseUrl = process.env.EASYTEX_ACCOUNT_INTERNAL_URL || 'http://127.0.0.1:4188';
  const publicBaseUrl = process.env.EASYTEX_COLLAB_PUBLIC_URL || 'https://nucrobot.online/eastex-collab';
  const allowedOrigins = (process.env.EASYTEX_COLLAB_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const autoVersionMs = Number(process.env.EASYTEX_COLLAB_AUTO_VERSION_MS || 120000);
  const compileTimeoutMs = Number(process.env.EASYTEX_COLLAB_COMPILE_TIMEOUT_MS || 300000);
  const sessionRecheckMs = Number(process.env.EASYTEX_COLLAB_SESSION_RECHECK_MS || 30000);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('Invalid PORT: ' + process.env.PORT);
  if (!dataDir.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(dataDir)) throw new Error('DATA_DIR must be absolute: ' + dataDir);
  const handle = await startCollabServer({
    dataDir,
    accountBaseUrl,
    host,
    port,
    publicBaseUrl,
    ...(allowedOrigins.length ? { allowedOrigins } : {}),
    ...(Number.isFinite(autoVersionMs) ? { autoVersionIntervalMs: autoVersionMs } : {}),
    ...(Number.isFinite(compileTimeoutMs) ? { compileTimeoutMs } : {}),
    ...(Number.isFinite(sessionRecheckMs) ? { sessionRecheckMs } : {}),
    log: (line) => console.log(line),
  });
  console.log('[eastex-collab] ready on ' + handle.baseUrl + ' (data=' + dataDir + ', account=' + accountBaseUrl + ', projects=' + handle.stats().projects + ')');
  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    console.log('[eastex-collab] ' + signal + ' received, shutting down');
    void handle.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => console.error('[eastex-collab] unhandled rejection:', reason));
}

main().catch((error: unknown) => {
  console.error('[eastex-collab] failed to start:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
