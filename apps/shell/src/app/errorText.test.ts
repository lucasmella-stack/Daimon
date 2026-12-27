import { describe, expect, it } from "vitest";

import { errorText, inSpanish, messageOf } from "./errorText";

const ENGLISH = [
  "Load failed",
  "Failed to fetch",
  "NetworkError when attempting to fetch resource.",
  "signal timed out",
  "The operation timed out.",
  "The operation was aborted.",
  "signal is aborted without reason",
  "Internal Server Error",
  "Not Found",
  "Unauthorized",
  "Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON",
  "JSON Parse error: Unexpected EOF",
  "The quota has been exceeded.",
  "The request is not allowed by the user agent or the platform in the current context.",
  "Requested device not found",
  "HTTP 500",
  "Request failed: HTTP 502",
];

describe("los errores se dicen en castellano", () => {
  it.each(ENGLISH)("«%s» no llega así a la pantalla", (raw) => {
    const shown = messageOf(new Error(raw));
    expect(shown).not.toContain(raw);
    expect(shown).toMatch(/[áéíóú]|Daimon|probá|Se |No |Eso /i);
  });

  it("el número del error no se pierde", () => {
    expect(messageOf(new Error("HTTP 503"))).toContain("503");
  });

  it("lo que ya venía explicado, o no se conoce, queda igual", () => {
    for (const text of ["No hay carpeta local abierta.", "fatal: connection timeout in 'origin'", "ENOENT: a.txt"]) {
      expect(inSpanish(text)).toBe(text);
    }
  });

  it("sin motivo usa el de quien llama; un texto suelto de Rust se muestra", () => {
    expect(messageOf(undefined, "No se pudo guardar.")).toBe("No se pudo guardar.");
    expect(messageOf(new Error(""), "No se pudo guardar.")).toBe("No se pudo guardar.");
    expect(messageOf("no existe la carpeta")).toBe("no existe la carpeta");
    expect(messageOf({})).toBe("Algo falló. Probá de nuevo.");
    expect(errorText(null)).toBe("el host no respondió");
  });
});
