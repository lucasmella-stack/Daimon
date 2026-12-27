import { afterEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ getSense: vi.fn() }));
vi.mock('../app/sensesApi', () => api);
vi.mock('../app/http', () => ({ hostHeaders: () => ({ 'X-Daimon-Key': 'k' }) }));

import { CLOUD_STT_URL, LOCAL_WHISPER_BASE_URL } from './endpoints.js';
import { loadSttRoute, setSttCloud, sttBaseUrl, sttHeaders, sttIsCloud } from './sttRoute';

afterEach(() => {
  setSttCloud(false);
  vi.clearAllMocks();
});

describe('sttRoute: a quién le manda el dictado su audio', () => {
  // El audio del micrófono no sale de la máquina hasta que la persona lo elige.
  it('nace en local: el whisper-server de la máquina, sin cabeceras', () => {
    expect(sttIsCloud()).toBe(false);
    expect(sttBaseUrl()).toBe(LOCAL_WHISPER_BASE_URL);
    expect(sttHeaders()).toBeUndefined();
  });

  it('con un motor de nube elegido va al host, con sus cabeceras', async () => {
    api.getSense.mockResolvedValue({ target: 'pc_groq', model: 'whisper-large-v3-turbo', available: true });
    await loadSttRoute();
    expect(api.getSense).toHaveBeenCalledWith('stt');
    expect(sttBaseUrl()).toBe(CLOUD_STT_URL);
    expect(sttHeaders()).toEqual({ 'X-Daimon-Key': 'k' });
  });

  it('si la conexión elegida ya no sirve, o el host no contesta, queda en local', async () => {
    setSttCloud(true);
    api.getSense.mockResolvedValue({ target: 'pc_borrada', model: 'whisper-1', available: false });
    await loadSttRoute();
    expect(sttBaseUrl()).toBe(LOCAL_WHISPER_BASE_URL);

    setSttCloud(true);
    api.getSense.mockRejectedValue(new Error('host caído'));
    await loadSttRoute();
    expect(sttIsCloud()).toBe(false);
  });
});
