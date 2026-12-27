// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { Conversation } from '@daimon/core';

import { isThrowawayConversation, useChatHistory } from './useChatHistory';

const KEY = 'daimon.chat.conversations';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function chat(id: string, asked: string[], extra: Partial<Conversation> = {}): Conversation {
  return {
    id,
    title: asked[0] ?? 'Nueva conversación',
    createdAt: 1,
    updatedAt: 1,
    pinned: false,
    messages: asked.flatMap(text => [
      { role: 'user' as const, content: text },
      { role: 'assistant' as const, content: 'respuesta' },
    ]),
    ...extra,
  };
}

function saved(): string[] {
  return (JSON.parse(localStorage.getItem(KEY) ?? '[]') as Conversation[]).map(c => c.id);
}

describe('Recientes sin chats de usar y tirar (experimento del 16/11)', () => {
  it('un saludo suelto es de usar y tirar; una pregunta de verdad, una charla, un fijado o un proyecto no', () => {
    expect(isThrowawayConversation(chat('a', ['hola']))).toBe(true);
    expect(isThrowawayConversation(chat('b', ['jhjh']))).toBe(true);
    expect(isThrowawayConversation(chat('c', ['Decime dónde me puedo vacunar con el carnet']))).toBe(false);
    expect(isThrowawayConversation(chat('d', ['hola', 'contame algo']))).toBe(false);
    expect(isThrowawayConversation(chat('e', ['hola'], { pinned: true }))).toBe(false);
    expect(isThrowawayConversation(chat('f', ['hola'], { projectId: 'p1' }))).toBe(false);
  });

  it('al abrir la app se van los que quedaron de antes, y el resto queda guardado', () => {
    localStorage.setItem(KEY, JSON.stringify([
      chat('hola', ['hola']),
      chat('jhjh', ['jhjh']),
      chat('vacuna', ['Decime dónde me puedo vacunar con el carnet']),
      chat('fijado', ['hola'], { pinned: true }),
    ]));

    const { result } = renderHook(() => useChatHistory());

    expect(result.current.conversations.map(c => c.id).sort()).toEqual(['fijado', 'vacuna']);
    expect(saved().sort()).toEqual(['fijado', 'vacuna']);
  });

  it('al dejar un chat de usar y tirar desaparece de Recientes; uno con charla se queda', () => {
    const { result } = renderHook(() => useChatHistory());
    act(() => {
      result.current.switchTo('x');
      result.current.saveConversation('x', chat('x', ['hols']).messages);
    });
    expect(saved()).toEqual(['x']);

    act(() => result.current.startNewConversation());
    expect(saved()).toEqual([]);

    act(() => {
      result.current.switchTo('y');
      result.current.saveConversation('y', chat('y', ['hola', 'y qué más sabés hacer']).messages);
    });
    act(() => result.current.switchTo('otro'));
    expect(saved()).toEqual(['y']);
  });

  it('mientras está abierto, el chat de usar y tirar no se borra', () => {
    const { result } = renderHook(() => useChatHistory());
    act(() => {
      result.current.switchTo('x');
      result.current.saveConversation('x', chat('x', ['hola']).messages);
    });
    act(() => result.current.switchTo('x'));
    expect(saved()).toEqual(['x']);
  });
});
