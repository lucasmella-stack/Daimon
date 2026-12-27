import { useCallback, useLayoutEffect, useRef } from "react";

/** Hasta esta distancia del fondo se cuenta como «abajo»: un píxel de redondeo no suelta el ancla. */
const NEAR_BOTTOM_PX = 48;

/**
 * Una lista con scroll que abre abajo, en lo último, y lo sigue mientras llega contenido; si la
 * persona sube a leer, se queda donde está hasta que vuelva al fondo.
 *
 * `resetKey` es lo que se está mirando (la sesión): al cambiar, vuelve al fondo aunque se hubiera
 * subido. `contentKey` cambia con cada novedad (las tareas de la corrida).
 */
export function useStickToBottom<T extends HTMLElement>(resetKey: unknown, contentKey: unknown) {
  const ref = useRef<T | null>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    pinned.current = true;
  }, [resetKey]);
  useLayoutEffect(() => {
    const node = ref.current;
    if (node && pinned.current) node.scrollTop = node.scrollHeight;
  }, [resetKey, contentKey]);
  const onScroll = useCallback(() => {
    const node = ref.current;
    if (!node) return;
    pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight <= NEAR_BOTTOM_PX;
  }, []);
  return { ref, onScroll };
}
