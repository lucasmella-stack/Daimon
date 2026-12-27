import { describe, expect, it } from 'vitest';

import { createResampleState, mergeChunksToBlob, resampleContinuous } from './pcmAudio.js';

/** Una rampa 0,1,2,… es la señal ideal para esto: cualquier salto de fase en
 *  la junta entre chunks aparece como un escalón que rompe la progresión. */
function ramp(from: number, count: number): Float32Array {
  return new Float32Array(Array.from({ length: count }, (_, i) => from + i));
}

describe('resampleContinuous', () => {
  it('devuelve la entrada intacta cuando las tasas coinciden', () => {
    const state = createResampleState();
    const input = ramp(0, 4);

    expect([...resampleContinuous(input, state, 1)]).toEqual([0, 1, 2, 3]);
  });

  it('mantiene la fase entre chunks: la junta no salta ni repite', () => {
    // 24 kHz -> 48 kHz: un sample de entrada cada dos de salida.
    const state = createResampleState();
    const step = 24000 / 48000;

    const first = [...resampleContinuous(ramp(0, 4), state, step)];
    const second = [...resampleContinuous(ramp(4, 4), state, step)];

    // Concatenados tienen que seguir siendo una rampa de paso 0,5 exacto: eso
    // es justo lo que se rompía cuando cada chunk se remuestreaba por su
    // cuenta y aparecían los microcortes.
    const joined = [...first, ...second];
    for (let i = 1; i < joined.length; i += 1) {
      expect(joined[i]! - joined[i - 1]!).toBeCloseTo(step, 10);
    }
    expect(joined[0]).toBe(0);
  });

  it('interpola a mitad de camino al duplicar la tasa', () => {
    const state = createResampleState();

    const out = [...resampleContinuous(new Float32Array([0, 1]), state, 0.5)];

    expect(out).toEqual([0, 0.5]);
  });

  it('no emite nada con un chunk vacío y conserva el estado', () => {
    const state = createResampleState();
    resampleContinuous(ramp(0, 4), state, 0.5);
    const before = { ...state };

    expect(resampleContinuous(new Float32Array(0), state, 0.5).length).toBe(0);
    expect(state).toEqual(before);
  });
});

describe('mergeChunksToBlob', () => {
  it('concatenates PCM chunks in order for the audio cache', async () => {
    const blob = mergeChunksToBlob([
      new Uint8Array([1, 2, 3]),
      new Uint8Array([4, 5]),
      new Uint8Array([6]),
    ]);

    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect([...bytes]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('returns an empty blob when there are no chunks', async () => {
    const blob = mergeChunksToBlob([]);

    expect(blob.size).toBe(0);
    expect((await blob.arrayBuffer()).byteLength).toBe(0);
  });
});
