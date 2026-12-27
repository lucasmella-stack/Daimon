/** El texto del globo de diálogo: en páginas y con el ritmo del tipeo. Puro. */

/** Una oración que termina adentro de la página, si no queda demasiado corta. */
const SENTENCE_END = /[.!?…](?=\s)/g;
/** Una página no se corta en una oración si eso la deja con menos de esto. */
const MIN_SENTENCE_FILL = 0.4;

/**
 * Parte el texto en páginas de `maxChars` como mucho, como los diálogos de
 * Zelda o Pokémon: cada párrafo arranca página nueva, se corta al final de una
 * oración si cae adentro de la página, si no entre palabras, y sólo parte una
 * palabra si ella sola no entra (una URL).
 */
export function splitPages(text: string, maxChars: number): string[] {
  const pages: string[] = [];
  for (const paragraph of text.split(/\n\s*\n/)) {
    let rest = paragraph.replace(/\s+/g, " ").trim();
    while (rest.length > maxChars) {
      const window = rest.slice(0, maxChars + 1);
      let cut = -1;
      for (const match of window.matchAll(SENTENCE_END)) {
        const end = match.index + 1;
        if (end <= maxChars && end >= maxChars * MIN_SENTENCE_FILL) cut = end;
      }
      if (cut < 0) {
        const space = window.lastIndexOf(" ");
        cut = space > 0 ? space : maxChars;
      }
      pages.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) pages.push(rest);
  }
  return pages;
}

/**
 * Cuánto esperar después de mostrar este carácter (ms): las pausas hacen que se lea como habla.
 * Con 28 ms por letra y 260 por punto, el globo escribiendo era la mitad de la espera (18/12).
 */
export function charDelay(char: string): number {
  if (/[.!?…]/.test(char)) return 140;
  if (/[,;:]/.test(char)) return 60;
  if (char === "\n") return 100;
  return 12;
}

/**
 * Cuánto se estiran los ojos con esta letra (0 a 1), para que parezca que habla
 * mientras escribe: las vocales abren más, las consonantes menos, y en espacios
 * y signos se cierran — así las pausas de la frase se ven en la cara.
 */
export function charAmplitude(char: string): number {
  const plain = char.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (/[aeiou]/.test(plain)) return 0.85;
  if (/\p{L}|\p{N}/u.test(plain)) return 0.45;
  return 0;
}

/** Cuántos caracteres entran en una página del globo (unas cuatro líneas). */
export const PAGE_CHARS = 150;
/** Lo que lleva leer un carácter, con margen: unas 20 letras por segundo. */
const READ_MS_PER_CHAR = 50;

/**
 * Cuánto se queda una página completa antes de pasar sola: lo que lleva leerla, y nunca menos que
 * `minMs`. Con 3 s fijos, una página de 150 letras se iba antes de terminar de leerla (18/12).
 */
export function pagePauseMs(page: string, minMs: number): number {
  return Math.max(minMs, page.length * READ_MS_PER_CHAR);
}

/** Cuánto tarda el globo en escribir y dejar leer toda la respuesta, página por página. */
export function showMs(text: string, minPauseMs: number, maxChars: number = PAGE_CHARS): number {
  let total = 0;
  for (const page of splitPages(text, maxChars)) {
    for (const char of page) total += charDelay(char);
    total += pagePauseMs(page, minPauseMs);
  }
  return total;
}
