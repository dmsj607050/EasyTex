import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const servicePort = Number(process.env.EASYTEX_SERVICE_PORT || 4317);
const runtimeFile = path.join(root, '.eastex', 'runtime.json');
const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');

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
      headers: { 'X-EasyTex-Token': runtime.token, Origin: 'http://127.0.0.1:4173' },
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

let service = null;
let vite = null;
let shuttingDown = false;

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  try { if (vite && !vite.killed) vite.kill(); } catch { /* ignore */ }
  if (service && !service.killed) {
    try { service.kill(); } catch { /* ignore */ }
    if (process.platform === 'win32' && service.pid) {
      try { spawn('taskkill', ['/pid', String(service.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignore */ }
    }
  }
  setTimeout(() => process.exit(code), 200);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

async function main() {
  const reused = await serviceAlive();
  if (!reused) {
    console.log('[EasyTex] starting local LaTeX service on 127.0.0.1:' + servicePort + ' ...');
    service = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
      cwd: root,
      env: { ...process.env, EASYTEX_SERVICE_PORT: String(servicePort) },
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    const startedAt = Date.now();
    let ok = false;
    while (Date.now() - startedAt < 20000) {
      if (await serviceAlive()) { ok = true; break; }
      await new Promise((r) => setTimeout(r, 200));
    }
    if (!ok) console.error('[EasyTex] local service did not become ready; preview will show demo mode.');
  } else {
    console.log('[EasyTex] reusing local LaTeX service on 127.0.0.1:' + servicePort);
  }
  vite = spawn(process.execPath, [viteBin, 'preview', '--host', '127.0.0.1', '--port', '4173', ...process.argv.slice(2)], {
    cwd: root,
    env: { ...process.env },
    stdio: 'inherit',
  });
  vite.on('exit', (code) => shutdown(code ?? 0));
}

main().catch((error) => {
  console.error('[EasyTex] failed to start preview:', error);
  shutdown(1);
});
