import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { API_PROVIDERS, SUBSCRIPTION_CLIS } from "@daimon/core";

// Los `require` de imágenes son de Metro y no cargan en node: se mira el mapa en el código.
const source = readFileSync(fileURLToPath(new URL("./ModelLogo.tsx", import.meta.url)), "utf8");
const from = source.indexOf("const LOGOS");
const logos = source.slice(from, source.indexOf("\n};", from));
const kimi = source.slice(source.indexOf("const KIMI"), from);

/** Los archivos que el móvil usa para un proveedor: el de siempre y el de los temas claros. */
function filesOf(id: string): { source?: string; onLight?: string } {
  const entry = new RegExp(`^  "?${id}"?: (KIMI|\\{[^}]*\\}),$`, "m").exec(logos)?.[1];
  const body = entry === "KIMI" ? kimi : (entry ?? "");
  const file = (key: string) => new RegExp(`\\b${key}: require\\("[^"]*/providers/([^"]+)"\\)`).exec(body)?.[1];
  return { source: file("source"), onLight: file("onLight") };
}

const branded = [...API_PROVIDERS, ...SUBSCRIPTION_CLIS].filter((provider) => provider.id !== "custom");

describe("los logos de los proveedores en el móvil", () => {
  it.each(branded)("$name lleva el mismo logo que en el escritorio, también en los temas claros", ({ id, logo, logoOnLight }) => {
    expect(filesOf(id)).toEqual({ source: logo, onLight: logoOnLight });
  });

  it("los archivos existen", () => {
    const names = [...source.matchAll(/require\("\.\.\/\.\.\/\.\.\/(shell\/public\/providers\/[^"]+)"\)/g)].map((m) => m[1]!);
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => !existsSync(fileURLToPath(new URL(`../../../${name}`, import.meta.url))))).toEqual([]);
  });
});
