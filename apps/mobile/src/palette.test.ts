import { describe, expect, it } from "vitest";
import { resolvePaletteTheme, themePalette } from "@daimon/core";

/**
 * Lo que pinta el navegador del escritorio (Chromium, 29/11/2026, leyendo un píxel con canvas) para
 * las mezclas que el CSS calcula y el core imita: la tecla elegida, el bloque sin borde, el acento y
 * el nombre del repo. Se acepta 1 de diferencia por canal (el redondeo del navegador).
 */
const BROWSER: [Parameters<typeof themePalette>[0], number | null, { keycap: string; block: string; accent: string; repo: string }][] = [
  ["dark", null, { keycap: "#333332", block: "#212120", accent: "#d2d2cc", repo: "#65d0dc" }],
  ["dark", 0, { keycap: "#2f323c", block: "#1e212b", accent: "#8da4ff", repo: "#8da4ff" }],
  ["dark", 120, { keycap: "#3b2f2e", block: "#2a1e1d", accent: "#f78481", repo: "#f78481" }],
  ["light", null, { keycap: "#f3f2ef", block: "#d7d4ce", accent: "#1a191c", repo: "#00687e" }],
  ["light", 0, { keycap: "#f0f2f6", block: "#d0d4e1", accent: "#5265d3", repo: "#5265d3" }],
  ["auro", null, { keycap: "#9fe870", block: "#ffffff", accent: "#163300", repo: "#65d0dc" }],
  ["auro-dark", 120, { keycap: "#9fe870", block: "#1c1c1c", accent: "#9fe870", repo: "#9fe870" }],
  ["monokai", null, { keycap: "#545255", block: "#454346", accent: "#e3e1dd", repo: "#65d0dc" }],
  ["monokai-light", null, { keycap: "#ffffff", block: "#ffffff", accent: "#403c41", repo: "#00687e" }],
];

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

describe("themePalette", () => {
  for (const [theme, hue, expected] of BROWSER) {
    it(`${theme} con tono ${hue ?? "ninguno"} pinta lo mismo que el escritorio`, () => {
      const palette = themePalette(theme, hue);
      for (const [key, value] of Object.entries(expected)) {
        const got = channels(palette[key as keyof typeof expected]);
        channels(value).forEach((channel, i) => expect(Math.abs(got[i]! - channel), `${key}: ${palette[key as keyof typeof expected]} contra ${value}`).toBeLessThanOrEqual(1));
      }
    });
  }

  it("Auro pinta lo elegido en lima con texto bosque", () => {
    expect(themePalette("auro-dark", null).keycapInk).toBe("#163300");
    expect(themePalette("dark", null).keycapInk).toBe(themePalette("dark", null).ink);
  });
});

describe("resolvePaletteTheme", () => {
  it("auto es Oscuro dentro de la franja nocturna, también la que cruza la medianoche", () => {
    expect(resolvePaletteTheme("auto", 23, 20, 7)).toBe("dark");
    expect(resolvePaletteTheme("auto", 3, 20, 7)).toBe("dark");
    expect(resolvePaletteTheme("auto", 7, 20, 7)).toBe("light");
    expect(resolvePaletteTheme("auto", 12, 9, 17)).toBe("dark");
    expect(resolvePaletteTheme("auto", 18, 9, 17)).toBe("light");
  });

  it("respeta un tema elegido y cae en Oscuro con uno desconocido", () => {
    expect(resolvePaletteTheme("monokai-ristretto", 12, 20, 7)).toBe("monokai-ristretto");
    expect(resolvePaletteTheme("solarized", 12, 20, 7)).toBe("dark");
    expect(resolvePaletteTheme(undefined, 12, 20, 7)).toBe("dark");
  });
});
