import { isPaletteTheme, resolvePaletteTheme, type PaletteTheme, type SharedSettings } from "@daimon/core";

/** El tema que pinta el teléfono: el que se ve en el escritorio y su color de la interfaz. */
export interface ThemeChoice {
  theme: PaletteTheme;
  uiHue: number | null;
}

/** Sin nada guardado: Oscuro, blanco y negro, como venía el teléfono. */
export const DEFAULT_THEME_CHOICE: Readonly<ThemeChoice> = Object.freeze({ theme: "dark", uiHue: null });

/** Lo guardado en el teléfono; si no se entiende, el de fábrica. */
export function parseThemeChoice(text: string | null): ThemeChoice {
  if (!text) return DEFAULT_THEME_CHOICE;
  try {
    const raw = JSON.parse(text) as Partial<ThemeChoice>;
    const uiHue = typeof raw.uiHue === "number" && Number.isFinite(raw.uiHue) ? raw.uiHue : null;
    return isPaletteTheme(raw.theme) ? { theme: raw.theme, uiHue } : DEFAULT_THEME_CHOICE;
  } catch {
    return DEFAULT_THEME_CHOICE;
  }
}

/** El tema de los Ajustes compartidos a esta hora (`auto` sigue la franja nocturna). */
export function themeChoiceOf(settings: Pick<SharedSettings, "editorTheme" | "uiHue" | "nightStartHour" | "nightEndHour">, hour: number): ThemeChoice {
  return { theme: resolvePaletteTheme(settings.editorTheme, hour, settings.nightStartHour, settings.nightEndHour), uiHue: settings.uiHue };
}

export function sameThemeChoice(a: ThemeChoice, b: ThemeChoice): boolean {
  return a.theme === b.theme && a.uiHue === b.uiHue;
}
