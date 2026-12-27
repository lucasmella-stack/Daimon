// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ForkOrigin } from "./ForkOrigin";

afterEach(() => cleanup());

describe("ForkOrigin: la sesión bifurcada muestra de dónde sale", () => {
  it("se ve lo que se pidió y lo que se contestó, no una sesión vacía", () => {
    const onClear = vi.fn();
    render(<ForkOrigin seed={{ objective: "¿Qué hace main.py?", answer: "Define `answer = 41`." }} onClear={onClear} />);

    expect(screen.getByText("¿Qué hace main.py?")).toBeTruthy();
    expect(document.querySelector("[data-fork-answer]")?.textContent).toContain("answer = 41");
    expect(screen.getByText("Sesión nueva: lo que escribas sigue desde acá.")).toBeTruthy();
    fireEvent.click(screen.getByTitle("Empezar sin ese contexto"));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  // 23/11: apenas se mandaba el primer pedido ya no se veía de dónde venía la sesión.
  it("con la sesión en marcha sigue arriba como marca de origen, sin la × de descartar", () => {
    render(<ForkOrigin seed={{ objective: "¿Qué hace app.py?", answer: "Define answer = 41." }} settled />);
    expect(screen.getByText("Esta sesión sigue desde acá.")).toBeTruthy();
    expect(screen.getByText("¿Qué hace app.py?")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Empezar sin ese contexto" })).toBeNull();
  });
});
