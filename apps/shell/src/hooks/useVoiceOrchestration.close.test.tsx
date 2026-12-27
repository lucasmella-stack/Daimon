// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useVoiceOrchestration } from "./useVoiceOrchestration";
import { createLiveFrameStore } from "../app/shell/liveScreenFrame";
import type { ChatHookResult } from "./useChat";
import type { PwaApi } from "./usePwa";
import type { VoiceHookResult } from "./useVoiceTypes";

/**
 * Cerrar Daimon con un turno de voz en vuelo (Escape, guardar o `stopVoice`)
 * corta el micrófono y la voz, pero el `runTurn` en vuelo conservaba en su
 * closure el `voiceMode === true` del arranque. Al terminar, el `finally`
 * volvía a abrir el micrófono y el camino de respuesta lo hacía hablar de
 * nuevo, después del cierre.
 */

type SendOptions = {
  onSentence?: (sentence: string) => void;
};

function buildOrchestration(
  send: ReturnType<typeof vi.fn<(text: string, opts?: Record<string, unknown>) => Promise<string>>>,
) {
  const chat = {
    send,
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
  const pwa = {
    acquireWakeLock: vi.fn(async () => true),
    releaseWakeLock: vi.fn(async () => {}),
  } as unknown as PwaApi;

  const hook = renderHook(() =>
    useVoiceOrchestration({
      chat,
      voice,
      pwa,
      settingsOpen: false,
      setActiveView: vi.fn(),
      liveFrames: createLiveFrameStore(),
    }),
  );
  return { ...hook, voice };
}

afterEach(cleanup);

describe("cerrar Daimon con un turno de voz en vuelo", () => {
  it("no vuelve a abrir el micrófono cuando llega la respuesta", async () => {
    let resolveSend!: (value: string) => void;
    const send = vi.fn(
      (_text: string, _opts?: Record<string, unknown>) =>
        new Promise<string>((resolve) => {
          resolveSend = resolve;
        }),
    );
    const { result, voice } = buildOrchestration(send);

    act(() => result.current.handleVoiceToggle());
    expect(result.current.voiceMode).toBe(true);
    expect(voice.startListening).toHaveBeenCalledTimes(1);

    let turn!: Promise<string>;
    act(() => {
      turn = result.current.runTurn("hola", { speakReply: true, resumeListening: true });
    });

    // El usuario cierra Daimon mientras el backend todavía no contestó.
    act(() => result.current.handleCloseDaimonSurface());
    expect(result.current.voiceMode).toBe(false);

    await act(async () => {
      await vi.waitFor(() => expect(send).toHaveBeenCalled());
      resolveSend("respuesta");
      await turn;
    });

    expect(voice.startListening).toHaveBeenCalledTimes(1);
  });

  it("no habla después del cierre, ni en streaming ni con la respuesta completa", async () => {
    let resolveSend!: (value: string) => void;
    let sendOptions: SendOptions | undefined;
    const send = vi.fn((_text: string, opts?: Record<string, unknown>) => {
      sendOptions = opts as SendOptions | undefined;
      return new Promise<string>((resolve) => {
        resolveSend = resolve;
      });
    });
    const { result, voice } = buildOrchestration(send);

    act(() => result.current.handleVoiceToggle());

    let turn!: Promise<string>;
    act(() => {
      turn = result.current.runTurn("hola", { speakReply: true, resumeListening: true });
    });
    act(() => result.current.handleCloseDaimonSurface());

    await act(async () => {
      await vi.waitFor(() => expect(send).toHaveBeenCalled());
      // Una frase que el backend manda DESPUÉS del cierre no debe sonar.
      sendOptions?.onSentence?.("frase tardía");
      resolveSend("respuesta completa");
      await turn;
    });

    expect(voice.enqueueSpeak).not.toHaveBeenCalled();
  });

  it("cerrar descarta lo que el micrófono todavía no entregó", () => {
    const { result, voice } = buildOrchestration(vi.fn(async () => ""));
    act(() => result.current.handleVoiceToggle());
    act(() => result.current.handleCloseDaimonSurface());
    expect(voice.stopListening).toHaveBeenLastCalledWith({ discard: true });
  });
});
