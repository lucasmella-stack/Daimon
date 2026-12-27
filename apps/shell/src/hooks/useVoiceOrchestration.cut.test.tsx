// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useVoiceOrchestration } from "./useVoiceOrchestration";
import { createLiveFrameStore } from "../app/shell/liveScreenFrame";
import type { ChatHookResult, ChatSendOptions } from "./useChat";
import type { PwaApi } from "./usePwa";
import type { VoiceHookResult } from "./useVoiceTypes";

const NOTICE = "No me llegó una respuesta esa vez. ¿Podés repetir?";
const FRAME = "c2XDsWFsYWRv";

function build(send: (text: string, options?: ChatSendOptions) => Promise<string>) {
  const appendAssistantMessage = vi.fn();
  const chat = { send, isThinking: false, appendAssistantMessage } as unknown as ChatHookResult;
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
  return { ...hook, appendAssistantMessage, liveFrames };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("un turno que no trae respuesta", () => {
  it("si el host devolvió vacío, lo dice", async () => {
    const { result, appendAssistantMessage } = build(async () => "");
    await act(async () => {
      await result.current.runTurn("hola");
    });
    expect(appendAssistantMessage).toHaveBeenCalledWith(NOTICE);
  });

  it("si lo cortaron (otro mensaje, detener), no inventa que el host no contestó", async () => {
    const { result, appendAssistantMessage } = build(async (_text, options) => {
      options?.onAborted?.();
      return "";
    });
    await act(async () => {
      await result.current.runTurn("hola");
    });
    expect(appendAssistantMessage).not.toHaveBeenCalled();
  });

  it("un turno cortado no gasta lo señalado: sigue ahí para el mensaje que viene", async () => {
    const { result, liveFrames } = build(async (_text, options) => {
      options?.onAborted?.();
      return "";
    });
    liveFrames.point(FRAME);
    await act(async () => {
      await result.current.runTurn("¿qué es esto?");
    });
    expect(liveFrames.fresh()).toBe(FRAME);
  });

  it("un turno contestado sí gasta lo señalado", async () => {
    const { result, liveFrames } = build(async () => "es un error de tipos");
    liveFrames.point(FRAME);
    await act(async () => {
      await result.current.runTurn("¿qué es esto?");
    });
    expect(liveFrames.fresh()).toBeNull();
  });
});
