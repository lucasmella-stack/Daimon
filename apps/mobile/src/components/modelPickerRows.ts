import { filterModels, freeFirst, splitRecents, type BotModelCatalog, type BotModelOption, type BotsModel } from "@daimon/core";

/** Lo que se busca del Equipo: su nombre y su título, «Arquitecto → Peón». */
const TEAM_TEXT = "Equipo Arquitecto Peón";

/** Lo que muestra el desplegable de modelos para una ruta y una búsqueda. */
export interface PickerRows {
  /** Los usados hace poco, arriba de todo y sin repetirse en `options`. */
  recent: readonly BotModelOption[];
  /** Los demás modelos de la pestaña, filtrados: van en la lista que desliza. */
  options: readonly BotModelOption[];
  /** El Equipo, fijo debajo de la lista: está en las dos pestañas y se busca como en el escritorio. */
  showTeam: boolean;
}

/**
 * Qué filas van según la pestaña (Local o Nube) y lo escrito en el buscador. `text` es lo que se
 * busca de cada modelo (nombre, proveedor). Sin catálogo no hay modelos, pero el Equipo sigue.
 */
export function pickerRows(
  catalog: BotModelCatalog | null,
  route: BotsModel,
  query: string,
  text: (option: BotModelOption) => string,
  hasTeam: boolean,
  recents: readonly string[] = [],
): PickerRows {
  const routeOptions = route === "local" ? (catalog ? [catalog.local] : []) : (catalog?.cloud ?? []);
  const ordered = freeFirst(filterModels(routeOptions, query, text), (option) => Boolean(option.free));
  const showTeam = hasTeam && filterModels([TEAM_TEXT], query, (name) => name).length > 0;
  const { recent, rest } = splitRecents(ordered, (option) => option.ref, recents);
  return { recent, options: rest, showTeam };
}

/**
 * Qué hace un toque en el selector. Sin catálogo o sin el modelo elegido (la primera carga falló,
 * por ejemplo con la PC todavía colgada del relevo) no se abre un panel vacío, pero tampoco se
 * traba: el toque vuelve a pedir. Si quedara deshabilitado, nunca más se volvería a pedir.
 */
export function pickerTap(hasValue: boolean, catalog: BotModelCatalog | null): "retry" | "open" {
  return hasValue && catalog !== null ? "open" : "retry";
}

/** Lo que un teclado puede llegar a tapar: con él abierto, el desplegable vive en la mitad de arriba. */
const KEYBOARD_SHARE = 0.5;

/**
 * Dónde va el desplegable mientras se busca. La ventana no se achica con el teclado (Android de borde a
 * borde): colgado al lado del micrófono quedaba tapado entero, y el toque a un modelo encontrado caía en el
 * fondo, que lo cerraba. `bottom` es la distancia al borde de abajo; nunca baja de donde estaba.
 */
export function searchBottom(windowHeight: number, panelHeight: number, currentBottom: number, topInset: number): number {
  const aboveKeyboard = Math.round(windowHeight * KEYBOARD_SHARE);
  const highest = windowHeight - topInset - panelHeight;
  return Math.max(currentBottom, Math.min(aboveKeyboard, highest), 0);
}
