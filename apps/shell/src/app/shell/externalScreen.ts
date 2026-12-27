/**
 * Decisiones puras sobre la pantallita externa (la ventana Tauri / el overlay
 * nativo de Android). El cableado de eventos vive en
 * `hooks/useExternalScreenActions` y `hooks/useExternalScreenSignals`.
 */

/**
 * Tope de lo señalado en caracteres base64 (~12 MB de JPEG). Una pantalla de
 * 1920 px pesa uno o dos megas: lo que pase esto no es una captura.
 */
export const MAX_FRAME_CHARS = 16_000_000;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const POINTED_CHANNEL = "point";

/**
 * Lo que la persona señaló EN la pantallita llega como `"point|<base64>"` (ver
 * `app/screenCapture.ts`). Devuelve la imagen, o `null` si no es eso.
 *
 * Es el único canal. La captura suelta (`shot`) y el vivo (`live`) de la
 * pantallita se fueron con su tablero el 6/10/2026 y nadie los emitía: un
 * canal que no se conoce ya no se toma por una captura que abre un turno.
 */
export function parsePointedFrame(payload: string): string | null {
  const parts = pointedParts(payload);
  return parts ? parts.image : null;
}

/**
 * El punto señalado (el centro de los trazos de la estela, en el escritorio) que puede venir
 * detrás de la imagen: `"point|<base64>|<x>,<y>"`. Ahí mira y hace clic Daimon cuando se le
 * pide que arregle algo (fases 4–5 del acompañante).
 */
export function parsePointedPointer(payload: string): [number, number] | null {
  return pointedParts(payload)?.pointer ?? null;
}

const POINTER = /^(-?\d+),(-?\d+)$/;

function pointedParts(payload: string): { image: string; pointer: [number, number] | null } | null {
  const separator = payload.indexOf("|");
  if (separator < 0 || payload.slice(0, separator) !== POINTED_CHANNEL) return null;
  const [image, tail, ...extra] = payload.slice(separator + 1).split("|");
  // Va pegado a un `data:image/jpeg;base64,` y viaja con el mensaje: sólo base64.
  if (!image || image.length > MAX_FRAME_CHARS || !BASE64.test(image) || extra.length > 0) return null;
  if (tail === undefined) return { image, pointer: null };
  const point = POINTER.exec(tail);
  // Algo detrás que no es un punto: ya no es lo señalado.
  if (!point) return null;
  return { image, pointer: [Number(point[1]), Number(point[2])] };
}

export interface ExternalScreenActivity {
  screenShareMode: boolean;
  proactiveEnabled: boolean;
  hasActiveNotification: boolean;
  /** La ventana de la app está al frente: ahí los avisos van a la campanita (16/12). */
  appAlFrente?: boolean;
  /** Hay un aviso de la PC: ése sale aunque el modo proactivo esté apagado. */
  hayAvisoPc?: boolean;
}

/**
 * La pantallita del sistema no es un lanzador permanente: sólo sigue
 * disponible fuera de Daimon mientras se comparte pantalla o mientras hay un
 * aviso esperando al usuario con la app atrás o minimizada (con la app al
 * frente, el aviso está en la campanita de arriba).
 */
export function isExternalScreenActive({
  screenShareMode,
  proactiveEnabled,
  hasActiveNotification,
  appAlFrente = false,
  hayAvisoPc = false,
}: ExternalScreenActivity): boolean {
  if (screenShareMode) return true;
  return hasActiveNotification && (proactiveEnabled || hayAvisoPc) && !appAlFrente;
}

/** Redondeada para no inundar el IPC con cada muestra de audio. */
export function screenBubbleAmplitude(amplitude: number): number {
  return Math.round(amplitude * 10) / 10;
}
