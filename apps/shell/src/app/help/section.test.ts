import { describe, expect, it } from "vitest";

import { sectionName } from "./section";

describe("sectionName: dónde está la persona, en palabras", () => {
  it("el Cerebro dice en qué pestaña", () => {
    expect(sectionName("kernel", "kernel")).toBe("Cerebro → Kernel");
    expect(sectionName("kernel", "models")).toBe("Cerebro → Modelos");
    expect(sectionName("kernel", "connectors")).toBe("Cerebro → Conexiones");
    expect(sectionName("customize", "kernel")).toBe("Cerebro → Módulos");
  });

  it("las demás vistas por su nombre", () => {
    expect(sectionName("chat", "kernel")).toBe("Chat");
    expect(sectionName("editor", "kernel")).toBe("Editor");
    expect(sectionName("projects", "kernel")).toBe("Chat → Proyectos");
  });
});
