import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { loadFromStorage, saveToStorage } from "../../app/storage";

export const HELP_POSITION_KEY = "daimon.help.position";

/** Dónde quedó el monitor de la ayuda: su esquina de arriba a la izquierda, en la ventana. */
export interface HelpPosition {
  x: number;
  y: number;
}

/** Lo que tiene que quedar a la vista del monitor al soltarlo cerca de un borde. */
const MARGIN = 8;

function readPosition(): HelpPosition | null {
  const saved = loadFromStorage<unknown>(HELP_POSITION_KEY, null);
  if (!saved || typeof saved !== "object") return null;
  const { x, y } = saved as Partial<HelpPosition>;
  return typeof x === "number" && typeof y === "number" ? { x, y } : null;
}

function clamp(value: number, max: number): number {
  return Math.min(Math.max(value, MARGIN), Math.max(MARGIN, max - MARGIN));
}

/**
 * Arrastrar el monitor de la ayuda a otro lugar si tapa algo. Sin arrastrar, sigue en el
 * rincón elegido; arrastrado, queda donde se soltó, también la próxima vez que se abra.
 */
export function useHelpDrag() {
  const [position, setPosition] = useState<HelpPosition | null>(readPosition);
  const grab = useRef<{ dx: number; dy: number; width: number; height: number } | null>(null);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    // La X cierra: no arrastra.
    if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
    const box = event.currentTarget.getBoundingClientRect();
    grab.current = { dx: event.clientX - box.left, dy: event.clientY - box.top, width: box.width, height: box.height };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  }, []);

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const held = grab.current;
    if (!held) return;
    setPosition({
      x: clamp(event.clientX - held.dx, window.innerWidth - held.width),
      y: clamp(event.clientY - held.dy, window.innerHeight - held.height),
    });
  }, []);

  const onPointerUp = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (!grab.current) return;
    grab.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    setPosition((current) => {
      if (current) saveToStorage(HELP_POSITION_KEY, current);
      return current;
    });
  }, []);

  return { position, handlers: { onPointerDown, onPointerMove, onPointerUp } };
}
