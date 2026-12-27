import { describe, expect, it, vi } from "vitest";

vi.mock("../bots/client", () => ({ settingsClient: { fetch: vi.fn() } }));

const { DEFAULT_TURN_CONTEXT, phoneTurnContext, readTurnContext } = await import("./systemPrompt");

const entry = (text: string, locked = false) => ({ text, locked });

describe("el system de cada turno del teléfono", () => {
  it("lleva el nombre y la personalidad elegidos en Ajustes, no los de fábrica", () => {
    const { system } = phoneTurnContext({ daimonName: "Bardon", daimonPersonality: "Sobrio y formal." });
    expect(system).toContain("Me llamo Bardon");
    expect(system).toContain("Personalidad: Sobrio y formal.");
    expect(system).not.toContain("Me llamo Daimon");
    expect(system).toContain("chat del teléfono");
  });

  it("si piden una app, pide un HTML entero: el teléfono lo abre en el canvas (22/12)", () => {
    expect(DEFAULT_TURN_CONTEXT.system).toContain("```html```");
  });

  it("lo abierto de la ficha va en el system y lo que tiene candado viaja aparte", () => {
    const context = phoneTurnContext({
      profile: { entries: { work: entry("Música"), help: entry("Mis deudas", true) } },
    });
    expect(context.system).toContain("- Se dedica a: Música");
    expect(context.system).not.toContain("Mis deudas");
    expect(context.privateContext).toBe("Lo que sé de la persona con la que trabajo:\n- Quiere ayuda con: Mis deudas");
  });

  it("sin nada con candado no manda contexto privado", () => {
    expect(DEFAULT_TURN_CONTEXT.privateContext).toBeNull();
    expect(DEFAULT_TURN_CONTEXT.system).toContain("Me llamo Daimon");
  });

  it("si el host no contesta los Ajustes, el turno sale con los últimos que se leyeron", async () => {
    const read = await readTurnContext(async () => ({ settings: { daimonName: "Bardon" } }) as never);
    expect(read.system).toContain("Me llamo Bardon");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const again = await readTurnContext(async () => {
      throw new Error("sin red");
    });
    expect(again.system).toContain("Me llamo Bardon");
    expect(warn).toHaveBeenCalled();
  });
});

describe("los pedidos en voseo", () => {
  it("dice que «Escribí un cuento» es una orden, con ficha y sin ella", () => {
    const withProfile = phoneTurnContext({ profile: { entries: { work: entry("Música") } } });
    for (const { system } of [DEFAULT_TURN_CONTEXT, withProfile]) expect(system).toContain("«Escribí un cuento» significa «escribe un cuento»");
  });
});
