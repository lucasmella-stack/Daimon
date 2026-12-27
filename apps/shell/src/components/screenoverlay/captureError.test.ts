import { describe, expect, it } from "vitest";

import { SCREEN_NOT_GRANTED, screenCaptureErrorMessage } from "./captureError";

describe("screenCaptureErrorMessage", () => {
  // En el Linux de Lucas (6/10/2026) el diálogo del sistema se abría sin engancharse a la
  // ventana de Daimon y quedaba fuera de la vista: el navegador lo informa igual que un
  // "cancelado". Callarse dejaba a "señalar" sin hacer nada y sin decir por qué.
  it("cuando el sistema no entrega la pantalla dice dónde buscar el diálogo, en vez de callarse", () => {
    const denied = new Error("Permission denied by user");
    denied.name = "NotAllowedError";
    expect(screenCaptureErrorMessage(denied)).toBe(SCREEN_NOT_GRANTED);

    const aborted = new Error("The operation was aborted");
    aborted.name = "AbortError";
    expect(screenCaptureErrorMessage(aborted)).toBe(SCREEN_NOT_GRANTED);
    expect(SCREEN_NOT_GRANTED).toContain("Alt+Tab");
  });

  it("cuenta el mensaje de cualquier otro fallo real", () => {
    expect(screenCaptureErrorMessage(new Error("no display available"))).toBe(
      "no display available",
    );
  });

  // Los comandos del Rust rechazan con el motivo como texto, no como Error. Mandar lo
  // señalado sin ventana principal decía "No se pudo capturar la pantalla", que no era
  // lo que había pasado.
  it("un motivo que llega como texto se cuenta tal cual", () => {
    expect(screenCaptureErrorMessage("La ventana principal de Daimon no está disponible.")).toBe(
      "La ventana principal de Daimon no está disponible.",
    );
  });

  it("sin motivo no inventa uno", () => {
    expect(screenCaptureErrorMessage(undefined)).toBe("No se pudo capturar la pantalla.");
    expect(screenCaptureErrorMessage("   ")).toBe("No se pudo capturar la pantalla.");
    expect(screenCaptureErrorMessage({ code: 3 })).toBe("No se pudo capturar la pantalla.");
  });
});
