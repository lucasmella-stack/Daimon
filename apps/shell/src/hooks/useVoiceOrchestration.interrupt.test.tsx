// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useVoiceOrchestration } from "./useVoiceOrchestration";
import { createLiveFrameStore } from "../app/shell/liveScreenFrame";
import type { ChatHookResult } from "./useChat";
import type { PwaApi } from "./usePwa";
import type { VoiceHookResult } from "./useVoiceTypes";

afterEach(cleanup);

/** Callaba la frase que sonaba, pero la respuesta seguía llegando y la siguiente volvía a sonar. */
function build(isThinking: boolean) {
  let interrupt: () => void = () => {};
  const abort = vi.fn();
  const chat = { send: vi.fn(async () => ""), abort, isThinking, appendAssistantMessage: vi.fn() } as unknown as ChatHookResult;
  const voice = {
    state: "speaking",
    canBargeIn: true,
    enqueueSpeak: vi.fn(async () => {}),
    awaitSpeechQueue: vi.fn(async () => {}),
    startListening: vi.fn(),
    stopListening: vi.fn(),
    cancelSpeech: vi.fn(),
    subscribeInterruptions: (listener: () => void) => {
      interrupt = listener;
      return () => {};
    },
    utterance: null,
  } as unknown as VoiceHookResult;
  const pwa = { acquireWakeLock: vi.fn(async () => true), releaseWakeLock: vi.fn(async () => {}) } as unknown as PwaApi;
  const liveFrames = createLiveFrameStore();
  renderHook(() => useVoiceOrchestration({ chat, voice, pwa, settingsOpen: false, setActiveView: vi.fn(), liveFrames }));
  return { abort, interrupt: () => act(() => interrupt()) };
}

describe("hablarle encima a Daimon", () => {
  it("frena la respuesta que viene llegando", () => {
    const { abort, interrupt } = build(true);
    interrupt();
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it("si la respuesta ya había llegado entera, no hay nada que frenar", () => {
    const { abort, interrupt } = build(false);
    interrupt();
    expect(abort).not.toHaveBeenCalled();
  });
});
