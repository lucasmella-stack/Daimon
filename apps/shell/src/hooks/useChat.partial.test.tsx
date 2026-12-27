// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useChat } from './useChat';

/** Un host que va mandando la respuesta de a pedazos y nunca la termina solo. */
function streamingHost() {
  const encoder = new TextEncoder();
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const body = new ReadableStream<Uint8Array>({ start: (controller) => void (stream = controller) });
    init?.signal?.addEventListener('abort', () => stream.error(Object.assign(new Error('cortado'), { name: 'AbortError' })));
    return new Response(body, { status: 200 });
  });
  const frame = (payload: unknown) => stream.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
  return {
    // Lo que manda el host antes de la primera palabra (chat_turn.py).
    thinking: (usedPrivate: boolean) => {
      frame({ daimon: { phase: 'routing', source: 'pending' } });
      frame({ daimon: { phase: 'local_thinking', source: 'pending', used_private: usedPrivate } });
      frame({ daimon: { phase: 'cloud_thinking', source: 'pending' } });
    },
    routing: () => frame({ daimon: { phase: 'routing', source: 'pending' } }),
    write: (content: string) => frame({ choices: [{ index: 0, delta: { content } }] }),
    drop: () => stream.error(new TypeError('network error')),
  };
}

async function halfAnswered(host: ReturnType<typeof streamingHost>, usedPrivate: boolean | null = false) {
  const { result } = renderHook(() => useChat());
  let turn!: Promise<string>;
  await act(async () => {
    turn = result.current.send('contame un cuento');
    turn.catch(() => undefined);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
  });
  await act(async () => {
    if (usedPrivate === null) host.routing();
    else host.thinking(usedPrivate);
    host.write('Había una vez');
    host.write(' un robot');
  });
  await waitFor(() => expect(result.current.streamingReply).toContain('Había'));
  return { result, turn };
}

const conversation = (result: { current: ReturnType<typeof useChat> }) =>
  result.current.history.map((m) => `${m.role}: ${String(m.content)}`);

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('useChat: una respuesta que quedó por la mitad', () => {
  it('al detenerla queda en la conversación, y no como un texto suelto que se pierde al recargar', async () => {
    const { result, turn } = await halfAnswered(streamingHost());

    await act(async () => {
      result.current.abort();
      await turn;
    });

    expect(conversation(result)).toEqual(['user: contame un cuento', 'assistant: Había una vez un robot']);
    expect(result.current.streamingReply).toBe('');
    expect(result.current.history[1]!.private).toBeUndefined();
  });

  it('si llevaba datos privados, lo que quedó sigue marcado como privado', async () => {
    const { result, turn } = await halfAnswered(streamingHost(), true);
    await act(async () => {
      result.current.abort();
      await turn;
    });
    expect(result.current.history[1]!.private).toBe(true);
  });

  it('si el host no llegó a decir si era privada, se guarda como privada', async () => {
    const { result, turn } = await halfAnswered(streamingHost(), null);
    await act(async () => {
      result.current.abort();
      await turn;
    });
    expect(result.current.history[1]!.private).toBe(true);
  });

  it('si se corta la conexión también queda lo que había llegado', async () => {
    const host = streamingHost();
    const { result, turn } = await halfAnswered(host);
    await act(async () => {
      host.drop();
      await turn.catch(() => undefined);
    });
    expect(conversation(result)).toEqual(['user: contame un cuento', 'assistant: Había una vez un robot']);
    expect(result.current.streamingReply).toBe('');
    expect(result.current.phase).toBe('error');
  });

  it('al pasar a otra charla no se cuela en ella', async () => {
    const { result, turn } = await halfAnswered(streamingHost());
    await act(async () => {
      result.current.loadHistory([{ role: 'user', content: 'otra charla' }]);
      await turn;
    });
    expect(conversation(result)).toEqual(['user: otra charla']);
  });

  it('detener antes de la primera palabra no agrega una respuesta vacía', async () => {
    streamingHost();
    const { result } = renderHook(() => useChat());
    await act(async () => {
      const turn = result.current.send('hola');
      await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
      result.current.abort();
      await turn;
    });
    expect(conversation(result)).toEqual(['user: hola']);
  });
});
