// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WhisperSTT } from './WhisperSTT';

/**
 * Un golpe o un roce ya no llega a Whisper. Antes alcanzaba un instante sobre el
 * umbral para mandar el clip entero, y con ruido Whisper inventa frases que
 * terminaban en el chat como si fueran de Lucas (29/9).
 */

const CHUNK = 1600; // 100 ms a 16 kHz
let workletPorts: { onmessage: ((event: { data: unknown }) => void) | null }[];
let fetchMock: ReturnType<typeof vi.fn>;
let now: number;

beforeEach(() => {
  workletPorts = [];
  now = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const node = () => ({ connect: vi.fn(), disconnect: vi.fn(), port: { onmessage: null } });
  class FakeAudioContext {
    state = 'running';
    destination = {};
    audioWorklet = { addModule: vi.fn(async () => {}) };
    close = vi.fn(async () => {});
    createMediaStreamSource = vi.fn(node);
    createAnalyser = vi.fn(() => ({ ...node(), fftSize: 0, frequencyBinCount: 8, getFloatTimeDomainData: vi.fn() }));
  }
  class FakeWorkletNode {
    connect = vi.fn();
    disconnect = vi.fn();
    port: { onmessage: ((event: { data: unknown }) => void) | null } = { onmessage: null };
    constructor() {
      workletPorts.push(this.port);
    }
  }
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ text: 'Hola Daimon' }) }));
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const loud = () => Float32Array.from({ length: CHUNK }, (_, i) => (i % 2 ? 0.2 : -0.2));
const quiet = () => new Float32Array(CHUNK);

async function feed(pattern: ('voz' | 'nada')[]) {
  const stt = new WhisperSTT({ onTranscript: vi.fn() }, 'http://127.0.0.1:8001');
  await stt.start();
  now += 5_000; // pasado el calentamiento del micrófono, que arranca en mudo
  const port = workletPorts[0]!;
  for (const step of pattern) {
    now += 100;
    port.onmessage?.({ data: step === 'voz' ? loud() : quiet() });
  }
  await Promise.resolve();
  return stt;
}

describe('WhisperSTT: sólo manda voz de verdad', () => {
  it('un golpe de 100 ms seguido de silencio no se manda a transcribir', async () => {
    await feed(['voz', ...Array<'nada'>(10).fill('nada')]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('medio segundo de voz sí', async () => {
    await feed([...Array<'voz'>(5).fill('voz'), ...Array<'nada'>(10).fill('nada')]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

/**
 * Mantener para hablar (Alt+Z) manda el mensaje al soltar la tecla. Para eso tiene que saber
 * cuándo terminó de llegar lo que se dijo: no puede esperar con un temporizador, porque la
 * ventana que escucha está oculta y WebKitGTK se los congela.
 */
describe('WhisperSTT: cortar espera a lo que quedó en camino', () => {
  const speech = Array<'voz'>(6).fill('voz');

  async function listen() {
    const heard: string[] = [];
    const answers: (() => void)[] = [];
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          answers.push(() => resolve({ ok: true, json: async () => ({ text: `frase ${answers.length}` }) }));
        }),
    );
    const stt = new WhisperSTT({ onTranscript: (text) => heard.push(text) }, 'http://127.0.0.1:8001');
    await stt.start();
    now += 5_000;
    const say = (pattern: ('voz' | 'nada')[]) => {
      for (const step of pattern) {
        now += 100;
        workletPorts[0]!.onmessage?.({ data: step === 'voz' ? loud() : quiet() });
      }
    };
    return { stt, heard, answers, say };
  }

  const flush = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };

  it('stop() no se resuelve hasta que la última frase llegó transcripta', async () => {
    const { stt, heard, answers, say } = await listen();
    say(speech);
    let done = false;
    const stopping = stt.stop().then(() => {
      done = true;
    });
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(done).toBe(false);

    answers[0]!();
    await stopping;

    expect(heard).toHaveLength(1);
  });

  it('también espera a una frase que el silencio ya había mandado a transcribir', async () => {
    const { stt, heard, answers, say } = await listen();
    say([...speech, ...Array<'nada'>(15).fill('nada')]);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    let done = false;
    const stopping = stt.stop().then(() => {
      done = true;
    });
    await flush();
    expect(done).toBe(false);
    answers[0]!();
    await stopping;

    expect(heard).toHaveLength(1);
  });

  it('sin nada grabado, stop() se resuelve enseguida', async () => {
    const { stt, heard } = await listen();
    await stt.stop();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(heard).toEqual([]);
  });

  it('cada frase llega con su volumen, para separar a quien habla del fondo', async () => {
    const onTranscript = vi.fn();
    const stt = new WhisperSTT({ onTranscript }, 'http://127.0.0.1:8001');
    await stt.start();
    now += 5_000;
    const port = workletPorts[0]!;
    for (const step of ['voz', 'voz', 'voz', 'voz', 'voz', ...Array<'nada'>(10).fill('nada')] as const) {
      now += 100;
      port.onmessage?.({ data: step === 'voz' ? loud() : quiet() });
    }
    await vi.waitFor(() => expect(onTranscript).toHaveBeenCalled());

    const [, meta] = onTranscript.mock.calls[0]!;
    // La voz de mentira es una onda de amplitud 0,2: su nivel es 20·log10(0,2) ≈ −14 dB.
    expect(meta.levelDb).toBeCloseTo(20 * Math.log10(0.2), 0);
  });
});

