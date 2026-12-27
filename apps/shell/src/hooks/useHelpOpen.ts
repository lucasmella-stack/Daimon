import { useSyncExternalStore } from "react";

/**
 * Si la ayuda de Daimon está abierta. La abre la entrada "Ayuda" del Cerebro y
 * la dibuja App: son dos árboles distintos, así que vive fuera de React (mismo
 * patrón que `useBrainTab`).
 */
let open = false;
const listeners = new Set<() => void>();

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setHelpOpen(next: boolean): void {
  if (next === open) return;
  open = next;
  listeners.forEach((fn) => fn());
}

export function useHelpOpen(): boolean {
  return useSyncExternalStore(subscribe, () => open, () => open);
}
