// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ttsHeaders } from './LocalVoiceProvider';
import { CLOUD_TTS_URL } from './endpoints';
import { uploadVoicePackToLocalServer } from './voicePackStorage';

// El servidor de voz local pide la clave cuando lo abren a la red (5/11/2026). Se le manda
// sólo la clave compartida, nunca la sesión de la cuenta.
const KEY = 'clave-de-prueba';

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('la clave para el servidor de voz local', () => {
  it('va en el pedido de voz, sin la sesión de la cuenta', () => {
    localStorage.setItem('daimon_api_key', JSON.stringify(KEY));
    const headers = ttsHeaders('http://pc.tailnet.ts.net:7869');
    expect(headers['X-Daimon-Key']).toBe(KEY);
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers.Authorization).toBeUndefined();
  });

  it('sin clave guardada no se inventa un header', () => {
    expect(ttsHeaders('http://localhost:7869')['X-Daimon-Key']).toBeUndefined();
  });

  it('la voz de nube sigue yendo con las cabeceras del host', () => {
    localStorage.setItem('daimon_api_key', JSON.stringify(KEY));
    expect(ttsHeaders(CLOUD_TTS_URL)['X-Daimon-Key']).toBe(KEY);
  });

  it('importar una voz también la lleva', async () => {
    localStorage.setItem('daimon_api_key', JSON.stringify(KEY));
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const ok = await uploadVoicePackToLocalServer(
      { id: 'mia', label: 'Mía', providerId: 'local', voiceRef: 'mia', params: { endpoint: 'http://localhost:7869' } },
      new Blob(['RIFF'], { type: 'audio/wav' }),
    );
    expect(ok).toBe(true);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)['X-Daimon-Key']).toBe(KEY);
  });
});
