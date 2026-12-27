// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";

import { Select, type SelectOption } from "./Select";
import { optionDelay } from "./selectList";

const OPTIONS: SelectOption<"a" | "b" | "c">[] = [
  { value: "a", label: "Alfa", hint: "Primera" },
  { value: "b", label: "Beta", hint: "Segunda", disabled: true },
  { value: "c", label: "Gamma" },
];

function Harness({ initial = "a" as "a" | "b" | "c" }) {
  const [value, setValue] = useState<"a" | "b" | "c">(initial);
  return <Select value={value} options={OPTIONS} onChange={setValue} aria-label="Letra" />;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Select", () => {
  it("en una lista larga ninguna opción tarda más de medio segundo en aparecer", () => {
    // La Visión del acompañante trae 1219 modelos y se abre en el elegido (el 38): cada opción esperaba
    // 38 ms más que la anterior y la lista se veía vacía (18/12).
    expect(optionDelay(0)).toBeLessThan(0.1);
    expect(optionDelay(38)).toBeLessThanOrEqual(0.5);
    expect(optionDelay(1218)).toBeLessThanOrEqual(0.5);
    // Las primeras siguen entrando de a una.
    expect(optionDelay(1)).toBeGreaterThan(optionDelay(0));
  });

  it("la lista sale fuera del contenedor con scroll y con ancho propio", () => {
    // Dentro de Ajustes (un sheet con overflow) un panel absoluto quedaba
    // recortado por la cabecera y atado al ancho del disparador ("Cl…").
    const { container } = render(
      <div style={{ overflow: "auto", height: 40 }}>
        <Harness />
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Letra/ }));
    const listbox = screen.getByRole("listbox");
    expect(container.contains(listbox)).toBe(false);
    const panel = listbox.closest("[data-select-panel]");
    expect(panel?.className).toContain("w-max");
    expect(panel?.className).not.toContain("w-full");
  });

  it("scrollear la página cierra la lista, que ya no seguiría al disparador", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: /^Letra/ }));
    fireEvent.scroll(window);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("arranca cerrado con el aria del disparador correcto", () => {
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: /^Letra/ });
    expect(trigger.getAttribute("aria-haspopup")).toBe("listbox");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("abre con clic y cierra con un segundo clic", () => {
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: /^Letra/ });
    fireEvent.click(trigger);
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(trigger);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("elige una opción con clic, avisa onChange y cierra", () => {
    const onChange = vi.fn();
    render(<Select value="a" options={OPTIONS} onChange={onChange} aria-label="Letra" />);
    fireEvent.click(screen.getByRole("button", { name: /^Letra/ }));
    fireEvent.click(screen.getByRole("option", { name: /gamma/i }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("c");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("marca la opción elegida con aria-selected", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: /^Letra/ }));
    const selected = screen.getByRole("option", { name: /alfa/i });
    expect(selected.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("option", { name: /gamma/i }).getAttribute("aria-selected")).toBe(
      "false",
    );
  });

  it("las flechas mueven el activo saltando las deshabilitadas y Enter elige", () => {
    const onChange = vi.fn();
    render(<Select value="a" options={OPTIONS} onChange={onChange} aria-label="Letra" />);
    const trigger = screen.getByRole("button", { name: /^Letra/ });
    // ArrowDown abre el panel.
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(screen.getByRole("listbox")).toBeTruthy();
    // Desde Alfa, bajar salta Beta (deshabilitada) y cae en Gamma.
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("c");
  });

  it("Enter abre y Escape cierra devolviendo el foco al disparador", () => {
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: /^Letra/ });
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("el typeahead salta a la primera opción que empieza con lo escrito", () => {
    const onChange = vi.fn();
    render(<Select value="a" options={OPTIONS} onChange={onChange} aria-label="Letra" />);
    const trigger = screen.getByRole("button", { name: /^Letra/ });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "g" });
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("c");
  });

  it("un pointerdown fuera de la caja visible del panel lo cierra", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: /^Letra/ }));
    expect(screen.getByRole("listbox")).toBeTruthy();
    // Lejos de cualquier caja real (jsdom mide todo en 0): cae fuera del panel.
    fireEvent.pointerDown(document, { clientX: 9999, clientY: 9999 });
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("no deja elegir una opción deshabilitada con el ratón", () => {
    const onChange = vi.fn();
    render(<Select value="a" options={OPTIONS} onChange={onChange} aria-label="Letra" />);
    fireEvent.click(screen.getByRole("button", { name: /^Letra/ }));
    fireEvent.click(screen.getByRole("option", { name: /beta/i }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("listbox")).toBeTruthy();
  });

  it("el lector de pantalla oye el nombre del campo y lo que tiene elegido", () => {
    render(<Select value="a" options={OPTIONS} onChange={() => {}} aria-label="Letra" />);
    const label = OPTIONS.find((o) => o.value === "a")!.label;
    expect(screen.getByRole("button", { name: `Letra: ${label}` })).toBeTruthy();
  });
});

// 18/12: la Visión del acompañante trae 1219 modelos. Lucas: «ponele un input para buscar en el encabezado
// y que no cargue todos de golpe porque si hay muchos se laguea».
type Model = `m${number}`;
const MANY: SelectOption<Model>[] = Array.from({ length: 1219 }, (_, i) => ({
  value: `m${i}` as Model,
  label: i === 700 ? "qwen/Visión rápida · OpenRouter" : `modelo-${i}`,
}));

function ManyHarness({ initial = "m0" as Model, onPick = (_v: Model) => {} }) {
  const [value, setValue] = useState<Model>(initial);
  return (
    <Select
      value={value}
      options={MANY}
      onChange={(v) => {
        setValue(v);
        onPick(v);
      }}
      aria-label="Visión"
    />
  );
}

describe("Select con muchas opciones", () => {
  it("tiene un buscador arriba que filtra sin tildes ni mayúsculas", () => {
    render(<ManyHarness />);
    fireEvent.click(screen.getByRole("button", { name: /^Visión/ }));
    const search = screen.getByRole("searchbox", { name: "Buscar" });
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: "VISION rap" } });
    const shown = screen.getAllByRole("option");
    expect(shown).toHaveLength(1);
    expect(shown[0]?.textContent).toContain("Visión rápida");
  });

  it("Enter en el buscador elige la primera que coincide", () => {
    const picked: Model[] = [];
    render(<ManyHarness onPick={(v) => picked.push(v)} />);
    fireEvent.click(screen.getByRole("button", { name: /^Visión/ }));
    const search = screen.getByRole("searchbox", { name: "Buscar" });
    fireEvent.change(search, { target: { value: "visión" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(picked).toEqual(["m700"]);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("escribir un espacio en el buscador no elige nada", () => {
    const picked: Model[] = [];
    render(<ManyHarness onPick={(v) => picked.push(v)} />);
    fireEvent.click(screen.getByRole("button", { name: /^Visión/ }));
    fireEvent.keyDown(screen.getByRole("searchbox", { name: "Buscar" }), { key: " " });
    expect(picked).toEqual([]);
    expect(screen.getByRole("listbox")).toBeTruthy();
  });

  it("si nada coincide lo dice", () => {
    render(<ManyHarness />);
    fireEvent.click(screen.getByRole("button", { name: /^Visión/ }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Buscar" }), { target: { value: "zzz" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByText("Nada coincide.")).toBeTruthy();
  });

  it("no dibuja las 1219 de golpe y suma más al llegar abajo", () => {
    render(<ManyHarness />);
    fireEvent.click(screen.getByRole("button", { name: /^Visión/ }));
    const first = screen.getAllByRole("option").length;
    expect(first).toBeLessThanOrEqual(60);
    const listbox = screen.getByRole("listbox");
    Object.defineProperty(listbox, "scrollHeight", { configurable: true, value: 2000 });
    Object.defineProperty(listbox, "clientHeight", { configurable: true, value: 280 });
    listbox.scrollTop = 1700;
    fireEvent.scroll(listbox);
    expect(screen.getAllByRole("option").length).toBeGreaterThan(first);
    // Scrollear la lista no la cierra (sí la página).
    expect(screen.getByRole("listbox")).toBeTruthy();
  });

  it("la elegida aparece aunque esté lejos del principio", () => {
    render(<ManyHarness initial="m900" />);
    fireEvent.click(screen.getByRole("button", { name: /^Visión/ }));
    const selected = screen.getAllByRole("option").filter((o) => o.getAttribute("aria-selected") === "true");
    expect(selected).toHaveLength(1);
    expect(selected[0]?.textContent).toContain("modelo-900");
  });

  it("con pocas opciones no hay buscador", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: /^Letra/ }));
    expect(screen.queryByRole("searchbox")).toBeNull();
  });
});
