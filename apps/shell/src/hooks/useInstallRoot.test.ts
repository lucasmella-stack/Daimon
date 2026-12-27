// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

import { useInstallRoot } from './useInstallRoot';

const STORAGE_KEY = 'daimon.install-root';

const warn = vi.fn();
vi.mock('../app/logger', () => ({ logger: { warn: (...args: unknown[]) => warn(...args) } }));

beforeEach(() => {
  localStorage.clear();
  warn.mockClear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useInstallRoot', () => {
  it('arranca sembrado desde localStorage, antes de que el primer fetch resuelva', () => {
    localStorage.setItem(STORAGE_KEY, '/home/ana/daimon');
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {}))); // nunca resuelve en este test

    const { result } = renderHook(() => useInstallRoot());

    expect(result.current).toBe('/home/ana/daimon');
  });

  it('trae la raíz del host y la persiste para el próximo arranque en frío', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ install_root: '/home/ana/daimon', name: 'daimon' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    const { result } = renderHook(() => useInstallRoot());

    await waitFor(() => expect(result.current).toBe('/home/ana/daimon'));
    expect(localStorage.getItem(STORAGE_KEY)).toBe('/home/ana/daimon');
  });

  // El shell monta apenas se abre la ventana; el host puede no estar
  // respondiendo todavía. Un solo fetch fallido no puede dejar `installRoot`
  // en '' para siempre — tiene que reintentar, y una vez que pega, cortar.
  it('ante un fallo se queda en \'\', loguea la causa, y tras un éxito posterior deja de pedir', async () => {
    let shouldFail = true;
    const fetchMock = vi.fn(async () => {
      if (shouldFail) {
        return new Response(JSON.stringify({ detail: 'host no disponible' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ install_root: '/home/ana/daimon', name: 'daimon' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useInstallRoot());

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(result.current).toBe('');
    expect(warn).toHaveBeenCalledWith(
      'No se pudo leer la raíz de la instalación del host:',
      expect.any(Error),
    );

    shouldFail = false;
    await vi.advanceTimersByTimeAsync(2000);
    await waitFor(() => expect(result.current).toBe('/home/ana/daimon'));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Ya hubo éxito: el intervalo se cortó, no debe pedir de nuevo.
    await vi.advanceTimersByTimeAsync(6000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
