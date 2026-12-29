// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

import { SYSTEM_HEALTH_POLL_MS, SYSTEM_HEALTH_URL, useSystemHealth, type SystemHealth } from './useSystemHealth';

const SAMPLE: SystemHealth = {
  platform: 'linux',
  supported: true,
  reason: null,
  cpu_percent: 25,
  memory_used_bytes: 18_432_028_672,
  memory_total_bytes: 32_972_709_888,
  gpu_name: 'NVIDIA GeForce GTX 1650',
  gpu_memory_used_mb: 3395,
  gpu_memory_total_mb: 4096,
  gpu_temperature_c: 47,
  gpu_reason: null,
};

let visibility: DocumentVisibilityState = 'visible';
let fetchMock: ReturnType<typeof vi.fn>;
let intervals: Array<{ id: number; fn: () => void; ms: number | undefined; cleared: boolean }>;

function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  document.dispatchEvent(new Event('visibilitychange'));
}

function live() {
  return intervals.filter((interval) => !interval.cleared);
}

/** Dispara el intervalo del hook, que tiene que ser uno solo. */
function fireInterval() {
  const [interval] = live();
  if (!interval) throw new Error('el hook no tiene un intervalo vivo');
  interval.fn();
}

beforeEach(() => {
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  fetchMock = vi.fn(async () => new Response(JSON.stringify(SAMPLE), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  // El intervalo se captura para dispararlo a mano: sin relojes falsos, que no
  // se llevan bien con los efectos de React 19 y las promesas de fetch.
  // Sólo el del hook (5 s): los demás (los de `waitFor`) siguen siendo reales.
  intervals = [];
  let next = 1_000_000;
  const realSet = window.setInterval.bind(window);
  const realClear = window.clearInterval.bind(window);
  vi.spyOn(window, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => {
    if (ms !== SYSTEM_HEALTH_POLL_MS) return realSet(fn, ms);
    const id = next++;
    intervals.push({ id, fn, ms, cleared: false });
    return id;
  }) as typeof window.setInterval);
  vi.spyOn(window, 'clearInterval').mockImplementation((id?: number) => {
    const captured = intervals.find((interval) => interval.id === id);
    if (captured) captured.cleared = true;
    else realClear(id);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useSystemHealth', () => {
  it('pide la salud al montar y después cada 5 s', async () => {
    const { result } = renderHook(() => useSystemHealth());

    await waitFor(() => expect(result.current.data?.cpu_percent).toBe(25));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(SYSTEM_HEALTH_URL);
    expect(live()).toHaveLength(1);
    expect(live()[0]?.ms).toBe(SYSTEM_HEALTH_POLL_MS);
    expect(SYSTEM_HEALTH_POLL_MS).toBe(5000);

    act(() => fireInterval());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it('con el host lento espera la consulta que ya salió: cortarla en cada vuelta no mostraba nada nunca', async () => {
    let answer = (_: Response) => {};
    fetchMock.mockImplementationOnce((_url: string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        answer = resolve;
        init?.signal?.addEventListener('abort', () => reject(new DOMException('cortada', 'AbortError')));
      }));
    const { result } = renderHook(() => useSystemHealth());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    act(() => fireInterval());
    act(() => fireInterval());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => answer(new Response(JSON.stringify(SAMPLE), { status: 200 })));
    await waitFor(() => expect(result.current.data?.cpu_percent).toBe(25));

    // Ya contestó: la vuelta siguiente vuelve a pedir.
    act(() => fireInterval());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it('con la ventana oculta deja de consultar y al volver pide enseguida', async () => {
    renderHook(() => useSystemHealth());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    act(() => setVisibility('hidden'));
    expect(live()).toHaveLength(0);

    act(() => setVisibility('visible'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(live()).toHaveLength(1);
  });

  it('no arranca si la ventana ya está oculta', async () => {
    visibility = 'hidden';
    renderHook(() => useSystemHealth());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(live()).toHaveLength(0);

    // La evidencia de que el efecto corrió: al mostrarse, consulta.
    act(() => setVisibility('visible'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  });

  it('al desmontar aborta la consulta en vuelo y apaga el intervalo', async () => {
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    });
    const { unmount } = renderHook(() => useSystemHealth());
    await waitFor(() => expect(signal).toBeDefined());

    unmount();
    expect(signal?.aborted).toBe(true);
    expect(live()).toHaveLength(0);
  });

  it('un error del host queda en `error` y se limpia con la próxima respuesta', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ detail: 'host caído' }), { status: 503 }));
    const { result } = renderHook(() => useSystemHealth());
    await waitFor(() => expect(result.current.error).toBe('host caído'));
    expect(result.current.data).toBeNull();

    act(() => fireInterval());
    await waitFor(() => expect(result.current.data?.gpu_name).toBe('NVIDIA GeForce GTX 1650'));
    expect(result.current.error).toBeNull();
  });
});
