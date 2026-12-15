import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { clamp } from '@/lib/format';
import { SPLIT_DEFAULT_RATIO, SPLIT_MAX_RATIO, SPLIT_MIN_RATIO } from './editorUtils';

const STORAGE_KEY = 'eastex.editor.splitRatio';

function readStoredRatio(): number {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const value = raw ? Number(raw) : NaN;
    if (Number.isFinite(value)) return clamp(Math.round(value), SPLIT_MIN_RATIO, SPLIT_MAX_RATIO);
  } catch {
    /* ignore storage failures */
  }
  return SPLIT_DEFAULT_RATIO;
}

function storeRatio(value: number): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(value));
  } catch {
    /* ignore storage failures */
  }
}

interface SplitViewProps {
  left: ReactNode;
  right: ReactNode;
  className?: string;
}

/**
 * Resizable split view: source editor on the left, demo PDF preview on the
 * right (default ~47/53). Both panes scroll independently. Pointer drag, double
 * click reset and keyboard arrows are supported on the divider.
 */
export function SplitView({ left, right, className }: SplitViewProps) {
  const { t } = useI18n();
  const [ratio, setRatio] = useState<number>(() => (typeof window === 'undefined' ? SPLIT_DEFAULT_RATIO : readStoredRatio()));
  const [dragging, setDragging] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number } | null>(null);

  const updateRatio = useCallback((next: number, persist = true) => {
    const clamped = Math.round(clamp(next, SPLIT_MIN_RATIO, SPLIT_MAX_RATIO) * 10) / 10;
    setRatio(clamped);
    if (persist) storeRatio(clamped);
  }, []);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragRef.current = { pointerId: event.pointerId };
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0) return;
    const next = ((event.clientX - rect.left) / rect.width) * 100;
    updateRatio(next, false);
  };

  const finishDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    setRatio((current) => {
      storeRatio(current);
      return current;
    });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      updateRatio(ratio - 2);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      updateRatio(ratio + 2);
    } else if (event.key === 'Home') {
      event.preventDefault();
      updateRatio(SPLIT_MIN_RATIO);
    } else if (event.key === 'End') {
      event.preventDefault();
      updateRatio(SPLIT_MAX_RATIO);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      updateRatio(SPLIT_DEFAULT_RATIO);
    }
  };

  useEffect(() => {
    return () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, []);

  return (
    <div
      ref={containerRef}
      data-testid="editor-split"
      className={cn('flex h-full min-h-0 min-w-0 flex-1 overflow-hidden', className)}
    >
      <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden" style={{ flexBasis: ratio + '%', flexGrow: 0, flexShrink: 0 }}>
        {left}
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t('editor.split.resize')}
        aria-valuemin={SPLIT_MIN_RATIO}
        aria-valuemax={SPLIT_MAX_RATIO}
        aria-valuenow={Math.round(ratio)}
        tabIndex={0}
        title={t('editor.split.resize')}
        data-dragging={dragging ? 'true' : undefined}
        data-testid="editor-split-divider"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onLostPointerCapture={() => {
          if (!dragRef.current) return;
          dragRef.current = null;
          setDragging(false);
          document.body.style.cursor = '';
          document.body.style.userSelect = '';
        }}
        onDoubleClick={() => updateRatio(SPLIT_DEFAULT_RATIO)}
        onKeyDown={onKeyDown}
        className="resize-handle focus-visible:outline-none"
      />
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{right}</div>
    </div>
  );
}
