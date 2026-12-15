/**
 * EasyTex V0.3 — client/server project trust synchronization.
 *
 * The local service owns authoritative project metadata (trust + origin) under
 * `/api/fs/projects/:id/meta` and `/api/fs/projects/:id/trust`. This module
 * reconciles the client store's trust/origin (persisted in localStorage, and
 * carried forward from V0.2) with the server metadata:
 *
 *  - V0.2 imported projects (store untrusted/imported, server meta missing ->
 *    defaults trusted/created) get meta untrusted/imported so compile applies
 *    restricted mode.
 *  - A user-confirmed trusted imported project (store trusted/imported, meta
 *    untrusted/imported) pushes the confirmation to the server.
 *  - Server-recorded imports (meta untrusted/imported) downgrade a stale
 *    trusted store, so the trust prompt appears again.
 *  - Seed projects (and previously trusted imported projects) record their
 *    provenance on the server (meta missing defaults to trusted/created).
 *  - Seed/created/template projects stay trusted.
 *
 * All network helpers are best-effort: offline/browser-fallback or a server
 * without these endpoints must never break hydration or callers. `null` from
 * `ensureProjectTrustSynced` means the server meta could not be read/synced;
 * callers should fall back to the store trust (the server still enforces its
 * own authoritative meta during compile).
 */

import type { ProjectTrust } from '@shared/contracts';
import type { ProjectMeta, ProjectOrigin } from '@shared/visualContracts';
import { useProjectStore } from '@/store/useProjectStore';
import { getProjectFileSystemKind } from '@/services';
import { getProjectMeta, setProjectTrustMeta } from '@/services/visualService';
import { getProjectOrigin, getProjectTrust } from '@/lib/projectFiles';

export type EffectiveProjectTrust = 'trusted' | 'untrusted';
/** Store-side origin (shared/contracts Project.origin); meta 'template' maps to 'created'. */
export type StoreProjectOrigin = 'seed' | 'created' | 'imported';

export interface TrustStoreState {
  trust: EffectiveProjectTrust;
  origin: StoreProjectOrigin;
}

export type TrustSyncReason =
  | 'in-sync'
  | 'push-untrusted'
  | 'push-trusted-confirmed'
  | 'push-seed-provenance'
  | 'adopt-server-untrusted'
  | 'adopt-server-origin';

export interface TrustSyncPost {
  trust: EffectiveProjectTrust;
  origin: ProjectOrigin;
}

export interface TrustSyncPlan {
  /** POST /trust body when the server meta must be updated. */
  post: TrustSyncPost | null;
  /** Store trust/origin that should be adopted from server authority. */
  adoptStore: TrustStoreState | null;
  effectiveTrust: EffectiveProjectTrust;
  reason: TrustSyncReason;
}

export function mapMetaOriginToStore(origin: ProjectOrigin | undefined | null): StoreProjectOrigin {
  if (origin === 'seed') return 'seed';
  if (origin === 'imported') return 'imported';
  return 'created'; // created | template
}

export function mapStoreOriginToMeta(origin: StoreProjectOrigin | undefined | null): ProjectOrigin {
  if (origin === 'seed') return 'seed';
  if (origin === 'imported') return 'imported';
  return 'created';
}

function mergeOrigins(storeOrigin: StoreProjectOrigin, metaOrigin: StoreProjectOrigin): StoreProjectOrigin {
  if (storeOrigin === 'imported' || metaOrigin === 'imported') return 'imported';
  if (storeOrigin === 'seed' || metaOrigin === 'seed') return 'seed';
  return 'created';
}

/**
 * Pure planner deciding how to reconcile one project's store trust/origin with
 * the server-authoritative meta. Exported for unit tests and diagnostics.
 */
export function planProjectTrustSync(store: TrustStoreState, meta: ProjectMeta): TrustSyncPlan {
  const metaStoreOrigin = mapMetaOriginToStore(meta.origin);
  const mergedOrigin = mergeOrigins(store.origin, metaStoreOrigin);
  const adopt = (trust: EffectiveProjectTrust, origin: StoreProjectOrigin): TrustStoreState | null =>
    store.trust === trust && store.origin === origin ? null : { trust, origin };

  // Server says untrusted: the safe state. Only a trusted imported project in
  // the store represents an explicit user confirmation that must be pushed.
  if (meta.trust === 'untrusted') {
    if (store.trust === 'trusted') {
      if (store.origin === 'imported') {
        return {
          post: { trust: 'trusted', origin: 'imported' },
          adoptStore: null,
          effectiveTrust: 'trusted',
          reason: 'push-trusted-confirmed',
        };
      }
      // Server recorded an import while the store still says trusted/created or
      // trusted/seed: server provenance wins, downgrade the store (trust prompt).
      return {
        post: null,
        adoptStore: adopt('untrusted', mergedOrigin),
        effectiveTrust: 'untrusted',
        reason: 'adopt-server-untrusted',
      };
    }
    // Store already untrusted: keep the server meta untrusted; align origin.
    if (mergedOrigin !== metaStoreOrigin) {
      return {
        post: { trust: 'untrusted', origin: mergedOrigin },
        adoptStore: adopt('untrusted', mergedOrigin),
        effectiveTrust: 'untrusted',
        reason: 'push-untrusted',
      };
    }
    const adoptStore = store.origin !== mergedOrigin ? adopt('untrusted', mergedOrigin) : null;
    return {
      post: null,
      adoptStore,
      effectiveTrust: 'untrusted',
      reason: adoptStore ? 'adopt-server-origin' : 'in-sync',
    };
  }

  // Server says trusted.
  if (store.trust === 'untrusted') {
    // Store untrusted (V0.2 imported project, missing/default meta, or local
    // state): downgrade server meta so compile applies restricted mode.
    const adoptStore = store.origin !== mergedOrigin ? adopt('untrusted', mergedOrigin) : null;
    return {
      post: { trust: 'untrusted', origin: mergedOrigin },
      adoptStore,
      effectiveTrust: 'untrusted',
      reason: 'push-untrusted',
    };
  }

  // Both trusted: reconcile provenance only.
  if (mergedOrigin === metaStoreOrigin) {
    const adoptStore = store.origin !== mergedOrigin ? adopt('trusted', mergedOrigin) : null;
    return {
      post: null,
      adoptStore,
      effectiveTrust: 'trusted',
      reason: adoptStore ? 'adopt-server-origin' : 'in-sync',
    };
  }
  return {
    post: { trust: 'trusted', origin: mergedOrigin },
    adoptStore: store.origin !== mergedOrigin ? adopt('trusted', mergedOrigin) : null,
    effectiveTrust: 'trusted',
    reason: mergedOrigin === 'seed' ? 'push-seed-provenance' : 'push-trusted-confirmed',
  };
}

function applyStoreTrust(projectId: string, trust: EffectiveProjectTrust, origin: StoreProjectOrigin): void {
  const store = useProjectStore.getState();
  const project = store.projects.find((item) => item.id === projectId);
  if (!project) return;
  if (project.trust === trust && project.origin === origin) return;
  store.updateProject(projectId, { trust, origin });
}

/**
 * Reconcile the project's store trust/origin with server-authoritative project
 * meta. Best-effort: returns null when the local FS is not active, the project
 * is unknown, or meta cannot be read; never throws. Returns the effective trust
 * decided after the sync attempt (server truth when readable).
 */
export async function ensureProjectTrustSynced(projectId: string): Promise<'trusted' | 'untrusted' | null> {
  if (!projectId) return null;
  if (getProjectFileSystemKind() !== 'local') return null;
  const project = useProjectStore.getState().projects.find((item) => item.id === projectId);
  if (!project) return null;
  const storeState: TrustStoreState = {
    trust: getProjectTrust(project),
    origin: getProjectOrigin(project),
  };

  let meta: ProjectMeta;
  try {
    meta = await getProjectMeta(projectId);
  } catch {
    // Service offline, endpoint unavailable, or project meta unreadable: no-op.
    return null;
  }
  if (!meta || (meta.trust !== 'trusted' && meta.trust !== 'untrusted')) return null;

  const plan = planProjectTrustSync(storeState, meta);
  if (plan.post) {
    const posted = plan.post;
    try {
      const updated = await setProjectTrustMeta(projectId, posted.trust, posted.origin);
      const serverTrust: EffectiveProjectTrust =
        updated && (updated.trust === 'trusted' || updated.trust === 'untrusted') ? updated.trust : posted.trust;
      const serverOrigin: StoreProjectOrigin = updated && updated.origin ? mapMetaOriginToStore(updated.origin) : mapMetaOriginToStore(posted.origin);
      applyStoreTrust(projectId, serverTrust, serverOrigin);
      return serverTrust;
    } catch {
      // Sync failed: never block callers. Report conservative trust (untrusted wins
      // on either side); keep the store untouched so a later compile can retry.
      if (plan.adoptStore) applyStoreTrust(projectId, plan.adoptStore.trust, plan.adoptStore.origin);
      return meta.trust === 'trusted' && posted.trust === 'trusted' ? 'trusted' : 'untrusted';
    }
  }
  if (plan.adoptStore) applyStoreTrust(projectId, plan.adoptStore.trust, plan.adoptStore.origin);
  return plan.effectiveTrust;
}

/** Best-effort sync that never throws and ignores the effective trust result. */
export async function syncProjectTrust(projectId: string): Promise<void> {
  try {
    await ensureProjectTrustSynced(projectId);
  } catch {
    /* trust sync must never break callers */
  }
}

/**
 * Explicitly push a trust/origin pair to the server meta. Used for operations
 * whose server-side side effect would otherwise record the wrong provenance:
 *  - new project / template creation (POST /import sets meta untrusted/imported,
 *    but created/seed/template projects must stay trusted);
 *  - the V0.1->V0.2 migration import during hydration (seed reset etc.).
 * Best-effort: returns null when local FS is unavailable or the request fails.
 */
export async function pushProjectTrustMeta(
  projectId: string,
  trust: EffectiveProjectTrust,
  origin: StoreProjectOrigin,
): Promise<ProjectMeta | null> {
  if (!projectId || getProjectFileSystemKind() !== 'local') return null;
  try {
    const meta = await setProjectTrustMeta(projectId, trust, mapStoreOriginToMeta(origin));
    if (meta && (meta.trust === 'trusted' || meta.trust === 'untrusted')) {
      applyStoreTrust(projectId, meta.trust, meta.origin ? mapMetaOriginToStore(meta.origin) : origin);
    }
    return meta ?? null;
  } catch {
    return null;
  }
}

/** Re-exported for callers that already hold a ProjectTrust value. */
export type { ProjectTrust };
