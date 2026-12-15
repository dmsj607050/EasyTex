import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Isolated E2E/capture stack helpers.
 *
 * The stack owns:
 *  - a fresh temporary data directory (os.tmpdir()/eastex-e2e-XXXX/.eastex),
 *  - dedicated loopback ports for the local LaTeX service and the Vite preview server,
 *  - a child `scripts/preview.mjs` process that is always bound to that temp data dir.
 *
 * The repository's default `.eastex` directory (and any preview/server already running on
 * 4173/4317) is never touched. Callers snapshot `REPO_DATA_DIR` before/after and verify
 * the temp dir was used and removed; `finalizeIsolation` performs that verification.
 */

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_DATA_DIR = path.join(ROOT, '.eastex');
export const DEFAULT_E2E_WEB_PORT = 4183;
export const DEFAULT_E2E_SERVICE_PORT = 4327;
const RESERVED_PORTS = new Set([4173, 4317, 5173]);
const SEED_PROJECT_IDS = ['proj-geoanchor', 'proj-lumina', 'proj-sketchmesh'];

export function isKeepEnabled() {
  return ['1', 'true', 'yes', 'on'].includes(String(process.env.E2E_KEEP || '').trim().toLowerCase());
}

export function formatDuration(ms) {
  const value = Number(ms) || 0;
  if (value < 1000) return value.toFixed(0) + 'ms';
  if (value < 60000) return (value / 1000).toFixed(1) + 's';
  const totalSeconds = value / 1000;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds - minutes * 60;
  return minutes + 'm ' + seconds.toFixed(1) + 's';
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hashFile(file) {
  return sha256(fs.readFileSync(file));
}

function hasExited(child) {
  return !child || child.exitCode !== null || child.signalCode !== null;
}

/* ------------------------------- snapshots ------------------------------- */

function snapshotFile(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { exists: true, size: stat.size, mtimeMs: stat.mtimeMs, sha256: 'non-file' };
    return { exists: true, size: stat.size, mtimeMs: stat.mtimeMs, sha256: hashFile(file) };
  } catch {
    return { exists: false, size: 0, mtimeMs: 0, sha256: '' };
  }
}

function sameFileSnapshot(a, b) {
  if (!a || !b) return a === b;
  return a.exists === b.exists && a.size === b.size && a.mtimeMs === b.mtimeMs && a.sha256 === b.sha256;
}

/** Recursively snapshot a directory: file list, sizes, mtimes, sha256 hashes + a combined fingerprint. */
export function snapshotDir(dir) {
  const capturedAt = new Date().toISOString();
  if (!fs.existsSync(dir)) {
    return { dir, exists: false, capturedAt, files: {}, dirs: [], fileCount: 0, dirCount: 0, fingerprint: sha256('missing:' + dir) };
  }
  const files = {};
  const dirs = [];
  const walk = (abs, rel) => {
    const entries = fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const childAbs = path.join(abs, entry.name);
      const childRel = rel ? rel + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        dirs.push(childRel);
        walk(childAbs, childRel);
      } else if (entry.isFile()) {
        const stat = fs.statSync(childAbs);
        files[childRel] = { size: stat.size, mtimeMs: stat.mtimeMs, sha256: hashFile(childAbs) };
      } else if (entry.isSymbolicLink()) {
        files[childRel] = { size: 0, mtimeMs: 0, sha256: 'symlink:' + fs.readlinkSync(childAbs) };
      } else {
        files[childRel] = { size: 0, mtimeMs: 0, sha256: 'other' };
      }
    }
  };
  walk(dir, '');
  const fingerprint = sha256(JSON.stringify({ files, dirs }));
  return { dir, exists: true, capturedAt, files, dirs, fileCount: Object.keys(files).length, dirCount: dirs.length, fingerprint };
}

/** Compare two snapshots; returns [] when identical. */
export function diffSnapshots(before, after) {
  const changes = [];
  if (before.exists !== after.exists) {
    changes.push({ kind: before.exists ? 'removed-dir' : 'created-dir', path: '.', detail: before.exists ? 'directory disappeared' : 'directory appeared' });
    if (!before.exists || !after.exists) return changes;
  }
  const beforeFiles = before.files || {};
  const afterFiles = after.files || {};
  const names = [...new Set([...Object.keys(beforeFiles), ...Object.keys(afterFiles)])].sort();
  for (const name of names) {
    const b = beforeFiles[name];
    const a = afterFiles[name];
    if (!b && a) {
      changes.push({ kind: 'added', path: name, detail: 'sha256 ' + a.sha256.slice(0, 12) + '… size ' + a.size });
    } else if (b && !a) {
      changes.push({ kind: 'removed', path: name, detail: 'was sha256 ' + b.sha256.slice(0, 12) + '… size ' + b.size });
    } else if (b && a && (b.sha256 !== a.sha256 || b.size !== a.size || b.mtimeMs !== a.mtimeMs)) {
      const why = [];
      if (b.sha256 !== a.sha256) why.push('sha256 ' + b.sha256.slice(0, 12) + '… -> ' + a.sha256.slice(0, 12) + '…');
      if (b.size !== a.size) why.push('size ' + b.size + ' -> ' + a.size);
      if (b.mtimeMs !== a.mtimeMs) why.push('mtime ' + new Date(b.mtimeMs).toISOString() + ' -> ' + new Date(a.mtimeMs).toISOString());
      changes.push({ kind: 'modified', path: name, detail: why.join('; ') });
    }
  }
  const beforeDirs = new Set(before.dirs || []);
  const afterDirs = new Set(after.dirs || []);
  for (const dirName of [...new Set([...beforeDirs, ...afterDirs])].sort()) {
    if (!beforeDirs.has(dirName)) changes.push({ kind: 'added-dir', path: dirName + '/', detail: '' });
    else if (!afterDirs.has(dirName)) changes.push({ kind: 'removed-dir', path: dirName + '/', detail: '' });
  }
  return changes;
}

export function formatSnapshotChanges(changes, label = '.eastex') {
  return changes.map((c) => '  [' + c.kind + '] ' + label + '/' + c.path + (c.detail ? ' (' + c.detail + ')' : '')).join('\n');
}

export function summarizeSnapshot(snap, label = 'repo .eastex') {
  if (!snap || !snap.exists) return label + ': not present';
  return label + ': ' + snap.fileCount + ' files, ' + snap.dirCount + ' dirs, fingerprint ' + snap.fingerprint.slice(0, 16) + '…';
}

/* --------------------------------- ports --------------------------------- */

function canListen(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

function findFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen({ port: 0, host, exclusive: true }, () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function choosePort(preferred, label, explicit, avoid = []) {
  const raw = explicit === undefined || explicit === null ? '' : String(explicit).trim();
  if (raw) {
    const port = Number(raw);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid ' + label + ' port override "' + raw + '"');
    if (RESERVED_PORTS.has(port)) throw new Error(label + ' port override ' + port + ' is reserved for the live repo preview/service');
    if (avoid.includes(port)) throw new Error(label + ' port ' + port + ' collides with another stack port (' + avoid.join(', ') + ')');
    if (!(await canListen(port))) throw new Error(label + ' port ' + port + ' (from environment) is already in use on 127.0.0.1');
    return port;
  }
  if (!RESERVED_PORTS.has(preferred) && !avoid.includes(preferred) && (await canListen(preferred))) return preferred;
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const port = await findFreePort();
    if (port && !RESERVED_PORTS.has(port) && !avoid.includes(port)) return port;
  }
  throw new Error('Unable to find a free ' + label + ' port on 127.0.0.1');
}

async function waitPortReleased(port, timeoutMs = 4000) {
  if (!port) return true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await canListen(port)) return true;
    await sleep(120);
  }
  return canListen(port);
}

/* ---------------------------------- http --------------------------------- */

async function fetchWithTimeout(url, init = {}, timeoutMs = 5000) {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { ok: res.ok, status: res.status, text, json, error: '' };
  } catch (error) {
    return { ok: false, status: 0, text: '', json: null, error: String(error && error.message ? error.message : error) };
  }
}

function tailText(file, lines = 50) {
  try {
    const content = fs.readFileSync(file, 'utf8');
    const rows = content.split(/\r?\n/).filter((row) => row.length > 0);
    return rows.slice(-lines).join('\n');
  } catch {
    return '';
  }
}

/* ------------------------------ stack lifecycle ------------------------------ */

export async function createIsolatedStack(options = {}) {
  const root = options.root || ROOT;
  const keep = options.keep ?? isKeepEnabled();
  const log = options.log || ((...args) => console.log(...args));
  const requireSeedProjects = options.requireSeedProjects ?? true;
  const startupTimeoutMs = Number(options.startupTimeoutMs || process.env.E2E_STACK_TIMEOUT_MS || 60000);
  const envWarmTimeoutMs = Number(options.envWarmTimeoutMs || process.env.E2E_STACK_ENV_TIMEOUT_MS || 30000);
  const rawMode = String(options.mode || process.env.EASYTEX_E2E_STACK_MODE || 'preview').trim().toLowerCase();
  if (rawMode !== 'preview' && rawMode !== 'dev') {
    throw new Error('Invalid stack mode "' + rawMode + '" (expected "preview" or "dev")');
  }
  const stackMode = rawMode;
  const stackLabel = stackMode === 'dev' ? 'dev' : 'preview';
  const customDistDir = (options.distDir || process.env.EASYTEX_E2E_DIST_DIR || '').trim();

  const state = {
    started: false,
    stopped: false,
    keep,
    mode: stackMode,
    distDir: customDistDir ? path.resolve(root, customDistDir) : path.join(root, 'dist'),
    tempRoot: '',
    dataDir: '',
    webPort: 0,
    servicePort: 0,
    baseUrl: '',
    origins: '',
    logPath: '',
    startedAt: 0,
    readyAt: 0,
    auth: null,
    authToken: '',
    runtime: null,
    environment: null,
    timings: {},
    tempRemoved: false,
    kept: false,
    portsReleased: null,
    cleanupErrors: [],
    startedPreviewPid: null,
  };

  let child = null;
  let logFd = null;
  let exitInfo = null;
  let spawnError = null;
  let repoRuntimeBefore = null;
  let handlersInstalled = false;

  const logTail = (lines = 50) => (state.logPath ? tailText(state.logPath, lines) : '');

  function cleanupSync() {
    if (state.stopped) return;
    state.stopped = true;
    removeProcessHandlers();
    try {
      if (logFd !== null) { try { fs.closeSync(logFd); } catch { /* ignore */ } logFd = null; }
    } catch { /* ignore */ }
    const target = child;
    if (target && !hasExited(target) && target.pid) {
      try {
        if (process.platform === 'win32') {
          spawnSync('taskkill', ['/pid', String(target.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000, windowsHide: true });
        } else {
          try { process.kill(-target.pid, 'SIGKILL'); } catch { /* ignore */ }
          try { target.kill('SIGKILL'); } catch { /* ignore */ }
        }
      } catch { /* ignore */ }
    }
    if (!keep && state.tempRoot) {
      try { fs.rmSync(state.tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* ignore */ }
      state.tempRemoved = !fs.existsSync(state.tempRoot);
    }
  }

  function onProcessExit() {
    cleanupSync();
  }
  function onSigint() {
    cleanupSync();
    process.exit(130);
  }
  function onSigterm() {
    cleanupSync();
    process.exit(143);
  }
  function onSighup() {
    cleanupSync();
    process.exit(129);
  }
  function installProcessHandlers() {
    if (handlersInstalled) return;
    handlersInstalled = true;
    process.on('exit', onProcessExit);
    process.once('SIGINT', onSigint);
    process.once('SIGTERM', onSigterm);
    process.once('SIGHUP', onSighup);
  }
  function removeProcessHandlers() {
    if (!handlersInstalled) return;
    handlersInstalled = false;
    process.off('exit', onProcessExit);
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
    process.off('SIGHUP', onSighup);
  }

  function waitExit(target, timeoutMs) {
    if (!target || hasExited(target)) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        target.off('exit', onExit);
        resolve(value);
      };
      const onExit = () => finish(true);
      const timer = setTimeout(() => finish(hasExited(target)), timeoutMs);
      target.once('exit', onExit);
    });
  }

  async function killTree(target) {
    if (!target || hasExited(target)) return true;
    const pid = target.pid;
    if (process.platform === 'win32') {
      try {
        const result = spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 15000, windowsHide: true });
        if (result.error) throw result.error;
      } catch (error) {
        state.cleanupErrors.push('taskkill: ' + String(error && error.message ? error.message : error));
        try { target.kill('SIGKILL'); } catch { /* ignore */ }
      }
      if (await waitExit(target, 6000)) return true;
      try { target.kill('SIGKILL'); } catch { /* ignore */ }
      return waitExit(target, 3000);
    }
    try { process.kill(-pid, 'SIGTERM'); } catch { try { target.kill('SIGTERM'); } catch { /* ignore */ } }
    if (await waitExit(target, 5000)) return true;
    try { process.kill(-pid, 'SIGKILL'); } catch { try { target.kill('SIGKILL'); } catch { /* ignore */ } }
    return waitExit(target, 3000);
  }

  async function waitAuthenticated(apiPath, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now();
      const res = await fetchWithTimeout(
        state.baseUrl + apiPath,
        { method: 'GET', headers: { Origin: state.baseUrl, 'X-EasyTex-Token': state.authToken, Accept: 'application/json' } },
        Math.min(25000, Math.max(2500, remaining)),
      );
      last = res;
      if (res.status === 200 && res.json && res.json.ok === true) {
        const port = res.json.service && res.json.service.port;
        if (port !== undefined && port !== state.servicePort) {
          throw new Error('Service at ' + apiPath + ' reported port ' + port + ', expected isolated service port ' + state.servicePort);
        }
        return { ok: true, res };
      }
      if (hasExited(child)) break;
      await sleep(250);
    }
    return { ok: false, res: last };
  }

  async function start() {
    if (state.started) return stack;
    state.startedAt = Date.now();
    try {
      state.tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'eastex-e2e-'));
      state.dataDir = path.join(state.tempRoot, '.eastex');
      state.logPath = path.join(state.tempRoot, stackMode + '.log');
      const portOverrides = options.ports || {};
      const preferredServicePort = Number(portOverrides.service || process.env.EASYTEX_E2E_SERVICE_PORT || DEFAULT_E2E_SERVICE_PORT);
      const preferredWebPort = Number(portOverrides.web || process.env.EASYTEX_E2E_WEB_PORT || DEFAULT_E2E_WEB_PORT);
      state.servicePort = await choosePort(preferredServicePort, 'service', portOverrides.service ?? process.env.EASYTEX_E2E_SERVICE_PORT);
      state.webPort = await choosePort(preferredWebPort, 'web', portOverrides.web ?? process.env.EASYTEX_E2E_WEB_PORT, [state.servicePort]);
      state.baseUrl = 'http://127.0.0.1:' + state.webPort;
      state.origins = 'http://127.0.0.1:' + state.webPort + ',http://localhost:' + state.webPort;
      repoRuntimeBefore = snapshotFile(path.join(REPO_DATA_DIR, 'runtime.json'));

      log('[stack] temp data dir: ' + state.dataDir);
      log('[stack] starting isolated ' + stackLabel + ' stack: web ' + state.baseUrl + ', service 127.0.0.1:' + state.servicePort);

      logFd = fs.openSync(state.logPath, 'a');
      const childEnv = {
        ...process.env,
        EASYTEX_DATA_DIR: state.dataDir,
        EASYTEX_SERVICE_PORT: String(state.servicePort),
        EASYTEX_WEB_PORT: String(state.webPort),
        EASYTEX_DEV_PORT: String(state.webPort),
        EASYTEX_ALLOWED_ORIGINS: state.origins,
        EASYTEX_E2E_STACK: '1',
      };
      // E2E/capture override URLs must not leak into the isolated preview child.
      delete childEnv.E2E_BASE_URL;
      delete childEnv.CAPTURE_BASE_URL;
      if (customDistDir) childEnv.EASYTEX_DIST_DIR = state.distDir;
      else delete childEnv.EASYTEX_DIST_DIR;
      const stackScript = stackMode === 'dev' ? 'dev.mjs' : 'preview.mjs';
      child = spawn(process.execPath, [path.join(root, 'scripts', stackScript)], {
        cwd: root,
        env: childEnv,
        stdio: ['ignore', logFd, logFd],
        detached: process.platform !== 'win32',
        windowsHide: true,
      });
      state.startedPreviewPid = child.pid || null;
      try { fs.closeSync(logFd); } catch { /* ignore */ }
      logFd = null;
      child.once('error', (error) => { spawnError = error; });
      child.once('exit', (code, signal) => { exitInfo = { code, signal }; });
      installProcessHandlers();

      /* Phase 1: web root 200 + POST /api/auth with an allowlisted Origin. */
      const rootDeadline = Date.now() + startupTimeoutMs;
      let rootOk = false;
      let lastRoot = 'not probed';
      let lastAuth = 'not probed';
      while (Date.now() < rootDeadline) {
        if (spawnError) throw new Error('failed to spawn scripts/' + stackScript + ': ' + String(spawnError.message || spawnError));
        if (exitInfo || hasExited(child)) {
          throw new Error(stackLabel + ' stack exited before becoming ready (code=' + (exitInfo ? exitInfo.code : '?') + ', signal=' + (exitInfo ? exitInfo.signal : '?') + ')');
        }
        if (!rootOk) {
          const res = await fetchWithTimeout(state.baseUrl + '/', { method: 'GET' }, 2500);
          if (res.status === 200) {
            rootOk = true;
            state.timings.rootMs = Date.now() - state.startedAt;
          } else {
            lastRoot = res.error || 'HTTP ' + res.status;
          }
        }
        if (rootOk) {
          const auth = await fetchWithTimeout(
            state.baseUrl + '/api/auth',
            { method: 'POST', headers: { Origin: state.baseUrl, Accept: 'application/json' } },
            4000,
          );
          if (auth.status === 200 && auth.json && auth.json.token) {
            const reportedPort = auth.json.service && auth.json.service.port;
            if (reportedPort !== state.servicePort) {
              throw new Error('POST /api/auth reached service on port ' + reportedPort + ', expected isolated service port ' + state.servicePort + ' (check Vite /api proxy target wiring)');
            }
            state.auth = auth.json;
            state.authToken = auth.json.token;
            state.timings.authMs = Date.now() - state.startedAt;
            break;
          }
          lastAuth = auth.error || 'HTTP ' + auth.status + ' ' + auth.text.slice(0, 160);
        }
        await sleep(200);
      }
      if (!state.authToken) {
        throw new Error('isolated ' + stackLabel + ' stack did not become ready within ' + startupTimeoutMs + 'ms (root: ' + (rootOk ? '200' : lastRoot) + '; auth: ' + lastAuth + ')');
      }

      /* Phase 2: authenticated health check through the Vite proxy. */
      const health = await waitAuthenticated('/api/health', 12000);
      if (!health.ok) {
        const res = health.res;
        throw new Error('authenticated /api/health failed through the Vite proxy: ' + (res ? (res.error || 'HTTP ' + res.status + ' ' + res.text.slice(0, 160)) : 'timeout'));
      }
      state.timings.healthMs = Date.now() - state.startedAt;

      /* Phase 3: warm the LaTeX environment probe (~4s) so tests see a ready local service. */
      const envStartedAt = Date.now();
      const env = await waitAuthenticated('/api/environment', envWarmTimeoutMs);
      if (!env.ok) {
        const res = env.res;
        throw new Error('authenticated /api/environment did not complete within ' + envWarmTimeoutMs + 'ms: ' + (res ? (res.error || 'HTTP ' + res.status + ' ' + res.text.slice(0, 160)) : 'timeout'));
      }
      state.environment = env.res.json;
      state.timings.envMs = Date.now() - envStartedAt;
      state.timings.envTotalMs = Date.now() - state.startedAt;

      /* Phase 4: prove the temp data dir was really used by the service. */
      const runtimePath = path.join(state.dataDir, 'runtime.json');
      if (!fs.existsSync(runtimePath)) {
        throw new Error('service did not write runtime.json inside its temp data dir (' + runtimePath + '); isolated data dir is not being used');
      }
      const runtime = JSON.parse(fs.readFileSync(runtimePath, 'utf8'));
      if (runtime.port !== state.servicePort) {
        throw new Error('temp runtime.json reports port ' + runtime.port + ', expected ' + state.servicePort);
      }
      if (runtime.token !== state.authToken) {
        throw new Error('temp runtime.json token does not match the isolated service auth token');
      }
      state.runtime = runtime;
      for (const sub of ['projects', 'builds']) {
        const subDir = path.join(state.dataDir, sub);
        if (!fs.existsSync(subDir)) throw new Error('temp data dir was not initialised by the service: missing ' + sub + '/ in ' + state.dataDir);
      }
      const repoRuntimeAfter = snapshotFile(path.join(REPO_DATA_DIR, 'runtime.json'));
      if (!sameFileSnapshot(repoRuntimeBefore, repoRuntimeAfter)) {
        throw new Error('repo .eastex/runtime.json changed while starting the isolated stack; the stack is not isolated from repository data');
      }

      state.readyAt = Date.now();
      state.started = true;
      state.timings.totalStartupMs = state.readyAt - state.startedAt;
      log('[stack] ready in ' + formatDuration(state.timings.totalStartupMs) + ': ' + state.baseUrl + ' (service env detected in ' + state.timings.envMs + 'ms; temp data: ' + state.dataDir + ')');
      return stack;
    } catch (error) {
      const tail = logTail(60);
      const message = String(error && error.message ? error.message : error);
      if (tail && !message.includes('.log (tail)')) {
        const wrapped = new Error(message + '\n--- ' + stackMode + '.log (tail) ---\n' + tail);
        try { await stop(); } catch { /* ignore */ }
        throw wrapped;
      }
      try { await stop(); } catch { /* ignore */ }
      throw error;
    }
  }

  async function stop() {
    if (state.stopped) return state;
    state.stopped = true;
    removeProcessHandlers();
    try {
      if (logFd !== null) { try { fs.closeSync(logFd); } catch { /* ignore */ } logFd = null; }
    } catch { /* ignore */ }
    state.logTailText = logTail(80);
    if (child && !hasExited(child)) {
      await killTree(child);
    } else if (child) {
      await waitExit(child, 500);
    }
    try {
      const webReleased = await waitPortReleased(state.webPort, 4000);
      const serviceReleased = await waitPortReleased(state.servicePort, 4000);
      state.portsReleased = webReleased && serviceReleased;
    } catch {
      state.portsReleased = null;
    }
    if (!keep && state.tempRoot) {
      try {
        fs.rmSync(state.tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch (error) {
        state.cleanupErrors.push('remove temp dir: ' + String(error && error.message ? error.message : error));
      }
      if (fs.existsSync(state.tempRoot)) {
        await sleep(400);
        try {
          fs.rmSync(state.tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
        } catch (error) {
          state.cleanupErrors.push('remove temp dir (retry): ' + String(error && error.message ? error.message : error));
        }
      }
      state.tempRemoved = !fs.existsSync(state.tempRoot);
    }
    state.kept = fs.existsSync(state.tempRoot);
    state.stoppedAt = Date.now();
    state.stopDurationMs = state.stoppedAt - state.startedAt;
    return state;
  }

  /**
   * Verify that this run actually used the temporary data dir (not repo .eastex).
   * Call before stop()/finalizeIsolation() while the temp dir still exists.
   */
  function verifyUsed({ requireSeed = requireSeedProjects } = {}) {
    const problems = [];
    const tempRoot = state.tempRoot;
    const dataDir = state.dataDir;
    if (!tempRoot || !fs.existsSync(tempRoot)) problems.push('temp root missing: ' + tempRoot);
    if (!dataDir || !fs.existsSync(dataDir)) problems.push('temp data dir missing: ' + dataDir);
    const projectsDir = dataDir ? path.join(dataDir, 'projects') : '';
    const buildsDir = dataDir ? path.join(dataDir, 'builds') : '';
    if (!projectsDir || !fs.existsSync(projectsDir)) problems.push('temp projects dir was not created by the service: ' + projectsDir);
    if (!buildsDir || !fs.existsSync(buildsDir)) problems.push('temp builds dir was not created by the service: ' + buildsDir);
    const runtimePath = dataDir ? path.join(dataDir, 'runtime.json') : '';
    let runtime = null;
    if (!runtimePath || !fs.existsSync(runtimePath)) {
      problems.push('temp runtime.json missing: ' + runtimePath);
    } else {
      try {
        runtime = JSON.parse(fs.readFileSync(runtimePath, 'utf8'));
        if (runtime.port !== state.servicePort) problems.push('temp runtime.json port ' + runtime.port + ' != isolated service port ' + state.servicePort);
        if (state.authToken && runtime.token !== state.authToken) problems.push('temp runtime.json token does not match isolated auth token');
      } catch (error) {
        problems.push('temp runtime.json unreadable: ' + String(error && error.message ? error.message : error));
      }
    }
    let projectDirs = [];
    if (projectsDir && fs.existsSync(projectsDir)) {
      projectDirs = fs.readdirSync(projectsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
    }
    if (requireSeed) {
      for (const seed of SEED_PROJECT_IDS) {
        if (!projectDirs.includes(seed)) problems.push('seed project missing from temp data dir: ' + seed);
      }
    }
    const repoRuntimeUntouched = sameFileSnapshot(repoRuntimeBefore, snapshotFile(path.join(REPO_DATA_DIR, 'runtime.json')));
    if (!repoRuntimeUntouched) problems.push('repo .eastex/runtime.json changed during the isolated run');
    return {
      ok: problems.length === 0,
      problems,
      tempRoot,
      dataDir,
      projectsDir,
      runtimePath,
      runtimePort: runtime ? runtime.port : null,
      runtimeAllowedOrigins: runtime ? runtime.allowedOrigins : null,
      projectDirs,
      repoRuntimeUntouched,
    };
  }

  const stack = {
    get tempRoot() { return state.tempRoot; },
    get dataDir() { return state.dataDir; },
    get webPort() { return state.webPort; },
    get servicePort() { return state.servicePort; },
    get baseUrl() { return state.baseUrl; },
    get url() { return state.baseUrl; },
    get origins() { return state.origins; },
    get logPath() { return state.logPath; },
    get keep() { return keep; },
    get mode() { return state.mode; },
    get distDir() { return state.distDir; },
    get auth() { return state.auth; },
    get environment() { return state.environment; },
    get timings() { return state.timings; },
    get state() { return state; },
    start,
    stop,
    verifyUsed,
    logTail,
  };
  return stack;
}

/**
 * Build the production bundle (optional) and start an isolated stack in one call.
 * Reusable by future suites (e.g. scripts/e2e-v03.mjs) and scripts/capture.mjs:
 *
 *   const stack = await startIsolatedStack({ build: false, keep: false, ports: { web: 4183, service: 4327 } });
 *   // ... run tests against stack.baseUrl ...
 *   const report = await finalizeIsolation({ stack, beforeSnapshot, requireSeedProjects: true });
 *
 * Options:
 *   build: false (default) | true — run `npm run build` before starting (dist must exist otherwise)
 *   mode: 'preview' (default; serves dist via scripts/preview.mjs) | 'dev' (serves current src via
 *         scripts/dev.mjs — useful for drafting V0.3 UI tests before dist is rebuilt; env
 *         EASYTEX_E2E_STACK_MODE=dev is also honored)
 *   distDir: optional preview build output override (default repo dist/; env EASYTEX_E2E_DIST_DIR
 *            also honored). Useful to preview a draft build without touching dist/.
 *   keep: boolean — keep temp dir/log on stop (defaults to E2E_KEEP=1)
 *   ports: { web?: number, service?: number } — explicit dedicated ports (defaults 4183/4327, dynamic fallback;
 *          env EASYTEX_E2E_WEB_PORT / EASYTEX_E2E_SERVICE_PORT are also honored, ports wins)
 *   requireSeedProjects: boolean — require 3 seed project dirs in verifyUsed/finalizeIsolation
 *   startupTimeoutMs / envWarmTimeoutMs: startup budgets
 *   log: function(...args) — logging sink (default console.log)
 */
export async function startIsolatedStack(options = {}) {
  const log = options.log || ((...args) => console.log(...args));
  const root = options.root || ROOT;
  const mode = String(options.mode || process.env.EASYTEX_E2E_STACK_MODE || 'preview').trim().toLowerCase();
  if (mode !== 'preview' && mode !== 'dev') throw new Error('Invalid stack mode "' + mode + '" (expected "preview" or "dev")');
  if (options.build) {
    log('[stack] building production bundle (npm run build) ...');
    const result = spawnSync('npm run build', { cwd: root, stdio: 'inherit', shell: true, windowsHide: true });
    if (result.error) throw new Error('npm run build failed to start: ' + String(result.error.message || result.error));
    if (result.status !== 0) throw new Error('npm run build failed with exit code ' + result.status);
  }
  const configuredDistDir = (options.distDir || process.env.EASYTEX_E2E_DIST_DIR || '').trim();
  const distIndex = path.join(configuredDistDir ? path.resolve(root, configuredDistDir) : path.join(root, 'dist'), 'index.html');
  if (mode !== 'dev' && !fs.existsSync(distIndex)) {
    throw new Error('dist/index.html is missing; run "npm run build" before starting the isolated stack (or pass build: true)');
  }
  const stack = await createIsolatedStack({ ...options, root, log });
  await stack.start();
  return stack;
}

/** Run `npm run build` in the repo root (helper for future V0.3 E2E/capture entry points). */
export function buildProductionBundle({ root = ROOT, log = (...args) => console.log(...args) } = {}) {
  log('[stack] building production bundle (npm run build) ...');
  const result = spawnSync('npm run build', { cwd: root, stdio: 'inherit', shell: true, windowsHide: true });
  if (result.error) throw new Error('npm run build failed to start: ' + String(result.error.message || result.error));
  if (result.status !== 0) throw new Error('npm run build failed with exit code ' + result.status);
  return path.join(root, 'dist', 'index.html');
}

/**
 * Verify temp data was used, stop/clean the stack, snapshot repo .eastex again and compare.
 * Returns a report object; never throws for verification failures (inspect report.ok / problems).
 */
export async function finalizeIsolation({ stack, beforeSnapshot, requireSeedProjects = true, label = 'repo .eastex' }) {
  const used = stack.verifyUsed({ requireSeed: requireSeedProjects });
  const stopState = await stack.stop();
  const afterSnapshot = snapshotDir(REPO_DATA_DIR);
  const changes = diffSnapshots(beforeSnapshot, afterSnapshot);
  const tempExists = Boolean(stack.tempRoot && fs.existsSync(stack.tempRoot));
  const kept = Boolean(stopState.keep && tempExists);
  const cleaned = stopState.keep ? !tempExists : Boolean(stopState.tempRemoved && !tempExists);
  const problems = [];
  if (!used.ok) problems.push(...used.problems);
  if (stopState.cleanupErrors && stopState.cleanupErrors.length) problems.push(...stopState.cleanupErrors);
  if (!stopState.keep && !cleaned) problems.push('temp dir was not cleaned up: ' + stack.tempRoot);
  if (changes.length) problems.push(label + ' changed during the isolated run:\n' + formatSnapshotChanges(changes, label));
  return {
    ok: problems.length === 0,
    problems,
    used,
    stopState,
    afterSnapshot,
    changes,
    cleaned,
    kept,
    tempExists,
    label,
  };
}

export function formatIsolationReport({ stack, beforeSnapshot, report, includeStack = true }) {
  const lines = [];
  if (includeStack) {
    lines.push('  stack: ' + stack.baseUrl + ' (' + (stack.mode || 'preview') + ' mode; web ' + stack.webPort + ', service ' + stack.servicePort + '); startup ' + formatDuration(stack.timings.totalStartupMs || 0) + ' (root ' + (stack.timings.rootMs ?? '?') + 'ms, auth ' + (stack.timings.authMs ?? '?') + 'ms, env detection ' + (stack.timings.envMs ?? '?') + 'ms)');
  }
  lines.push('  temp data dir: ' + stack.dataDir);
  lines.push('  temp data used: ' + (report.used.ok ? 'yes' : 'NO') + ' (project dirs: ' + (report.used.projectDirs.join(', ') || 'none') + '; runtime.json port ' + report.used.runtimePort + ', projects/builds initialized)');
  if (report.kept) lines.push('  temp cleanup: KEPT (E2E_KEEP=1) at ' + stack.tempRoot);
  else lines.push('  temp cleanup: ' + (report.cleaned ? 'yes (temp dir removed)' : 'NO — temp dir still exists: ' + stack.tempRoot));
  if (report.stopState.portsReleased !== null && report.stopState.portsReleased !== undefined) {
    lines.push('  ports released: ' + (report.stopState.portsReleased ? 'yes' : 'NO (web ' + stack.webPort + ', service ' + stack.servicePort + ')'));
  }
  lines.push('  ' + summarizeSnapshot(beforeSnapshot, 'repo .eastex before') + ' -> ' + (report.changes.length ? 'CHANGED (' + report.changes.length + ' entries)' : 'unchanged'));
  if (report.changes.length) lines.push(formatSnapshotChanges(report.changes, '.eastex'));
  return lines.join('\n');
}
