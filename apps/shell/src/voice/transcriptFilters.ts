/** Limpieza de lo que devuelve Whisper. Puro y sin efectos. */

/**
 * Whisper etiqueta lo que oye pero no entiende como habla: `[MÚSICA]`,
 * `[BLANK_AUDIO]`, `(música de fondo)`. Cuando el micrófono agarra la cola de
 * la voz de Marvin o un ruido cualquiera, esas etiquetas se colaban al chat
 * como si fueran tuyas — el hilo "[MÚSICA] Hola." del historial nació así.
 *
 * El filtro viejo sólo descartaba el texto si era ENTERO una etiqueta, así que
 * `[MÚSICA] Hola.` pasaba limpito. Este saca las etiquetas donde estén y
 * devuelve `null` si no queda nada que valga la pena mandar.
 */
export function cleanTranscript(raw: string | undefined | null): string | null {
  if (!raw) return null;

  const stripped = raw
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\*[^*]*\*/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!stripped) return null;
  // Un residuo de puntuación suelta ("." o "¿?") no es una frase.
  if (!/\p{L}|\p{N}/u.test(stripped)) return null;
  return stripped;
}

/** Silence after Daimon stops talking during which the mic still hears its tail. */
export const SELF_ECHO_TAIL_MS = 900;

/**
 * ¿Lo que transcribió el micrófono es Daimon oyéndose a sí mismo?
 *
 * Con un parlante (Bluetooth, externo) el micrófono capta la voz de Daimon, y
 * la cancelación de eco del sistema no la saca. Sin permiso explícito para
 * interrumpirlo por voz, todo lo que llega mientras habla —y una cola corta
 * después— se descarta: antes se guardaba como mensaje tuyo y se respondía solo.
 */
export function isSelfEcho(now: number, speakingUntil: number, bargeIn: boolean): boolean {
  if (bargeIn) return false;
  return now < speakingUntil;
}

/** Un clip más corto que esto no es una frase (ya estaba en WhisperSTT). */
export const MIN_AUDIO_DURATION_MS = 280;
/**
 * Voz de verdad que tiene que tener un clip para mandarlo a Whisper. Antes alcanzaba
 * un solo instante sobre el umbral (un golpe, un roce) para mandar el clip entero, y
 * con ruido Whisper inventa. Una palabra corta dicha de verdad pasa de 200 ms.
 */
export const MIN_VOICED_MS = 180;

export function worthTranscribing({ durationMs, voicedMs }: { durationMs: number; voicedMs: number }): boolean {
  return durationMs >= MIN_AUDIO_DURATION_MS && voicedMs >= MIN_VOICED_MS;
}

// La detección vive en el core: la usan el escritorio y el dictado del teléfono (13/12).
export { isLikelyHallucination } from '@daimon/core';

/**
 * Qué tan fuerte sonó una frase: el percentil 95 de sus ventanas (8 ms) en dB. El
 * percentil, no el máximo, para que un golpe suelto no la suba.
 */
export function loudnessDb(windowRms: number[]): number {
  if (windowRms.length === 0) return -Infinity;
  const sorted = [...windowRms].sort((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] as number;
  return p95 > 0 ? 20 * Math.log10(p95) : -Infinity;
}

/** Cuánto más bajo que lo más fuerte de la pulsación puede sonar una frase y seguir siendo tuya. */
export const NEAR_VOICE_RANGE_DB = 10;
/** Por debajo de esto no hay nadie hablándole al micrófono. */
export const NEAR_VOICE_MIN_DB = -30;

/**
 * Mantener para hablar (Alt+Z): de lo que oyó el micrófono, sólo lo que le dijeron de
 * cerca. El micrófono de la notebook también agarra la habitación, y eso se mandaba como
 * si fuera tuyo ("toma cualquier cosa"). Medido el 17/10 con el micrófono de Daimon:
 * Lucas hablándole, −17 dB; su amigo de fondo, −32 dB. Se queda lo que está a menos de
 * `NEAR_VOICE_RANGE_DB` de lo más fuerte y por encima de `NEAR_VOICE_MIN_DB`. Dos voces
 * igual de cerca pasan las dos: el volumen solo no las separa. Lo que llega sin medida
 * (otro motor) no se descarta.
 */
export function keepNearestVoice(parts: Array<{ text: string; levelDb?: number }>): string[] {
  const levels = parts.map((part) => part.levelDb).filter((level): level is number => level !== undefined);
  const loudest = levels.length > 0 ? Math.max(...levels) : -Infinity;
  return parts
    .filter(
      (part) =>
        part.levelDb === undefined
        || (part.levelDb >= NEAR_VOICE_MIN_DB && part.levelDb >= loudest - NEAR_VOICE_RANGE_DB),
    )
    .map((part) => part.text);
}

/** Whisper a veces corta temprano: lo que vuelve por debajo de esta parte del anterior no vale. */
const PARTIAL_MIN_KEPT = 0.6;
/** De las primeras palabras ya escritas, cuántas tienen que seguir estando al principio. */
const PARTIAL_MIN_SHARED = 0.5;
const PARTIAL_HEAD_WORDS = 6;

function plainWords(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Si un parcial sigue siendo la misma frase. Con poco contexto Whisper a veces devuelve otra
 * cosa, y escribirla pisaba el principio de lo dictado (1/11/2026). Se compara sin acentos ni
 * puntuación: corregir «codigo» por «código» es lo normal.
 */
export function continuesPartial(previous: string, next: string): boolean {
  if (!previous) return true;
  if (next.length < previous.length * PARTIAL_MIN_KEPT) return false;
  const head = plainWords(previous).slice(0, PARTIAL_HEAD_WORDS);
  const start = new Set(plainWords(next).slice(0, PARTIAL_HEAD_WORDS * 2));
  const shared = head.filter((word) => start.has(word)).length;
  return shared >= head.length * PARTIAL_MIN_SHARED;
}

/** Con menos letras que esto («no», «pará») no se puede saber si fue Daimon o la persona. */
const ECHO_MIN_LETTERS = 10;
/** Cuánto se tiene que parecer. Whisper oye el eco gastado: «No te entendí» volvió como «No te entiendes». */
const ECHO_MIN_LIKENESS = 0.75;

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const swap = previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1);
      row.push(Math.min(swap, previous[j]! + 1, row[j - 1]! + 1));
    }
    previous = row;
  }
  return previous[b.length]!;
}

/**
 * Si lo que «interrumpió» a Daimon es un pedazo de lo que él mismo venía diciendo. Se compara
 * contra cada tramo de largo parecido: el eco trae sólo el comienzo o el medio de la frase.
 */
export function repeatsDaimon(heard: string, spoken: string): boolean {
  const said = plainWords(heard);
  const text = said.join(' ');
  if (text.length < ECHO_MIN_LETTERS) return false;
  const words = plainWords(spoken);
  for (let size = Math.max(1, said.length - 1); size <= said.length + 1; size++) {
    for (let from = 0; from + size <= words.length; from++) {
      const stretch = words.slice(from, from + size).join(' ');
      if (1 - editDistance(text, stretch) / Math.max(text.length, stretch.length) >= ECHO_MIN_LIKENESS) return true;
    }
  }
  return false;
}
