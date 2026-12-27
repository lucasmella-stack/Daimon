// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Mark } from "../../app/imageMarkup";
import { MarkupEditor } from "./MarkupEditor";

afterEach(cleanup);

const SRC = "data:image/png;base64,FOTO";

/** La foto mide 800×600 y en pantalla se ve a 400×300: un píxel de pantalla son dos de la foto. */
function open(overrides: Partial<React.ComponentProps<typeof MarkupEditor>> = {}) {
  const compose = vi.fn(async (_src: string, _marks: Mark[]) => ({ base64: "MARCADA", mime: "image/jpeg" }));
  const onSave = vi.fn();
  const onClose = vi.fn();
  render(<MarkupEditor src={SRC} onSave={onSave} onClose={onClose} compose={compose} {...overrides} />);
  const img = screen.getByAltText("Foto a marcar") as HTMLImageElement;
  Object.defineProperty(img, "naturalWidth", { value: 800 });
  Object.defineProperty(img, "naturalHeight", { value: 600 });
  fireEvent.load(img);
  const surface = screen.getByTestId("markup-surface");
  surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) });
  return { compose, onSave, onClose, surface };
}

function drag(surface: Element, from: [number, number], to: [number, number]) {
  fireEvent.pointerDown(surface, { clientX: from[0], clientY: from[1], pointerId: 1 });
  fireEvent.pointerMove(surface, { clientX: to[0], clientY: to[1], pointerId: 1 });
  fireEvent.pointerUp(surface, { clientX: to[0], clientY: to[1], pointerId: 1 });
}

const save = () => fireEvent.click(screen.getByRole("button", { name: "Guardar" }));

function pickShape(label: string) {
  fireEvent.click(screen.getByRole("button", { name: /^Formas/ }));
  fireEvent.click(screen.getByRole("button", { name: label }));
}

describe("MarkupEditor", () => {
  it("un rectángulo arrastrado va a la foto en sus píxeles, con el rojo y el grosor medio", async () => {
    const { compose, onSave, surface } = open();
    pickShape("Rectángulo");
    drag(surface, [100, 50], [200, 150]);
    save();
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ base64: "MARCADA", mime: "image/jpeg" }));
    expect(compose).toHaveBeenCalledWith(SRC, [
      { kind: "rect", from: [200, 100], to: [400, 300], color: "#ff3b30", width: 8 },
    ]);
  });

  it("el menú de formas trae las de Claude, en su orden", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: /^Formas/ }));
    const menu = screen.getByRole("dialog", { name: "Formas" });
    expect(Array.from(menu.querySelectorAll("button")).map((item) => item.textContent)).toEqual([
      "Línea", "Flecha", "Rectángulo", "Elipse", "Paso", "Ocultar",
    ]);
  });

  it("elegir una forma la deja puesta y el botón de formas lo dice", () => {
    open();
    pickShape("Flecha");
    expect(screen.queryByRole("dialog", { name: "Formas" })).toBeNull();
    const button = screen.getByRole("button", { name: "Formas: Flecha" });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Lápiz" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("línea, flecha, elipse y ocultar se arrastran y van a la foto en sus píxeles", async () => {
    const { compose, surface } = open({ pixelate: () => null });
    for (const label of ["Línea", "Flecha", "Elipse", "Ocultar"]) {
      pickShape(label);
      drag(surface, [10, 20], [30, 40]);
    }
    save();
    await waitFor(() => expect(compose).toHaveBeenCalled());
    const red = { color: "#ff3b30", width: 8 };
    expect(compose.mock.calls[0]![1]).toEqual([
      { kind: "line", from: [20, 40], to: [60, 80], ...red },
      { kind: "arrow", from: [20, 40], to: [60, 80], ...red },
      { kind: "ellipse", from: [20, 40], to: [60, 80], ...red },
      { kind: "redact", from: [20, 40], to: [60, 80], block: 16 },
    ]);
    expect(surface.querySelectorAll("line, polyline, ellipse, rect")).toHaveLength(5);
  });

  it("ocultar se ve pixelado en la pantalla en su lugar, y mientras se arrastra es un recuadro", () => {
    const pixelate = vi.fn((_img: HTMLImageElement, _box: { x: number; y: number; w: number; h: number }, _block: number) => "data:image/png;base64,PIX");
    const { surface } = open({ pixelate });
    pickShape("Ocultar");
    fireEvent.pointerDown(surface, { clientX: 10, clientY: 20, pointerId: 1 });
    fireEvent.pointerMove(surface, { clientX: 30, clientY: 40, pointerId: 1 });
    expect(surface.querySelector("image")).toBeNull();
    expect(surface.querySelector("rect")!.getAttribute("stroke-dasharray")).not.toBeNull();
    fireEvent.pointerUp(surface, { clientX: 30, clientY: 40, pointerId: 1 });
    const patch = surface.querySelector("image")!;
    expect(patch.getAttribute("href")).toBe("data:image/png;base64,PIX");
    expect(["x", "y", "width", "height"].map((name) => patch.getAttribute(name))).toEqual(["20", "40", "40", "40"]);
    expect(pixelate).toHaveBeenCalledWith(expect.any(HTMLImageElement), { x: 20, y: 40, w: 40, h: 40 }, 16);
  });

  it("si la pantalla no puede pixelar, ocultar se ve tapado de negro", () => {
    const { surface } = open({ pixelate: () => null });
    pickShape("Ocultar");
    drag(surface, [10, 20], [30, 40]);
    expect(surface.querySelector("image")).toBeNull();
    expect(surface.querySelector("rect")!.getAttribute("fill")).toBe("#000000");
  });

  it("un clic sin arrastrar con una forma no deja una marca invisible", async () => {
    const { compose, surface } = open();
    pickShape("Rectángulo");
    drag(surface, [10, 10], [10, 10]);
    drag(surface, [0, 0], [5, 5]);
    save();
    await waitFor(() => expect(compose).toHaveBeenCalled());
    expect(compose.mock.calls[0]![1]).toHaveLength(1);
  });

  it("cada clic con Paso pone el número siguiente, y Ctrl+Z devuelve el número", async () => {
    const { compose, surface } = open();
    pickShape("Paso");
    drag(surface, [10, 10], [10, 10]);
    drag(surface, [50, 50], [50, 50]);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    drag(surface, [90, 90], [90, 90]);
    save();
    await waitFor(() => expect(compose).toHaveBeenCalled());
    expect(compose.mock.calls[0]![1]).toEqual([
      { kind: "step", at: [20, 20], n: 1, color: "#ff3b30", radius: 32 },
      { kind: "step", at: [180, 180], n: 2, color: "#ff3b30", radius: 32 },
    ]);
    expect(Array.from(surface.querySelectorAll("text")).map((label) => label.textContent)).toEqual(["1", "2"]);
  });

  it("arranca con el lápiz y Ctrl+Z borra la última marca", async () => {
    const { compose, surface } = open();
    expect(screen.getByRole("button", { name: "Lápiz" }).getAttribute("aria-pressed")).toBe("true");
    drag(surface, [10, 10], [20, 20]);
    drag(surface, [30, 30], [40, 40]);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    save();
    await waitFor(() => expect(compose).toHaveBeenCalled());
    const marks = compose.mock.calls[0]![1];
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ kind: "pen", points: [[20, 20], [40, 40]] });
  });

  it("texto: un clic abre dónde escribir y Enter lo deja en la foto", async () => {
    const { compose, surface } = open();
    fireEvent.click(screen.getByRole("button", { name: "Texto" }));
    // El clic no puede llevarse el foco: el cuadro recién abierto se cerraba vacío (28/10).
    expect(fireEvent.pointerDown(surface, { clientX: 40, clientY: 30, pointerId: 1 })).toBe(false);
    const input = screen.getByRole("textbox", { name: "Texto de la marca" });
    fireEvent.change(input, { target: { value: "acá" } });
    fireEvent.keyDown(input, { key: "Enter" });
    save();
    await waitFor(() => expect(compose).toHaveBeenCalled());
    expect(compose.mock.calls[0]![1]).toEqual([
      { kind: "text", at: [80, 60], text: "acá", color: "#ff3b30", size: 32 },
    ]);
    // En pantalla, la misma línea base que en la imagen final (no `dominant-baseline`).
    const shown = surface.querySelector("text")!;
    expect(shown.getAttribute("y")).toBe(String(60 + 32 * 0.8));
    expect(shown.getAttribute("dominant-baseline")).toBeNull();
  });

  it("el color y el grosor elegidos van en la marca", async () => {
    const { compose, surface } = open();
    fireEvent.click(screen.getByRole("button", { name: "Color" }));
    fireEvent.click(screen.getByRole("button", { name: "Azul" }));
    fireEvent.click(screen.getByRole("button", { name: "Grosor" }));
    fireEvent.click(screen.getByRole("button", { name: "Grueso" }));
    drag(surface, [0, 0], [5, 5]);
    save();
    await waitFor(() => expect(compose).toHaveBeenCalled());
    expect(compose.mock.calls[0]![1][0]).toMatchObject({ color: "#0a84ff", width: 16 });
  });

  it("Escape y la cruz cierran sin rehacer la foto", () => {
    const { compose, onClose } = open();
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Cerrar sin guardar" }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(compose).not.toHaveBeenCalled();
  });

  it("mientras guarda, Escape y la cruz no cierran (lo guardado no llega a un editor cerrado)", async () => {
    let finish: (value: { base64: string; mime: string }) => void = () => {};
    const compose = vi.fn(() => new Promise<{ base64: string; mime: string }>((resolve) => (finish = resolve)));
    const { onSave, onClose, surface } = open({ compose });
    drag(surface, [0, 0], [5, 5]);
    save();
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Cerrar sin guardar" }));
    expect(onClose).not.toHaveBeenCalled();
    finish({ base64: "MARCADA", mime: "image/jpeg" });
    await waitFor(() => expect(onSave).toHaveBeenCalled());
  });

  it("guardar sin marcas cierra y deja la foto como estaba", () => {
    const { compose, onSave, onClose } = open();
    save();
    expect(compose).not.toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("si no se pudo armar la imagen, lo dice y no cierra", async () => {
    const compose = vi.fn(async () => {
      throw new Error("sin memoria");
    });
    const { onSave, onClose, surface } = open({ compose });
    drag(surface, [0, 0], [5, 5]);
    save();
    expect((await screen.findByRole("alert")).textContent).toContain("sin memoria");
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
