import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_TIMEOUT_MS,
  MAX_CONCURRENT_JOBS,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_FILES,
  MAX_PROJECT_BYTES,
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
} from '../shared/fileTypes';

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SERVICE_NAME = 'eastex-local-latex';
export const SERVICE_VERSION = '0.2.0';
export const SERVICE_PROTOCOL = 1;

/** Only allow loopback origins by default. Override with EASYTEX_ALLOWED_ORIGINS (comma separated). */
export const DEFAULT_ALLOWED_ORIGINS = [
  'http://127.0.0.1:5173',
  'http://localhost:5173',
  'http://127.0.0.1:4173',
  'http://localhost:4173',
];

export const MAX_REQUEST_BODY_BYTES = 64 * 1024 * 1024;

export interface ServiceLimits {
  maxFileBytes: number;
  maxProjectBytes: number;
  maxImportBytes: number;
  maxImportFiles: number;
  maxTimeoutMs: number;
  defaultTimeoutMs: number;
  maxConcurrentJobs: number;
  minTimeoutMs: number;
}

export const SERVICE_LIMITS: ServiceLimits = {
  maxFileBytes: 15 * 1024 * 1024,
  maxProjectBytes: MAX_PROJECT_BYTES,
  maxImportBytes: MAX_IMPORT_BYTES,
  maxImportFiles: MAX_IMPORT_FILES,
  maxTimeoutMs: MAX_TIMEOUT_MS,
  defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
  maxConcurrentJobs: MAX_CONCURRENT_JOBS,
  minTimeoutMs: MIN_TIMEOUT_MS,
};

export function resolveDataDir(override?: string): string {
  return override ? path.resolve(override) : process.env.EASYTEX_DATA_DIR ? path.resolve(process.env.EASYTEX_DATA_DIR) : path.join(APP_ROOT, '.eastex');
}

export function resolveAllowedOrigins(override?: string[]): string[] {
  if (override && override.length) return override.map((origin) => origin.replace(/\/$/, ''));
  const env = process.env.EASYTEX_ALLOWED_ORIGINS;
  const list = env ? env.split(',').map((item) => item.trim()).filter(Boolean) : DEFAULT_ALLOWED_ORIGINS;
  return Array.from(new Set(list.map((origin) => origin.replace(/\/$/, ''))));
}

export function resolvePort(defaultPort = 4317): number {
  const raw = Number(process.env.EASYTEX_SERVICE_PORT || defaultPort);
  if (!Number.isFinite(raw) || raw < 1024 || raw > 65535) return defaultPort;
  return Math.round(raw);
}
