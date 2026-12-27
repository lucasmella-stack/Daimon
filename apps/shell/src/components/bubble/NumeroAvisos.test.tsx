// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { NumeroAvisos } from "./NumeroAvisos";
import { ScreenAvisosBadge } from "../screenoverlay/ScreenAvisos";

afterEach(cleanup);

describe("NumeroAvisos: los avisos se marcan sólo con el número amarillo", () => {
  it("es el número solo, sin ícono", () => {
    const { container } = render(<NumeroAvisos cuantos={3} />);
    expect(container.textContent).toBe("3");
    expect(container.querySelector("svg")).toBeNull();
  });

  it("la pantallita de afuera usa la misma marca que lo proactivo de adentro", () => {
    const { container } = render(<ScreenAvisosBadge cuantos={3} />);
    const marca = screen.getByLabelText("3 avisos");
    expect(marca.textContent).toBe("3");
    expect(container.querySelector("svg")).toBeNull();
    expect(marca.className).toContain("rounded-full");
  });
});
