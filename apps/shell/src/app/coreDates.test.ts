import { describe, expect, it } from "vitest";

import { proposalDate, thinkingEyeColor } from "@daimon/core";

describe("proposalDate", () => {
  it("dice la hora en 24 horas, sin «p. m.»", () => {
    expect(proposalDate(new Date(2026, 11, 23, 13, 35).toISOString())).toBe("23 dic, 13:35");
    expect(proposalDate(new Date(2026, 11, 23, 0, 5).toISOString())).toBe("23 dic, 00:05");
  });
});

describe("thinkingEyeColor", () => {
  it("en un tema claro oscurece el pastel; en uno oscuro lo deja", () => {
    expect(thinkingEyeColor("#7fe3f0", false)).toBe("#7fe3f0");
    const dark = thinkingEyeColor("#7fe3f0", true);
    const light = (hex: string) => parseInt(hex.slice(3, 5), 16);
    expect(light(dark)).toBeLessThan(light("#7fe3f0") * 0.65);
  });
});
