/**
 * El giro del monitor sin 3D en vivo: la carcasa está pre-renderizada en N ángulos
 * (`monitorFrames.ts`) y los ojos se pegan al vidrio con una homografía. Todo lo de acá
 * es aritmética pura; el componente sólo la aplica.
 */

import { GAZE_MAX_X, GAZE_MAX_Y } from "./eyes";

export type Point = readonly [number, number];
/** Esquinas del vidrio en orden TL, TR, BR, BL. */
export type Quad = readonly [Point, Point, Point, Point];

export interface FrameSample {
  /** Cuadro de abajo y cuadro de arriba (índices), y cuánto del de arriba se ve (0..1). */
  lower: number;
  upper: number;
  t: number;
}

/** Los dos cuadros vecinos de un ángulo y la mezcla entre ellos. */
export function sampleYaw(yaws: readonly number[], yaw: number): FrameSample {
  const at = (i: number) => yaws[i] ?? 0;
  const last = yaws.length - 1;
  if (yaw <= at(0)) return { lower: 0, upper: 0, t: 0 };
  if (yaw >= at(last)) return { lower: last, upper: last, t: 0 };
  let i = 0;
  while (i < last - 1 && at(i + 1) <= yaw) i++;
  const t = (yaw - at(i)) / (at(i + 1) - at(i));
  return { lower: i, upper: i + 1, t };
}

const lerpPoint = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

export function lerpQuad(a: Quad, b: Quad, t: number): Quad {
  return [lerpPoint(a[0], b[0], t), lerpPoint(a[1], b[1], t), lerpPoint(a[2], b[2], t), lerpPoint(a[3], b[3], t)];
}

/**
 * `matrix3d` de CSS que lleva el rectángulo (0,0)–(w,h) al cuadrilátero `q`
 * (proyección de un cuadrado a un cuadrilátero, Heckbert 1989).
 */
export function quadMatrix3d(w: number, h: number, q: Quad): string {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const dy3 = y0 - y1 + y2 - y3;
  let g = 0;
  let k = 0;
  if (Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) {
    const den = dx1 * dy2 - dx2 * dy1;
    g = (dx3 * dy2 - dx2 * dy3) / den;
    k = (dx1 * dy3 - dx3 * dy1) / den;
  }
  const a = x1 - x0 + g * x1;
  const b = x3 - x0 + k * x3;
  const d = y1 - y0 + g * y1;
  const e = y3 - y0 + k * y3;
  // (u, v) = (x / w, y / h): se divide la columna de x por w y la de y por h.
  const m = [a / w, d / w, 0, g / w, b / h, e / h, 0, k / h, 0, 0, 1, 0, x0, y0, 0, 1];
  // Dígitos significativos y no decimales: los términos de perspectiva son del orden de 1e-6.
  return `matrix3d(${m.map((n) => +n.toPrecision(9)).join(",")})`;
}

/** Aplica la misma proyección a un punto (para tests y para medir). */
export function projectPoint(w: number, h: number, q: Quad, x: number, y: number): Point {
  const nums = quadMatrix3d(w, h, q).slice(9, -1).split(",").map(Number);
  const [m0 = 0, m1 = 0, , m3 = 0, m4 = 0, m5 = 0, , m7 = 0, , , , , m12 = 0, m13 = 0] = nums;
  const W = m3 * x + m7 * y + 1;
  return [(m0 * x + m4 * y + m12) / W, (m1 * x + m5 * y + m13) / W];
}

/** Adónde apunta la cabeza según el cursor: satura suave, sin topes secos. */
export function yawForPointer(dx: number, maxYaw: number, reach = 420): number {
  return maxYaw * Math.tanh(dx / reach);
}

/** Cuánto se corren los ojos dentro del vidrio según el cursor. */
export function gazeForPointer(dx: number, dy: number, reach = 320): { x: number; y: number } {
  return { x: GAZE_MAX_X * Math.tanh(dx / reach), y: GAZE_MAX_Y * Math.tanh(dy / reach) };
}

/** Suavizado exponencial independiente del frame rate. */
export function approach(current: number, target: number, dtMs: number, rate = 8): number {
  return target + (current - target) * Math.exp((-rate * dtMs) / 1000);
}

/** El giro de la cabeza: lo que pide el cursor más lo que pide la expresión, con tope. */
export function headYaw(pointer: number, expression: number, maxYaw: number): number {
  return Math.max(-maxYaw, Math.min(maxYaw, pointer + expression));
}

/** Entrada y salida suaves (0..1 → 0..1). */
export const ease = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
