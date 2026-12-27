// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WhisperSTT } from './WhisperSTT';

/**
 * El micrófono no puede oír a Daimon. Medido con el parlante y el micrófono sin eco: lo que
 * queda de su voz pasa el umbral de voz y Whisper lo convierte en frases inventadas
 * («¡Suscríbete!», «¡Para!»), que entraban al chat como si las hubiera dicho la persona.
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
type Step = 'voz' | 'nada';
const steps = (step: Step, times: number) => Array<Step>(times).fill(step);
/** Medio segundo hablado: la voz respira entre palabras, y de ese respiro sale el piso de ruido. */
const phrase = (halfSeconds: number) => Array.from({ length: halfSeconds }, () => [...steps('voz', 4), 'nada' as Step]).flat();

function say(pattern: Step[]) {
  for (const step of pattern) {
    now += 100;
    workletPorts[0]!.onmessage?.({ data: step === 'voz' ? loud() : quiet() });
  }
}

/** Cuánto audio (en ms) llevaba el WAV del pedido número `call` a Whisper. */
function sentMs(call = 0): number {
  const body = (fetchMock.mock.calls[call]![1] as { body: FormData }).body;
  const wav = body.get('file') as Blob;
  return ((wav.size - 44) / 2 / 16000) * 1000;
}

describe('WhisperSTT: sordo mientras suena la voz de Daimon', () => {
  it('lo que entra antes de `deafUntil` no se transcribe', async () => {
    const heard: string[] = [];
    let deafUntil = 0;
    const stt = new WhisperSTT(
      { onTranscript: (text) => heard.push(text), deafUntil: () => deafUntil },
      'http://127.0.0.1:8001',
    );
    await stt.start();
    now += 5_000;

    // Daimon habla (y su cola sigue sonando) hasta dentro de 2 s.
    deafUntil = now + 2_000;
    say([...phrase(3), ...steps('nada', 8)]);
    await stt.stop();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(heard).toEqual([]);
  });

  it('pasado ese momento vuelve a oír', async () => {
    const heard: string[] = [];
    let deafUntil = 0;
    const stt = new WhisperSTT(
      { onTranscript: (text) => heard.push(text), deafUntil: () => deafUntil },
      'http://127.0.0.1:8001',
    );
    await stt.start();
    now += 5_000;

    deafUntil = now + 1_000;
    say([...phrase(2), ...steps('nada', 5), ...steps('voz', 5), ...steps('nada', 10)]);
    await stt.stop();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(heard).toEqual(['Hola Daimon']);
  });

  it('la cola de Daimon no queda pegada al principio de lo que se diga después', async () => {
    let deafUntil = 0;
    const stt = new WhisperSTT({ onTranscript: vi.fn(), deafUntil: () => deafUntil }, 'http://127.0.0.1:8001');
    await stt.start();
    now += 5_000;

    deafUntil = now + 1_000;
    say([...phrase(2), ...steps('voz', 5), ...steps('nada', 10)]);
    await stt.stop();

    // Medio segundo de voz, el silencio que la cierra y a lo sumo el final de la cola (por si
    // arrancaste a hablar ahí): el segundo entero en que Daimon sonaba no va.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentMs()).toBeLessThan(2_000);
  });

  // 20/12: «buscá en internet» llegó como «Mocan internet». Lucas arrancó a hablar justo cuando
  // Daimon terminaba: lo dicho en la cola de sordera se tiraba entero y Whisper recibía «…cá en internet».
  it('si arrancás a hablar en la cola de Daimon, el comienzo de tu frase no se pierde', async () => {
    let deafUntil = 0;
    const stt = new WhisperSTT({ onTranscript: vi.fn(), deafUntil: () => deafUntil }, 'http://127.0.0.1:8001');
    await stt.start();
    now += 5_000;

    deafUntil = now + 1_000;
    // 0,7 s de cola en silencio, y hablás 0,8 s: los primeros 0,3 s todavía en la cola.
    say([...steps('nada', 7), ...steps('voz', 8), ...steps('nada', 10)]);
    await stt.stop();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Los 0,8 s de voz enteros y el silencio que la cierra.
    expect(sentMs()).toBeGreaterThanOrEqual(1_800);
  });
});

describe('WhisperSTT: el silencio de antes no se manda', () => {
  it('en la charla por voz, veinte segundos callado antes de hablar no llegan a Whisper', async () => {
    const stt = new WhisperSTT({ onTranscript: vi.fn() }, 'http://127.0.0.1:8001');
    await stt.start();
    now += 5_000;

    say([...steps('nada', 200), ...steps('voz', 6), ...steps('nada', 10)]);
    await stt.stop();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Medio segundo de antes, la frase y el silencio que la cierra.
    expect(sentMs()).toBeLessThan(2_200);
    expect(sentMs()).toBeGreaterThan(600);
  });
});

/** Un tramo de 100 ms con este nivel (RMS). */
const level = (rms: number) => Float32Array.from({ length: CHUNK }, (_, i) => (i % 2 ? rms : -rms));
function feed(rms: number, times: number) {
  for (let i = 0; i < times; i++) {
    now += 100;
    workletPorts[0]!.onmessage?.({ data: level(rms) });
  }
}

/**
 * Interrumpir a Daimon hablando (12/12). No andaba por dos razones: la sordera de mientras suena
 * cortaba antes de mirar si la persona arrancaba a hablar, y el nivel de eco se subía con el
 * mismo tramo que se medía, así que el umbral quedaba siempre en el doble de tu voz.
 */
describe('WhisperSTT: interrumpir a Daimon hablando', () => {
  async function talking() {
    const onSpeechStart = vi.fn();
    const heard: string[] = [];
    let deafUntil = 0;
    const stt = new WhisperSTT(
      { onTranscript: (text) => heard.push(text), onSpeechStart, deafUntil: () => deafUntil },
      'http://127.0.0.1:8001',
    );
    await stt.start();
    now += 5_000;
    // Daimon empieza a hablar: la guardia se arma y el micrófono queda sordo mientras suena.
    stt.setSpeakingGuard(true);
    deafUntil = Number.POSITIVE_INFINITY;
    return { stt, onSpeechStart, heard };
  }

  it('tu voz encima de la de Daimon lo corta', async () => {
    const { stt, onSpeechStart, heard } = await talking();
    feed(0.01, 10); // un segundo de eco residual
    feed(0.2, 4); // y hablás
    await stt.stop();

    expect(onSpeechStart).toHaveBeenCalledTimes(1);
    expect(heard).toEqual([]);
  });

  it('su propio eco, aunque pase el umbral de interrumpir, no lo corta', async () => {
    const { stt, onSpeechStart } = await talking();
    // Eco parejo bien por encima del umbral calibrado de interrumpir (0,027 con la sala en silencio).
    feed(0.06, 30);
    await stt.stop();

    expect(onSpeechStart).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('un golpe corto no lo corta: hace falta voz sostenida', async () => {
    const { stt, onSpeechStart } = await talking();
    feed(0.01, 10);
    feed(0.2, 1);
    feed(0.01, 5);
    await stt.stop();

    expect(onSpeechStart).not.toHaveBeenCalled();
  });

  it('lo que dijiste al cortarlo llega entero a Whisper, con el arranque incluido', async () => {
    const heard: string[] = [];
    let deafUntil = 0;
    const stt: WhisperSTT = new WhisperSTT(
      {
        onTranscript: (text) => heard.push(text),
        deafUntil: () => deafUntil,
        // Lo que hace useVoice al cortarlo: baja la guardia y ya no hay sordera.
        onSpeechStart: () => {
          stt.setSpeakingGuard(false);
          deafUntil = 0;
        },
      },
      'http://127.0.0.1:8001',
    );
    await stt.start();
    now += 5_000;
    stt.setSpeakingGuard(true);
    deafUntil = Number.POSITIVE_INFINITY;
    feed(0.01, 10);
    feed(0.2, 8); // «pará, mejor…»: 800 ms, de los que los primeros 300 deciden cortarlo
    feed(0, 10);
    await stt.stop();

    expect(heard).toEqual(['Hola Daimon']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Los 800 ms de voz más el silencio que cierra la frase (~900 ms). Sin el arranque llegaban
    // sólo los 500 de después del corte: 1300 ms en total.
    expect(sentMs()).toBeGreaterThanOrEqual(1_600);
  });

  it('sin la guardia armada (no se pidió interrumpir) la sordera manda', async () => {
    const onSpeechStart = vi.fn();
    let deafUntil = 0;
    const stt = new WhisperSTT({ onTranscript: vi.fn(), onSpeechStart, deafUntil: () => deafUntil }, 'http://127.0.0.1:8001');
    await stt.start();
    now += 5_000;
    deafUntil = Number.POSITIVE_INFINITY;
    feed(0.01, 10);
    feed(0.2, 5);
    await stt.stop();

    expect(onSpeechStart).not.toHaveBeenCalled();
  });
});
