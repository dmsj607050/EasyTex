import { create } from 'zustand';

/** Right-hand inspector tabs in the collaboration workspace. */
export type CollabPanel = 'comments' | 'versions' | 'members' | 'compile';

export const COLLAB_PANELS: CollabPanel[] = ['comments', 'versions', 'members', 'compile'];

export interface CollabStoreState {
  /** Whether the full-screen collaboration workspace is open (wired by AppShell). */
  open: boolean;
  /** Currently opened collaborative project id; null shows the project list. */
  openProjectId: string | null;
  /** Active inspector tab in the workspace. */
  panel: CollabPanel;
  setOpen: (value: boolean) => void;
  setOpenProjectId: (projectId: string | null) => void;
  openProject: (projectId: string) => void;
  setPanel: (panel: CollabPanel) => void;
  close: () => void;
}

export const useCollabStore = create<CollabStoreState>((set) => ({
  open: false,
  openProjectId: null,
  panel: 'comments',

  setOpen: (value) =>
    set(value ? { open: true } : { open: false, openProjectId: null, panel: 'comments' }),

  setOpenProjectId: (projectId) =>
    set({ openProjectId: projectId, ...(projectId ? { panel: 'comments' as CollabPanel } : {}) }),

  openProject: (projectId) => set({ open: true, openProjectId: projectId, panel: 'comments' }),

  setPanel: (panel) => set({ panel }),

  close: () => set({ open: false, openProjectId: null, panel: 'comments' }),
}));
