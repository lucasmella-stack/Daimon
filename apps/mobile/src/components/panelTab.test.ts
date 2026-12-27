import { describe, expect, it, vi } from "vitest";

// El almacenamiento del teléfono no existe en node: acá sólo se prueba qué se acepta de lo guardado.
vi.mock("@react-native-async-storage/async-storage", () => ({ default: { getItem: vi.fn(), setItem: vi.fn() } }));

const { parsePanelTab } = await import("./panelTab");

describe("la pestaña recordada del panel", () => {
  it("vuelve la que se guardó si es una de las tres", () => {
    expect(parsePanelTab("editor")).toBe("editor");
    expect(parsePanelTab("cerebro")).toBe("cerebro");
  });

  it("con nada guardado o algo que no es una pestaña, Chat", () => {
    expect(parsePanelTab(null)).toBe("chat");
    expect(parsePanelTab("bots")).toBe("chat");
    expect(parsePanelTab("Editor")).toBe("chat");
  });
});
