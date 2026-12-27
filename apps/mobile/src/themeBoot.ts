import { themePalette } from "@daimon/core";

import { parseThemeChoice, type ThemeChoice } from "./settings/themeChoice";
import { readThemeText } from "./settings/themeStore";
import { applyPalette } from "./theme";

/**
 * Corre antes que la app (`index.ts`): fija la paleta del tema guardado, porque cada pantalla arma
 * sus estilos con `colors` al cargarse. Si el archivo no se puede leer, queda Oscuro.
 */
function readSaved(): ThemeChoice {
  try {
    return parseThemeChoice(readThemeText());
  } catch (cause) {
    console.warn("Daimon: no se pudo leer el tema guardado:", cause);
    return parseThemeChoice(null);
  }
}

/** El tema con que arrancó esta carga de la app: contra este se compara uno nuevo. */
export const bootThemeChoice = readSaved();
applyPalette(themePalette(bootThemeChoice.theme, bootThemeChoice.uiHue));
