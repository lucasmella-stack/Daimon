import { describe, expect, it, vi } from "vitest";

// `monitors.ts` (generado) trae los `require` de los renders, que node no carga: sólo su tabla de ojos.
vi.mock("../bots/monitors", () => ({
  DEFAULT_EYES: "daimon",
  EYE_STYLES: [
    { id: "daimon", label: "Daimon", color: "#a8eef7" },
    { id: "marvin", label: "Marvin", color: "#a6f2c4" },
    { id: "ada", label: "Ada", color: "#ffc2ad" },
  ],
}));

import { eyeAccent, eyeAccentInk, getEyeStyle, setEyeStyle } from "./eyeStyleStore";

// 15/12, Lucas: Enviar y Detener del color de los ojos que elige la persona, también en el teléfono.
describe("Los ojos elegidos", () => {
  it("guarda el estilo que viene de los Ajustes y descarta uno desconocido", () => {
    setEyeStyle("ada");
    expect(getEyeStyle()).toBe("ada");
    setEyeStyle("inventado");
    expect(getEyeStyle()).toBe("daimon");
    setEyeStyle(null);
    expect(getEyeStyle()).toBe("daimon");
  });

  it("en oscuro la tecla va del pastel de los ojos; en claro, oscurecida para leerse sobre blanco", () => {
    expect(eyeAccent("ada", false)).toBe("#ffc2ad");
    expect(eyeAccent("marvin", false)).toBe("#a6f2c4");
    // #ffc2ad × 0,55 = #8c6b5f
    expect(eyeAccent("ada", true)).toBe("#8c6b5f");
    expect(eyeAccentInk(false)).toBe("#141414");
    expect(eyeAccentInk(true)).toBe("#ffffff");
  });
});
