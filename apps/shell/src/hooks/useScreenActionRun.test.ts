// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const runs = vi.hoisted(() => ({
  subscribeComputerRun: vi.fn(),
  confirmComputerRun: vi.fn(async () => undefined),
  stopComputerRun: vi.fn(async () => undefined),
}));
vi.mock('../app/computerRuns', () => runs);
const bus = vi.hoisted(() => ({ handler: null as null | ((event: { payload: { runId: string } }) => void) }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (_name: string, handler: (event: { payload: { runId: string } }) => void) => {
    bus.handler = handler;
    return () => {};
  }),
}));

import { FINAL_LINE_MS, finalLineMs, useScreenActionRun } from './useScreenActionRun';

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

/** La corrida manda estos eventos cuando la pantallita se suscribe. */
function feed(...events: object[]) {
  runs.subscribeComputerRun.mockImplementation(async (_id: string, onEvent: (event: object) => void) => {
    for (const event of events) onEvent(event);
  });
}

async function startRun(result: { current: ReturnType<typeof useScreenActionRun> }) {
  await waitFor(() => expect(bus.handler).not.toBeNull());
  act(() => bus.handler!({ payload: { runId: 'comp_1' } }));
  await waitFor(() => expect(runs.subscribeComputerRun).toHaveBeenCalled());
  return result;
}

describe('la pantallita cuenta la corrida en su globo', () => {
  it('muestra lo último que dijo y, al terminar, deja de estar en curso', async () => {
    feed({ kind: 'plan', text: 'Cierro la pestaña' }, { kind: 'step', text: 'Aprieto Ctrl+W.' }, { kind: 'done', text: 'Listo.' });
    const { result } = renderHook(() => useScreenActionRun());

    await startRun(result);

    await waitFor(() => expect(result.current.line).toBe('Listo.'));
    expect(result.current.active).toBe(false);
  });

  it('una confirmación muestra Sí/No y cada uno va a la corrida', async () => {
    feed({ kind: 'confirm', text: 'Toco «Pagar».' });
    const { result } = renderHook(() => useScreenActionRun());

    await startRun(result);
    await waitFor(() => expect(result.current.confirming).toBe(true));

    await act(async () => result.current.answer(true));

    expect(runs.confirmComputerRun).toHaveBeenCalledWith('comp_1', true);
    expect(result.current.confirming).toBe(false);
  });

  it('la cruz durante la corrida la corta', async () => {
    feed({ kind: 'step', text: 'Toco «Guardar».' });
    const { result } = renderHook(() => useScreenActionRun());

    await startRun(result);
    await waitFor(() => expect(result.current.active).toBe(true));

    await act(async () => result.current.stop());

    expect(runs.stopComputerRun).toHaveBeenCalledWith('comp_1');
  });

  // §3.6: el indicador de nube, con el nombre, y sin pisar lo que el globo está contando.
  it('avisa a qué modelo de nube fue la imagen sin pisar lo que cuenta', async () => {
    feed(
      { kind: 'step', text: 'Toco «Guardar».' },
      { kind: 'cloud', text: 'Miro la pantalla con deepseek-flash (nube).', model: 'deepseek-flash' },
    );
    const { result } = renderHook(() => useScreenActionRun());

    await startRun(result);

    await waitFor(() => expect(result.current.cloud).toBe('deepseek-flash'));
    expect(result.current.line).toBe('Toco «Guardar».');
  });

  it('un error queda a la vista con su motivo', async () => {
    feed({ kind: 'error', text: 'no se aceptó el permiso del sistema' });
    const { result } = renderHook(() => useScreenActionRun());

    await startRun(result);

    await waitFor(() => expect(result.current.line).toBe('no se aceptó el permiso del sistema'));
    expect(result.current.active).toBe(false);
  });

  // Revisión final: sin el hilo, la cruz ya no la cortaba y la corrida seguía sola en el host.
  it('si pierde el hilo de la corrida, la corta en el host', async () => {
    runs.subscribeComputerRun.mockRejectedValue(new Error('se cortó la conexión'));
    const { result } = renderHook(() => useScreenActionRun());

    await startRun(result);

    await waitFor(() => expect(runs.stopComputerRun).toHaveBeenCalledWith('comp_1'));
    expect(result.current.line).toBe('Perdí el hilo de lo que estaba haciendo: lo paré.');
  });

  // 18/12: a los 8 s fijos se borraba una respuesta de tres páginas antes de terminar de mostrarla.
  it('una respuesta final larga se queda lo que tarda en leerse', () => {
    const short = 'Listo.';
    const long = 'Miré la ventana que está al frente. '.repeat(12);
    expect(finalLineMs(short)).toBe(FINAL_LINE_MS);
    expect(finalLineMs(long)).toBeGreaterThan(FINAL_LINE_MS + 10_000);
  });

  // Si no se fuera, la pantallita quedaría ancha con «Listo.» para siempre.
  it('lo último que dijo al terminar se va solo', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    feed({ kind: 'done', text: 'Listo.' });
    const { result } = renderHook(() => useScreenActionRun());

    // `waitFor` espera con setTimeout, que acá está falso: se vacían las promesas a mano.
    const flush = () => act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    await flush();
    act(() => bus.handler!({ payload: { runId: 'comp_1' } }));
    await flush();
    expect(result.current.line).toBe('Listo.');

    act(() => vi.advanceTimersByTime(FINAL_LINE_MS - 1));
    expect(result.current.line).toBe('Listo.');
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.line).toBeNull();
  });
});
