// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useChat } from './useChat';
import type { ChatMessage } from './useChat';

/**
 * Editar un mensaje tiene que REEMPLAZARLO: se descarta todo lo que vino
 * después y el turno se rehace desde ahí. La pantalla lo hace en dos pasos
 * —recortar la historia y volver a enviar— en el mismo tick, así que si
 * `send` arma el pedido con la copia de la historia que tenía al crearse,
 * manda la conversación entera con el mensaje editado pegado al final: en el
 * chat aparecen los dos mensajes y las dos respuestas.
 */
/** El host contesta por SSE: un frame con el texto y el `complete` final. */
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

function messagesEnviados(fetchSpy: ReturnType<typeof vi.spyOn>): string[] {
  const [, init] = fetchSpy.mock.calls[fetchSpy.mock.calls.length - 1] as [unknown, RequestInit];
  return (JSON.parse(String(init.body)) as { messages: { role: string; content: string }[] })
    .messages.filter((m) => m.role !== 'system')
    .map((m) => `${m.role}: ${m.content}`);
}

const PREVIO: ChatMessage[] = [
  { role: 'user', content: 'Decime el nombre de un color' },
  { role: 'assistant', content: 'Azul eléctrico.' },
];

beforeEach(() => {
  localStorage.clear();
});

describe('useChat: editar un mensaje', () => {
  it('recortar la historia y reenviar en el mismo tick manda sólo lo que quedó', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(chatResponse('Canguro.'));
    const { result } = renderHook(() => useChat());

    act(() => result.current.loadHistory(PREVIO));
    await waitFor(() => expect(result.current.history).toHaveLength(2));

    // Lo que hace la pantalla al guardar una edición del primer mensaje.
    await act(async () => {
      result.current.loadHistory(result.current.history.slice(0, 0));
      await result.current.send('Decime el nombre de un animal');
    });

    expect(messagesEnviados(fetchSpy)).toEqual(['user: Decime el nombre de un animal']);
    await waitFor(() =>
      expect(result.current.history.map((m) => `${m.role}: ${String(m.content)}`)).toEqual([
        'user: Decime el nombre de un animal',
        'assistant: Canguro.',
      ]),
    );
    fetchSpy.mockRestore();
  });

  it('sin editar nada, un envío normal conserva la conversación anterior', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(chatResponse('Verde.'));
    const { result } = renderHook(() => useChat());

    act(() => result.current.loadHistory(PREVIO));
    await waitFor(() => expect(result.current.history).toHaveLength(2));
    await act(async () => {
      await result.current.send('Otro color');
    });

    expect(messagesEnviados(fetchSpy)).toEqual([
      'user: Decime el nombre de un color',
      'assistant: Azul eléctrico.',
      'user: Otro color',
    ]);
    fetchSpy.mockRestore();
  });
});

describe('useChat: una imagen viaja en el pedido, no se guarda en la historia', () => {
  it('el mensaje guardado queda en texto y el siguiente turno no reenvía la imagen', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => chatResponse('Veo una terminal.'));
    const { result } = renderHook(() => useChat());

    await act(async () => {
      await result.current.send('¿qué ves?', { image: 'CUADRO', imageMime: 'jpeg' });
    });

    // El pedido sí lleva la imagen...
    const [, init] = fetchSpy.mock.calls[0] as [unknown, RequestInit];
    const sent = JSON.parse(String(init.body)).messages.at(-1);
    expect(JSON.stringify(sent.content)).toContain('data:image/jpeg;base64,CUADRO');
    // ...pero la historia (lo que va al localStorage) guarda sólo el texto.
    expect(result.current.history[0]).toMatchObject({ role: 'user', content: '¿qué ves?' });
    // Y se puede volver a mandar con la misma foto mientras la app siga abierta.
    expect(result.current.photoOf(result.current.history[0]!)).toEqual({ base64: 'CUADRO', mime: 'image/jpeg' });

    await act(async () => {
      await result.current.send('gracias');
    });
    const [, init2] = fetchSpy.mock.calls[1] as [unknown, RequestInit];
    expect(String(init2.body)).not.toContain('CUADRO');
    fetchSpy.mockRestore();
  });
});

describe('useChat: la variante de razonamiento viaja en modo Nube', () => {
  it('con una elegida para el modelo de la nube, el pedido la lleva; en local, no', async () => {
    localStorage.setItem('daimon.modelEffort', JSON.stringify({ 'deepseek-v4-pro': 'max' }));
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => chatResponse('ok'));

    const cloud = renderHook(() => useChat({ mode: 'cloud', model: '', cloudModel: 'deepseek-v4-pro' }));
    await act(async () => {
      await cloud.result.current.send('pensalo bien');
    });
    const [, cloudInit] = fetchSpy.mock.calls.at(-1) as [unknown, RequestInit];
    expect(JSON.parse(String(cloudInit.body)).reasoning_variant).toBe('max');

    const local = renderHook(() => useChat({ mode: 'local', model: '', cloudModel: 'deepseek-v4-pro' }));
    await act(async () => {
      await local.result.current.send('hola');
    });
    const [, localInit] = fetchSpy.mock.calls.at(-1) as [unknown, RequestInit];
    expect(JSON.parse(String(localInit.body)).reasoning_variant).toBeUndefined();
    fetchSpy.mockRestore();
  });
});
