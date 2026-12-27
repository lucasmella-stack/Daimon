// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../app/embeddedBrowser", () => ({ isTauriRuntime: () => true }));

import { ShortcutsSection } from "./ShortcutsSection";

afterEach(cleanup);

// Alt+C con Daimon afuera prende la estela; ya no lo guarda (spec 2026-10-18).
describe("ShortcutsSection", () => {
  it("Alt+C es para señalar, no para traerlo o guardarlo", () => {
    render(<ShortcutsSection keys={{ talk: "Alt+Z", write: "Alt+X", toggle: "Alt+C", failed: null }} />);

    expect(screen.getByText("Señalarle algo")).toBeTruthy();
    expect(screen.queryByText(/guardarlo|lo guarda/)).toBeNull();
  });
});
