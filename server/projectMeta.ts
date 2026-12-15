import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ProjectMeta, ProjectOrigin } from '../shared/visualContracts';
import type { ProjectTrust } from '../shared/contracts';
import { ApiError, assertProjectId } from './paths';

/**
 * Server-authoritative project metadata, stored OUTSIDE the project folder
 * (.eastex/project-meta/<projectId>.json) so it is never exported/compiled.
 *
 * Trust rules:
 *  - Importing files into a project (POST /api/fs/projects/:id/import) marks
 *    the project untrusted and origin=imported, even if it was trusted before.
 *  - Compilation consults this metadata: an untrusted project stays in
 *    restricted mode (30s cap, warning log) even if the client claims
 *    trust:'trusted'. Client claims can only downgrade trust, never upgrade it.
 *  - Projects without metadata (legacy V0.2 / freshly PUT-created / seed
 *    projects before the client syncs) honor the request trust value; the
 *    frontend syncs metadata for every hydrated project so imported projects
 *    are recorded as untrusted before their first compile.
 */

const TRUST_VALUES: ProjectTrust[] = ['trusted', 'untrusted'];
const ORIGIN_VALUES: ProjectOrigin[] = ['seed', 'created', 'template', 'imported'];

export function projectMetaDir(dataDir: string): string {
  return path.join(path.resolve(dataDir), 'project-meta');
}

export function projectMetaPath(dataDir: string, projectId: string): string {
  const id = assertProjectId(projectId);
  return path.join(projectMetaDir(dataDir), id + '.json');
}

export function readProjectMeta(dataDir: string, projectId: string): ProjectMeta | null {
  try {
    const file = projectMetaPath(dataDir, projectId);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<ProjectMeta>;
    if (!parsed || parsed.projectId !== projectId) return null;
    const trust: ProjectTrust = parsed.trust === 'untrusted' ? 'untrusted' : 'trusted';
    const origin: ProjectOrigin = ORIGIN_VALUES.includes(parsed.origin as ProjectOrigin)
      ? (parsed.origin as ProjectOrigin)
      : 'created';
    const now = new Date().toISOString();
    return {
      projectId,
      trust,
      origin,
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : now,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : now,
    };
  } catch {
    return null;
  }
}

/** Metadata for API display; projects without metadata report trusted/created defaults. */
export function getProjectMetaOrDefault(dataDir: string, projectId: string): ProjectMeta {
  const existing = readProjectMeta(dataDir, projectId);
  if (existing) return existing;
  const now = new Date().toISOString();
  return { projectId: assertProjectId(projectId), trust: 'trusted', origin: 'created', createdAt: now, updatedAt: now };
}

export function writeProjectMeta(dataDir: string, meta: ProjectMeta): ProjectMeta {
  const id = assertProjectId(meta.projectId);
  const dir = projectMetaDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const file = projectMetaPath(dataDir, id);
  const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
  fs.writeFileSync(tmp, JSON.stringify({ ...meta, projectId: id }, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return meta;
}

export function setProjectMeta(
  dataDir: string,
  projectId: string,
  patch: { trust?: ProjectTrust; origin?: ProjectOrigin },
): ProjectMeta {
  const id = assertProjectId(projectId);
  const existing = readProjectMeta(dataDir, id);
  const now = new Date().toISOString();
  const next: ProjectMeta = {
    projectId: id,
    trust: patch.trust ?? existing?.trust ?? 'trusted',
    origin: patch.origin ?? existing?.origin ?? 'created',
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  return writeProjectMeta(dataDir, next);
}

export function markProjectImported(dataDir: string, projectId: string): ProjectMeta {
  return setProjectMeta(dataDir, projectId, { trust: 'untrusted', origin: 'imported' });
}

export function deleteProjectMeta(dataDir: string, projectId: string): void {
  try {
    fs.rmSync(projectMetaPath(dataDir, projectId), { force: true });
  } catch {
    /* ignore */
  }
}

/**
 * Effective trust for a compile request. Server metadata can only restrict,
 * never trust an imported project based on a client claim.
 */
export function resolveEffectiveTrust(dataDir: string, projectId: string, requested?: ProjectTrust): ProjectTrust {
  const meta = readProjectMeta(dataDir, projectId);
  if (meta?.trust === 'untrusted') return 'untrusted';
  if (requested === 'untrusted') return 'untrusted';
  // Missing metadata keeps V0.2 semantics (explicit client claim only); the
  // browser syncs metadata for hydrated projects before compiling.
  return requested === 'trusted' ? 'trusted' : 'untrusted';
}

export function normalizeTrust(value: unknown): ProjectTrust {
  if (value === 'trusted' || value === 'untrusted') return value;
  throw new ApiError(400, 'invalid-trust', 'trust must be "trusted" or "untrusted".');
}

export function normalizeOrigin(value: unknown): ProjectOrigin | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (ORIGIN_VALUES.includes(value as ProjectOrigin)) return value as ProjectOrigin;
  throw new ApiError(400, 'invalid-origin', 'origin must be one of seed, created, template, imported.');
}

export function listMetaProjectIds(dataDir: string): string[] {
  try {
    return fs
      .readdirSync(projectMetaDir(dataDir))
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -'.json'.length));
  } catch {
    return [];
  }
}
