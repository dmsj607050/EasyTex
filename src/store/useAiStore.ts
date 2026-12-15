import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { AiCitation, AiMessage } from '@/types';
import type { AiErrorInfo, ResearchContextBudget } from '@shared/aiContracts';
import { useAppStore } from './useAppStore';

/**
 * V0.4 AI conversation store.
 *
 * - History is bucketed per project (`messagesByProject` / `citationsByProject`)
 *   so switching projects loads that project's conversation and never leaks
 *   another project's messages or attached @ context.
 * - `messages` / `citations` remain available as flattened views across all
 *   projects for backup export and storage-usage estimation (`settingsUtils`).
 * - `pending` (in-flight generation) is never persisted.
 * - Persisted under the same LocalStorage key as V0.1 (`eastex.ai.v1`), with a
 *   migration from the legacy global `{ messages, citations }` shape.
 */

export interface AiUiNotice {
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface AiUiContextMeta {
  scopeLabel: string;
  privacyNote: string;
  budget?: ResearchContextBudget;
  generatedAt?: string;
}

/** UI-side superset of the persisted `AiMessage`; extra fields are optional. */
export interface AiUiMessage extends AiMessage {
  /** SSE notices (budget truncation, unverified citations, stop...). */
  notices?: AiUiNotice[];
  /** Classified error from SSE / HTTP / transport failures. */
  errorInfo?: AiErrorInfo;
  /** Context summary emitted with the SSE `context` event. */
  contextMeta?: AiUiContextMeta;
  /** True while deltas / tool steps are still streaming. */
  streaming?: boolean;
  /** True when the user stopped generation; partial content is kept. */
  stopped?: boolean;
  /** Context sources from the SSE `context` event (mirrors `contextSources`). */
  // (AiMessage already declares contextSources?: ResearchContextSource[])
}

export type AiMessagePatch = Partial<AiUiMessage> | ((message: AiUiMessage) => Partial<AiUiMessage>);

interface AiState {
  messagesByProject: Record<string, AiUiMessage[]>;
  citationsByProject: Record<string, AiCitation[]>;
  /**
   * Flattened across all project buckets. Kept in sync on every mutation for
   * V0.4 backup export + storage usage (see settingsUtils.buildBackupPayload).
   */
  messages: AiUiMessage[];
  citations: AiCitation[];
  /** In-flight generation flag (never persisted). */
  pending: boolean;
  pendingProjectId: string | null;

  addMessage: (projectId: string, message: AiUiMessage) => void;
  updateMessage: (projectId: string, id: string, patch: AiMessagePatch) => void;
  appendMessage: (projectId: string, id: string, text: string) => void;
  removeMessage: (projectId: string, id: string) => void;
  /** Clear one project's messages, or every project when `projectId` is omitted. */
  clearMessages: (projectId?: string) => void;

  addCitation: (projectId: string, citation: AiCitation) => void;
  removeCitation: (projectId: string, citation: AiCitation) => void;
  /** Clear one project's attached context, or every project when omitted. */
  clearCitations: (projectId?: string) => void;

  setPending: (pending: boolean, projectId?: string | null) => void;
  /** Clears every project bucket and the in-flight flag. */
  reset: () => void;
}

const MAX_MESSAGES_PER_PROJECT = 40;
const MAX_CITATIONS_PER_PROJECT = 40;

const EMPTY_MESSAGES: AiUiMessage[] = [];
const EMPTY_CITATIONS: AiCitation[] = [];

export function selectProjectMessages(state: Pick<AiState, 'messagesByProject'>, projectId: string): AiUiMessage[] {
  return state.messagesByProject[projectId] ?? EMPTY_MESSAGES;
}

export function selectProjectCitations(state: Pick<AiState, 'citationsByProject'>, projectId: string): AiCitation[] {
  return state.citationsByProject[projectId] ?? EMPTY_CITATIONS;
}

function flattenMessages(map: Record<string, AiUiMessage[]>): AiUiMessage[] {
  return Object.values(map).flat();
}

function flattenCitations(map: Record<string, AiCitation[]>): AiCitation[] {
  return Object.values(map).flat();
}

function sameCitation(a: AiCitation, b: AiCitation): boolean {
  return a.kind === b.kind && a.id === b.id;
}

interface BucketUpdate {
  messagesByProject?: Record<string, AiUiMessage[]>;
  citationsByProject?: Record<string, AiCitation[]>;
}

function bucketPatch(state: AiState, update: BucketUpdate): Partial<AiState> {
  const messagesByProject = update.messagesByProject ?? state.messagesByProject;
  const citationsByProject = update.citationsByProject ?? state.citationsByProject;
  return {
    messagesByProject,
    citationsByProject,
    messages: flattenMessages(messagesByProject),
    citations: flattenCitations(citationsByProject),
  };
}

function normalizeMessage(projectId: string, message: AiUiMessage): AiUiMessage {
  return { ...message, projectId: message.projectId ?? projectId };
}

interface PersistedAiState {
  messagesByProject?: Record<string, AiUiMessage[]>;
  citationsByProject?: Record<string, AiCitation[]>;
  /** V0.1–V0.3 legacy global shape. */
  messages?: AiMessage[];
  citations?: AiCitation[];
}

function sanitizeMessages(value: unknown): AiUiMessage[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is AiUiMessage => Boolean(item) && typeof item === 'object' && typeof (item as AiUiMessage).id === 'string' && typeof (item as AiUiMessage).role === 'string');
}

function sanitizeCitations(value: unknown): AiCitation[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is AiCitation => Boolean(item) && typeof item === 'object' && typeof (item as AiCitation).id === 'string' && typeof (item as AiCitation).kind === 'string');
}

function normalizeBuckets(
  messagesByProjectInput: unknown,
  citationsByProjectInput: unknown,
): { messagesByProject: Record<string, AiUiMessage[]>; citationsByProject: Record<string, AiCitation[]> } {
  const messagesByProject: Record<string, AiUiMessage[]> = {};
  const citationsByProject: Record<string, AiCitation[]> = {};
  if (messagesByProjectInput && typeof messagesByProjectInput === 'object' && !Array.isArray(messagesByProjectInput)) {
    for (const [projectId, value] of Object.entries(messagesByProjectInput as Record<string, unknown>)) {
      if (!projectId) continue;
      const list = sanitizeMessages(value).map((message) => ({ ...message, projectId: message.projectId ?? projectId }));
      if (list.length) messagesByProject[projectId] = list.slice(-MAX_MESSAGES_PER_PROJECT);
    }
  }
  if (citationsByProjectInput && typeof citationsByProjectInput === 'object' && !Array.isArray(citationsByProjectInput)) {
    for (const [projectId, value] of Object.entries(citationsByProjectInput as Record<string, unknown>)) {
      if (!projectId) continue;
      const list = sanitizeCitations(value);
      if (list.length) citationsByProject[projectId] = list.slice(-MAX_CITATIONS_PER_PROJECT);
    }
  }
  return { messagesByProject, citationsByProject };
}

/** Map V0.1–V0.3 global history into project buckets using each message's projectId. */
function migrateLegacyState(persisted: PersistedAiState): { messagesByProject: Record<string, AiUiMessage[]>; citationsByProject: Record<string, AiCitation[]> } {
  const fallbackProjectId = (() => {
    try {
      return useAppStore.getState().activeProjectId || 'proj-geoanchor';
    } catch {
      return 'proj-geoanchor';
    }
  })();
  const messagesByProject: Record<string, AiUiMessage[]> = {};
  for (const raw of sanitizeMessages(persisted.messages)) {
    const projectId = raw.projectId || fallbackProjectId;
    const message: AiUiMessage = { ...raw, projectId };
    messagesByProject[projectId] = [...(messagesByProject[projectId] ?? []), message];
  }
  for (const key of Object.keys(messagesByProject)) {
    messagesByProject[key] = messagesByProject[key].slice(-MAX_MESSAGES_PER_PROJECT);
  }
  const citationsByProject: Record<string, AiCitation[]> = {};
  const legacyCitations = sanitizeCitations(persisted.citations);
  if (legacyCitations.length) citationsByProject[fallbackProjectId] = legacyCitations.slice(-MAX_CITATIONS_PER_PROJECT);
  return { messagesByProject, citationsByProject };
}

export const useAiStore = create<AiState>()(
  persist(
    (set) => ({
      messagesByProject: {},
      citationsByProject: {},
      messages: [],
      citations: [],
      pending: false,
      pendingProjectId: null,

      addMessage: (projectId, message) =>
        set((state) => {
          const bucket = state.messagesByProject[projectId] ?? [];
          const nextBucket = [...bucket.slice(-(MAX_MESSAGES_PER_PROJECT - 1)), normalizeMessage(projectId, message)];
          return bucketPatch(state, {
            messagesByProject: { ...state.messagesByProject, [projectId]: nextBucket },
          });
        }),

      updateMessage: (projectId, id, patch) =>
        set((state) => {
          const bucket = state.messagesByProject[projectId];
          if (!bucket || !bucket.length) return state;
          let changed = false;
          const nextBucket = bucket.map((message) => {
            if (message.id !== id) return message;
            const resolved = typeof patch === 'function' ? patch(message) : patch;
            if (!resolved || Object.keys(resolved).length === 0) return message;
            changed = true;
            return { ...message, ...resolved };
          });
          if (!changed) return state;
          return bucketPatch(state, {
            messagesByProject: { ...state.messagesByProject, [projectId]: nextBucket },
          });
        }),

      appendMessage: (projectId, id, text) =>
        set((state) => {
          const bucket = state.messagesByProject[projectId];
          if (!bucket || !bucket.length || !text) return state;
          let changed = false;
          const nextBucket = bucket.map((message) => {
            if (message.id !== id) return message;
            changed = true;
            return { ...message, content: (message.content ?? '') + text };
          });
          if (!changed) return state;
          return bucketPatch(state, {
            messagesByProject: { ...state.messagesByProject, [projectId]: nextBucket },
          });
        }),

      removeMessage: (projectId, id) =>
        set((state) => {
          const bucket = state.messagesByProject[projectId];
          if (!bucket || !bucket.some((message) => message.id === id)) return state;
          const nextBucket = bucket.filter((message) => message.id !== id);
          const nextMessages = { ...state.messagesByProject };
          if (nextBucket.length) nextMessages[projectId] = nextBucket;
          else delete nextMessages[projectId];
          return bucketPatch(state, {
            messagesByProject: nextMessages,
            ...(state.pendingProjectId === projectId && !nextBucket.length ? { pending: false, pendingProjectId: null } : {}),
          });
        }),

      clearMessages: (projectId) =>
        set((state) => {
          if (!projectId) {
            return { messagesByProject: {}, messages: [], pending: false, pendingProjectId: null };
          }
          if (!state.messagesByProject[projectId]?.length) {
            return state.pendingProjectId === projectId ? { pending: false, pendingProjectId: null } : state;
          }
          const nextMessages = { ...state.messagesByProject };
          delete nextMessages[projectId];
          const clearPending = state.pendingProjectId === projectId;
          return {
            ...bucketPatch(state, { messagesByProject: nextMessages }),
            ...(clearPending ? { pending: false, pendingProjectId: null } : {}),
          };
        }),

      addCitation: (projectId, citation) =>
        set((state) => {
          const bucket = state.citationsByProject[projectId] ?? [];
          if (bucket.some((existing) => sameCitation(existing, citation))) return state;
          const nextBucket = [...bucket.slice(-(MAX_CITATIONS_PER_PROJECT - 1)), citation];
          return bucketPatch(state, {
            citationsByProject: { ...state.citationsByProject, [projectId]: nextBucket },
          });
        }),

      removeCitation: (projectId, citation) =>
        set((state) => {
          const bucket = state.citationsByProject[projectId];
          if (!bucket || !bucket.some((existing) => sameCitation(existing, citation))) return state;
          const nextBucket = bucket.filter((existing) => !sameCitation(existing, citation));
          const nextCitations = { ...state.citationsByProject };
          if (nextBucket.length) nextCitations[projectId] = nextBucket;
          else delete nextCitations[projectId];
          return bucketPatch(state, { citationsByProject: nextCitations });
        }),

      clearCitations: (projectId) =>
        set((state) => {
          if (!projectId) return { citationsByProject: {}, citations: [] };
          if (!state.citationsByProject[projectId]?.length) return state;
          const nextCitations = { ...state.citationsByProject };
          delete nextCitations[projectId];
          return bucketPatch(state, { citationsByProject: nextCitations });
        }),

      setPending: (pending, projectId = null) =>
        set((state) => ({
          pending,
          pendingProjectId: pending ? projectId ?? state.pendingProjectId : null,
        })),

      reset: () =>
        set({
          messagesByProject: {},
          citationsByProject: {},
          messages: [],
          citations: [],
          pending: false,
          pendingProjectId: null,
        }),
    }),
    {
      name: 'eastex.ai.v1',
      version: 2,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        messagesByProject: state.messagesByProject,
        citationsByProject: state.citationsByProject,
      }),
      migrate: (persistedState, version) => {
        const persisted = (persistedState ?? {}) as PersistedAiState;
        if (version >= 2 && persisted.messagesByProject) {
          const buckets = normalizeBuckets(persisted.messagesByProject, persisted.citationsByProject);
          return { ...buckets } as unknown as AiState;
        }
        return migrateLegacyState(persisted) as unknown as AiState;
      },
      merge: (persistedState, currentState) => {
        const persisted = (persistedState ?? {}) as PersistedAiState;
        let buckets: { messagesByProject: Record<string, AiUiMessage[]>; citationsByProject: Record<string, AiCitation[]> };
        if (persisted.messagesByProject || persisted.citationsByProject) {
          buckets = normalizeBuckets(persisted.messagesByProject, persisted.citationsByProject);
        } else if (persisted.messages || persisted.citations) {
          buckets = migrateLegacyState(persisted);
        } else {
          buckets = { messagesByProject: {}, citationsByProject: {} };
        }
        return {
          ...currentState,
          messagesByProject: buckets.messagesByProject,
          citationsByProject: buckets.citationsByProject,
          messages: flattenMessages(buckets.messagesByProject),
          citations: flattenCitations(buckets.citationsByProject),
          pending: false,
          pendingProjectId: null,
        };
      },
    },
  ),
);

/** Read the current project's message bucket (stable empty array when absent). */
export function currentProjectMessages(projectId: string): AiUiMessage[] {
  return useAiStore.getState().messagesByProject[projectId] ?? EMPTY_MESSAGES;
}

/** Read the current project's attached-context bucket (stable empty array when absent). */
export function currentProjectCitations(projectId: string): AiCitation[] {
  return useAiStore.getState().citationsByProject[projectId] ?? EMPTY_CITATIONS;
}

export { EMPTY_CITATIONS, EMPTY_MESSAGES };
