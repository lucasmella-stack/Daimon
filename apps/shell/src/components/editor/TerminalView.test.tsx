// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PtyTerminalApi } from "../../hooks/usePtyTerminal";
import { TerminalView } from "./TerminalView";
import css from "../../index.css?raw";

afterEach(cleanup);

function fakeApi() {
  const detach = vi.fn();
  const marked = { text: "" };
  const listeners = new Set<() => void>();
  const mark = (text: string) => {
    marked.text = text;
    listeners.forEach((listener) => listener());
  };
  const api: PtyTerminalApi = {
    attach: vi.fn(() => detach),
    notify: vi.fn(),
    type: vi.fn(),
    clear: vi.fn(),
    syncTheme: vi.fn(),
    tabs: [{ id: 1, label: "daimon", folder: "" }],
    activeId: 1,
    addTab: vi.fn(),
    selectTab: vi.fn(),
    showPort: vi.fn(() => false),
    closeTab: vi.fn(),
    selection: vi.fn(() => marked.text),
    clearSelection: vi.fn(() => mark("")),
    onSelection: vi.fn((listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  };
  return { api, detach, mark };
}

describe("TerminalView", () => {
  it("con la fila del encabezado, sus pestañas, el + y Limpiar van ahí y no en una fila propia", () => {
    const { api } = fakeApi();
    const slot = document.createElement("div");
    document.body.appendChild(slot);
    const { container } = render(<TerminalView api={api} headerSlot={slot} />);
    expect(slot.querySelector('[role="tablist"]')).not.toBeNull();
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Nueva terminal" }));
    expect(api.addTab).toHaveBeenCalledTimes(1);
    slot.remove();
  });

  it("oculta detrás de otro panel no pone nada en ninguna fila", () => {
    const { api } = fakeApi();
    render(<TerminalView api={api} headerSlot={null} />);
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("muestra la terminal en su pantalla y al desmontar la saca, sin cerrarla", () => {
    const { api, detach } = fakeApi();
    const { container, unmount } = render(<TerminalView api={api} />);
    expect(api.attach).toHaveBeenCalledWith(container.querySelector("[data-terminal-screen]"));
    unmount();
    expect(detach).toHaveBeenCalledTimes(1);
  });

  it("no hay «Limpiar»: dejaba medio prompt a la vista y confundía", () => {
    const { api } = fakeApi();
    const slot = document.createElement("div");
    document.body.appendChild(slot);
    render(<TerminalView api={api} />);
    render(<TerminalView api={api} headerSlot={slot} />);
    expect(screen.queryByRole("button", { name: "Limpiar" })).toBeNull();
    expect(screen.queryByText("Limpiar")).toBeNull();
    slot.remove();
  });

  it("dice en qué carpeta está cada terminal y permite abrir otra aunque tenga marco", () => {
    const { api } = fakeApi();
    render(<TerminalView api={api} />);
    expect(screen.getByRole("tab", { name: "daimon" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Nueva terminal" }));
    expect(api.addTab).toHaveBeenCalledTimes(1);
  });

  it("la única terminal no se cierra; con varias, cada una sí", () => {
    const { api } = fakeApi();
    const { rerender } = render(<TerminalView api={api} />);
    expect(screen.queryByRole("button", { name: /^Cerrar/ })).toBeNull();
    const two = {
      ...api,
      tabs: [...api.tabs, { id: 2, label: "uno", folder: "repos/uno" }],
    };
    rerender(<TerminalView api={two} />);
    fireEvent.click(screen.getByRole("tab", { name: "uno" }));
    expect(api.selectTab).toHaveBeenCalledWith(2);
    fireEvent.click(screen.getByRole("button", { name: "Cerrar uno" }));
    expect(api.closeTab).toHaveBeenCalledWith(2);
  });

  it("en el encabezado: la única terminal también tiene ×, y cierra el panel (17/12)", () => {
    const { api } = fakeApi();
    const onClosePane = vi.fn();
    const slot = document.createElement("div");
    document.body.appendChild(slot);
    render(<TerminalView api={api} headerSlot={slot} onClosePane={onClosePane} />);
    fireEvent.click(screen.getByRole("button", { name: "Cerrar daimon" }));
    expect(onClosePane).toHaveBeenCalledTimes(1);
    expect(api.closeTab).not.toHaveBeenCalled();
    slot.remove();
  });

  it("en el encabezado, con varias, la × cierra esa terminal y no el panel", () => {
    const { api } = fakeApi();
    const onClosePane = vi.fn();
    const slot = document.createElement("div");
    document.body.appendChild(slot);
    const two = { ...api, tabs: [...api.tabs, { id: 2, label: "tienda", folder: "tienda" }] };
    render(<TerminalView api={two} headerSlot={slot} onClosePane={onClosePane} />);
    fireEvent.click(screen.getByRole("button", { name: "Cerrar tienda" }));
    expect(api.closeTab).toHaveBeenCalledWith(2);
    expect(onClosePane).not.toHaveBeenCalled();
    slot.remove();
  });

  it("no hereda el espaciado de letra del cuerpo: cortaba la última letra de cada línea", () => {
    expect(css).toMatch(/\[data-terminal-screen\] \.xterm \{\s*letter-spacing: 0;/);
  });

  it("usa el mismo fondo que el chat", () => {
    const { api } = fakeApi();
    const { container } = render(<TerminalView api={api} />);
    expect(container.firstElementChild!.className).toContain("bg-(--ed-chat-bg)");
  });

  it("al cambiar el tema relee los colores", () => {
    const { api } = fakeApi();
    const { rerender } = render(<TerminalView api={api} theme="dark" />);
    vi.mocked(api.syncTheme).mockClear();
    rerender(<TerminalView api={api} theme="light" />);
    expect(api.syncTheme).toHaveBeenCalledTimes(1);
  });
});

// 28/12: «cuando seleccionamos en el terminal con el ratón debe aparecer un botón de adjuntar al chat».
describe("TerminalView · adjuntar lo marcado", () => {
  const button = () => screen.queryByRole("button", { name: "Adjuntar al chat" });

  async function select(mark: (text: string) => void, text: string) {
    fireEvent.pointerDown(document.querySelector("[data-terminal-screen]")!, { button: 0 });
    await act(async () => mark(text));
    // Mientras se arrastra no tapa lo que se está marcando.
    expect(button()).toBeNull();
    // Se suelta afuera de la terminal.
    fireEvent.pointerUp(document.body);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
  }

  it("al soltar aparece el botón; tocado, manda lo marcado y lo desmarca", async () => {
    const { api, mark } = fakeApi();
    const onAttach = vi.fn();
    render(<TerminalView api={api} onAttachSelection={onAttach} />);
    expect(button()).toBeNull();
    await select(mark, "error: falta el puerto");
    fireEvent.click(button()!);
    expect(onAttach.mock.calls).toEqual([["error: falta el puerto"]]);
    expect(api.clearSelection).toHaveBeenCalledTimes(1);
    expect(button()).toBeNull();
  });

  it("un clic sin marcar nada no lo muestra", async () => {
    const { api, mark } = fakeApi();
    render(<TerminalView api={api} onAttachSelection={vi.fn()} />);
    await select(mark, "");
    expect(button()).toBeNull();
  });

  it("si se desmarca, se va", async () => {
    const { api, mark } = fakeApi();
    render(<TerminalView api={api} onAttachSelection={vi.fn()} />);
    await select(mark, "algo");
    expect(button()).toBeTruthy();
    await act(async () => mark(""));
    expect(button()).toBeNull();
  });

  it("sin un chat donde adjuntarlo no se ofrece", async () => {
    const { api, mark } = fakeApi();
    render(<TerminalView api={api} />);
    await select(mark, "algo");
    expect(button()).toBeNull();
  });
});
