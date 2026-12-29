// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

import { SETTINGS_STORAGE_KEY } from '../app/identity';
import { useProactiveThoughts } from './useProactiveThoughts';
import type { ChatHookResult } from './useChat';
import { DEFAULT_SETTINGS } from './useDaimonSettings';
import { emptyProfile } from '../app/profile';
import type { VoiceHookResult } from './useVoiceTypes';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it('el pensamiento proactivo lleva lo abierto de la ficha en el system y lo que tiene candado aparte', async () => {
  localStorage.setItem(
    SETTINGS_STORAGE_KEY,
    JSON.stringify({
      profile: {
        entries: {
          work: { text: 'Sonidista', locked: false },
          help: { text: 'Ordenar mi semana', locked: true },
        },
      },
    }),
  );
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'ja' } }] })));
  vi.stubGlobal('fetch', fetchMock);

  const chat = {
    history: [],
    baseUrl: 'http://host/v1',
    model: 'm',
    isThinking: false,
    appendAssistantMessage: vi.fn(),
  } as unknown as ChatHookResult;
  const voice = { state: 'idle', enqueueSpeak: vi.fn(), speak: vi.fn() } as unknown as VoiceHookResult;

  const { result } = renderHook(() =>
    useProactiveThoughts({
      settings: { ...DEFAULT_SETTINGS, proactiveEnabled: false },
      chat,
      voice,
      voiceMode: false,
      manualState: 'idle',
      setManualState: vi.fn(),
      setPendingTasks: vi.fn(),
      hasActiveNotification: false,
      onNotify: vi.fn(),
    }),
  );

  await act(async () => {
    await result.current('joke');
  });

  expect(fetchMock).toHaveBeenCalled();
  const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
  expect(body.messages[0].role).toBe('system');
  expect(body.messages[0].content).toContain('Se dedica a: Sonidista');
  expect(JSON.stringify(body.messages)).not.toContain('Ordenar mi semana');
  expect(body.private_context).toContain('Quiere ayuda con: Ordenar mi semana');
});

it('un pensamiento armado con datos privados avisa que es privado', async () => {
  async function thoughtWith(daimon: Record<string, unknown> | null) {
    const body = { choices: [{ message: { content: 'ja' } }], ...(daimon ? { daimon } : {}) };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body))));
    const onNotify = vi.fn();
    const chat = {
      history: [],
      baseUrl: 'http://host/v1',
      model: 'm',
      isThinking: false,
      appendAssistantMessage: vi.fn(),
    } as unknown as ChatHookResult;
    const voice = { state: 'idle', enqueueSpeak: vi.fn(), speak: vi.fn() } as unknown as VoiceHookResult;
    const { result } = renderHook(() =>
      useProactiveThoughts({
        settings: { ...DEFAULT_SETTINGS, proactiveEnabled: false },
        chat,
        voice,
        voiceMode: false,
        manualState: 'idle',
        setManualState: vi.fn(),
        setPendingTasks: vi.fn(),
        hasActiveNotification: false,
        onNotify,
      }),
    );
    await act(async () => {
      await result.current('joke');
    });
    expect(onNotify).toHaveBeenCalledTimes(1);
    return onNotify.mock.calls[0]![0] as Record<string, unknown>;
  }

  const marked = await thoughtWith({ used_private: true });
  expect(marked).toEqual(expect.objectContaining({ text: 'ja', private: true }));

  const open = await thoughtWith({ used_private: false });
  expect('private' in open).toBe(false);
  const bare = await thoughtWith(null);
  expect('private' in bare).toBe(false);
});

it('un pensamiento hablado le dice a la voz si es privado', async () => {
  async function spokenWith(usedPrivate: boolean) {
    const body = { choices: [{ message: { content: 'ja' } }], daimon: { used_private: usedPrivate } };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body))));
    const chat = {
      history: [],
      baseUrl: 'http://host/v1',
      model: 'm',
      isThinking: false,
      appendAssistantMessage: vi.fn(),
    } as unknown as ChatHookResult;
    const enqueueSpeak = vi.fn(async () => {});
    const voice = { state: 'idle', isListening: false, enqueueSpeak, speak: vi.fn() } as unknown as VoiceHookResult;
    const { result } = renderHook(() =>
      useProactiveThoughts({
        settings: { ...DEFAULT_SETTINGS, proactiveEnabled: false },
        chat,
        voice,
        voiceMode: true,
        manualState: 'idle',
        setManualState: vi.fn(),
        setPendingTasks: vi.fn(),
        hasActiveNotification: false,
        onNotify: vi.fn(),
      }),
    );
    await act(async () => {
      await result.current('joke');
    });
    expect(enqueueSpeak).toHaveBeenCalledTimes(1);
    return (enqueueSpeak.mock.calls[0] as unknown as [string, { private?: boolean }])[1];
  }

  expect(await spokenWith(true)).toEqual({ private: true });
  expect(await spokenWith(false)).toEqual({ private: false });
});

it('en tu horario de no molestar, Daimon no piensa por su cuenta; fuera de él, sí', async () => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0); // siempre un chiste: un solo pedido, predecible
  try {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'ja' } }] })));
    vi.stubGlobal('fetch', fetchMock);
    const chat = {
      history: [],
      baseUrl: 'http://host/v1',
      model: 'm',
      isThinking: false,
      appendAssistantMessage: vi.fn(),
    } as unknown as ChatHookResult;
    const voice = { state: 'idle', enqueueSpeak: vi.fn(), speak: vi.fn() } as unknown as VoiceHookResult;
    const settingsWithQuiet = (quietFrom: number, quietTo: number) => {
      const profile = emptyProfile();
      profile.week.mon = { workFrom: null, workTo: null, quietFrom, quietTo };
      return { ...DEFAULT_SETTINGS, proactiveEnabled: true, proactiveInterval: 1, profile };
    };
    const mount = (settings: ReturnType<typeof settingsWithQuiet>) =>
      renderHook(() =>
        useProactiveThoughts({
          settings,
          chat,
          voice,
          voiceMode: false,
          manualState: 'idle',
          setManualState: vi.fn(),
          setPendingTasks: vi.fn(),
          hasActiveNotification: false,
          onNotify: vi.fn(),
        }),
      );

    // Lunes 19/10 a las 23: dentro de un no molestar de 22 a 7.
    vi.setSystemTime(new Date(2026, 9, 19, 23, 0));
    const quiet = mount(settingsWithQuiet(22, 7));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(fetchMock).not.toHaveBeenCalled();
    quiet.unmount();

    // Mismo momento, con el no molestar de 8 a 12: ahora sí piensa.
    mount(settingsWithQuiet(8, 12));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(fetchMock).toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it('dos escaneos con la misma propuesta no la repiten en la lista (salía TIENDA dos veces)', async () => {
  const propuesta = { type: 'repos', title: 'TIENDA: 102 cambios sin commitear', description: 'x', executable: false };
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ proposals: [propuesta] }))));
  let lista: import('../app/settingsTypes').PendingTask[] = [];
  const setPendingTasks = vi.fn((cambio: unknown) => {
    lista = typeof cambio === 'function' ? (cambio as (l: typeof lista) => typeof lista)(lista) : (cambio as typeof lista);
  });
  const chat = { history: [], baseUrl: 'http://host/v1', model: 'm', isThinking: false, appendAssistantMessage: vi.fn() } as unknown as ChatHookResult;
  const voice = { state: 'idle', enqueueSpeak: vi.fn(), speak: vi.fn() } as unknown as VoiceHookResult;
  const { result } = renderHook(() =>
    useProactiveThoughts({
      settings: { ...DEFAULT_SETTINGS, proactiveEnabled: false },
      chat,
      voice,
      voiceMode: false,
      manualState: 'idle',
      setManualState: vi.fn(),
      setPendingTasks,
      hasActiveNotification: false,
      onNotify: vi.fn(),
    }),
  );
  await act(async () => {
    await result.current('task');
  });
  await act(async () => {
    await result.current('task');
  });
  expect(lista.map((t) => t.title)).toEqual(['TIENDA: 102 cambios sin commitear']);
});

it('sin un modelo que conteste no hay pensamiento: ni aviso ni voz', async () => {
  // 28/12: instalado sólo con la nube y sin conectarla, avisaba «No hay ningún modelo encendido…» y lo decía en voz alta.
  const body = { choices: [{ message: { content: 'No hay ningún modelo encendido' }, finish_reason: 'admit_unsure' }] };
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body)));
  vi.stubGlobal('fetch', fetchMock);
  const onNotify = vi.fn();
  const setManualState = vi.fn();
  const chat = { history: [], baseUrl: 'http://host/v1', model: 'm', isThinking: false } as unknown as ChatHookResult;
  const voice = { state: 'idle', enqueueSpeak: vi.fn(), speak: vi.fn() } as unknown as VoiceHookResult;
  const { result } = renderHook(() =>
    useProactiveThoughts({
      settings: { ...DEFAULT_SETTINGS, proactiveEnabled: false },
      chat,
      voice,
      voiceMode: true,
      manualState: 'idle',
      setManualState,
      setPendingTasks: vi.fn(),
      hasActiveNotification: false,
      onNotify,
    }),
  );
  await act(async () => {
    await result.current('joke');
  });
  expect(fetchMock).toHaveBeenCalled();
  expect(onNotify).not.toHaveBeenCalled();
  expect(voice.enqueueSpeak).not.toHaveBeenCalled();
  expect(setManualState).toHaveBeenLastCalledWith('idle');
});
