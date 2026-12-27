// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

import { useProactiveInbox } from './useProactiveInbox';
import type { ChatHookResult } from './useChat';

afterEach(() => {
  cleanup();
});

it('al abrir un pensamiento privado, el chat lo recibe marcado', () => {
  const chat = { appendAssistantMessage: vi.fn() } as unknown as ChatHookResult;
  const { result } = renderHook(() =>
    useProactiveInbox({
      chat,
      runTurn: vi.fn(async () => ''),
      voiceIsListening: false,
      summonVoice: vi.fn(),
      setActiveView: vi.fn(),
      canExecuteProposal: () => false,
    }),
  );

  act(() => {
    result.current.notifyProactive({
      id: 'n1',
      type: 'joke',
      text: 'Criás alpacas.',
      createdAt: 0,
      expiresAt: 9e15,
      private: true,
    });
  });
  act(() => {
    result.current.handleOpenProactive('n1');
  });

  expect(chat.appendAssistantMessage).toHaveBeenCalledWith('Criás alpacas.', { private: true });
});

it('«Sí, hacelo» en un aviso del traje le pide la acción al host y cuenta cómo salió', async () => {
  const fake = vi.fn(async (url: string, init?: RequestInit) => {
    expect(String(url)).toMatch(/\/v1\/traje\/actuar$/);
    expect(JSON.parse(String(init?.body))).toEqual({ accion: 'recalibrar', papel: 'codigo' });
    return { ok: true, status: 200, json: async () => ({ calibrado: true }) } as unknown as Response;
  });
  vi.stubGlobal('fetch', fake);
  const { result } = renderHook(() =>
    useProactiveInbox({
      chat: { appendAssistantMessage: vi.fn() } as unknown as ChatHookResult,
      runTurn: vi.fn(async () => ''),
      voiceIsListening: false,
      summonVoice: vi.fn(),
      setActiveView: vi.fn(),
      canExecuteProposal: () => false,
    }),
  );
  act(() => {
    result.current.notifyProactive({
      id: 't1', type: 'pc', text: '¿Lo recalibro?', createdAt: 0, expiresAt: 9e15,
      traje: { accion: 'recalibrar', papel: 'codigo' },
    });
  });
  await act(async () => {
    await result.current.handleActProactive('t1');
  });
  expect(fake).toHaveBeenCalledTimes(1);
  const despues = result.current.proactiveNotifications[0]!;
  expect(despues.text).toBe('Listo: recalibré el código.');
  expect(despues.traje).toBeNull();
  vi.unstubAllGlobals();
});

function bandeja(over: { runTurn?: (prompt: string, opts?: unknown) => Promise<string>; canExecute?: boolean } = {}) {
  const chat = { appendAssistantMessage: vi.fn() } as unknown as ChatHookResult;
  const runTurn = vi.fn(over.runTurn ?? (async (_prompt: string, _opts?: unknown) => ''));
  const setActiveView = vi.fn();
  const hook = renderHook(() =>
    useProactiveInbox({
      chat,
      runTurn,
      voiceIsListening: false,
      summonVoice: vi.fn(),
      setActiveView,
      canExecuteProposal: () => over.canExecute ?? false,
    }),
  );
  return { ...hook, chat, runTurn, setActiveView };
}

it('los avisos se juntan: uno nuevo no tapa al anterior, y el mismo id no se duplica', () => {
  const { result } = bandeja();
  const aviso = (id: string) => ({ id, type: 'task' as const, text: id, createdAt: 0, expiresAt: 9e15 });
  act(() => result.current.notifyProactive(aviso('a')));
  act(() => result.current.notifyProactive(aviso('b')));
  act(() => result.current.notifyProactive(aviso('b')));
  expect(result.current.proactiveNotifications.map((n) => n.id)).toEqual(['a', 'b']);
});

it('«Revisar» en un aviso de repo abre el chat y trabaja la propuesta sin decir que la hizo', async () => {
  const { result, runTurn, setActiveView } = bandeja();
  act(() =>
    result.current.notifyProactive({
      id: 'p1', type: 'task', text: 'TIENDA tiene cambios.', createdAt: 0, expiresAt: 9e15,
      propuesta: { type: 'repos', title: 'TIENDA: 102 cambios sin commitear', description: 'El repo TIENDA…', executable: false },
    }),
  );
  await act(async () => {
    await result.current.handleActProactive('p1');
  });
  expect(setActiveView).toHaveBeenCalledWith('chat');
  expect(runTurn).toHaveBeenCalledTimes(1);
  expect(String(runTurn.mock.calls[0]![0])).toContain('TIENDA: 102 cambios sin commitear');
  expect(result.current.proactiveNotifications).toEqual([]);
});

it('«Sí, limpiá» ejecuta la limpieza en el host y cuenta cómo salió', async () => {
  const fake = vi.fn(async (url: string) => {
    expect(String(url)).toMatch(/\/v1\/proposals\/execute$/);
    return { ok: true, status: 200, json: async () => ({ deleted_files: 3, freed_bytes: 10, summary: 'Se eliminaron 3 archivos.' }) } as unknown as Response;
  });
  vi.stubGlobal('fetch', fake);
  const { result } = bandeja({ canExecute: true });
  act(() =>
    result.current.notifyProactive({
      id: 'c1', type: 'task', text: '¿Los borro?', createdAt: 0, expiresAt: 9e15,
      propuesta: { type: 'cleanup', title: 'Temporales', description: '¿Los borro?', executable: true },
    }),
  );
  await act(async () => {
    await result.current.handleActProactive('c1');
  });
  expect(fake).toHaveBeenCalledTimes(1);
  const despues = result.current.proactiveNotifications[0]!;
  expect(despues.text).toBe('Listo: Se eliminaron 3 archivos.');
  expect(despues.propuesta).toBeNull();
  vi.unstubAllGlobals();
});

it('la cruz de la pantallita los descarta todos de una (16/12)', () => {
  const { result } = bandeja();
  const aviso = (id: string) => ({ id, type: 'task' as const, text: id, createdAt: 0, expiresAt: 9e15 });
  act(() => result.current.notifyProactive(aviso('a')));
  act(() => result.current.notifyProactive(aviso('b')));
  act(() => result.current.handleDismissAllProactive());
  expect(result.current.proactiveNotifications).toEqual([]);
});

it('«Responder» desde la pantallita deja el aviso en el chat sin cambiar de vista ni prender la voz (18/12)', () => {
  const chat = { appendAssistantMessage: vi.fn() } as unknown as ChatHookResult;
  const setActiveView = vi.fn();
  const summonVoice = vi.fn();
  const { result } = renderHook(() =>
    useProactiveInbox({
      chat,
      runTurn: vi.fn(async () => ''),
      voiceIsListening: false,
      summonVoice,
      setActiveView,
      canExecuteProposal: () => false,
    }),
  );
  act(() => {
    result.current.notifyProactive({ id: 'n1', type: 'question', text: '¿Te ayudo con el disco?', createdAt: 0, expiresAt: 9e15 });
  });
  act(() => {
    result.current.handleReplyOnScreen('n1');
  });
  expect(chat.appendAssistantMessage).toHaveBeenCalledWith('¿Te ayudo con el disco?', { private: undefined });
  expect(result.current.proactiveNotifications).toEqual([]);
  expect(setActiveView).not.toHaveBeenCalled();
  expect(summonVoice).not.toHaveBeenCalled();
});

it('«Abrir» en el aviso de un bot lleva a su charla y lo saca de la lista', async () => {
  const openBot = vi.fn();
  const { result } = renderHook(() =>
    useProactiveInbox({
      chat: { appendAssistantMessage: vi.fn() } as unknown as ChatHookResult,
      runTurn: vi.fn(async () => ''),
      voiceIsListening: false,
      summonVoice: vi.fn(),
      setActiveView: vi.fn(),
      canExecuteProposal: () => false,
      openBot,
    }),
  );
  act(() => result.current.notifyProactive({ id: 'b', type: 'task', text: 'Listo', createdAt: 0, expiresAt: 9e15, bot: { id: 'bot_1', name: 'Ecobot' } }));
  await act(async () => result.current.handleActProactive('b'));
  expect(openBot).toHaveBeenCalledWith('bot_1');
  expect(result.current.proactiveNotifications).toHaveLength(0);
});
