/**
 * El teléfono no lee CSS: pinta con `themePalette` del core, que transcribe los bloques de tema de
 * index.css y minimal-identity.css. Si alguien cambia un color acá y no allá, el teléfono se ve
 * distinto del escritorio: este test lee los dos CSS (el segundo gana, como en el navegador) y los
 * compara con el core.
 */
import { describe, expect, it } from 'vitest';
import { PALETTE_THEME_IDS, oklchToHex, systemAccentHue, themePalette, type Palette } from '@daimon/core';
import indexCss from '../index.css?raw';
import identityCss from '../minimal-identity.css?raw';
import { THEME_OPTIONS } from './themes';

const TOKENS: Record<string, Exclude<keyof Palette, 'light'>> = {
  surface: 'surface',
  'surface-raised': 'raised',
  field: 'field',
  composer: 'composer',
  ink: 'ink',
  'ink-soft': 'inkSoft',
  'ink-muted': 'inkMuted',
  'ink-faint': 'inkFaint',
  edge: 'edge',
  divider: 'divider',
  'composer-border': 'composerBorder',
};

/** Las declaraciones `--color-*` de los bloques `:root[data-theme="id"]` (con o sin `[data-ui-tint="none"]`). */
function declared(theme: string, plain: boolean): Map<string, string> {
  const values = new Map<string, string>();
  const selector = plain ? `:root[data-theme="${theme}"][data-ui-tint="none"]` : `:root[data-theme="${theme}"]`;
  for (const css of [indexCss, identityCss]) {
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selectors = match[1]!.replace(/\/\*[\s\S]*?\*\//g, '').split(',').map((s) => s.trim());
      if (!selectors.includes(selector)) continue;
      for (const decl of match[2]!.matchAll(/--color-([\w-]+):\s*([^;]+);/g)) values.set(decl[1]!, decl[2]!.trim());
    }
  }
  return values;
}

/** Cualquier color fijo en [r, g, b, a] (0–255 y 0–1), para comparar `#hex8` con `rgb(… / a)`. */
function rgba(color: string): number[] {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(color);
  if (hex) {
    const h = hex[1]!.length <= 4 ? [...hex[1]!].map((c) => c + c).join('') : hex[1]!;
    const n = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    return [...n, h.length === 8 ? Math.round((parseInt(h.slice(6), 16) / 255) * 100) / 100 : 1];
  }
  const nums = color.match(/[\d.]+/g)!.map(Number);
  return [nums[0]!, nums[1]!, nums[2]!, Math.round((nums[3] ?? 1) * 100) / 100];
}

describe('la paleta del teléfono y el CSS del escritorio', () => {
  it('cubre todos los temas del selector', () => {
    expect([...PALETTE_THEME_IDS].sort()).toEqual(THEME_OPTIONS.map((option) => option.id).sort());
  });

  for (const theme of PALETTE_THEME_IDS) {
    it(`${theme}: cada color del CSS es el del core, con y sin color de la interfaz`, () => {
      const tinted = declared(theme, false);
      const plain = new Map([...tinted, ...declared(theme, true)]);
      expect(tinted.size).toBeGreaterThan(0);
      for (const [cssName, token] of Object.entries(TOKENS)) {
        for (const [values, uiHue] of [[plain, null], [tinted, 40]] as const) {
          const value = values.get(cssName);
          if (value === undefined) continue;
          const actual = themePalette(theme, uiHue)[token];
          const oklch = /^oklch\(([\d.]+) ([\d.]+) var\(--accent-hue/.exec(value);
          const expected = oklch ? oklchToHex(Number(oklch[1]), Number(oklch[2]), systemAccentHue(uiHue ?? 0)) : value;
          expect(rgba(actual), `${theme} ${cssName} (${uiHue ?? 'sin color'})`).toEqual(rgba(expected));
        }
      }
    });
  }
});
