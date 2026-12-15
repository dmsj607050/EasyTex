import type { RefCallback } from 'react';

/**
 * The shared Modal primitive renders its dialog through a portal and does not
 * forward data-testid. Attach the test id to the enclosing [role="dialog"]
 * element (via a ref placed on modal body content) so E2E can target the
 * dialog root and scope queries to its footer buttons as well.
 */
const cache = new Map<string, RefCallback<HTMLElement>>();

export function markDialog(testId: string): RefCallback<HTMLElement> {
  const existing = cache.get(testId);
  if (existing) return existing;
  const ref: RefCallback<HTMLElement> = (node) => {
    if (!node) return;
    const dialog = node.closest('[role="dialog"]');
    if (dialog) dialog.setAttribute('data-testid', testId);
  };
  cache.set(testId, ref);
  return ref;
}
