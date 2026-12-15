import type { WorkspaceTab } from './types';

export interface LiteratureEventPayload {
  tab?: WorkspaceTab;
  selectId?: string;
  addRef?: boolean;
  importHint?: boolean;
}

type Handler = (payload: LiteratureEventPayload) => void;

interface BufferState {
  pending: LiteratureEventPayload;
  handlers: Set<Handler>;
  bound: boolean;
}

const GLOBAL_KEY = '__eastexLiteratureEventBuffer';

function getState(): BufferState | null {
  if (typeof window === 'undefined') return null;
  const holder = window as unknown as Record<string, BufferState | undefined>;
  let state = holder[GLOBAL_KEY];
  if (!state) {
    state = { pending: {}, handlers: new Set<Handler>(), bound: false };
    holder[GLOBAL_KEY] = state;
  }
  return state;
}

function deliver(payload: LiteratureEventPayload): void {
  const state = getState();
  if (!state) return;
  if (state.handlers.size === 0) {
    state.pending = { ...state.pending, ...payload };
    return;
  }
  state.handlers.forEach((handler) => handler(payload));
}

/**
 * LiteratureWorkspace is lazy-loaded by AppShell while the shell dispatches
 * `eastex:literature-*` window events after navigation (normally gated by
 * src/lib/eventBridge.ts, which waits for the workspace to appear). Binding the
 * listeners from the eagerly imported i18n module still buys robustness: any
 * event that arrives before the workspace's mount effect has registered its
 * handler is buffered and replayed as soon as the handler attaches.
 */
export function bindLiteratureEvents(): void {
  const state = getState();
  if (!state || state.bound) return;
  state.bound = true;

  window.addEventListener('eastex:literature-tab', (event) => {
    const tab = (event as CustomEvent<{ tab?: string }>).detail?.tab;
    if (tab === 'library' || tab === 'terms') deliver({ tab });
  });
  window.addEventListener('eastex:literature-select', (event) => {
    const id = (event as CustomEvent<{ id?: string }>).detail?.id;
    if (id) deliver({ selectId: id });
  });
  window.addEventListener('eastex:literature-add', () => deliver({ addRef: true }));
  window.addEventListener('eastex:literature-import', () => deliver({ importHint: true }));
}

/** Register the mounted workspace's handler and drain any events buffered before mount. */
export function registerLiteratureEventHandler(handler: Handler): () => void {
  const state = getState();
  if (!state) return () => undefined;
  state.handlers.add(handler);
  const pending = state.pending;
  if (pending.tab || pending.selectId || pending.addRef || pending.importHint) {
    /*
     * Defer replay by a tick so React StrictMode's mount → cleanup → mount
     * double-effect cycle finishes its project-reset effect before we apply the
     * buffered action. If this handler was already cleaned up, leave the payload
     * pending for the next handler registration.
     */
    window.setTimeout(() => {
      const current = getState();
      if (!current || !current.handlers.has(handler)) return;
      const queued = current.pending;
      if (!queued.tab && !queued.selectId && !queued.addRef && !queued.importHint) return;
      current.pending = {};
      handler(queued);
    }, 0);
  }
  return () => {
    state.handlers.delete(handler);
  };
}
