import { describe, expect, it, vi } from "vitest";
import {
  canDownloadModel,
  chatRouteOptions,
  createAgentsClient,
  createModelCatalogClient,
  downloadVerb,
  modelStatusLine,
  tagTargetText,
  type CatalogModel,
  type ProviderConnectionSummary,
} from "@daimon/core";

const CONNECTIONS: ProviderConnectionSummary[] = [
  { id: "con_1", provider: "deepseek", label: "DeepSeek", default_model: "deepseek-flash", active: true, api_key_configured: true, status: "available", model_count: 3 },
];

describe("Agentes en palabras (escritorio y teléfono)", () => {
  it("el modo del chat ofrece sólo lo que puede contestar, más el vigente", () => {
    expect(chatRouteOptions(true, true, "ask").map((o) => o.value)).toEqual(["local_only", "ask", "cloud_always"]);
    expect(chatRouteOptions(true, false, "local_only").map((o) => o.value)).toEqual(["local_only"]);
    // Guardado en el host aunque ya no se pueda: esconderlo mentiría.
    expect(chatRouteOptions(true, false, "cloud_always").map((o) => o.value)).toEqual(["local_only", "cloud_always"]);
  });

  it("quién atiende un puesto: el local, la conexión con su modelo o nadie", () => {
    expect(tagTargetText({ target: "local", model: null, model_ref: "local" }, CONNECTIONS)).toBe("modelo local");
    expect(tagTargetText({ target: "con_1", model: "deepseek-flash", model_ref: "connection:con_1/deepseek-flash" }, CONNECTIONS)).toBe("DeepSeek · deepseek-flash");
    expect(tagTargetText(null, CONNECTIONS)).toBe("sin asignar");
  });

  it("un modelo local: la descarga manda sobre el veredicto, y no se ofrece bajar lo que no entra", () => {
    const model = { id: "q", name: "Qwen", fit: "entra", installed: false, downloadable: true, download: null } as unknown as CatalogModel;
    expect(modelStatusLine(model, true)).toBe("entra · recomendado");
    expect(modelStatusLine({ ...model, download: { status: "running", progress: 0.426 } } as CatalogModel, true)).toBe("bajando · 42 %");
    expect(downloadVerb({ ...model, download: { status: "paused" } } as CatalogModel)).toBe("Reanudar");
    expect(canDownloadModel({ ...model, fit: "no entra" })).toBe(false);
    expect(canDownloadModel({ ...model, installed: true })).toBe(false);
  });
});

describe("los clientes de Agentes del teléfono", () => {
  const options = (fetch: (url: string, init?: RequestInit) => Promise<Response>) => ({ baseUrl: "http://pc:8190", headers: () => ({ Authorization: "Bearer t" }), fetch });

  it("activar una conexión y cambiar el modo del chat van a sus rutas, y nada más", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 }));
    const agents = createAgentsClient(options(fetch));
    await agents.activate("con_1");
    await agents.setChatRoute("cloud_always");
    expect(fetch.mock.calls.map((call) => [call[0], (call[1] as RequestInit).method])).toEqual([
      ["http://pc:8190/v1/provider-connections/con_1/activate", "POST"],
      ["http://pc:8190/v1/policy", "PUT"],
    ]);
    expect((fetch.mock.calls[1]![1] as RequestInit).body).toBe(JSON.stringify({ mode: "cloud_always" }));
  });

  it("el catálogo: bajar y pausar; una falla se avisa", async () => {
    const fetch = vi.fn(async (url: string) => (url.endsWith("/pause") ? Response.json({ detail: "No hay descarga" }, { status: 409 }) : Response.json({ status: "running" })));
    const catalog = createModelCatalogClient(options(fetch));
    await expect(catalog.start("daimon-o")).resolves.toEqual({ status: "running" });
    await expect(catalog.pause("daimon-o")).rejects.toThrow("No hay descarga");
    expect(fetch.mock.calls[0]![0]).toBe("http://pc:8190/v1/models/daimon-o/download");
  });
});

describe("el estado de D-Control para el teléfono", () => {
  it("lee si está conectado, con la llave del teléfono; una falla se avisa", async () => {
    const { fetchDControlStatus } = await import("@daimon/core");
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ configured: true, url: "https://d-control.ejemplo" }));
    await expect(fetchDControlStatus({ baseUrl: "http://pc:8190", headers: () => ({ Authorization: "Bearer t" }), fetch })).resolves.toEqual({ configured: true, url: "https://d-control.ejemplo" });
    expect(fetch.mock.calls[0]![0]).toBe("http://pc:8190/v1/connectors/d-control");
    expect(fetch.mock.calls[0]![1]).toEqual({ headers: { Authorization: "Bearer t" } });
    // Con cuerpo JSON: sin mirar el código de estado, esto pasaría por un estado válido.
    await expect(fetchDControlStatus({ baseUrl: "", fetch: async () => Response.json({ detail: "D-Control no contesta" }, { status: 502 }) })).rejects.toThrow("D-Control no contesta");
  });
});

describe("el Equipo del teléfono, como el del escritorio", () => {
  it("sin CLIs (viven en la ventana de la PC) el puesto ofrece el local y los modelos de cada conexión", async () => {
    const { slotOptions } = await import("@daimon/core");
    const options = slotOptions("peon", CONNECTIONS, { con_1: ["deepseek-flash", "deepseek-v4-pro"] }, null);
    expect(options.map((o) => o.value)).toEqual(["local", "con_1/deepseek-flash", "con_1/deepseek-v4-pro"]);
    expect(options[1]!.label).toBe("DeepSeek V4.1 Flash · DeepSeek");
  });

  it("cada proveedor dice cómo está: en uso, conectado, con problema o sin conectar", async () => {
    const { providerTileState } = await import("@daimon/core");
    expect(providerTileState(CONNECTIONS)).toBe("en uso");
    expect(providerTileState([{ ...CONNECTIONS[0]!, active: false }])).toBe("conectado");
    expect(providerTileState([{ ...CONNECTIONS[0]!, active: false, status: "auth_error" }])).toBe("con problema");
    expect(providerTileState([])).toBe("sin conectar");
  });

  it("el interruptor y el modelo de un puesto van a sus rutas; el Proactivo guarda prendido y modelo", async () => {
    const { createTeamClient } = await import("@daimon/core");
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ tags: {}, modes: {} }));
    const team = createTeamClient({ baseUrl: "http://pc:8190", fetch });
    await team.setMode("peon", "manual");
    await team.assign("peon", "con_1", "deepseek-flash");
    await team.assign("arquitecto", "local", null);
    await team.setObserver(true, "local", null);
    const calls = fetch.mock.calls.map((call) => [call[0], (call[1] as RequestInit).method, (call[1] as RequestInit).body]);
    expect(calls).toEqual([
      ["http://pc:8190/v1/provider-connections/tags/peon/mode", "PUT", JSON.stringify({ mode: "manual" })],
      ["http://pc:8190/v1/provider-connections/tags/peon", "PUT", JSON.stringify({ target: "con_1", model: "deepseek-flash" })],
      ["http://pc:8190/v1/provider-connections/tags/arquitecto", "PUT", JSON.stringify({ target: "local" })],
      ["http://pc:8190/v1/observer", "PUT", JSON.stringify({ enabled: true, target: "local" })],
    ]);
  });
});
