// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  bootstrapLocalDaimonApiKey,
  daimonKeyHeaders,
  getBackendHost,
  getDaimonApiKey,
  setBackendHost,
  setDaimonApiKey,
} from './remote';

function stubStorage(entries: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(entries));
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  });
  return store;
}

describe('remote (Daimon API key)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('defaults to empty when nothing is stored', () => {
    stubStorage();
    expect(getDaimonApiKey()).toBe('');
    expect(daimonKeyHeaders()).toEqual({});
  });

  it('persists and trims a saved key', () => {
    stubStorage();
    setDaimonApiKey('  secret-123  ');
    expect(getDaimonApiKey()).toBe('secret-123');
  });

  it('attaches X-Daimon-Key once a key is set', () => {
    stubStorage();
    setDaimonApiKey('secret-123');
    expect(daimonKeyHeaders()).toEqual({ 'X-Daimon-Key': 'secret-123' });
  });

  it('bootstraps the key from the loopback-only Python endpoint', async () => {
    stubStorage();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ api_key: 'local-secret' }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(bootstrapLocalDaimonApiKey()).resolves.toBe(true);
    expect(getDaimonApiKey()).toBe('local-secret');
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8082/v1/local/bootstrap',
      expect.objectContaining({ cache: 'no-store', signal: expect.any(AbortSignal) }),
    );
  });

  it('la ventana recién abierta espera a que el host arranque, y un no del host no se reintenta', async () => {
    vi.useFakeTimers();
    try {
      stubStorage();
      vi.stubGlobal('__TAURI_INTERNALS__', {});
      vi.stubGlobal('__DAIMON_PORTS__', { python: 8282 });
      const fetchMock = vi
        .fn()
        .mockRejectedValueOnce(new Error('sin host'))
        .mockRejectedValueOnce(new Error('sin host'))
        .mockResolvedValue({ ok: true, json: async () => ({ api_key: 'local-secret' }) });
      vi.stubGlobal('fetch', fetchMock);
      const done = bootstrapLocalDaimonApiKey();
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(done).resolves.toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock.mock.calls[0]?.[0]).toBe('http://127.0.0.1:8282/v1/local/bootstrap');

      stubStorage();
      const refused = vi.fn(async () => ({ ok: false }));
      vi.stubGlobal('fetch', refused);
      await expect(bootstrapLocalDaimonApiKey()).resolves.toBe(false);
      expect(refused).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not call bootstrap when a key already exists', async () => {
    stubStorage();
    setDaimonApiKey('already-there');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(bootstrapLocalDaimonApiKey()).resolves.toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('defaults the backend host to empty (localhost behavior)', () => {
    stubStorage();
    expect(getBackendHost()).toBe('');
  });

  it('persists the backend host and strips a trailing slash', () => {
    stubStorage();
    setBackendHost('http://mypc.tailnet.ts.net/');
    expect(getBackendHost()).toBe('http://mypc.tailnet.ts.net');
  });

});
