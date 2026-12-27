// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { Spinner } from "./Spinner";

const reducedMotion = vi.hoisted(() => ({ value: false }));
vi.mock("framer-motion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("framer-motion")>();
  return { ...actual, useReducedMotion: () => reducedMotion.value };
});

afterEach(() => {
  cleanup();
  reducedMotion.value = false;
});

describe("Spinner", () => {
  it("dibuja ocho marcas y se anuncia como estado con su etiqueta oculta", () => {
    const { container } = render(<Spinner label="Cargando" />);
    expect(container.querySelectorAll('[data-part="tick"]')).toHaveLength(8);
    expect(screen.getByRole("status").textContent).toContain("Cargando");
  });

  it("respeta el tamaño pedido", () => {
    const { container } = render(<Spinner size={20} label="Cargando" />);
    const root = screen.getByRole("status") as HTMLElement;
    expect(root.style.width).toBe("20px");
    expect(root.style.height).toBe("20px");
    expect(container.querySelectorAll('[data-part="tick"]')).toHaveLength(8);
  });

  it("anima las marcas con keyframes propios, sin tocar index.css", () => {
    const { container } = render(<Spinner label="Cargando" />);
    const style = container.querySelector("style");
    expect(style?.textContent).toContain("@keyframes");
    const tick = container.querySelector<HTMLElement>('[data-part="tick"]');
    expect(tick?.style.animationName).toBeTruthy();
    expect(tick?.style.animationIterationCount).toBe("infinite");
  });

  it("cada instancia usa un keyframe con id propio para no pisarse", () => {
    const { container } = render(
      <>
        <Spinner label="Uno" />
        <Spinner label="Dos" />
      </>,
    );
    const names = [...container.querySelectorAll("style")].map((s) => s.textContent ?? "");
    expect(names).toHaveLength(2);
    expect(names[0]).not.toBe(names[1]);
  });

  it("con reduced motion quedan marcas estáticas, sin keyframes", () => {
    reducedMotion.value = true;
    const { container } = render(<Spinner label="Cargando" />);
    expect(container.querySelector("style")).toBeNull();
    const tick = container.querySelector<HTMLElement>('[data-part="tick"]');
    expect(tick?.style.animation).toBe("");
    expect(screen.getByRole("status").textContent).toContain("Cargando");
  });
});
