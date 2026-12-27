import { describe, expect, it } from "vitest";
import { pickShared, SHARED_DEFAULTS, SHARED_SETTING_KEYS } from "@daimon/core";

import { DEFAULT_SETTINGS } from "../hooks/useDaimonSettings";

describe("los Ajustes compartidos de fábrica", () => {
  it("son los mismos que los del escritorio (el teléfono arranca igual)", () => {
    expect(pickShared(DEFAULT_SETTINGS)).toEqual(pickShared(SHARED_DEFAULTS));
  });

  it("cada clave compartida tiene su valor de fábrica", () => {
    expect(Object.keys(SHARED_DEFAULTS).sort()).toEqual([...SHARED_SETTING_KEYS].sort());
  });
});
