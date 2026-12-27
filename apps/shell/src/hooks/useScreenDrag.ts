import { useCallback, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { PointerEvent as ReactPointerEvent } from "react";

const DRAG_THRESHOLD_PX = 4;

export interface ScreenDragHandlers {
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onClick: () => void;
}

/**
 * ARRASTRE. La ventana de la pantallita no tenía NINGUNA región de arrastre (ni
 * data-tauri-drag-region ni startDragging), así que la pantallita simplemente no se podía
 * mover. No alcanza con marcarla como drag-region: la pantallita también es el botón que
 * abre el menú, y el drag-region se come el click. Distinguimos por distancia: si el
 * puntero se movió, el SO toma el arrastre; si no, fue un tap y abre el menú.
 *
 * El punto de partida va en un ref y no en un estado: cambia en cada `pointermove`
 * y redibujar la pantallita a esa frecuencia no aporta nada.
 */
export function useScreenDrag({
  disabled,
  onTap,
}: {
  disabled: boolean;
  onTap: () => void;
}): ScreenDragHandlers {
  const dragRef = useRef<{ x: number; y: number; dragged: boolean } | null>(null);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0 || disabled) return; // fijada = no se arrastra.
      dragRef.current = { x: event.clientX, y: event.clientY, dragged: false };
    },
    [disabled],
  );

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    const start = dragRef.current;
    if (!start || start.dragged) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < DRAG_THRESHOLD_PX) return;
    start.dragged = true;
    void getCurrentWindow()
      .startDragging()
      .catch(() => {
        // fuera de Tauri no hay ventana nativa que arrastrar.
      });
  }, []);

  const onClick = useCallback(() => {
    const dragged = dragRef.current?.dragged ?? false;
    dragRef.current = null;
    if (dragged) return; // fue un arrastre: no abrimos el menú.
    onTap();
  }, [onTap]);

  return { onPointerDown, onPointerMove, onClick };
}
