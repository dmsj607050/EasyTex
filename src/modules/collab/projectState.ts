import {
  isCollabTextPath,
  type CollabFileMeta,
  type CollabMember,
  type CollabProjectDetail,
  type CollabRole,
} from '@shared/collabContracts';

/**
 * Workspace data reducer: project detail + open tabs + deleted "ghost" files.
 *
 * The active file is keyed by id, never by path, so renames update the tab and
 * editor header automatically. When a file disappears while it is active, its
 * old metadata is kept as a ghost so the editor can preserve the local text
 * (read-only, copy/download) instead of silently dropping it.
 */
export interface WorkspaceDataState {
  detail: CollabProjectDetail | null;
  loading: boolean;
  initialized: boolean;
  fatalError: { status: number; code: string; message: string } | null;
  openTabs: string[];
  activeFileId: string | null;
  deletedFiles: Record<string, CollabFileMeta>;
  /** Incremented when a ghost file becomes live again, to remount the editor and reconnect Yjs. */
  reviveTick: number;
}

export type WorkspaceDataAction =
  | { type: 'load-start' }
  | { type: 'load-error'; error: { status: number; code: string; message: string } }
  | { type: 'detail'; project: CollabProjectDetail }
  | { type: 'file-created'; file: CollabFileMeta; open?: boolean }
  | { type: 'file-updated'; file: CollabFileMeta }
  | { type: 'file-deleted'; fileId: string; path: string }
  | { type: 'file-restored'; file: CollabFileMeta }
  | { type: 'members'; members: CollabMember[] }
  | { type: 'role'; userId: string; role: CollabRole | null; selfId: string | null }
  | { type: 'open-file'; fileId: string }
  | { type: 'close-tab'; fileId: string };

export const initialWorkspaceData: WorkspaceDataState = {
  detail: null,
  loading: true,
  initialized: false,
  fatalError: null,
  openTabs: [],
  activeFileId: null,
  deletedFiles: {},
  reviveTick: 0,
};

export function pickInitialFile(project: CollabProjectDetail): CollabFileMeta | null {
  const textFiles = project.files.filter((f) => f.kind === 'text');
  const main = project.mainFilePath ? textFiles.find((f) => f.path === project.mainFilePath) : undefined;
  return main ?? textFiles[0] ?? project.files[0] ?? null;
}

function sortFiles(files: CollabFileMeta[]): CollabFileMeta[] {
  return [...files].sort((a, b) => a.path.localeCompare(b.path));
}

function fallbackGhost(fileId: string, path: string): CollabFileMeta {
  const now = new Date().toISOString();
  return {
    id: fileId,
    path: path || fileId,
    kind: isCollabTextPath(path) ? 'text' : 'binary',
    size: 0,
    version: 0,
    createdAt: now,
    updatedAt: now,
    createdBy: '',
    updatedBy: '',
  };
}

function withDetail(detail: CollabProjectDetail, patch: Partial<CollabProjectDetail>): CollabProjectDetail {
  return { ...detail, ...patch };
}

export function workspaceDataReducer(state: WorkspaceDataState, action: WorkspaceDataAction): WorkspaceDataState {
  switch (action.type) {
    case 'load-start':
      return { ...state, loading: true, fatalError: null };

    case 'load-error':
      return { ...state, loading: false, fatalError: action.error };

    case 'detail': {
      const project = action.project;
      const byId = new Map(project.files.map((f) => [f.id, f]));

      if (!state.initialized || !state.detail) {
        const first = pickInitialFile(project);
        return {
          ...state,
          detail: project,
          loading: false,
          initialized: true,
          fatalError: null,
          openTabs: first ? [first.id] : [],
          activeFileId: first ? first.id : null,
          deletedFiles: {},
        };
      }

      const deleted = { ...state.deletedFiles };
      let reviveTick = state.reviveTick;
      const nextTabs: string[] = [];
      let active = state.activeFileId;

      for (const id of state.openTabs) {
        const live = byId.get(id);
        if (live) {
          if (deleted[id]) {
            delete deleted[id];
            reviveTick += 1;
          }
          nextTabs.push(id);
        } else if (id === active) {
          if (!deleted[id]) {
            const old = state.detail.files.find((f) => f.id === id);
            if (old) deleted[id] = old;
            else deleted[id] = fallbackGhost(id, '');
          }
          nextTabs.push(id);
        }
        // A non-active tab whose file vanished is simply dropped.
      }

      // Any ghost that is now live again should be removed (and trigger a reconnect remount).
      for (const id of Object.keys(deleted)) {
        if (byId.has(id)) {
          delete deleted[id];
          reviveTick += 1;
        }
      }

      if (active && !nextTabs.includes(active)) {
        if (byId.has(active) || deleted[active]) nextTabs.unshift(active);
        else active = null;
      }

      if (!active) {
        if (nextTabs.length) {
          active = nextTabs[0];
        } else {
          const first = pickInitialFile(project);
          if (first) {
            active = first.id;
            nextTabs.push(first.id);
          }
        }
      }

      return {
        ...state,
        detail: project,
        loading: false,
        initialized: true,
        fatalError: null,
        openTabs: nextTabs,
        activeFileId: active,
        deletedFiles: deleted,
        reviveTick,
      };
    }

    case 'file-created': {
      if (!state.detail) return state;
      const file = action.file;
      const files = sortFiles([...state.detail.files.filter((f) => f.id !== file.id), file]);
      const deleted = { ...state.deletedFiles };
      if (deleted[file.id]) delete deleted[file.id];
      let openTabs = state.openTabs;
      let activeFileId = state.activeFileId;
      if (action.open) {
        if (!openTabs.includes(file.id)) openTabs = [...openTabs, file.id];
        activeFileId = file.id;
      }
      return {
        ...state,
        detail: withDetail(state.detail, { files, fileCount: files.length }),
        openTabs,
        activeFileId,
        deletedFiles: deleted,
      };
    }

    case 'file-updated': {
      if (!state.detail) return state;
      const file = action.file;
      const previous = state.detail.files.find((f) => f.id === file.id);
      const files = sortFiles([...state.detail.files.filter((f) => f.id !== file.id), file]);
      const mainFilePath = previous && state.detail.mainFilePath === previous.path ? file.path : state.detail.mainFilePath;
      return {
        ...state,
        detail: withDetail(state.detail, { files, mainFilePath }),
      };
    }

    case 'file-deleted': {
      if (!state.detail) return state;
      const detail = state.detail;
      const old = detail.files.find((f) => f.id === action.fileId) ?? state.deletedFiles[action.fileId] ?? fallbackGhost(action.fileId, action.path);
      const files = detail.files.filter((f) => f.id !== action.fileId);
      const deleted = { ...state.deletedFiles };
      let openTabs = state.openTabs;
      let activeFileId = state.activeFileId;

      if (state.activeFileId === action.fileId && old.kind === 'text') {
        // Keep the tab + editor alive so the local text is never silently lost.
        deleted[action.fileId] = old;
        if (!openTabs.includes(action.fileId)) openTabs = [...openTabs, action.fileId];
      } else {
        openTabs = openTabs.filter((id) => id !== action.fileId);
        delete deleted[action.fileId];
        if (state.activeFileId === action.fileId) activeFileId = openTabs[0] ?? null;
      }

      const mainFilePath = detail.mainFilePath === action.path || detail.mainFilePath === old.path ? null : detail.mainFilePath;
      return {
        ...state,
        detail: withDetail(detail, { files, fileCount: files.length, mainFilePath }),
        openTabs,
        activeFileId,
        deletedFiles: deleted,
      };
    }

    case 'file-restored': {
      if (!state.detail) return state;
      const file = action.file;
      const files = sortFiles([...state.detail.files.filter((f) => f.id !== file.id), file]);
      const deleted = { ...state.deletedFiles };
      let reviveTick = state.reviveTick;
      if (deleted[file.id]) {
        delete deleted[file.id];
        reviveTick += 1;
      }
      let openTabs = state.openTabs;
      if (state.activeFileId === file.id && !openTabs.includes(file.id)) openTabs = [...openTabs, file.id];
      return {
        ...state,
        detail: withDetail(state.detail, { files, fileCount: files.length }),
        deletedFiles: deleted,
        openTabs,
        reviveTick,
      };
    }

    case 'members': {
      if (!state.detail) return state;
      return {
        ...state,
        detail: withDetail(state.detail, { members: action.members, memberCount: action.members.length }),
      };
    }

    case 'role': {
      if (!state.detail) return state;
      const detail = state.detail;
      let members = detail.members;
      if (action.role === null) {
        members = detail.members.filter((m) => m.id !== action.userId);
      } else {
        members = detail.members.map((m) => (m.id === action.userId ? { ...m, role: action.role as CollabRole } : m));
      }
      const role = action.selfId && action.userId === action.selfId && action.role ? action.role : detail.role;
      return {
        ...state,
        detail: withDetail(detail, { members, memberCount: members.length, role }),
      };
    }

    case 'open-file': {
      if (!state.detail) return state;
      const exists = state.detail.files.some((f) => f.id === action.fileId) || Boolean(state.deletedFiles[action.fileId]);
      if (!exists) return state;
      const openTabs = state.openTabs.includes(action.fileId) ? state.openTabs : [...state.openTabs, action.fileId];
      return { ...state, openTabs, activeFileId: action.fileId };
    }

    case 'close-tab': {
      const index = state.openTabs.indexOf(action.fileId);
      if (index < 0) return state;
      const openTabs = state.openTabs.filter((id) => id !== action.fileId);
      const deleted = { ...state.deletedFiles };
      delete deleted[action.fileId];
      let activeFileId = state.activeFileId;
      if (activeFileId === action.fileId) {
        activeFileId = openTabs[Math.min(index, openTabs.length - 1)] ?? openTabs[openTabs.length - 1] ?? null;
      }
      return { ...state, openTabs, activeFileId, deletedFiles: deleted };
    }

    default:
      return state;
  }
}

/* ------------------------------ selectors ------------------------------ */

export function activeFileMeta(state: WorkspaceDataState): CollabFileMeta | null {
  if (!state.activeFileId) return null;
  return state.detail?.files.find((f) => f.id === state.activeFileId) ?? state.deletedFiles[state.activeFileId] ?? null;
}

export function isActiveFileDeleted(state: WorkspaceDataState): boolean {
  return Boolean(state.activeFileId && state.deletedFiles[state.activeFileId]);
}
