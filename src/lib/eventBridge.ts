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
  detail: { tab?: 'library' | 'terms'; id?: string; add?: boolean },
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
