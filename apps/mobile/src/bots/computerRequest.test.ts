import { openRequestId, requestedControl, type BotMessage } from "@daimon/core";
import { describe, expect, it } from "vitest";

import type { ComputerStatus } from "./botComputer";
import { requestStage } from "./computerRequest";

const row = (id: string, role: BotMessage["role"], content: string) => ({ id, role, content }) as BotMessage;
const ask = (id: string) => row(id, "event", "Pide que tomes el control: Entrá a LinkedIn.");
const on: ComputerStatus = { exists: true, state: "encendida", error: null, control: "bot", request: null };

describe("el pedido de la computadora en la charla", () => {
  it("saca el motivo y no confunde otras notas ni lo que escribe la persona", () => {
    expect(requestedControl(ask("a"))).toBe("Entrá a LinkedIn.");
    expect(requestedControl(row("b", "event", "Archivó 3 correos"))).toBeNull();
    expect(requestedControl(row("c", "user", "Pide que tomes el control: x"))).toBeNull();
  });

  it("sólo el último sigue en pie, y deja de estarlo cuando la persona le escribe", () => {
    const thread = [ask("viejo"), row("u", "user", "dale"), ask("nuevo"), row("r", "assistant", "Tomá el control.")];
    expect(openRequestId(thread)).toBe("nuevo");
    expect(openRequestId([...thread, row("u2", "user", "listo")])).toBeNull();
    expect(openRequestId([])).toBeNull();
  });

  it("ofrece tomarla, devolverla y, ya devuelta, que siga", () => {
    expect(requestStage(null, false)).toBe("off");
    expect(requestStage({ ...on, state: "apagada" }, true)).toBe("off");
    expect(requestStage(on, false)).toBe("take");
    expect(requestStage({ ...on, control: "persona" }, false)).toBe("yours");
    expect(requestStage(on, true)).toBe("returned");
  });
});
