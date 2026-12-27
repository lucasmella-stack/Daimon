// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { Switch } from "./Switch";

// `useReducedMotion` se lee en cada render; este espía deja forzar el apagado
// de la animación sin reemplazar el resto de framer-motion (los muelles
// siguen siendo los reales).
const reducedMotion = vi.hoisted(() => ({ value: false }));
vi.mock("framer-motion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("framer-motion")>();
  return { ...actual, useReducedMotion: () => reducedMotion.value };
});

afterEach(() => {
  cleanup();
  reducedMotion.value = false;
});

describe("Switch", () => {
  it("el clic conmuta pidiendo el valor nuevo", () => {
    const onChange = vi.fn();
    render(<Switch checked={false} onChange={onChange} aria-label="Modo oscuro" />);
    fireEvent.click(screen.getByRole("switch", { name: "Modo oscuro" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("un switch encendido pide apagarse", () => {
    const onChange = vi.fn();
    render(<Switch checked onChange={onChange} aria-label="Modo oscuro" />);
    fireEvent.click(screen.getByRole("switch"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it("Espacio y Enter conmutan", () => {
    const onChange = vi.fn();
    render(<Switch checked={false} onChange={onChange} aria-label="Modo oscuro" />);
    const sw = screen.getByRole("switch");
    fireEvent.keyDown(sw, { key: " " });
    fireEvent.keyDown(sw, { key: "Enter" });
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenNthCalledWith(1, true);
    expect(onChange).toHaveBeenNthCalledWith(2, true);
  });

  it("aria-checked refleja el prop checked", () => {
    const { rerender } = render(
      <Switch checked={false} onChange={() => {}} aria-label="Modo oscuro" />,
    );
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
    rerender(<Switch checked onChange={() => {}} aria-label="Modo oscuro" />);
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
  });

  it("deshabilitado no dispara nada y expone el estado al navegador", () => {
    const onChange = vi.fn();
    render(<Switch checked={false} onChange={onChange} disabled aria-label="Modo oscuro" />);
    const sw = screen.getByRole("switch") as HTMLButtonElement;
    expect(sw.disabled).toBe(true);
    // El teclado se despacha directo en el DOM: si el handler no corta por
    // `disabled`, el switch igual conmutaría.
    fireEvent.keyDown(sw, { key: " " });
    fireEvent.keyDown(sw, { key: "Enter" });
    fireEvent.click(sw);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("con reduced motion el pulgar salta al destino sin estirarse", async () => {
    reducedMotion.value = true;
    const { container, rerender } = render(
      <Switch checked={false} onChange={() => {}} aria-label="Modo oscuro" />,
    );
    rerender(<Switch checked onChange={() => {}} aria-label="Modo oscuro" />);
    const thumb = container.querySelector<HTMLElement>('[data-part="thumb"]')!;
    await waitFor(() => expect(thumb.style.transform).toContain("translateX(19px)"));
    expect(thumb.style.transform).not.toContain("scaleX");
  });

  it("es rectangular: pista y pulgar con esquinas chicas, no píldora", () => {
    const { container } = render(<Switch checked onChange={() => {}} aria-label="Modo oscuro" />);
    const sw = screen.getByRole("switch");
    expect(sw.className).toContain("rounded-md");
    expect(sw.className).not.toContain("rounded-full");
    expect(container.querySelector('[data-part="thumb"]')!.className).toContain("rounded-[4px]");
  });
});
