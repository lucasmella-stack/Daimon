export function appendTranscribedText(current: string, text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return current;
  if (!current.trim()) return clean;
  return `${current.replace(/\s+$/g, "")} ${clean}`;
}

/** En cuántos pasos se alcanza el texto: rápido, para no quedar detrás de la voz. */
const REVEAL_STEPS = 12;

/**
 * El próximo tramo visible del dictado. Whisper corrige lo que ya dijo: eso se cambia en el
 * lugar, porque borrar para volver a escribir se vería como un tropiezo. Lo nuevo entra de a
 * poco, y el paso crece con lo que falta.
 */
export function revealStep(shown: string, target: string): string {
  const visible = Math.min(shown.length, target.length);
  const step = Math.ceil((target.length - visible) / REVEAL_STEPS);
  return target.slice(0, visible + step);
}

/**
 * Cambia la cola dictada de `current` por `next`. Devuelve `null` si `current` ya no termina en
 * esa cola: la persona tocó el texto o lo mandó, y no hay que pisarlo.
 */
export function replaceTail(current: string, tail: string, next: string): string | null {
  if (!current.endsWith(tail)) return null;
  const base = current.slice(0, current.length - tail.length).trimEnd();
  return next ? appendTranscribedText(base, next) : base;
}
