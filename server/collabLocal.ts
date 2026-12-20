/**
 * Local-service bridge for the collab workspace.
 *
 *  - GET  /api/collab/session       returns collab API base + account token for
 *                                   the renderer (only when account login is required
 *                                   and a local account session exists)
 *  - POST /api/collab/local-compile  compiles a server-provided snapshot with the
 *                                   user's local TeX installation (trusted desktop)
 *
 * The collab server has no TeX; compile jobs are snapshot-based and executed by
 * the initiating desktop. This avoids executing untrusted LaTeX on the shared
 * server. Files are written to a fresh temp directory and compiled with
 * -no-shell-escape; this is suitable for a trusted lab only (not a public sandbox).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { validateCollabPath } from '../shared/collabContracts';
import { resolveExecutable } from './environment';

export const COLLAB_DEFAULT_API_BASE = 'https://nucrobot.online/eastex-collab';
const COMPILE_TIMEOUT_MS = 120_000;
const MAX_LOG_BYTES = 512 * 1024;
const MAX_INPUT_BYTES = 40 * 1024 * 1024;
const MAX_PDF_BYTES = 30 * 1024 * 1024;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(Buffer.byteLength(payload)), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(payload);
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      total += chunk.length;
      if (total > MAX_INPUT_BYTES + 8 * 1024 * 1024) {
        done = true;
        reject(new Error('request too large'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        const parsed = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return reject(new Error('invalid JSON'));
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new Error('invalid JSON'));
      }
    });
    req.on('error', () => { if (!done) { done = true; reject(new Error('request error')); } });
  });
}

interface RunResult { code: number | null; timedOut: boolean; log: string }

function runProcess(exe: string, args: string[], cwd: string, timeoutMs: number): Promise<RunResult> {
  return new Promise((resolve) => {
    let output = '';
    let timedOut = false;
    let finished = false;
    let child;
    try {
      child = spawn(exe, args, { cwd, env: { ...process.env, openin_any: 'p', openout_any: 'p' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ code: -1, timedOut: false, log: '无法启动 ' + path.basename(exe) + ': ' + (error instanceof Error ? error.message : String(error)) });
      return;
    }
    const append = (chunk: Buffer) => {
      if (Buffer.byteLength(output) >= MAX_LOG_BYTES) return;
      output += chunk.toString('utf8');
      if (output.length > MAX_LOG_BYTES) output = output.slice(0, MAX_LOG_BYTES);
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);
    child.on('error', (error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      append(Buffer.from('\n' + String(error.message)));
      resolve({ code: -1, timedOut, log: output.slice(-MAX_LOG_BYTES) });
    });
    child.on('close', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ code, timedOut, log: output.slice(-MAX_LOG_BYTES) });
    });
  });
}

export async function handleCollabLocalCompile(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let body: Record<string, unknown>;
  try {
    body = await readJson(req);
  } catch (error) {
    sendJson(res, 400, { error: { code: 'invalid-request', message: error instanceof Error && error.message === 'request too large' ? '快照内容过大。' : '请求格式不正确。' } });
    return;
  }
  const engine = String(body.engine || 'pdflatex');
  if (!['pdflatex', 'xelatex', 'lualatex'].includes(engine)) {
    sendJson(res, 400, { error: { code: 'invalid-engine', message: '不支持的编译引擎。' } });
    return;
  }
  const mainCheck = validateCollabPath(body.mainFile);
  if (mainCheck.error || !mainCheck.path.endsWith('.tex')) {
    sendJson(res, 400, { error: { code: 'invalid-main-file', message: '主文件必须是 .tex 文件。' } });
    return;
  }
  const mainFile = mainCheck.path;
  const rawFiles = Array.isArray(body.files) ? body.files : [];
  if (!rawFiles.length) {
    sendJson(res, 400, { error: { code: 'invalid-request', message: '快照中没有文件。' } });
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eastex-collab-compile-'));
  try {
    let total = 0;
    let hasMain = false;
    for (const raw of rawFiles) {
      if (!raw || typeof raw !== 'object') throw new Error('invalid file entry');
      const f = raw as Record<string, unknown>;
      const pc = validateCollabPath(f.path);
      if (pc.error) throw new Error(pc.error);
      const target = path.resolve(tmp, pc.path);
      if (!target.startsWith(tmp + path.sep)) throw new Error('path traversal blocked');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (pc.path === mainFile) hasMain = true;
      if (f.kind === 'binary' || f.contentBase64 !== undefined) {
        const buf = Buffer.from(String(f.contentBase64 || ''), 'base64');
        total += buf.length;
        if (total > MAX_INPUT_BYTES) throw new Error('快照总大小超过上限');
        fs.writeFileSync(target, buf);
      } else {
        const text = String(f.text ?? '');
        total += Buffer.byteLength(text, 'utf8');
        if (total > MAX_INPUT_BYTES) throw new Error('快照总大小超过上限');
        fs.writeFileSync(target, text, 'utf8');
      }
    }
    if (!hasMain) throw new Error('快照中缺少主文件：' + mainFile);
    const exe = resolveExecutable(engine);
    if (!exe) {
      sendJson(res, 200, { success: false, engine, exitCode: -1, durationMs: 0, log: '本机未找到 ' + engine + '，请安装 TeX Live 后重试。', pdfBase64: '' });
      return;
    }
    const started = Date.now();
    let log = '';
    const args = ['-interaction=nonstopmode', '-file-line-error', '-no-shell-escape', '-halt-on-error', mainFile];
    let last = await runProcess(exe, args, tmp, COMPILE_TIMEOUT_MS);
    log += last.log;
    if (last.timedOut) {
      sendJson(res, 200, { success: false, engine, exitCode: null, durationMs: Date.now() - started, log: log + '\n编译超时（120 秒）。', pdfBase64: '' });
      return;
    }
    let code = last.code;
    const mainNoExt = mainFile.replace(/\.tex$/i, '');
    const auxPath = path.join(tmp, mainNoExt + '.aux');
    const bibPath = path.join(tmp, mainNoExt + '.bcf');
    const hasBib = fs.existsSync(auxPath) && fs.readFileSync(auxPath, 'utf8').includes('\\citation');
    if (code === 0 && hasBib) {
      const bibtex = resolveExecutable('bibtex');
      if (bibtex) {
        const bibRun = await runProcess(bibtex, [mainNoExt], tmp, 60_000);
        log += '\n--- bibtex ---\n' + bibRun.log;
      }
      last = await runProcess(exe, args, tmp, COMPILE_TIMEOUT_MS);
      log += '\n--- ' + engine + ' pass 2 ---\n' + last.log;
      code = last.code;
    }
    if (code === 0 && !last.timedOut) {
      // One extra pass resolves forward references after a first successful run.
      last = await runProcess(exe, args, tmp, COMPILE_TIMEOUT_MS);
      log += '\n--- ' + engine + ' final pass ---\n' + last.log;
      code = last.code;
    }
    const pdfPath = path.join(tmp, mainNoExt + '.pdf');
    const pdfOk = fs.existsSync(pdfPath) && fs.statSync(pdfPath).size > 0;
    const success = code === 0 && pdfOk && !last.timedOut;
    let pdfBase64 = '';
    if (pdfOk) {
      const pdf = fs.readFileSync(pdfPath);
      if (pdf.length <= MAX_PDF_BYTES) pdfBase64 = pdf.toString('base64');
    }
    if (log.length > MAX_LOG_BYTES) log = log.slice(-MAX_LOG_BYTES);
    sendJson(res, 200, {
      success,
      engine,
      exitCode: code,
      timedOut: last.timedOut,
      durationMs: Date.now() - started,
      log: log || '(no output)',
      pdfBase64,
      ...(success ? {} : { error: last.timedOut ? '编译超时' : 'LaTeX 编译失败，请查看日志。' }),
    });
  } catch (error) {
    sendJson(res, 400, { error: { code: 'local-compile-error', message: error instanceof Error ? error.message : '本地编译失败。' } });
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore */ }
  }
}
