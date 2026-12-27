import { describe, expect, it } from "vitest";

import { API_PROVIDERS, SUBSCRIPTION_CLIS, connectionsOf, providerModelCount, providerTileState, visibleProviders, probeText } from "./catalog";
import type { ProviderConnection } from "../providerConnectionsApi";

const conn = (over: Partial<ProviderConnection>): ProviderConnection =>
  ({ id: "c", provider: "deepseek", label: "x", active: false, status: "available", model_count: 2, ...over }) as ProviderConnection;

describe("providerTileState: cómo está un proveedor", () => {
  it("sin conexiones, sin conectar", () => {
    expect(providerTileState([])).toBe("sin conectar");
  });

  it("si alguna es la activa, en uso", () => {
    expect(providerTileState([conn({}), conn({ active: true })])).toBe("en uso");
  });

  it("conectado si hay alguna sana; con problema si todas fallan", () => {
    expect(providerTileState([conn({ status: "auth_error" }), conn({ status: "available" })])).toBe("conectado");
    expect(providerTileState([conn({ status: "auth_error" }), conn({ status: "insufficient_balance" })])).toBe("con problema");
  });

  it("suma los modelos de todas sus conexiones", () => {
    expect(providerModelCount([conn({ model_count: 3 }), conn({ model_count: 4 })])).toBe(7);
  });
});

describe("connectionsOf: qué conexiones son de cada cajita", () => {
  const all = [conn({ id: "a", provider: "deepseek" }), conn({ id: "b", provider: "anthropic" }), conn({ id: "c", provider: "custom" })];

  it("las de su proveedor", () => {
    expect(connectionsOf("deepseek", all).map((c) => c.id)).toEqual(["a"]);
  });

  it("las de un proveedor que no está en el catálogo no se pierden: van a Personalizado", () => {
    expect(connectionsOf("custom", all).map((c) => c.id)).toEqual(["b", "c"]);
  });
});

describe("probeText: el resultado de probar un proveedor", () => {
  it("se lee en castellano", () => {
    expect(probeText({ status: "insufficient_balance", message: "Provider account has no usable balance or quota" })).toBe(
      "La cuenta del proveedor no tiene saldo o cupo disponible.",
    );
  });

  it("un error sin traducción dice lo que dijo el host", () => {
    expect(probeText({ status: "unknown", message: "tal cual" })).toBe("tal cual");
  });
});

describe("visibleProviders: lo que muestra la grilla", () => {
  it("buscar una parte del nombre encuentra a todos los que la tienen", () => {
    expect(visibleProviders("deep", []).map((p) => p.id)).toEqual(expect.arrayContaining(["deepseek", "deepinfra"]));
  });

  it("sin búsqueda van todos, con los conectados primero", () => {
    const shown = visibleProviders("", [conn({ provider: "groq" })]);
    expect(shown).toHaveLength(API_PROVIDERS.length);
    expect(shown[0]?.id).toBe("groq");
    expect(shown[1]?.id).toBe("deepseek");
  });

  it("busca por nombre o id, sin importar mayúsculas, acentos ni signos", () => {
    expect(visibleProviders("ZAI", []).map((p) => p.id)).toEqual(["zhipu"]);
    expect(visibleProviders("dashscope", []).map((p) => p.id)).toEqual(["dashscope"]);
    expect(visibleProviders("  hugging face ", []).map((p) => p.id)).toEqual(["huggingface"]);
    expect(visibleProviders("nada-que-ver", [])).toEqual([]);
  });
});

describe("el catálogo", () => {
  it("cada proveedor tiene un id único y un logo que existe en public/providers", () => {
    const files = Object.keys(import.meta.glob("/public/providers/*.svg"));
    const all = [...API_PROVIDERS, ...SUBSCRIPTION_CLIS];
    expect(new Set(all.map((p) => p.id)).size).toBe(all.length);
    for (const provider of all) {
      if (provider.id === "custom") continue;
      expect(files, provider.id).toContain(`/public/providers/${provider.logo}`);
    }
  });
});
