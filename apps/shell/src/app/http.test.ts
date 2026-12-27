import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchJson } from './http';
import { AUTH_STORAGE_KEY } from './auth';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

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

describe('fetchJson', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns the parsed JSON body on success', async () => {
    stubStorage();
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ status: 'ok' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchJson<{ status: string }>('/health')).resolves.toEqual({ status: 'ok' });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('merges the stored auth session as a Bearer header', async () => {
    stubStorage({
      [AUTH_STORAGE_KEY]: JSON.stringify({
        token: 'tok-123',
        issuedAt: Date.now(),
        mode: 'local',
        user: { id: 'u', email: 'lucas@example.com' },
      }),
    });
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal('fetch', fetchMock);

    await fetchJson<unknown>('/v1/policy');

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer tok-123');
  });

  it('throws the FastAPI detail from a JSON error body', async () => {
    stubStorage();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ detail: 'Archivo no encontrado' }, 404)),
    );

    await expect(fetchJson<unknown>('/v1/editor/read', { fallbackError: 'Error al leer archivo' }))
      .rejects.toThrow('Archivo no encontrado');
  });

  it('falls back to fallbackError when the error body has no detail', async () => {
    stubStorage();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('boom', { status: 500 })),
    );

    await expect(fetchJson<unknown>('/v1/editor/write', { fallbackError: 'Error al guardar archivo' }))
      .rejects.toThrow('Error al guardar archivo');
  });

  it('falls back to a generic HTTP-status message without fallbackError', async () => {
    stubStorage();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({}, 503)));

    await expect(fetchJson<unknown>('/v1/cloud')).rejects.toThrow('Request failed: HTTP 503');
  });
});
