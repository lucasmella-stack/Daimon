// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

async function load(backendHost: string) {
  vi.resetModules();
  vi.stubGlobal('__DAIMON_PORTS__', { host: 18180, tts: 17869, whisper: 18001, llm: 18000, mismemViewer: 18183 });
  localStorage.clear();
  const { setBackendHost } = await import('../app/remote');
  setBackendHost(backendHost);
  return import('./endpoints');
}

describe('las direcciones en la app instalada', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('usa los puertos que dijo la ventana', async () => {
    const urls = await load('');
    expect(urls.LOCAL_HOST_BASE_URL).toBe('http://127.0.0.1:18180');
    expect(urls.LOCAL_LLM_BASE_URL).toBe('http://127.0.0.1:18000/v1');
  });

  it('el chat entra por el motor, no por el modelo local', async () => {
    // Lo fija `scripts/paquete/compilar.sh`. 28/12/2026: el chat iba ahí, directo a llama-server. Con la nube o Claude
    // elegidos no contestaba nadie, y con un modelo local contestaba sin pasar por Daimon.
    vi.stubEnv('VITE_LLM_BASE_URL', 'http://127.0.0.1:18000/v1');
    await load('');
    expect((await import('../app/chat/payload')).CHAT_BASE_URL).toBe('http://127.0.0.1:18180/v1');
  });

  it('con otra PC elegida, va a esa', async () => {
    const urls = await load('http://otra-pc');
    expect(urls.LOCAL_HOST_BASE_URL).toBe('http://otra-pc:8180');
    expect(urls.LOCAL_TTS_BASE_URL).toBe('http://otra-pc:7869');
    expect(urls.MISMEM_VIEWER_URL).toBe('http://127.0.0.1:18183/viewer/');
  });
});
