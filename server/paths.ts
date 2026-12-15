import fs from 'node:fs';
import path from 'node:path';
import { validateProjectPath } from '../shared/fileTypes';

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const PROJECT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

export function assertProjectId(projectId: string): string {
  if (typeof projectId !== 'string' || !PROJECT_ID_RE.test(projectId)) {
    throw new ApiError(400, 'invalid-project-id', 'Project id must match [a-zA-Z0-9_-] and be at most 64 characters.');
  }
  return projectId;
}

export function getProjectRoot(dataDir: string, projectId: string): string {
  const id = assertProjectId(projectId);
  const root = path.resolve(dataDir, 'projects', id);
  const projectsRoot = path.resolve(dataDir, 'projects');
  if (root !== projectsRoot && !root.startsWith(projectsRoot + path.sep)) {
    throw new ApiError(400, 'invalid-project-id', 'Resolved project directory escapes the data directory.');
  }
  return root;
}

export function getProjectBuildsRoot(dataDir: string, projectId: string): string {
  const id = assertProjectId(projectId);
  const root = path.resolve(dataDir, 'builds', id);
  const buildsRoot = path.resolve(dataDir, 'builds');
  if (root !== buildsRoot && !root.startsWith(buildsRoot + path.sep)) {
    throw new ApiError(400, 'invalid-project-id', 'Resolved build directory escapes the data directory.');
  }
  return root;
}

/** Reject symlinks anywhere along the existing portion of the path. */
export function assertNoSymlink(root: string, absPath: string): void {
  const rootResolved = path.resolve(root);
  const resolved = path.resolve(absPath);
  const rel = path.relative(rootResolved, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new ApiError(400, 'path-escape', 'Path escapes the project directory.');
  }
  if (!rel) return;
  const parts = rel.split(path.sep);
  let cursor = rootResolved;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(cursor);
    } catch {
      // Remaining components do not exist yet; they will be created as regular dirs/files.
      return;
    }
    if (stat.isSymbolicLink()) {
      throw new ApiError(400, 'symlink-rejected', 'Symbolic links inside projects are not followed.');
    }
  }
}

export interface ResolvedProjectPath {
  rel: string;
  abs: string;
  root: string;
}

/**
 * Validate a project-relative path and resolve it under the project root.
 * Rejects traversal, absolute/drive paths, symlink components and unsupported
 * extensions before any filesystem operation occurs.
 */
export function resolveProjectFilePath(
  dataDir: string,
  projectId: string,
  inputPath: string,
  options?: { allowUnsupported?: boolean },
): ResolvedProjectPath {
  const root = getProjectRoot(dataDir, projectId);
  const validation = validateProjectPath(inputPath, options);
  if (!validation.ok || !validation.path) {
    throw new ApiError(400, 'invalid-path', 'Invalid project path (' + (validation.reason ?? 'unknown') + ').');
  }
  const rel = validation.path;
  const abs = path.resolve(root, ...rel.split('/'));
  const relative = path.relative(root, abs);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new ApiError(400, 'path-escape', 'Path escapes the project directory.');
  }
  assertNoSymlink(root, abs);
  return { rel, abs, root };
}

export function toPosix(input: string): string {
  return input.split(path.sep).join('/');
}

/** List regular files under a root. Symlinks and special files are ignored. */
export function walkFiles(root: string, options?: { skipDirs?: string[] }): Array<{ rel: string; abs: string; size: number; mtimeMs: number }> {
  const out: Array<{ rel: string; abs: string; size: number; mtimeMs: number }> = [];
  if (!fs.existsSync(root)) return out;
  const skipDirs = new Set(options?.skipDirs ?? []);
  const stack: string[] = [root];
  while (stack.length) {
    const current = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name === '__MACOSX' || entry.name === '.DS_Store') continue;
      const abs = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue;
        stack.push(abs);
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(abs);
          const rel = toPosix(path.relative(root, abs));
          if (!rel || rel.startsWith('..')) continue;
          out.push({ rel, abs, size: stat.size, mtimeMs: stat.mtimeMs });
        } catch {
          /* ignore unreadable files */
        }
      }
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

export function removeEmptyParents(startDir: string, stopAt: string): void {
  let current = path.resolve(startDir);
  const stop = path.resolve(stopAt);
  while (current !== stop && current.startsWith(stop + path.sep)) {
    try {
      if (fs.readdirSync(current).length > 0) break;
      fs.rmdirSync(current);
      current = path.dirname(current);
    } catch {
      break;
    }
  }
}
