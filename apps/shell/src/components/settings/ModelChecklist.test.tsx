// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ModelChecklist } from "./ModelChecklist";

afterEach(cleanup);

const MODELS = ["a/uno", "b/dos", "c/tres"];

describe("ModelChecklist: casos de borde (optimus 16/12)", () => {
  it("lo tildado se guarda en el orden de la API, no en el de los clics", () => {
    const onChange = vi.fn();
    render(<ModelChecklist provider="X" models={MODELS} chosen={["c/tres", "a/uno"]} onChange={onChange} />);

    fireEvent.click(screen.getByRole("button", { name: /b\/dos/ }));
    expect(onChange).toHaveBeenLastCalledWith(["a/uno", "b/dos", "c/tres"]);

    fireEvent.click(screen.getByRole("button", { name: /a\/uno/ }));
    expect(onChange).toHaveBeenLastCalledWith(["c/tres"]);
  });

  it("deshabilitada no deja tildar", () => {
    const onChange = vi.fn();
    render(<ModelChecklist provider="X" models={MODELS} chosen={[]} disabled onChange={onChange} />);

    fireEvent.click(screen.getByRole("button", { name: /a\/uno/ }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("una búsqueda sin resultados lo dice", () => {
    render(<ModelChecklist provider="X" models={MODELS} chosen={[]} onChange={() => {}} />);

    fireEvent.change(screen.getByRole("searchbox", { name: "Buscar modelo" }), { target: { value: "zzz" } });
    expect(screen.getByText("Ningún modelo coincide con “zzz”.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /a\/uno/ })).toBeNull();
  });
});

// «que la app recomiende modelos de la API para las diferentes tareas, con una estrella». Sólo lo
// medido: la estrella dice para qué y con qué número.
describe("ModelChecklist: la estrella del recomendado", () => {
  it("marca con estrella el modelo medido para una tarea y dice por qué", () => {
    render(
      <ModelChecklist provider="DeepSeek" providerId="deepseek" models={["deepseek-pro", "deepseek-flash"]} chosen={[]} onChange={() => {}} />,
    );
    const stars = screen.getAllByRole("img", { name: /recomendado/i });
    expect(stars).toHaveLength(1);
    const row = screen.getByTitle("deepseek-flash");
    expect(row.contains(stars[0]!)).toBe(true);
    expect(stars[0]!.getAttribute("aria-label")).toMatch(/Hablationx/);
    expect(stars[0]!.getAttribute("aria-label")).toMatch(/9 de 9/);
  });

  it("el mismo nombre en otro proveedor no lleva estrella: no se midió ahí", () => {
    render(<ModelChecklist provider="Otro" providerId="openrouter" models={["deepseek-flash"]} chosen={[]} onChange={() => {}} />);
    expect(screen.queryByRole("img", { name: /recomendado/i })).toBeNull();
  });

  it("los recomendados van primero, para no buscarlos entre cientos", () => {
    render(
      <ModelChecklist provider="DeepSeek" providerId="deepseek" models={["a", "b", "deepseek-flash"]} chosen={[]} onChange={() => {}} />,
    );
    const rows = screen.getAllByRole("button").filter((b) => b.hasAttribute("aria-pressed"));
    expect(rows[0]!.getAttribute("title")).toBe("deepseek-flash");
  });
});
