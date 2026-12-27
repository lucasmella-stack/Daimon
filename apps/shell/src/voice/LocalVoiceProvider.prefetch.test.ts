// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const cache = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock('./audioCacheStorage.js', () => ({ audioCacheGet: cache.get, audioCachePut: cache.put }));

import { LocalVoiceProvider } from './LocalVoiceProvider';
import type { VoiceProfile } from './types';

const marvin: VoiceProfile = { id: 'marvin-piper', label: 'Marvin', providerId: 'local', voiceRef: 'marvin-piper' };

function pcmResponse(bytes: number, sampleRate = 22050): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(bytes / 2));
      controller.enqueue(new Uint8Array(bytes / 2));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'X-Daimon-Sample-Rate': String(sampleRate) } });
}

beforeEach(() => {
  cache.get.mockReset().mockResolvedValue(null);
  cache.put.mockReset().mockResolvedValue(undefined);
});

/**
 * La voz iba entrecortada: cada oración de la respuesta se sintetizaba recién
 * cuando terminaba de sonar la anterior (y el stream espera 1,2 s de
 * prebuffer antes de arrancar). `prefetch` sintetiza la oración siguiente
 * mientras suena la actual y la deja en la caché, de donde `speak` la toma
 * al instante.
 */
describe('LocalVoiceProvider.prefetch', () => {
  it('descarga el audio de la frase y lo guarda en la caché con su sample rate', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(pcmResponse(4000));
    const provider = new LocalVoiceProvider();
    await expect(provider.prefetch('Hola Lucas.', marvin)).resolves.toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toMatch(/\/v1\/tts\/stream$/);
    expect(cache.put).toHaveBeenCalledTimes(1);
    const [text, voiceId, blob, sampleRate] = cache.put.mock.calls[0] as [string, string, Blob, number];
    expect(text).toBe('Hola Lucas.');
    expect(voiceId).toBe('marvin-piper');
    expect(blob.size).toBe(4000);
    expect(sampleRate).toBe(22050);
    fetchSpy.mockRestore();
  });

  it('no vuelve a pedir una frase ya cacheada ni una que ya está bajando', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => pcmResponse(2000));
    const provider = new LocalVoiceProvider();
    const first = provider.prefetch('Una.', marvin);
    const again = provider.prefetch('Una.', marvin);
    await Promise.all([first, again]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    cache.get.mockResolvedValue({ pcmBlob: new Blob([new Uint8Array(10)]), sampleRate: 22050 });
    await expect(provider.prefetch('Ya estaba.', marvin)).resolves.toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();
  });

  it('un error del servidor no rompe nada: la frase se sintetiza al hablar, como antes', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('boom', { status: 500 }));
    const provider = new LocalVoiceProvider();
    await expect(provider.prefetch('Falla.', marvin)).resolves.toBe(false);
    expect(cache.put).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
