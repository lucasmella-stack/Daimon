/**
 * El ícono de «trabajando» de toda la app: el `ai-agents` de Tabler (el de Bots) como
 * un secuenciador. Sus nueve puntos se encienden de a uno subiendo: la columna de la izquierda de
 * abajo hacia arriba (1, 2, 3), después la del medio y al final la de la derecha; una pausa y vuelve
 * a empezar. En reposo quedan a media luz, así el ícono se sigue leyendo. Una sola definición para el
 * escritorio (`WorkingIcon` del shell, en CSS) y el teléfono (`WorkingIcon` de `apps/mobile`).
 */

/** Un punto del dibujo (viewBox 24×24): los tres grandes tienen radio 2, los demás 1. */
export interface WorkingIconStep {
  cx: number;
  cy: number;
  r: number;
}

/**
 * Los nueve puntos en el orden en que se encienden: columna por columna, de izquierda a derecha, y en
 * cada una de abajo hacia arriba (que suba, no que vaya hacia el costado).
 */
export const WORKING_ICON_STEPS: readonly WorkingIconStep[] = [
  { cx: 5, cy: 19, r: 2 },
  { cx: 5, cy: 12, r: 1 },
  { cx: 5, cy: 5, r: 1 },
  { cx: 12, cy: 19, r: 1 },
  { cx: 12, cy: 12, r: 1 },
  { cx: 12, cy: 5, r: 2 },
  { cx: 19, cy: 19, r: 2 },
  { cx: 19, cy: 12, r: 1 },
  { cx: 19, cy: 5, r: 1 },
];

/**
 * Los tiempos: cada punto se enciende `stepMs` después del anterior y la vuelta entera dura
 * `cycleMs` (los nueve más una pausa). Encendido sube a `on` y se apaga a `rest` en `fade` de la vuelta.
 */
export const WORKING_ICON_MOTION = {
  stepMs: 150,
  cycleMs: 1800,
  rest: 0.28,
  on: 1,
  /** Fracción de la vuelta que tarda en encenderse y en volver a media luz. */
  rise: 0.06,
  fade: 0.3,
} as const;

/** Cuándo empieza a encenderse el punto `index` (ms desde el principio de la vuelta). */
export function workingIconDelay(index: number): number {
  return index * WORKING_ICON_MOTION.stepMs;
}
