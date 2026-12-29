/** Un ícono se distingue del fondo desde 3:1 (WCAG 1.4.11); un poco más, porque el fondo de Auro no es blanco puro. */
const ENOUGH = 3.4;

const channel = (value: number) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);

const rgbOf = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

export function contrastWithWhite(hex: string): number {
  const [r, g, b] = rgbOf(hex).map((value) => channel(value / 255));
  return 1.05 / (0.2126 * r! + 0.7152 * g! + 0.0722 * b! + 0.05);
}

/** `#RRGGBB` apenas lo bastante oscuro para verse sobre blanco; el que ya se ve vuelve igual. */
export function colorOnLight(hex: string): string {
  if (contrastWithWhite(hex) >= ENOUGH) return hex;
  const rgb = rgbOf(hex);
  for (let keep = 0.98; keep > 0; keep -= 0.02) {
    const darker = `#${rgb.map((value) => Math.floor(value * keep).toString(16).padStart(2, '0')).join('')}`;
    if (contrastWithWhite(darker) >= ENOUGH) return darker;
  }
  return '#000000';
}
