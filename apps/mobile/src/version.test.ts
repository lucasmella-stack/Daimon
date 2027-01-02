import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as { version?: string; expo?: { version: string } };

describe("la versión de la app del móvil", () => {
  it("es la misma que la del escritorio: con ella pregunta si hay una más nueva", () => {
    expect(read("../app.json").expo?.version).toBe(read("../../desktop/src-tauri/tauri.conf.json").version);
  });

  it("el botón de actualizar lleva a la sección del README con las dos descargas", () => {
    const readme = readFileSync(new URL("../../../README.md", import.meta.url), "utf8");
    const section = readme.split(/^## /m).find((part) => part.startsWith("El móvil\n"));
    expect(section).toContain("/releases/latest/download/daimon-android.apk");
    expect(section).toContain("/releases/latest/download/daimon-android-32.apk");
  });
});
