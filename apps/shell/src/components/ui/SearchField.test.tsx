// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState, type ComponentProps } from "react";

import { SearchField } from "./SearchField";

// `useReducedMotion` se lee en cada render; se espía para forzar el apagado
// sin reemplazar el resto de framer-motion.
const reducedMotion = vi.hoisted(() => ({ value: false }));
vi.mock("framer-motion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("framer-motion")>();
  return { ...actual, useReducedMotion: () => reducedMotion.value };
});

afterEach(() => {
  cleanup();
  reducedMotion.value = false;
});

type Props = ComponentProps<typeof SearchField>;

/** Controlado como lo usaría una pantalla: el valor vive en el padre. */
function Harness({ initial = "", ...rest }: Partial<Props> & { initial?: string } = {}) {
  const [value, setValue] = useState(initial);
  return <SearchField value={value} onChange={setValue} aria-label="Buscar" {...rest} />;
}

function boxOf(input: HTMLElement): HTMLElement {
  const box = input.closest<HTMLElement>('[data-part="search-box"]');
  if (!box) throw new Error("no se encontró la caja de búsqueda");
  return box;
}

describe("SearchField", () => {
  it("es un searchbox con su etiqueta y su placeholder", () => {
    render(<Harness placeholder="Buscar en el workspace…" />);
    const input = screen.getByRole("searchbox", { name: "Buscar" }) as HTMLInputElement;
    expect(input.type).toBe("search");
    expect(input.placeholder).toBe("Buscar en el workspace…");
  });

  it("escribir avisa onChange con el texto nuevo", () => {
    const onChange = vi.fn();
    render(<SearchField value="" onChange={onChange} aria-label="Buscar" />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "gato" } });
    expect(onChange).toHaveBeenCalledWith("gato");
  });

  it("Enter envía el término y Enter sin onSubmit no revienta", () => {
    const onSubmit = vi.fn();
    const { unmount } = render(
      <SearchField value="gato" onChange={() => {}} onSubmit={onSubmit} aria-label="Buscar" />,
    );
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("gato");
    unmount();
    render(<SearchField value="gato" onChange={() => {}} aria-label="Buscar" />);
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" });
  });

  it("Escape limpia y frena la propagación para no cerrar el panel contenedor", () => {
    const onChange = vi.fn();
    const parent = vi.fn();
    render(
      <div onKeyDown={parent}>
        <SearchField value="gato" onChange={onChange} aria-label="Buscar" />
      </div>,
    );
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    expect(onChange).toHaveBeenCalledWith("");
    expect(parent).not.toHaveBeenCalled();
  });

  it("el botón de limpiar aparece sólo con texto y lo vacía devolviendo el foco", () => {
    render(<Harness />);
    const input = screen.getByRole("searchbox", { name: "Buscar" }) as HTMLInputElement;
    expect(screen.queryByRole("button", { name: "Limpiar" })).toBeNull();
    fireEvent.change(input, { target: { value: "gato" } });
    fireEvent.click(screen.getByRole("button", { name: "Limpiar" }));
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole("button", { name: "Limpiar" })).toBeNull();
  });

  it("el atajo se pinta como kbd a la derecha", () => {
    render(<SearchField value="" onChange={() => {}} aria-label="Buscar" shortcut="⌘K" />);
    const kbd = screen.getByText("⌘K");
    expect(kbd.tagName).toBe("KBD");
  });

  it("la lupa se queda a un margen fijo del borde en ambos estados", async () => {
    const { container } = render(<Harness collapsible />);
    const magnifier = () => container.querySelector<HTMLElement>('[data-part="magnifier"]');
    expect(magnifier()?.style.left).toBe("11px");
    act(() => screen.getByRole("searchbox").focus());
    await waitFor(() =>
      expect(boxOf(screen.getByRole("searchbox")).dataset.collapsed).toBe("false"),
    );
    expect(magnifier()?.style.left).toBe("11px");
  });

  it("collapsible arranca cerrado y se expande al enfocar, con el foco dentro", async () => {
    render(<Harness collapsible />);
    const input = screen.getByRole("searchbox");
    expect(boxOf(input).dataset.collapsed).toBe("true");
    act(() => input.focus());
    // La compresión (90ms) va antes de crecer: todavía no está abierto.
    expect(boxOf(input).dataset.collapsed).toBe("true");
    await waitFor(() => expect(boxOf(input).dataset.collapsed).toBe("false"));
    expect(document.activeElement).toBe(input);
  });

  it("collapsible se cierra al perder el foco si quedó vacío", async () => {
    render(<Harness collapsible />);
    const input = screen.getByRole("searchbox");
    act(() => input.focus());
    await waitFor(() => expect(boxOf(input).dataset.collapsed).toBe("false"));
    act(() => input.blur());
    await waitFor(() => expect(boxOf(input).dataset.collapsed).toBe("true"));
  });

  it("collapsible no se cierra si quedó texto", async () => {
    render(<Harness collapsible initial="gato" />);
    const input = screen.getByRole("searchbox");
    expect(boxOf(input).dataset.collapsed).toBe("false");
    act(() => input.blur());
    expect(boxOf(input).dataset.collapsed).toBe("false");
  });

  it("con reduced motion se expande sin la compresión previa", () => {
    reducedMotion.value = true;
    render(<Harness collapsible />);
    const input = screen.getByRole("searchbox");
    act(() => input.focus());
    expect(boxOf(input).dataset.collapsed).toBe("false");
  });

  it("tamaño sm mantiene la forma pero no la altura md", () => {
    render(<Harness size="sm" />);
    const box = boxOf(screen.getByRole("searchbox"));
    expect(box.style.height).toBe("30px");
  });
});
