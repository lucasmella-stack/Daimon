import { useEffect, useState } from "react";

import { SETTINGS_STORAGE_KEY } from "../app/identity";
import { systemAccentHue } from "../app/screenColor";
import { applyRootTheme, applyUiTint } from "../app/themes";
import { readInitialSettings } from "./useDaimonSettings";
import { useEditorTheme } from "./useEditorTheme";

/**
 * La pantallita del escritorio es otra ventana: sin esto se quedaba con la paleta por
 * defecto y sus controles no se parecían al resto de la app. Toma tema, fuente y color
 * de los ajustes compartidos, y los sigue cuando cambian en la app.
 */
export function useSharedTheme(): void {
  const [settings, setSettings] = useState(readInitialSettings);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === SETTINGS_STORAGE_KEY) setSettings(readInitialSettings());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const theme = useEditorTheme(settings);
  useEffect(() => {
    const root = document.documentElement;
    applyRootTheme(root, theme, settings.uiFont);
    applyUiTint(root, settings.uiHue === null ? null : systemAccentHue(settings.uiHue));
  }, [theme, settings.uiFont, settings.uiHue]);
}
