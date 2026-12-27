import { describe, expect, it } from "vitest";

import { direccionDeMismem } from "./tema";

describe("misMEM en el teléfono sigue el tema de la app", () => {
  it("con un tema claro pide misMEM claro, y con uno oscuro, oscuro", () => {
    expect(direccionDeMismem("http://pc:8195", "/viewer/?pase=abc", true)).toBe("http://pc:8195/viewer/?pase=abc&theme=light");
    expect(direccionDeMismem("http://pc:8195", "/viewer/?pase=abc", false)).toBe("http://pc:8195/viewer/?pase=abc&theme=dark");
  });
});
