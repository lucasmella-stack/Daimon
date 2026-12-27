// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { StateButton } from "./StateButton";

// Por defecto jsdom no calcula layout (offsetWidth = 0). Este espía devuelve
// un ancho por estado para poder comprobar que el botón crece hasta el ancho
// MEDIDO de la etiqueta que muestra, no hasta un valor inventado.
const WIDTHS: Record<string, number> = { idle: 80, saved: 96 };
vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
  this: HTMLElement,
) {
  const key = this.getAttribute("data-measure");
  return key ? (WIDTHS[key] ?? 0) : 0;
});

const reducedMotion = vi.hoisted(() => ({ value: false }));
vi.mock("framer-motion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("framer-motion")>();
  return { ...actual, useReducedMotion: () => reducedMotion.value };
});

afterEach(() => {
  cleanup();
  reducedMotion.value = false;
});

const LABELS = { idle: "Guardar", saved: "Guardado" } as const;

describe("StateButton", () => {
  it("el clic pide la acción", () => {
    const onClick = vi.fn();
    render(<StateButton labels={LABELS} state="idle" onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("muestra la etiqueta del estado actual", () => {
    const { rerender } = render(
      <StateButton labels={LABELS} state="idle" onClick={() => {}} />,
    );
    expect(screen.getByRole("button", { name: "Guardar" })).toBeTruthy();
    rerender(<StateButton labels={LABELS} state="saved" onClick={() => {}} />);
    expect(screen.getByRole("button", { name: "Guardado" })).toBeTruthy();
  });

  it("crece hasta el ancho medido de la etiqueta nueva con transición", () => {
    const { rerender, container } = render(
      <StateButton labels={LABELS} state="idle" onClick={() => {}} />,
    );
    const button = container.querySelector("button") as HTMLButtonElement;
    expect(button.style.width).toBe("80px");
    expect(button.style.transition).toContain("width 460ms");
    rerender(<StateButton labels={LABELS} state="saved" onClick={() => {}} />);
    expect(button.style.width).toBe("96px");
  });

  it("deshabilitado no pide la acción", () => {
    const onClick = vi.fn();
    render(<StateButton labels={LABELS} state="idle" onClick={onClick} disabled />);
    const button = screen.getByRole("button", { name: "Guardar" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("la campana oscila sólo al llegar al estado que lo pide", () => {
    const icon = <svg data-testid="bell" />;
    const { rerender } = render(
      <StateButton
        labels={LABELS}
        state="idle"
        pulseOn="saved"
        icon={icon}
        onClick={() => {}}
      />,
    );
    expect(document.querySelector('[data-part="pulse"]')).toBeNull();
    rerender(
      <StateButton labels={LABELS} state="saved" pulseOn="saved" icon={icon} onClick={() => {}} />,
    );
    expect(document.querySelector('[data-part="pulse"]')).not.toBeNull();
  });

  it("con reduced motion el icono no oscila", () => {
    reducedMotion.value = true;
    render(
      <StateButton
        labels={LABELS}
        state="saved"
        pulseOn="saved"
        icon={<svg data-testid="bell" />}
        onClick={() => {}}
      />,
    );
    expect(document.querySelector('[data-part="pulse"]')).toBeNull();
    expect(document.querySelector('[data-part="icon"]')).not.toBeNull();
  });
});
