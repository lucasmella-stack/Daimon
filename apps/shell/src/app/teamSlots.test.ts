import { describe, expect, it } from "vitest";

import { parseSlotValue, slotOptions, slotValue } from "./teamSlots";
import type { ProviderConnection } from "./providerConnectionsApi";

const conn = (over: Partial<ProviderConnection>): ProviderConnection =>
  ({ id: "pc_ds", provider: "deepseek", label: "DeepSeek", default_model: "deepseek-v4-pro", active: true, status: "available", model_count: 2, api_key_configured: true, tags: {}, ...over }) as ProviderConnection;

describe("slotOptions: qué se puede elegir a mano", () => {
  const connections = [conn({}), conn({ id: "pc_glm", provider: "zhipu", label: "Z.ai", default_model: "glm-5.2", active: false })];
  const models = { pc_ds: ["deepseek-flash", "deepseek-v4-pro"] };
  const clis = [
    { id: "claude-code", binary: "claude", installed: true },
    { id: "codex", binary: "codex", installed: false },
    { id: "opencode-qwen", binary: "opencode", installed: true },
  ];

  it("el local, y cada modelo que trae la API de cada conexión", () => {
    const values = slotOptions("arquitecto", connections, models, clis).map((o) => o.value);
    expect(values).toContain("local");
    expect(values).toContain("pc_ds/deepseek-flash");
    expect(values).toContain("pc_ds/deepseek-v4-pro");
    // Sin catálogo pedido todavía, al menos el modelo por defecto de la conexión.
    expect(values).toContain("pc_glm/glm-5.2");
  });

  it("con modelos tildados en la cajita de la API, ofrece sólo ésos (optimus 16/12)", () => {
    // AI/ML trae 776: el Equipo los listaba todos, en el escritorio y en el teléfono.
    const tildada = [conn({ chosen_models: ["deepseek-flash"] }), conn({ id: "pc_glm", provider: "zhipu", label: "Z.ai", default_model: "glm-5.2", active: false })];
    const values = slotOptions("arquitecto", tildada, models, clis, { onlyChosen: true }).map((o) => o.value);
    expect(values).toContain("pc_ds/deepseek-flash");
    expect(values).not.toContain("pc_ds/deepseek-v4-pro");
    // Visión y el Proactivo piden el catálogo entero aunque haya tildados (ocr, 16/12).
    expect(slotOptions("arquitecto", tildada, models, clis).map((o) => o.value)).toContain("pc_ds/deepseek-v4-pro");
    // Sin tildados, como antes: todo el catálogo.
    expect(slotOptions("arquitecto", connections, models, clis).map((o) => o.value)).toContain("pc_ds/deepseek-v4-pro");
  });

  it("el Peón puede ser un CLI instalado; uno sin instalar no se ofrece", () => {
    const values = slotOptions("peon", connections, models, clis).map((o) => o.value);
    expect(values).toContain("cli:claude-code");
    expect(values).toContain("cli:opencode-qwen");
    expect(values).not.toContain("cli:codex");
  });

  it("el Arquitecto no escribe: de los CLIs sólo se ofrece Qwen para revisar", () => {
    const values = slotOptions("arquitecto", connections, models, clis).map((o) => o.value);
    expect(values).toContain("cli:qwen-review");
    expect(values).not.toContain("cli:claude-code");
  });
});

describe("slotValue: lo que está elegido hoy", () => {
  it("una etiqueta en una conexión es conexión/modelo; en local, local", () => {
    expect(slotValue({ target: "pc_ds", model: "deepseek-flash", model_ref: "x" })).toBe("pc_ds/deepseek-flash");
    expect(slotValue({ target: "local", model: null, model_ref: "local" })).toBe("local");
    expect(slotValue(null)).toBe("");
  });
});

describe("cómo se lee una opción", () => {
  const ds = conn({ label: "Cloud actual (entorno)" });

  it("lleva el nombre publicado del modelo y el del proveedor, no la etiqueta interna de la conexión", () => {
    const labels = slotOptions("peon", [ds], { pc_ds: ["deepseek-flash"] }, null).map((o) => o.label);
    expect(labels).toContain("DeepSeek V4.1 Flash · DeepSeek");
  });

  it("con dos cuentas del mismo proveedor, la etiqueta de la conexión las distingue", () => {
    const other = conn({ id: "pc_ds2", label: "Trabajo", active: false });
    const labels = slotOptions("peon", [ds, other], { pc_ds: ["deepseek-flash"], pc_ds2: ["deepseek-flash"] }, null).map((o) => o.label);
    expect(labels).toContain("DeepSeek V4.1 Flash · Cloud actual (entorno)");
    expect(labels).toContain("DeepSeek V4.1 Flash · Trabajo");
  });
});

describe("slotValue / parseSlotValue: ida y vuelta", () => {
  it("un modelo con barras vuelve entero: la conexión es lo que va antes de la primera", () => {
    for (const model of ["glm-5.2", "meta-llama/Llama-3.3-70B-Instruct-Turbo", "accounts/fireworks/models/llama-v3p3-70b-instruct"]) {
      const value = slotValue({ target: "pc_ab12", model, model_ref: "x" });
      expect(parseSlotValue(value)).toEqual({ target: "pc_ab12", model });
    }
    expect(parseSlotValue("local")).toEqual({ target: "local", model: null });
  });

  // Antes devolvía basura ("cli:codex" → target "cli:code"): un valor sin modelo
  // es una conexión sin modelo, y el host elige el suyo por defecto.
  it("un valor sin barra es una conexión sin modelo, no un recorte al azar", () => {
    expect(parseSlotValue("pc_ab12")).toEqual({ target: "pc_ab12", model: null });
    expect(parseSlotValue("pc_ab12/")).toEqual({ target: "pc_ab12", model: null });
    expect(parseSlotValue("")).toEqual({ target: "", model: null });
  });
});
