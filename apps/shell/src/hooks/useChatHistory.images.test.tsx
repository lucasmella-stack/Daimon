// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

import { useChatHistory } from './useChatHistory';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('useChatHistory: conversaciones guardadas con imágenes', () => {
  it('al abrir la app se limpian y el localStorage se reescribe sin base64', () => {
    localStorage.setItem(
      'daimon.chat.conversations',
      JSON.stringify([
        {
          id: 'c1',
          title: 'pantalla',
          createdAt: 1,
          updatedAt: 1,
          pinned: false,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Esto es lo que estoy viendo en pantalla ahora' },
                { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUFBQQ==' } },
              ],
            },
            { role: 'assistant', content: 'Veo una terminal.' },
          ],
        },
      ]),
    );

    const { result } = renderHook(() => useChatHistory());

    expect(localStorage.getItem('daimon.chat.conversations')).not.toContain('base64');
    expect(result.current.getMessages('c1')[0]?.content).toBe(
      'Esto es lo que estoy viendo en pantalla ahora [imagen]',
    );
  });

  it('una imagen que llega a guardarse no queda en el estado para volver al pedido', () => {
    const { result } = renderHook(() => useChatHistory());
    act(() => {
      result.current.saveConversation('c2', [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'mirá esto' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,QUFBQQ==' } },
          ],
        },
      ]);
    });

    expect(result.current.getMessages('c2')[0]?.content).toBe('mirá esto [imagen]');
    expect(localStorage.getItem('daimon.chat.conversations')).not.toContain('base64');
  });
});

describe('useChatHistory: la marca de privado al abrir la app', () => {
  it('una marca ilegible se lee como puesta, y una que dice que no, se quita', () => {
    localStorage.setItem(
      'daimon.chat.conversations',
      JSON.stringify([
        {
          id: 'c1',
          title: 'x',
          createdAt: 1,
          updatedAt: 1,
          pinned: false,
          messages: [
            { role: 'assistant', content: 'a', private: 'maybe' },
            { role: 'assistant', content: 'b', private: null },
            { role: 'assistant', content: 'c', private: false },
            { role: 'assistant', content: 'd' },
            { role: 'assistant', content: 'e', private: true },
          ],
        },
      ]),
    );

    const { result } = renderHook(() => useChatHistory());

    const messages = result.current.getMessages('c1');
    expect(messages.map((message) => message.private)).toEqual([true, true, undefined, undefined, true]);
    expect('private' in messages[2]!).toBe(false);
  });
});
