/* ============================================================
 * Editor internal command bus
 * Lets workspace-level features (find, insertion bridge, reveal
 * requests) drive the Monaco source editor without coupling
 * components to its imperative handle.
 * ============================================================ */

export type SourceCommandInput =
  | { kind: 'reveal-line'; documentId: string; line: number; column?: number; highlight?: boolean }
  | { kind: 'select-range'; documentId: string; start: number; end: number; focus?: boolean };

export type SourceCommand = SourceCommandInput & { token: number };

let tokenCounter = 1;
let pending: SourceCommand | null = null;
const listeners = new Set<(command: SourceCommand) => void>();

export function emitSourceCommand(input: SourceCommandInput): SourceCommand {
  const command = { ...input, token: tokenCounter++ } as SourceCommand;
  pending = command;
  for (const listener of Array.from(listeners)) {
    try {
      listener(command);
    } catch {
      /* listeners must never break the emitter */
    }
  }
  return command;
}

export function subscribeSourceCommand(listener: (command: SourceCommand) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Read (without consuming) the most recent pending command for a document. */
export function peekPendingSourceCommand(documentId?: string): SourceCommand | null {
  if (!pending) return null;
  if (documentId && pending.documentId !== documentId) return null;
  return pending;
}

export function clearPendingSourceCommand(token: number): void {
  if (pending?.token === token) pending = null;
}

export function clearAllPendingSourceCommands(): void {
  pending = null;
}

/* ------------------------------------------------------------------ */
/* Workspace action events ('eastex:editor-action')                    */
/* ------------------------------------------------------------------ */

export type EditorActionName = 'find' | 'formula' | 'bilingual' | 'compile';

const actionListeners = new Set<(action: EditorActionName) => void>();
const pendingActions: EditorActionName[] = [];
let actionBridgeInstalled = false;

/**
 * Installed at module load so an action dispatched by AppShell in the same
 * tick as the module switch (before EditorWorkspace mounts) is not lost: while
 * no workspace listener is attached, actions are queued and drained on mount.
 */
export function ensureEditorActionBridge(): void {
  if (actionBridgeInstalled || typeof window === 'undefined') return;
  actionBridgeInstalled = true;
  window.addEventListener('eastex:editor-action', (event) => {
    const action = (event as CustomEvent<{ action?: string } | undefined>).detail?.action;
    if (action !== 'find' && action !== 'formula' && action !== 'bilingual' && action !== 'compile') return;
    if (actionListeners.size === 0) {
      pendingActions.push(action);
      if (pendingActions.length > 4) pendingActions.shift();
      return;
    }
    for (const listener of Array.from(actionListeners)) {
      try {
        listener(action);
      } catch {
        /* ignore listener failures */
      }
    }
  });
}

export function subscribeEditorActions(listener: (action: EditorActionName) => void): () => void {
  ensureEditorActionBridge();
  actionListeners.add(listener);
  while (pendingActions.length > 0) {
    const action = pendingActions.shift();
    if (action) {
      window.setTimeout(() => {
        if (actionListeners.has(listener)) listener(action);
      }, 0);
    }
  }
  return () => {
    actionListeners.delete(listener);
  };
}

ensureEditorActionBridge();
