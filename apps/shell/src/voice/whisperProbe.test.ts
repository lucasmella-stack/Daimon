import { afterEach, describe, expect, it, vi } from 'vitest';

import { probeWhisperServer } from './whisperProbe';

/** Como responde el proxy de Vite con :8001 caído: SPA en GET, preflight en OPTIONS, 500 en POST. */
function proxyWithWhisperDown() {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'OPTIONS') return new Response(null, { status: 204 });
    if (init?.method === 'POST') return new Response('proxy error', { status: 500 });
    return new Response('<html></html>', { status: 200 });
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('probeWhisperServer', () => {
  it('por el proxy con Whisper caído es false aunque GET / y OPTIONS respondan', async () => {
    vi.stubGlobal('fetch', proxyWithWhisperDown());
    expect(await probeWhisperServer('http://127.0.0.1:5173')).toBe(false);
  });

  it('un whisper-server vivo que rechaza el POST vacío (400) cuenta como disponible', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"no file"}', { status: 400 })));
    expect(await probeWhisperServer('http://127.0.0.1:5173')).toBe(true);
  });

  it('sin nadie escuchando (conexión rechazada) es false', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    expect(await probeWhisperServer('http://127.0.0.1:8001')).toBe(false);
  });
});
