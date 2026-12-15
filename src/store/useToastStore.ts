import { create } from 'zustand';
import type { ToastMessage } from '@/types';

let counter = 0;

interface ToastState {
  toasts: ToastMessage[];
  push: (toast: Omit<ToastMessage, 'id'>) => string;
  dismiss: (id: string) => void;
  clear: () => void;
}

export const useToastStore = create<ToastState>((set, get) => ({
  toasts: [],
  push: (toast) => {
    counter += 1;
    const id = `toast-${Date.now()}-${counter}`;
    set((state) => ({ toasts: [...state.toasts.slice(-3), { ...toast, id }] }));
    window.setTimeout(() => {
      get().dismiss(id);
    }, 3800);
    return id;
  },
  dismiss: (id) => set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),
  clear: () => set({ toasts: [] }),
}));

/** Imperative helper usable from stores, event handlers and services. */
export function toast(input: Omit<ToastMessage, 'id'> | string): string {
  const payload = typeof input === 'string' ? { kind: 'info' as const, title: input } : input;
  return useToastStore.getState().push(payload);
}

export function toastSuccess(title: string, description?: string): string {
  return toast({ kind: 'success', title, description });
}

export function toastInfo(title: string, description?: string): string {
  return toast({ kind: 'info', title, description });
}

export function toastWarning(title: string, description?: string): string {
  return toast({ kind: 'warning', title, description });
}

export function toastError(title: string, description?: string): string {
  return toast({ kind: 'error', title, description });
}
