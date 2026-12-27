import {
  LOCAL_TARGET,
  type PhoneSttFallback,
  type PhoneSttState,
} from "@daimon/core";

/**
 * Quién escucha un dictado del teléfono:
 * - `pc-live`: el Whisper de la PC, con el texto apareciendo mientras se habla;
 * - `pc`: un modelo de API, sólo al terminar (cada parcial sería una llamada paga);
 * - `android`: el reconocedor del teléfono, si la PC no está y se eligió (el audio pasa por Google);
 * - `none`: la PC no está y no hay respaldo.
 */
export type DictationListener = "pc-live" | "pc" | "android" | "none";

/** Cada cuánto se manda lo grabado hasta ahora para ver el texto en vivo. */
export const PARTIAL_EVERY_MS = 1500;

/** `state` es lo que contestó la PC (null: no contestó); `cachedFallback`, lo último que se supo. */
export function listenerFor(
  state: PhoneSttState | null,
  cachedFallback: PhoneSttFallback,
): DictationListener {
  if (!state) return cachedFallback === "android" ? "android" : "none";
  return state.route.target === LOCAL_TARGET ? "pc-live" : "pc";
}

/**
 * Lo más que se manda en vivo: el primer minuto. Cada parcial lleva la grabación entera desde el
 * principio, y el 20/12 un dictado de 33 minutos trabó a Whisper con el mismo audio cada vez más
 * largo. Pasado este tope el texto llega al terminar; el host tiene el mismo tope en bytes.
 */
export const PARTIAL_WINDOW_MS = 60_000;

/** Un dictado olvidado se corta solo: nadie dicta un mensaje de más de cinco minutos. */
export const MAX_DICTATION_MS = 5 * 60_000;

/**
 * Si toca mandar un parcial: uno por vez, cada tanto, sólo en el primer minuto y nunca después
 * de uno que falló (un pedido abandonado lo sigue procesando Whisper igual).
 */
export function partialDue({
  now,
  startedAt,
  lastAt,
  inFlight,
  gaveUp,
}: {
  now: number;
  startedAt: number;
  lastAt: number;
  inFlight: boolean;
  gaveUp: boolean;
}): boolean {
  if (inFlight || gaveUp || now - startedAt > PARTIAL_WINDOW_MS) return false;
  return now - lastAt >= PARTIAL_EVERY_MS;
}

/** Lo que se ve en la caja: lo escrito y detrás lo que se va dictando. */
export function joinDictation(draft: string, spoken: string): string {
  if (!spoken) return draft;
  const base = draft.trimEnd();
  return base ? `${base} ${spoken}` : spoken;
}

/** Android entrega frases cerradas y la que está en curso: ésa se reemplaza con cada resultado. */
export function mergeRecognized(
  finals: readonly string[],
  current: string,
): string {
  return [...finals, current]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(" ");
}
