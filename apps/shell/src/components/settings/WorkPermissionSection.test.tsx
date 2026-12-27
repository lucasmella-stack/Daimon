// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { readWorkAsksPermission } from "../../app/workPermission";
import { WorkPermissionSection } from "./WorkPermissionSection";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("WorkPermissionSection: que no lo pida siempre", () => {
  it("arranca pidiendo permiso y se apaga desde Ajustes", () => {
    render(<WorkPermissionSection />);
    const toggle = screen.getByRole("switch", { name: "Pedir permiso antes de cambiar archivos" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    expect(readWorkAsksPermission()).toBe(false);
    expect(screen.getByRole("switch", { name: "Pedir permiso antes de cambiar archivos" }).getAttribute("aria-checked")).toBe("false");
  });
});
