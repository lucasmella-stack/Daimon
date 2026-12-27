// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import type { Conversation } from '@daimon/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RETRY_MS, SAVE_DELAY_MS, useBackedUpChatHistory } from './useBackedUpChatHistory';

const KEY = 'daimon.chat.conversations';
/** Lo que tiene el host, y si está prendido. */
const host = { chats: new Map<string, Conversation>(), up: true, calls: [] as string[], reject: '' };

function chat(id: string, updatedAt = 1): Conversation {
  return {
    id, title: id, createdAt: 1, updatedAt, pinned: false,
    messages: [{ role: 'user', content: '¿Qué tengo que hacer hoy a la tarde?' }, { role: 'assistant', content: 'Nada.' }],
  };
}

const here = (...chats: Conversation[]) => localStorage.setItem(KEY, JSON.stringify(chats));
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(host, { chats: new Map(), up: true, calls: [], reject: '' });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    if (!host.up) throw new TypeError('Failed to fetch');
    const path = String(url).split('/v1/desktop-chats')[1] ?? '';
    const method = init.method ?? 'GET';
    const id = decodeURIComponent(path.slice(1));
    host.calls.push(`${method} ${path}`);
    if (method === 'PUT' && id === host.reject) return new Response('{}', { status: 422 });
    if (method === 'PUT') host.chats.set(id, JSON.parse(String(init.body)) as Conversation);
    if (method === 'DELETE') host.chats.delete(id);
    if (path === '/index') {
      return Response.json({ updated: Object.fromEntries([...host.chats].map(([key, value]) => [key, value.updatedAt])) });
    }
    return Response.json({ chats: [...host.chats.values()] });
  }));
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const ids = (result: { current: { conversations: Conversation[] } }) => result.current.conversations.map((c) => c.id).sort();

describe('las charlas del escritorio tienen copia en el host', () => {
  it('copia las que ya había y sólo las que le faltan', async () => {
    host.chats.set('vieja', chat('vieja'));
    here(chat('vieja'), chat('nueva'));
    renderHook(useBackedUpChatHistory);
    await wait(0);
    expect([...host.chats.keys()].sort()).toEqual(['nueva', 'vieja']);
    expect(host.calls).toEqual(['GET /index', 'PUT /nueva']);
  });

  it('con los datos de la app borrados, vuelven', async () => {
    host.chats.set('a', chat('a'));
    const { result } = renderHook(useBackedUpChatHistory);
    await wait(0);
    expect(ids(result)).toEqual(['a']);
    expect(localStorage.getItem(KEY)).toContain('"a"');
  });

  it('con lo guardado roto también vuelven', async () => {
    host.chats.set('a', chat('a'));
    localStorage.setItem(KEY, '[{"id":');
    const { result } = renderHook(useBackedUpChatHistory);
    await wait(0);
    expect(ids(result)).toEqual(['a']);
  });

  it('quien borró todo a propósito no las ve volver', async () => {
    host.chats.set('a', chat('a'));
    here();
    const { result } = renderHook(useBackedUpChatHistory);
    await wait(0);
    expect(ids(result)).toEqual([]);
  });

  it('una recuperación que no pudo ser con el host apagado se hace al volver, aunque se haya cerrado la app', async () => {
    host.chats.set('a', chat('a'));
    host.up = false;
    const first = renderHook(useBackedUpChatHistory);
    await wait(0);
    act(() => first.result.current.saveConversation('b', chat('b').messages));
    first.unmount();
    host.up = true;
    const { result } = renderHook(useBackedUpChatHistory);
    await wait(0);
    expect(ids(result)).toEqual(['a', 'b']);
  });

  it('una charla nueva se copia cuando se queda quieta', async () => {
    here();
    const { result } = renderHook(useBackedUpChatHistory);
    await wait(SAVE_DELAY_MS);
    act(() => result.current.saveConversation('b', chat('b').messages));
    await wait(SAVE_DELAY_MS - 1);
    expect(host.chats.has('b')).toBe(false);
    await wait(1);
    expect(host.chats.get('b')?.messages).toHaveLength(2);
  });

  it('borrada con el host apagado, se borra de la copia cuando vuelve', async () => {
    host.chats.set('a', chat('a'));
    here(chat('a'));
    const { result } = renderHook(useBackedUpChatHistory);
    await wait(SAVE_DELAY_MS);
    host.up = false;
    act(() => result.current.deleteConversation('a'));
    await wait(0);
    expect(host.chats.has('a')).toBe(true);
    host.up = true;
    await wait(RETRY_MS);
    expect(host.chats.has('a')).toBe(false);
  });

  it('una que el host rechaza no traba a las demás', async () => {
    host.reject = 'mala';
    here(chat('mala', 2), chat('buena', 1));
    renderHook(useBackedUpChatHistory);
    await wait(RETRY_MS * 2);
    expect([...host.chats.keys()]).toEqual(['buena']);
    expect(host.calls.filter((c) => c === 'PUT /mala')).toHaveLength(1);
  });

  it('un saludo suelto no se copia', async () => {
    here();
    const { result } = renderHook(useBackedUpChatHistory);
    await wait(SAVE_DELAY_MS);
    act(() => result.current.saveConversation('x', [{ role: 'user', content: 'hola' }]));
    await wait(SAVE_DELAY_MS);
    expect(host.chats.size).toBe(0);
  });
});
