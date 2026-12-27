// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cache = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock('./audioCacheStorage.js', () => ({ audioCacheGet: cache.get, audioCachePut: cache.put }));

import { LocalVoiceProvider } from './LocalVoiceProvider';
import type { VoiceProfile } from './types';

/**
 * Prueba de Lucas del 22/12: «no lo puedo interrumpir» y la cara casi no se movía. Encadenada,
 * `speak()` vuelve cuando la frase quedó PROGRAMADA; ahí mismo avisaba «idle», apagaba la
 * medición de la voz y se olvidaba de las fuentes, así que `cancel()` no tenía qué parar.
 */
const marvin: VoiceProfile = { id: 'marvin-piper', label: 'Marvin', providerId: 'local', voiceRef: 'marvin-piper' };
const SAMPLE_RATE = 22050;

let frames: Map<number, () => void>;
let nextFrame: number;
let ctx: ReturnType<typeof fakeContext>;

function fakeContext() {
  const stops: ReturnType<typeof vi.fn>[] = [];
  return {
    stops,
    currentTime: 100,
    sampleRate: SAMPLE_RATE,
    state: 'running' as const,
    outputLatency: 0,
    baseLatency: 0,
    destination: {},
    resume: vi.fn(),
    close: vi.fn(),
    createAnalyser: () => ({
      fftSize: 0,
      frequencyBinCount: 128,
      connect: vi.fn(),
      getByteTimeDomainData: (data: Uint8Array) => data.fill(160),
    }),
    createGain: () => ({
      gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }),
    createBufferSource: () => {
      const stop = vi.fn();
      stops.push(stop);
      return { buffer: null, onended: null, connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop };
    },
    createBuffer: (_channels: number, length: number, rate: number) => ({
      duration: length / rate,
      length,
      sampleRate: rate,
      copyToChannel: vi.fn(),
    }),
  };
}

function runFrame() {
  const due = [...frames.values()];
  frames.clear();
  due.forEach((callback) => callback());
}

const pcm = (seconds: number) => new Uint8Array(Math.round(seconds * SAMPLE_RATE) * 2);

beforeEach(() => {
  cache.get.mockReset();
  cache.put.mockReset().mockResolvedValue(undefined);
  frames = new Map();
  nextFrame = 1;
  ctx = fakeContext();
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
    frames.set(nextFrame, callback);
    return nextFrame++;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.stubGlobal('AudioContext', function AudioContextStub() { return ctx; });
});
afterEach(() => vi.unstubAllGlobals());

describe.each([
  ['guardada', () => cache.get.mockResolvedValue({ pcmBlob: new Blob([pcm(2)]), sampleRate: SAMPLE_RATE })],
  [
    'recién hecha',
    () => {
      cache.get.mockResolvedValue(null);
      vi.stubGlobal('fetch', vi.fn(async () => new Response(pcm(2), { headers: { 'X-Daimon-Sample-Rate': String(SAMPLE_RATE) } })));
    },
  ],
])('frase %s encadenada, mientras todavía suena', (_name, arrange) => {
  it('cancelar para el audio de todas las frases ya programadas', async () => {
    arrange();
    const provider = new LocalVoiceProvider();
    await provider.speak('Primera.', { gapless: true }, marvin);
    await provider.speak('Segunda.', { gapless: true }, marvin);
    expect(ctx.stops.length).toBeGreaterThanOrEqual(2);

    provider.cancel();

    for (const stop of ctx.stops) expect(stop).toHaveBeenCalled();
  });

  it('sigue diciendo que habla: no avisa «idle» hasta que termina', async () => {
    arrange();
    const onStateChange = vi.fn();
    await new LocalVoiceProvider().speak('Primera.', { gapless: true, onStateChange }, marvin);

    expect(onStateChange).toHaveBeenLastCalledWith('speaking');
  });

  it('sigue midiendo la voz para mover la cara, y para sola cuando se calla', async () => {
    arrange();
    const onAmplitude = vi.fn();
    await new LocalVoiceProvider().speak('Primera.', { gapless: true, onAmplitude }, marvin);

    runFrame();
    expect(onAmplitude.mock.lastCall![0].amplitude).toBeGreaterThan(0.5);
    ctx.currentTime = 101;
    runFrame();
    expect(onAmplitude.mock.lastCall![0].amplitude).toBeGreaterThan(0.5);
    expect(frames.size).toBe(1);

    ctx.currentTime = 103;
    runFrame();
    expect(onAmplitude).toHaveBeenLastCalledWith({ amplitude: 0 });
    expect(frames.size).toBe(0);
  });
});
