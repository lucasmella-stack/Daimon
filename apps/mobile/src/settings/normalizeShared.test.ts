import { describe, expect, it } from "vitest";
import { SHARED_DEFAULTS } from "@daimon/core";

import { normalizeShared } from "./normalizeShared";

const IDS = { eyes: ["daimon", "marvin"], shells: ["crema", "grafito"] };

describe("los Ajustes que llegan del host, en el teléfono", () => {
  it("toma lo que sirve", () => {
    const value = normalizeShared({ daimonName: "Bardon", eyeStyle: "marvin", proactiveInterval: 900, nightStartHour: 22, uiHue: 268 }, IDS);
    expect(value).toMatchObject({ daimonName: "Bardon", eyeStyle: "marvin", proactiveInterval: 900, nightStartHour: 22, uiHue: 268 });
  });

  it("lo que no sirve vuelve al de fábrica; las manos sólo con un sí explícito", () => {
    const value = normalizeShared({ eyeStyle: "no-existe", shellColor: 3, proactiveInterval: 60, nightStartHour: 25, companionHands: "true", companionReply: "gritando", daimonName: "  " }, IDS);
    expect(value.eyeStyle).toBe(SHARED_DEFAULTS.eyeStyle);
    expect(value.shellColor).toBe(SHARED_DEFAULTS.shellColor);
    expect(value.proactiveInterval).toBe(SHARED_DEFAULTS.proactiveInterval);
    expect(value.nightStartHour).toBe(SHARED_DEFAULTS.nightStartHour);
    expect(value.companionHands).toBe(false);
    expect(value.companionReply).toBe(SHARED_DEFAULTS.companionReply);
    expect(value.daimonName).toBe(SHARED_DEFAULTS.daimonName);
  });

  it("el tema: uno de la lista o auto; otro vuelve a auto", () => {
    expect(normalizeShared({ editorTheme: "monokai-octagon" }, IDS).editorTheme).toBe("monokai-octagon");
    expect(normalizeShared({ editorTheme: "auto" }, IDS).editorTheme).toBe("auto");
    expect(normalizeShared({ editorTheme: "solarized" }, IDS).editorTheme).toBe("auto");
    expect(normalizeShared({}, IDS).editorTheme).toBe("auto");
  });

  it("la ficha llega validada: un candado sólo se abre con un false explícito", () => {
    const value = normalizeShared({ profile: { entries: { work: { text: "músico", locked: "no" } } } }, IDS);
    expect(value.profile.entries.work).toEqual({ text: "músico", locked: true });
    expect(value.profile.entries.help).toEqual({ text: "", locked: false });
  });
});
