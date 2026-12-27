// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useVoiceOrchestration } from "./useVoiceOrchestration";
import { createLiveFrameStore } from "../app/shell/liveScreenFrame";
import type { ChatHookResult } from "./useChat";
import type { PwaApi } from "./usePwa";
import type { VoiceHookResult } from "./useVoiceTypes";

/**
 * Invocar a Daimon (F2, el lanzador `--summon`) abre la voz avanzada DENTRO de la app.
 * Antes además lo sacaba a la pantallita: sacarlo es otra cosa (el acompañante) y
 * hablarle no tiene por qué mover nada.
 */
function build() {
  const chat = { send: vi.fn(), isThinking: false, appendAssistantMessage: vi.fn() } as unknown as ChatHookResult;
  const voice = {
    state: "idle",
    enqueueSpeak: vi.fn(async () => {}),
    awaitSpeechQueue: vi.fn(async () => {}),
    startListening: vi.fn(),
    stopListening: vi.fn(),
    cancelSpeech: vi.fn(),
    utterance: null,
  } as unknown as VoiceHookResult;
  const pwa = {
    acquireWakeLock: vi.fn(async () => true),
    releaseWakeLock: vi.fn(async () => {}),
  } as unknown as PwaApi;
  const setActiveView = vi.fn();
  const hook = renderHook(() =>
    useVoiceOrchestration({ chat, voice, pwa, settingsOpen: false, setActiveView, liveFrames: createLiveFrameStore() }),
  );
  return { ...hook, voice, setActiveView };
}

afterEach(() => cleanup());

describe("handleDaimonCall: invocar a Daimon", () => {
  it("abre la voz en el chat y NO lo saca a la pantallita", () => {
    const { result, voice, setActiveView } = build();
    act(() => result.current.handleDaimonCall());

    expect(setActiveView).toHaveBeenCalledWith("chat");
    expect(result.current.voiceMode).toBe(true);
    expect(voice.startListening).toHaveBeenCalled();
    expect(result.current.screenShareMode).toBe(false);
  });

  it("invocarlo otra vez con la voz abierta la corta, y deja al acompañante como estaba", () => {
    const { result, voice } = build();
    act(() => result.current.setScreenShareMode(true));
    act(() => result.current.handleDaimonCall());
    act(() => result.current.handleDaimonCall());

    expect(result.current.voiceMode).toBe(false);
    expect(voice.stopListening).toHaveBeenCalled();
    expect(result.current.screenShareMode).toBe(true);
  });
});
