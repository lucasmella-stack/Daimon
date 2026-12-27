// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useVoiceOrchestration } from "./useVoiceOrchestration";
import { createLiveFrameStore } from "../app/shell/liveScreenFrame";
import type { ChatHookResult } from "./useChat";
import type { PwaApi } from "./usePwa";
import type { VoiceHookResult } from "./useVoiceTypes";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function build() {
  const send = vi.fn(async (_text: string, _opts?: Record<string, unknown>) => "hola");
  const chat = { send, isThinking: false, appendAssistantMessage: vi.fn() } as unknown as ChatHookResult;
  const voice = {
    state: "idle",
    enqueueSpeak: vi.fn(async () => {}),
    awaitSpeechQueue: vi.fn(async () => {}),
    startListening: vi.fn(),
    stopListening: vi.fn(),
    cancelSpeech: vi.fn(),
    utterance: null,
  } as unknown as VoiceHookResult;
  const pwa = { acquireWakeLock: vi.fn(async () => true), releaseWakeLock: vi.fn(async () => {}) } as unknown as PwaApi;
  const liveFrames = createLiveFrameStore();
  const hook = renderHook(() =>
    useVoiceOrchestration({ chat, voice, pwa, settingsOpen: false, setActiveView: vi.fn(), liveFrames }),
  );
  return { ...hook, send, liveFrames };
}

describe("un turno con una foto adjunta", () => {
  it("la foto va con el mensaje, con su tipo", async () => {
    const { result, send } = build();
    await act(async () => {
      await result.current.runTurn("¿qué es esto?", { image: { base64: "Rk9UTw", mime: "image/jpeg" } });
    });
    expect(send.mock.calls[0]?.[0]).toBe("¿qué es esto?");
    expect(send.mock.calls[0]?.[1]).toMatchObject({ image: "Rk9UTw", imageMime: "jpeg" });
  });

  it("la foto que eligió la persona gana sobre lo señalado en la pantallita", async () => {
    const { result, send, liveFrames } = build();
    liveFrames.point("U0VOQUw");
    await act(async () => {
      await result.current.runTurn("mirá", { image: { base64: "Rk9UTw", mime: "image/png" } });
    });
    expect(send.mock.calls[0]?.[1]).toMatchObject({ image: "Rk9UTw", imageMime: "png" });
    // Lo señalado no viajó en ese turno: sigue esperando para el próximo.
    await act(async () => {
      await result.current.runTurn("¿y esto?");
    });
    expect(send.mock.calls[1]?.[1]).toMatchObject({ image: "U0VOQUw", imageMime: "jpeg" });
  });
});
