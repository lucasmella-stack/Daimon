import { describe, expect, it } from 'vitest';

import { formatMinutes, parseTypedNumber, stepMinutes } from './minuteSteps';

describe('stepMinutes: un contador que llega a horas sin 240 toques', () => {
  it('sube de a 1 hasta 10, de a 5 hasta la hora y de a 30 después', () => {
    expect(stepMinutes(5, 1, 1, 240)).toBe(6);
    expect(stepMinutes(10, 1, 1, 240)).toBe(15);
    expect(stepMinutes(55, 1, 1, 240)).toBe(60);
    expect(stepMinutes(60, 1, 1, 240)).toBe(90);
  });

  it('baja por el mismo camino', () => {
    expect(stepMinutes(90, -1, 1, 240)).toBe(60);
    expect(stepMinutes(60, -1, 1, 240)).toBe(55);
    expect(stepMinutes(15, -1, 1, 240)).toBe(10);
    expect(stepMinutes(10, -1, 1, 240)).toBe(9);
  });

  it('un valor guardado fuera de la grilla vuelve a ella', () => {
    expect(stepMinutes(13, 1, 1, 240)).toBe(15);
    expect(stepMinutes(13, -1, 1, 240)).toBe(10);
    expect(stepMinutes(70, 1, 1, 240)).toBe(90);
    expect(stepMinutes(70, -1, 1, 240)).toBe(60);
  });

  it('no pasa de los topes', () => {
    expect(stepMinutes(240, 1, 5, 240)).toBe(240);
    expect(stepMinutes(5, -1, 5, 240)).toBe(5);
    expect(stepMinutes(230, 1, 5, 240)).toBe(240);
  });

  it('de punta a punta son pocos toques y vuelve al mismo lugar', () => {
    let value = 1;
    let taps = 0;
    while (value < 240) {
      value = stepMinutes(value, 1, 1, 240);
      taps += 1;
    }
    expect(taps).toBeLessThan(30);
    while (value > 1) value = stepMinutes(value, -1, 1, 240);
    expect(value).toBe(1);
  });
});

describe('formatMinutes', () => {
  it('minutos sueltos, horas justas y horas con resto', () => {
    expect(formatMinutes(45)).toBe('45 min');
    expect(formatMinutes(60)).toBe('1 h');
    expect(formatMinutes(90)).toBe('1 h 30');
    expect(formatMinutes(240)).toBe('4 h');
  });
});

describe('parseTypedNumber: lo que se escribe en el número de un contador', () => {
  it('toma el número aunque venga con su unidad, y redondea', () => {
    expect(parseTypedNumber('90')).toBe(90);
    expect(parseTypedNumber(' 45 min')).toBe(45);
    expect(parseTypedNumber('12,6s')).toBe(13);
    expect(parseTypedNumber('110%')).toBe(110);
  });
  it('sin número no hay valor: no se guarda nada', () => {
    expect(parseTypedNumber('')).toBeNull();
    expect(parseTypedNumber('min')).toBeNull();
  });
});
