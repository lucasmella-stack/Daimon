import { describe, expect, it, vi } from "vitest";
import { askHelp, helpQuestion, helpSystemPrompt } from "@daimon/core";

describe("la Ayuda (escritorio y teléfono)", () => {
  it("la pregunta nombra lo señalado, dónde está y lo de alrededor", () => {
    const question = helpQuestion({ label: "Kernel", kind: "sección del menú", region: "Cerebro", text: "" }, "la charla con Daimon");
    expect(question).toBe('En la app Daimon, la persona señaló un sección del menú llamado "Kernel", en la sección la charla con Daimon, en la parte "Cerebro". Explicale para qué sirve y cómo se usa.');
  });

  it("la consigna lleva el mapa de la app que se está usando", () => {
    expect(helpSystemPrompt("- Arriba, el menú.")).toMatch(/Así está armada la app:\n- Arriba, el menú\.$/);
  });

  it("el teléfono pregunta por la ruta angosta, no por la cruda del chat", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ answer: "  Abre el panel. " }));
    await expect(askHelp({ baseUrl: "http://pc:8190", headers: () => ({ Authorization: "Bearer t" }), fetch }, "consigna", "pregunta")).resolves.toBe("Abre el panel.");
    expect(fetch.mock.calls[0]![0]).toBe("http://pc:8190/v1/phone/help");
    expect(JSON.parse(String((fetch.mock.calls[0]![1] as RequestInit).body))).toEqual({ system: "consigna", question: "pregunta" });
  });

  it("sin respuesta del modelo es null; una falla del host se avisa", async () => {
    await expect(askHelp({ baseUrl: "", fetch: async () => Response.json({ answer: null }) }, "c", "p")).resolves.toBeNull();
    await expect(askHelp({ baseUrl: "", fetch: async () => Response.json({ detail: "El modelo no está" }, { status: 503 }) }, "c", "p")).rejects.toThrow("El modelo no está");
  });
});
