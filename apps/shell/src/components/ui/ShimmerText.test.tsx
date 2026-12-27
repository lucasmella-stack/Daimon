// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ShimmerText } from "./ShimmerText";

describe("ShimmerText", () => {
  it("se lee entero y agrupa las letras por palabra para que el renglón no corte una palabra", () => {
    const { container } = render(<ShimmerText text="Estudiá tus documentos" />);
    expect(screen.getByText("Estudiá tus documentos").className).toContain("sr-only");
    const groups = [...container.querySelectorAll<HTMLElement>("[aria-hidden] > .whitespace-nowrap")];
    expect(groups.map((group) => group.textContent)).toEqual(["Estudiá ", "tus ", "documentos"]);
    const delays = [...container.querySelectorAll<HTMLElement>(".shimmer-char")].map((c) => c.style.animationDelay);
    expect(delays).toHaveLength(22);
    expect(delays[8]).toBe(`${8 * 0.12}s`);
  });
});
