// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PaneTabs } from "./PaneTabs";

afterEach(() => cleanup());

/** Lucas, 17/12: las pestañas del costado como las de Claude, cada una con su × para cerrarla. */
describe("PaneTabs", () => {
  const setup = () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(<PaneTabs panes={["terminal", "diff", "browser"]} active="diff" onSelect={onSelect} onClose={onClose} />);
    return { onSelect, onClose };
  };

  it("una pestaña por panel abierto, con la activa marcada", () => {
    setup();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Terminal", "Cambios", "Navegador"]);
    expect(screen.getByRole("tab", { name: "Cambios" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Terminal" }).getAttribute("aria-selected")).toBe("false");
  });

  it("con más de dos paneles sólo la del frente lleva nombre a la vista; las otras, su ícono con el nombre al señalarla", () => {
    setup();
    const label = (name: string) => screen.getByRole("tab", { name }).querySelector("span:last-child")!;
    expect(label("Cambios").classList.contains("sr-only")).toBe(false);
    expect(label("Terminal").classList.contains("sr-only")).toBe(true);
    expect(screen.getByRole("tab", { name: "Terminal" }).title).toBe("Terminal");
    cleanup();
    render(<PaneTabs panes={["terminal", "diff"]} active="diff" onSelect={vi.fn()} onClose={vi.fn()} />);
    expect(label("Terminal").classList.contains("sr-only")).toBe(false);
  });

  it("tocar una pestaña la trae al frente", () => {
    const { onSelect, onClose } = setup();
    fireEvent.click(screen.getByRole("tab", { name: "Navegador" }));
    expect(onSelect).toHaveBeenCalledWith("browser");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("cada pestaña tiene su × y cierra sólo ese panel", () => {
    const { onSelect, onClose } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Cerrar Terminal" }));
    expect(onClose).toHaveBeenCalledWith("terminal");
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getAllByRole("button", { name: /^Cerrar / })).toHaveLength(3);
  });

  it("el botón del medio del mouse también la cierra, como en el navegador", () => {
    const { onClose } = setup();
    fireEvent(screen.getByRole("tab", { name: "Navegador" }), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(onClose).toHaveBeenCalledWith("browser");
  });

  it("el panel que trae sus propias pestañas (la Terminal) no repite la suya cuando está al frente (17/12)", () => {
    render(<PaneTabs panes={["terminal", "diff"]} active="terminal" ownTabs={["terminal"]} onSelect={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Cambios" })).toBeTruthy();
    cleanup();
    // Detrás de otro panel sí está, para poder volver a ella.
    render(<PaneTabs panes={["terminal", "diff"]} active="diff" ownTabs={["terminal"]} onSelect={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole("tab", { name: "Terminal" })).toBeTruthy();
  });
});
