// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WhisperSTT } from './WhisperSTT';
import { WHISPER_FINAL_TIMEOUT_MS, WHISPER_PARTIAL_TIMEOUT_MS } from './whisperRequest';

/**
 * El dictado se ve mientras se habla: cada tanto se transcribe lo que va de la frase.
 * Con `audio_ctx` a la medida y sin reintentos tarda 0,5 s en 2 s de audio; sin eso, de 3 a 7 s
 * (medido el 1/11/2026).
 */

const CHUNK = 1600; // 100 ms a 16 kHz
let ports: { onmessage: ((event: { data: unknown }) => void) | null }[];
let fetchMock: ReturnType<typeof vi.fn>;
let replies: ((text: string) => void)[];
let now: number;

beforeEach(() => {
  ports = [];
  replies = [];
  now = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const node = () => ({ connect: vi.fn(), disconnect: vi.fn(), port: { onmessage: null } });
  class FakeAudioContext {
    state = 'running';
    destination = {};
    audioWorklet = { addModule: vi.fn(async () => {}) };
    close = vi.fn(async () => {});
    createMediaStreamSource = vi.fn(node);
    createAnalyser = vi.fn(() => ({ ...node(), fftSize: 0, frequencyBinCount: 8, getByteTimeDomainData: vi.fn() }));
  }
  class FakeWorkletNode {
    connect = vi.fn();
    disconnect = vi.fn();
    port: { onmessage: ((event: { data: unknown }) => void) | null } = { onmessage: null };
    constructor() {
      ports.push(this.port);
    }
  }
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  fetchMock = vi.fn(() => new Promise((resolve) => {
    replies.push((text) => resolve({ ok: true, json: async () => ({ text }) }));
  }));
  vi.stubGlobal('fetch', fetchMock);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      enumerateDevices: vi.fn(async () => []),
      getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })),
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function feed(ms: number, level: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 100) {
    now += 100;
    ports[0]!.onmessage?.({ data: new Float32Array(CHUNK).fill(level) });
  }
}

async function listening(callbacks: ConstructorParameters<typeof WhisperSTT>[0]) {
  const stt = new WhisperSTT(callbacks, 'http://stt');
  await stt.start();
  feed(400, 0);
  return stt;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('WhisperSTT: lo parcial', () => {
  function hungWhisper() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fetchMock.mockImplementation((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(new DOMException('cortado', 'AbortError')));
    }));
  }

  it('si Whisper no contesta, soltar el micrófono termina igual y lo avisa', async () => {
    hungWhisper();
    const onError = vi.fn();
    const stt = await listening({ onError });
    feed(2000, 0.2);
    const stopped = stt.stop();
    await vi.advanceTimersByTimeAsync(WHISPER_FINAL_TIMEOUT_MS);
    await stopped;
    expect(onError).toHaveBeenCalledWith('Whisper no contestó a tiempo. Probá de nuevo; si sigue así, reiniciá Daimon.');
  });

  it('dos parciales colgados seguidos los apagan, como dos lentos', async () => {
    hungWhisper();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await listening({ onPartial: vi.fn() });
    feed(2000, 0.2);
    await vi.advanceTimersByTimeAsync(WHISPER_PARTIAL_TIMEOUT_MS);
    feed(1000, 0.2);
    await vi.advanceTimersByTimeAsync(WHISPER_PARTIAL_TIMEOUT_MS);
    feed(1000, 0.2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('un parcial colgado no frena a los siguientes', async () => {
    hungWhisper();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await listening({ onPartial: vi.fn() });
    feed(2000, 0.2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(WHISPER_PARTIAL_TIMEOUT_MS);
    feed(1000, 0.2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('sin onPartial no pide nada hasta que termina la frase', async () => {
    await listening({});
    feed(3000, 0.2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('transcribe lo que va de la frase con un audio_ctx a la medida', async () => {
    const onPartial = vi.fn();
    await listening({ onPartial });
    feed(2000, 0.2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const form = fetchMock.mock.calls[0]![1].body as FormData;
    const ctx = Number(form.get('audio_ctx'));
    expect(ctx).toBeGreaterThan(0);
    expect(ctx).toBeLessThan(500);
    // Sin reintentos: con audio corto reintentar lo llevaba de 0,4 s a 7 s.
    expect(form.get('temperature_inc')).toBe('0');
    replies[0]!('Hola como');
    await flush();
    expect(onPartial).toHaveBeenCalledWith('Hola como');
  });

  it('con poca voz todavía no pide nada: Whisper inventa', async () => {
    await listening({ onPartial: vi.fn() });
    feed(1200, 0.2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('un parcial que vuelve mucho más corto no borra lo que ya se ve', async () => {
    const onPartial = vi.fn();
    await listening({ onPartial });
    feed(2000, 0.2);
    replies[0]!('Mirá, revisé el código y encontré el problema');
    await flush();
    feed(1000, 0.2);
    replies[1]!('¡Mira!');
    await flush();
    expect(onPartial).toHaveBeenCalledTimes(1);
    feed(1000, 0.2);
    replies[2]!('Mirá, revisé el código y encontré el problema de la función');
    await flush();
    expect(onPartial).toHaveBeenLastCalledWith('Mirá, revisé el código y encontré el problema de la función');
  });

  it('no encima pedidos: espera a que vuelva el anterior', async () => {
    await listening({ onPartial: vi.fn() });
    feed(4000, 0.2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    replies[0]!('uno');
    await flush();
    feed(1000, 0.2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('lo parcial que vuelve después del cierre de la frase se descarta', async () => {
    const onPartial = vi.fn();
    const onTranscript = vi.fn();
    await listening({ onPartial, onTranscript });
    feed(2000, 0.2);
    feed(1000, 0); // silencio: se cierra la frase
    expect(fetchMock).toHaveBeenCalledTimes(2);
    replies[0]!('viejo');
    replies[1]!('Hola final');
    await flush();
    expect(onPartial).not.toHaveBeenCalledWith('viejo');
    expect(onTranscript).toHaveBeenCalledWith('Hola final', expect.anything());
  });

  it('la frase final va con reintentos y una ventana de Whisper con piso: es la que queda escrita', async () => {
    await listening({ onPartial: vi.fn(), onTranscript: vi.fn() });
    feed(2000, 0.2);
    feed(1000, 0);
    const form = fetchMock.mock.calls[1]![1].body as FormData;
    // Medido el 17/12 con la voz del autor: sin ventana erraba el 31 % de las palabras y tardaba 4,5 s; con un piso
    // de 500, el 2 % y 2,2 s.
    expect(Number(form.get('audio_ctx'))).toBe(500);
    expect(form.get('temperature_inc')).toBeNull();
  });

  it('un parcial que no cuadra con lo que ya se ve se descarta', async () => {
    const onPartial = vi.fn();
    await listening({ onPartial });
    feed(2000, 0.2);
    replies[0]!('Necesito que transcribas lo que voy diciendo');
    await flush();
    feed(1000, 0.2);
    replies[1]!('la respuesta del servidor con datos viejos y algo más largo');
    await flush();
    expect(onPartial).toHaveBeenCalledTimes(1);
  });

  it('un parcial lento suelto no apaga los que siguen', async () => {
    const onPartial = vi.fn();
    await listening({ dictation: true, onPartial });
    feed(2000, 0.2);
    now += 6000;
    replies[0]!('Hola como');
    await flush();
    feed(1000, 0.2);
    const parciales = fetchMock.mock.calls.filter((call) => (call[1].body as FormData).get('temperature_inc') === '0');
    expect(parciales).toHaveLength(2);
  });

  it('dos parciales lentos seguidos los apagan: no se le suma carga a Whisper', async () => {
    await listening({ dictation: true, onPartial: vi.fn() });
    feed(2000, 0.2);
    now += 6000;
    replies[0]!('Hola como');
    await flush();
    feed(1000, 0.2);
    now += 6000;
    replies[1]!('Hola como andás');
    await flush();
    feed(3000, 0.2);
    const parciales = fetchMock.mock.calls.filter((call) => (call[1].body as FormData).get('temperature_inc') === '0');
    expect(parciales).toHaveLength(2);
  });

  it('sin dictado en vivo la frase final va igual con la ventana con piso', async () => {
    await listening({ onTranscript: vi.fn() });
    feed(2000, 0.2);
    feed(1000, 0);
    const form = fetchMock.mock.calls[0]![1].body as FormData;
    expect(Number(form.get('audio_ctx'))).toBe(500);
  });

  it('una frase final sin texto avisa para borrar lo parcial', async () => {
    const onPartial = vi.fn();
    await listening({ onPartial, onTranscript: vi.fn() });
    feed(2000, 0.2);
    feed(1000, 0);
    replies[0]!('algo');
    replies[1]!('');
    await flush();
    expect(onPartial).toHaveBeenLastCalledWith('');
  });

  describe('dictado', () => {
    /** Nivel real del micrófono de Lucas el 1/11/2026: la voz apenas se separa del ruido. */
    const VOZ = 0.2;

    it('una pausa corta no cierra la frase', async () => {
      await listening({ dictation: true, onTranscript: vi.fn() });
      feed(1000, VOZ);
      feed(1000, 0);
      expect(fetchMock).not.toHaveBeenCalled();
      feed(1000, 0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('un tramo con poca voz no se tira: se suma a lo que sigue', async () => {
      await listening({ dictation: true, onTranscript: vi.fn() });
      feed(100, VOZ);
      feed(2000, 0);
      expect(fetchMock).not.toHaveBeenCalled();
      feed(1000, VOZ);
      feed(2000, 0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const audio = (fetchMock.mock.calls[0]![1].body as FormData).get('file') as Blob;
      // Están los dos tramos de voz y lo del medio: unos 5 s.
      expect((audio.size - 44) / 32000).toBeGreaterThanOrEqual(4.5);
    });

    it('el silencio antes de hablar no se le manda a Whisper: con eso inventa', async () => {
      await listening({ dictation: true, onTranscript: vi.fn() });
      feed(6000, 0);
      feed(1000, VOZ);
      feed(2000, 0);
      const audio = (fetchMock.mock.calls[0]![1].body as FormData).get('file') as Blob;
      expect((audio.size - 44) / 32000).toBeLessThan(4);
    });

    it('con el micrófono bajo el primer parcial arranca por tiempo: casi no cuenta como voz', async () => {
      await listening({ dictation: true, onPartial: vi.fn(), onTranscript: vi.fn() });
      // Voz que apenas supera el umbral, sin llegar al silencio que cierra.
      for (let round = 0; round < 5; round += 1) {
        feed(100, VOZ);
        feed(600, 0);
      }
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect((fetchMock.mock.calls[0]![1].body as FormData).get('audio_ctx')).not.toBeNull();
    });

    it('hablando de corrido no corta a los 10 s', async () => {
      await listening({ dictation: true, onTranscript: vi.fn() });
      // Con respiros: un nivel constante lo tomaría por ruido de la sala.
      const hablar = (ms: number) => {
        for (let elapsed = 0; elapsed < ms; elapsed += 500) {
          feed(400, VOZ);
          feed(100, 0);
        }
      };
      hablar(15000);
      expect(fetchMock).not.toHaveBeenCalled();
      hablar(11000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('sin dictado, la pausa y el descarte siguen como siempre', async () => {
      await listening({ onTranscript: vi.fn() });
      feed(1000, VOZ);
      feed(1000, 0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});
