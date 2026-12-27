import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MODULE_ICON_NAMES } from "@daimon/core";

// Los íconos del teléfono vienen de React Native y no cargan en node: se mira el mapa en el código.
const source = readFileSync(fileURLToPath(new URL("./moduleIcons.ts", import.meta.url)), "utf8");
const mapBody = source.slice(source.indexOf("export const MODULE_ICONS"), source.indexOf("};", source.indexOf("export const MODULE_ICONS")));

describe("los íconos de los módulos en el teléfono", () => {
  it("están todos los que puede pedir el core", () => {
    expect(MODULE_ICON_NAMES.filter((name) => !new RegExp(`\\b${name},`).test(mapBody))).toEqual([]);
  });
});
