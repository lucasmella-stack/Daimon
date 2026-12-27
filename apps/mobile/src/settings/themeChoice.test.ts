import { describe, expect, it } from "vitest";

import { DEFAULT_THEME_CHOICE, parseThemeChoice, sameThemeChoice, themeChoiceOf } from "./themeChoice";

describe("el tema guardado en el teléfono", () => {
  it("lee lo que se guardó", () => {
    expect(parseThemeChoice(JSON.stringify({ theme: "monokai", uiHue: 120 }))).toEqual({ theme: "monokai", uiHue: 120 });
    expect(parseThemeChoice(JSON.stringify({ theme: "light", uiHue: null }))).toEqual({ theme: "light", uiHue: null });
  });

  it("sin archivo, roto o con un tema que no existe, arranca en Oscuro", () => {
    expect(parseThemeChoice(null)).toEqual(DEFAULT_THEME_CHOICE);
    expect(parseThemeChoice("{no es json")).toEqual(DEFAULT_THEME_CHOICE);
    expect(parseThemeChoice(JSON.stringify({ theme: "solarized", uiHue: 3 }))).toEqual(DEFAULT_THEME_CHOICE);
    expect(parseThemeChoice(JSON.stringify({ theme: "auro", uiHue: "rojo" }))).toEqual({ theme: "auro", uiHue: null });
  });
});

describe("el tema de los Ajustes compartidos", () => {
  const settings = { editorTheme: "auto", uiHue: 40, nightStartHour: 20, nightEndHour: 7 };

  it("auto sigue la franja nocturna, con el color de la interfaz", () => {
    expect(themeChoiceOf(settings, 22)).toEqual({ theme: "dark", uiHue: 40 });
    expect(themeChoiceOf(settings, 10)).toEqual({ theme: "light", uiHue: 40 });
  });

  it("un tema elegido no depende de la hora", () => {
    expect(themeChoiceOf({ ...settings, editorTheme: "auro-dark" }, 10)).toEqual({ theme: "auro-dark", uiHue: 40 });
  });

  it("cambia si cambia el tema o el color, no por otra cosa", () => {
    expect(sameThemeChoice({ theme: "dark", uiHue: null }, { theme: "dark", uiHue: null })).toBe(true);
    expect(sameThemeChoice({ theme: "dark", uiHue: null }, { theme: "dark", uiHue: 0 })).toBe(false);
    expect(sameThemeChoice({ theme: "dark", uiHue: 0 }, { theme: "light", uiHue: 0 })).toBe(false);
  });
});
