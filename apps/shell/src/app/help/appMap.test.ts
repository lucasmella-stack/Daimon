import { describe, expect, it } from "vitest";

import { APP_MAP } from "./appMap";

// Daimon explica la app con este mapa (`identity.ts`, modo ayuda). Después de la estela (PR #247)
// seguía enseñando el recuadro y que Alt+C lo guarda: lo repetía con total seguridad.
describe("el mapa de la ayuda describe la pantallita de hoy", () => {
  it("señalar es la estela, no un recuadro", () => {
    expect(APP_MAP).toContain("estela");
    expect(APP_MAP).not.toMatch(/recuadro/i);
    expect(APP_MAP).not.toMatch(/mira donde está el mouse/i);
  });

  it("Alt+C ya no guarda a Daimon: lo guarda la cruz", () => {
    expect(APP_MAP).not.toMatch(/o lo guarda/i);
    expect(APP_MAP).toMatch(/la cruz, que lo guarda/);
  });
});
