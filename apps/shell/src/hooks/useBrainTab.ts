import { useSyncExternalStore } from "react";

/**
 * Sub-vista activa dentro de Cerebro.
 *
 * Vive fuera de React porque la eligen dos árboles distintos: el sidebar (que
 * la navega y lista los módulos) y el panel (que la renderiza). Un store mínimo
 * con `useSyncExternalStore` evita levantar el estado hasta App y tocar el
 * cableado que ya funciona.
 */
// "models" junta lo que hasta el 28/11 eran "agents" (modelos, proveedores y
// Equipo) y "stack" (voz, transcripción y visión): las dos elegían qué modelo
// hace cada trabajo. Las dos salieron del tipo a propósito — así el
// never-check de BrainViews obliga a actualizar cualquier lugar que todavía
// las mencione.
//
// "new" y "modules" no son pestañas propias: los módulos (spores) se
// mudaron enteros a Módulos — lista, encendido, "Módulo nuevo" y
// detalle — ver MODULOS-BRIEF.md. Se sacan del tipo por la misma razón:
// el never-check de BrainViews obliga a actualizar cualquier caso
// que todavía las mencione.
export type BrainTab = "kernel" | "models" | "memory" | "connectors";

let current: BrainTab = "kernel";
const listeners = new Set<() => void>();

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setBrainTab(tab: BrainTab): void {
  if (tab === current) return;
  current = tab;
  listeners.forEach((fn) => fn());
}

export function useBrainTab(): BrainTab {
  return useSyncExternalStore(subscribe, () => current, () => current);
}

/** Módulo seleccionado en la lista de Módulos (null = ninguno). */
let selected: string | null = null;
const selListeners = new Set<() => void>();

export function setSelectedModule(id: string | null): void {
  if (id === selected) return;
  selected = id;
  selListeners.forEach((fn) => fn());
}

export function useSelectedModule(): string | null {
  return useSyncExternalStore(
    (fn) => {
      selListeners.add(fn);
      return () => selListeners.delete(fn);
    },
    () => selected,
    () => selected,
  );
}
