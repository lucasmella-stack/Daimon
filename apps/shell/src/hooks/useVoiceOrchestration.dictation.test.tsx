// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useVoiceOrchestration } from "./useVoiceOrchestration";
import type { ChatHookResult } from "./useChat";
import type { PwaApi } from "./usePwa";
import type { VoiceHookResult } from "./useVoiceTypes";
import { createLiveFrameStore } from "../app/shell/liveScreenFrame";

/**
 * El micrófono del input: el segundo toque tiene que apagarlo EN EL MOMENTO.
 * Antes el modo dictado seguía encendido 5 s esperando la transcripción
 * final: el botón se veía activo y otro toque sólo volvía a "parar".
 */
function setup() {
  let voice = {
    state: "idle",
    enqueueSpeak: vi.fn(async () => {}),
    awaitSpeechQueue: vi.fn(async () => {}),
    startListening: vi.fn(async () => true),
    stopListening: vi.fn(),
    cancelSpeech: vi.fn(),
    utterance: null as { id: number; text: string } | null,
  };
  const chat = { send: vi.fn(async () => ""), isThinking: false, appendAssistantMessage: vi.fn() } as unknown as ChatHookResult;
  const pwa = { acquireWakeLock: vi.fn(async () => true), releaseWakeLock: vi.fn(async () => {}) } as unknown as PwaApi;
  const hook = renderHook(
    ({ v }) => useVoiceOrchestration({
        chat,
        voice: v as unknown as VoiceHookResult,
        pwa,
        settingsOpen: false,
        setActiveView: vi.fn(),
        liveFrames: createLiveFrameStore(),
      }),
    { initialProps: { v: voice } },
  );
  /** El hook de voz publica una frase nueva (objeto nuevo, como en React). */
  const say = (id: number, text: string) => {
    voice = { ...voice, utterance: { id, text } };
    hook.rerender({ v: voice });
  };
  return { hook, voice: () => voice, say };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("dictado desde el micrófono del input", () => {
  it("el segundo toque apaga el dictado al instante y para el micrófono", () => {
    const { hook, voice } = setup();
    act(() => hook.result.current.handleDictate(vi.fn()));
    expect(hook.result.current.dictationMode).toBe(true);
    expect(voice().startListening).toHaveBeenCalledTimes(1);

    act(() => hook.result.current.handleDictate(vi.fn()));
    expect(hook.result.current.dictationMode).toBe(false);
    expect(voice().stopListening).toHaveBeenCalled();

    // Y un tercer toque vuelve a escuchar, no se queda "parando".
    act(() => hook.result.current.handleDictate(vi.fn()));
    expect(hook.result.current.dictationMode).toBe(true);
    expect(voice().startListening).toHaveBeenCalledTimes(2);
  });

  it("la frase final que llega después de parar igual se escribe en el campo", () => {
    vi.useFakeTimers();
    const { hook, say } = setup();
    const onText = vi.fn();
    act(() => hook.result.current.handleDictate(onText));
    act(() => hook.result.current.handleDictate(onText));
    act(() => say(1, "hola daimon"));
    expect(onText).toHaveBeenCalledWith("hola daimon");
  });

  it("pasada la ventana de 5 s, una frase suelta ya no va al campo", () => {
    vi.useFakeTimers();
    const { hook, say } = setup();
    const onText = vi.fn();
    act(() => hook.result.current.handleDictate(onText));
    act(() => hook.result.current.handleDictate(onText));
    act(() => { vi.advanceTimersByTime(5001); });
    act(() => say(1, "tarde"));
    expect(onText).not.toHaveBeenCalled();
  });
});

describe("dictado en vivo", () => {
  function setupLive() {
    const transcriptListeners = new Set<(text: string) => void>();
    const partialListeners = new Set<(text: string) => void>();
    let settle = () => {};
    const voice = {
      state: "idle",
      enqueueSpeak: vi.fn(async () => {}),
      awaitSpeechQueue: vi.fn(async () => {}),
      startListening: vi.fn(async () => true),
      stopListening: vi.fn(() => new Promise<void>((resolve) => { settle = resolve; })),
      cancelSpeech: vi.fn(),
      utterance: null,
      subscribeTranscripts: (l: (text: string) => void) => {
        transcriptListeners.add(l);
        return () => transcriptListeners.delete(l);
      },
      subscribePartials: (l: (text: string) => void) => {
        partialListeners.add(l);
        return () => partialListeners.delete(l);
      },
    };
    const hook = renderHook(() => useVoiceOrchestration({
      chat: { send: vi.fn(async () => ""), isThinking: false, appendAssistantMessage: vi.fn() } as unknown as ChatHookResult,
      voice: voice as unknown as VoiceHookResult,
      pwa: { acquireWakeLock: vi.fn(async () => true), releaseWakeLock: vi.fn(async () => {}) } as unknown as PwaApi,
      settingsOpen: false,
      setActiveView: vi.fn(),
      liveFrames: createLiveFrameStore(),
    }));
    return {
      hook,
      voice,
      transcript: (text: string) => transcriptListeners.forEach((l) => l(text)),
      partial: (text: string) => partialListeners.forEach((l) => l(text)),
      settle: () => settle(),
      listeners: () => transcriptListeners.size + partialListeners.size,
    };
  }

  it("sigue escuchando después de cada frase y pide lo parcial", () => {
    const t = setupLive();
    const onText = vi.fn();
    const onPartial = vi.fn();
    act(() => t.hook.result.current.handleDictate(onText, { onPartial, onSettled: vi.fn() }));
    expect(t.voice.startListening).toHaveBeenCalledWith({ livePartials: true });

    act(() => t.partial("hola"));
    expect(onPartial).toHaveBeenCalledWith("hola");
    act(() => t.transcript("Hola."));
    expect(onText).toHaveBeenCalledWith("Hola.");
    expect(t.hook.result.current.dictationMode).toBe(true);
    expect(t.voice.stopListening).not.toHaveBeenCalled();
  });

  it("al apagarlo, entrega lo que venía en camino y recién ahí termina", async () => {
    const t = setupLive();
    const onText = vi.fn();
    const onSettled = vi.fn();
    act(() => t.hook.result.current.handleDictate(onText, { onPartial: vi.fn(), onSettled }));
    act(() => t.hook.result.current.handleDictate(onText, { onPartial: vi.fn(), onSettled }));
    expect(t.hook.result.current.dictationMode).toBe(false);
    expect(onSettled).not.toHaveBeenCalled();

    act(() => t.transcript("Lo último."));
    expect(onText).toHaveBeenCalledWith("Lo último.");
    await act(async () => t.settle());
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(t.listeners()).toBe(0);
  });

  it("volver a prender mientras termina no duplica las frases", () => {
    const t = setupLive();
    const onText = vi.fn();
    const live = { onPartial: vi.fn(), onSettled: vi.fn() };
    act(() => t.hook.result.current.handleDictate(onText, live));
    act(() => t.hook.result.current.handleDictate(onText, live));
    act(() => t.hook.result.current.handleDictate(onText, live));
    expect(live.onSettled).toHaveBeenCalledTimes(1);
    act(() => t.transcript("Una vez."));
    expect(onText).toHaveBeenCalledTimes(1);
  });

  it("si el micrófono no abre, el botón no queda prendido", async () => {
    const { hook, voice } = setup();
    const onSettled = vi.fn();
    (voice().startListening as ReturnType<typeof vi.fn>).mockResolvedValue(false);
    (voice() as unknown as Record<string, unknown>).subscribeTranscripts = vi.fn(() => vi.fn());
    (voice() as unknown as Record<string, unknown>).subscribePartials = vi.fn(() => vi.fn());
    hook.rerender({ v: voice() });
    await act(async () => {
      hook.result.current.handleDictate(vi.fn(), { onPartial: vi.fn(), onSettled });
    });
    expect(hook.result.current.dictationMode).toBe(false);
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it("cerrar con Escape termina el dictado en vivo", () => {
    const t = setupLive();
    const live = { onPartial: vi.fn(), onSettled: vi.fn() };
    act(() => t.hook.result.current.handleDictate(vi.fn(), live));
    act(() => t.hook.result.current.handleCloseDaimonSurface());
    expect(live.onSettled).toHaveBeenCalledTimes(1);
    expect(t.listeners()).toBe(0);
  });
});
