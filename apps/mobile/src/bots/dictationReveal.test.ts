import { describe, expect, it } from "vitest";

import { carryShown, REVEAL_END_MS, REVEAL_MAX_MS, REVEAL_MIN_MS, revealedAt, revealMs } from "./dictationReveal";

describe("el texto del dictado aparece de corrido (22/12)", () => {
  it("una palabra corregida cambia en su lugar: no se vuelve a escribir desde el principio", () => {
    const next = "Hola Daimon, regá el ficus";
    expect(next.slice(0, carryShown("Hola Daimon regar", next))).toBe("Hola Daimon, regá");
  });

  it("una palabra a medio escribir se completa, no se borra", () => {
    const next = "Hola Daimon";
    expect(next.slice(0, carryShown("Hola Dai", next))).toBe("Hola Daimon");
  });

  it("si el texto nuevo es más corto, se ve entero; si no había nada, arranca de cero", () => {
    expect(carryShown("uno dos tres", "uno dos")).toBe(7);
    expect(carryShown("", "uno dos")).toBe(0);
    expect(carryShown("uno", "")).toBe(0);
  });

  it("la tanda se reparte hasta la siguiente, sin saltos ni quedarse corta", () => {
    expect(revealedAt(10, 30, 0, 1000)).toBe(10);
    expect(revealedAt(10, 30, 500, 1000)).toBe(20);
    expect(revealedAt(10, 30, 1000, 1000)).toBe(30);
  });

  it("el ritmo sigue a la PC, con topes, y al terminar apura", () => {
    expect(revealMs(1500, false)).toBe(1500);
    expect(revealMs(50, false)).toBe(REVEAL_MIN_MS);
    expect(revealMs(9000, false)).toBe(REVEAL_MAX_MS);
    expect(revealMs(1500, true)).toBe(REVEAL_END_MS);
  });
});
