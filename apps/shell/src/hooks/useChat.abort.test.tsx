// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useChat } from './useChat';

/**
 * Un turno que se corta (llegó otro mensaje, se tocó "detener") no es un turno
 * que volvió vacío. `send` resolvía '' en los dos casos y quien lo llamaba
 * mostraba "No me llegó una respuesta esa vez" por un turno que la propia
 * persona había cortado; además el turno cortado apagaba "pensando" con el
 * siguiente todavía en vuelo.
 */
function chatResponse(text: string): Response {
  const frames = [
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], daimon: { phase: 'complete', source: 'local' } })}\n\n`,
    'data: [DONE]\n\n',
  ];
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const frame of frames) controller.enqueue(encoder.encode(frame));
        controller.close();
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

/** Un host que no contesta hasta que se lo suelta, y que respeta el corte del pedido. */
function slowHost() {
  const pending: { resolve: (response: Response) => void }[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    (_input, init) =>
      new Promise<Response>((resolve, reject) => {
        pending.push({ resolve });
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('cortado'), { name: 'AbortError' })));
      }),
  );
  return { answer: (index: number, text: string) => pending[index]!.resolve(chatResponse(text)) };
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('useChat: un turno cortado', () => {
  it('cortado por el mensaje siguiente: avisa que lo cortaron y sigue "pensando" por el otro', async () => {
    const host = slowHost();
    const { result } = renderHook(() => useChat());
    const cut = vi.fn();

    let first!: Promise<string>;
    let second!: Promise<string>;
    act(() => {
      first = result.current.send('primero', { onAborted: cut });
    });
    act(() => {
      second = result.current.send('segundo');
    });

    await act(async () => {
      expect(await first).toBe('');
    });
    expect(cut).toHaveBeenCalledTimes(1);
    // El segundo sigue en vuelo: que el primero haya terminado no apaga nada.
    expect(result.current.isThinking).toBe(true);
    expect(result.current.phase).not.toBe('idle');

    await act(async () => {
      host.answer(1, 'respuesta al segundo');
      expect(await second).toBe('respuesta al segundo');
    });
    await waitFor(() => expect(result.current.isThinking).toBe(false));
  });

  it('cortado con "detener": avisa que lo cortaron y deja de pensar', async () => {
    slowHost();
    const { result } = renderHook(() => useChat());
    const cut = vi.fn();

    let turn!: Promise<string>;
    act(() => {
      turn = result.current.send('hola', { onAborted: cut });
    });
    await act(async () => {
      result.current.abort();
      expect(await turn).toBe('');
    });

    expect(cut).toHaveBeenCalledTimes(1);
    expect(result.current.isThinking).toBe(false);
  });

  it('un turno que termina bien no avisa ningún corte', async () => {
    const host = slowHost();
    const { result } = renderHook(() => useChat());
    const cut = vi.fn();

    await act(async () => {
      const turn = result.current.send('hola', { onAborted: cut });
      host.answer(0, 'buenas');
      expect(await turn).toBe('buenas');
    });

    expect(cut).not.toHaveBeenCalled();
  });
});
