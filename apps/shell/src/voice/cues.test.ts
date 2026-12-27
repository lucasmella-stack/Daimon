import { describe, expect, it } from 'vitest';
import { PROCESSING_CUE_URLS, pickProcessingCue } from './cues.js';

describe('pickProcessingCue', () => {
  it('nunca repite el anterior', () => {
    let last: string | null = null;
    for (let i = 0; i < 200; i++) {
      const next = pickProcessingCue(last);
      expect(next).not.toBe(last);
      expect(PROCESSING_CUE_URLS).toContain(next);
      last = next;
    }
  });

  it('con el tiempo usa todos', () => {
    const seen = new Set<string>();
    let last: string | null = null;
    for (let i = 0; i < 200; i++) seen.add((last = pickProcessingCue(last)));
    expect(seen.size).toBe(PROCESSING_CUE_URLS.length);
  });
});

describe('los ruiditos existen', () => {
  it('cada sonido de la lista está en public/', () => {
    const files = Object.keys(import.meta.glob('/public/voice/*.wav', { query: '?url', import: 'default' }));
    const served = files.map((file) => file.replace(/^\/public/, ''));
    for (const url of PROCESSING_CUE_URLS) expect(served, url).toContain(url);
  });
});
