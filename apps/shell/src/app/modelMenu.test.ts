import { describe, expect, it } from "vitest";

import { filterModels } from "@daimon/core";

const MODELS = [
  { name: "deepseek-v4-pro", provider: "DeepSeek" },
  { name: "deepseek-flash", provider: "DeepSeek" },
  { name: "glm-5.2", provider: "Zhipu" },
  { name: "Daimon-O", provider: "Local" },
];
const text = (m: (typeof MODELS)[number]) => `${m.name} ${m.provider}`;

describe("filterModels", () => {
  it("cada palabra tiene que estar, sin importar mayúsculas", () => {
    expect(filterModels(MODELS, "Deep FLASH", text).map((m) => m.name)).toEqual(["deepseek-flash"]);
    expect(filterModels(MODELS, "zhipu", text).map((m) => m.name)).toEqual(["glm-5.2"]);
  });

  it("las tildes no cuentan", () => {
    expect(filterModels([{ name: "Modelo rápido", provider: "" }], "rapido", text)).toHaveLength(1);
  });

  it("sin búsqueda devuelve la misma lista, y nada si no coincide nada", () => {
    expect(filterModels(MODELS, "   ", text)).toBe(MODELS);
    expect(filterModels(MODELS, "gpt", text)).toEqual([]);
  });
});
