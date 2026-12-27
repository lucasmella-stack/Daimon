// Total spoken budget per reply. Was 220 (~1-2 sentences), which cut Daimon off
// mid-answer. Raised so a full conversational reply is spoken; still bounded so a
// runaway/very long reply doesn't speak forever.
export const MAX_SPOKEN_CHARS = 1200;
// Per-sentence safety clip. Raised so normal sentences are spoken whole (no "…"),
// only an unusually long run gets trimmed.
export const MAX_SPOKEN_SENTENCE_CHARS = 400;

import { extractStreamingSegment } from "./chat/streamSegments";

const HTML_TAG = /<[a-z!/][^>]*>/i;
const HTML_TAGS = new RegExp(HTML_TAG.source, "gi");

/**
 * Decide, frase por frase de una respuesta que llega en streaming, cuáles se dicen. El código
 * no se lee: la frase que abre un bloque ``` marca el resto como código hasta la que lo cierra,
 * porque las líneas de adentro (CSS, JS) no traen marca propia. Una por respuesta.
 */
export function createSpokenSentenceFilter(): (sentence: string) => boolean {
  let insideCode = false;
  return (sentence) => {
    const fences = sentence.split("```").length - 1;
    const wasInside = insideCode;
    if (fences % 2 === 1) insideCode = !insideCode;
    if (wasInside || fences > 0) return false;
    return !HTML_TAG.test(sentence);
  };
}

/**
 * Una respuesta entera, lista para decir: sin bloques de código ni etiquetas. Como el filtro de
 * arriba, un bloque que no se cerró (la respuesta se cortó) se calla hasta el final.
 */
export function speechText(reply: string): string {
  return reply
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/```[\s\S]*$/, " ")
    .replace(HTML_TAGS, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function clipForSpeech(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars).replace(/[,;:]?\s+\S*$/, '').trim()}...`;
}
/**
 * Una respuesta entera en las oraciones que se dicen de a una, cortada como el chat corta la
 * suya mientras llega (`streamSegments`). La voz local entona cada pedido como una oración: un
 * párrafo de un saque salía como una sola tirada, sin pausas, y sonaba peor que en el chat.
 */
export function spokenSentences(reply: string): string[] {
  const text = clipForSpeech(speechText(reply), MAX_SPOKEN_CHARS);
  const sentences: string[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const segment = extractStreamingSegment(text.slice(cursor), true, cursor === 0);
    if (!segment) break;
    cursor += segment.advance;
    sentences.push(clipForSpeech(segment.text, MAX_SPOKEN_SENTENCE_CHARS));
  }
  return sentences;
}
