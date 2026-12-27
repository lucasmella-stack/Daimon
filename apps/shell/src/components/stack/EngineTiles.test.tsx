// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { EngineRow, EngineTiles, type EngineTile } from "./EngineTiles";

const TILES: EngineTile[] = [
  { id: "piper", name: "Piper", logo: <span />, status: "en uso · Daimon", dot: "en uso" },
  { id: "xtts", name: "XTTS", logo: <span />, status: "instalado", dot: "listo" },
];

function Section({ withMenu = false, withList = false }: { withMenu?: boolean; withList?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <p>afuera</p>
      <EngineTiles label="Voz" tiles={TILES} selected={open} onSelect={(id) => setOpen(open === id ? null : id)}>
        <EngineRow title="Daniela">
          <button type="button">Usar Daniela</button>
        </EngineRow>
      </EngineTiles>
      {/* En la app los menús de un motor se dibujan fuera de la cajita (portal). */}
      {withMenu && open && <div role="menu">un menú del motor</div>}
      {/* La lista de un desplegable (`Select`) también: va en un portal. */}
      {withList && open && (
        <div role="listbox">
          <div role="option" aria-selected="false">
            una opción
          </div>
        </div>
      )}
    </>
  );
}

const tile = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });
const abierto = () => document.querySelector("[data-engine-open]") as HTMLElement | null;

afterEach(cleanup);

describe("EngineTiles: las cajitas de los motores, como las de los proveedores", () => {
  it("cerradas llevan el relleno de Modelos, sin borde", () => {
    render(<Section />);
    expect(tile("Piper").className).toContain("deck-block");
    // La de antes era una caja con borde (`tile ... border`).
    expect(tile("Piper").className).not.toMatch(/\btile\b|\bborder\b/);
  });

  it("abierta no se estira a todo el ancho: queda en su celda y lo de adentro cuelga debajo, encima del resto", () => {
    render(<Section />);
    fireEvent.click(tile("Piper"));

    const caja = abierto()!;
    expect(caja.dataset.engineOpen).toBe("piper");
    // Antes ocupaba la fila entera y corría lo demás.
    expect(caja.className).not.toContain("col-span-full");
    const panel = caja.querySelector("[data-engine-panel]")!;
    expect(panel.className).toContain("absolute");
    expect(panel.className).toContain("top-full");
    expect(panel.textContent).toContain("Daniela");
    // Las otras cajitas siguen en su lugar, cerradas.
    expect(tile("XTTS").getAttribute("aria-pressed")).toBe("false");
  });

  it("se cierra con Escape o tocando afuera, y no al tocar lo de adentro", () => {
    render(<Section />);
    fireEvent.click(tile("Piper"));
    fireEvent.mouseDown(screen.getByRole("button", { name: "Usar Daniela" }));
    expect(abierto()).not.toBeNull();

    fireEvent.mouseDown(screen.getByText("afuera"));
    expect(abierto()).toBeNull();

    fireEvent.click(tile("XTTS"));
    expect(abierto()!.dataset.engineOpen).toBe("xtts");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(abierto()).toBeNull();
  });

  // 29/11: elegir «Lectura y escritura» en el permiso de una conexión cerraba la cajita y no guardaba.
  it("con un desplegable de la cajita abierto, ni elegir una opción ni Escape cierran la cajita", () => {
    render(<Section withList />);
    fireEvent.click(tile("Piper"));
    fireEvent.mouseDown(screen.getByRole("option", { name: "una opción" }));
    expect(abierto()).not.toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(abierto()).not.toBeNull();
    fireEvent.mouseDown(screen.getByText("afuera"));
    expect(abierto()).toBeNull();
  });

  it("con un menú del motor abierto, Escape cierra el menú y no la cajita", () => {
    render(<Section withMenu />);
    fireEvent.click(tile("Piper"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(abierto()).not.toBeNull();
    // Y tocar ese menú (se dibuja fuera de la cajita en la app) tampoco la cierra.
    fireEvent.mouseDown(screen.getByRole("menu"));
    expect(abierto()).not.toBeNull();
  });

  // Lucas, 29/11: lo de adentro cuelga debajo de la cajita; con la cajita al pie de la ventana
  // se abría fuera de la vista y parecía que el clic no había hecho nada.
  it("al abrirse, la pantalla va a lo que cuelga de la cajita; al cerrarse no se mueve", () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      render(<Section />);
      fireEvent.click(tile("XTTS"));
      expect(scrolled).toEqual([abierto()?.querySelector("[data-engine-panel]")]);
      // Con margen arriba del alto de la cabecera: si no, al venir de más abajo (el «+» de otro
      // grupo) quedaba a la vista lo de adentro sin la cajita de la que cuelga.
      expect(scrolled[0]?.className).toContain("scroll-mt-20");
      fireEvent.click(tile("XTTS"));
      expect(scrolled).toHaveLength(1);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("tocar la misma cajita la cierra; tocar otra pasa a esa", () => {
    render(<Section />);
    fireEvent.click(tile("Piper"));
    fireEvent.click(tile("XTTS"));
    expect(abierto()!.dataset.engineOpen).toBe("xtts");
    fireEvent.click(tile("XTTS"));
    expect(abierto()).toBeNull();
  });

  it("con «+», el título lo lleva al lado: abre la cajita donde se agrega y deja el cursor en su primer campo", () => {
    function ConMas() {
      const [open, setOpen] = useState<string | null>(null);
      return (
        <EngineTiles
          label="Voz"
          tiles={TILES}
          selected={open}
          onSelect={(id) => setOpen(open === id ? null : id)}
          add={{ what: "una voz", open: () => setOpen("xtts") }}
        >
          <input aria-label="Nombre de la voz" />
        </EngineTiles>
      );
    }
    render(<ConMas />);
    const mas = screen.getByRole("button", { name: "Agregar una voz" });
    // En la misma línea que el título, no en una cajita aparte.
    expect(mas.parentElement?.textContent).toBe("Voz");
    fireEvent.click(mas);
    expect(tile("XTTS").getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(screen.getByLabelText("Nombre de la voz"));
    // Tocarlo de nuevo no la cierra: el «+» abre, no alterna.
    fireEvent.click(mas);
    expect(tile("XTTS").getAttribute("aria-pressed")).toBe("true");
  });

  it("sin «+» el título va solo", () => {
    render(<Section />);
    expect(screen.queryByRole("button", { name: /^Agregar/ })).toBeNull();
  });
});
