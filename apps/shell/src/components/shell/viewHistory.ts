import { useCallback, useEffect, useRef, useState } from "react";

/** Atrás y adelante entre vistas, como un navegador (las flechas de la barra de la ventana). */
export interface ViewHistory<T> {
  entries: T[];
  index: number;
}

export function startHistory<T>(view: T): ViewHistory<T> {
  return { entries: [view], index: 0 };
}

/** Una vista nueva corta lo que había adelante; volver a la misma no suma nada. */
export function visit<T>(history: ViewHistory<T>, view: T): ViewHistory<T> {
  if (history.entries[history.index] === view) return history;
  const entries = [...history.entries.slice(0, history.index + 1), view].slice(-50);
  return { entries, index: entries.length - 1 };
}

export function step<T>(history: ViewHistory<T>, delta: -1 | 1): ViewHistory<T> {
  const index = history.index + delta;
  if (index < 0 || index >= history.entries.length) return history;
  return { ...history, index };
}

export function useViewHistory<T>(current: T, go: (view: T) => void) {
  const [history, setHistory] = useState(() => startHistory(current));
  // La vista que pidieron las flechas: cuando llega, no es una visita nueva.
  const travelling = useRef<T | null>(null);

  useEffect(() => {
    if (travelling.current === current) {
      travelling.current = null;
      return;
    }
    setHistory((h) => visit(h, current));
  }, [current]);

  const move = useCallback(
    (delta: -1 | 1) => {
      const next = step(history, delta);
      const target = next.entries[next.index];
      if (next === history || target === undefined) return;
      travelling.current = target;
      setHistory(next);
      go(target);
    },
    [go, history],
  );

  return {
    canBack: history.index > 0,
    canForward: history.index < history.entries.length - 1,
    back: () => move(-1),
    forward: () => move(1),
  };
}
