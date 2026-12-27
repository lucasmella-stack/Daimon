import { describe, expect, it } from "vitest";
import { FREE_GROUP, sectionOf, type BotModelCatalog, type BotModelOption } from "@daimon/core";

import { pickerRows, pickerTap, searchBottom } from "./modelPickerRows";

const option = (ref: string, model: string, provider: string | null): BotModelOption => ({
  ref,
  model,
  provider,
  variants: [],
});

const catalog: BotModelCatalog = {
  local: option("local", "daimon-o", null),
  cloud: [option("connection:ds/flash", "DeepSeek Flash", "deepseek"), option("connection:ds/pro", "DeepSeek Pro", "deepseek")],
  cloud_default: "connection:ds/flash",
};
const text = (o: BotModelOption) => `${o.model} ${o.provider ?? ""}`;

// Lucas, 3/12: el Equipo fijo debajo de la lista en las dos pestañas, como en el escritorio.
describe("pickerRows", () => {
  it("cada pestaña lista lo suyo y el Equipo está en las dos", () => {
    expect(pickerRows(catalog, "local", "", text, true)).toEqual({ recent: [], options: [catalog.local], showTeam: true });
    expect(pickerRows(catalog, "cloud", "", text, true)).toEqual({ recent: [], options: catalog.cloud, showTeam: true });
  });

  it("sin Equipo (la charla) no lo muestra", () => {
    expect(pickerRows(catalog, "local", "", text, false).showTeam).toBe(false);
  });

  it("la búsqueda filtra modelos sin tildes ni mayúsculas, y al Equipo por su nombre o su título", () => {
    expect(pickerRows(catalog, "cloud", "PRO", text, true)).toEqual({ recent: [], options: [catalog.cloud[1]], showTeam: false });
    expect(pickerRows(catalog, "cloud", "equipo", text, true)).toEqual({ recent: [], options: [], showTeam: true });
    expect(pickerRows(catalog, "local", "peon", text, true).showTeam).toBe(true);
  });

  it("sin catálogo no hay modelos, pero el Equipo sigue", () => {
    expect(pickerRows(null, "cloud", "", text, true)).toEqual({ recent: [], options: [], showTeam: true });
  });

  it("en Nube los gratis van primero, con su propio título, y los demás siguen en su orden", () => {
    const gratis: BotModelOption = { ...option("connection:or/nemotron:free", "Nemotron (free)", "openrouter"), free: true };
    const conGratis: BotModelCatalog = { ...catalog, cloud: [...catalog.cloud, gratis] };

    const rows = pickerRows(conGratis, "cloud", "", text, false);

    expect(rows.options.map((o) => o.ref)).toEqual(["connection:or/nemotron:free", "connection:ds/flash", "connection:ds/pro"]);
    expect(rows.options.map(sectionOf)).toEqual([FREE_GROUP, "deepseek", "deepseek"]);
  });
});

// Lucas, 23/12: con muchos modelos, los que se vienen usando tienen que estar al principio.
describe("pickerRows: recientes", () => {
  const varios: BotModelCatalog = {
    ...catalog,
    cloud: ["a", "b", "c", "d", "e"].map((name) => option(`connection:x/${name}`, name, "deepseek")),
  };
  const refs = (list: readonly BotModelOption[]) => list.map((o) => o.model).join("");

  it("van arriba, del último al más viejo, y no se repiten abajo", () => {
    const rows = pickerRows(varios, "cloud", "", text, false, ["connection:x/d", "local", "connection:x/quitado", "connection:x/b"]);
    expect([refs(rows.recent), refs(rows.options)]).toEqual(["db", "ace"]);
  });

  it("son tres como mucho", () => {
    const rows = pickerRows(varios, "cloud", "", text, false, ["e", "d", "c", "b"].map((n) => `connection:x/${n}`));
    expect([refs(rows.recent), refs(rows.options)]).toEqual(["edc", "ab"]);
  });

  it("si todos entran a la vista no se separa nada", () => {
    expect(pickerRows(catalog, "cloud", "", text, false, ["connection:ds/pro"]).recent).toEqual([]);
  });
});

describe("pickerTap", () => {
  it("sin catálogo el toque vuelve a pedir la lista en vez de quedar trabado", () => {
    expect(pickerTap(true, null)).toBe("retry");
  });
  it("con catálogo abre el panel", () => {
    expect(pickerTap(true, catalog)).toBe("open");
  });
  it("sin el modelo elegido (su carga falló) el toque también vuelve a pedir, no queda trabado", () => {
    expect(pickerTap(false, catalog)).toBe("retry");
    expect(pickerTap(false, null)).toBe("retry");
  });
});

// Lucas, 27/12: buscaba un modelo, tocaba el que encontraba y el desplegable se cerraba sin elegirlo.
describe("buscar con el teclado abierto", () => {
  const WINDOW = 780;
  const KEYBOARD = 320;
  const PANEL = 200;

  it("el desplegable de la charla sube por encima del teclado", () => {
    expect(searchBottom(WINDOW, PANEL, 70, 40)).toBeGreaterThanOrEqual(KEYBOARD);
  });

  it("uno que ya estaba arriba no se mueve", () => {
    expect(searchBottom(WINDOW, PANEL, 500, 40)).toBe(500);
  });

  it("en una pantalla baja no se sale por arriba", () => {
    const bottom = searchBottom(400, 300, 20, 40);
    expect(400 - bottom - 300).toBeGreaterThanOrEqual(40);
  });
});
