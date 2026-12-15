import { useCallback, useRef, useState } from 'react';
import { clamp } from '@/lib/format';
import { cn } from '@/lib/cn';

interface ResizeHandleProps {
  value: number;
  min: number;
  max: number;
  defaultWidth: number;
  direction: 'sidebar' | 'ai';
  onChange: (value: number) => void;
  label: string;
  testId?: string;
}

export function ResizeHandle({
  value,
  min,
  max,
  defaultWidth,
  direction,
  onChange,
  label,
  testId,
}: ResizeHandleProps) {
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startValue: number } | null>(null);

  const finish = useCallback((target?: HTMLElement, pointerId?: number) => {
    dragRef.current = null;
    setDragging(false);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    if (target && pointerId !== undefined && target.hasPointerCapture?.(pointerId)) {
      try {
        target.releasePointerCapture(pointerId);
      } catch {
        /* ignore */
      }
    }
  }, []);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragRef.current = { startX: event.clientX, startValue: value };
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const delta = event.clientX - drag.startX;
    const raw = direction === 'sidebar' ? drag.startValue + delta : drag.startValue - delta;
    onChange(Math.round(clamp(raw, min, max)));
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onChange(Math.round(clamp(direction === 'sidebar' ? value - 12 : value + 12, min, max)));
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onChange(Math.round(clamp(direction === 'sidebar' ? value + 12 : value - 12, min, max)));
    } else if (event.key === 'Home') {
      event.preventDefault();
      onChange(min);
    } else if (event.key === 'End') {
      event.preventDefault();
      onChange(max);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      onChange(defaultWidth);
    }
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title={label + ' · double-click to reset'}
      data-dragging={dragging ? 'true' : undefined}
      data-testid={testId}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => finish(event.currentTarget, event.pointerId)}
      onPointerCancel={(event) => finish(event.currentTarget, event.pointerId)}
      onLostPointerCapture={() => finish()}
      onDoubleClick={() => onChange(defaultWidth)}
      onKeyDown={onKeyDown}
      className={cn('resize-handle', 'focus-visible:outline-none')}
    />
  );
}
