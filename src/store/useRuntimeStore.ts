import { create } from 'zustand';
import type { LatexEnvironment } from '@/types';
import type { FallbackReconcileSummary } from '@/lib/fallbackReconcile';
import {
  errorMessage,
  getEnvironment,
  initializeLocalService,
} from '@/services/localServiceClient';
import { initializeProjectFileSystem } from '@/services';

export type ServiceStatus = 'checking' | 'available' | 'unavailable';
export type FileSyncStatus = 'idle' | 'saving' | 'saved' | 'error';

interface RuntimeState {
  serviceStatus: ServiceStatus;
  serviceError: string | null;
  environment: LatexEnvironment | null;
  detecting: boolean;
  fileSystemKind: 'local' | 'browser';
  fileSystemReady: boolean;
  fileSyncStatus: FileSyncStatus;
  dirtyFiles: number;
  lastSavedAt: string | null;
  fileSyncError: string | null;
  /** Latest browser-fallback-vs-disk reconciliation summary (migrated / conflicts / errors). */
  fallbackReconcile: FallbackReconcileSummary | null;

  setDetecting: (detecting: boolean) => void;
  setEnvironment: (environment: LatexEnvironment | null, serviceError?: string | null) => void;
  refreshEnvironment: (force?: boolean) => Promise<LatexEnvironment | null>;
  setFileSystem: (kind: 'local' | 'browser', ready: boolean) => void;
  setFileSync: (patch: Partial<Pick<RuntimeState, 'fileSyncStatus' | 'dirtyFiles' | 'lastSavedAt' | 'fileSyncError'>>) => void;
  setFallbackReconcile: (summary: FallbackReconcileSummary | null) => void;
  initialize: (force?: boolean) => Promise<void>;
}

export const useRuntimeStore = create<RuntimeState>((set, get) => ({
  serviceStatus: 'checking',
  serviceError: null,
  environment: null,
  detecting: false,
  fileSystemKind: 'browser',
  fileSystemReady: false,
  fileSyncStatus: 'idle',
  dirtyFiles: 0,
  lastSavedAt: null,
  fileSyncError: null,
  fallbackReconcile: null,

  setDetecting: (detecting) => set({ detecting }),

  setEnvironment: (environment, serviceError = null) =>
    set({
      environment,
      serviceStatus: environment ? 'available' : 'unavailable',
      serviceError,
      detecting: false,
    }),

  refreshEnvironment: async (force = false) => {
    set({ detecting: true });
    try {
      const environment = await getEnvironment(force);
      set({ environment, serviceStatus: 'available', serviceError: null, detecting: false });
      return environment;
    } catch (error) {
      set({ serviceStatus: 'unavailable', serviceError: errorMessage(error), detecting: false });
      return null;
    }
  },

  setFileSystem: (fileSystemKind, fileSystemReady) => set({ fileSystemKind, fileSystemReady }),

  setFileSync: (patch) => set(patch),

  setFallbackReconcile: (fallbackReconcile) => set({ fallbackReconcile }),

  initialize: async (force = false) => {
    if (force) {
      set({ serviceStatus: 'checking', serviceError: null, fileSystemReady: false });
    }
    set({ serviceStatus: 'checking' });
    const result = await initializeLocalService();
    if (!result.available || !result.environment) {
      set({ serviceStatus: 'unavailable', serviceError: result.error ?? 'Local service unavailable', environment: null });
      try {
        const fs = await initializeProjectFileSystem();
        set({ fileSystemKind: fs.id, fileSystemReady: true });
      } catch {
        set({ fileSystemKind: 'browser', fileSystemReady: true });
      }
      return;
    }
    set({
      serviceStatus: 'available',
      environment: result.environment,
      serviceError: null,
    });
    try {
      const fs = await initializeProjectFileSystem();
      set({ fileSystemKind: fs.id, fileSystemReady: true });
    } catch {
      set({ fileSystemKind: 'browser', fileSystemReady: true });
    }
  },
}));
