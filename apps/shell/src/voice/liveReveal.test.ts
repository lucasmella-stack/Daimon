import { describe, expect, it } from "vitest";

import { replaceTail, revealStep } from "./liveReveal";

describe("revealStep", () => {
  it("escribe de a poco y termina en el texto completo", () => {
    const target = "Hola, esto se va escribiendo";
    let shown = "";
    const pasos: string[] = [];
    while (shown !== target) {
      shown = revealStep(shown, target);
      pasos.push(shown);
    }
    expect(pasos.length).toBeGreaterThan(5);
    expect(pasos.every((paso) => target.startsWith(paso))).toBe(true);
  });

  it("una corrección de Whisper se cambia en el lugar, sin borrar para volver a escribir", () => {
    const next = revealStep("Mira revisa", "Mirá, revisa el código");
    expect(next.startsWith("Mirá, revisa")).toBe(true);
  });

  it("si el texto se acorta, recorta", () => {
    expect(revealStep("hola mundo largo", "hola")).toBe("hola");
  });

  it("con el texto ya completo no cambia", () => {
    expect(revealStep("listo", "listo")).toBe("listo");
  });
});

describe("replaceTail", () => {
  it("agrega detrás de lo que ya estaba escrito", () => {
    expect(replaceTail("Texto mío", "", "dictado")).toBe("Texto mío dictado");
  });

  it("reemplaza sólo lo dictado", () => {
    expect(replaceTail("Texto mío dict", "dict", "dictado nuevo")).toBe("Texto mío dictado nuevo");
  });

  it("borrar lo dictado deja lo escrito", () => {
    expect(replaceTail("Texto mío dict", "dict", "")).toBe("Texto mío");
  });

  it("si la persona tocó el texto, devuelve null y no lo pisa", () => {
    expect(replaceTail("otra cosa", "dict", "dictado")).toBeNull();
  });
});
