import { describe, expect, it } from 'vitest';

import {
  normalizeScreenHueRotation,
  oklchHueOfHsl,
  screenAbsoluteHue,
  systemAccentHue,
} from './screenColor';

describe('screen color', () => {
  it('normalizes rotation and maps it to the original blue hue', () => {
    expect(normalizeScreenHueRotation(360)).toBe(0);
    expect(normalizeScreenHueRotation(-1)).toBe(359);
    expect(screenAbsoluteHue(0)).toBe(237);
    expect(screenAbsoluteHue(123)).toBe(0);
  });
});

describe('systemAccentHue', () => {
  it('pasa el color elegido a tono OKLCH: rojo, verde y azul puros caen donde deben', () => {
    // Referencias de Ottosson: sRGB rojo ≈ 29°, verde ≈ 142°, azul ≈ 264° en OKLCH.
    expect(oklchHueOfHsl(0, 1, 0.5)).toBeCloseTo(29.2, 0);
    expect(oklchHueOfHsl(120, 1, 0.5)).toBeCloseTo(142.5, 0);
    expect(oklchHueOfHsl(240, 1, 0.5)).toBeCloseTo(264.1, 0);
  });

  it('sigue a la rotación de los ojos y siempre queda en [0, 360)', () => {
    for (const rotation of [0, 48, 102, 123, 168, 246, 359]) {
      const hue = systemAccentHue(rotation);
      expect(hue).toBeGreaterThanOrEqual(0);
      expect(hue).toBeLessThan(360);
    }
    expect(systemAccentHue(0)).not.toBe(systemAccentHue(168));
  });
});

