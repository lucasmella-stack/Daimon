import { describe, expect, it, vi } from "vitest";

vi.mock("@tabler/icons-react-native", () => ({ IconAtom2: null, IconBrain: null, IconCpu: null, IconCube: null, IconPlug: null }));

const { BRAIN_SECTIONS, brainSectionOf } = await import("./sections");

describe("las secciones del Cerebro del teléfono", () => {
  it("son las del escritorio, en su orden", () => {
    expect(BRAIN_SECTIONS.map((section) => section.label)).toEqual(["Kernel", "misMEM", "Modelos", "Conexiones", "Módulos"]);
  });

  it("una ruta con un nombre de antes abre su sección nueva", () => {
    expect(brainSectionOf("agentes")).toBe("modelos");
    expect(brainSectionOf("stack")).toBe("modelos");
    expect(brainSectionOf("complementos")).toBe("conexiones");
    expect(brainSectionOf("personalizar")).toBe("modulos");
    expect(brainSectionOf("modulos")).toBe("modulos");
    expect(brainSectionOf("cualquiera")).toBe("kernel");
    expect(brainSectionOf(undefined)).toBe("kernel");
    // Lo heredado del objeto no es un nombre viejo: `/cerebro/constructor` no abre una función.
    expect(brainSectionOf("constructor")).toBe("kernel");
    expect(brainSectionOf("toString")).toBe("kernel");
  });
});
