/**
 * El desplegable de modelos, el mismo en el chat y los bots del escritorio y en el teléfono: la
 * búsqueda vive acá para que los tres encuentren igual.
 */

function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

/**
 * Los modelos que coinciden con lo buscado: cada palabra tiene que estar en el texto del modelo
 * (nombre, proveedor, detalle), sin importar mayúsculas ni tildes. «deep flash» encuentra
 * «deepseek-flash». Sin búsqueda, la lista tal cual (la misma referencia: no se vuelve a dibujar).
 */
export function filterModels<T>(items: readonly T[], query: string, text: (item: T) => string): readonly T[] {
  const words = fold(query.trim()).split(/\s+/).filter(Boolean);
  if (words.length === 0) return items;
  return items.filter((item) => {
    const haystack = fold(text(item));
    return words.every((word) => haystack.includes(word));
  });
}

/** El título de los modelos gratis en todo selector: lo gratis lo paga el dato, y se dice ahí mismo. */
export const FREE_GROUP = "Gratis · pueden entrenar con tus datos";

/** Los gratis primero, sin cambiar el orden dentro de cada mitad. Sin gratis, la misma lista. */
export function freeFirst<T>(items: readonly T[], isFree: (item: T) => boolean): readonly T[] {
  if (!items.some(isFree)) return items;
  return [...items.filter(isFree), ...items.filter((item) => !isFree(item))];
}

/** Bajo qué título va un modelo de la nube: el de los gratis, o su proveedor. */
export function sectionOf(option: { free?: boolean; provider: string | null }): string | null {
  return option.free ? FREE_GROUP : option.provider;
}

/** El título de los usados hace poco, arriba de todo. */
export const RECENT_GROUP = "Recientes";
/** Cuántos se muestran: los que entran a la vista sin deslizar. */
const RECENT_SHOWN = 3;
/** Cuántos se recuerdan: una sola lista para Local y Nube, charla y bots. */
const RECENT_KEPT = 12;

/** La lista de recientes después de usar `id`: primero el último, sin repetir. */
export function pushRecent(recents: readonly string[], id: string): string[] {
  return [id, ...recents.filter((item) => item !== id)].slice(0, RECENT_KEPT);
}

/** Lo guardado, si es una lista de ids; cualquier otra cosa es como no tener recientes. */
export function parseRecents(raw: string | null): string[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, RECENT_KEPT) : [];
  } catch {
    return [];
  }
}

/**
 * Separa los usados hace poco, del último al más viejo, del resto, que queda en su orden. Uno que
 * ya no está en la lista (se quitó la conexión) no aparece. Si la lista entera entra a la vista no
 * se separa nada: un título de más no ayuda a elegir entre tres.
 */
export function splitRecents<T>(
  items: readonly T[],
  id: (item: T) => string,
  recents: readonly string[],
): { recent: readonly T[]; rest: readonly T[] } {
  if (items.length <= RECENT_SHOWN) return { recent: [], rest: items };
  const recent = recents
    .map((wanted) => items.find((item) => id(item) === wanted))
    .filter((item): item is T => item !== undefined)
    .slice(0, RECENT_SHOWN);
  return recent.length === 0 ? { recent, rest: items } : { recent, rest: items.filter((item) => !recent.includes(item)) };
}
