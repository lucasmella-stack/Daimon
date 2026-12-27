import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { textForSpeech } from './speechText';
import { cleanTranscript, isLikelyHallucination, keepNearestVoice, loudnessDb } from './transcriptFilters';

describe('voz: propiedades del texto', () => {
  it('lo limpio nunca conserva etiquetas y limpiarlo otra vez no cambia nada', () => {
    fc.assert(
      fc.property(fc.string({ unit: fc.constantFrom('[', ']', '(', ')', '*', ' ', 'a', 'Hola', '.', 'MÚSICA') }), (raw) => {
        const clean = cleanTranscript(raw);
        if (clean === null) return;
        expect(clean).toMatch(/\p{L}|\p{N}/u);
        expect(clean).toBe(clean.trim());
        expect(cleanTranscript(clean)).toBe(clean);
      }),
    );
  });

  it('una palabra repetida muchas veces siempre se detecta como invento', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z]{1,8}$/), fc.integer({ min: 4, max: 20 }), (word, times) => {
        expect(isLikelyHallucination(Array(times).fill(word).join(' '))).toBe(true);
      }),
    );
  });

  it('nada de esto tira una excepción con texto cualquiera', () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        isLikelyHallucination(text);
        const spoken = textForSpeech(text);
        expect(spoken === null || typeof spoken === 'string').toBe(true);
      }),
    );
  });

  it('el nivel de voz es siempre un número, aun sin muestras', () => {
    fc.assert(
      fc.property(fc.array(fc.float({ min: 0, max: 1, noNaN: true })), (windows) => {
        expect(Number.isNaN(loudnessDb(windows))).toBe(false);
      }),
    );
  });

  it('elegir la voz más cercana nunca inventa partes', () => {
    const part = fc.record({ text: fc.string({ minLength: 1 }), levelDb: fc.option(fc.float({ min: -90, max: 0, noNaN: true }), { nil: undefined }) });
    fc.assert(
      fc.property(fc.array(part), (parts) => {
        for (const text of keepNearestVoice(parts)) expect(parts.some((p) => p.text === text)).toBe(true);
      }),
    );
  });
});
