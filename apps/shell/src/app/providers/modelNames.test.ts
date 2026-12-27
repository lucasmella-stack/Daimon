import { afterEach, describe, expect, it } from "vitest";

import { modelLabel, modelName, rememberModelNames } from "./modelNames";

describe("modelNames: el nombre publicado de un modelo", () => {
  // DeepSeek sacó V4.1 Flash con el id `deepseek-flash`: el id no dice la versión.
  it("DeepSeek: el id lleva al nombre con su versión", () => {
    expect(modelName("deepseek-flash")).toBe("DeepSeek V4.1 Flash");
    expect(modelLabel("deepseek-v4-pro")).toBe("DeepSeek V4 Pro");
  });

  it("un id que no está en la tabla se muestra tal cual, sin inventar nombre", () => {
    expect(modelName("glm-5.2")).toBeNull();
    expect(modelLabel("glm-5.2")).toBe("glm-5.2");
  });
});

describe('nombres que publica el proveedor', () => {
  afterEach(() => rememberModelNames(undefined));

  it('ganan a la tabla escrita a mano', () => {
    rememberModelNames({ 'deepseek-flash': 'DeepSeek V4.1 Flash 1017' });
    expect(modelLabel('deepseek-flash')).toBe('DeepSeek V4.1 Flash 1017');
    expect(modelName('deepseek-flash')).toBe('DeepSeek V4.1 Flash 1017');
  });

  it('sin respuesta del proveedor queda la tabla', () => {
    rememberModelNames(undefined);
    expect(modelLabel('deepseek-flash')).toBe('DeepSeek V4.1 Flash');
  });
});
