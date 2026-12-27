import { useCallback, useEffect } from "react";
import type { Dispatch, SetStateAction } from "react";

import { DEFAULT_FONT_SCALE, stepFontScale } from "../app/fontScale";
import { normalizeScreenHueRotation, SCREEN_BASE_HUE, systemAccentHue } from "../app/screenColor";
import { applyEyeStyleVars, eyeStyleHue } from "../components/avatar/eyes";
import { applyRootTheme, applyUiTint } from "../app/themes";
import type { DaimonSettings } from "../app/settingsTypes";
import { useEditorTheme, type EditorTheme } from "./useEditorTheme";

const FONT_SCALE_KEYS: Record<string, ((current: number) => number) | undefined> = {
  "+": (current) => stepFontScale(current, 1),
  "=": (current) => stepFontScale(current, 1),
  "-": (current) => stepFontScale(current, -1),
  "0": () => DEFAULT_FONT_SCALE,
};

export interface ShellAppearanceApi {
  /** Color de la interfaz (tinte y acentos), independiente de los ojos. */
  uiHue: number | null;
  setUiHue: (value: number | null) => void;
  editorTheme: EditorTheme;
}

/**
 * El color y el tema del shell: un solo tema (y una sola tipografía) para toda
 * la app — claro es el default aireado, oscuro sigue el cronograma nocturno (o
 * la elección manual) de Ajustes. El hue viaja además a la pantallita externa.
 */
export function useShellAppearance(
  settings: DaimonSettings,
  setSettings: Dispatch<SetStateAction<DaimonSettings>>,
): ShellAppearanceApi {
  // El tono de las pantallitas y de la esfera de Android es el del personaje, como
  // rotación sobre el tono base (el protocolo de siempre de la esfera nativa). Antes
  // era `screenHue`, que desde el 28/9 ya no se elige en Ajustes.
  const eyeStyle = settings.eyeStyle;
  const characterHue = eyeStyleHue(eyeStyle);
  const hue = normalizeScreenHueRotation(characterHue - SCREEN_BASE_HUE);

  const uiHue = settings.uiHue;
  const setUiHue = useCallback((value: number | null) => {
    const normalized = value === null ? null : normalizeScreenHueRotation(value);
    setSettings((current) => current.uiHue === normalized ? current : { ...current, uiHue: normalized });
  }, [setSettings]);

  const editorTheme = useEditorTheme(settings);

  useEffect(() => {
    document.documentElement.style.setProperty('--screen-rotation', String(hue));
    document.documentElement.style.setProperty('--screen-hue', String(characterHue));
  }, [hue, characterHue]);

  // Los ojos (pantallitas, halo, anillo de voz) llevan el color del personaje, en
  // cualquier tema: cada uno tiene el suyo.
  useEffect(() => applyEyeStyleVars(document.documentElement, eyeStyle), [eyeStyle]);

  useEffect(() => {
    // Superficies y acentos de la app (index.css) se tiñen con este tono.
    // Blanco y negro: index.css vuelve a los grises originales (data-ui-tint="none").
    applyUiTint(document.documentElement, uiHue === null ? null : systemAccentHue(uiHue));
  }, [uiHue]);

  useEffect(() => {
    applyRootTheme(document.documentElement, editorTheme, settings.uiFont);
  }, [editorTheme, settings.uiFont]);

  useEffect(() => {
    document.documentElement.style.fontSize = `${settings.fontScale}%`;
  }, [settings.fontScale]);

  // Ctrl + / Ctrl - / Ctrl 0, como en cualquier navegador.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const change = FONT_SCALE_KEYS[event.key];
      if (!change) return;
      event.preventDefault();
      setSettings((current) => ({ ...current, fontScale: change(current.fontScale) }));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setSettings]);

  return { uiHue, setUiHue, editorTheme };
}
