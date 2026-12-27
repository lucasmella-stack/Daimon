/**
 * El tamaño de la letra, en porcentaje sobre la raíz. Los tamaños y márgenes de la
 * interfaz van en `rem`, así que crecen juntos y nada se pisa.
 */
export const FONT_SCALES = [90, 100, 110, 125, 150, 175, 200] as const;
export const DEFAULT_FONT_SCALE = 100;

export function normalizeFontScale(value: unknown): number {
  return FONT_SCALES.includes(value as (typeof FONT_SCALES)[number]) ? (value as number) : DEFAULT_FONT_SCALE;
}

/** Lo escrito a mano cae en el tamaño de la lista más cercano: 130 → 125. */
export function nearestFontScale(value: number): number {
  return FONT_SCALES.reduce((best, scale) => (Math.abs(scale - value) < Math.abs(best - value) ? scale : best), FONT_SCALES[0]);
}

export function stepFontScale(current: number, direction: 1 | -1): number {
  const index = FONT_SCALES.indexOf(normalizeFontScale(current) as (typeof FONT_SCALES)[number]);
  return FONT_SCALES[Math.min(FONT_SCALES.length - 1, Math.max(0, index + direction))]!;
}
