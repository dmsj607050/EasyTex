import fs from 'node:fs';
import path from 'node:path';
import { SERVICE_NAME, SERVICE_PROTOCOL, SERVICE_VERSION, resolveDataDir, resolvePort } from './config';
import { createLocalService, listenLocalService } from './app';
import { resolveAllowedOrigins } from './config';

async function main(): Promise<void> {
  const port = resolvePort();
  const dataDir = resolveDataDir();
  const service = createLocalService({ dataDir, allowedOrigins: resolveAllowedOrigins(), port });
  try {
    await listenLocalService(service, port);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/EADDRINUSE/i.test(message)) {
      console.error('[EasyTex local service] port ' + port + ' is already in use. Is another EasyTex service running?');
      process.exit(1);
    }
    throw error;
  }
  // Keep runtime.json inside the active data dir so isolated stacks (EASYTEX_DATA_DIR)
  // never read or write the repository's default .eastex directory.
  const runtimeDir = dataDir;
  fs.mkdirSync(runtimeDir, { recursive: true });
  const runtimeFile = path.join(runtimeDir, 'runtime.json');
  const runtime = {
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    protocol: SERVICE_PROTOCOL,
    port,
    token: service.auth.token,
    allowedOrigins: service.runtime.allowedOrigins,
    pid: process.pid,
    startedAt: new Date().toISOString(),
  };
  try {
    fs.writeFileSync(runtimeFile, JSON.stringify(runtime, null, 2), { encoding: 'utf8', mode: 0o600 });
  } catch {
    /* runtime file is a convenience for tooling; not required for API calls */
  }
  console.log('[EasyTex local service] listening on http://127.0.0.1:' + port + ' (loopback only, token auth, shell escape disabled)');

  let closing = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    console.log('[EasyTex local service] ' + signal + ' received, shutting down...');
    try {
      await service.close();
    } catch {
      /* ignore */
    }
    try {
      if (fs.existsSync(runtimeFile)) fs.rmSync(runtimeFile, { force: true });
    } catch {
      /* ignore */
    }
    service.server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error('[EasyTex local service] fatal:', error);
  process.exit(1);
});
