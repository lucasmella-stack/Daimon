import { describe, expect, it } from 'vitest';

import { MIN_PANE_PX, resizePair, shareOf } from './paneWeights';

describe('resizePair', () => {
  it('pasa alto de la ventana de abajo a la de arriba', () => {
    // dos ventanas iguales en 600 px: 300 y 300. Arrastrar 100 hacia abajo.
    const next = resizePair({}, ['browser', 'terminal'], 'browser', 'terminal', 100, 600);
    expect(next.browser! * 300).toBeCloseTo(400);
    expect(next.terminal! * 300).toBeCloseTo(200);
  });

  it('no toca las ventanas que no son del par', () => {
    const next = resizePair({ diff: 2 }, ['browser', 'terminal', 'diff'], 'browser', 'terminal', 50, 800);
    expect(next.diff).toBe(2);
  });

  it('ninguna baja del mínimo: arrastrar de más no hace desaparecer una ventana', () => {
    const next = resizePair({}, ['browser', 'terminal'], 'browser', 'terminal', 5000, 600);
    const pxPerWeight = 600 / (next.browser! + next.terminal!);
    expect(next.terminal! * pxPerWeight).toBeCloseTo(MIN_PANE_PX);
  });

  it('el alto total del par se conserva', () => {
    const next = resizePair({}, ['browser', 'terminal'], 'browser', 'terminal', -120, 600);
    expect(next.browser! + next.terminal!).toBeCloseTo(2);
  });

  it('sin alto de columna medido no cambia nada', () => {
    const weights = { browser: 1 };
    expect(resizePair(weights, ['browser', 'terminal'], 'browser', 'terminal', 50, 0)).toBe(weights);
  });
});

import { sanitizeWeights } from './paneWeights';

describe('sanitizeWeights', () => {
  it('se queda sólo con pesos numéricos positivos de ventanas conocidas', () => {
    expect(sanitizeWeights({ browser: 2, terminal: 0, files: -1, diff: '3', otra: 5 })).toEqual({ browser: 2 });
  });

  it('cualquier cosa que no sea un objeto vuelve al reparto parejo', () => {
    expect(sanitizeWeights(null)).toEqual({});
    expect(sanitizeWeights([1, 2])).toEqual({});
    expect(sanitizeWeights('x')).toEqual({});
  });

  it('descarta NaN e Infinity', () => {
    expect(sanitizeWeights({ browser: Number.NaN, terminal: Number.POSITIVE_INFINITY })).toEqual({});
  });
});

describe('shareOf', () => {
  it('una ventana sola se lleva todo el alto aunque su peso guardado sea chico', () => {
    expect(shareOf({ summary: 0.088 }, ['summary'], 'summary')).toBe(1);
  });

  it('entre varias suman 1 y conservan la proporción; sin peso guardado vale 1', () => {
    const open = ['summary', 'terminal', 'diff'] as const;
    const weights = { summary: 1, terminal: 3 };
    const shares = open.map((pane) => shareOf(weights, [...open], pane));
    expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(shares).toEqual([0.2, 0.6, 0.2]);
  });
});
