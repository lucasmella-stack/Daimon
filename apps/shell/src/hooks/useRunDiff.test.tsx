// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';

import { useRunDiff } from './useRunDiff';

function Probe({ runId, live }: { runId: string | null; live: boolean }) {
  const diff = useRunDiff(runId, { live });
  return (
    <div>
      <span data-testid="paths">{diff.files.map((f) => f.path).join(',')}</span>
      <span data-testid="checksum">{diff.checksum}</span>
      <span data-testid="error">{diff.error ?? ''}</span>
    </div>
  );
}

const PATCH = `diff --git a/src/add.py b/src/add.py
--- a/src/add.py
+++ b/src/add.py
@@ -1 +1 @@
-a - b
+a + b
`;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  cleanup();
});

describe('useRunDiff', () => {
  it('trae y parsea el diff de la ejecución', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ run_id: 'r1', status: 'M src/add.py', diff: PATCH, checksum: 'abc' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    render(<Probe runId="r1" live={false} />);

    await waitFor(() => expect(screen.getByTestId('paths').textContent).toBe('src/add.py'));
    expect(screen.getByTestId('checksum').textContent).toBe('abc');
  });

  // Un error del host NO se traga: sin esto, la ventana quedaba vacía y el
  // usuario no tenía forma de saber que el worktree ya no existía.
  it('muestra el detalle cuando el host rechaza el pedido', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ detail: 'run is not backed by a coding worktree' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    render(<Probe runId="r1" live={false} />);

    await waitFor(() =>
      expect(screen.getByTestId('error').textContent).toContain('coding worktree'),
    );
  });

  it('sin ejecución activa no pide nada', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<Probe runId={null} live />);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('con live vuelve a pedir; sin live pide una sola vez', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ run_id: 'r1', status: '', diff: PATCH, checksum: 'abc' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { rerender } = render(<Probe runId="r1" live />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(2000);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    fetchMock.mockClear();
    rerender(<Probe runId="r1" live={false} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(4000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // Sin esto, cada poll (cada 2s) reconstruía `files` desde cero aunque el
  // diff no hubiera cambiado, y DiffPane recreaba miles de nodos DOM cada vez
  // mientras la persona intentaba escribir en el editor al lado.
  it('con el mismo checksum en dos polls seguidos conserva el mismo objeto de estado', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ run_id: 'r1', status: '', diff: PATCH, checksum: 'same' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useRunDiff('r1', { live: true }));
    await waitFor(() => expect(result.current.checksum).toBe('same'));
    const firstState = result.current;

    await vi.advanceTimersByTimeAsync(2000);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    expect(result.current).toBe(firstState);
  });

  // El propósito del panel es "lo que ves es lo que se integra": al cambiar
  // de run no puede seguir mostrando los archivos del run anterior, ni
  // mientras carga el nuevo ni si el primer pedido del nuevo run falla.
  it('al cambiar de runId no arrastra los archivos del run anterior', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/r1/')) {
        return new Response(
          JSON.stringify({ run_id: 'r1', status: '', diff: PATCH, checksum: 'r1sum' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ detail: 'run is not backed by a coding worktree' }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const { result, rerender } = renderHook(
      ({ runId }: { runId: string }) => useRunDiff(runId, { live: false }),
      { initialProps: { runId: 'r1' } },
    );
    await waitFor(() => expect(result.current.files.map((f) => f.path)).toEqual(['src/add.py']));

    rerender({ runId: 'r2' });
    await waitFor(() => expect(result.current.error).toContain('coding worktree'));

    expect(result.current.files).toEqual([]);
  });

  // Hallazgo de la review final: cuando la ejecución termina, `EditorPanel`
  // recalcula `runLive` a false y el efecto vuelve a correr para el MISMO
  // runId (para dejar de repreguntar cada 2s). Eso no es un cambio de
  // ejecución y no debe vaciar `files` — ni un instante. La aserción es
  // inmediatamente después del re-render, antes de que la nueva petición
  // resuelva: el parpadeo es transitorio y sólo se detecta ahí.
  it('al terminar la ejecución (live true -> false) no vacía los archivos ya cargados', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ run_id: 'r1', status: '', diff: PATCH, checksum: 'r1sum' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { result, rerender } = renderHook(
      ({ live }: { live: boolean }) => useRunDiff('r1', { live }),
      { initialProps: { live: true } },
    );
    await waitFor(() => expect(result.current.files.map((f) => f.path)).toEqual(['src/add.py']));

    rerender({ live: false });
    // Sin `await` ni `waitFor`: lo que importa es el estado ya asentado por
    // la parte síncrona del efecto, antes de que el segundo `fetch` resuelva.
    expect(result.current.files.map((f) => f.path)).toEqual(['src/add.py']);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  // fetchJson (app/http.ts) sólo saca `detail` de un body JSON; un 500 sin
  // JSON caía al mensaje genérico en inglés "Request failed: HTTP 500" en un
  // panel que está todo en español.
  it('un error sin body JSON se traduce a un mensaje en español', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Internal Server Error', { status: 500 })),
    );

    render(<Probe runId="r1" live={false} />);

    await waitFor(() =>
      expect(screen.getByTestId('error').textContent).toBe('No se pudo leer el diff del worktree.'),
    );
  });
});

describe('useRunDiff · diff guardado cuando la corrida ya cerró', () => {
  const answers = (diffStatus: number, artifact?: string) =>
    vi.fn(async (url: string) => {
      if (url.includes('/diff')) {
        return new Response(JSON.stringify({ detail: 'El workspace no existe' }), {
          status: diffStatus,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ content: artifact, artifact: { metadata: {} } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

  it('con la corrida cerrada y /diff en 409, muestra el diff guardado', async () => {
    const fetchMock = answers(409, PATCH);
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useRunDiff('r1', { live: false, fallbackArtifactId: 'art_diff' }));

    await waitFor(() => expect(result.current.files).toHaveLength(1));
    expect(result.current.archived).toBe(true);
    expect(result.current.error).toBeNull();
  });

  it('con la corrida viva no cae al artefacto', async () => {
    const fetchMock = answers(409, PATCH);
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useRunDiff('r1', { live: true, fallbackArtifactId: 'art_diff' }));

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/artifacts/'))).toBe(false);
  });

  it('sin artefacto de respaldo queda el error', async () => {
    vi.stubGlobal('fetch', answers(409));

    const { result } = renderHook(() => useRunDiff('r1', { live: false, fallbackArtifactId: null }));

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.archived).toBe(false);
  });
});
