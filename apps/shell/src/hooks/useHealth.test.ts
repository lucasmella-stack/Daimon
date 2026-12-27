import { afterEach, describe, expect, it, vi } from "vitest";

import { modelNameFromList, pingWhisper } from "./useHealth";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("pingWhisper", () => {
  it("por el proxy de la app con Whisper caído es down, aunque la SPA y el preflight respondan", async () => {
    // Así contesta el proxy de Vite con :8001 apagado.
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "OPTIONS") return new Response(null, { status: 204 });
      if (init?.method === "POST") return new Response("proxy error", { status: 500 });
      return new Response("<html></html>", { status: 200 });
    }));
    expect(await pingWhisper("http://127.0.0.1:5173")).toBe("down");
  });

  it("con whisper-server vivo es up", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"error":"no file"}', { status: 400 })));
    expect(await pingWhisper("http://127.0.0.1:5173")).toBe("up");
  });
});

describe("modelNameFromList", () => {
  it("con --alias el id es el nombre", () => {
    expect(modelNameFromList({ data: [{ id: "daimon-x-20b" }] })).toBe("daimon-x-20b");
  });

  it("sin alias el id es la ruta del GGUF: queda el archivo sin extensión", () => {
    expect(modelNameFromList({ data: [{ id: "/models/gpt-oss-20b-Q4_K_M.gguf" }] })).toBe("gpt-oss-20b-Q4_K_M");
    expect(modelNameFromList({ data: [{ id: "C:\\models\\qwen3.GGUF" }] })).toBe("qwen3");
  });

  it("un id que termina en barra no deja el nombre vacío", () => {
    expect(modelNameFromList({ data: [{ id: "/models/qwen/" }] })).toBe("/models/qwen/");
  });

  it("una lista vacía o rara no inventa nombre", () => {
    expect(modelNameFromList({ data: [] })).toBeNull();
    expect(modelNameFromList({ object: "list" })).toBeNull();
    expect(modelNameFromList(null)).toBeNull();
    expect(modelNameFromList({ data: [{ id: 3 }] })).toBeNull();
  });
});
