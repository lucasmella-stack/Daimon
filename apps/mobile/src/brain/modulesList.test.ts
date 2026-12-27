import { describe, expect, it } from "vitest";
import type { KernelModule } from "@daimon/core";

import { byLabel, powerCount, toggleTheme } from "./modulesList";

const module = (name: string, enabled?: boolean): KernelModule =>
  ({ id: name, name, domain: "", role: "skill", keywords: [], status: "ready", enabled, sizeBytes: 0, corpusTokens: 0, modelName: null, artifactName: null }) as unknown as KernelModule;

describe("el orden de los módulos de un grupo", () => {
  it("por el nombre que se lee, sin mirar mayúsculas ni el prefijo interno", () => {
    const list = [module("zod"), module("Bun"), { ...module("skill_astro"), id: "skill_astro" }];
    expect(byLabel(list).map((item) => item.name)).toEqual(["skill_astro", "Bun", "zod"]);
  });

  it("no toca la lista que recibe", () => {
    const list = [module("b"), module("a")];
    byLabel(list);
    expect(list.map((item) => item.name)).toEqual(["b", "a"]);
  });
});

describe("cuántos están encendidos, para el título del grupo", () => {
  it("cuenta los encendidos sobre el total; sin el campo, encendido", () => {
    expect(powerCount([module("a", true), module("b", false), module("c")])).toBe("2 de 3");
  });

  it("todos encendidos se dice corto", () => {
    expect(powerCount([module("a"), module("b")])).toBe("2");
  });
});

describe("plegar un grupo", () => {
  it("tocarlo lo pliega y tocarlo de nuevo lo abre", () => {
    expect(toggleTheme([], "python")).toEqual(["python"]);
    expect(toggleTheme(["python", "web"], "python")).toEqual(["web"]);
  });
});
