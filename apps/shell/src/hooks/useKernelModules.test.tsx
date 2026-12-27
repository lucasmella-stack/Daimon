// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { KernelModule, KernelState } from "../app/kernel/types";

const setEnabled = vi.fn(async (_id: string, _enabled: boolean) => {});
const create = vi.fn(async (input: { name: string }) => ({ id: input.name, reloaded: true, detail: null }));
let loadResult: KernelState;

// Un único objeto api: si el mock devolviera uno nuevo por llamada, el efecto
// de polling del hook se re-suscribiría en cada render y `load()` pisaría el
// error recién seteado — artefacto del test, no del hook.
const api = { load: async () => loadResult, setEnabled, create };
vi.mock("../app/kernel/provider", () => ({
  getKernelApiProvider: () => api,
}));

import { useKernelModules } from "./useKernelModules";

function mod(
  id: string,
  status: KernelModule["status"],
  extra?: Record<string, unknown>,
  enabled?: boolean,
): KernelModule {
  return {
    id, name: id, domain: id, role: "module", keywords: [], status, enabled,
    sizeBytes: 0, corpusTokens: 100, modelName: null, artifactName: null, extra,
  };
}

beforeEach(() => {
  setEnabled.mockClear();
  create.mockClear();
  loadResult = {
    engine: {
      kind: "llama-native", label: "native", online: true, occupiedTokens: 0, contextTokens: null, gpuName: null,
      residency: { state: "working", domain: "git", tokens: 100, sinceSeconds: 5, detail: "ok" },
    },
    kernel: null,
    modules: [
      mod("git", "loaded", undefined, true),
      mod("docker", "available", undefined, false),
      mod("legacy", "missing"),
      mod("toolcalling_browser", "loaded", { engine: "prompt", agent: "browser_agent" }),
    ],
    loadedAt: 1,
  };
});

describe("useKernelModules.toggleModule", () => {
  it("apagar un módulo encendido lo apaga, sin tocar el resto", async () => {
    const { result } = renderHook(() => useKernelModules());
    await waitFor(() => expect(result.current.state).not.toBeNull());
    await act(() => result.current.toggleModule("git"));
    // Antes el interruptor precargaba el KV y el chat usaba el módulo igual.
    expect(setEnabled).toHaveBeenCalledTimes(1);
    expect(setEnabled).toHaveBeenCalledWith("git", false);
  });

  it("encender uno apagado lo enciende", async () => {
    const { result } = renderHook(() => useKernelModules());
    await waitFor(() => expect(result.current.state).not.toBeNull());
    await act(() => result.current.toggleModule("docker"));
    expect(setEnabled).toHaveBeenCalledWith("docker", true);
  });

  it("sin el campo `enabled` (camino legacy) cuenta como encendido", async () => {
    const { result } = renderHook(() => useKernelModules());
    await waitFor(() => expect(result.current.state).not.toBeNull());
    await act(() => result.current.toggleModule("legacy"));
    expect(setEnabled).toHaveBeenCalledWith("legacy", false);
  });

  it("un módulo de prompt no se toca: es el manual de herramientas del agente", async () => {
    const { result } = renderHook(() => useKernelModules());
    await waitFor(() => expect(result.current.state).not.toBeNull());
    await act(() => result.current.toggleModule("toolcalling_browser"));
    expect(setEnabled).not.toHaveBeenCalled();
  });

  it("un rechazo del backend se muestra como error, no revienta", async () => {
    setEnabled.mockRejectedValueOnce(new Error("404: No existe el módulo"));
    const { result } = renderHook(() => useKernelModules());
    await waitFor(() => expect(result.current.state).not.toBeNull());
    await act(() => result.current.toggleModule("docker"));
    expect(result.current.error).toContain("No existe el módulo");
  });
});

describe("useKernelModules.createModule", () => {
  it("crea con lo que escribió la persona y devuelve lo que dijo el host", async () => {
    const { result } = renderHook(() => useKernelModules());
    await waitFor(() => expect(result.current.state).not.toBeNull());
    const input = { name: "milib", keywords: ["milib"], content: "manual" };
    let created: Awaited<ReturnType<typeof result.current.createModule>> | undefined;
    await act(async () => {
      created = await result.current.createModule(input);
    });
    expect(create).toHaveBeenCalledWith(input);
    expect(created).toEqual({ id: "milib", reloaded: true, detail: null });
  });

  it("el error del host llega al formulario, no se traga", async () => {
    create.mockRejectedValueOnce(new Error("Ya hay un módulo que se llama uv."));
    const { result } = renderHook(() => useKernelModules());
    await waitFor(() => expect(result.current.state).not.toBeNull());
    await expect(
      result.current.createModule({ name: "uv", keywords: ["uv"], content: "manual" }),
    ).rejects.toThrow("Ya hay un módulo");
  });
});

describe("useKernelModules: pedir, probar, borrar y recuperar", () => {
  type Api = typeof api & {
    draft?: (description: string, source: string, writer: string) => Promise<unknown>;
    check?: (draft: unknown) => Promise<unknown>;
    remove?: (id: string) => Promise<void>;
    restore?: () => Promise<void>;
  };
  const full = api as Api;
  const tested = { draft: { name: "milib", keywords: ["milib"], content: "manual", questions: [] }, problems: [], answers: [], passed: true };

  afterEach(() => {
    delete full.draft;
    delete full.check;
    delete full.remove;
    delete full.restore;
  });

  it("el pedido viaja con quién lo redacta, y el borrador corregido se vuelve a probar", async () => {
    full.draft = vi.fn(async () => tested);
    full.check = vi.fn(async () => ({ ...tested, passed: false }));
    const { result } = renderHook(() => useKernelModules());
    await waitFor(() => expect(result.current.state).not.toBeNull());

    expect(await result.current.draftModule("un módulo de milib", "docs", "cloud")).toEqual(tested);
    expect(full.draft).toHaveBeenCalledWith("un módulo de milib", "docs", "cloud");
    expect((await result.current.checkModule(tested.draft)).passed).toBe(false);
    expect(full.check).toHaveBeenCalledWith(tested.draft);
  });

  it("borrar y recuperar recargan la lista con lo que quedó", async () => {
    full.remove = vi.fn(async () => {
      loadResult = { ...loadResult, modules: loadResult.modules.filter((m) => m.id !== "docker"), removedCount: 1 };
    });
    full.restore = vi.fn(async () => {
      loadResult = { ...loadResult, modules: [...loadResult.modules, mod("docker", "available")], removedCount: 0 };
    });
    const { result } = renderHook(() => useKernelModules());
    await waitFor(() => expect(result.current.state).not.toBeNull());

    await act(() => result.current.removeModule("docker"));
    expect(full.remove).toHaveBeenCalledWith("docker");
    expect(result.current.state?.modules.map((m) => m.id)).not.toContain("docker");
    expect(result.current.state?.removedCount).toBe(1);

    await act(() => result.current.restoreModules());
    expect(result.current.state?.modules.map((m) => m.id)).toContain("docker");
  });

  it("si el host no deja borrar, el motivo llega a quien lo pidió y la lista no cambia", async () => {
    full.remove = vi.fn(async () => {
      throw new Error("Ese módulo es indispensable.");
    });
    const { result } = renderHook(() => useKernelModules());
    await waitFor(() => expect(result.current.state).not.toBeNull());

    await expect(result.current.removeModule("git")).rejects.toThrow("indispensable");
    expect(result.current.state?.modules).toHaveLength(4);
  });

  it("contra un host viejo que no sabe hacerlo, lo dice en vez de quedarse callado", async () => {
    const { result } = renderHook(() => useKernelModules());
    await waitFor(() => expect(result.current.state).not.toBeNull());

    await expect(result.current.draftModule("algo", "", "local")).rejects.toThrow("hay que actualizarlo");
    await expect(result.current.checkModule(tested.draft)).rejects.toThrow("hay que actualizarlo");
    await expect(result.current.removeModule("git")).rejects.toThrow("hay que actualizarlo");
    await expect(result.current.restoreModules()).rejects.toThrow("hay que actualizarlo");
  });
});

describe("useKernelModules: irse de la pantalla", () => {
  it("la carga cortada al salir no es un error: ni se registra ni se muestra", async () => {
    const { logger } = await import("../app/logger");
    const logged = vi.spyOn(logger, "error").mockImplementation(() => {});
    const original = api.load;
    // El provider real corta el fetch con la señal; al desmontar rechaza con AbortError.
    (api as { load: (signal?: AbortSignal) => Promise<KernelState> }).load = (signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    try {
      const { unmount } = renderHook(() => useKernelModules());
      unmount();
      await act(async () => {});
      expect(logged).not.toHaveBeenCalled();
    } finally {
      api.load = original;
      logged.mockRestore();
    }
  });
});
