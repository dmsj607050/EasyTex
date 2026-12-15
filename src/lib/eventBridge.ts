/**
 * Reliable custom-event dispatch for lazy-loaded modules.
 * Waits until the target workspace is actually mounted in the DOM, then fires
 * the event once. Prevents lost events when a module chunk loads after the
 * navigation call (e.g. Research menu -> Terminology bank on first visit).
 */
export function waitForElement(
  selector: string,
  callback: () => void,
  options?: { timeoutMs?: number; intervalMs?: number },
): void {
  if (typeof document === 'undefined') return;
  const timeoutMs = options?.timeoutMs ?? 5000;
  const intervalMs = options?.intervalMs ?? 40;
  const startedAt = performance.now();
  const tick = () => {
    if (document.querySelector(selector)) {
      callback();
      return;
    }
    if (performance.now() - startedAt >= timeoutMs) return;
    window.setTimeout(tick, intervalMs);
  };
  window.setTimeout(tick, 20);
}

export const LITERATURE_WORKSPACE_SELECTOR = '[data-testid="literature-workspace"]';

export function dispatchLiteratureEvent(
  detail: { tab?: 'library' | 'project-terms'; id?: string; add?: boolean },
): void {
  waitForElement(LITERATURE_WORKSPACE_SELECTOR, () => {
    const fire = () => {
      if (detail.tab) {
        window.dispatchEvent(new CustomEvent('eastex:literature-tab', { detail: { tab: detail.tab } }));
      }
      if (detail.id) {
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent('eastex:literature-select', { detail: { id: detail.id } }));
        }, detail.tab ? 40 : 0);
      }
      if (detail.add) {
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent('eastex:literature-add'));
        }, 30);
      }
    };
    // Allow the workspace's mount effects to register event listeners first.
    window.setTimeout(fire, 30);
  });
}

export const AI_PANEL_SELECTOR = '[data-testid="ai-panel"]';

/** V0.4: open the literature reader at a specific PDF page (citation jump). */
export function dispatchLiteratureOpen(detail: { literatureId?: string; page?: number; referenceId?: string; id?: string; query?: string }): void {
  waitForElement(LITERATURE_WORKSPACE_SELECTOR, () => {
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent('eastex:literature-open', { detail }));
    }, 30);
  });
}

/** V0.4: open the AI writing panel with a selected source range / action. */
export function dispatchAiWriting(detail: {
  file?: string;
  start?: number;
  end?: number;
  text?: string;
  objectId?: string;
  paragraphId?: string;
  action?: string;
  mode?: string;
  instruction?: string;
  autoRun?: boolean;
  diagnostic?: { message: string; file?: string; line?: number; raw?: string; severity?: string; category?: string };
  compileAssist?: boolean;
}): void {
  window.setTimeout(() => {
    window.dispatchEvent(new CustomEvent('eastex:ai-writing', { detail }));
  }, 20);
}

/** V0.4: open AI assistant (and optionally send a prompt) from editor/problems/etc. */
export function dispatchAiCopilot(detail: {
  prompt?: string;
  display?: string;
  mode?: 'chat' | 'agent' | 'literature-qa' | 'compile-assist';
  selection?: { file: string; start: number; end: number; text: string; objectId?: string };
  diagnostic?: { message: string; file?: string; line?: number; raw?: string; severity?: string; category?: string };
  literatureIds?: string[];
  picks?: { kind: string; id: string; label?: string; literatureId?: string; page?: number }[];
  scope?: Record<string, unknown>;
  autoSend?: boolean;
}): void {
  window.setTimeout(() => {
    window.dispatchEvent(new CustomEvent('eastex:ai-copilot', { detail }));
  }, 20);
}

/** V0.4: notify editor/map state that an AI plan was applied (promoted or stale). */
export function dispatchAiApplied(detail: {
  projectId: string;
  planId: string;
  response?: unknown;
  plan?: unknown;
}): void {
  window.setTimeout(() => {
    window.dispatchEvent(new CustomEvent('eastex:ai-applied', { detail }));
  }, 0);
}

/** V0.4: ask the AI assistant to run the compile-diagnostic assistant for a diagnostic. */
export function dispatchAiCompileAssist(detail: {
  message: string;
  file?: string;
  line?: number;
  raw?: string;
  severity?: string;
  category?: string;
}): void {
  window.setTimeout(() => {
    window.dispatchEvent(new CustomEvent('eastex:ai-compile-assist', { detail }));
  }, 20);
}
