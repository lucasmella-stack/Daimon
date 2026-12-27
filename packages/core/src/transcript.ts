/**
 * Lo que Whisper inventa con silencio o ruido. Vive en el core porque lo filtran el escritorio
 * (`apps/shell/src/voice/transcriptFilters.ts`) y el dictado del teléfono: una sola lista.
 */

/** Las muletillas de subtítulos con las que Whisper rellena el silencio. */
const SUBTITLE_FILLERS = new RegExp(
  [
    "suscr[ií]bete",
    "gracias por ver",
    "subt[ií]tulos (realizados|por|hechos)",
    "amara\\.org",
    "^\\s*(www\\.|https?:\\/\\/)\\S+\\s*$",
    "(nos vemos|hasta) en el (pr[oó]ximo|siguiente) v[ií]deo",
    // El cierre de un video: «Puedes ver el video en la descripción» llegó a un bot el 4/11.
    "(v[ií]deos?|links?|enlaces?) (est(a|á|án) )?en la descripci[oó]n",
    "no olvides (suscribirte|darle? (un )?like|activar)",
    "(dale|deja(nos)?|danos) (un |tu )?like",
    "activ(a|á) la campan(it)?a",
  ].join("|"),
  "i",
);
/** Una palabra repetida tantas veces seguidas ya no es énfasis: es el loop de Whisper. */
const WORD_LOOP = 4;

const normalized = (text: string) =>
  text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

/**
 * ¿Es Whisper inventando? Con ruido o silencio devuelve frases en loop ("Paz, paz,
 * paz…", la misma oración dos y tres veces) o muletillas de subtítulos
 * ("¡Suscríbete!"). Medido el 29/9: su `no_speech_prob` da ~0 en esos casos, así que
 * se reconoce por la forma del texto.
 */
export function isLikelyHallucination(text: string): boolean {
  const words = normalized(text).split(' ').filter(Boolean);
  if (SUBTITLE_FILLERS.test(text) && words.length <= 8) return true;

  // De a una palabra («paz paz paz») o de a grupos («de la de la de la»).
  for (const size of [1, 2, 3]) {
    let run = 1;
    for (let i = size; i + size <= words.length; i += 1) {
      const same = words.slice(i, i + size).join(' ') === words.slice(i - size, i).join(' ');
      if (!same) {
        run = 1;
        continue;
      }
      run += 1;
      if (run >= WORD_LOOP) return true;
      i += size - 1;
    }
  }

  const seen = new Set<string>();
  for (const sentence of text.split(/[.!?¿¡;\n]+/)) {
    const key = normalized(sentence);
    if (key.split(' ').length < 3) continue;
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}
