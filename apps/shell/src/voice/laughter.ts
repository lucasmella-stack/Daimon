/**
 * Dónde se ríe una respuesta. Puro y sin efectos.
 *
 * La voz de Daimon no sabe leer un «jajaja»: le sale «papel, papel» o un
 * balbuceo mecánico. Cuando el texto se ríe, suena una risa grabada con su
 * voz; esto marca dónde.
 */

export type SpeechPart = { kind: 'text'; text: string } | { kind: 'laugh' };

/** Las voces que grabaron la risa: Daimon (Piper) y la voz de la que nació (XTTS). */
export const LAUGH_VOICES: readonly string[] = ['marvin-piper', 'marvin'];

/** Dónde se graba la risa: servida junto con la app, sin pedirle nada al motor de voz. */
export const LAUGH_CLIP_URL = '/voice/risa-daimon.wav';

// Una risa escrita: dos o más sílabas de risa pegadas («jaja», «jejeje», «jajsjs»), o un emoji
// de risa. Una sola sílaba («ja») es una palabra; «Jamás» o «Jejeto» tienen más letras pegadas.
const LAUGH_WORD = String.raw`(?:(?:j[aeiáéí]|h[ae]|j?s)(?:j[aeiáéí]|h[ae]|js?|s)+j?)`;
const LAUGH_EMOJI = String.raw`(?:\u{1F602}|\u{1F923}|\u{1F606}|\u{1F639}|\u{1F605})\u{FE0F}?`;
const LAUGH = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:${LAUGH_WORD}(?![\p{L}\p{N}])|${LAUGH_EMOJI})`,
  'giu',
);
// Lo que puede quedar suelto entre dos risas o al costado de una: signos y espacios.
const ONLY_GLUE = /^[\s¡!¿?.,;:…~-]*$/u;

function isLaughWord(token: string): boolean {
  // `js`, `jsjs`: sólo cuentan con al menos una «j» y una «s» y dos sílabas.
  const lower = token.toLowerCase();
  if (/^[js]+$/.test(lower)) return lower.length >= 4 && lower.includes('j') && lower.includes('s');
  return true;
}

export function splitLaughter(raw: string): SpeechPart[] {
  const parts: SpeechPart[] = [];
  let cursor = 0;
  const pushText = (chunk: string) => {
    const text = chunk.replace(/^[\s!?.,;:…~-]+/u, '').replace(/[\s¡¿,;:~-]+$/u, '').trim();
    if (!text || ONLY_GLUE.test(text)) return;
    parts.push({ kind: 'text', text });
  };
  for (const match of raw.matchAll(LAUGH)) {
    const token = match[0];
    if (!/\p{Extended_Pictographic}/u.test(token) && !isLaughWord(token)) continue;
    const before = raw.slice(cursor, match.index);
    if (!ONLY_GLUE.test(before)) pushText(before);
    if (parts.at(-1)?.kind !== 'laugh') parts.push({ kind: 'laugh' });
    cursor = match.index + token.length;
  }
  pushText(raw.slice(cursor));
  return parts;
}
