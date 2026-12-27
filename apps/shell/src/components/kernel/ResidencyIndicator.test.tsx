// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import type { KernelResidency } from "../../app/kernel/types";
import { ResidencyIndicator } from "./ResidencyIndicator";

function residency(overrides: Partial<KernelResidency>): KernelResidency {
  return {
    state: "unknown",
    domain: null,
    tokens: null,
    sinceSeconds: null,
    detail: "detalle de prueba",
    ...overrides,
  };
}

/**
 * El nivel de residencia se lee en el punto de color dentro del badge; el texto
 * es siempre neutro para que sea legible en tema claro.
 */
function dotFor(label: string): HTMLElement {
  const badge = screen.getByText(label);
  const dot = badge.querySelector<HTMLElement>("[data-testid='residency-dot']");
  if (!dot) throw new Error(`sin punto de color en "${label}"`);
  return dot;
}

/**
 * El semáforo de verdad: cinco estados reales, no un booleano.
 *
 * Hay dos maneras de mentir acá y las dos ya pasaron en este repo: pintar
 * verde sin prueba (lo que había antes del 12/9) y pintar rojo con el kernel
 * andando (lo que había entre el 12/9 y el 15/9, cuando el veredicto salía de
 * un contador del slot que en realidad mide otra cosa). Los tests de abajo
 * cubren las dos.
 */
afterEach(cleanup);

describe("ResidencyIndicator", () => {
  it("working: verde, nombra el mecanismo (por KV) y lleva dominio y tokens en el título", () => {
    render(
      <ResidencyIndicator
        residency={residency({
          state: "working", domain: "bun", tokens: 2124, sinceSeconds: 12,
          detail: "el último turno de bun se resolvió por KV hace 12 s",
        })}
      />,
    );
    const badge = screen.getByText("kernel funcionando por KV");
    // El badge es neutro para todos los estados: el nivel vive en el punto.
    expect(badge.className).toMatch(/bg-field/);
    expect(badge.className).toMatch(/text-ink-muted/);
    expect(badge.getAttribute("title")).toBe(
      `${(2124).toLocaleString()} tokens de bun servidos desde el KV`,
    );
    expect(dotFor("kernel funcionando por KV").className).toMatch(/emerald/);
  });

  it("working: nunca dice 'residente', porque eso afirmaría algo que no se puede saber", () => {
    render(
      <ResidencyIndicator
        residency={residency({ state: "working", domain: "bun", tokens: 2124, sinceSeconds: 1 })}
      />,
    );
    // llama-server no expone qué prefijo tiene cacheado un slot: afirmar que
    // el combo está ahí AHORA sería inventar. Lo probado es que se usó.
    expect(screen.queryByText(/residente/i)).toBeNull();
  });

  it("ready: azul, NUNCA rojo ni ámbar — 'todavía no se usó' no es una falla", () => {
    render(
      <ResidencyIndicator
        residency={residency({
          state: "ready",
          detail: "los estados coinciden con el motor vivo; todavía no se usó ninguno en esta sesión",
        })}
      />,
    );
    const badge = screen.getByText("listo, sin usar todavía");
    // El caso normal después de un reboot: el restore es perezoso. Pintarlo
    // como problema manda a buscar un bug que no existe, y "recompilar"
    // mandaría a quemar 13 minutos de CPU para nada.
    expect(badge.className).toMatch(/bg-field/);
    expect(badge.className).not.toMatch(/amber/);
    expect(badge.className).not.toMatch(/red/);
    const dot = dotFor("listo, sin usar todavía");
    expect(dot.className).toMatch(/sky/);
    expect(dot.className).not.toMatch(/amber/);
    expect(dot.className).not.toMatch(/red/);
    expect(screen.queryByText("requiere recompilar")).toBeNull();
  });

  it("stale: ámbar, dice 'requiere recompilar' y NUNCA verde", () => {
    render(
      <ResidencyIndicator
        residency={residency({
          state: "stale",
          detail: "los estados nativos se compilaron con otra configuración del motor y hay que recompilarlos",
        })}
      />,
    );
    const badge = screen.getByText("requiere recompilar");
    // El texto del badge ya no va en ámbar (ilegible en claro): el ámbar queda
    // en el punto, que marca el nivel.
    expect(badge.className).not.toMatch(/amber/);
    expect(badge.className).toMatch(/bg-field/);
    const dot = dotFor("requiere recompilar");
    expect(dot.className).toMatch(/amber/);
    expect(dot.className).not.toMatch(/emerald/);
    expect(dot.className).not.toMatch(/green/);
    expect(
      screen.getByText("los estados nativos se compilaron con otra configuración del motor y hay que recompilarlos"),
    ).toBeTruthy();
  });

  it("unknown: gris, NUNCA verde, y muestra el detail", () => {
    render(
      <ResidencyIndicator
        residency={residency({ state: "unknown", detail: "no se pudo leer la configuración viva del motor" })}
      />,
    );
    const badge = screen.getByText("no se puede verificar");
    // El corazón de la tarea: un `unknown` pintado de verde es la mentira que
    // esto existe para no repetir. El badge queda neutro y el gris en el punto.
    expect(badge.className).not.toMatch(/emerald/);
    expect(badge.className).not.toMatch(/green/);
    expect(badge.className).toMatch(/bg-field/);
    const dot = dotFor("no se puede verificar");
    expect(dot.className).not.toMatch(/emerald/);
    expect(dot.className).not.toMatch(/green/);
    expect(screen.queryByText("kernel funcionando por KV")).toBeNull();
    expect(screen.getByText("no se pudo leer la configuración viva del motor")).toBeTruthy();
  });

  it("absent: ámbar y dice que no hay estados nativos", () => {
    render(
      <ResidencyIndicator
        residency={residency({
          state: "absent",
          detail: "no hay estados nativos configurados; el conocimiento va por texto",
        })}
      />,
    );
    const badge = screen.getByText("sin estados nativos");
    // El caso reportado: ámbar sobre fondo claro era ilegible. El badge pasa a
    // neutro; el nivel sigue en el punto.
    expect(badge.className).not.toMatch(/amber/);
    expect(badge.className).toMatch(/bg-field/);
    expect(badge.className).toMatch(/text-ink-muted/);
    const dot = dotFor("sin estados nativos");
    expect(dot.className).toMatch(/amber/);
    expect(dot.className).not.toMatch(/emerald/);
  });

  it("el detail siempre queda a la vista, también en verde", () => {
    // Antes el detail se escondía cuando el badge estaba verde. Con `working`
    // el detail es justo lo interesante — cuándo fue ese turno — así que
    // esconderlo perdía el dato que hace verificable el color.
    render(
      <ResidencyIndicator
        residency={residency({
          state: "working", domain: "git", tokens: 10, sinceSeconds: 600,
          detail: "el último turno de git se resolvió por KV hace 10 min",
        })}
      />,
    );
    expect(screen.getByText("el último turno de git se resolvió por KV hace 10 min")).toBeTruthy();
  });
});
