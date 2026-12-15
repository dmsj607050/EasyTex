import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const servicePort = Number(process.env.EASYTEX_SERVICE_PORT || 4317);
const webPort = Number(process.env.EASYTEX_WEB_PORT || 4173);
const rawDataDir = (process.env.EASYTEX_DATA_DIR || '').trim();
const isolated = rawDataDir.length > 0;
const dataDir = isolated ? path.resolve(rawDataDir) : path.join(root, '.eastex');
const runtimeFile = path.join(dataDir, 'runtime.json');
const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
const webOrigin = 'http://127.0.0.1:' + webPort;
// Optional custom build output (used by draft E2E runs so a temporary V0.3 build can be
// previewed without touching the repository dist/ used by the live preview).
const customDistDir = (process.env.EASYTEX_DIST_DIR || '').trim();
// Vite 8 locks preview/dev processes per project; an explicitly configured port means the
// caller wants a dedicated instance (e.g. the isolated E2E stack) alongside the default preview.
const bypassViteLock = Boolean((process.env.EASYTEX_WEB_PORT || '').trim()) || isolated;

/** Default allowlist for the local service when the caller did not provide EASYTEX_ALLOWED_ORIGINS. */
function defaultAllowedOrigins() {
  const ports = new Set([5173, 4173, webPort]);
  const origins = [];
  for (const port of ports) origins.push('http://127.0.0.1:' + port, 'http://localhost:' + port);
  return Array.from(new Set(origins)).join(',');
}

function readRuntime() {
  try {
    const data = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
    if (data && data.port === servicePort && data.token) return data;
  } catch { /* not running */ }
  return null;
}

async function serviceAlive() {
  const runtime = readRuntime();
  if (!runtime) return false;
  try {
    const res = await fetch('http://127.0.0.1:' + runtime.port + '/api/health', {
      headers: { 'X-EasyTex-Token': runtime.token, Origin: webOrigin },
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

let service = null;
let vite = null;
let shutdownCode = 0;
let shuttingDown = false;

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  shutdownCode = code;
  try { if (vite && !vite.killed) vite.kill(); } catch { /* ignore */ }
  if (service && !service.killed) {
    try {
      if (process.platform === 'win32' && service.pid) {
        spawnSync('taskkill', ['/pid', String(service.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000, windowsHide: true });
      } else {
        service.kill();
      }
    } catch { /* ignore */ }
  }
  setTimeout(() => process.exit(shutdownCode), 200);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

async function waitForService(timeoutMs = 30000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await serviceAlive()) return true;
    if (service && service.exitCode !== null) return false;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

async function waitForWeb(timeoutMs = 20000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const res = await fetch(webOrigin + '/', { signal: AbortSignal.timeout(1500) });
      if (res.ok) return true;
    } catch { /* not ready yet */ }
    if (vite && vite.exitCode !== null) return false;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

async function main() {
  let reused = false;
  if (isolated) {
    // Isolated mode: always start our own service bound to EASYTEX_DATA_DIR; never reuse a
    // service that may belong to the repository's default .eastex data dir.
    console.log('[EasyTex] isolated data dir: ' + dataDir);
  } else {
    reused = await serviceAlive();
  }

  if (!reused) {
    const serviceEnv = { ...process.env, EASYTEX_SERVICE_PORT: String(servicePort), EASYTEX_DATA_DIR: dataDir };
    if (!process.env.EASYTEX_ALLOWED_ORIGINS) serviceEnv.EASYTEX_ALLOWED_ORIGINS = defaultAllowedOrigins();
    console.log('[EasyTex] starting local LaTeX service on 127.0.0.1:' + servicePort + (isolated ? ' (data: ' + dataDir + ')' : '') + ' ...');
    service = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
      cwd: root,
      env: serviceEnv,
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    service.on('exit', (code) => {
      if (!shuttingDown) console.error('[EasyTex] local service exited with code ' + code);
      if (isolated && !shuttingDown) shutdown(1);
    });
    const ok = await waitForService(30000);
    if (!ok) {
      if (isolated) {
        console.error('[EasyTex] isolated local service did not become ready on 127.0.0.1:' + servicePort + '; aborting preview.');
        shutdown(1);
        return;
      }
      console.error('[EasyTex] local service did not become ready; preview will show demo mode.');
    } else {
      console.log('[EasyTex] local LaTeX service ready on 127.0.0.1:' + servicePort);
    }
  } else {
    console.log('[EasyTex] reusing local LaTeX service on 127.0.0.1:' + servicePort);
  }

  const viteEnv = { ...process.env, EASYTEX_SERVICE_PORT: String(servicePort), EASYTEX_WEB_PORT: String(webPort), EASYTEX_DATA_DIR: dataDir };
  const viteArgs = [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(webPort)];
  if (bypassViteLock) viteArgs.push('--bypass-lock');
  if (customDistDir) viteArgs.push('--outDir', path.resolve(customDistDir));
  viteArgs.push(...process.argv.slice(2));
  vite = spawn(process.execPath, viteArgs, {
    cwd: root,
    env: viteEnv,
    stdio: 'inherit',
  });
  vite.on('exit', (code) => shutdown(code ?? 0));
  const webReady = await waitForWeb(20000);
  if (webReady) console.log('[EasyTex] preview ready at ' + webOrigin + (isolated ? ' (isolated data: ' + dataDir + ')' : ''));
}

main().catch((error) => {
  console.error('[EasyTex] failed to start preview:', error);
  shutdown(1);
});
