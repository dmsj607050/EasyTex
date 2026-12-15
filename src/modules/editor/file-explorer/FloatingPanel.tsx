import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';

/* ============================================================
 * Floating panel (row action menu / import popover).
 * Portaled to document.body with fixed positioning so menus are
 * never clipped by the sidebar scroll container. Closes on Esc,
 * outside pointer-down, sidebar scroll and window resize.
 * ============================================================ */

export interface FloatingPanelProps {
  open: boolean;
  anchor: HTMLElement | null;
  onClose: () => void;
  children: ReactNode;
  testId?: string;
  className?: string;
  role?: 'menu' | 'dialog' | 'listbox';
  ariaLabel?: string;
  align?: 'left' | 'right';
}

const VIEWPORT_MARGIN = 6;
const ANCHOR_GAP = 4;

export function FloatingPanel({
  open,
  anchor,
  onClose,
  children,
  testId,
  className,
  role = 'menu',
  ariaLabel,
  align = 'right',
}: FloatingPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const connected = Boolean(open && anchor && anchor.isConnected);

  useLayoutEffect(() => {
    if (!connected || !anchor) {
      setPos(null);
      return;
    }
    const panel = panelRef.current;
    if (!panel) return;
    const rect = anchor.getBoundingClientRect();
    const panelWidth = panel.offsetWidth;
    const panelHeight = panel.offsetHeight;
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    let left = align === 'right' ? rect.right - panelWidth : rect.left;
    left = Math.min(Math.max(VIEWPORT_MARGIN, left), Math.max(VIEWPORT_MARGIN, viewportWidth - panelWidth - VIEWPORT_MARGIN));
    let top = rect.bottom + ANCHOR_GAP;
    if (top + panelHeight > viewportHeight - VIEWPORT_MARGIN) {
      const above = rect.top - panelHeight - ANCHOR_GAP;
      top = above >= VIEWPORT_MARGIN ? above : Math.max(VIEWPORT_MARGIN, viewportHeight - panelHeight - VIEWPORT_MARGIN);
    }
    setPos({ top: Math.round(top), left: Math.round(left) });
  }, [connected, anchor, align]);

  useEffect(() => {
    if (!connected || !anchor) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      // Let the anchor's own click handler toggle the panel instead of closing + reopening.
      if (anchor.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        try {
          anchor.focus({ preventScroll: true });
        } catch {
          /* ignore focus errors */
        }
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
        const panel = panelRef.current;
        if (!panel) return;
        const items = Array.from(
          panel.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled]), button:not([disabled]):not([role="menuitem"])'),
        ).filter((el) => el.offsetParent !== null);
        if (items.length === 0) return;
        event.preventDefault();
        const index = items.indexOf(document.activeElement as HTMLElement);
        let next = index;
        if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % items.length;
        else if (event.key === 'ArrowUp') next = index <= 0 ? items.length - 1 : index - 1;
        else if (event.key === 'Home') next = 0;
        else next = items.length - 1;
        items[next]?.focus({ preventScroll: true });
      }
    };
    const onScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && panelRef.current?.contains(target)) return;
      onClose();
    };
    const onResize = () => onClose();
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [connected, anchor, onClose]);

  // Move keyboard focus into the panel once it is positioned.
  useEffect(() => {
    if (!connected || !pos) return;
    const timer = window.setTimeout(() => {
      const panel = panelRef.current;
      if (!panel) return;
      if (panel.contains(document.activeElement)) return;
      const first = panel.querySelector<HTMLElement>('[role="menuitem"]:not([disabled]), button:not([disabled])');
      first?.focus({ preventScroll: true });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [connected, pos]);

  const closeOnBackdrop = useCallback(() => {
    onClose();
  }, [onClose]);

  if (!connected || !anchor) return null;

  return createPortal(
    <div
      ref={panelRef}
      role={role}
      aria-label={ariaLabel}
      data-testid={testId}
      style={{ top: pos?.top ?? 0, left: pos?.left ?? 0 }}
      className={cn('fe-floating', pos ? 'is-positioned' : '', className)}
      onMouseDown={(event) => event.stopPropagation()}
    >
      {children}
    </div>,
    document.body,
  );
}
