import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { AiCitation, AiMessage } from '@/types';

interface AiState {
  messages: AiMessage[];
  citations: AiCitation[];
  pending: boolean;
  addMessage: (message: AiMessage) => void;
  updateMessage: (id: string, patch: Partial<AiMessage>) => void;
  removeMessage: (id: string) => void;
  clearMessages: () => void;
  addCitation: (citation: AiCitation) => void;
  removeCitation: (citation: AiCitation) => void;
  clearCitations: () => void;
  setPending: (pending: boolean) => void;
  reset: () => void;
}

export const useAiStore = create<AiState>()(
  persist(
    (set) => ({
      messages: [],
      citations: [],
      pending: false,

      addMessage: (message) => set((state) => ({ messages: [...state.messages.slice(-39), message] })),
      updateMessage: (id, patch) =>
        set((state) => ({ messages: state.messages.map((m) => (m.id === id ? { ...m, ...patch } : m)) })),
      removeMessage: (id) => set((state) => ({ messages: state.messages.filter((m) => m.id !== id) })),
      clearMessages: () => set({ messages: [], pending: false }),
      addCitation: (citation) =>
        set((state) => {
          if (state.citations.some((c) => c.kind === citation.kind && c.id === citation.id)) return state;
          return { citations: [...state.citations, citation] };
        }),
      removeCitation: (citation) =>
        set((state) => ({
          citations: state.citations.filter((c) => !(c.kind === citation.kind && c.id === citation.id)),
        })),
      clearCitations: () => set({ citations: [] }),
      setPending: (pending) => set({ pending }),
      reset: () => set({ messages: [], citations: [], pending: false }),
    }),
    {
      name: 'eastex.ai.v1',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ messages: state.messages, citations: state.citations }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<AiState>;
        return { ...current, messages: p.messages ?? [], citations: p.citations ?? [] };
      },
    },
  ),
);
