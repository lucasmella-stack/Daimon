// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MIC_OPEN_TIMEOUT_MS } from './microphone';
import { WhisperSTT } from './WhisperSTT';

/**
 * El micrófono tiene que soltarse SIEMPRE. El 28/9 la app quedó con tres capturas vivas
 * a la vez: Whisper al 560 % de CPU transcribiendo clips de hasta 38 s y la voz 7 veces
 * más lenta que tiempo real. Dos caminos lo dejaban abierto: cortar mientras el permiso
 * del micrófono todavía no volvía, y un error después de abrirlo.
 */

interface FakeTrack {
  stop: ReturnType<typeof vi.fn>;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

let tracks: FakeTrack[];
let contexts: { close: ReturnType<typeof vi.fn> }[];
let addModule: ReturnType<typeof vi.fn>;

function fakeStream() {
  const track: FakeTrack = { stop: vi.fn() };
  tracks.push(track);
  return { getTracks: () => [track] } as unknown as MediaStream;
}

beforeEach(() => {
  tracks = [];
  contexts = [];
  addModule = vi.fn(async () => {});
  const node = () => ({ connect: vi.fn(), disconnect: vi.fn(), port: { onmessage: null } });
  class FakeAudioContext {
    state = 'running';
    destination = {};
    audioWorklet = { addModule };
    close = vi.fn(async () => {
      this.state = 'closed';
    });
    constructor() {
      contexts.push(this);
    }
    createMediaStreamSource = vi.fn(node);
    createAnalyser = vi.fn(() => ({ ...node(), fftSize: 0, frequencyBinCount: 8, getFloatTimeDomainData: vi.fn() }));
  }
  vi.stubGlobal('AudioContext', FakeAudioContext);
  class FakeWorkletNode {
    connect = vi.fn();
    disconnect = vi.fn();
    port: { onmessage: unknown } = { onmessage: null };
  }
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubMicrophone(getUserMedia: () => Promise<MediaStream>) {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { enumerateDevices: vi.fn(async () => []), getUserMedia: vi.fn(getUserMedia) },
  });
}

describe('WhisperSTT suelta el micrófono', () => {
  it('si se corta mientras el permiso del micrófono todavía no volvió', async () => {
    const mic = deferred<MediaStream>();
    stubMicrophone(() => mic.promise);
    const onStart = vi.fn();
    const stt = new WhisperSTT({ onStart }, 'http://127.0.0.1:8001');

    const starting = stt.start();
    stt.stop();
    mic.resolve(fakeStream());
    await starting;

    expect(tracks[0]!.stop).toHaveBeenCalled();
    expect(onStart).not.toHaveBeenCalled();
    // Ni siquiera llega a armar el audio: el micrófono se suelta apenas vuelve.
    expect(contexts).toHaveLength(0);
  });

  it('si se corta mientras carga el procesador de audio', async () => {
    stubMicrophone(async () => fakeStream());
    const worklet = deferred<void>();
    addModule.mockReturnValueOnce(worklet.promise);
    const onStart = vi.fn();
    const onError = vi.fn();
    const stt = new WhisperSTT({ onStart, onError }, 'http://127.0.0.1:8001');

    const starting = stt.start();
    await vi.waitFor(() => expect(addModule).toHaveBeenCalled());
    stt.stop();
    worklet.resolve();
    await starting;

    expect(onStart).not.toHaveBeenCalled();
    // Cortar no es un error: sin la guarda, crear el nodo sobre el contexto ya
    // cerrado tiraba y la voz decía "Hubo un error" por haber tocado el botón.
    expect(onError).not.toHaveBeenCalled();
    expect(tracks[0]!.stop).toHaveBeenCalled();
    expect(contexts[0]!.close).toHaveBeenCalled();
  });

  it('si arrancar falla después de abrir el micrófono', async () => {
    stubMicrophone(async () => fakeStream());
    addModule.mockRejectedValueOnce(new Error('worklet'));
    const onError = vi.fn();
    const stt = new WhisperSTT({ onError }, 'http://127.0.0.1:8001');

    await stt.start();

    expect(onError).toHaveBeenCalledWith('worklet');
    expect(tracks[0]!.stop).toHaveBeenCalled();
    expect(contexts[0]!.close).toHaveBeenCalled();
  });

  it('y se puede volver a arrancar después de cortar', async () => {
    stubMicrophone(async () => fakeStream());
    const onStart = vi.fn();
    const onError = vi.fn();
    const stt = new WhisperSTT({ onStart, onError }, 'http://127.0.0.1:8001');

    await stt.start();
    expect(onError).not.toHaveBeenCalled();
    stt.stop();
    await stt.start();

    expect(onStart).toHaveBeenCalledTimes(2);
    expect(tracks[0]!.stop).toHaveBeenCalled();
    expect(tracks[1]!.stop).not.toHaveBeenCalled();
  });

  it('un arranque viejo que falla tarde no tumba al nuevo ni reporta error', async () => {
    stubMicrophone(async () => fakeStream());
    const oldWorklet = deferred<void>();
    const newWorklet = deferred<void>();
    addModule.mockReturnValueOnce(oldWorklet.promise.then(() => Promise.reject(new Error('viejo'))));
    addModule.mockReturnValueOnce(newWorklet.promise);
    const onStart = vi.fn();
    const onError = vi.fn();
    const stt = new WhisperSTT({ onStart, onError }, 'http://127.0.0.1:8001');

    const first = stt.start();
    await vi.waitFor(() => expect(addModule).toHaveBeenCalledTimes(1));
    stt.stop();
    const second = stt.start();
    await vi.waitFor(() => expect(addModule).toHaveBeenCalledTimes(2));
    oldWorklet.resolve();
    await first;
    newWorklet.resolve();
    await second;

    expect(onError).not.toHaveBeenCalled();
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(tracks[1]!.stop).not.toHaveBeenCalled();
  });
});

describe('WhisperSTT no se queda esperando un micrófono que no contesta', () => {
  // El 15/10 WebKitGTK dejó colgado el pedido del micrófono (un permiso nuevo del portal):
  // la voz quedaba "abriendo el micrófono" para siempre y Alt+Z no escuchaba más.
  it('pasado el plazo lo dice, suelta el arranque y el micrófono que llegue tarde', async () => {
    vi.useFakeTimers();
    try {
      const mic = deferred<MediaStream>();
      stubMicrophone(() => mic.promise);
      const onStart = vi.fn();
      const onError = vi.fn();
      const stt = new WhisperSTT({ onStart, onError }, 'http://127.0.0.1:8001');

      const starting = stt.start();
      await vi.advanceTimersByTimeAsync(MIC_OPEN_TIMEOUT_MS - 1);
      expect(onError).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await starting;

      expect(onError).toHaveBeenCalledWith(expect.stringMatching(/micrófono no contestó/));
      expect(onStart).not.toHaveBeenCalled();

      // Si el sistema contesta tarde, ese micrófono no queda abierto.
      mic.resolve(fakeStream());
      await vi.advanceTimersByTimeAsync(0);
      expect(tracks[0]!.stop).toHaveBeenCalled();
      expect(contexts).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lo avisa aunque ya hayan soltado la tecla antes del plazo', async () => {
    vi.useFakeTimers();
    try {
      stubMicrophone(() => new Promise<MediaStream>(() => {}));
      const onError = vi.fn();
      const stt = new WhisperSTT({ onError }, 'http://127.0.0.1:8001');

      const starting = stt.start();
      stt.stop(); // soltó Alt+Z a los pocos segundos
      await vi.advanceTimersByTimeAsync(MIC_OPEN_TIMEOUT_MS);

      expect(await starting).toBe(false);
      expect(onError).toHaveBeenCalledWith(expect.stringMatching(/micrófono no contestó/));
    } finally {
      vi.useRealTimers();
    }
  });

  it('y después se puede volver a intentar', async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      stubMicrophone(() => (calls++ === 0 ? new Promise<MediaStream>(() => {}) : Promise.resolve(fakeStream())));
      const onStart = vi.fn();
      const stt = new WhisperSTT({ onStart, onError: vi.fn() }, 'http://127.0.0.1:8001');

      const first = stt.start();
      await vi.advanceTimersByTimeAsync(MIC_OPEN_TIMEOUT_MS);
      await first;
      await stt.start();

      expect(onStart).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
