// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { CreationMenu } from "./CreationMenu";

/**
 * El menú de creación del `+` (Create menu de bencho.dev): la pulsación abre a
 * los 95ms, el panel se despliega desde la esquina del botón y se cierra con un
 * pointerdown fuera de su caja visible o con Escape. El resaltado es una sola
 * forma y el teclado navega con flechas. Acá se fija el comportamiento, que es
 * lo que un refactor de la animación podría romper sin que se note.
 */

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup() {
  const handlers = {
    onAttachFolder: vi.fn(),
    onOpenCanvas: vi.fn(),
    onOpenBrowser: vi.fn(),
    onOpenComputer: vi.fn(),
    onOpenCodeAgent: vi.fn(),
    onPrefixDraft: vi.fn(),
    onCapturePhoto: vi.fn(),
  };
  render(<CreationMenu {...handlers} />);
  return {
    ...handlers,
    trigger: screen.getByRole("button", { name: "Crear o adjuntar" }),
    canvas: () => screen.queryByRole("menuitem", { name: /Abrir canvas/ }),
  };
}

describe("CreationMenu", () => {
  it("abre el menú al pulsar el + y lo anuncia", () => {
    const { trigger, canvas } = setup();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(canvas()).toBeNull();

    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(canvas()).toBeTruthy();
    expect(screen.getAllByRole("menuitem")).toHaveLength(9);
  });

  // Lucas, 20/12: con las nueve opciones el menú tapaba media pantalla. Va más chico y con scroll.
  it("el menú tiene una altura tope y se recorre con scroll", () => {
    const { trigger } = setup();
    fireEvent.click(trigger);
    const menu = screen.getByRole("menu");
    expect(menu.className).toMatch(/\bmax-h-/);
    expect(menu.className).toMatch(/\boverflow-y-auto\b/);
  });

  it("con el teclado, la fila elegida se trae a la vista", () => {
    const scrolled: string[] = [];
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function () {
      scrolled.push(this.textContent ?? "");
    };
    try {
      const { trigger } = setup();
      fireEvent.click(trigger);
      fireEvent.keyDown(screen.getByRole("menu"), { key: "End" });
      expect(scrolled.at(-1)).toContain("Qué podés crear");
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  // Lucas, 20/12: un solo chat. El + ofrece todo junto, y la carpeta se adjunta como la foto.
  it("un solo menú con todo: adjuntar foto y carpeta primero, después crear y operar", () => {
    const { trigger, onAttachFolder } = setup();
    fireEvent.click(trigger);
    const labels = screen.getAllByRole("menuitem").map((row) => row.querySelector(".font-medium")?.textContent);
    expect(labels).toEqual([
      "Tomar foto / adjuntar",
      "Adjuntar carpeta",
      "Abrir canvas",
      "Crear app / web",
      "Crear imagen",
      "Abrir navegador",
      "Usar la computadora",
      "Agente de código",
      "Qué podés crear",
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: /Adjuntar carpeta/ }));
    expect(onAttachFolder).toHaveBeenCalledTimes(1);
  });

  // La pieza estándar (`MenuTrigger`) abre con el clic, no con un temporizador
  // de pulsación propio: se conserva lo que importa, que el pointerdown solo
  // no abre y el clic sí.
  it("no abre con el pointerdown solo; abre al pulsar el +", () => {
    const { trigger, canvas } = setup();
    fireEvent.pointerDown(trigger);
    expect(canvas()).toBeNull();
    fireEvent.click(trigger);
    expect(canvas()).toBeTruthy();
  });

  it("elige una opción, dispara su acción y cierra", () => {
    const { trigger, onPrefixDraft, canvas } = setup();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitem", { name: /Crear app \/ web/ }));
    expect(onPrefixDraft).toHaveBeenCalledTimes(1);
    expect(onPrefixDraft).toHaveBeenCalledWith(expect.stringContaining("bloque ```html```"));
    expect(canvas()).toBeNull();
  });

  it("cierra con un pointerdown fuera de la caja visible del panel", () => {
    const { trigger, canvas } = setup();
    fireEvent.click(trigger);
    expect(canvas()).toBeTruthy();
    // Lejos de cualquier caja real (jsdom mide todo en 0): cae fuera del panel.
    fireEvent.pointerDown(document, { clientX: 9999, clientY: 9999 });
    expect(canvas()).toBeNull();
  });

  it("cierra con Escape", () => {
    const { trigger, canvas } = setup();
    fireEvent.click(trigger);
    expect(canvas()).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(canvas()).toBeNull();
  });

  it("las flechas mueven el resaltado y Enter ejecuta la fila activa", () => {
    const { trigger, onAttachFolder } = setup();
    // Con la pieza estándar el menú toma el foco al abrirse y navega desde ahí.
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("menu", { name: "Crear o adjuntar" });
    // Primer ArrowDown resalta la primera fila; el segundo baja a adjuntar carpeta.
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    fireEvent.keyDown(menu, { key: "Enter" });
    expect(onAttachFolder).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("con prefers-reduced-motion abre igual", () => {
    vi.spyOn(window, "matchMedia").mockImplementation(((query: string) => ({
      matches: query.includes("reduce"),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia);

    const { trigger, canvas } = setup();
    fireEvent.click(trigger);
    expect(canvas()).toBeTruthy();
  });
});
