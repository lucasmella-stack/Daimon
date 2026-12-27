import { describe, expect, it } from 'vitest';

import { skinForTheme } from './skin';

describe('skinForTheme', () => {
  it('sólo Auro (claro u oscuro) es el skin de Auro', () => {
    expect(skinForTheme('auro')).toBe('auro');
    expect(skinForTheme('auro-dark')).toBe('auro');
    for (const theme of ['light', 'dark', 'monokai', 'auto', null, undefined]) {
      expect(skinForTheme(theme)).toBe('daimon');
    }
  });
});
