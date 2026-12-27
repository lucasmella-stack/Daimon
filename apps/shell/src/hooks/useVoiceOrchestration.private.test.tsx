// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useVoiceOrchestration } from "./useVoiceOrchestration";
import { createLiveFrameStore } from "../app/shell/liveScreenFrame";
import type { ChatHookResult, ChatSendOptions } from "./useChat";
import type { PwaApi } from "./usePwa";
import type { VoiceHookResult } from "./useVoiceTypes";

/** Un host de mentira con el orden del de verdad: avisa al pensar (con o sin datos privados), escribe, y sigue. */
function host(usedPrivate: boolean, streams: boolean) {
  return async (_text: string, options?: ChatSendOptions) => {
    options?.onPhase?.("routing", {});
    options?.onPhase?.("local_thinking", { usedPrivate });
    if (streams) options?.onSentence?.("Criás alpacas en Tandil.");
    // Después de escribir llegan más fases, y ésas no repiten el aviso.
    options?.onPhase?.("quality_gate", {});
    return "Criás alpacas en Tandil.";
  };
}

function build(send: (text: string, options?: ChatSendOptions) => Promise<string>) {
  const chat = { send, isThinking: false, appendAssistantMessage: vi.fn() } as unknown as ChatHookResult;
  const enqueueSpeak = vi.fn(async (_text: string, _request?: { private?: boolean }) => {});
  const voice = {
    state: "idle",
    enqueueSpeak,
    awaitSpeechQueue: vi.fn(async () => {}),
    startListening: vi.fn(),
    stopListening: vi.fn(),
    cancelSpeech: vi.fn(),
    utterance: null,
  } as unknown as VoiceHookResult;
  const pwa = { acquireWakeLock: vi.fn(async () => true), releaseWakeLock: vi.fn(async () => {}) } as unknown as PwaApi;
  const hook = renderHook(() =>
    useVoiceOrchestration({ chat, voice, pwa, settingsOpen: false, setActiveView: vi.fn(), liveFrames: createLiveFrameStore() }),
  );
  return { ...hook, enqueueSpeak };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("un turno hablado con datos privados", () => {
  it.each([
    ["frase a frase", true],
    ["de una vez, cuando no llegó en frases", false],
  ])("le dice a la voz que es privado (%s)", async (_how, streams) => {
    const { result, enqueueSpeak } = build(host(true, streams));

    await act(async () => {
      await result.current.runTurn("¿qué hago?", { speakReply: true });
    });

    expect(enqueueSpeak).toHaveBeenCalledTimes(1);
    expect(enqueueSpeak.mock.calls[0]?.[1]).toEqual({ private: true });
  });

  it("un turno sin datos privados se dice como siempre", async () => {
    const { result, enqueueSpeak } = build(host(false, true));

    await act(async () => {
      await result.current.runTurn("¿qué hago?", { speakReply: true });
    });

    expect(enqueueSpeak.mock.calls[0]?.[1]).toEqual({ private: false });
  });
});
