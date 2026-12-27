/** Qué se manda a la voz y qué no. Puro y sin efectos. */

/**
 * Deja el texto listo para que lo lea el TTS.
 *
 * XTTS no ignora lo que no sabe pronunciar: lo intenta. Un emoji al final de
 * una frase le sale como un balbuceo, y los asteriscos y almohadillas del
 * markdown terminan leídos o convertidos en ruido. En pantalla el emoji suma;
 * en la voz, sobra — el tono ya lo dice.
 *
 * Devuelve `null` cuando no queda nada que valga la pena decir (un mensaje que
 * era sólo un emoji, por ejemplo): así el que llama no dispara una síntesis
 * vacía.
 */
export function textForSpeech(raw: string): string | null {
  const spoken = raw
    // Emojis, pictogramas, banderas, símbolos varios y sus modificadores.
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}]/gu, " ")
    .replace(/[\u{1F3FB}-\u{1F3FF}\u{FE0F}\u{20E3}\u{200D}]/gu, " ")
    // Markdown que se lee horrible: énfasis, títulos, viñetas, citas.
    .replace(/[*_`~#]+/g, " ")
    .replace(/^\s*[-–—•]\s+/gm, " ")
    .replace(/^\s*>\s?/gm, " ")
    // Enlaces: se dice el texto, nunca la URL.
    .replace(/\[([^\]]+)\]\((?:[^)]*)\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\s+/g, " ")
    // Sacar el markdown deja huecos ("**Importante**:" -> "Importante :") y el
    // TTS los lee como una pausa rara antes del signo.
    .replace(/\s+([,.;:!?)\]…])/g, "$1")
    .replace(/([¡¿([])\s+/g, "$1")
    .trim();

  if (!spoken) return null;
  // Si sólo quedó puntuación, no hay nada que pronunciar.
  if (!/\p{L}|\p{N}/u.test(spoken)) return null;
  return spoken;
}
