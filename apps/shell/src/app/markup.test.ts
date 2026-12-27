import { describe, expect, it } from "vitest";

import { parseInline, parseMarkup } from "@daimon/core";

describe("parseInline", () => {
  it("separa código, negrita, cursiva y enlaces del texto", () => {
    expect(parseInline("Da `7.335`, **sí**, *ojo* y [doc](https://a.b/c).")).toEqual([
      { kind: "text", text: "Da " },
      { kind: "code", text: "7.335" },
      { kind: "text", text: ", " },
      { kind: "text", text: "sí", bold: true },
      { kind: "text", text: ", " },
      { kind: "text", text: "ojo", italic: true },
      { kind: "text", text: " y " },
      { kind: "link", text: "doc", href: "https://a.b/c" },
      { kind: "text", text: "." },
    ]);
  });

  it("una negrita con código adentro: el código sale como código, y en negrita", () => {
    expect(parseInline("**`python -m venv`**: crea")).toEqual([
      { kind: "code", text: "python -m venv", bold: true },
      { kind: "text", text: ": crea" },
    ]);
    expect(parseInline("**ver _esto_ ya**")).toEqual([
      { kind: "text", text: "ver ", bold: true },
      { kind: "text", text: "esto", bold: true, italic: true },
      { kind: "text", text: " ya", bold: true },
    ]);
  });

  it("adentro del código no vale otro formato", () => {
    expect(parseInline("`a **b** c`")).toEqual([{ kind: "code", text: "a **b** c" }]);
  });

  it("un enlace que no es de la web queda como texto", () => {
    expect(parseInline("[clic](javascript:alert(1))")).toEqual([{ kind: "text", text: "clic)" }]);
    expect(parseInline("[x](file:///etc/passwd)")).toEqual([{ kind: "text", text: "x" }]);
  });

  it("los guiones bajos de un nombre no son cursiva", () => {
    expect(parseInline("usá snake_case_name")).toEqual([{ kind: "text", text: "usá snake_case_name" }]);
    expect(parseInline("el archivo_v2_ final")).toEqual([{ kind: "text", text: "el archivo_v2_ final" }]);
    expect(parseInline("es _así_ nomás")).toEqual([
      { kind: "text", text: "es " },
      { kind: "text", text: "así", italic: true },
      { kind: "text", text: " nomás" },
    ]);
  });

  it("una comilla sin cerrar queda tal cual", () => {
    expect(parseInline("a `b")).toEqual([{ kind: "text", text: "a `b" }]);
  });
});

describe("parseMarkup", () => {
  it("la respuesta de la cuenta: párrafo y código en línea", () => {
    expect(parseMarkup("Da 7.335.\n\n`(15/100*48900) = 7.335`")).toEqual([
      { kind: "paragraph", inlines: [{ kind: "text", text: "Da 7.335." }] },
      { kind: "paragraph", inlines: [{ kind: "code", text: "(15/100*48900) = 7.335" }] },
    ]);
  });

  it("un bloque de código guarda su lenguaje y su texto sin tocar", () => {
    expect(parseMarkup("Mirá:\n```py\nx = **1**\n\ny = 2\n```\nListo")).toEqual([
      { kind: "paragraph", inlines: [{ kind: "text", text: "Mirá:" }] },
      { kind: "code", lang: "py", text: "x = **1**\n\ny = 2" },
      { kind: "paragraph", inlines: [{ kind: "text", text: "Listo" }] },
    ]);
  });

  it("un bloque sin cerrar (la respuesta todavía llega) es código hasta el final", () => {
    expect(parseMarkup("```\nconst a = 1")).toEqual([{ kind: "code", lang: "", text: "const a = 1" }]);
  });

  it("listas con viñetas y numeradas, con su número de arranque", () => {
    expect(parseMarkup("- uno\n- **dos**\n\n3. tres\n4) cuatro")).toEqual([
      {
        kind: "list",
        ordered: false,
        start: 1,
        items: [[{ kind: "text", text: "uno" }], [{ kind: "text", text: "dos", bold: true }]],
      },
      {
        kind: "list",
        ordered: true,
        start: 3,
        items: [[{ kind: "text", text: "tres" }], [{ kind: "text", text: "cuatro" }]],
      },
    ]);
  });

  it("títulos (hasta tres niveles) y citas", () => {
    expect(parseMarkup("# Uno\n#### Cuatro\n> dice\n> algo")).toEqual([
      { kind: "heading", level: 1, inlines: [{ kind: "text", text: "Uno" }] },
      { kind: "heading", level: 3, inlines: [{ kind: "text", text: "Cuatro" }] },
      { kind: "quote", inlines: [{ kind: "text", text: "dice\nalgo" }] },
    ]);
  });

  it("un párrafo conserva sus renglones y la línea horizontal no se muestra", () => {
    expect(parseMarkup("a\nb\n---\nc")).toEqual([
      { kind: "paragraph", inlines: [{ kind: "text", text: "a\nb" }] },
      { kind: "paragraph", inlines: [{ kind: "text", text: "c" }] },
    ]);
  });

  it("texto vacío no da piezas", () => {
    expect(parseMarkup("")).toEqual([]);
    expect(parseMarkup("\n\n  \n")).toEqual([]);
  });

  it("una tabla sale con encabezado, filas y sus columnas de números, aunque venga pegada a un párrafo", () => {
    const text = (value: string) => [{ kind: "text", text: value }];
    expect(parseMarkup("Va:\n| Opción | Precio |\n|---|---:|\n| VPS \\| nube | **6** USD |\n| Otra |\n\nListo")).toEqual([
      { kind: "paragraph", inlines: text("Va:") },
      {
        kind: "table",
        right: [false, true],
        head: [text("Opción"), text("Precio")],
        rows: [
          [text("VPS | nube"), [{ kind: "text", text: "6", bold: true }, { kind: "text", text: " USD" }]],
          [text("Otra"), []],
        ],
      },
      { kind: "paragraph", inlines: text("Listo") },
    ]);
  });

  it("un renglón con una barra, sin las rayas debajo, sigue siendo texto", () => {
    expect(parseMarkup("a | b\nc | d")).toEqual([{ kind: "paragraph", inlines: [{ kind: "text", text: "a | b\nc | d" }] }]);
    expect(parseMarkup("a | b\n---\nc")).toHaveLength(2);
  });
});
