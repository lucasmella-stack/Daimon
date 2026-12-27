import { describe, expect, it } from "vitest";

import { shouldClose } from "./slidePanelSwipe";

describe("shouldClose: soltar el arrastre de una pantalla que entra por la izquierda", () => {
  it("cierra pasado un cuarto del ancho", () => {
    expect(shouldClose(-101, 0, 400)).toBe(true);
    expect(shouldClose(-99, 0, 400)).toBe(false);
  });
  it("cierra con envión aunque el arrastre sea corto", () => {
    expect(shouldClose(-40, -0.8, 400)).toBe(true);
  });
  it("no cierra un roce ni un arrastre hacia la derecha", () => {
    expect(shouldClose(-10, -2, 400)).toBe(false);
    expect(shouldClose(150, 1, 400)).toBe(false);
  });
});
