import { describe, expect, it } from "vitest";

import { browserAgentAnswer } from "./browserAgentResult";

describe("lo que dice el navegador al terminar", () => {
  it("muestra la respuesta del host", () => {
    expect(browserAgentAnswer({ answer: "El dólar blue está a 1215.", steps: [] })).toBe("El dólar blue está a 1215.");
  });

  it("avisa si se pidió la nube y contestó el local", () => {
    expect(
      browserAgentAnswer({ answer: "Está a 1215.", model_note: "La nube no estaba disponible: usé el modelo local." }),
    ).toBe("Está a 1215.\nLa nube no estaba disponible: usé el modelo local.");
  });

  it("sin respuesta ya no dice «Listo.»", () => {
    expect(browserAgentAnswer({ steps: [{}] })).toBe("No encontré una respuesta.");
  });

  it("con un host viejo, toma la respuesta del último paso", () => {
    expect(browserAgentAnswer({ steps: [{ answer: "Canberra" }, {}] })).toBe("Canberra");
  });

  it("si el pedido falló, lo dice", () => {
    expect(browserAgentAnswer(null)).toBe("No pude completar la tarea.");
  });
});
