/**
 * Corte de la respuesta en curso en trozos hablables.
 *
 * De esto depende que la voz arranque antes de que el modelo termine: cada
 * trozo que sale de acá se manda a TTS. Por eso el orden importa —oración
 * entera > cláusula > corte por longitud— y por eso el corte por longitud sólo
 * parte en un espacio: cortar a mitad de palabra le rompe la prosodia al TTS.
 *
 * Sólo el PRIMER trozo se corta temprano, para que la voz arranque enseguida. Del
 * segundo en adelante se espera la oración entera: la voz local (Piper) entona
 * cada trozo como una oración (cierre y pausa), y cortar en cada coma la volvía
 * entrecortada (A/B de oído, 17/10/2026). Mientras suena el trozo anterior hay
 * tiempo de sobra para que llegue el resto de la oración.
 */
const MIN_SENTENCE_CHARS = 12;
const MIN_CLAUSE_CHARS = 20;
const MAX_CLAUSE_CHARS = 72;
const MAX_CLAUSE_SCAN_CHARS = 96;
const MIN_FALLBACK_BREAK_INDEX = 36;
/** Después del primer trozo, una oración sin punto se corta recién a esta altura. */
const MAX_SENTENCE_WAIT_CHARS = 240;
/** Y nunca deja un trozo más corto que esto, para no volver a cortar picado. */
const MIN_LATE_BREAK_INDEX = 160;

function normalizeSegment(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function matchLeadingSegment(slice: string, regex: RegExp): { text: string; advance: number } | null {
  const match = slice.match(regex);
  const leading = match?.[1];
  if (!leading) return null;

  const text = normalizeSegment(leading);
  if (!text) return null;

  return { text, advance: match[0].length };
}

/**
 * Devuelve el próximo trozo hablable del principio de `slice`, y cuántos
 * caracteres consumió del buffer. `force` es el final del turno: ahí se emite
 * lo que quede, aunque no cierre oración.
 */
export function extractStreamingSegment(
  slice: string,
  force: boolean,
  first = true,
): { text: string; advance: number } | null {
  const sentence = matchLeadingSegment(
    slice,
    new RegExp(`^([\\s\\S]{${MIN_SENTENCE_CHARS},}?[.!?\\n…])(?=\\s|$)`),
  );
  if (sentence) return sentence;

  if (!first && !force) return lateBreak(slice);

  const clause = matchLeadingSegment(
    slice,
    new RegExp(`^([\\s\\S]{${MIN_CLAUSE_CHARS},}?[,:;])(?=\\s|$)`),
  );
  if (clause) return clause;

  if (!force) {
    const normalized = normalizeSegment(slice);
    if (normalized.length < MAX_CLAUSE_CHARS) return null;

    const scan = slice.slice(0, Math.min(slice.length, MAX_CLAUSE_SCAN_CHARS));
    for (let i = scan.length - 1; i >= MIN_FALLBACK_BREAK_INDEX; i -= 1) {
      if (!/\s/.test(scan[i] ?? '')) continue;

      const candidate = normalizeSegment(scan.slice(0, i + 1));
      if (candidate.length >= MIN_CLAUSE_CHARS) {
        return { text: candidate, advance: i + 1 };
      }
    }

    return null;
  }

  const tail = normalizeSegment(slice);
  if (!tail) return null;
  return { text: tail, advance: slice.length };
}

/**
 * Pasado el primer trozo: una oración que se hace larguísima sin punto se corta en su
 * última coma (o punto y coma) entre `MIN_LATE_BREAK_INDEX` y `MAX_SENTENCE_WAIT_CHARS`;
 * si no hay, en un espacio. Antes de esa altura se espera el punto.
 */
function lateBreak(slice: string): { text: string; advance: number } | null {
  if (slice.length < MAX_SENTENCE_WAIT_CHARS) return null;
  const scan = slice.slice(0, MAX_SENTENCE_WAIT_CHARS);
  // La coma queda en el trozo; el espacio, no.
  const breaks = [
    { pattern: /[,:;](?=\s)/g, keep: 1 },
    { pattern: /\s/g, keep: 0 },
  ];
  for (const { pattern, keep } of breaks) {
    let cut = -1;
    for (const match of scan.matchAll(pattern)) {
      const end = (match.index ?? 0) + keep;
      if (end >= MIN_LATE_BREAK_INDEX) cut = end;
    }
    if (cut > 0) {
      const text = normalizeSegment(scan.slice(0, cut));
      if (text) return { text, advance: cut };
    }
  }
  return null;
}
