/**
 * Lo que dice Daimon mientras piensa, cuando la respuesta tarda. Se sintetizan
 * al elegir la voz y quedan en la caché de audio: suenan al instante, sin
 * esperar al motor de voz, que es justo lo que no se puede esperar acá.
 *
 * Texto llano a propósito: `enqueueSpeak` lo pasa por `textForSpeech` antes de
 * buscarlo en la caché, y tiene que salir igual que como se grabó.
 */
/**
 * Qué clase de espera es (20/12: «es innecesario que diga "a ver, dejame pensarlo" cuando
 * le digo hola; que sea dinámico y parezca natural»). Buscar suena a «ya me fijo», hacer algo a
 * «ahí lo hago», y pensar a «dame un segundo». A un saludo no se le dice nada: alcanza con el ruidito.
 */
export type FillerKind = 'search' | 'do' | 'think';

export const THINKING_FILLERS: Readonly<Record<FillerKind, readonly string[]>> = {
  search: ['Dale, ya me fijo.', 'Ya lo busco.', 'Dame un toque que lo busco.'],
  do: ['Dale, ahí lo hago.', 'Va, dame un segundo.', 'Ya va.'],
  think: ['Mmm, dame un segundo.', 'A ver, dejame ver.', 'Buena pregunta, dejame ver.', 'Esperá que lo pienso.'],
};

/** Todas, para grabarlas de antemano con la voz elegida. */
export const ALL_FILLERS: readonly string[] = Object.values(THINKING_FILLERS).flat();

const SMALL_TALK =
  /^(hola|holis|buenas|buen dia|buenos dias|buenas tardes|buenas noches|gracias|muchas gracias|chau|adios|nos vemos|que tal|como estas|como andas|todo bien|dale|ok|okey|listo|genial|perfecto|si|no)\b/;
const SEARCH =
  /\b(busca|buscame|buscar|buscalo|averigua|averiguame|investiga|googlea|internet|youtube|google|web|noticias|clima|precio|cotizacion)\b/;
const DO =
  /\b(abri|abrime|abre|cerra|manda|mandale|mandame|envia|enviale|crea|creame|escribi|escribile|arma|armame|hace|hacelo|haceme|guarda|anota|anotame|recordame|agenda|agendame|pone|poneme|reproduci|borra|movi|copia)\b/;

/** Qué frase de espera le va a lo que dijiste, o null si no lleva ninguna. */
export function fillerKindFor(said: string): FillerKind | null {
  const text = said
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[¿¡]/g, '')
    .trim();
  const words = text.split(/\s+/).filter(Boolean);
  if (SEARCH.test(text)) return 'search';
  if (DO.test(text)) return 'do';
  // Un saludo, un «gracias» o dos palabras sueltas no son algo que haya que pensar.
  if (SMALL_TALK.test(text) && words.length <= 6) return null;
  if (words.length <= 2 && !said.includes('?')) return null;
  return 'think';
}

/** Cuánto se espera la primera oración antes de decir una frase de espera. */
export const THINKING_FILLER_DELAY_MS = 1500;

/** Una al azar entre las listas, sin repetir la última que se dijo. */
export function pickFiller(ready: readonly string[], last: string | null, random: () => number = Math.random): string | null {
  const options = ready.length > 1 ? ready.filter((phrase) => phrase !== last) : ready;
  if (options.length === 0) return null;
  return options[Math.min(options.length - 1, Math.floor(random() * options.length))] ?? null;
}
