/**
 * El permiso para cambiar archivos en Work, como en Claude:
 *
 * - se pide al mandar el pedido, en el momento. Antes lo pedía el host cuando le tocaba al
 *   programador, y en la nube eso era minutos después, sin aviso (experimento del 16/11);
 * - «Permitir siempre en esta carpeta» vale mientras la app esté abierta y se revoca con
 *   «Volver a preguntar» (#20);
 * - en Ajustes se puede dejar de pedir del todo.
 *
 * Permitido, la corrida sale en modo Auto (`run_mode: "auto"`): el host no vuelve a preguntar.
 * Trabaja igual en una copia aparte de la carpeta: nada llega a los archivos hasta Integrar.
 */
import { useSyncExternalStore } from 'react';

import { loadFromStorage, saveToStorage } from './storage';

export const WORK_ASKS_PERMISSION_KEY = 'daimon.work.asks-permission';

const allowedFolders = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

function changed(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/** ¿Work pide permiso antes de cambiar archivos? Por defecto sí. */
export function readWorkAsksPermission(): boolean {
  return loadFromStorage<unknown>(WORK_ASKS_PERMISSION_KEY, true) !== false;
}

export function saveWorkAsksPermission(asks: boolean): void {
  saveToStorage(WORK_ASKS_PERMISSION_KEY, asks);
  changed();
}

export function allowFolderUntilClose(folder: string): void {
  allowedFolders.add(folder);
  changed();
}

export function revokeFolder(folder: string): void {
  allowedFolders.delete(folder);
  changed();
}

/** ¿Hay que preguntar antes de cambiar archivos en esta carpeta? */
export function needsPermission(folder: string): boolean {
  return readWorkAsksPermission() && !allowedFolders.has(folder);
}

export function isFolderAllowed(folder: string): boolean {
  return allowedFolders.has(folder);
}

/** Para re-dibujar cuando cambia el permiso (otra parte de la app lo revocó o lo dio). */
export function useWorkPermissionVersion(): number {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );
}

/** Sólo para los tests: el permiso por carpeta dura lo que la app abierta. */
export function resetWorkPermissionForTests(): void {
  allowedFolders.clear();
  changed();
}
