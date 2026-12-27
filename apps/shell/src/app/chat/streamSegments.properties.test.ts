import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { extractStreamingSegment } from './streamSegments';

const text = fc.string({ unit: fc.constantFrom('hola', ' ', '.', ',', '\n', '!', 'palabra', '¿', '…', ':', 'a') });

describe('extractStreamingSegment: partir la respuesta para decirla en voz alta', () => {
  it('siempre avanza y nunca se pasa: la voz no se cuelga repitiendo un trozo', () => {
    fc.assert(
      fc.property(text, fc.boolean(), fc.boolean(), (slice, force, first) => {
        const got = extractStreamingSegment(slice, force, first);
        if (!got) return;
        expect(got.advance).toBeGreaterThan(0);
        expect(got.advance).toBeLessThanOrEqual(slice.length);
        expect(got.text.trim()).not.toBe('');
      }),
    );
  });

  it('al final del turno no se pierde ninguna palabra', () => {
    fc.assert(
      fc.property(text, (full) => {
        let rest = full;
        const said: string[] = [];
        for (let i = 0; i <= full.length; i++) {
          const got = extractStreamingSegment(rest, true, i === 0);
          if (!got) break;
          said.push(got.text);
          rest = rest.slice(got.advance);
        }
        const words = (value: string) => value.match(/[\p{L}\p{N}]+/gu) ?? [];
        expect(words(said.join(' '))).toEqual(words(full));
      }),
    );
  });
});
