import { useSyncExternalStore } from 'react';

/**
 * Modo Argos: el Editor como un puesto de monitoreo. Las sesiones en curso, de
 * cualquier proyecto, son pestañas arriba y cada una lleva su color. Se prende desde el «…» de una
 * sesión y se recuerda por máquina; salir conserva las pestañas.
 */
export const ARGOS_KEY = 'daimon.argos';
const EVENT = 'daimon:argos';

/** Medios, para leerse como línea sobre los temas claros y los oscuros. */
export const ARGOS_COLORS = ['#2fbf8f', '#8f86ff', '#ff7d52', '#e5a823', '#4aa8ff', '#ff6fae'] as const;
export const ARGOS_COLOR_NAMES = ['Verde', 'Violeta', 'Naranja', 'Amarillo', 'Azul', 'Rosa'] as const;

export interface ArgosTab {
  id: string;
  /** Índice en `ARGOS_COLORS`: se elige al agregarla y sólo lo cambia la persona. */
  color: number;
}

export interface ArgosState {
  on: boolean;
  tabs: ArgosTab[];
}

const OFF: ArgosState = { on: false, tabs: [] };

function parse(raw: string | null): ArgosState {
  if (!raw) return OFF;
  try {
    const saved = JSON.parse(raw) as { on?: unknown; tabs?: unknown } | null;
    const tabs: ArgosTab[] = [];
    for (const item of Array.isArray(saved?.tabs) ? (saved.tabs as (Partial<ArgosTab> | null)[]) : []) {
      if (typeof item?.id !== 'string' || typeof item.color !== 'number') continue;
      if (!ARGOS_COLORS[item.color] || tabs.some((tab) => tab.id === item.id)) continue;
      tabs.push({ id: item.id, color: item.color });
    }
    return { on: saved?.on === true, tabs };
  } catch (err) {
    console.warn('daimon: el modo Argos guardado no se pudo leer', err);
    return OFF;
  }
}

// `useSyncExternalStore` pide la misma referencia mientras no cambie nada.
let cached: { raw: string | null; state: ArgosState } = { raw: null, state: OFF };

export function readArgos(): ArgosState {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(ARGOS_KEY);
  } catch {
    // Sin storage (privado, bloqueado) queda la vista de siempre.
  }
  if (raw !== cached.raw) cached = { raw, state: parse(raw) };
  return cached.state;
}

function write(next: ArgosState): void {
  try {
    localStorage.setItem(ARGOS_KEY, JSON.stringify(next));
  } catch (err) {
    console.warn('daimon: no se pudo guardar el modo Argos', err);
  }
  window.dispatchEvent(new Event(EVENT));
}

/** El color menos usado; a igual uso, el primero. */
function freeColor(tabs: readonly ArgosTab[]): number {
  const uses = ARGOS_COLORS.map((_, color) => tabs.filter((tab) => tab.color === color).length);
  return uses.indexOf(Math.min(...uses));
}

function placed(tabs: readonly ArgosTab[], id: string, index?: number): ArgosTab[] {
  const from = tabs.findIndex((tab) => tab.id === id);
  if (from >= 0 && index === undefined) return [...tabs];
  const tab = tabs[from] ?? { id, color: freeColor(tabs) };
  const rest = tabs.filter((item) => item.id !== id);
  // `index` se midió con la pestaña todavía en su lugar: al sacarla, lo de su derecha se corre uno.
  const at = index === undefined ? rest.length : from >= 0 && from < index ? index - 1 : index;
  return [...rest.slice(0, at), tab, ...rest.slice(at)];
}

/** Prende el modo con esa sesión entre las pestañas. */
export function enterArgos(id: string): void {
  write({ on: true, tabs: placed(readArgos().tabs, id) });
}

export function leaveArgos(): void {
  write({ ...readArgos(), on: false });
}

/** La opción de los menús: entra con esa sesión y la abre; si ya es una de las pestañas, sale. */
export function toggleArgos(id: string, open: (id: string) => void): void {
  if (isArgosTab(readArgos(), id)) {
    leaveArgos();
    return;
  }
  enterArgos(id);
  open(id);
}

export function isArgosTab(state: ArgosState, id: string): boolean {
  return state.on && state.tabs.some((tab) => tab.id === id);
}

/** El color de la sesión en el tablero; un borrador, que todavía no tiene pestaña, va en gris. */
export function argosColorOf(state: ArgosState, id: string | null): string {
  const tab = state.tabs.find((item) => item.id === id);
  return tab ? ARGOS_COLORS[tab.color]! : 'var(--color-ink-faint)';
}

/** Agrega una pestaña o la mueve antes de la que está en `index`; sin él, al final si no estaba. */
export function placeTab(id: string, index?: number): void {
  const state = readArgos();
  write({ ...state, tabs: placed(state.tabs, id, index) });
}

export function colorTab(id: string, color: number): void {
  const state = readArgos();
  write({ ...state, tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, color } : tab)) });
}

export function closeTab(id: string): void {
  const state = readArgos();
  write({ ...state, tabs: state.tabs.filter((tab) => tab.id !== id) });
}

/** Olvida las sesiones borradas. Con la lista vacía (cargando, o el host caído) no toca nada. */
export function pruneTabs(existing: readonly string[]): void {
  const state = readArgos();
  if (existing.length === 0 || state.tabs.every((tab) => existing.includes(tab.id))) return;
  write({ ...state, tabs: state.tabs.filter((tab) => existing.includes(tab.id)) });
}

/** La que queda al frente al cerrar `id`: la de su izquierda o, si era la primera, la siguiente. */
export function neighborOf(ids: readonly string[], id: string): string | null {
  const at = ids.indexOf(id);
  return ids[at - 1] ?? ids[at + 1] ?? null;
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

export function useArgos(): ArgosState {
  return useSyncExternalStore(subscribe, readArgos, () => OFF);
}
