import { describe, expect, it } from "vitest";

import { limpiarDictado } from "./dictado";

describe("el dictado del teléfono no escribe lo que Whisper inventa", () => {
  it("con silencio Whisper devuelve «¡Suscríbete!»: eso no llega a la caja", () => {
    expect(limpiarDictado("¡Suscríbete!")).toBe("");
    expect(limpiarDictado("  Gracias por ver el video. ")).toBe("");
    expect(limpiarDictado("paz paz paz paz paz")).toBe("");
  });
  it("lo que se dijo de verdad pasa entero", () => {
    expect(limpiarDictado("  agendame una reunión mañana a las diez ")).toBe("agendame una reunión mañana a las diez");
  });
});
