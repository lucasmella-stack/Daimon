/**
 * Cuándo terminó de hablar la persona, mirando sólo el nivel del micrófono: la
 * charla por voz de los bots en el teléfono graba hasta que hay un silencio después
 * de haber hablado, sin que haya que tocar nada.
 *
 * El nivel llega en dBFS (0 es el máximo). No se fija un umbral para todos los micrófonos ni para
 * toda la charla: el ruido de fondo es la mediana de lo último que no fue habla, y es habla lo que
 * pasa ese ruido por `SPEECH_ABOVE_FLOOR_DB` sin caer más de `SPEECH_DROP_DB` debajo del pico de
 * la voz (salvo que pase el ruido por mucho, `SPEECH_CLEAR_DB`). Con el teléfono del autor (28/11) la voz quedaba apenas 8 dB arriba de una pieza a -26, y
 * el ruido subía 10 dB de un turno a otro: un piso fijo (lo más bajo que se oyó) no cortaba nunca.
 */

/** Cuánto por encima del ruido de fondo tiene que estar algo para contar como habla. */
export const SPEECH_ABOVE_FLOOR_DB = 6;
/** Cuánto puede caer la voz debajo de su pico y seguir siendo habla (no la cola de ruido). */
export const SPEECH_DROP_DB = 5;
/** Tan por encima del ruido, es habla aunque esté lejos del pico (una voz que baja al final). */
export const SPEECH_CLEAR_DB = 15;
/** Cuánto baja el pico por cada lectura callada: un golpe fuerte no deja todo lo demás por debajo. */
const PEAK_DECAY_DB = 0.2;
/** El piso nunca se toma más bajo que esto: un micrófono mudo daría -160 y todo sería habla. */
export const LOWEST_FLOOR_DB = -65;
/**
 * Lo que da un micrófono sin ninguna muestra desde la lectura anterior (Android: amplitud 0 →
 * -160). No es el ruido de la pieza: no cuenta para el piso ni como habla.
 */
export const NO_SAMPLE_DB = -150;
/** Cuántas lecturas sin habla se miran para el ruido de fondo (a 100 ms, los últimos 3 s). */
const NOISE_WINDOW = 30;
/** Con menos lecturas que esto, el ruido es lo más bajo que se oyó (todavía no hay mediana). */
const NOISE_MIN_READINGS = 5;
/**
 * Silencio, después de haber hablado, que cierra lo dicho. Con 1,3 s cortaba a Lucas en la mitad
 * de una frase (28/11): una pausa para pensar dura más que eso.
 */
export const QUIET_MS = 1500;
/** Sin habla en este tiempo, no hay nadie hablando. */
export const NOTHING_MS = 10_000;
/** Lo más largo que se escucha de una vez. */
export const LONGEST_MS = 60_000;

export interface SpeechWatch {
  startedAt: number;
  /** El ruido de fondo de ahora; `null` hasta la primera lectura. */
  floor: number | null;
  /** Las últimas lecturas que no fueron habla (de donde sale `floor`). */
  noise: number[];
  /** El pico de la voz, que baja de a poco mientras no se habla. */
  peak: number | null;
  heard: boolean;
  quietSince: number | null;
}

/** `listening`: seguir; `done`: terminó de hablar; `nothing`: no habló nadie. */
export type SpeechVerdict = "listening" | "done" | "nothing";

export function startSpeechWatch(now: number): SpeechWatch {
  return { startedAt: now, floor: null, noise: [], peak: null, heard: false, quietSince: null };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function noiseFloor(noise: number[]): number | null {
  if (noise.length === 0) return null;
  const floor = noise.length < NOISE_MIN_READINGS ? Math.min(...noise) : median(noise);
  return Math.max(LOWEST_FLOOR_DB, floor);
}

/** Suma una lectura del micrófono y dice si hay que seguir escuchando. */
export function watchSpeech(
  watch: SpeechWatch,
  level: number | undefined,
  now: number,
): { watch: SpeechWatch; verdict: SpeechVerdict } {
  const elapsed = now - watch.startedAt;
  if (level === undefined || !Number.isFinite(level) || level <= NO_SAMPLE_DB) {
    // Sin lectura (o sin muestras nuevas) no se sabe nada: sólo los plazos.
    if (elapsed >= LONGEST_MS) return { watch, verdict: watch.heard ? "done" : "nothing" };
    return { watch, verdict: !watch.heard && elapsed >= NOTHING_MS ? "nothing" : "listening" };
  }
  const floor = noiseFloor(watch.noise);
  const speaking =
    floor !== null &&
    level >= floor + SPEECH_ABOVE_FLOOR_DB &&
    (level >= floor + SPEECH_CLEAR_DB || watch.peak === null || level >= watch.peak - SPEECH_DROP_DB);
  const noise = speaking ? watch.noise : [...watch.noise, level].slice(-NOISE_WINDOW);
  const peak = speaking ? Math.max(watch.peak ?? level, level) : watch.peak === null ? null : watch.peak - PEAK_DECAY_DB;
  const heard = watch.heard || speaking;
  const quietSince = speaking ? null : (watch.quietSince ?? now);
  const next: SpeechWatch = { ...watch, floor: noiseFloor(noise), noise, peak, heard, quietSince };
  if (heard && quietSince !== null && now - quietSince >= QUIET_MS) return { watch: next, verdict: "done" };
  if (elapsed >= LONGEST_MS) return { watch: next, verdict: heard ? "done" : "nothing" };
  if (!heard && elapsed >= NOTHING_MS) return { watch: next, verdict: "nothing" };
  return { watch: next, verdict: "listening" };
}
