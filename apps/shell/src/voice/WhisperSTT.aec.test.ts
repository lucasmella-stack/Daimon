// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WhisperSTT } from './WhisperSTT';

/**
 * La primera vez que se abre el micrófono todavía no hay permiso y `enumerateDevices` no trae
 * nombres: no se ve la fuente sin eco y se abre el micrófono común. Con ese hay que turnarse, y
 * para volver a escuchar se lo pedía de nuevo, ya con la fuente sin eco. Con Daimon afuera la
 * ventana está oculta y WebKitGTK deja colgado ese pedido para siempre: después de la primera
 * respuesta quedaba sordo.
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

const AEC = { kind: 'audioinput', deviceId: 'aec', label: 'Daimon (sin eco)' } as MediaDeviceInfo;
const COMMON = { kind: 'audioinput', deviceId: 'mic', label: 'Audio Interno' } as MediaDeviceInfo;

function devices(permitted: () => boolean) {
  const media = navigator.mediaDevices as unknown as {
    enumerateDevices: ReturnType<typeof vi.fn>;
    getUserMedia: ReturnType<typeof vi.fn>;
  };
  media.enumerateDevices.mockImplementation(async () =>
    permitted() ? [COMMON, AEC] : [{ ...COMMON, label: '', deviceId: '' }, { ...AEC, label: '', deviceId: '' }],
  );
  return media;
}

describe('WhisperSTT: la fuente sin eco desde la primera vez', () => {
  it('sin permiso todavía, apenas lo da pasa a la fuente sin eco y suelta el micrófono común', async () => {
    let permitted = false;
    const media = devices(() => permitted);
    const commonStop = vi.fn();
    media.getUserMedia.mockImplementation(async (c: MediaStreamConstraints) => {
      permitted = true;
      const audio = c.audio as MediaTrackConstraints;
      const exact = (audio.deviceId as { exact?: string } | undefined)?.exact;
      return { getTracks: () => [{ stop: exact === 'aec' ? vi.fn() : commonStop }] };
    });
    const stt = new WhisperSTT({}, 'http://w');
    expect(await stt.start()).toBe(true);

    expect(stt.echoCancelled).toBe(true);
    const asked = media.getUserMedia.mock.calls.map(([c]) => ((c.audio as MediaTrackConstraints).deviceId as { exact?: string } | undefined)?.exact ?? 'común');
    expect(asked).toEqual(['común', 'aec']);
    expect(commonStop).toHaveBeenCalled();
  });

  it('si la fuente sin eco no abre, sigue con el micrófono común', async () => {
    let permitted = false;
    const media = devices(() => permitted);
    media.getUserMedia.mockImplementation(async (c: MediaStreamConstraints) => {
      permitted = true;
      const exact = ((c.audio as MediaTrackConstraints).deviceId as { exact?: string } | undefined)?.exact;
      if (exact === 'aec') throw new Error('ocupado');
      return { getTracks: () => [{ stop: vi.fn() }] };
    });
    const stt = new WhisperSTT({}, 'http://w');
    expect(await stt.start()).toBe(true);
    expect(stt.echoCancelled).toBe(false);
  });

  it('con permiso de antes va directo a la fuente sin eco, un solo pedido', async () => {
    const media = devices(() => true);
    const stt = new WhisperSTT({}, 'http://w');
    expect(await stt.start()).toBe(true);
    expect(stt.echoCancelled).toBe(true);
    expect(media.getUserMedia).toHaveBeenCalledTimes(1);
  });
});
