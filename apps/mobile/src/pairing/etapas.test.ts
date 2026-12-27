import { describe, expect, it } from "vitest";

import { etapaAlArrancar } from "./etapas";

describe("con qué pantalla arranca el teléfono", () => {
  it("recién emparejado y recargado por el tema, la apertura se ve después de recargar", () => {
    expect(etapaAlArrancar({ emparejado: true, aperturaPendiente: true })).toBe("opening");
  });
  it("ya emparejado de antes, entra directo a la app", () => {
    expect(etapaAlArrancar({ emparejado: true, aperturaPendiente: false })).toBe("paired");
  });
  it("sin emparejar, la pantalla de conectar aunque haya quedado una apertura anotada", () => {
    expect(etapaAlArrancar({ emparejado: false, aperturaPendiente: true })).toBe("unpaired");
  });
});
