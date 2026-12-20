import { app, BrowserWindow, dialog, shell, session } from 'electron';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalService, listenLocalService, type LocalService } from '../server/app';
import { ACCOUNT_DEFAULT_API_BASE } from '../shared/accountContracts';

const dirname = path.dirname(fileURLToPath(import.meta.url));
// QA/automation hooks (only active when the env var is set; never change normal desktop behavior).
const userDataOverride = (process.env.EASYTEX_USER_DATA_DIR || '').trim();
if (userDataOverride) app.setPath('userData', path.resolve(userDataOverride));
const webPort = Number(process.env.EASYTEX_DESKTOP_WEB_PORT || 43880);
const origin = `http://127.0.0.1:${webPort}`;
const webRoot = path.resolve(dirname, '../dist');
let service: LocalService | undefined;
let webServer: http.Server | undefined;
let closing = false;
const mime: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.wasm': 'application/wasm' };

function openWebServer(apiPort: number): Promise<void> {
  webServer = http.createServer((req, res) => {
    if (req.headers.host !== `127.0.0.1:${webPort}`) { res.writeHead(403).end(); return; }
    let url: URL;
    try { url = new URL(req.url || '/', origin); } catch { res.writeHead(400).end(); return; }
    if (url.pathname.startsWith('/api/')) {
      const upstream = http.request({ hostname: '127.0.0.1', port: apiPort, method: req.method, path: url.pathname + url.search, headers: { ...req.headers, host: `127.0.0.1:${apiPort}` } }, (response) => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
      });
      upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end('Local service unavailable'); });
      req.pipe(upstream);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
    let decoded: string;
    try { decoded = decodeURIComponent(url.pathname); } catch { res.writeHead(400).end(); return; }
    const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
    const target = path.resolve(webRoot, relative);
    if (!target.startsWith(webRoot + path.sep)) { res.writeHead(403).end(); return; }
    fs.stat(target, (error, stat) => {
      if (error || !stat.isFile()) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Type': mime[path.extname(target).toLowerCase()] ?? 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
      if (req.method === 'HEAD') res.end(); else fs.createReadStream(target).on('error', () => res.destroy()).pipe(res);
    });
  });
  return new Promise((resolve, reject) => { webServer!.once('error', reject); webServer!.listen(webPort, '127.0.0.1', () => resolve()); });
}

async function start(): Promise<void> {
  const dataDir = path.join(app.getPath('userData'), 'local-service');
  // The packaged desktop app always requires a signed-in EasyTex account; the
  // remote account service is deployed behind HTTPS. QA/self-hosted builds can
  // override the account server URL with EASYTEX_ACCOUNT_API_BASE. Unpackaged
  // dev runs keep the gate off unless EASYTEX_REQUIRE_LOGIN=1.
  const envFlag = (name: string): boolean => ['1', 'true', 'yes', 'on'].includes(String(process.env[name] || '').trim().toLowerCase());
  const accountRequired = app.isPackaged || envFlag('EASYTEX_REQUIRE_LOGIN');
  const accountApiBase = String(process.env.EASYTEX_ACCOUNT_API_BASE || ACCOUNT_DEFAULT_API_BASE).trim();
  service = createLocalService({
    dataDir,
    allowedOrigins: [origin],
    port: 0,
    account: { required: accountRequired, apiBase: accountApiBase },
  });
  const apiPort = await listenLocalService(service, 0);
  await openWebServer(apiPort);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  const window = new BrowserWindow({ width: 1440, height: 920, minWidth: 900, minHeight: 600, title: 'EasyTex', autoHideMenuBar: true, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true } });
  window.webContents.setWindowOpenHandler(({ url }) => {
    try { const parsed = new URL(url); if (parsed.protocol === 'https:' || parsed.protocol === 'http:') void shell.openExternal(url); } catch { /* Ignore invalid URLs. */ }
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => { if (new URL(url).origin !== origin) event.preventDefault(); });
  await window.loadURL(origin);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { const window = BrowserWindow.getAllWindows()[0]; if (window) { if (window.isMinimized()) window.restore(); window.focus(); } });
  app.whenReady().then(start).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    dialog.showErrorBox('EasyTex 启动失败', `无法启动桌面服务：${message}\n如果端口 ${webPort} 被占用，请关闭占用程序后重试。`);
    app.quit();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (closing) return;
    event.preventDefault(); closing = true;
    void (async () => {
      try { await service?.close(); } catch { /* Continue shutdown. */ }
      service?.server.closeAllConnections(); service?.server.close();
      webServer?.closeAllConnections(); webServer?.close();
      app.quit();
    })();
  });
}
