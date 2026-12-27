/**
 * Cómo aparece el texto de un dictado en vivo. Whisper
 * manda de a tandas, cada uno o dos segundos y con palabras corregidas; acá se reparte cada tanda
 * hasta que llega la siguiente, y lo corregido se cambia en su lugar en vez de volver a escribirse.
 */

/** Entre qué tiempos se reparte una tanda, según lo que tardó en llegar la anterior. */
export const REVEAL_MIN_MS = 600;
export const REVEAL_MAX_MS = 2500;
/** Al terminar de hablar no se espera a nadie: lo que falta aparece enseguida. */
export const REVEAL_END_MS = 300;

/** El tiempo para mostrar una tanda: lo que tardó en llegar, dentro de lo razonable. */
export function revealMs(gapMs: number, ending: boolean): number {
  if (ending) return REVEAL_END_MS;
  return Math.min(REVEAL_MAX_MS, Math.max(REVEAL_MIN_MS, gapMs));
}

/**
 * Cuántas letras de `next` ya se dan por vistas si se veía `shown`: las mismas palabras que había,
 * aunque Whisper haya cambiado alguna. Así una corrección no borra el renglón.
 */
export function carryShown(shown: string, next: string): number {
  const words = shown.match(/\S+/g)?.length ?? 0;
  if (words === 0) return 0;
  const ends = [...next.matchAll(/\S+/g)].map((word) => word.index + word[0].length);
  return ends[Math.min(words, ends.length) - 1] ?? 0;
}

/** Las letras a la vista pasado `elapsed` de una tanda que arrancó con `from` ya vistas. */
export function revealedAt(from: number, total: number, elapsed: number, duration: number): number {
  if (elapsed >= duration) return total;
  return Math.min(total, from + Math.floor(((total - from) * Math.max(0, elapsed)) / duration));
}
