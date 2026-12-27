import { describe, expect, it } from 'vitest';

import { DEFAULT_FONT_SCALE, nearestFontScale, normalizeFontScale, stepFontScale } from './fontScale';

describe('fontScale: el tamaño de la letra', () => {
  it('sube y baja de a un paso, sin pasarse de los extremos', () => {
    expect(stepFontScale(100, 1)).toBe(110);
    expect(stepFontScale(110, -1)).toBe(100);
    expect(stepFontScale(200, 1)).toBe(200);
    expect(stepFontScale(90, -1)).toBe(90);
  });

  it('un valor guardado que no sirve vuelve al normal', () => {
    expect(normalizeFontScale(125)).toBe(125);
    expect(normalizeFontScale(133)).toBe(DEFAULT_FONT_SCALE);
    expect(normalizeFontScale('grande')).toBe(DEFAULT_FONT_SCALE);
    expect(normalizeFontScale(undefined)).toBe(DEFAULT_FONT_SCALE);
  });
});

describe('nearestFontScale: el tamaño escrito a mano', () => {
  it('cae en el de la lista más cercano, sin salirse de los extremos', () => {
    expect(nearestFontScale(130)).toBe(125);
    expect(nearestFontScale(160)).toBe(150);
    expect(nearestFontScale(10)).toBe(90);
    expect(nearestFontScale(900)).toBe(200);
  });
});
