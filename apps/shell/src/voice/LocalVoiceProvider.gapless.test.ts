// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const cache = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock('./audioCacheStorage.js', () => ({ audioCacheGet: cache.get, audioCachePut: cache.put }));

import { LocalVoiceProvider } from './LocalVoiceProvider';
import type { VoiceProfile } from './types';

const marvin: VoiceProfile = { id: 'marvin-piper', label: 'Marvin', providerId: 'local', voiceRef: 'marvin-piper' };
const SAMPLE_RATE = 22050;

/** Un AudioContext de mentira que anota cuándo arranca cada fuente. */
function fakeAudioContext() {
  const starts: number[] = [];
  const ctx = {
    currentTime: 100,
    sampleRate: SAMPLE_RATE,
    state: 'running' as const,
    outputLatency: 0.25, // parlante Bluetooth: la latencia que causaba el hueco
    baseLatency: 0.01,
    destination: {},
    resume: vi.fn(),
    close: vi.fn(),
    createAnalyser: () => ({ fftSize: 0, frequencyBinCount: 128, connect: vi.fn(), getByteTimeDomainData: vi.fn() }),
    createGain: () => ({ gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), cancelScheduledValues: vi.fn() }, connect: vi.fn(), disconnect: vi.fn() }),
    createBufferSource: () => ({
      buffer: null as unknown,
      onended: null as null | (() => void),
      connect: vi.fn(),
      disconnect: vi.fn(),
      stop: vi.fn(),
      start(at: number) { starts.push(at); },
    }),
    createBuffer: (_channels: number, length: number, rate: number) => ({
      duration: length / rate,
      length,
      sampleRate: rate,
      copyToChannel: vi.fn(),
    }),
  };
  return { ctx, starts };
}

function cachedSentence(seconds: number) {
  return { pcmBlob: new Blob([new Uint8Array(Math.round(seconds * SAMPLE_RATE) * 2)]), sampleRate: SAMPLE_RATE };
}

beforeEach(() => {
  cache.get.mockReset();
  cache.put.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
});

/**
 * El párrafo salía "frase, pausa, frase": cada oración se programaba recién
 * cuando la anterior había terminado de sonar, y speak() esperaba además la
 * latencia de salida del sistema (con Bluetooth, cientos de ms). Encadenadas,
 * la segunda tiene que arrancar exactamente donde termina la primera.
 */
describe('LocalVoiceProvider encadenado', () => {
  it('la segunda oración arranca donde termina la primera, sin esperar a que suene', async () => {
    const { ctx, starts } = fakeAudioContext();
    vi.stubGlobal('AudioContext', function AudioContextStub() { return ctx; });
    cache.get.mockResolvedValueOnce(cachedSentence(2)).mockResolvedValueOnce(cachedSentence(3));

    const provider = new LocalVoiceProvider();
    await provider.speak('Primera oración.', { gapless: true }, marvin);
    await provider.speak('Segunda oración.', { gapless: true }, marvin);

    expect(starts).toHaveLength(2);
    const [first, second] = starts as [number, number];
    expect(first).toBeCloseTo(100.02, 5);
    // Pegada: arranca al terminar la primera (100.02 + 2), no en el reloj actual.
    expect(second).toBeCloseTo(102.02, 5);
    // Lo que falta de sonar incluye lo que tarda en salir por el parlante (0,25 s acá).
    expect(provider.remainingMs()).toBe(Math.ceil((105.02 + 0.25 - 100) * 1000));
  });

  it('con el reloj ya pasado del final, lo último todavía está saliendo por el parlante', async () => {
    const { ctx } = fakeAudioContext();
    vi.stubGlobal('AudioContext', function AudioContextStub() { return ctx; });
    cache.get.mockResolvedValue(cachedSentence(2));

    const provider = new LocalVoiceProvider();
    await provider.speak('Una oración.', { gapless: true }, marvin);
    // Programada hasta 102,02. El reloj marca lo que ya se mezcló, no lo que ya sonó: con el
    // micrófono reabierto acá, Whisper transcribía el final de la frase como si fuera tuyo.
    ctx.currentTime = 102.1;
    expect(provider.remainingMs()).toBe(Math.ceil((102.02 + 0.25 - 102.1) * 1000));
    ctx.currentTime = 102.3;
    expect(provider.remainingMs()).toBe(0);
  });

  it('una frase suelta (no encadenada) corta lo que sonaba y arranca desde el reloj', async () => {
    const { ctx, starts } = fakeAudioContext();
    vi.stubGlobal('AudioContext', function AudioContextStub() { return ctx; });
    cache.get.mockResolvedValue(cachedSentence(2));

    const provider = new LocalVoiceProvider();
    await provider.speak('Encadenada.', { gapless: true }, marvin);
    // Una respuesta nueva (o la prueba de voz de Ajustes) interrumpe: no se
    // apila detrás de lo anterior, lo reemplaza.
    void provider.speak('Interrumpe.', {}, marvin);
    await vi.waitFor(() => expect(starts).toHaveLength(2));

    expect(starts[1]).toBeCloseTo(100.02, 5);
  });

  it('cortar la voz vacía la línea de tiempo', async () => {
    const { ctx } = fakeAudioContext();
    vi.stubGlobal('AudioContext', function AudioContextStub() { return ctx; });
    cache.get.mockResolvedValue(cachedSentence(4));

    const provider = new LocalVoiceProvider();
    await provider.speak('Larga.', { gapless: true }, marvin);
    expect(provider.remainingMs()).toBeGreaterThan(0);
    provider.cancel();
    expect(provider.remainingMs()).toBe(0);
  });
});
