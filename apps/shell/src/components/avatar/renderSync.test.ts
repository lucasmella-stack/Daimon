import { describe, expect, it } from 'vitest';

import buildIcon from '../../../../../tools/avatar-render/build_icon.py?raw';
import monitorModel from '../../../../../tools/avatar-render/monitor_model.py?raw';
import palette from '../../../../../tools/avatar-render/palette.py?raw';
import { DEFAULT_SHELL_COLOR, SHELL_COLOR_IDS } from './shells';
import { EYE_STYLE_IDS, EYE_STYLE_PALETTES, EYE_STYLES, GLASS_H, GLASS_W, type Eye } from './eyes';

/**
 * El ícono, el favicon y los logos de la barra salen de `tools/avatar-render/build_icon.py`,
 * que dibuja los ojos con una copia de estos valores (Python no puede importar el TS).
 * Toda copia diverge: este test es el que se entera. Lo mismo con la medida del vidrio,
 * que manda el modelo de Blender y de la que salen las esquinas de cada cuadro.
 */

const num = (s: string) => Number(s.trim());

function pythonStyles(): Record<string, { eyes: number[][]; rgb: number[] }> {
  const out: Record<string, { eyes: number[][]; rgb: number[] }> = {};
  const line = /"(\w+)": \(\[\(([^)]*)\), \(([^)]*)\)\], \(([^)]*)\)\)/g;
  for (const m of buildIcon.matchAll(line)) {
    const [, id, left, right, rgb] = m;
    out[id!] = {
      eyes: [left!.split(',').map(num), right!.split(',').map(num)],
      rgb: rgb!.split(',').map(num),
    };
  }
  return out;
}

const tuple = (e: Eye) => [e.x, e.y, e.w, e.h, e.angle];

const hexToRgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

describe('los ojos del ícono son los de la app', () => {
  const styles = pythonStyles();

  it('build_icon.py tiene los mismos personajes', () => {
    expect(Object.keys(styles).sort()).toEqual([...EYE_STYLE_IDS].sort());
  });

  it.each(EYE_STYLE_IDS)('%s: misma forma y mismo color', (id) => {
    expect(styles[id]!.eyes).toEqual([tuple(EYE_STYLES[id].left), tuple(EYE_STYLES[id].right)]);
    expect(styles[id]!.rgb).toEqual(hexToRgb(EYE_STYLE_PALETTES[id].glow));
  });
});

describe('el vidrio mide lo mismo en todos lados', () => {
  it('el modelo de Blender, eyes.ts y build_icon.py', () => {
    const m = monitorModel.match(/GLASS = \{"w": ([\d.]+), "h": ([\d.]+)/);
    expect(m).not.toBeNull();
    const ratio = num(m![2]!) / num(m![1]!);
    expect(GLASS_H / GLASS_W).toBeCloseTo(ratio, 6);
    expect(buildIcon).toContain(`GLASS_H = ${m![2]} / ${m![1]!.replace(/\.0$/, '')} * GLASS_W`);
  });
});

describe('los colores de carcasa son los mismos en el render y en la app', () => {
  it('palette.py tiene los mismos identificadores, en el mismo orden', () => {
    const fallback = palette.match(/^DEFAULT = "([\w-]+)"/m)?.[1];
    const block = palette.slice(palette.indexOf('HEX = {'), palette.indexOf('IDS = '));
    const ids = [...block.matchAll(/^ {4}"([\w-]+)": \{/gm)].map((m) => m[1]);
    expect(fallback).toBe(DEFAULT_SHELL_COLOR);
    expect([fallback, ...ids]).toEqual([...SHELL_COLOR_IDS]);
  });
});
