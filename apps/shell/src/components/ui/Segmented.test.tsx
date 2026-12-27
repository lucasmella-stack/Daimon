// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";

import { Segmented, type SegmentedOption } from "./Segmented";

// El `useReducedMotion` real lee `matchMedia` UNA sola vez por módulo (y jsdom
// no lo implementa), así que no alcanza con stubbearlo por test. Se reemplaza
// por un valor mutable para poder probar la rama sin animación; el resto de
// framer-motion (motion.*, layoutId) queda real.
const motionPrefs = vi.hoisted(() => ({ reduced: false }));
vi.mock("framer-motion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("framer-motion")>();
  return { ...actual, useReducedMotion: () => motionPrefs.reduced };
});

type Mode = "chat" | "work" | "focus";

const OPTIONS: SegmentedOption<Mode>[] = [
  { value: "chat", label: "Chat" },
  { value: "work", label: "Work" },
  { value: "focus", label: "Focus" },
];

function Harness({
  variant,
  orientation,
  shape,
  onChange,
  initial = "chat",
}: {
  variant?: "radio" | "tabs";
  orientation?: "horizontal" | "vertical";
  shape?: "rounded" | "pill";
  onChange?: (value: Mode) => void;
  initial?: Mode;
}) {
  const [value, setValue] = useState<Mode>(initial);
  return (
    <Segmented
      value={value}
      options={OPTIONS}
      variant={variant}
      orientation={orientation}
      shape={shape}
      aria-label="Modo"
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

const indicators = (container: HTMLElement) =>
  container.querySelectorAll('[data-testid="segmented-indicator"]');
const classes = (element: Element | null | undefined) => (element?.className ?? "").split(/\s+/);
const wrapperOf = (element: Element | null) => element?.parentElement ?? null;

afterEach(() => {
  cleanup();
  motionPrefs.reduced = false;
  vi.restoreAllMocks();
});

describe("Segmented", () => {
  it("variant radio: anuncia radiogroup/radio y aria-checked cambia con el clic", () => {
    render(<Harness />);
    const group = screen.getByRole("radiogroup", { name: "Modo" });
    expect(group.getAttribute("aria-orientation")).toBe("horizontal");
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(3);
    expect(radios.map((radio) => radio.getAttribute("aria-checked"))).toEqual([
      "true",
      "false",
      "false",
    ]);
    fireEvent.click(radios[1]!);
    expect(screen.getAllByRole("radio").map((radio) => radio.getAttribute("aria-checked"))).toEqual([
      "false",
      "true",
      "false",
    ]);
  });

  it("variant tabs: anuncia tablist/tab y aria-selected", () => {
    render(<Harness variant="tabs" />);
    const group = screen.getByRole("tablist", { name: "Modo" });
    expect(group.getAttribute("aria-orientation")).toBe("horizontal");
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(3);
    expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
  });

  it("variant tabs: las flechas mueven el foco, activan y dan la vuelta", () => {
    const onChange = vi.fn();
    render(<Harness variant="tabs" onChange={onChange} />);
    const first = screen.getAllByRole("tab")[0]!;
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith("focus");
    let tabs = screen.getAllByRole("tab");
    expect(tabs[2]!.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs[2]);
    fireEvent.keyDown(tabs[2]!, { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("chat");
    tabs = screen.getAllByRole("tab");
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs[0]);
  });

  it("variant tabs: la flecha del otro eje no mueve", () => {
    const onChange = vi.fn();
    render(<Harness variant="tabs" onChange={onChange} />);
    fireEvent.keyDown(screen.getAllByRole("tab")[0]!, { key: "ArrowDown" });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("variant tabs vertical: ArrowDown mueve y ArrowRight no", () => {
    const onChange = vi.fn();
    render(<Harness variant="tabs" orientation="vertical" onChange={onChange} />);
    const first = screen.getAllByRole("tab")[0]!;
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(onChange).toHaveBeenLastCalledWith("work");
  });

  it("variant radio: las flechas en cruz mueven y Home/End van a los extremos", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const first = screen.getAllByRole("radio")[0]!;
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(onChange).toHaveBeenLastCalledWith("work");
    fireEvent.keyDown(screen.getAllByRole("radio")[1]!, { key: "End" });
    expect(onChange).toHaveBeenLastCalledWith("focus");
    fireEvent.keyDown(screen.getAllByRole("radio")[2]!, { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith("chat");
  });

  it("hay UN solo indicador y viaja a la opción activa", () => {
    const { container } = render(<Harness />);
    expect(indicators(container)).toHaveLength(1);
    const radios = screen.getAllByRole("radio");
    expect(wrapperOf(radios[0]!)!.contains(indicators(container)[0]!)).toBe(true);

    fireEvent.click(radios[2]!);
    expect(indicators(container)).toHaveLength(1);
    expect(wrapperOf(screen.getAllByRole("radio")[2]!)!.contains(indicators(container)[0]!)).toBe(true);
    // La opción que dejó de estar activa no conserva ninguna forma de fondo.
    expect(
      wrapperOf(screen.getAllByRole("radio")[0]!)!.querySelector(
        '[data-testid="segmented-indicator"]',
      ),
    ).toBeNull();
  });

  it("cada instancia usa su propio layoutId (useId)", () => {
    const { container } = render(
      <>
        <Harness />
        <Harness />
      </>,
    );
    const found = indicators(container);
    expect(found).toHaveLength(2);
    const ids = Array.from(found).map((element) => element.getAttribute("data-segmented-layout"));
    expect(ids[0]).toBeTruthy();
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("horizontal: reparte las opciones en columnas de igual ancho", () => {
    render(<Harness />);
    const group = screen.getByRole("radiogroup", { name: "Modo" });
    expect(group.className).toContain("inline-grid");
    expect(group.style.gridTemplateColumns).toMatch(/^repeat\(3, minmax\(0(px)?, 1fr\)\)$/);
  });

  it("vertical: se apila en columna, lo anuncia y usa las flechas verticales", () => {
    const onChange = vi.fn();
    render(<Harness orientation="vertical" onChange={onChange} />);
    const group = screen.getByRole("radiogroup", { name: "Modo" });
    expect(group.className).toContain("inline-flex");
    expect(group.className).toContain("flex-col");
    expect(group.className).not.toContain("inline-grid");
    expect(group.getAttribute("aria-orientation")).toBe("vertical");
    const first = screen.getAllByRole("radio")[0]!;
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(onChange).toHaveBeenLastCalledWith("work");
  });

  it("shape pill: contenedor e indicador en radios completos", () => {
    const { container } = render(<Harness shape="pill" />);
    const group = screen.getByRole("radiogroup", { name: "Modo" });
    expect(group.className).toContain("rounded-full");
    expect(group.className).not.toContain("rounded-lg");
    expect(indicators(container)[0]!.className).toContain("rounded-full");
  });

  it("por defecto es redondeado (rounded-lg/rounded-md)", () => {
    const { container } = render(<Harness />);
    const group = screen.getByRole("radiogroup", { name: "Modo" });
    expect(group.className).toContain("rounded-lg");
    expect(indicators(container)[0]!.className).toContain("rounded-md");
  });

  it("el texto activo es text-ink y el inactivo text-ink-faint", () => {
    render(<Harness />);
    const radios = screen.getAllByRole("radio");
    expect(classes(radios[0])).toContain("text-ink");
    expect(classes(radios[0])).not.toContain("text-ink-faint");
    expect(classes(radios[1])).toContain("text-ink-faint");
  });

  it("respeta el aria-label propio de una opción (ícono sin texto)", () => {
    render(
      <Segmented
        value="chat"
        aria-label="Vista"
        variant="tabs"
        options={[{ value: "chat", label: "", icon: <span>·</span>, "aria-label": "Sesiones" }]}
        onChange={() => {}}
      />,
    );
    expect(screen.getByRole("tab", { name: "Sesiones" })).toBeTruthy();
  });

  it("con reduced motion sigue habiendo un único indicador estático", () => {
    motionPrefs.reduced = true;
    const { container } = render(<Harness />);
    const found = indicators(container);
    expect(found).toHaveLength(1);
    // La rama sin animación no monta el motion.span compartido.
    expect(found[0]!.getAttribute("data-segmented-layout")).toBeNull();
    fireEvent.click(screen.getAllByRole("radio")[1]!);
    expect(indicators(container)).toHaveLength(1);
  });
});
