// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { usePwa } from "./usePwa";
import { useVoiceOrchestration } from "./useVoiceOrchestration";
import { createLiveFrameStore } from "../app/shell/liveScreenFrame";
import type { ChatHookResult } from "./useChat";
import type { VoiceHookResult } from "./useVoiceTypes";

/**
 * Mientras el modo voz está activo, el efecto del wake lock pedía uno nuevo en
 * CADA render: `pwa` es un objeto nuevo por render y, al guardar el sentinel,
 * el hook volvía a renderizar → a pedir otro wake lock (sin liberar el
 * anterior). Acá se usa el `usePwa` real para reproducir ese contrato.
 */

function buildOrchestration() {
  const chat = {
    send: vi.fn(async () => "ok"),
    isThinking: false,
    appendAssistantMessage: vi.fn(),
  } as unknown as ChatHookResult;
  const voice = {
    state: "idle",
    canBargeIn: false,
    enqueueSpeak: vi.fn(async () => {}),
    awaitSpeechQueue: vi.fn(async () => {}),
    startListening: vi.fn(),
    stopListening: vi.fn(),
    cancelSpeech: vi.fn(),
    utterance: null,
  } as unknown as VoiceHookResult;

  return renderHook(() => {
    const pwa = usePwa();
    return useVoiceOrchestration({
      chat,
      voice,
      pwa,
      settingsOpen: false,
      setActiveView: vi.fn(),
      liveFrames: createLiveFrameStore(),
    });
  });
}

beforeEach(() => {
  // jsdom no implementa matchMedia y `usePwa` lo consulta al montar.
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("wake lock en modo voz", () => {
  it("pide el wake lock UNA sola vez al entrar en voz", async () => {
    const release = vi.fn(async () => {});
    // El mismo sentinel en cada llamada: si el efecto se repitiera, el pedido
    // se ve igual (2 llamadas) pero React no entra en un bucle infinito.
    const sentinel = { released: false, release, addEventListener: vi.fn() };
    const request = vi.fn(async () => sentinel);
    vi.stubGlobal("navigator", { ...navigator, wakeLock: { request } });

    const { result } = buildOrchestration();

    await act(async () => {
      result.current.handleVoiceToggle();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.voiceMode).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
  });
});
