// Lo que decide qué opciones de un Select se dibujan y cuándo: aparte del componente para probarlo solo.
import type { SelectOption } from "./Select";

/** Cuántas opciones entran de a una al abrir; las que siguen aparecen juntas con la última. */
const STAGGERED_OPTIONS = 8;

/**
 * Cuándo aparece cada opción al abrir. Sin tope, en la Visión del acompañante (1219 modelos, abierta en
 * el elegido) las opciones a la vista tardaban segundos y la lista se veía vacía (18/12).
 */
export function optionDelay(index: number): number {
  return 0.07 + Math.min(index, STAGGERED_OPTIONS) * 0.038;
}

/** Desde cuántas opciones aparece el buscador arriba de la lista. */
export const SEARCH_FROM = 10;
/** Cuántas opciones se dibujan de una vez: al llegar abajo se suman otras tantas. Con 1219 se trababa. */
export const PAGE = 50;
/** Cuántas filas quedan arriba de la elegida cuando se abre lejos del principio. */
const ABOVE_SELECTED = 10;

function normalize(text: string): string {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

/** Las posiciones de las opciones que coinciden con lo buscado: cada palabra en la etiqueta, la pista o el valor. */
export function matchingOptions<T extends string>(options: SelectOption<T>[], query: string): number[] {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  const all = options.map((_, index) => index);
  if (!words.length) return all;
  return all.filter((index) => {
    const option = options[index];
    const haystack = normalize(`${option?.label ?? ""} ${option?.hint ?? ""} ${option?.value ?? ""}`);
    return words.every((word) => haystack.includes(word));
  });
}

/** El tramo de la lista que se dibuja al abrir: desde el principio, o alrededor de la elegida si está lejos. */
// El final no se recorta al total: las opciones que llegan con la lista abierta (los modelos de una
// conexión, que se piden al abrir) también se dibujan.
export function rangeAround(position: number): { start: number; end: number } {
  if (position < PAGE) return { start: 0, end: PAGE };
  const start = Math.max(0, position - ABOVE_SELECTED);
  return { start, end: start + PAGE };
}
