import { describe, expect, it } from "vitest";

import { leaveForChat, takeForChat } from "./pendingSay";

describe("lo que se le dice a un bot desde otra pantalla", () => {
  it("sale una sola vez y sólo en su charla", () => {
    leaveForChat("b1", { text: "Programá esto: regar" });
    expect(takeForChat("b2", false)).toBeNull();
    expect(takeForChat("b1", false)).toBe("Programá esto: regar");
    expect(takeForChat("b1", false)).toBeNull();
  });

  it("«Ya terminé» no le dice nada a un bot que no pidió, y no queda guardado para después", () => {
    leaveForChat("b1", { text: "Listo", ifAsked: true });
    expect(takeForChat("b1", false)).toBeNull();
    expect(takeForChat("b1", true)).toBeNull();
    leaveForChat("b1", { text: "Listo", ifAsked: true });
    expect(takeForChat("b1", true)).toBe("Listo");
  });
});
