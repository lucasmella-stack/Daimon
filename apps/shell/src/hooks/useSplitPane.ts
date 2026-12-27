import { useCallback, useEffect, useRef, useState } from 'react';

interface SplitPaneOptions {
  storageKey: string;
  defaultSize: number;
  min: number;
  max: number;
  /** 'x' resizes widths (default); 'y' resizes heights. */
  axis?: 'x' | 'y';
  /** Flip when dragging right/down should SHRINK the pane (handle on its leading edge). */
  invert?: boolean;
}

export interface SplitPaneApi {
  /** Current size: px by default, % when a container is passed to startDrag. */
  size: number;
  isDragging: boolean;
  /** Wire to onPointerDown of the handle; pass the container to work in %. */
  startDrag: (e: React.PointerEvent, container?: HTMLElement | null) => void;
}

function readStoredSize(key: string, fallback: number, min: number, max: number): number {
  const raw = localStorage.getItem(key);
  const parsed = raw === null ? NaN : Number(raw);
  if (Number.isNaN(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

/** Drag-to-resize for panes split by a 1px divider; persists the size per key. */
export function useSplitPane({
  storageKey,
  defaultSize,
  min,
  max,
  axis = 'x',
  invert = false,
}: SplitPaneOptions): SplitPaneApi {
  const [size, setSize] = useState(() => readStoredSize(storageKey, defaultSize, min, max));
  const [isDragging, setIsDragging] = useState(false);
  const sizeRef = useRef(size);
  const dragRef = useRef<{ startPos: number; startSize: number; scale: number } | null>(null);

  const startDrag = useCallback(
    (e: React.PointerEvent, container?: HTMLElement | null) => {
      e.preventDefault();
      const rect = container?.getBoundingClientRect();
      const span = axis === 'x' ? rect?.width : rect?.height;
      const base = span ? 100 / span : 1;
      dragRef.current = {
        startPos: axis === 'x' ? e.clientX : e.clientY,
        startSize: sizeRef.current,
        scale: (invert ? -1 : 1) * base,
      };
      setIsDragging(true);
    },
    [axis, invert],
  );

  useEffect(() => {
    if (!isDragging) return;

    const previousUserSelect = document.body.style.userSelect;
    const previousCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize';

    const onMove = (ev: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const pos = axis === 'x' ? ev.clientX : ev.clientY;
      const next = Math.min(max, Math.max(min, drag.startSize + (pos - drag.startPos) * drag.scale));
      sizeRef.current = next;
      setSize(next);
    };
    const onUp = () => {
      dragRef.current = null;
      setIsDragging(false);
      localStorage.setItem(storageKey, String(sizeRef.current));
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    // El sistema puede cancelar el puntero (menú contextual, gesto táctil):
    // sin esto el arrastre quedaba vivo y el cursor trabado en col-resize.
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      document.body.style.userSelect = previousUserSelect;
      document.body.style.cursor = previousCursor;
    };
  }, [axis, isDragging, max, min, storageKey]);

  return { size, isDragging, startDrag };
}
