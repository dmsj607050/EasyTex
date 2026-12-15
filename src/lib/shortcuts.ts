export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/** Normalize a keyboard event into a portable combo such as "Ctrl+Shift+L". */
export function eventToCombo(event: KeyboardEvent | React.KeyboardEvent): string {
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
  if (!['Control', 'Meta', 'Alt', 'Shift'].includes(key)) parts.push(key);
  return parts.join('+');
}

export function matchesShortcut(event: KeyboardEvent | React.KeyboardEvent, combo: string | undefined): boolean {
  if (!combo) return false;
  return eventToCombo(event).toLowerCase() === combo.toLowerCase();
}

export function prettyCombo(combo: string | undefined): string {
  if (!combo) return '—';
  return combo
    .split('+')
    .map((part) => (part === 'Ctrl' && IS_MAC ? '⌘' : part === 'Alt' && IS_MAC ? '⌥' : part === 'Shift' && IS_MAC ? '⇧' : part))
    .join(IS_MAC ? '' : ' + ');
}
