import { useEffect } from "react";
import { AppState } from "react-native";
import { reloadAppAsync } from "expo";
import type { SharedSettings } from "@daimon/core";

import { settingsClient } from "../bots/client";
import { bootThemeChoice } from "../themeBoot";
import { normalizeShared } from "./normalizeShared";
import { parseThemeChoice, sameThemeChoice, themeChoiceOf } from "./themeChoice";
import { readThemeText, writeThemeText } from "./themeStore";
import { SHARED_IDS } from "./sharedIds";
import { setEyeStyle } from "./eyeStyleStore";

/**
 * Si el tema de los Ajustes compartidos no es con el que arrancó la app, lo guarda y la vuelve a
 * cargar: los estilos se arman una vez, al cargar (ver `themeBoot.ts`). Sólo recarga si lo guardado
 * se lee de vuelta igual; si no, la recarga arrancaría con el viejo y se repetiría sin fin.
 */
let reloading = false;

export function applySharedTheme(settings: SharedSettings, hour = new Date().getHours()): boolean {
  const next = themeChoiceOf(settings, hour);
  // Dos lecturas seguidas (abrir y volver a la app) no recargan dos veces.
  if (reloading || sameThemeChoice(next, bootThemeChoice)) return false;
  try {
    writeThemeText(JSON.stringify(next));
    if (!sameThemeChoice(parseThemeChoice(readThemeText()), next)) throw new Error("lo guardado no se lee igual");
  } catch (cause) {
    console.warn("Daimon: no se pudo guardar el tema:", cause);
    return false;
  }
  reloading = true;
  void reloadAppAsync("El tema cambió en los Ajustes");
  return true;
}

/** Al abrir la app y al volver a ella, el tema del escritorio (o la franja nocturna, con `auto`). */
export function useThemeSync(): void {
  useEffect(() => {
    const check = () =>
      settingsClient
        .fetch()
        .then((document) => {
          const settings = normalizeShared(document.settings, SHARED_IDS);
          setEyeStyle(settings.eyeStyle);
          applySharedTheme(settings);
        })
        .catch((cause: unknown) => console.warn("Daimon: no se pudo leer el tema de la PC:", cause));
    void check();
    const subscription = AppState.addEventListener("change", (state) => state === "active" && void check());
    return () => subscription.remove();
  }, []);
}
