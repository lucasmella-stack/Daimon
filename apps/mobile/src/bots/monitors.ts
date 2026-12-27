// GENERADO por `scripts/gen-monitors.mjs`: no editar a mano.
//
// La cara de cada bot: qué ojos y carcasas hay, y el monitor de frente de cada
// par. Todo sale del shell (`apps/shell/src/components/avatar` y sus renders en
// `public/retro`); acá sólo se lo nombra, no se copia. Metro necesita cada
// `require` escrito entero, por eso la tabla.

export interface EyeStyle {
  id: string;
  label: string;
  /** El color de sus ojos, para mostrarlo al elegir. */
  color: string;
}

export interface ShellColor {
  id: string;
  label: string;
  /** El color como se ve en el render, para la muestra. */
  swatch: string;
}

export const EYE_STYLES: readonly EyeStyle[] = [
  { id: "daimon", label: "Daimon", color: "#a8eef7" },
  { id: "marvin", label: "Marvin", color: "#a6f2c4" },
  { id: "ada", label: "Ada", color: "#ffc2ad" },
];

export const SHELL_COLORS: readonly ShellColor[] = [
  { id: "crema", label: "Crema", swatch: "#cdbfa9" },
  { id: "blanco", label: "Blanco", swatch: "#cbc9c6" },
  { id: "grafito", label: "Grafito", swatch: "#5d5e60" },
  { id: "negro", label: "Negro", swatch: "#323132" },
  { id: "verde-auro", label: "Verde Auro", swatch: "#a6c78f" },
  { id: "menta", label: "Menta", swatch: "#b3c5bc" },
  { id: "celeste", label: "Celeste", swatch: "#afc2cb" },
  { id: "azul", label: "Azul", swatch: "#668dca" },
  { id: "lila", label: "Lila", swatch: "#b6b2ca" },
  { id: "rosa", label: "Rosa", swatch: "#d0b6bb" },
  { id: "rojo", label: "Rojo", swatch: "#d56b5e" },
  { id: "naranja", label: "Naranja", swatch: "#e08b60" },
  { id: "amarillo", label: "Amarillo", swatch: "#d8b677" },
];

export const MONITORS: Record<string, Record<string, number>> = {
  daimon: {
    "crema": require("../../../shell/public/retro/logo-daimon-256.webp"),
    "blanco": require("../../../shell/public/retro/logo-daimon-blanco-256.webp"),
    "grafito": require("../../../shell/public/retro/logo-daimon-grafito-256.webp"),
    "negro": require("../../../shell/public/retro/logo-daimon-negro-256.webp"),
    "verde-auro": require("../../../shell/public/retro/logo-daimon-verde-auro-256.webp"),
    "menta": require("../../../shell/public/retro/logo-daimon-menta-256.webp"),
    "celeste": require("../../../shell/public/retro/logo-daimon-celeste-256.webp"),
    "azul": require("../../../shell/public/retro/logo-daimon-azul-256.webp"),
    "lila": require("../../../shell/public/retro/logo-daimon-lila-256.webp"),
    "rosa": require("../../../shell/public/retro/logo-daimon-rosa-256.webp"),
    "rojo": require("../../../shell/public/retro/logo-daimon-rojo-256.webp"),
    "naranja": require("../../../shell/public/retro/logo-daimon-naranja-256.webp"),
    "amarillo": require("../../../shell/public/retro/logo-daimon-amarillo-256.webp"),
  },
  marvin: {
    "crema": require("../../../shell/public/retro/logo-marvin-256.webp"),
    "blanco": require("../../../shell/public/retro/logo-marvin-blanco-256.webp"),
    "grafito": require("../../../shell/public/retro/logo-marvin-grafito-256.webp"),
    "negro": require("../../../shell/public/retro/logo-marvin-negro-256.webp"),
    "verde-auro": require("../../../shell/public/retro/logo-marvin-verde-auro-256.webp"),
    "menta": require("../../../shell/public/retro/logo-marvin-menta-256.webp"),
    "celeste": require("../../../shell/public/retro/logo-marvin-celeste-256.webp"),
    "azul": require("../../../shell/public/retro/logo-marvin-azul-256.webp"),
    "lila": require("../../../shell/public/retro/logo-marvin-lila-256.webp"),
    "rosa": require("../../../shell/public/retro/logo-marvin-rosa-256.webp"),
    "rojo": require("../../../shell/public/retro/logo-marvin-rojo-256.webp"),
    "naranja": require("../../../shell/public/retro/logo-marvin-naranja-256.webp"),
    "amarillo": require("../../../shell/public/retro/logo-marvin-amarillo-256.webp"),
  },
  ada: {
    "crema": require("../../../shell/public/retro/logo-ada-256.webp"),
    "blanco": require("../../../shell/public/retro/logo-ada-blanco-256.webp"),
    "grafito": require("../../../shell/public/retro/logo-ada-grafito-256.webp"),
    "negro": require("../../../shell/public/retro/logo-ada-negro-256.webp"),
    "verde-auro": require("../../../shell/public/retro/logo-ada-verde-auro-256.webp"),
    "menta": require("../../../shell/public/retro/logo-ada-menta-256.webp"),
    "celeste": require("../../../shell/public/retro/logo-ada-celeste-256.webp"),
    "azul": require("../../../shell/public/retro/logo-ada-azul-256.webp"),
    "lila": require("../../../shell/public/retro/logo-ada-lila-256.webp"),
    "rosa": require("../../../shell/public/retro/logo-ada-rosa-256.webp"),
    "rojo": require("../../../shell/public/retro/logo-ada-rojo-256.webp"),
    "naranja": require("../../../shell/public/retro/logo-ada-naranja-256.webp"),
    "amarillo": require("../../../shell/public/retro/logo-ada-amarillo-256.webp"),
  },
};

export const DEFAULT_EYES = "daimon";
export const DEFAULT_SHELL = "crema";

/** La imagen de un monitor; un par que esta app no conoce cae al de siempre. */
export function monitorSource(eyeStyle: string, shellColor: string): number {
  const eyes = MONITORS[eyeStyle] ?? MONITORS[DEFAULT_EYES]!;
  return eyes[shellColor] ?? eyes[DEFAULT_SHELL]!;
}
