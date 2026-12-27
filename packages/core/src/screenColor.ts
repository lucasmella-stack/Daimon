export const SCREEN_BASE_HUE = 237;

export function normalizeScreenHueRotation(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return ((Math.round(value) % 360) + 360) % 360;
}

export function screenAbsoluteHue(rotation: number): number {
  return (SCREEN_BASE_HUE + normalizeScreenHueRotation(rotation)) % 360;
}

/** El color elegido tal como lo muestra la muestra de Ajustes. */
export const SWATCH_SATURATION = 0.78;
export const SWATCH_LIGHTNESS = 0.58;

/** CSS del color elegido para un tono absoluto (muestras y slider de Ajustes). */
export function swatchColor(absoluteHue: number): string {
  return `hsl(${absoluteHue} ${SWATCH_SATURATION * 100}% ${SWATCH_LIGHTNESS * 100}%)`;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)];
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** sRGB (0–1) a OKLab [L, a, b] (Björn Ottosson, 2020). `palette.ts` lo usa para sus mezclas. */
export function rgbToOklab(rgb: readonly [number, number, number]): [number, number, number] {
  const [r, g, b] = rgb.map(toLinear) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

/**
 * Tono OKLCH (grados) de un color HSL. El sistema se tiñe en OKLCH para
 * conservar la luminosidad de cada superficie: el mismo número de tono en HSL
 * y en OKLCH no es el mismo color, así que se convierte (Björn Ottosson, 2020).
 */
export function oklchHueOfHsl(h: number, s: number, l: number): number {
  const [, A, B] = rgbToOklab(hslToRgb(h, s, l));
  return ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
}

/** El tono con el que se tiñe la app: el color de la interfaz elegido en Ajustes. */
export function systemAccentHue(rotation: number): number {
  return Math.round(oklchHueOfHsl(screenAbsoluteHue(rotation), SWATCH_SATURATION, SWATCH_LIGHTNESS) * 10) / 10;
}

/** Los colores de la interfaz que se ofrecen en Ajustes (rotaciones de `uiHue`), en la PC y en el teléfono. */
export const UI_COLOR_PRESETS = [
  { label: "Azul", rotation: 0 },
  { label: "Violeta", rotation: 48 },
  { label: "Rosa", rotation: 102 },
  { label: "Rojo", rotation: 123 },
  { label: "Ámbar", rotation: 168 },
  { label: "Verde", rotation: 246 },
] as const;
