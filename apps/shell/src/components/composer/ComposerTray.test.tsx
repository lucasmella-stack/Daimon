// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { ComposerTray } from "./ComposerTray";

/**
 * Bandeja del patrón "A tray slides out from behind": colapsa a 0fr cuando está
 * cerrada (sin huella en el layout) y se despliega DESDE DETRÁS de la caja. Los
 * tests dejan cerrado el contrato: si la bandeja se reemplaza por un aviso
 * suelto alrededor de la caja, si cerrada sigue siendo enfocable, o si cambia
 * el lado/tono, fallan acá.
 *
 * Nota sobre `inert`: jsdom no implementa la semántica de inert (no bloquea el
 * foco acá), así que el contrato que se puede probar es el ATRIBUTO — es lo que
 * el navegador real traduce en "no focuseable".
 */

afterEach(() => cleanup());

/** La bandeja del lado indicado (su envoltorio, que es la grilla animada). */
function banda(side: "top" | "bottom"): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-composer-tray="${side}"]`);
  if (!el) throw new Error(`no hay bandeja ${side}`);
  return el;
}

/** El recuadro visible de la bandeja (el que lleva fondo y borde). */
function recuadro(side: "top" | "bottom"): HTMLElement {
  const el = banda(side).querySelector<HTMLElement>(".bg-field");
  if (!el) throw new Error(`la bandeja ${side} no tiene recuadro`);
  return el;
}

describe("ComposerTray: abre y cierra sin dejar rastro", () => {
  it("abierta expande la grilla, muestra a sus hijos y los deja enfocables", () => {
    render(
      <ComposerTray side="bottom" open>
        <button type="button">Quitar</button>
      </ComposerTray>,
    );

    const tray = banda("bottom");
    expect(tray.getAttribute("aria-hidden")).not.toBe("true");
    expect(tray.hasAttribute("inert")).toBe(false);
    // La fila de la grilla es la que anima 0fr → 1fr.
    expect(tray.className).toContain("grid-rows-[1fr]");

    const boton = screen.getByRole("button", { name: "Quitar" });
    boton.focus();
    expect(document.activeElement).toBe(boton);
    // La opacidad vive en el recuadro: así el contenido entero se desvanece.
    expect(recuadro("bottom").className).toContain("opacity-100");
  });

  it("cerrada colapsa a 0fr, queda oculta y su contenido es inerte", () => {
    render(
      <ComposerTray side="bottom" open={false}>
        <button type="button">Quitar</button>
      </ComposerTray>,
    );

    const tray = banda("bottom");
    expect(tray.getAttribute("aria-hidden")).toBe("true");
    expect(tray.hasAttribute("inert")).toBe(true);
    expect(tray.className).toContain("grid-rows-[0fr]");
    // El recorte es lo que esconde el contenido mientras la fila mide 0.
    expect(tray.querySelector(".overflow-hidden")).not.toBeNull();
    expect(recuadro("bottom").className).toContain("opacity-0");
  });

  it("cerrada no deja margen de solape: nada de huella en el layout", () => {
    render(
      <ComposerTray side="bottom" open={false}>
        <span>aviso</span>
      </ComposerTray>,
    );

    // Con la bandeja cerrada el envoltorio mide 0: si el `-mt-4` siguiera
    // puesto, la caja se correría 16px sin que se vea nada.
    expect(banda("bottom").className).not.toContain("-mt-4");
  });
});

describe("ComposerTray: la geometría de cada lado", () => {
  it("la inferior se mete por debajo de la caja: bordes y esquinas de abajo", () => {
    render(
      <ComposerTray side="bottom" open>
        <span>aviso</span>
      </ComposerTray>,
    );

    expect(banda("bottom").className).toContain("-mt-4");
    const caja = recuadro("bottom");
    expect(caja.className).toContain("rounded-b-[1.2rem]");
    expect(caja.className).toContain("border-t-0");
    expect(caja.className).toContain("pt-5");
    expect(caja.className).toContain("pb-2");
  });

  it("la superior es el espejo: bordes y esquinas de arriba", () => {
    render(
      <ComposerTray side="top" open>
        <span>aviso</span>
      </ComposerTray>,
    );

    expect(banda("top").className).toContain("-mb-4");
    const caja = recuadro("top");
    expect(caja.className).toContain("rounded-t-[1.2rem]");
    expect(caja.className).toContain("border-b-0");
    expect(caja.className).toContain("pb-5");
    expect(caja.className).toContain("pt-2");
  });

  it("ambas son más apagadas que la caja: bg-field, ancho adentro y texto del tema", () => {
    render(
      <ComposerTray side="bottom" open>
        <span>aviso</span>
      </ComposerTray>,
    );

    expect(banda("bottom").className).toContain("mx-3");
    const caja = recuadro("bottom");
    expect(caja.className).toContain("bg-field");
    expect(caja.className).toContain("px-4");
    expect(caja.className).toContain("text-xs");
    expect(caja.className).toContain("text-ink-faint");
  });

  it("al abrirse se desliza desde atrás: cerrada tira hacia la caja", () => {
    const { rerender } = render(
      <ComposerTray side="bottom" open={false}>
        <span>aviso</span>
      </ComposerTray>,
    );

    // Cerrada, la inferior sube (hacia dentro de la caja); abierta se acomoda.
    expect(recuadro("bottom").className).toContain("-translate-y-2");
    rerender(
      <ComposerTray side="bottom" open>
        <span>aviso</span>
      </ComposerTray>,
    );
    expect(recuadro("bottom").className).toContain("translate-y-0");

    // La superior, al revés: cerrada baja (también hacia dentro de la caja).
    rerender(
      <ComposerTray side="top" open={false}>
        <span>aviso</span>
      </ComposerTray>,
    );
    expect(recuadro("top").className).toContain("translate-y-2");
  });
});

describe("ComposerTray: tono", () => {
  it("neutral usa el borde del tema y no tiñe nada de rojo", () => {
    render(
      <ComposerTray side="bottom" open tone="neutral">
        <span>aviso</span>
      </ComposerTray>,
    );

    const caja = recuadro("bottom");
    expect(caja.className).toContain("border-composer-border");
    expect(caja.className).not.toContain("border-red-400/30");
    expect(caja.className).not.toContain("text-red-300");
    // El tono vive en la bandeja, no en los hijos.
    expect(banda("bottom").className).not.toContain("border-red-400/30");
  });

  it("warn tiñe sólo el borde de la bandeja", () => {
    render(
      <ComposerTray side="bottom" open tone="warn">
        <span>aviso</span>
      </ComposerTray>,
    );

    expect(recuadro("bottom").className).toContain("border-red-400/30");
    expect(recuadro("bottom").className).not.toContain("border-composer-border");
  });
});

describe("ComposerTray: respeta «reducir movimiento»", () => {
  it("apaga la transición de la grilla y la del contenido", () => {
    render(
      <ComposerTray side="bottom" open>
        <span>aviso</span>
      </ComposerTray>,
    );

    expect(banda("bottom").className).toContain("motion-reduce:transition-none");
    expect(recuadro("bottom").className).toContain("motion-reduce:transition-none");
  });
});
