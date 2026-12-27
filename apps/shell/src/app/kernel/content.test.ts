import { describe, expect, it } from "vitest";

import { moduleRows, pointerAvailability } from "./content";
import type { KernelContent, KernelModule } from "./types";

const module = (id: string, status: KernelModule["status"], enabled = true): KernelModule => ({
  id, name: id, domain: id, role: "module", keywords: [], status, enabled,
  sizeBytes: 0, corpusTokens: null, modelName: null, artifactName: null,
});

describe("pointerAvailability: qué pasa con cada módulo que el kernel conoce", () => {
  const modules = [module("uv", "available"), module("bun", "loaded"), module("git", "missing"), module("zod", "available", false)];

  it("con su estado precargado, listo", () => {
    expect(pointerAvailability("uv", modules)).toBe("precargado");
    expect(pointerAvailability("bun", modules)).toBe("precargado");
  });

  it("instalado sin estado precargado: va por texto", () => {
    expect(pointerAvailability("git", modules)).toBe("texto");
  });

  it("apagado desde el panel", () => {
    expect(pointerAvailability("zod", modules)).toBe("apagado");
  });

  it("el kernel lo nombra pero no está instalado (iDott)", () => {
    expect(pointerAvailability("idott", modules)).toBe("no instalado");
  });
});

describe("moduleRows: la lista de módulos que ve la persona", () => {
  const content: KernelContent = {
    sections: [],
    pointers: [
      { id: "uv", description: "gestor de paquetes de Python" },
      { id: "idott", description: "el localizador Bluetooth" },
    ],
  };
  const modules = [module("uv", "loaded"), module("tauri", "missing"), module("zod", "missing", false)];

  it("muestra todos los instalados, también los que el kernel no nombra", () => {
    const rows = moduleRows(content, modules);
    expect(rows.map((row) => row.id)).toEqual(["uv", "tauri", "zod", "idott"]);
    expect(rows.find((row) => row.id === "tauri")).toEqual({ id: "tauri", description: "", availability: "texto" });
    expect(rows.find((row) => row.id === "zod")?.availability).toBe("apagado");
  });

  it("trae la descripción del kernel cuando la hay", () => {
    expect(moduleRows(content, modules)[0]).toEqual({
      id: "uv", description: "gestor de paquetes de Python", availability: "precargado",
    });
  });

  it("lo que el kernel nombra y no está instalado va al final, sin contarse como instalado", () => {
    const rows = moduleRows(content, modules);
    expect(rows.at(-1)).toEqual({ id: "idott", description: "el localizador Bluetooth", availability: "no instalado" });
    expect(rows.filter((row) => row.availability !== "no instalado")).toHaveLength(3);
  });
});
