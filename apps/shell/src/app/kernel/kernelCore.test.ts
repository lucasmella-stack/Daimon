import { describe, expect, it, vi } from "vitest";
import {
  createKernelClient,
  engineFacts,
  formatOccupancy,
  kernelStatusLabel,
  MODULE_ICON_NAMES,
  moduleIconName,
  moduleIconNameById,
  moduleDescription,
  moduleDetailRows,
  moduleEngineLabel,
  modulePowerTitle,
  newModuleReady,
  type KernelEngineState,
  type KernelModule,
  type KernelState,
} from "@daimon/core";

import { MODULE_ICONS as DESKTOP_ICONS } from "../../components/kernel/moduleIcon";

const ENGINE: KernelEngineState = {
  kind: "text",
  label: "Daimon-O por texto",
  online: true,
  occupiedTokens: null,
  contextTokens: null,
  gpuName: null,
  residency: { state: "unknown", domain: null, tokens: null, sinceSeconds: null, detail: "" },
};
const STATE: KernelState = { engine: ENGINE, kernel: null, modules: [], loadedAt: null };

describe("el tablero del Kernel en palabras (escritorio y teléfono)", () => {
  it("el estado: andando, sin kernel o sin motor", () => {
    expect(kernelStatusLabel(true, true)).toEqual({ ok: true, label: "Funcionando" });
    expect(kernelStatusLabel(true, false)).toEqual({ ok: false, label: "Sin kernel cargado" });
    expect(kernelStatusLabel(false, true)).toEqual({ ok: false, label: "Motor sin conexión" });
  });

  it("el contexto ocupado distingue «no lo dice» de un cero real", () => {
    expect(formatOccupancy(ENGINE)).toBe("no reportado por el backend");
    expect(formatOccupancy({ ...ENGINE, online: false })).toBe("sin host");
    expect(formatOccupancy({ ...ENGINE, occupiedTokens: 0, contextTokens: 16384 })).toMatch(/^no ocupa \(0 \/ 16[.,]?384\)$/);
  });

  it("los datos del motor: con equipo dice sus modelos; sin equipo lo dice; sin host no dice nada del modelo", () => {
    const team = engineFacts(STATE, { ready: false, primary: "daimon-charla", helper: "qwen" }).map((f) => f.title);
    expect(team).toEqual(["Backend", "Modelo primario", "Modelo auxiliar", "Contexto ocupado", "Última carga", "Equipo local"]);
    expect(engineFacts(STATE, null).find((f) => f.title === "Modelo local")?.value).toBe("sin equipo local");
    expect(engineFacts(STATE, undefined).map((f) => f.title)).toEqual(["Backend", "Contexto ocupado", "Última carga"]);
    // El modelo de Daimon se llama igual en toda la app.
    expect(engineFacts(STATE, { ready: true, primary: "daimon-charla", helper: "qwen" })[1]?.value).toBe("Daimon-O");
  });

  it("cada módulo tiene su ícono y el escritorio los tiene todos", () => {
    const module = (id: string, extra?: Record<string, unknown>): KernelModule =>
      ({ id, name: id, domain: "", role: "module", keywords: [], status: "available", sizeBytes: 0, corpusTokens: null, modelName: null, artifactName: null, extra }) as KernelModule;
    expect(moduleIconName(module("docker"))).toBe("IconBrandDocker");
    expect(moduleIconName(module("skill_x"))).toBe("IconBulb");
    expect(moduleIconName(module("manual", { engine: "prompt" }))).toBe("IconTool");
    expect(moduleIconNameById("desconocido")).toBe("IconPuzzle");
    expect(MODULE_ICON_NAMES.filter((name) => !(name in DESKTOP_ICONS))).toEqual([]);
  });
});

describe("el cliente del kernel del teléfono", () => {
  it("lee el estado, prende o apaga y crea, con la llave del teléfono", async () => {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/kernel/state")) return Response.json({ ...STATE, loadedAt: null });
      if (init?.method === "POST") return Response.json({ id: "nuevo", reloaded: true, detail: null }, { status: 201 });
      return new Response(null, { status: 204 });
    });
    const kernel = createKernelClient({ baseUrl: "http://pc:8190", headers: () => ({ Authorization: "Bearer t" }), fetch });
    const state = await kernel.load();
    expect(state.engine.label).toBe("Daimon-O por texto");
    expect(typeof state.loadedAt).toBe("number");
    await kernel.setEnabled("docker", false);
    expect(fetch.mock.calls[1]![0]).toBe("http://pc:8190/v1/kernel/modules/docker");
    expect(fetch.mock.calls[1]![1]).toMatchObject({ method: "PUT", body: JSON.stringify({ enabled: false }) });
    await expect(kernel.create({ name: "x", keywords: ["x"], content: "y" })).resolves.toEqual({ id: "nuevo", reloaded: true, detail: null });
  });

  it("una falla del host se avisa", async () => {
    const kernel = createKernelClient({ baseUrl: "", fetch: async () => Response.json({ detail: "No existe ese módulo" }, { status: 404 }) });
    await expect(kernel.setEnabled("x", true)).rejects.toThrow("No existe ese módulo");
  });
});

describe("Personalizar en palabras (escritorio y teléfono)", () => {
  const base = { id: "docker", name: "docker", domain: "docker", role: "module", keywords: ["docker", "compose"], status: "missing", sizeBytes: 0, corpusTokens: 1473, modelName: null, artifactName: null } as KernelModule;
  const prompt = { ...base, id: "toolcalling_code", keywords: [], extra: { engine: "prompt", agent: "el agente de código" } } as KernelModule;

  it("cómo entra cada módulo y qué hace su interruptor; el manual de un agente no se apaga", () => {
    expect(moduleEngineLabel(base)).toBe("texto");
    expect(moduleEngineLabel({ ...base, status: "available" })).toBe("nativo");
    expect(moduleEngineLabel(prompt)).toBe("agente");
    expect(modulePowerTitle(base)).toBe("Apagar docker: el chat deja de usarlo");
    expect(modulePowerTitle({ ...base, enabled: false })).toMatch(/^Encender docker/);
    expect(modulePowerTitle(prompt)).toMatch(/no se apaga$/);
  });

  it("el detalle: lo que cuesta por texto y las palabras del router", () => {
    const rows = Object.fromEntries(moduleDetailRows(base).map((row) => [row.title, row.value]));
    expect(rows["Costo por uso"]).toMatch(/^≈ 1[.,]?473 tokens más en cada mensaje/);
    expect(rows["Palabras clave del router"]).toBe("docker, compose");
    expect(rows["Tamaño en disco"]).toBe("—");
    expect(Object.fromEntries(moduleDetailRows(prompt).map((row) => [row.title, row.value]))["Artefacto"]).toBe("system prompt");
    expect(moduleDescription(prompt)).toMatch(/^Manual que el agente de código recibe/);
  });

  it("un módulo nuevo necesita nombre, al menos una palabra y manual", () => {
    expect(newModuleReady("milib", "milib, mi-lib", "Cómo se usa")).toBe(true);
    expect(newModuleReady("m", "milib", "x")).toBe(false);
    expect(newModuleReady("milib", " , ", "x")).toBe(false);
    expect(newModuleReady("milib", "milib", "   ")).toBe(false);
  });
});
