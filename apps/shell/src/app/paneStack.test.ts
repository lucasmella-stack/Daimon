import { describe, expect, it } from "vitest";

import { closePane, openPane, togglePane, type PaneStack } from "./paneStack";

describe("openPane", () => {
  it("agrega una ventana sin sacar las que ya estaban abiertas", () => {
    const stack: PaneStack = ["files"];
    expect(openPane(stack, "terminal")).toEqual(["files", "terminal"]);
  });

  it("no duplica una ventana que ya está abierta, y devuelve la misma referencia", () => {
    const stack: PaneStack = ["files", "terminal"];
    // `toBe`, no `toEqual`: el bail-out de `openPane` devuelve el mismo
    // array cuando el pane ya está abierto, y React se apoya en esa
    // referencia estable para no re-renderizar. `toEqual` pasaría igual
    // con una copia nueva y no probaría nada del corte anticipado.
    expect(openPane(stack, "files")).toBe(stack);
  });
});

describe("closePane", () => {
  it("saca la ventana cerrada y deja las demás intactas y en orden", () => {
    const stack: PaneStack = ["files", "terminal", "browser"];
    expect(closePane(stack, "terminal")).toEqual(["files", "browser"]);
  });

  it("cerrar la última ventana abierta deja la pila vacía", () => {
    const stack: PaneStack = ["terminal"];
    expect(closePane(stack, "terminal")).toEqual([]);
  });
});

describe("togglePane", () => {
  it("abre lo que estaba cerrado y cierra lo que estaba abierto", () => {
    expect(togglePane(["summary"], "folder")).toEqual(["summary", "folder"]);
    expect(togglePane(["summary", "folder"], "summary")).toEqual(["folder"]);
  });
});
