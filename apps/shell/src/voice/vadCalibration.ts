/** Calibración del detector de voz contra el ruido real de la sala. Puro. */

/** Piso mínimo: por debajo de esto es silencio digital, no una sala callada. */
const MIN_FLOOR = 0.006;
/** Cuánto tiene que superar al ruido para contar como voz. */
const SPEECH_OVER_FLOOR = 2.4;
/** Y cuánto para animarse a cortar a Daimon mientras habla (más exigente). */
const BARGE_IN_OVER_FLOOR = 4.5;
/** Techos: ni el peor ambiente debe dejar el micrófono sordo del todo. */
const MAX_SPEECH_THRESHOLD = 0.3;
const MAX_BARGE_IN_THRESHOLD = 0.45;

export interface VadThresholds {
  /** Por encima de esto hay voz; por debajo, silencio (y la frase se cierra). */
  speech: number;
  /** Por encima de esto se interrumpe a Daimon mientras habla. */
  bargeIn: number;
  /** El piso medido, para diagnóstico. */
  floor: number;
}

/**
 * Umbrales a partir del ruido medido con el micrófono recién abierto.
 *
 * Por qué no un número fijo: el micrófono interno de esta máquina entrega un
 * piso de ruido de RMS ~0,06 en una sala en silencio — cinco veces el umbral
 * fijo que había (0,012). Con eso el detector veía habla PERMANENTE: la frase
 * no se cerraba nunca por silencio y se cortaba por el tope duro de 10s, una
 * tras otra, y Whisper devolvía "[MÚSICA]" al transcribir puro ruido. Un
 * auricular, en cambio, tiene un piso ínfimo y querés que corte fino.
 * Calibrar contra lo que hay resuelve los dos casos sin tocar nada.
 *
 * `floorRms` es el ruido de fondo medido (la mediana de las ventanas del
 * arranque: la mediana ignora un portazo justo en la calibración).
 */
export function calibrateVad(floorRms: number): VadThresholds {
  const floor = Math.max(MIN_FLOOR, Number.isFinite(floorRms) ? floorRms : 0);
  return {
    speech: Math.min(MAX_SPEECH_THRESHOLD, floor * SPEECH_OVER_FLOOR),
    bargeIn: Math.min(MAX_BARGE_IN_THRESHOLD, floor * BARGE_IN_OVER_FLOOR),
    floor,
  };
}

/**
 * El piso de ruido de una tanda de ventanas: el percentil 20, no la mediana.
 *
 * La calibración corre mientras el micrófono arranca, y ahí es normal que ya
 * estés hablando —tocás el botón y decís "hola" enseguida—. Tu voz es MUCHO
 * más fuerte que la sala: con la mediana, medio segundo de habla levantaba el
 * piso y el umbral quedaba tan alto que después no te escuchaba. Un percentil
 * bajo se queda con los tramos callados, que es lo que se quiere medir.
 */
export function noiseFloorOf(samples: number[]): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.2));
  return sorted[index] as number;
}

/**
 * El piso de ruido, medido como el tramo MÁS CALLADO de los últimos segundos.
 *
 * La primera versión de esto subía el piso un 2% por cada muestra mientras
 * hubiera sonido. Parecía suave, pero el worklet entrega 125 muestras por
 * segundo: eso es multiplicar por ONCE cada segundo que hablás. A los dos
 * segundos el umbral llegaba a su techo y el micrófono quedaba sordo hasta
 * apagarlo y prenderlo. El ritmo de una adaptación no puede depender de cada
 * cuánto llegan los datos.
 *
 * Acá el piso sale de los mínimos por tramo (medio segundo cada uno): entre
 * dos palabras siempre hay un respiro, y ese respiro ES el ruido de la sala.
 * Hablar no lo mueve.
 */
export function quietestBucket(buckets: number[]): number {
  if (buckets.length === 0) return 0;
  return Math.min(...buckets);
}
