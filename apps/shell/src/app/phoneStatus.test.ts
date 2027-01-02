import { describe, expect, it, vi } from "vitest";

import {
  CHAT_ROUTE_SHORT,
  cloudLine,
  cpuValue,
  fetchPhoneAccount,
  fetchPhoneStatus,
  fetchPhoneUpdate,
  fetchSystemHealth,
  gpuValue,
  hearingLine,
  localLine,
  localValue,
  modelOfPc,
  ramValue,
  SERVICE_LABEL,
  sessionsByRepo,
  usedOfTotal,
  type CodeSession,
  type PhoneStatus,
  type SystemHealth,
  type WhisperState,
} from "@daimon/core";

const STATUS: PhoneStatus = {
  local: { status: "up", model: "daimon-charla" },
  cloud: { configured: true, provider: "deepseek", model: "deepseek-flash" },
  voice: "up",
  stt: "down",
  chat_route: "ask",
  team: { ready: true, primary: "daimon-charla", helper: "qwen" },
};

const HEALTH: SystemHealth = {
  platform: "linux",
  supported: true,
  reason: null,
  cpu_percent: 23.6,
  memory_used_bytes: 18.4 * 1024 ** 3,
  memory_total_bytes: 32 * 1024 ** 3,
  gpu_name: "NVIDIA GeForce GTX 1650",
  gpu_memory_used_mb: 3584,
  gpu_memory_total_mb: 4096,
  gpu_temperature_c: 61.4,
  gpu_reason: null,
};

describe("los textos del estado del Cerebro (escritorio y teléfono)", () => {
  it("la salud del equipo: CPU en %, RAM y GPU en GB con coma, y la temperatura", () => {
    expect(cpuValue(HEALTH)).toBe("24 %");
    expect(ramValue(HEALTH)).toBe("18,4 / 32,0 GB");
    expect(gpuValue(HEALTH)).toBe("3,5 / 4,0 GB · 61 °C");
  });

  it("lo que falta se dice: sin GPU, sin datos", () => {
    expect(gpuValue({ ...HEALTH, gpu_name: null })).toBe("sin GPU");
    expect(cpuValue({ ...HEALTH, cpu_percent: null })).toBe("—");
    expect(usedOfTotal(null, 4, 1)).toBe("—");
  });

  it("conectado: el local por su nombre, la nube por quién y qué modelo, el chat en pocas letras", () => {
    expect(localValue("up", null)).toBe("listo");
    expect(localValue("down", "daimon-charla")).toBe("caído");
    expect(cloudLine(STATUS.cloud)).toEqual({ dot: "up", value: "deepseek · deepseek-flash" });
    expect(cloudLine({ configured: false, provider: null, model: null })).toEqual({ dot: "off", value: "sin nube" });
    expect(CHAT_ROUTE_SHORT[STATUS.chat_route!]).toBe("local, pregunta");
    expect(SERVICE_LABEL[STATUS.stt]).toBe("caído");
  });

  // El móvil decía «caído» en rojo a quien sólo usa la nube y nunca instaló nada en la PC.
  it("lo que no se usa no es una falla: el local si contesta siempre la nube, y el oído sin instalar", () => {
    const local = { status: "down" as const, model: "gemma4-e4b" };
    expect(localLine(local, "cloud_always")).toEqual({ dot: "off", value: "apagado" });
    expect(localLine(local, "ask")).toEqual({ dot: "down", value: "caído" });
    expect(localLine({ ...local, status: "up" }, "cloud_always")).toEqual({ dot: "up", value: "Gemma 4 E4B" });

    const whisper = (installed: boolean): WhisperState => ({
      chosen: "small",
      running: null,
      running_file: null,
      restarting: false,
      restart_error: null,
      models: [{ id: "small", label: "Small", size_mb: 488, installed, download: null }],
    });
    expect(hearingLine("down", whisper(false))).toEqual({ dot: "off", value: "sin instalar" });
    expect(hearingLine("down", whisper(true))).toEqual({ dot: "down", value: "caído" });
    expect(hearingLine("down", null)).toEqual({ dot: "down", value: "caído" });
    expect(hearingLine("up", null)).toEqual({ dot: "up", value: "listo" });
  });

  it("sin nada elegido en el teléfono, el modelo con que contesta la PC", () => {
    const catalog = { local: { ref: "local", model: "gemma4-e4b", provider: null, variants: [] }, cloud: [], cloud_default: "connection:c1/flash" };
    expect(modelOfPc("cloud_always", catalog)).toBe("connection:c1/flash");
    expect(modelOfPc("ask", catalog)).toBe("local");
    expect(modelOfPc(null, catalog)).toBe("local");
    expect(modelOfPc("cloud_always", { ...catalog, cloud_default: null })).toBe("local");
  });

  it("se piden a /v1/phone/status y /v1/system/health con la llave del teléfono", async () => {
    const fetch = vi.fn(async (url: string) => Response.json(url.endsWith("/status") ? STATUS : HEALTH));
    const options = { baseUrl: "http://pc:8190", headers: () => ({ Authorization: "Bearer t" }), fetch };
    await expect(fetchPhoneStatus(options)).resolves.toEqual(STATUS);
    await expect(fetchSystemHealth(options)).resolves.toEqual(HEALTH);
    expect(fetch).toHaveBeenNthCalledWith(1, "http://pc:8190/v1/phone/status", { headers: { Authorization: "Bearer t" } });
    expect(fetch.mock.calls[1]![0]).toBe("http://pc:8190/v1/system/health");
  });
});

describe("fetchPhoneAccount", () => {
  const options = (fetch: (url: string) => Promise<Response>) => ({
    baseUrl: "http://pc:8190",
    headers: () => ({ Authorization: "Bearer t" }),
    fetch,
  });

  it("devuelve el nombre y el correo de quien usa la PC", async () => {
    const fetch = vi.fn(async () => Response.json({ account: { name: "Lucas Mella", email: "lucas@ejemplo.com" } }));
    await expect(fetchPhoneAccount(options(fetch))).resolves.toEqual({ name: "Lucas Mella", email: "lucas@ejemplo.com" });
    expect(fetch).toHaveBeenCalledWith("http://pc:8190/v1/phone/account", { headers: { Authorization: "Bearer t" } });
  });

  it("sin nadie adentro, o con un host viejo sin la ruta, no hay cuenta", async () => {
    await expect(fetchPhoneAccount(options(async () => Response.json({ account: null })))).resolves.toBeNull();
    await expect(fetchPhoneAccount(options(async () => new Response("", { status: 404 })))).resolves.toBeNull();
  });

  it("una falla de verdad se avisa", async () => {
    await expect(fetchPhoneAccount(options(async () => new Response("", { status: 500 })))).rejects.toThrow();
  });
});

describe("fetchPhoneUpdate", () => {
  const options = (fetch: (url: string) => Promise<Response>) => ({ baseUrl: "http://pc:8190", headers: () => ({ Authorization: "Bearer t" }), fetch });

  it("pregunta con la versión que tiene el móvil y devuelve la nueva", async () => {
    const fetch = vi.fn(async (_url: string) => Response.json({ version: "0.1.1-beta.8" }));
    await expect(fetchPhoneUpdate(options(fetch), "0.1.1-beta.7+a b")).resolves.toBe("0.1.1-beta.8");
    expect(fetch).toHaveBeenCalledWith("http://pc:8190/v1/phone/app-update?current=0.1.1-beta.7%2Ba%20b", { headers: { Authorization: "Bearer t" } });
  });

  it("al día, o con una PC vieja o apagada que no tiene la ruta, no hay nada que mostrar", async () => {
    await expect(fetchPhoneUpdate(options(async () => Response.json({ version: null })), "1")).resolves.toBeNull();
    await expect(fetchPhoneUpdate(options(async () => new Response("", { status: 404 })), "1")).resolves.toBeNull();
  });

  it("una falla de verdad se avisa", async () => {
    await expect(fetchPhoneUpdate(options(async () => new Response("", { status: 500 })), "1")).rejects.toThrow();
  });
});

describe("sessionsByRepo", () => {
  const session = (id: string, workspace: string | undefined, updated: string): CodeSession => ({
    id,
    title: id,
    created_at: updated,
    updated_at: updated,
    metadata: { workflow: "coding-team-v1", ...(workspace ? { source_workspace: workspace } : {}) },
  });

  it("agrupa por repo, el que se movió último primero; sin repo va en Otras; lo que no es de Código no entra", () => {
    const repos = sessionsByRepo([
      session("a", "/home/ana/daimon-main", "2026-11-20"),
      session("b", "/home/ana/web/", "2026-11-25"),
      session("c", "/home/ana/daimon-main", "2026-11-24"),
      session("d", undefined, "2026-11-01"),
      { ...session("e", "/x", "2026-11-26"), metadata: { workflow: "otro" } },
    ]);
    expect(repos.map((r) => [r.name, r.sessions.map((s) => s.id)])).toEqual([
      ["web", ["b"]],
      ["daimon-main", ["c", "a"]],
      ["Otras", ["d"]],
    ]);
    expect(repos[0]?.workspace).toBe("/home/ana/web");
  });
});

describe("el pase de misMEM del teléfono", () => {
  it("se pide a la puerta con la llave; sin puerta (vista web) no hay pase; una falla se avisa", async () => {
    const { fetchMismemPass } = await import("@daimon/core");
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ pass: "p1", path: "/viewer/?pase=p1" }));
    await expect(fetchMismemPass({ baseUrl: "http://pc:8191", headers: () => ({ Authorization: "Bearer t" }), fetch })).resolves.toEqual({ pass: "p1", path: "/viewer/?pase=p1" });
    expect(fetch.mock.calls[0]![0]).toBe("http://pc:8191/v1/phone/mismem-pass");
    expect(fetch.mock.calls[0]![1]).toMatchObject({ method: "POST", headers: { Authorization: "Bearer t" } });
    await expect(fetchMismemPass({ baseUrl: "", fetch: async () => new Response("", { status: 404 }) })).resolves.toBeNull();
    await expect(fetchMismemPass({ baseUrl: "", fetch: async () => Response.json({ detail: "misMEM no contesta" }, { status: 502 }) })).rejects.toThrow("misMEM no contesta");
  });
});
