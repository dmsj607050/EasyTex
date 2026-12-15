import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectMeta, ProjectOrigin } from '@shared/visualContracts';

const h = vi.hoisted(() => {
  const state: { projects: Array<{ id: string; trust?: string; origin?: string }> } = { projects: [] };
  const meta = { getProjectMeta: vi.fn(), setProjectTrustMeta: vi.fn() };
  const pf = { getProjectTrust: vi.fn(), getProjectOrigin: vi.fn() };
  const fs = { kind: 'local' as 'local' | 'browser' };
  return { state, meta, pf, fs };
});

vi.mock('@/store/useProjectStore', () => ({
  useProjectStore: {
    getState: () => ({
      projects: h.state.projects,
      updateProject: (id: string, patch: Record<string, unknown>) => {
        const project = h.state.projects.find((item) => item.id === id);
        if (project) Object.assign(project, patch);
      },
    }),
  },
}));
vi.mock('@/services', () => ({ getProjectFileSystemKind: () => h.fs.kind }));
vi.mock('@/services/visualService', () => h.meta);
vi.mock('@/lib/projectFiles', () => h.pf);

import {
  ensureProjectTrustSynced,
  mapMetaOriginToStore,
  mapStoreOriginToMeta,
  planProjectTrustSync,
  pushProjectTrustMeta,
  syncProjectTrust,
  type StoreProjectOrigin,
  type TrustStoreState,
} from './projectTrust';

const PID = 'proj-trust-test';

function meta(trust: 'trusted' | 'untrusted', origin: ProjectOrigin = 'created'): ProjectMeta {
  return {
    projectId: PID,
    trust,
    origin,
    createdAt: '2026-12-15T09:00:00.000Z',
    updatedAt: '2026-12-15T09:00:00.000Z',
  };
}

function seedStore(trust: 'trusted' | 'untrusted', origin: 'seed' | 'created' | 'imported'): void {
  h.state.projects = [{ id: PID, trust, origin }];
}

function currentStore(): { trust?: string; origin?: string } {
  return h.state.projects.find((item) => item.id === PID) ?? {};
}

async function runEnsure(
  storeTrust: 'trusted' | 'untrusted',
  storeOrigin: 'seed' | 'created' | 'imported',
  serverMeta: ProjectMeta,
  postResult?: ProjectMeta | Error,
): Promise<{ result: 'trusted' | 'untrusted' | null; store: { trust?: string; origin?: string } }> {
  seedStore(storeTrust, storeOrigin);
  h.meta.getProjectMeta.mockResolvedValue(serverMeta);
  if (postResult instanceof Error) h.meta.setProjectTrustMeta.mockRejectedValue(postResult);
  else if (postResult) h.meta.setProjectTrustMeta.mockResolvedValue(postResult);
  else h.meta.setProjectTrustMeta.mockImplementation(async (_id: string, trust: 'trusted' | 'untrusted', origin: ProjectOrigin) => meta(trust, origin));
  const result = await ensureProjectTrustSynced(PID);
  return { result, store: currentStore() };
}

beforeEach(() => {
  h.state.projects = [];
  h.fs.kind = 'local';
  h.meta.getProjectMeta.mockReset();
  h.meta.setProjectTrustMeta.mockReset();
  h.pf.getProjectTrust.mockReset();
  h.pf.getProjectOrigin.mockReset();
  h.pf.getProjectTrust.mockImplementation((project: { trust?: string; origin?: string }) => project.trust ?? (project.origin === 'imported' ? 'untrusted' : 'trusted'));
  h.pf.getProjectOrigin.mockImplementation((project: { origin?: string }) => project.origin ?? 'created');
});

describe('planProjectTrustSync (pure)', () => {
  const s = (trust: 'trusted' | 'untrusted', origin: StoreProjectOrigin): TrustStoreState => ({ trust, origin });

  it('trusted/created in sync with server trusted/created -> no network write', () => {
    const plan = planProjectTrustSync(s('trusted', 'created'), meta('trusted', 'created'));
    expect(plan.post).toBeNull();
    expect(plan.adoptStore).toBeNull();
    expect(plan.effectiveTrust).toBe('trusted');
    expect(plan.reason).toBe('in-sync');
  });
  it('trusted template (meta origin template mapped to created) stays trusted without a write', () => {
    const plan = planProjectTrustSync(s('trusted', 'created'), meta('trusted', 'template'));
    expect(plan.post).toBeNull();
    expect(plan.adoptStore).toBeNull();
    expect(plan.effectiveTrust).toBe('trusted');
  });
  it('trusted seed with missing-meta default (created) records seed provenance', () => {
    const plan = planProjectTrustSync(s('trusted', 'seed'), meta('trusted', 'created'));
    expect(plan.post).toEqual({ trust: 'trusted', origin: 'seed' });
    expect(plan.effectiveTrust).toBe('trusted');
    expect(plan.reason).toBe('push-seed-provenance');
  });
  it('untrusted imported (V0.2) with missing-meta default pushes untrusted/imported', () => {
    const plan = planProjectTrustSync(s('untrusted', 'imported'), meta('trusted', 'created'));
    expect(plan.post).toEqual({ trust: 'untrusted', origin: 'imported' });
    expect(plan.adoptStore).toBeNull();
    expect(plan.effectiveTrust).toBe('untrusted');
    expect(plan.reason).toBe('push-untrusted');
  });
  it('trusted imported (previously confirmed) with missing-meta default records trusted/imported', () => {
    const plan = planProjectTrustSync(s('trusted', 'imported'), meta('trusted', 'created'));
    expect(plan.post).toEqual({ trust: 'trusted', origin: 'imported' });
    expect(plan.effectiveTrust).toBe('trusted');
  });
  it('trusted imported + server untrusted/imported is a trust confirmation push', () => {
    const plan = planProjectTrustSync(s('trusted', 'imported'), meta('untrusted', 'imported'));
    expect(plan.post).toEqual({ trust: 'trusted', origin: 'imported' });
    expect(plan.effectiveTrust).toBe('trusted');
    expect(plan.reason).toBe('push-trusted-confirmed');
  });
  it('trusted created/seed + server untrusted/imported adopts server untrusted provenance', () => {
    for (const origin of ['created', 'seed'] as const) {
      const plan = planProjectTrustSync(s('trusted', origin), meta('untrusted', 'imported'));
      expect(plan.post).toBeNull();
      expect(plan.adoptStore).toEqual({ trust: 'untrusted', origin: 'imported' });
      expect(plan.effectiveTrust).toBe('untrusted');
      expect(plan.reason).toBe('adopt-server-untrusted');
    }
  });
  it('untrusted imported + server trusted/imported pushes untrusted downgrade', () => {
    const plan = planProjectTrustSync(s('untrusted', 'imported'), meta('trusted', 'imported'));
    expect(plan.post).toEqual({ trust: 'untrusted', origin: 'imported' });
    expect(plan.effectiveTrust).toBe('untrusted');
  });
  it('trusted created + server trusted/imported adopts server imported provenance without POST', () => {
    const plan = planProjectTrustSync(s('trusted', 'created'), meta('trusted', 'imported'));
    expect(plan.post).toBeNull();
    expect(plan.adoptStore).toEqual({ trust: 'trusted', origin: 'imported' });
    expect(plan.effectiveTrust).toBe('trusted');
    expect(plan.reason).toBe('adopt-server-origin');
  });
  it('untrusted created + server untrusted/imported adopts imported origin', () => {
    const plan = planProjectTrustSync(s('untrusted', 'created'), meta('untrusted', 'imported'));
    expect(plan.post).toBeNull();
    expect(plan.adoptStore).toEqual({ trust: 'untrusted', origin: 'imported' });
    expect(plan.effectiveTrust).toBe('untrusted');
  });
  it('maps meta template to created and store origins to meta origins', () => {
    expect(mapMetaOriginToStore('template')).toBe('created');
    expect(mapMetaOriginToStore('seed')).toBe('seed');
    expect(mapMetaOriginToStore('imported')).toBe('imported');
    expect(mapStoreOriginToMeta('seed')).toBe('seed');
    expect(mapStoreOriginToMeta('created')).toBe('created');
    expect(mapStoreOriginToMeta('imported')).toBe('imported');
  });
});

describe('ensureProjectTrustSynced', () => {
  it('is a no-op returning null when browser fallback is active', async () => {
    h.fs.kind = 'browser';
    seedStore('untrusted', 'imported');
    expect(await ensureProjectTrustSynced(PID)).toBeNull();
    expect(h.meta.getProjectMeta).not.toHaveBeenCalled();
    expect(h.meta.setProjectTrustMeta).not.toHaveBeenCalled();
  });
  it('returns null without throwing when the project is unknown or meta is unreachable', async () => {
    expect(await ensureProjectTrustSynced(PID)).toBeNull();
    seedStore('untrusted', 'imported');
    h.meta.getProjectMeta.mockRejectedValue(new Error('service offline'));
    expect(await ensureProjectTrustSynced(PID)).toBeNull();
    expect(h.meta.setProjectTrustMeta).not.toHaveBeenCalled();
  });
  it('does not POST when store and server meta are already in sync', async () => {
    const { result, store } = await runEnsure('trusted', 'created', meta('trusted', 'created'));
    expect(result).toBe('trusted');
    expect(h.meta.setProjectTrustMeta).not.toHaveBeenCalled();
    expect(store).toEqual({ id: PID, trust: 'trusted', origin: 'created' });
  });
  it('upgrades a V0.2 untrusted imported project to server meta untrusted/imported', async () => {
    const { result, store } = await runEnsure('untrusted', 'imported', meta('trusted', 'created'));
    expect(result).toBe('untrusted');
    expect(h.meta.setProjectTrustMeta).toHaveBeenCalledWith(PID, 'untrusted', 'imported');
    expect(store.trust).toBe('untrusted');
    expect(store.origin).toBe('imported');
  });
  it('pushes a user-confirmed trust for an imported project (store trusted/imported, meta untrusted/imported)', async () => {
    const { result, store } = await runEnsure('trusted', 'imported', meta('untrusted', 'imported'));
    expect(result).toBe('trusted');
    expect(h.meta.setProjectTrustMeta).toHaveBeenCalledWith(PID, 'trusted', 'imported');
    expect(store.trust).toBe('trusted');
    expect(store.origin).toBe('imported');
  });
  it('downgrades a stale trusted store when the server recorded an import', async () => {
    const { result, store } = await runEnsure('trusted', 'created', meta('untrusted', 'imported'));
    expect(result).toBe('untrusted');
    expect(h.meta.setProjectTrustMeta).not.toHaveBeenCalled();
    expect(store.trust).toBe('untrusted');
    expect(store.origin).toBe('imported');
  });
  it('records seed provenance when meta is missing/default and keeps seed trusted', async () => {
    const { result, store } = await runEnsure('trusted', 'seed', meta('trusted', 'created'));
    expect(result).toBe('trusted');
    expect(h.meta.setProjectTrustMeta).toHaveBeenCalledWith(PID, 'trusted', 'seed');
    expect(store.trust).toBe('trusted');
    expect(store.origin).toBe('seed');
  });
  it('preserves a previously trusted imported project by recording trusted/imported', async () => {
    const { result } = await runEnsure('trusted', 'imported', meta('trusted', 'created'));
    expect(result).toBe('trusted');
    expect(h.meta.setProjectTrustMeta).toHaveBeenCalledWith(PID, 'trusted', 'imported');
  });
  it('downgrades server meta when the store says untrusted but meta says trusted', async () => {
    const { result, store } = await runEnsure('untrusted', 'imported', meta('trusted', 'imported'));
    expect(result).toBe('untrusted');
    expect(h.meta.setProjectTrustMeta).toHaveBeenCalledWith(PID, 'untrusted', 'imported');
    expect(store.trust).toBe('untrusted');
  });
  it('reports conservative untrusted and keeps the store when the confirmation POST fails', async () => {
    const { result, store } = await runEnsure(
      'trusted',
      'imported',
      meta('untrusted', 'imported'),
      new Error('network down'),
    );
    expect(result).toBe('untrusted');
    expect(store.trust).toBe('trusted');
    expect(store.origin).toBe('imported');
  });
  it('reports untrusted when a downgrade POST fails (conservative)', async () => {
    const { result } = await runEnsure('untrusted', 'created', meta('trusted', 'created'), new Error('nope'));
    expect(result).toBe('untrusted');
  });
  it('adopts the server response when POST returns a different trust (server refuses upgrade)', async () => {
    const { result, store } = await runEnsure(
      'trusted',
      'imported',
      meta('untrusted', 'imported'),
      meta('untrusted', 'imported'),
    );
    expect(result).toBe('untrusted');
    expect(store.trust).toBe('untrusted');
    expect(store.origin).toBe('imported');
  });
  it('adopts trusted from the server response when a downgrade POST unexpectedly returns trusted', async () => {
    const { result, store } = await runEnsure('untrusted', 'imported', meta('trusted', 'imported'), meta('trusted', 'imported'));
    expect(result).toBe('trusted');
    expect(store.trust).toBe('trusted');
  });
});

describe('syncProjectTrust + pushProjectTrustMeta', () => {
  it('syncProjectTrust swallows meta failures', async () => {
    seedStore('trusted', 'created');
    h.meta.getProjectMeta.mockRejectedValue(new Error('offline'));
    await expect(syncProjectTrust(PID)).resolves.toBeUndefined();
  });
  it('pushProjectTrustMeta is a no-op in browser fallback', async () => {
    h.fs.kind = 'browser';
    seedStore('trusted', 'created');
    expect(await pushProjectTrustMeta(PID, 'trusted', 'created')).toBeNull();
    expect(h.meta.setProjectTrustMeta).not.toHaveBeenCalled();
  });
  it('pushProjectTrustMeta pushes explicit trust/origin and applies the returned meta', async () => {
    seedStore('trusted', 'created');
    h.meta.setProjectTrustMeta.mockResolvedValue(meta('untrusted', 'imported'));
    const result = await pushProjectTrustMeta(PID, 'trusted', 'seed');
    expect(h.meta.setProjectTrustMeta).toHaveBeenCalledWith(PID, 'trusted', 'seed');
    expect(result?.trust).toBe('untrusted');
    expect(currentStore().trust).toBe('untrusted');
    expect(currentStore().origin).toBe('imported');
  });
  it('pushProjectTrustMeta swallows POST failures', async () => {
    seedStore('trusted', 'seed');
    h.meta.setProjectTrustMeta.mockRejectedValue(new Error('offline'));
    expect(await pushProjectTrustMeta(PID, 'trusted', 'seed')).toBeNull();
  });
});
