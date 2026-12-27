// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { Menu, MenuTrigger, type MenuItem } from "./Menu";

afterEach(() => {
  cleanup();
});

function makeItems(overrides: Partial<MenuItem>[] = []): MenuItem[] {
  const base: MenuItem[] = [
    { id: "alfa", label: "Alfa", hint: "Primera", onSelect: vi.fn() },
    { id: "beta", label: "Beta", hint: "Segunda", onSelect: vi.fn() },
    { id: "gamma", label: "Gamma", onSelect: vi.fn() },
  ];
  overrides.forEach((patch, index) => {
    const current = base[index];
    if (current) Object.assign(current, patch);
  });
  return base;
}

function activeRow(): HTMLElement | null {
  const highlight = document.querySelector("[data-highlight]");
  return highlight?.closest('[role="menuitem"]') as HTMLElement | null;
}

describe("Menu", () => {
  it("expone role menu con sus menuitem, etiquetas y hints", () => {
    render(<Menu items={makeItems()} onClose={vi.fn()} aria-label="Acciones" />);
    expect(screen.getByRole("menu", { name: "Acciones" })).toBeTruthy();
    expect(screen.getAllByRole("menuitem")).toHaveLength(3);
    expect(screen.getByRole("menuitem", { name: /alfa/i })).toBeTruthy();
    expect(screen.getByText("Primera")).toBeTruthy();
  });

  it("al elegir avisa onSelect y después cierra", () => {
    const items = makeItems();
    const onClose = vi.fn();
    render(<Menu items={items} onClose={onClose} aria-label="Acciones" />);
    const gamma = items[2];
    fireEvent.click(screen.getByRole("menuitem", { name: /gamma/i }));
    expect(gamma?.onSelect).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("las flechas mueven el activo y Enter elige, saltando lo deshabilitado", () => {
    const items = makeItems();
    const beta = items[1];
    if (beta) beta.disabled = true;
    const gamma = items[2];
    const onClose = vi.fn();
    render(<Menu items={items} onClose={onClose} aria-label="Acciones" />);
    const menu = screen.getByRole("menu");

    fireEvent.keyDown(menu, { key: "ArrowDown" }); // Alfa
    expect(activeRow()?.textContent).toContain("Alfa");
    fireEvent.keyDown(menu, { key: "ArrowDown" }); // salta Beta → Gamma
    expect(activeRow()?.textContent).toContain("Gamma");
    fireEvent.keyDown(menu, { key: "Enter" });

    expect(gamma?.onSelect).toHaveBeenCalledTimes(1);
    expect(beta?.onSelect).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Home y End van a los extremos habilitados", () => {
    const items = makeItems();
    const alfa = items[0];
    if (alfa) alfa.disabled = true; // para que Home caiga en el primero habilitado
    render(<Menu items={items} onClose={vi.fn()} aria-label="Acciones" />);
    const menu = screen.getByRole("menu");

    fireEvent.keyDown(menu, { key: "End" });
    expect(activeRow()?.textContent).toContain("Gamma");
    fireEvent.keyDown(menu, { key: "Home" });
    expect(activeRow()?.textContent).toContain("Beta");
  });

  it("el resaltado es una sola forma que viaja entre filas", () => {
    const items = makeItems();
    render(<Menu items={items} onClose={vi.fn()} aria-label="Acciones" />);
    const menu = screen.getByRole("menu");

    expect(document.querySelectorAll("[data-highlight]")).toHaveLength(0);
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.querySelectorAll("[data-highlight]")).toHaveLength(1);
    expect(activeRow()?.textContent).toContain("Alfa");
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.querySelectorAll("[data-highlight]")).toHaveLength(1);
    expect(activeRow()?.textContent).toContain("Beta");
  });

  it("el typeahead salta a la primera etiqueta que empieza con lo escrito", () => {
    const items = makeItems();
    const gamma = items[2];
    render(<Menu items={items} onClose={vi.fn()} aria-label="Acciones" />);
    const menu = screen.getByRole("menu");

    fireEvent.keyDown(menu, { key: "g" });
    expect(activeRow()?.textContent).toContain("Gamma");
    fireEvent.keyDown(menu, { key: "Enter" });
    expect(gamma?.onSelect).toHaveBeenCalledTimes(1);
  });

  it("la fila danger se pinta en rojo", () => {
    const items = makeItems();
    const gamma = items[2];
    if (gamma) gamma.danger = true;
    render(<Menu items={items} onClose={vi.fn()} aria-label="Acciones" />);
    expect(screen.getByRole("menuitem", { name: /gamma/i }).className).toContain("text-red-400");
  });
});

describe("Menu: divisoria", () => {
  it("una fila con divider lleva una línea antes, sin título", () => {
    render(<Menu items={makeItems([{}, {}, { divider: true, danger: true }])} onClose={vi.fn()} />);
    const separators = screen.getAllByRole("separator");
    expect(separators).toHaveLength(1);
    expect(separators[0]!.textContent).toBe("");
    expect(separators[0]!.nextElementSibling?.textContent).toContain("Gamma");
  });

  it("arriba del todo no hay nada que separar: sin línea", () => {
    render(<Menu items={makeItems([{ divider: true }])} onClose={vi.fn()} />);
    expect(screen.queryByRole("separator")).toBeNull();
  });
});

describe("MenuTrigger", () => {
  it("es un botón de menú y refleja el estado abierto en aria-expanded", () => {
    const { rerender } = render(
      <MenuTrigger label="Crear o adjuntar" open={false}>
        <span>+</span>
      </MenuTrigger>,
    );
    const trigger = screen.getByRole("button", { name: "Crear o adjuntar" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    rerender(
      <MenuTrigger label="Crear o adjuntar" open>
        <span>+</span>
      </MenuTrigger>,
    );
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
  });

  it("llama a onClick al pulsarlo", () => {
    const onClick = vi.fn();
    render(
      <MenuTrigger label="Menú" open={false} onClick={onClick}>
        <span>+</span>
      </MenuTrigger>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Menú" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("Menu: entrada de las filas", () => {
  // Con framer, cada fila repetía su entrada al terminarla (medido en WebKitGTK a ~350 ms
  // de abrir: la opacidad volvía a 0) — el pestañeo que veía Lucas, 25/10. Una animación de
  // CSS corre una sola vez, cuando la fila aparece.
  it("entran con una animación de CSS escalonada, 70 ms + 38 ms por fila", () => {
    render(<Menu items={makeItems()} onClose={vi.fn()} aria-label="Acciones" />);
    const rows = screen.getAllByRole("menuitem");
    expect(rows.map((row) => row.classList.contains("menu-row-in"))).toEqual([true, true, true]);
    expect(rows.map((row) => row.style.animationDelay)).toEqual(["70ms", "108ms", "146ms"]);
  });
});

describe("Menu: submenú", () => {
  function withSubmenu() {
    const cursor = vi.fn();
    const items: MenuItem[] = [
      { id: "rename", label: "Cambiar nombre", onSelect: vi.fn() },
      {
        id: "open",
        label: "Abrir en",
        onSelect: () => {},
        submenu: [
          { id: "window", label: "Nueva ventana", onSelect: vi.fn() },
          { id: "cursor", label: "Cursor", section: "Abrir en", onSelect: cursor },
        ],
      },
    ];
    return { items, cursor };
  }

  it("pasar el mouse por la fila abre sus opciones al costado, y elegir una cierra todo", () => {
    const { items, cursor } = withSubmenu();
    const onClose = vi.fn();
    render(<Menu items={items} onClose={onClose} aria-label="Sesión" />);
    expect(screen.queryByRole("menu", { name: "Abrir en" })).toBeNull();
    const row = screen.getByRole("menuitem", { name: /abrir en/i });
    expect(row.getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.pointerEnter(row);
    const submenu = screen.getByRole("menu", { name: "Abrir en" });
    expect(submenu.closest("[data-menu-submenu]")).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: /cursor/i }));
    expect(cursor).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("hacer clic en la fila abre el submenú sin cerrar el menú", () => {
    const { items } = withSubmenu();
    const onClose = vi.fn();
    render(<Menu items={items} onClose={onClose} aria-label="Sesión" />);
    fireEvent.click(screen.getByRole("menuitem", { name: /abrir en/i }));
    expect(screen.getByRole("menu", { name: "Abrir en" })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("con el teclado: flecha derecha entra al submenú y flecha izquierda vuelve", () => {
    const { items } = withSubmenu();
    render(<Menu items={items} onClose={vi.fn()} aria-label="Sesión" />);
    const root = screen.getByRole("menu", { name: "Sesión" });
    fireEvent.keyDown(root, { key: "ArrowDown" });
    fireEvent.keyDown(root, { key: "ArrowDown" });
    fireEvent.keyDown(root, { key: "ArrowRight" });
    const submenu = screen.getByRole("menu", { name: "Abrir en" });
    expect(document.activeElement).toBe(submenu);
    fireEvent.keyDown(submenu, { key: "ArrowLeft" });
    expect(screen.queryByRole("menu", { name: "Abrir en" })).toBeNull();
    expect(document.activeElement).toBe(root);
  });
});

// Lucas, 3/12: filas en una línea, «crear» en otro color, y menús encadenados con las flechas.
describe("Menu: ajustes del 3/12", () => {
  it("la etiqueta va en una línea y entera en el title", () => {
    render(<Menu items={[{ id: "x", label: "una-rama-con-un-nombre-larguísimo", onSelect: vi.fn() }]} onClose={vi.fn()} />);
    const label = screen.getByText("una-rama-con-un-nombre-larguísimo");
    expect(label.className).toContain("truncate");
    expect(label.getAttribute("title")).toBe("una-rama-con-un-nombre-larguísimo");
  });

  it("accent pinta la fila con el color de los repos; danger sigue en rojo", () => {
    render(
      <Menu
        items={[
          { id: "a", label: "Crear", accent: true, onSelect: vi.fn() },
          { id: "d", label: "Borrar", danger: true, onSelect: vi.fn() },
          { id: "n", label: "Normal", onSelect: vi.fn() },
        ]}
        onClose={vi.fn()}
      />,
    );
    const [crear, borrar, normal] = screen.getAllByRole("menuitem");
    expect(crear!.className).toContain("text-(--color-repo-title)");
    expect(borrar!.className).toContain("text-red-400");
    expect(normal!.className).toContain("text-ink");
    expect(normal!.className).not.toContain("text-(--color-repo-title)");
  });

  it("onLeave: ↓ en la última y ↑ en la primera avisan; en el medio, no", () => {
    const onLeave = vi.fn();
    render(<Menu items={makeItems()} onClose={vi.fn()} onLeave={onLeave} />);
    const menu = screen.getByRole("menu");
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(onLeave).toHaveBeenCalledWith(-1);
    onLeave.mockClear();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(onLeave).not.toHaveBeenCalled();
    fireEvent.keyDown(menu, { key: "End" });
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(onLeave).toHaveBeenCalledWith(1);
  });

  it("sin onLeave las flechas se quedan en el borde, como siempre", () => {
    render(<Menu items={makeItems()} onClose={vi.fn()} />);
    const menu = screen.getByRole("menu");
    fireEvent.keyDown(menu, { key: "End" });
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(activeRow()?.textContent).toContain("Gamma");
  });
});
