import { ensureServiceToken, getJson } from './localServiceClient';
import { browserProjectFileSystem, markFallbackSession } from './browserProjectFileSystem';
import { localProjectFileSystem } from './localProjectFileSystem';
import type { ProjectFileSystem } from './projectFileSystem';

export type { ProjectFileSystem } from './projectFileSystem';
export { localProjectFileSystem } from './localProjectFileSystem';
export {
  browserProjectFileSystem,
  unzipProjectArchive,
  readFallbackMarker,
  markFallbackSession,
  clearFallbackMarker,
  listFallbackProjects,
  listFallbackFiles,
  listFallbackData,
  hasFallbackData,
  removeFallbackFile,
  clearFallbackProject,
  clearFallbackData,
  markFallbackSeedFile,
  type BrowserFallbackFileRecord,
  type BrowserFallbackProjectRecord,
  type FallbackSessionMarker,
} from './browserProjectFileSystem';

let activeFileSystem: ProjectFileSystem | null = null;
let initPromise: Promise<ProjectFileSystem> | null = null;

/**
 * Select the active project filesystem adapter. When the loopback service is
 * reachable we use real files on disk; otherwise we keep the browser adapter
 * so editing/import/export still work (compile is disabled and clearly marked).
 */
export async function initializeProjectFileSystem(): Promise<ProjectFileSystem> {
  if (activeFileSystem) return activeFileSystem;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      await ensureServiceToken();
      const health = await getJson<{ ok: boolean }>('/api/health');
      if (health?.ok) {
        activeFileSystem = localProjectFileSystem;
        return localProjectFileSystem;
      }
    } catch {
      /* local service unavailable -> fallback */
    }
    activeFileSystem = browserProjectFileSystem;
    // Remember when this offline/fallback session began so the next launch with
    // the local service available can reconcile pre-existing disk mtimes.
    markFallbackSession();
    return browserProjectFileSystem;
  })();
  try {
    return await initPromise;
  } finally {
    initPromise = null;
  }
}

export function getProjectFileSystem(): ProjectFileSystem {
  return activeFileSystem ?? browserProjectFileSystem;
}

export function getProjectFileSystemKind(): 'local' | 'browser' {
  return activeFileSystem?.id ?? 'browser';
}

export function setProjectFileSystemForTests(fs: ProjectFileSystem | null): void {
  activeFileSystem = fs;
}
