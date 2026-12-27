// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PtyTerminalApi } from "../../hooks/usePtyTerminal";
import { TerminalView } from "./TerminalView";
import css from "../../index.css?raw";

afterEach(cleanup);

function fakeApi() {
  const detach = vi.fn();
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
  };
  return { api, detach };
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

  it("en el encabezado, como Claude: la única terminal también tiene ×, y cierra el panel (17/12)", () => {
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
