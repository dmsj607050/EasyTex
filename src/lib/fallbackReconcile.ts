/**
 * EasyTex V0.3 — browser fallback vs. local disk reconciliation.
 *
 * When the local LaTeX service is unavailable, the project file bridge falls
 * back to `browserProjectFileSystem` (localStorage). On the next launch with
 * the local service available, the browser copies must be reconciled with the
 * disk copies BEFORE hydration overwrites the store from disk:
 *
 *  - disk missing                      -> migrate the browser file to disk
 *  - identical content                 -> keep disk, drop the browser copy
 *  - differs + disk untouched since the offline session started
 *                                      -> the offline browser version is newer; migrate it
 *  - differs + disk changed while offline
 *                                      -> keep disk canonical and preserve the browser
 *                                         version losslessly as conflicts/browser-<stamp>/<path>
 *  - auto-seeded seed assets (ensureSeedAssets) never overwrite a differing disk copy
 *
 * This module is pure (no localStorage / DOM / network) so the planner can be
 * unit-tested; the executor lives in lib/projectFiles.ts and the storage
 * helpers in services/browserProjectFileSystem.ts.
 */

import type { ProjectFileKind } from '@shared/contracts';
import {
  fileKindFromPath,
  isTextKind,
  validateProjectPath,
} from '@shared/fileTypes';

export const FALLBACK_MARKER_KEY = 'eastex.fs.fallback.v1';
export const FALLBACK_PROJECT_KEY_PREFIX = 'eastex.fs.v1.';
export const CONFLICT_DIR_PREFIX = 'conflicts/browser-';
/** Max project-relative path length accepted by shared validateProjectPath. */
export const MAX_PROJECT_PATH_LENGTH = 240;
/** Small tolerance for disk mtimes recorded around the moment the fallback session started. */
export const DEFAULT_RECONCILE_SLACK_MS = 1500;

/* ----------------------------- records ----------------------------- */

/** A browser-fallback file copy (from localStorage eastex.fs.v1.<projectId>). */
export interface FallbackFileInput {
  path: string;
  /** ISO timestamp of the last browser-side write. */
  updatedAt?: string;
  /** UTF-8 content for text files. */
  text?: string;
  /** Base64 content for binary files. */
  base64?: string;
  /** True when the browser copy was auto-written from a seed asset (ensureSeedAssets). */
  autoSeeded?: boolean;
}

/** A disk file copy (from the local service listFiles / readAssetBlob). */
export interface DiskFileInput {
  path: string;
  updatedAt?: string;
  text?: string;
  base64?: string;
}

export type FallbackConflictReason = 'disk-changed' | 'unknown-fallback-start' | 'invalid-disk-timestamp';

export type FallbackReconcileAction =
  | { kind: 'migrate'; path: string; reason: 'disk-missing' | 'browser-newer'; file: FallbackFileInput }
  | { kind: 'identical'; path: string }
  | { kind: 'keep-disk'; path: string; reason: 'auto-seeded' }
  | { kind: 'conflict'; path: string; conflictPath: string; reason: FallbackConflictReason; file: FallbackFileInput }
  | { kind: 'invalid'; path: string; reason: 'unsupported-path' | 'missing-content' };

export interface FallbackReconcileInput {
  projectId: string;
  browserFiles: FallbackFileInput[];
  diskFiles: DiskFileInput[];
  /** Extra project paths that conflict copies must not collide with (usually all disk + browser paths). */
  existingPaths?: Iterable<string>;
  /** Marker startedAt of the offline fallback session; null when unknown/legacy. */
  fallbackStartedAt: string | null;
  fallbackSessionId?: string | null;
  now?: string | Date;
  slackMs?: number;
  /** Overrides the auto-generated conflict directory (project-relative, e.g. conflicts/browser-...). */
  conflictDir?: string;
}

export interface FallbackProjectPlan {
  projectId: string;
  conflictDir: string;
  fallbackStartedAt: string | null;
  actions: FallbackReconcileAction[];
  migrated: Array<{ path: string; reason: 'disk-missing' | 'browser-newer' }>;
  identical: string[];
  keptDisk: string[];
  conflicts: Array<{ path: string; conflictPath: string; reason: FallbackConflictReason }>;
  invalid: Array<{ path: string; reason: string }>;
  /** Browser paths whose mirror copy can be removed once the action has been applied. */
  processedPaths: string[];
}

/* ----------------------------- summary (runtime state / toasts) ----------------------------- */

export interface FallbackReconcileSummary {
  at: string;
  conflictDir: string;
  fallbackStartedAt: string | null;
  projects: string[];
  migrated: Array<{ projectId: string; path: string; reason: 'disk-missing' | 'browser-newer' }>;
  identical: Array<{ projectId: string; path: string }>;
  keptDisk: Array<{ projectId: string; path: string; reason: 'auto-seeded' }>;
  conflicts: Array<{ projectId: string; path: string; conflictPath: string; reason: FallbackConflictReason }>;
  invalid: Array<{ projectId: string; path: string; reason: string }>;
  errors: Array<{ projectId: string; path?: string; message: string }>;
  clearedBrowserProjects: string[];
  retainedBrowserProjects: string[];
  markerCleared: boolean;
  totalBrowserFiles: number;
}

export function createFallbackReconcileSummary(
  input: Pick<FallbackReconcileSummary, 'at' | 'conflictDir' | 'fallbackStartedAt' | 'projects' | 'totalBrowserFiles'>,
): FallbackReconcileSummary {
  return {
    ...input,
    migrated: [],
    identical: [],
    keptDisk: [],
    conflicts: [],
    invalid: [],
    errors: [],
    clearedBrowserProjects: [],
    retainedBrowserProjects: [],
    markerCleared: false,
  };
}

/** True when the reconciliation did something the user should hear about. */
export function isFallbackReconcileNotable(summary: FallbackReconcileSummary | null | undefined): boolean {
  if (!summary) return false;
  return summary.migrated.length > 0 || summary.conflicts.length > 0 || summary.errors.length > 0;
}

/* ----------------------------- time helpers ----------------------------- */

export function timestampMs(value?: string | null): number | null {
  if (!value || typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function normalizeTimestamp(value?: string | null): string | null {
  const ms = timestampMs(value);
  return ms === null ? null : new Date(ms).toISOString();
}

/**
 * True when the disk entry was last modified at or before the offline session
 * began (plus a small slack). In that case the disk copy was untouched while
 * the browser fallback was in use, so a differing browser copy is the newer
 * offline edit and may be migrated to disk.
 */
export function diskUntouchedSince(
  diskUpdatedAt: string | undefined | null,
  fallbackStartedAt: string | null | undefined,
  slackMs: number = DEFAULT_RECONCILE_SLACK_MS,
): boolean {
  const start = timestampMs(fallbackStartedAt);
  const disk = timestampMs(diskUpdatedAt);
  if (start === null || disk === null) return false;
  const slack = Number.isFinite(slackMs) ? Math.max(0, slackMs) : DEFAULT_RECONCILE_SLACK_MS;
  return disk <= start + slack;
}

/* ----------------------------- content comparison ----------------------------- */

function normalizeBase64(value: string): string {
  return value.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
}

/**
 * Compare a browser copy with a disk copy. Text compares by exact UTF-8 string;
 * binary compares normalized base64. Missing content on either side is treated
 * as different (so a conflict copy is preserved rather than silently dropped).
 */
export function fallbackFilesEqual(
  browser: { text?: string; base64?: string },
  disk: { text?: string; base64?: string },
  kind: ProjectFileKind,
): boolean {
  if (isTextKind(kind)) {
    return typeof browser.text === 'string' && typeof disk.text === 'string' && browser.text === disk.text;
  }
  if (typeof browser.base64 !== 'string' || typeof disk.base64 !== 'string') return false;
  return normalizeBase64(browser.base64) === normalizeBase64(disk.base64);
}

/* ----------------------------- conflict paths ----------------------------- */

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** UTC timestamp safe for a project path: YYYYMMDD-HHmmss-SSS. */
export function formatReconcileStamp(now: string | Date = new Date()): string {
  const date = now instanceof Date ? now : new Date(now);
  const safe = Number.isNaN(date.getTime()) ? new Date() : date;
  return (
    String(safe.getUTCFullYear()) +
    pad2(safe.getUTCMonth() + 1) +
    pad2(safe.getUTCDate()) +
    '-' +
    pad2(safe.getUTCHours()) +
    pad2(safe.getUTCMinutes()) +
    pad2(safe.getUTCSeconds()) +
    '-' +
    String(safe.getUTCMilliseconds()).padStart(3, '0')
  );
}

/** Build the per-run conflict directory, e.g. conflicts/browser-20261215-101500-123-ab12cd34. */
export function fallbackConflictDir(now: string | Date = new Date(), sessionId?: string | null): string {
  const stamp = formatReconcileStamp(now);
  const session = String(sessionId ?? '').replace(/[^a-zA-Z0-9_-]+/g, '').slice(0, 8);
  return CONFLICT_DIR_PREFIX + stamp + (session ? '-' + session : '');
}

function shortHash(input: string): string {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) hash = (hash * 31 + input.charCodeAt(i)) | 0;
  return Math.abs(hash).toString(36).slice(0, 6) || '0';
}

function sanitizeSegment(value: string): string {
  return value
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[. ]+/, '')
    .replace(/[. ]+$/, '')
    .slice(0, 64);
}

/**
 * Build a lossless conflict-copy path under `conflictDir` that keeps the
 * original supported extension (text stays text, binary stays binary), stays
 * within the 240-char project path limit and never collides with taken paths.
 */
export function buildConflictPath(projectPath: string, conflictDir: string, takenPaths?: Iterable<string>): string {
  const dir = conflictDir.replace(/^\/+/, '').replace(/\/+$/g, '');
  const normalized = projectPath.replace(/^\/+/, '');
  const baseName = normalized.split('/').pop() || 'file';
  const extIdx = baseName.lastIndexOf('.');
  const ext = extIdx > 0 ? baseName.slice(extIdx) : '';
  const stem = extIdx > 0 ? baseName.slice(0, extIdx) : baseName;
  const taken = new Set<string>();
  for (const item of takenPaths ?? []) taken.add(String(item).toLowerCase());

  const candidateFor = (subPath: string, suffix: string): string => {
    if (!suffix) return dir + '/' + subPath;
    const slash = subPath.lastIndexOf('/');
    const dirPart = slash >= 0 ? subPath.slice(0, slash + 1) : '';
    const name = slash >= 0 ? subPath.slice(slash + 1) : subPath;
    const dot = name.lastIndexOf('.');
    const nameExt = dot > 0 ? name.slice(dot) : '';
    const nameStem = dot > 0 ? name.slice(0, dot) : name;
    return dir + '/' + dirPart + nameStem + suffix + nameExt;
  };

  let subPath = normalized;
  if ((dir + '/' + subPath).length > MAX_PROJECT_PATH_LENGTH - 8) {
    const hash = shortHash(normalized);
    const room = Math.max(8, MAX_PROJECT_PATH_LENGTH - dir.length - 1 - hash.length - 1 - ext.length - 4);
    const trimmed = stem.slice(0, room).replace(/[. ]+$/g, '') || 'file';
    subPath = trimmed + '-' + hash + ext;
  }

  let candidate = candidateFor(subPath, '');
  let counter = 1;
  while (taken.has(candidate.toLowerCase()) && counter <= 99) {
    candidate = candidateFor(subPath, '-' + counter);
    counter += 1;
  }

  // Final safety net: compact sanitized name if the structured path is unusable.
  if (candidate.length > MAX_PROJECT_PATH_LENGTH || !validateProjectPath(candidate).ok) {
    const hash = shortHash(normalized);
    const safeExt = /^\.[A-Za-z0-9]+$/.test(ext) ? ext : '';
    const shortStem = sanitizeSegment(stem) || 'file';
    candidate = dir + '/' + shortStem + '-' + hash + safeExt;
    let index = 1;
    while (taken.has(candidate.toLowerCase()) && index <= 99) {
      candidate = dir + '/' + shortStem + '-' + hash + '-' + index + safeExt;
      index += 1;
    }
  }
  return candidate;
}

/* ----------------------------- planner ----------------------------- */

/**
 * Pure reconciliation planner for ONE project. Deterministic: browser files
 * are processed in path order and conflict copies avoid all taken paths.
 */
export function planFallbackReconcile(input: FallbackReconcileInput): FallbackProjectPlan {
  const now = input.now ?? new Date();
  const slackMs = Number.isFinite(input.slackMs) ? Math.max(0, Number(input.slackMs)) : DEFAULT_RECONCILE_SLACK_MS;
  const fallbackStartedAt = normalizeTimestamp(input.fallbackStartedAt);
  const conflictDir = (input.conflictDir ?? fallbackConflictDir(now, input.fallbackSessionId)).replace(/^\/+/, '').replace(/\/+$/g, '');

  const diskByLower = new Map<string, DiskFileInput>();
  for (const disk of input.diskFiles) diskByLower.set(disk.path.toLowerCase(), disk);

  const taken = new Set<string>();
  for (const item of input.existingPaths ?? []) taken.add(String(item).toLowerCase());
  for (const disk of input.diskFiles) taken.add(disk.path.toLowerCase());
  for (const browser of input.browserFiles) taken.add(browser.path.toLowerCase());

  const plan: FallbackProjectPlan = {
    projectId: input.projectId,
    conflictDir,
    fallbackStartedAt,
    actions: [],
    migrated: [],
    identical: [],
    keptDisk: [],
    conflicts: [],
    invalid: [],
    processedPaths: [],
  };

  const browserFiles = [...input.browserFiles].sort((a, b) => a.path.localeCompare(b.path));
  for (const browser of browserFiles) {
    const validation = validateProjectPath(browser.path);
    if (!validation.ok || !validation.path) {
      plan.actions.push({ kind: 'invalid', path: browser.path, reason: 'unsupported-path' });
      plan.invalid.push({ path: browser.path, reason: 'unsupported-path' });
      continue;
    }
    const filePath = validation.path;
    const kind = fileKindFromPath(filePath);
    const textKind = isTextKind(kind);
    const hasContent = textKind ? typeof browser.text === 'string' : typeof browser.base64 === 'string';
    if (!hasContent) {
      plan.actions.push({ kind: 'invalid', path: filePath, reason: 'missing-content' });
      plan.invalid.push({ path: filePath, reason: 'missing-content' });
      continue;
    }

    const disk = diskByLower.get(filePath.toLowerCase());
    if (!disk) {
      plan.actions.push({ kind: 'migrate', path: filePath, reason: 'disk-missing', file: browser });
      plan.migrated.push({ path: filePath, reason: 'disk-missing' });
      plan.processedPaths.push(filePath);
      continue;
    }

    if (fallbackFilesEqual(browser, disk, kind)) {
      plan.actions.push({ kind: 'identical', path: filePath });
      plan.identical.push(filePath);
      plan.processedPaths.push(filePath);
      continue;
    }

    // Auto-seeded seed assets (ensureSeedAssets) must never overwrite a differing disk copy
    // and must not be reported as user conflicts: disk stays canonical, browser copy is dropped.
    if (browser.autoSeeded) {
      plan.actions.push({ kind: 'keep-disk', path: filePath, reason: 'auto-seeded' });
      plan.keptDisk.push(filePath);
      plan.processedPaths.push(filePath);
      continue;
    }

    if (diskUntouchedSince(disk.updatedAt, fallbackStartedAt, slackMs)) {
      plan.actions.push({ kind: 'migrate', path: filePath, reason: 'browser-newer', file: browser });
      plan.migrated.push({ path: filePath, reason: 'browser-newer' });
      plan.processedPaths.push(filePath);
      continue;
    }

    const reason: FallbackConflictReason =
      fallbackStartedAt === null
        ? 'unknown-fallback-start'
        : timestampMs(disk.updatedAt) === null
          ? 'invalid-disk-timestamp'
          : 'disk-changed';
    const conflictPath = buildConflictPath(filePath, conflictDir, taken);
    taken.add(conflictPath.toLowerCase());
    plan.actions.push({ kind: 'conflict', path: filePath, conflictPath, reason, file: browser });
    plan.conflicts.push({ path: filePath, conflictPath, reason });
    plan.processedPaths.push(filePath);
  }

  return plan;
}

/** Payload for writing a browser copy (migration or conflict copy) using its target path's kind. */
export function fallbackContentForWrite(
  file: FallbackFileInput,
  targetPath: string,
): { path: string; text: string } | { path: string; base64: string } {
  const kind = fileKindFromPath(targetPath);
  if (isTextKind(kind)) return { path: targetPath, text: typeof file.text === 'string' ? file.text : '' };
  return { path: targetPath, base64: typeof file.base64 === 'string' ? file.base64 : '' };
}
