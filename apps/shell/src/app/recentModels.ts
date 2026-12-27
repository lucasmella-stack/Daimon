import { parseRecents, pushRecent } from '@daimon/core';

/** Los modelos usados hace poco en esta compu, el último primero: van arriba en todo desplegable. */
const KEY = 'daimon.recentModels';

export function readRecentModels(): string[] {
  try {
    return parseRecents(localStorage.getItem(KEY));
  } catch {
    // Sin almacenamiento (modo privado) el desplegable queda en su orden de siempre.
    return [];
  }
}

/** Anota los usados, del más viejo al más nuevo. */
export function rememberModels(ids: readonly string[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(ids.reduce<string[]>((list, id) => pushRecent(list, id), readRecentModels())));
  } catch {
    // Lo mismo: elegir un modelo no puede fallar porque no se pudo anotar.
  }
}
