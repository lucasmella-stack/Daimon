/**
 * La paleta de cada tema del escritorio, para pantallas que no leen CSS (el teléfono). Es la
 * transcripción de los bloques `:root[data-theme="…"]` de `apps/shell/src/index.css` y
 * `minimal-identity.css` (el segundo gana, como en el navegador); `palette.mirror.test.ts` del
 * shell lee esos archivos y falla si uno cambia sin el otro.
 *
 * Los temas Oscuro y Claro se tiñen con el color de la interfaz (`uiHue`): sus superficies son
 * `oklch(L C tono)`. `uiHue === null` es blanco y negro, con los grises originales.
 */

import { rgbToOklab, systemAccentHue } from "./screenColor";

export const PALETTE_THEME_IDS = [
  "light",
  "dark",
  "auro",
  "auro-dark",
  "monokai",
  "monokai-classic",
  "monokai-machine",
  "monokai-octagon",
  "monokai-ristretto",
  "monokai-spectrum",
  "monokai-light",
] as const;

export type PaletteTheme = (typeof PALETTE_THEME_IDS)[number];

export interface ThemeOption {
  id: PaletteTheme;
  label: string;
  /** Presente en las variantes que el selector agrupa bajo un `<optgroup>`. */
  group?: "Monokai Pro";
}

/** Los temas que se eligen en Ajustes, con su nombre, en el orden del selector. */
export const THEME_OPTIONS: readonly ThemeOption[] = [
  { id: "light", label: "Claro" },
  { id: "dark", label: "Oscuro" },
  // El skin de Auro (aurobot.ai), en honor a la empresa: sus colores y su
  // fuente. La mascota es la de siempre, con los ojos de su personaje.
  { id: "auro", label: "Auro" },
  // Su versión oscura: fondo negro, lo elegido en lima y la misma mascota.
  { id: "auro-dark", label: "Auro · Oscuro" },
  { id: "monokai", label: "Monokai Pro", group: "Monokai Pro" },
  { id: "monokai-classic", label: "Monokai Pro · Classic", group: "Monokai Pro" },
  { id: "monokai-machine", label: "Monokai Pro · Machine", group: "Monokai Pro" },
  { id: "monokai-octagon", label: "Monokai Pro · Octagon", group: "Monokai Pro" },
  { id: "monokai-ristretto", label: "Monokai Pro · Ristretto", group: "Monokai Pro" },
  { id: "monokai-spectrum", label: "Monokai Pro · Spectrum", group: "Monokai Pro" },
  { id: "monokai-light", label: "Monokai Pro · Light", group: "Monokai Pro" },
];

/** Un color fijo (`#rrggbb[aa]`) o una superficie teñida: `oklch(l c tono)` con su gris sin tinte. */
type Tinted = { l: number; c: number; plain: string };
type Source = string | Tinted;

interface ThemeSource {
  light: boolean;
  surface: Source;
  raised: Source;
  field: Source;
  composer: Source;
  ink: string;
  inkSoft: string;
  inkMuted: string;
  inkFaint: string;
  edge: string;
  divider: string;
  composerBorder: string;
  /** `tinted`: oklch(l c tono) con tinte y `plain` sin él; un hex, fijo. */
  accent: Tinted | string;
  /** Cuánto se aclara la tecla elegida sobre `raised` (`--keycap-lift`). */
  keycapLift: number;
  /** Auro pinta lo elegido en lima con texto bosque en vez de aclarar la tecla. */
  keycapFill?: { fill: string; ink: string };
}

const DARK_INK = { ink: "#f1f1ed", inkSoft: "#d2d2cc", inkMuted: "#a8a8a2", inkFaint: "#90908a" };

/** Los Monokai: paleta propia sin tinte; sólo el acento sigue al color (y sin color es la tinta suave). */
function monokai(surface: string, raised: string, field: string, ink: string, inkSoft: string, inkMuted: string, inkFaint: string): ThemeSource {
  return {
    light: false,
    surface,
    raised,
    field,
    composer: raised,
    ink,
    inkSoft,
    inkMuted,
    inkFaint,
    edge: `${ink}1a`,
    divider: `${ink}2e`,
    composerBorder: `${ink}24`,
    accent: { l: 0.74, c: 0.14, plain: inkSoft },
    keycapLift: 0.12,
  };
}

const THEMES: Record<PaletteTheme, ThemeSource> = {
  dark: {
    light: false,
    surface: { l: 0.1953, c: 0.018, plain: "#151514" },
    raised: { l: 0.2261, c: 0.02, plain: "#1c1c1b" },
    field: { l: 0.1772, c: 0.016, plain: "#111110" },
    composer: { l: 0.2599, c: 0.022, plain: "#242423" },
    ...DARK_INK,
    edge: "rgba(245,245,240,0.075)",
    divider: "rgba(245,245,240,0.125)",
    composerBorder: "rgba(245,245,240,0.105)",
    accent: { l: 0.74, c: 0.14, plain: DARK_INK.inkSoft },
    keycapLift: 0.12,
  },
  light: {
    light: true,
    surface: { l: 0.8236, c: 0.02, plain: "#c7c5c0" },
    raised: { l: 0.8673, c: 0.018, plain: "#d6d3cc" },
    field: { l: 0.7885, c: 0.022, plain: "#bcbab3" },
    composer: { l: 0.8826, c: 0.016, plain: "#dbd8d1" },
    ink: "#1a191c",
    inkSoft: "#333236",
    inkMuted: "#3d3c38",
    inkFaint: "#4a4844",
    edge: "#0000001f",
    divider: "#00000038",
    composerBorder: "#0000002e",
    accent: { l: 0.55, c: 0.17, plain: "#1a191c" },
    keycapLift: 0.7,
  },
  auro: {
    light: true,
    surface: "#eefae6",
    raised: "#ffffff",
    field: "#1633000f",
    composer: "#ffffff",
    ink: "#163300",
    inkSoft: "#2b4a14",
    inkMuted: "#55654b",
    inkFaint: "#656f5f",
    edge: "#1633001f",
    divider: "#16330033",
    composerBorder: "#16330029",
    accent: "#163300",
    keycapLift: 0.7,
    keycapFill: { fill: "#9fe870", ink: "#163300" },
  },
  "auro-dark": {
    light: false,
    surface: "#0d0d0d",
    raised: "#171717",
    field: "#ffffff0d",
    composer: "#171717",
    ink: "#f2f4ef",
    inkSoft: "#d7dad3",
    inkMuted: "#a1a49d",
    inkFaint: "#929590",
    edge: "#ffffff1a",
    divider: "#ffffff2e",
    composerBorder: "#ffffff24",
    accent: "#9fe870",
    keycapLift: 0.07,
    keycapFill: { fill: "#9fe870", ink: "#163300" },
  },
  monokai: monokai("#2d2a2e", "#403e41", "#221f22", "#fcfcfa", "#e3e1dd", "#bebdbe", "#adacad"),
  "monokai-classic": monokai("#272822", "#3e3d32", "#1d1e19", "#fdfff1", "#e6e6df", "#babbb4", "#a7a9a3"),
  "monokai-machine": monokai("#273136", "#3a4449", "#1d2528", "#f2fffc", "#dfe7e5", "#bdc4c4", "#abb1b2"),
  "monokai-octagon": monokai("#282a3a", "#3a3d4b", "#1e1f2b", "#eaf2f1", "#d5dbda", "#b9bcc0", "#a8aab0"),
  "monokai-ristretto": monokai("#2c2525", "#403838", "#211c1c", "#fff1f3", "#e6dcdd", "#bcb5b6", "#aaa4a5"),
  "monokai-spectrum": monokai("#222222", "#363537", "#191919", "#f7f1ff", "#dedbe3", "#b2b0b4", "#a19fa3"),
  "monokai-light": {
    light: true,
    surface: "#faf4f2",
    raised: "#ffffff",
    field: "#efe7e4",
    composer: "#f3edeb",
    ink: "#29242a",
    inkSoft: "#403c41",
    inkMuted: "#5b585c",
    inkFaint: "#6a666a",
    edge: "#0000001f",
    divider: "#00000038",
    composerBorder: "#0000002e",
    accent: { l: 0.55, c: 0.17, plain: "#403c41" },
    keycapLift: 0.7,
  },
};

/** Los colores que usa una pantalla sin CSS. Todos `#rrggbb`, `#rrggbbaa` o `rgba(...)`. */
export interface Palette {
  light: boolean;
  surface: string;
  raised: string;
  /** La tecla elegida (`.keycap`) y su texto. */
  keycap: string;
  keycapInk: string;
  field: string;
  ink: string;
  inkSoft: string;
  inkMuted: string;
  inkFaint: string;
  /** Entre `inkMuted` e `inkFaint`. */
  inkQuiet: string;
  edge: string;
  divider: string;
  composer: string;
  composerBorder: string;
  /** El bloque sin borde (`.deck-block`): `raised` con 3 % de blanco. */
  block: string;
  accent: string;
  /** El nombre de un repositorio (`--color-repo-title`). */
  repo: string;
  /** La charla del editor de Código: fondo, pedido y texto de lectura (`--ed-*`). */
  chatBg: string;
  bubble: string;
  read: string;
}

export function isPaletteTheme(value: unknown): value is PaletteTheme {
  return typeof value === "string" && (PALETTE_THEME_IDS as readonly string[]).includes(value);
}

/**
 * El tema que se ve: uno elegido, o `auto`, que es Oscuro dentro de la franja nocturna y Claro
 * fuera (`useEditorTheme` del shell). Un valor desconocido cae en Oscuro.
 */
export function resolvePaletteTheme(setting: unknown, hour: number, nightStart: number, nightEnd: number): PaletteTheme {
  if (setting === "auto") {
    const night = nightStart <= nightEnd ? hour >= nightStart && hour < nightEnd : hour >= nightStart || hour < nightEnd;
    return night ? "dark" : "light";
  }
  return isPaletteTheme(setting) ? setting : "dark";
}

/** La paleta de un tema con el color de la interfaz (`uiHue`, la rotación de Ajustes; `null` sin tinte). */
export function themePalette(theme: PaletteTheme, uiHue: number | null): Palette {
  const source = THEMES[theme];
  const hue = uiHue === null ? null : systemAccentHue(uiHue);
  const pick = (value: Source): string => (typeof value === "string" ? value : hue === null ? value.plain : oklchToHex(value.l, value.c, hue));
  const raised = pick(source.raised);
  const field = pick(source.field);
  const accent = typeof source.accent === "string" ? source.accent : pick(source.accent);
  // Sin color, el nombre del repo va en el cian de los ojos: hondo en Claro y Monokai Light, claro en el resto.
  const repo = hue !== null ? accent : theme === "light" || theme === "monokai-light" ? oklchToHex(0.47, 0.1, 215) : oklchToHex(0.8, 0.1, 205);
  // Auro tiene la caja translúcida: se mezcla lo que se ve, la caja sobre el fondo.
  const chatBg = mixOklab(raised, overSurface(field, pick(source.surface)), 0.7);
  return {
    light: source.light,
    surface: pick(source.surface),
    raised,
    keycap: source.keycapFill?.fill ?? mixOklab(raised, "#ffffff", 1 - source.keycapLift),
    keycapInk: source.keycapFill?.ink ?? source.ink,
    field,
    ink: source.ink,
    inkSoft: source.inkSoft,
    inkMuted: source.inkMuted,
    inkFaint: source.inkFaint,
    inkQuiet: mixOklab(source.inkMuted, source.inkFaint, 0.5),
    edge: source.edge,
    divider: source.divider,
    composer: pick(source.composer),
    composerBorder: source.composerBorder,
    block: mixOklab(raised, "#ffffff", 0.97),
    accent,
    repo,
    chatBg,
    bubble: mixOklab(raised, source.ink, 0.9),
    read: mixOklab(source.ink, chatBg, 0.88),
  };
}

// ── Color: sRGB ↔ OKLab (Björn Ottosson, 2020), lo mismo que hace el navegador con oklch y color-mix.

type Rgb = [number, number, number];

const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function hexToRgb(hex: string): Rgb {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? [...h].map((ch) => ch + ch).join("") : h.slice(0, 6);
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255) as Rgb;
}

function rgbToHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, "0")).join("")}`;
}

function oklabToRgb([L, a, b]: Rgb): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map(toGamma) as Rgb;
}

/** Un `#rrggbbaa` apoyado sobre un fondo opaco, como lo pinta la pantalla. */
function overSurface(color: string, surface: string): string {
  const h = color.replace("#", "");
  if (h.length !== 8) return color;
  const alpha = parseInt(h.slice(6), 16) / 255;
  const top = hexToRgb(color);
  const bottom = hexToRgb(surface);
  return rgbToHex([0, 1, 2].map((i) => top[i]! * alpha + bottom[i]! * (1 - alpha)) as Rgb);
}

/** `oklch(l c h)` en `#rrggbb`. */
export function oklchToHex(l: number, c: number, hue: number): string {
  const rad = (hue * Math.PI) / 180;
  return rgbToHex(oklabToRgb([l, c * Math.cos(rad), c * Math.sin(rad)]));
}

/** `color-mix(in oklab, a weight, b)`: `weight` es la parte de `a`. Sólo colores opacos. */
export function mixOklab(a: string, b: string, weight: number): string {
  const x = rgbToOklab(hexToRgb(a)) as Rgb;
  const y = rgbToOklab(hexToRgb(b)) as Rgb;
  return rgbToHex(oklabToRgb([0, 1, 2].map((i) => x[i]! * weight + y[i]! * (1 - weight)) as Rgb));
}

/** El color de los ojos sobre el fondo de la charla: en un tema claro, el pastel se oscurece (`.thinking-eye` del escritorio). */
export function thinkingEyeColor(glow: string, light: boolean): string {
  return light ? mixOklab(glow, "#000000", 0.62) : glow;
}
