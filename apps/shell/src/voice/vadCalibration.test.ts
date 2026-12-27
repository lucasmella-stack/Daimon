import { describe, expect, it } from 'vitest';

import { calibrateVad, noiseFloorOf, quietestBucket } from './vadCalibration.js';

describe('noiseFloorOf', () => {
  it('ignora la voz que entra durante la calibración', () => {
    // El caso real: tocás el botón y decís "hola" enseguida. Con la mediana el
    // piso se iba a 0,3 y el umbral quedaba tan alto que no te escuchaba más.
    const conVoz = [0.05, 0.06, 0.3, 0.35, 0.32, 0.055, 0.058, 0.052, 0.31, 0.29];

    expect(noiseFloorOf(conVoz)).toBeLessThan(0.07);
  });

  it('mide la sala cuando está callada', () => {
    expect(noiseFloorOf([0.05, 0.052, 0.048, 0.051, 0.049])).toBeLessThan(0.052);
  });

  it('devuelve 0 sin muestras', () => {
    expect(noiseFloorOf([])).toBe(0);
  });
});

describe('quietestBucket', () => {
  it('se queda con el tramo más callado, que es el ruido de la sala', () => {
    // Tramos de medio segundo: tres con voz, uno con el respiro entre palabras.
    expect(quietestBucket([0.31, 0.28, 0.05, 0.33])).toBeCloseTo(0.05, 5);
  });

  it('hablar sin parar no lo mueve mientras haya un respiro', () => {
    const conRespiro = [0.3, 0.3, 0.048, 0.3, 0.3, 0.3, 0.3, 0.3];

    expect(quietestBucket(conRespiro)).toBeCloseTo(0.048, 5);
  });

  it('devuelve 0 sin tramos', () => {
    expect(quietestBucket([])).toBe(0);
  });
});

describe('calibrateVad', () => {
  it('sube el umbral en un micrófono ruidoso', () => {
    // El caso medido en la máquina del autor: piso 0,06 con la sala en
    // silencio. Con el umbral fijo viejo (0,012) el detector veía habla
    // permanente y las frases se cortaban por el tope de 10s.
    const { speech, bargeIn } = calibrateVad(0.06);

    expect(speech).toBeGreaterThan(0.06);
    expect(bargeIn).toBeGreaterThan(speech);
  });

  it('no se vuelve sordo aunque el ambiente sea un desastre', () => {
    const { speech, bargeIn } = calibrateVad(5);

    expect(speech).toBeLessThanOrEqual(0.3);
    expect(bargeIn).toBeLessThanOrEqual(0.45);
  });

  it('mantiene un piso mínimo con un micrófono impecable', () => {
    // Un auricular puede dar casi cero: sin piso mínimo, cualquier soplido
    // contaría como voz.
    const { floor, speech } = calibrateVad(0.0001);

    expect(floor).toBeGreaterThan(0.0001);
    expect(speech).toBeGreaterThan(0.0001);
  });

  it('tolera un valor inválido', () => {
    expect(calibrateVad(Number.NaN).speech).toBeGreaterThan(0);
  });
});
