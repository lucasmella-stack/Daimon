// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WORKING_ICON_MOTION, WORKING_ICON_STEPS } from "@daimon/core";

import { WorkingIcon } from "./WorkingIcon";

describe("WorkingIcon", () => {
  it("son los nueve puntos del ícono de Bots, encendiéndose de abajo hacia arriba, columna por columna", () => {
    render(<WorkingIcon label="Trabajando" />);
    const icon = screen.getByRole("img", { name: "Trabajando" });

    const steps = [...icon.querySelectorAll("circle.working-step")] as SVGCircleElement[];
    expect(steps).toHaveLength(9);
    // El orden: cada columna de abajo hacia arriba, de izquierda a derecha (sube, no va de costado).
    expect(steps.map((step) => Number(step.getAttribute("cy")))).toEqual([19, 12, 5, 19, 12, 5, 19, 12, 5]);
    expect(steps.map((step) => Number(step.getAttribute("cx")))).toEqual([5, 5, 5, 12, 12, 12, 19, 19, 19]);
    // Cada uno, un paso después del anterior.
    const delays = steps.map((step) => step.style.animationDelay);
    expect(delays).toEqual(WORKING_ICON_STEPS.map((_, index) => `${index * WORKING_ICON_MOTION.stepMs}ms`));
  });
});
