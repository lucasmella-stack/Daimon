// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { activeSectionOf, sectionOptions } from "./sections";

describe("secciones", () => {
  it("Servidores es una sección propia, con su pestaña", () => {
    expect(activeSectionOf("servers")).toBe("servers");
    expect(sectionOptions(19, true).map((o) => o["aria-label"])).toContain("Servidores");
  });

  it("sin D-Control conectado no hay pestaña Servidores", () => {
    expect(sectionOptions().map((o) => o["aria-label"])).not.toContain("Servidores");
  });

  it("la pestaña Servidores lleva el gamepad de D-Control", () => {
    const servers = sectionOptions(19, true).find((o) => o["aria-label"] === "Servidores");
    const { container } = render(<>{servers?.icon}</>);
    expect(container.querySelector("svg[data-dcontrol-icon]")).not.toBeNull();
  });
});
