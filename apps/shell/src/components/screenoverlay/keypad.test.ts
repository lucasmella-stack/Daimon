import { describe, expect, it } from 'vitest';

import { keypadSide } from './keypad';

// Monitor de 1920 px de ancho que arranca en x = 0.
const MONITOR = { x: 0, width: 1920 };

describe('keypadSide', () => {
  it('abre hacia el centro de la pantalla: a la derecha si la pantallita está a la izquierda', () => {
    expect(keypadSide(200, MONITOR)).toBe('right');
  });

  it('y a la izquierda si está sobre el lado derecho', () => {
    expect(keypadSide(1700, MONITOR)).toBe('left');
  });

  it('respeta dónde empieza el monitor (segunda pantalla a la derecha)', () => {
    const second = { x: 1920, width: 1280 };
    expect(keypadSide(2000, second)).toBe('right');
    expect(keypadSide(3100, second)).toBe('left');
  });

  it('sin saber dónde está, a la derecha (lo de siempre)', () => {
    expect(keypadSide(null, MONITOR)).toBe('right');
    expect(keypadSide(500, null)).toBe('right');
  });
});
