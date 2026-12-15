import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LatexEngine, LatexEnvironment, LatexToolInfo, LatexToolName } from '../shared/contracts';
import { SERVICE_LIMITS, SERVICE_NAME, SERVICE_PROTOCOL, SERVICE_VERSION } from './config';

const TOOL_NAMES: LatexToolName[] = ['latexmk', 'pdflatex', 'xelatex', 'lualatex', 'bibtex', 'biber', 'synctex', 'kpsewhich'];
const KEY_PACKAGES = ['booktabs.sty', 'amsmath.sty', 'graphicx.sty', 'hyperref.sty', 'natbib.sty', 'biblatex.sty', 'geometry.sty', 'times.sty', 'amssymb.sty'];
const CACHE_TTL_MS = 60_000;
const CAPABILITY_TTL_MS = 5_000;

let cached: { at: number; value: LatexEnvironment; key: string } | null = null;
let capabilityCache: { at: number; value: ToolCapabilities } | null = null;

export interface ToolCapabilities {
  paths: Partial<Record<LatexToolName, string>>;
  engines: LatexEngine[];
  latexmk: boolean;
  bibtex: boolean;
  biber: boolean;
  synctex: boolean;
  canCompile: boolean;
  canSynctex: boolean;
}

function pathDirs(): string[] {
  return (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
}

/** Resolve a known executable name on PATH without invoking a shell. */
export function resolveExecutable(name: string): string | undefined {
  const dirs = pathDirs();
  if (process.platform === 'win32') {
    const pathext = (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean);
    const candidates = [name, ...pathext.map((ext) => name + ext.toLowerCase()), ...pathext.map((ext) => name + ext.toUpperCase())];
    for (const dir of dirs) {
      for (const candidate of candidates) {
        const full = path.join(dir, candidate);
        try {
          if (fs.statSync(full).isFile()) return full;
        } catch {
          /* next */
        }
      }
    }
    return undefined;
  }
  for (const dir of dirs) {
    const full = path.join(dir, name);
    try {
      const stat = fs.statSync(full);
      if (stat.isFile()) {
        fs.accessSync(full, fs.constants.X_OK);
        return full;
      }
    } catch {
      /* next */
    }
  }
  return undefined;
}

/** Fast, spawn-free capability probe used by the compile path (no version commands). */
export function getToolCapabilities(): ToolCapabilities {
  if (capabilityCache && Date.now() - capabilityCache.at < CAPABILITY_TTL_MS) return capabilityCache.value;
  const paths: Partial<Record<LatexToolName, string>> = {};
  for (const name of TOOL_NAMES) {
    const exe = resolveExecutable(name);
    if (exe) paths[name] = exe;
  }
  const engines: LatexEngine[] = [];
  for (const engine of ['pdflatex', 'xelatex', 'lualatex'] as LatexEngine[]) {
    if (paths[engine]) engines.push(engine);
  }
  const value: ToolCapabilities = {
    paths,
    engines,
    latexmk: Boolean(paths.latexmk),
    bibtex: Boolean(paths.bibtex),
    biber: Boolean(paths.biber),
    synctex: Boolean(paths.synctex),
    canCompile: engines.length > 0,
    canSynctex: Boolean(paths.synctex),
  };
  capabilityCache = { at: Date.now(), value };
  return value;
}

function runVersionAsync(exe: string, args: string[]): Promise<{ stdout: string; stderr: string; status: number | null }> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (status: number | null) => {
      if (settled) return;
      settled = true;
      resolve({ stdout, stderr, status });
    };
    try {
      const child = spawn(exe, args, {
        windowsHide: true,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, max_print_line: '1000', error_line: '254', half_error_line: '238' },
      });
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += String(chunk);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += String(chunk);
      });
      child.on('error', () => finish(null));
      child.on('close', (code) => finish(code));
      // Version probes normally finish in ~1s; allow headroom under heavy
      // parallel test/build load so a slow spawn does not hide a real version.
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        finish(null);
      }, 9000);
      timer.unref?.();
    } catch {
      finish(null);
    }
  });
}

function firstLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? ''
  );
}

function parseVersionRaw(tool: LatexToolName, combined: string): string | undefined {
  const line = firstLine(combined);
  if (!line) return undefined;
  if (tool === 'latexmk') return line.match(/Version\s+([\d.]+)/i)?.[1] ?? line.match(/([\d.]+)/)?.[1];
  if (tool === 'synctex') return combined.match(/version\s+([\d.]+)/i)?.[1];
  if (tool === 'biber') return line.match(/version:\s*([\d.]+)/i)?.[1] ?? line.match(/([\d.]+)/)?.[1];
  return line.match(/(\d+\.\d+(?:\.\d+)?(?:[-.][\w]+)?)/)?.[1];
}

function distributionFrom(raws: Record<string, string>): string | undefined {
  for (const raw of Object.values(raws)) {
    if (/TeX Live/i.test(raw)) {
      const match = raw.match(/TeX Live\s*(\d{4})?/i);
      return 'TeX Live' + (match?.[1] ? ' ' + match[1] : '');
    }
    if (/MiKTeX/i.test(raw)) return 'MiKTeX';
    if (/MacTeX/i.test(raw)) return 'MacTeX';
    if (/tectonic/i.test(raw)) return 'Tectonic';
  }
  return undefined;
}

export interface ServiceMeta {
  port: number;
  allowedOrigins: string[];
}

/**
 * Full environment detection used by /api/environment and the Settings panel.
 * Version probes run in parallel and kpsewhich is invoked once for all key
 * packages, so detection typically completes in ~1-2 s instead of ~15 s.
 */
export async function detectLatexEnvironment(serviceMeta: ServiceMeta, options?: { force?: boolean }): Promise<LatexEnvironment> {
  const cacheKey = serviceMeta.port + '|' + serviceMeta.allowedOrigins.join(',');
  if (!options?.force && cached && cached.key === cacheKey && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.value;
  }
  const capabilities = getToolCapabilities();
  const toolEntries = await Promise.all(
    TOOL_NAMES.map(async (name): Promise<[LatexToolName, LatexToolInfo, string]> => {
      const exe = capabilities.paths[name];
      if (!exe) return [name, { name, available: false }, ''];
      const argsMap: Record<LatexToolName, string[]> = {
        latexmk: ['-v'],
        pdflatex: ['--version'],
        xelatex: ['--version'],
        lualatex: ['--version'],
        bibtex: ['--version'],
        biber: ['--version'],
        synctex: ['--help'],
        kpsewhich: ['--version'],
      };
      const result = await runVersionAsync(exe, argsMap[name]);
      const combined = (result.stdout + '\n' + result.stderr).trim();
      return [name, { name, available: true, path: exe, version: parseVersionRaw(name, combined) }, combined];
    }),
  );
  const tools = {} as Record<LatexToolName, LatexToolInfo>;
  const raws: Record<string, string> = {};
  for (const [name, info, raw] of toolEntries) {
    tools[name] = info;
    if (raw) raws[name] = raw;
  }
  const distribution =
    distributionFrom(raws) ??
    (Object.values(tools).some((tool) => tool.path && /texlive|miktex|mactex/i.test(tool.path)) ? 'TeX distribution detected' : undefined);

  // One kpsewhich invocation for all checked packages.
  const packages: Record<string, { available: boolean; path?: string }> = {};
  for (const pkg of KEY_PACKAGES) packages[pkg] = { available: false };
  if (capabilities.paths.kpsewhich) {
    const result = await runVersionAsync(capabilities.paths.kpsewhich, KEY_PACKAGES);
    const found = (result.stdout || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    for (const file of found) {
      const base = path.basename(file).toLowerCase();
      const match = KEY_PACKAGES.find((pkg) => pkg.toLowerCase() === base);
      if (match) packages[match] = { available: true, path: file };
    }
  }

  const engines: LatexEngine[] = [];
  for (const engine of ['pdflatex', 'xelatex', 'lualatex'] as LatexEngine[]) {
    if (tools[engine].available) engines.push(engine);
  }
  const env: LatexEnvironment = {
    ok: true,
    detectedAt: new Date().toISOString(),
    os: {
      platform: process.platform,
      release: os.release(),
      arch: process.arch,
      label: os.type() + ' ' + os.release() + ' (' + process.arch + ')',
    },
    distribution,
    tools,
    engines,
    bibliography: { bibtex: tools.bibtex.available, biber: tools.biber.available },
    canCompile: engines.length > 0,
    canSynctex: tools.synctex.available,
    packages,
    service: {
      name: SERVICE_NAME,
      version: SERVICE_VERSION,
      protocol: SERVICE_PROTOCOL,
      port: serviceMeta.port,
      auth: 'token',
      allowedOrigins: serviceMeta.allowedOrigins,
      shellEscape: 'disabled',
      limits: {
        maxFileBytes: SERVICE_LIMITS.maxFileBytes,
        maxProjectBytes: SERVICE_LIMITS.maxProjectBytes,
        maxImportBytes: SERVICE_LIMITS.maxImportBytes,
        maxImportFiles: SERVICE_LIMITS.maxImportFiles,
        maxTimeoutMs: SERVICE_LIMITS.maxTimeoutMs,
        defaultTimeoutMs: SERVICE_LIMITS.defaultTimeoutMs,
        maxConcurrentJobs: SERVICE_LIMITS.maxConcurrentJobs,
      },
    },
  };
  cached = { at: Date.now(), value: env, key: cacheKey };
  return env;
}

export function clearEnvironmentCache(): void {
  cached = null;
  capabilityCache = null;
}
