// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

import { useProviderConnections } from './useProviderConnections';
import type { ProviderConnection } from '../app/providerConnectionsApi';

const warn = vi.fn();
vi.mock('../app/logger', () => ({ logger: { warn: (...args: unknown[]) => warn(...args) } }));

const connection: ProviderConnection = {
  id: 'conn-1',
  provider: 'openai',
  label: 'conn-1',
  base_url: 'https://example.invalid/v1',
  default_model: 'glm-5.2',
  protocol: 'openai_compatible',
  source: 'user',
  active: true,
  api_key_configured: true,
  status: 'available',
  model_count: 3,
  tags: {},
};

beforeEach(() => {
  warn.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useProviderConnections', () => {
  it('arranca vacío mientras no se sabe', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {}))); // nunca resuelve en este test

    const { result } = renderHook(() => useProviderConnections());

    expect(result.current).toEqual([]);
  });

  it('trae las conexiones del host', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ connections: [connection] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    const { result } = renderHook(() => useProviderConnections());

    await waitFor(() => expect(result.current).toEqual([connection]));
  });

  it('ante un fallo se queda en [] y loguea la causa, sin reintentar', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ detail: 'host no disponible' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useProviderConnections());

    await waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        'No se pudieron leer las conexiones de proveedor:',
        expect.any(Error),
      ),
    );
    expect(result.current).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
