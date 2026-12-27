// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { AudioTimeline } from './audioTimeline';

/**
 * El párrafo salía entrecortado porque cada oración se programaba recién
 * cuando la anterior había TERMINADO de sonar (y speak() esperaba además la
 * latencia de salida del sistema, que con un parlante Bluetooth son cientos
 * de milisegundos). La línea de tiempo pega una oración con la siguiente:
 * la que viene arranca exactamente donde termina la que suena.
 */
describe('AudioTimeline', () => {
  it('la primera frase arranca con el margen de entrada, no en el instante cero', () => {
    const timeline = new AudioTimeline(0.02);
    expect(timeline.reserve(1.5, 10)).toBe(10.02);
  });

  it('la frase siguiente arranca donde termina la anterior, aunque el reloj no haya avanzado', () => {
    const timeline = new AudioTimeline(0.02);
    const first = timeline.reserve(2, 10);
    const second = timeline.reserve(3, 10.5);
    expect(first).toBe(10.02);
    expect(second).toBe(12.02);
    expect(timeline.endsAt).toBe(15.02);
  });

  it('si la línea de tiempo ya se vació, la frase arranca desde el reloj actual', () => {
    const timeline = new AudioTimeline(0.02);
    timeline.reserve(1, 10);
    expect(timeline.reserve(1, 30)).toBe(30.02);
  });

  it('cortar la vacía: lo que venga después arranca de nuevo desde el reloj', () => {
    const timeline = new AudioTimeline(0.02);
    timeline.reserve(5, 10);
    timeline.clear();
    expect(timeline.endsAt).toBe(0);
    expect(timeline.reserve(1, 11)).toBe(11.02);
  });

  it('sabe cuánto falta para quedar en silencio', () => {
    const timeline = new AudioTimeline(0.02);
    timeline.reserve(2, 10);
    expect(timeline.remainingSeconds(10)).toBeCloseTo(2.02, 5);
    expect(timeline.remainingSeconds(13)).toBe(0);
  });
});
