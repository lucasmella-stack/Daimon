import type { EyeStyleId } from "./eyes";

/**
 * Los colores de carcasa del monitor. Cada uno es su propia hoja de ángulos, renderizada
 * en Blender (`tools/avatar-render/palette.py`, mismos identificadores): la luz y los
 * brillos salen bien en cada color, y la app sólo elige qué hoja cargar. Los ojos no
 * cambian: el vidrio es siempre negro.
 */
export const SHELL_COLOR_IDS = [
  "crema",
  "blanco",
  "grafito",
  "negro",
  "verde-auro",
  "menta",
  "celeste",
  "azul",
  "lila",
  "rosa",
  "rojo",
  "naranja",
  "amarillo",
] as const;

export type ShellColorId = (typeof SHELL_COLOR_IDS)[number];

export const DEFAULT_SHELL_COLOR: ShellColorId = "crema";

/** Nombre y muestra (el color como se ve en el render, no el que entra a Blender). */
export const SHELL_COLORS: Record<ShellColorId, { label: string; swatch: string }> = {
  crema: { label: "Crema", swatch: "#cdbfa9" },
  blanco: { label: "Blanco", swatch: "#cbc9c6" },
  grafito: { label: "Grafito", swatch: "#5d5e60" },
  negro: { label: "Negro", swatch: "#323132" },
  "verde-auro": { label: "Verde Auro", swatch: "#a6c78f" },
  menta: { label: "Menta", swatch: "#b3c5bc" },
  celeste: { label: "Celeste", swatch: "#afc2cb" },
  azul: { label: "Azul", swatch: "#668dca" },
  lila: { label: "Lila", swatch: "#b6b2ca" },
  rosa: { label: "Rosa", swatch: "#d0b6bb" },
  rojo: { label: "Rojo", swatch: "#d56b5e" },
  naranja: { label: "Naranja", swatch: "#e08b60" },
  amarillo: { label: "Amarillo", swatch: "#d8b677" },
};

export function isShellColorId(value: unknown): value is ShellColorId {
  return typeof value === "string" && (SHELL_COLOR_IDS as readonly string[]).includes(value);
}

/** La hoja de ángulos del color. La crema conserva el nombre de siempre. */
export function shellAtlasSrc(color: ShellColorId): string {
  return color === DEFAULT_SHELL_COLOR ? "/retro/monitor-atlas.webp" : `/retro/monitor-atlas-${color}.webp`;
}

/** El logo de la barra: el monitor de frente con esa carcasa y esos ojos. */
export function shellLogoSrc(color: ShellColorId, eyeStyle: EyeStyleId): string {
  return color === DEFAULT_SHELL_COLOR
    ? `/retro/logo-${eyeStyle}-256.webp`
    : `/retro/logo-${eyeStyle}-${color}-256.webp`;
}
