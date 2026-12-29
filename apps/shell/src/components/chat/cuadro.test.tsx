// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { splitCuadros } from "@daimon/core";

import { MessageBubble } from "./MessageBubble";

/**
 * «necesito poder visualizar las cosas» y «que Daimon tenga un paquete para explicar con
 * cuadros con dibujos y definiciones». El modelo escribe un bloque ```cuadro con una lista corta y el chat
 * lo dibuja: pasos con flechas, partes de algo o barras, y debajo las definiciones.
 */

const EMBALSE = {
  titulo: "Cómo funciona un embalse",
  tipo: "pasos",
  items: [{ nombre: "Río" }, { nombre: "Represa", nota: "junta el agua" }, { nombre: "Turbina" }, { nombre: "Luz" }],
  definiciones: [{ termino: "Turbina", significado: "rueda que gira con el agua" }],
};

function block(data: unknown): string {
  return "```cuadro\n" + JSON.stringify(data) + "\n```";
}

afterEach(() => cleanup());

describe("splitCuadros", () => {
  it("separa la prosa del cuadro y respeta el orden", () => {
    const parts = splitCuadros(`Antes.\n\n${block(EMBALSE)}\n\nDespués.`);
    expect(parts.map((part) => part.kind)).toEqual(["text", "cuadro", "text"]);
    expect(parts[1]).toMatchObject({ kind: "cuadro", data: { titulo: "Cómo funciona un embalse", tipo: "pasos" } });
  });

  it("el modelo local lo marca ```json: con la forma del cuadro también se dibuja", () => {
    const parts = splitCuadros("Mirá:\n\n```json\n" + JSON.stringify(EMBALSE) + "\n```\n\nListo.");
    expect(parts.map((part) => part.kind)).toEqual(["text", "cuadro", "text"]);
  });

  it("otro json queda como texto", () => {
    const text = 'Ejemplo:\n```json\n{"nombre": "Lucas"}\n```';
    expect(splitCuadros(text)).toEqual([{ kind: "text", text }]);
  });

  it("un texto sin cuadro queda igual", () => {
    expect(splitCuadros("hola")).toEqual([{ kind: "text", text: "hola" }]);
  });

  it("un cuadro todavía abierto (se está escribiendo) no muestra el JSON a medias", () => {
    const parts = splitCuadros('Mirá:\n\n```cuadro\n{"titulo": "Emb');
    expect(parts).toEqual([{ kind: "text", text: "Mirá:\n\n" }, { kind: "dibujando" }]);
  });

  it("el del modelo local (```json) a medio escribir tampoco se ve crudo; otro json, sí", () => {
    expect(splitCuadros('Mirá:\n\n```json\n{"titulo": "Emb')).toEqual([{ kind: "text", text: "Mirá:\n\n" }, { kind: "dibujando" }]);
    const other = 'Mirá:\n\n```json\n{"nombre": "Lu';
    expect(splitCuadros(other)).toEqual([{ kind: "text", text: other }]);
  });

  it.each([
    ["JSON roto", "```cuadro\n{titulo: mal}\n```"],
    ["tipo desconocido", block({ ...EMBALSE, tipo: "torta" })],
    ["sin pasos", block({ ...EMBALSE, items: [] })],
    ["barras sin valor", block({ ...EMBALSE, tipo: "barras" })],
  ])("un cuadro mal escrito (%s) se muestra como texto, no se pierde", (_name, text) => {
    const parts = splitCuadros(text);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ kind: "roto" });
  });
});

describe("el cuadro en la burbuja del chat", () => {
  it.each([
    { writing: true, dice: "Dibujando el cuadro…", caso: "mientras lo escribe" },
    { writing: undefined, dice: "El cuadro quedó sin terminar.", caso: "si la respuesta se cortó ahí" },
  ])("un cuadro a medias dice «$dice» $caso", ({ writing, dice }) => {
    const content = `Mirá:\n\n${block(EMBALSE).slice(0, 60)}`;
    render(<MessageBubble message={{ role: "assistant", content }} index={1} writing={writing} />);
    expect(screen.getByText(/cuadro/).textContent).toBe(dice);
  });

  it("dibuja los pasos y las definiciones, sin el bloque crudo", () => {
    const content = `Te lo muestro.\n\n${block(EMBALSE)}`;
    render(<MessageBubble message={{ role: "assistant", content }} index={0} />);
    const figure = screen.getByRole("figure", { name: "Cómo funciona un embalse" });
    expect(figure.textContent).toContain("Represa");
    expect(figure.textContent).toContain("junta el agua");
    expect(figure.textContent).toContain("rueda que gira con el agua");
    expect(screen.queryByText(/```cuadro/)).toBeNull();
    expect(screen.getByText(/Te lo muestro/)).toBeTruthy();
  });

  it("las barras miden lo que valen", () => {
    const content = block({
      titulo: "Tiempo por paso",
      tipo: "barras",
      items: [
        { nombre: "Modelo", valor: 14.5 },
        { nombre: "Compu", valor: 1.2 },
      ],
    });
    render(<MessageBubble message={{ role: "assistant", content }} index={0} />);
    const bars = screen.getAllByTestId("cuadro-barra");
    expect(bars[0]!.style.width).toBe("100%");
    expect(parseFloat(bars[1]!.style.width)).toBeCloseTo((1.2 / 14.5) * 100, 1);
  });

  it("barras que valen todas lo mismo se dibujan como partes, con sus notas", () => {
    const content = block({
      titulo: "RAM contra disco",
      tipo: "barras",
      items: [
        { nombre: "Velocidad", nota: "RAM rápida, disco lento", valor: 1 },
        { nombre: "Persistencia", nota: "RAM se borra al apagar", valor: 1 },
      ],
    });
    render(<MessageBubble message={{ role: "assistant", content }} index={0} />);
    expect(screen.queryAllByTestId("cuadro-barra")).toHaveLength(0);
    expect(screen.getByRole("figure", { name: "RAM contra disco" }).textContent).toContain("RAM se borra al apagar");
  });

  it("una respuesta sale con formato: tabla, negrita, código y cita, sin las marcas", () => {
    const content = "Va:\n\n| Opción | Precio |\n|---|---:|\n| VPS | 6 USD |\n\n**Mi pick:** el VPS.\n\n> Sin apuro\n\n```sql\nSELECT 1;\n```";
    const { container } = render(<MessageBubble message={{ role: "assistant", content }} index={0} />);
    expect(screen.getByRole("cell", { name: "6 USD" })).toBeTruthy();
    expect(container.querySelector("strong")?.textContent).toBe("Mi pick:");
    expect(container.querySelector("blockquote")?.textContent).toContain("Sin apuro");
    expect(container.querySelector("pre code")?.textContent).toContain("SELECT 1;");
    expect(container.textContent).not.toMatch(/\*\*|```|\|---/);
  });

  it("los renglones sueltos siguen siendo renglones", () => {
    const { container } = render(<MessageBubble message={{ role: "assistant", content: "uno\ndos\ntres" }} index={0} />);
    expect(container.querySelectorAll("p br")).toHaveLength(2);
  });

  it("un enlace web se abre afuera, y uno que no es web no es un enlace", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    render(<MessageBubble message={{ role: "assistant", content: "Mirá [la guía](https://example.com/guia) o [esto](file:///etc/hosts)" }} index={0} />);
    fireEvent.click(screen.getByRole("link", { name: "la guía" }));
    expect(open).toHaveBeenCalledWith("https://example.com/guia", "_blank", "noopener,noreferrer");
    expect(screen.queryByRole("link", { name: "esto" })).toBeNull();
    open.mockRestore();
  });

  it("lo que escribió la persona se muestra tal cual", () => {
    const { container } = render(<MessageBubble message={{ role: "user", content: "**así** lo escribí" }} index={0} />);
    expect(container.textContent).toContain("**así** lo escribí");
  });
});
