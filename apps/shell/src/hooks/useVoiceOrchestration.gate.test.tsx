// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useVoiceOrchestration } from "./useVoiceOrchestration";
import { createLiveFrameStore } from "../app/shell/liveScreenFrame";
import type { ChatHookResult } from "./useChat";
import type { PwaApi } from "./usePwa";
import type { VoiceHookResult, VoiceUtterance } from "./useVoiceTypes";

// `useVoice` no borra la última frase oída: queda en `voice.utterance` hasta la próxima.
function build() {
  const send = vi.fn(async () => "Respuesta del chat.");
  const chat = { send, isThinking: false, appendAssistantMessage: vi.fn() } as unknown as ChatHookResult;
  const makeVoice = (utterance: VoiceUtterance | null) =>
    ({
      state: "idle",
      enqueueSpeak: vi.fn(async () => {}),
      awaitSpeechQueue: vi.fn(async () => {}),
      startListening: vi.fn(),
      stopListening: vi.fn(),
      cancelSpeech: vi.fn(),
      utterance,
    }) as unknown as VoiceHookResult;
  const pwa = { acquireWakeLock: vi.fn(async () => true), releaseWakeLock: vi.fn(async () => {}) } as unknown as PwaApi;
  const liveFrames = createLiveFrameStore();
  const hook = renderHook(
    ({ voice }: { voice: VoiceHookResult }) =>
      useVoiceOrchestration({ chat, voice, pwa, settingsOpen: false, setActiveView: vi.fn(), liveFrames }),
    { initialProps: { voice: makeVoice(null) } },
  );
  const hear = async (id: number, text: string) => {
    await act(async () => {
      hook.rerender({ voice: makeVoice({ id, text }) });
    });
  };
  return { ...hook, send, hear, makeVoice };
}

afterEach(() => {
  cleanup();
});

describe("la compuerta de la voz avanzada", () => {
  it("cambiar de charla con la voz prendida no vuelve a mandar lo último que se dijo", async () => {
    const { result, send, hear } = build();
    act(() => result.current.handleVoiceToggle());
    await hear(1, "anotame la reunión");
    expect(send).toHaveBeenCalledTimes(1);

    await act(async () => {
      result.current.resetUtteranceGate();
    });
    await hear(1, "anotame la reunión");

    expect(send).toHaveBeenCalledTimes(1);
  });

  it("volver a prender la voz no manda la frase de la vez anterior", async () => {
    const { result, send, hear } = build();
    act(() => result.current.handleVoiceToggle());
    await hear(1, "anotame la reunión");
    act(() => result.current.handleVoiceToggle());
    act(() => result.current.handleVoiceToggle());
    await hear(1, "anotame la reunión");

    expect(send).toHaveBeenCalledTimes(1);
  });

  it("una frase nueva después de cambiar de charla sí sale", async () => {
    const { result, send, hear } = build();
    act(() => result.current.handleVoiceToggle());
    await hear(1, "anotame la reunión");
    await act(async () => {
      result.current.resetUtteranceGate();
    });
    await hear(2, "¿y el martes?");

    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith("¿y el martes?", expect.anything());
  });
});
