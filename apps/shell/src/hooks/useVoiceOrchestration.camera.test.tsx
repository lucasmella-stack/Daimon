// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useVoiceOrchestration } from "./useVoiceOrchestration";
import { createLiveFrameStore } from "../app/shell/liveScreenFrame";
import type { ChatHookResult } from "./useChat";
import type { PwaApi } from "./usePwa";
import type { VoiceHookResult } from "./useVoiceTypes";

const FRAME = "Y2FtYXJh";

function mockCamera() {
  const stop = vi.fn();
  const track = { stop, addEventListener: vi.fn() };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
  vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia: vi.fn(async () => stream) } });
  vi.spyOn(HTMLVideoElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(`data:image/png;base64,${FRAME}`);
  return { stop };
}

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
  const hook = renderHook(() =>
    useVoiceOrchestration({ chat, voice, pwa, settingsOpen: false, setActiveView: vi.fn(), liveFrames: createLiveFrameStore() }),
  );
  return { ...hook, send };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("voz avanzada con cámara", () => {
  it("con la cámara prendida, el turno le lleva a Daimon lo que ve la cámara", async () => {
    mockCamera();
    const { result, send } = build();
    act(() => result.current.handleVoiceToggle());
    await act(async () => {
      await result.current.camera.toggle();
    });
    await act(async () => {
      await result.current.runTurn("¿qué ves?");
    });
    expect(send.mock.calls[0]?.[1]).toMatchObject({ image: FRAME });
  });

  it("cerrar la voz apaga la cámara", async () => {
    const { stop } = mockCamera();
    const { result } = build();
    act(() => result.current.handleVoiceToggle());
    await act(async () => {
      await result.current.camera.toggle();
    });
    expect(result.current.camera.active).toBe(true);

    act(() => result.current.handleVoiceToggle());
    expect(stop).toHaveBeenCalled();
    expect(result.current.camera.active).toBe(false);
  });
});
