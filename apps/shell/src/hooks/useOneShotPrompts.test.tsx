// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";

import { SETTINGS_STORAGE_KEY } from "../app/identity";
import { useOneShotPrompts } from "./useOneShotPrompts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function hook() {
  const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: "Sirve para eso." } }] }) }));
  vi.stubGlobal("fetch", fetchMock);
  const { result } = renderHook(() =>
    useOneShotPrompts({
      authSession: null,
      baseUrl: "http://host/v1",
      model: "deepseek-v4-pro",
      localModelId: "qwen3-vl-30b",
      cloudModelId: "deepseek-v4-pro",
      routingMode: "cloud",
    }),
  );
  return { result, fetchMock };
}

describe("askHelp: la pregunta de la ayuda de Daimon", () => {
  // Medido el 30/9: con módulos la nube tardó 35 s y cortó la respuesta; sin ellos, 4 s entera.
  it("va sin módulos de conocimiento y con margen para que la nube razone", async () => {
    const { result, fetchMock } = hook();
    expect(await result.current.askHelp("¿Qué es esto?")).toBe("Sirve para eso.");

    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.knowledge).toBe(false);
    // Es una pregunta sobre la app, no sobre la persona: no va a su memoria.
    expect(body.remember).toBe(false);
    expect(body.max_tokens).toBeGreaterThanOrEqual(1000);
    expect(body.messages[0].content).toContain("Estás enseñando a usar la app Daimon");
    expect(body.messages[1].content).toBe("¿Qué es esto?");
  });

  it("las automatizaciones siguen usando los módulos", async () => {
    const { result, fetchMock } = hook();
    await result.current.runAutomationPrompt("resumí mi día");
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.knowledge).toBeUndefined();
    expect(body.remember).toBeUndefined();
  });

  it("el pedido lleva lo abierto de la ficha en el system y lo que tiene candado aparte", async () => {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        profile: {
          entries: {
            work: { text: "Sonidista", locked: false },
            help: { text: "Ordenar mi semana", locked: true },
          },
        },
      }),
    );
    const { result, fetchMock } = hook();
    await result.current.askHelp("¿Qué es esto?");

    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.messages[0].content).toContain("Se dedica a: Sonidista");
    expect(JSON.stringify(body.messages)).not.toContain("Ordenar mi semana");
    expect(body.private_context).toContain("Quiere ayuda con: Ordenar mi semana");
  });
});
