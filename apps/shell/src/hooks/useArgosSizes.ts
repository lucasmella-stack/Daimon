import { useCallback, useEffect, useRef, useState } from 'react';

import { resizeArgos, sanitizeArgosSizes, type ArgosHandle, type ArgosLayout, type ArgosSizes } from '../app/argosLayout';

const STORAGE_KEY = 'daimon.argos.sizes';

function read(): ArgosSizes {
  try {
    return sanitizeArgosSizes(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'));
  } catch (err) {
    console.warn('daimon: los tamaños del tablero no se pudieron leer, se reparte parejo', err);
    return {};
  }
}

function save(sizes: ArgosSizes): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sizes));
  } catch (err) {
    console.warn('daimon: no se pudieron guardar los tamaños del tablero', err);
  }
}

/** Los tamaños que se eligieron tirando de los bordes en el modo Argos. Se guardan por máquina. */
export function useArgosSizes() {
  const [sizes, setSizes] = useState(read);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const startDrag = useCallback((event: React.PointerEvent, handle: ArgosHandle, layout: ArgosLayout, width: number) => {
    if (event.button !== 0) return;
    event.preventDefault();
    // El Navegador (iframe o nativo) se quedaría con el puntero al pasarle por encima.
    event.currentTarget.setPointerCapture?.(event.pointerId);
    stop.current?.();
    const from = { x: event.clientX, y: event.clientY };
    const { cursor, userSelect } = document.body.style;
    document.body.style.cursor = handle.axis === 'x' ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';
    const before = read();
    let moved: ArgosSizes | null = null;
    const onMove = (move: PointerEvent) => {
      moved = { ...before, ...resizeArgos(layout, handle, move.clientX - from.x, move.clientY - from.y, width) };
      setSizes(moved);
    };
    const end = () => {
      stop.current = null;
      document.body.style.cursor = cursor;
      document.body.style.userSelect = userSelect;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (moved) save(moved);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    stop.current = end;
  }, []);

  /** Doble clic en un borde: vuelve al tamaño de fábrica. */
  const reset = useCallback((handle: ArgosHandle) => {
    const next = { ...read() };
    delete next[handle.key];
    save(next);
    setSizes(next);
  }, []);

  return { sizes, startDrag, reset };
}
