import { useCallback, useEffect, useRef, useState } from 'react';

import type { PaneId } from '../app/paneStack';
import { resizePair, sanitizeWeights, type PaneWeights } from '../app/paneWeights';

const STORAGE_KEY = 'daimon.editor.pane-weights';

function readWeights(): PaneWeights {
  try {
    return sanitizeWeights(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'));
  } catch (err) {
    // Un valor corrupto no puede tumbar el editor: se vuelve al reparto parejo,
    // pero se avisa — un error tragado en silencio es una señal falsa.
    console.warn('daimon: pesos de ventanas ilegibles, se reparte parejo', err);
    return {};
  }
}

function saveWeights(weights: PaneWeights): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(weights));
  } catch (err) {
    // Sin cuota o con storage bloqueado el reparto sigue andando; sólo no se guarda.
    console.warn('daimon: no se pudo guardar el reparto de ventanas', err);
  }
}

interface Drag {
  upper: PaneId;
  lower: PaneId;
  startY: number;
  startWeights: PaneWeights;
  columnPx: number;
}

/**
 * Cuánto alto le toca a cada ventana apilada del panel derecho, y el arrastre
 * de la línea entre dos de ellas. Se guarda por máquina, como el ancho de la
 * barra.
 */
export function usePaneWeights(open: PaneId[]) {
  const [weights, setWeights] = useState<PaneWeights>(readWeights);
  const [dragging, setDragging] = useState<string | null>(null);
  const drag = useRef<Drag | null>(null);
  const latest = useRef(weights);
  latest.current = weights;
  const openRef = useRef(open);
  openRef.current = open;

  const startDrag = useCallback(
    (e: React.PointerEvent, upper: PaneId, lower: PaneId, column: HTMLElement | null) => {
      e.preventDefault();
      drag.current = {
        upper,
        lower,
        startY: e.clientY,
        startWeights: latest.current,
        columnPx: column?.getBoundingClientRect().height ?? 0,
      };
      setDragging(`${upper}:${lower}`);
    },
    [],
  );

  useEffect(() => {
    if (!dragging) return;
    const previous = document.body.style.cursor;
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';
    const onMove = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      setWeights(resizePair(d.startWeights, openRef.current, d.upper, d.lower, ev.clientY - d.startY, d.columnPx));
    };
    const onUp = () => {
      drag.current = null;
      setDragging(null);
      saveWeights(latest.current);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    // El sistema puede cancelar el puntero (menú contextual, gesto táctil):
    // sin esto el arrastre quedaba vivo y el cursor trabado en row-resize.
    window.addEventListener('pointercancel', onUp);
    return () => {
      document.body.style.cursor = previous;
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [dragging]);

  return { weights, dragging, startDrag };
}
