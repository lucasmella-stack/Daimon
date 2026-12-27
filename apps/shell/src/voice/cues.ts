/**
 * Ruiditos de Daimon que no son palabras: suenan grabados, sin pasar por el motor de voz.
 */

/**
 * «Te oí, estoy procesando»: un clic corto de computadora apenas le hablás. Los eligió Lucas
 * (20/12) porque los sintetizados sonaban chillones; son tres y van rotando, porque el mismo
 * sonido cada vez cansa. Origen: Pixabay, «computer processing sound effects – short click
 * select» 01–03 de samuelfjohanns, recortados y nivelados a −17 dB de pico.
 */
export const PROCESSING_CUE_URLS: readonly string[] = [1, 2, 3].map((n) => `/voice/procesando-${n}.wav`);

/** Uno al azar que no sea el anterior. */
export function pickProcessingCue(last: string | null, random: () => number = Math.random): string {
  const options = PROCESSING_CUE_URLS.filter((url) => url !== last);
  return options[Math.floor(random() * options.length)] ?? PROCESSING_CUE_URLS[0]!;
}
