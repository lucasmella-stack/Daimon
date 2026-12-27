// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useVoiceOrchestration } from "./useVoiceOrchestration";
import { createLiveFrameStore } from "../app/shell/liveScreenFrame";
import { THINKING_FILLER_DELAY_MS } from "../voice/thinkingFillers";
import { PROCESSING_CUE_URLS } from "../voice/cues";
import type { ChatHookResult } from "./useChat";
import type { PwaApi } from "./usePwa";
import type { VoiceHookResult } from "./useVoiceTypes";

type SendOptions = { onSentence?: (sentence: string) => void };

/** Un chat que tarda: la primera oración llega a los `firstAt` ms y la respuesta entera a los `doneAt`. */
function build(firstAt: number, doneAt: number) {
  const send = vi.fn(
    (_text: string, options?: SendOptions) =>
      new Promise<string>((resolve) => {
        setTimeout(() => options?.onSentence?.("Ya lo tengo."), firstAt);
        setTimeout(() => resolve("Ya lo tengo."), doneAt);
      }),
  );
  const chat = { send, isThinking: false, appendAssistantMessage: vi.fn(), abort: vi.fn() } as unknown as ChatHookResult;
  const order: string[] = [];
  const speakFiller = vi.fn(() => {
    order.push("espera");
    return true;
  });
  const enqueueSpeak = vi.fn(async (text: string) => {
    order.push(`dice: ${text}`);
  });
  const playCue = vi.fn((url: string) => {
    order.push(`suena: ${url}`);
  });
  const voice = {
    state: "idle",
    enqueueSpeak,
    speakFiller,
    playCue,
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
  return { ...hook, speakFiller, enqueueSpeak, playCue, order, chat, voice };
}

async function turn(result: ReturnType<typeof build>["result"], doneAt: number, speakReply = true, said = "¿qué opinás?") {
  await act(async () => {
    const pending = result.current.runTurn(said, { speakReply });
    await vi.advanceTimersByTimeAsync(doneAt + 10);
    await pending;
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("frases de espera mientras piensa", () => {
  it("si la primera oración tarda, dice una frase de espera y la respuesta va detrás", async () => {
    const { result, speakFiller, enqueueSpeak } = build(THINKING_FILLER_DELAY_MS + 2000, THINKING_FILLER_DELAY_MS + 2500);
    await turn(result, THINKING_FILLER_DELAY_MS + 2500);

    expect(speakFiller).toHaveBeenCalledTimes(1);
    expect(enqueueSpeak).toHaveBeenCalledWith("Ya lo tengo.", { private: false });
  });

  it("si contesta rápido, no hay frase de espera", async () => {
    const { result, speakFiller } = build(300, THINKING_FILLER_DELAY_MS + 3000);
    await turn(result, THINKING_FILLER_DELAY_MS + 3000);

    expect(speakFiller).not.toHaveBeenCalled();
  });

  it("si no va a hablar la respuesta, tampoco la frase de espera", async () => {
    const { result, speakFiller } = build(THINKING_FILLER_DELAY_MS + 2000, THINKING_FILLER_DELAY_MS + 2500);
    await turn(result, THINKING_FILLER_DELAY_MS + 2500, false);

    expect(speakFiller).not.toHaveBeenCalled();
  });

  it("terminado el turno no queda una frase de espera pendiente", async () => {
    const { result, speakFiller } = build(100, 200);
    await turn(result, 200);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(THINKING_FILLER_DELAY_MS * 2);
    });

    expect(speakFiller).not.toHaveBeenCalled();
  });

  it("apenas entra lo que dijiste suena el ruidito de procesar, antes de la espera y de la respuesta", async () => {
    const { result, order } = build(THINKING_FILLER_DELAY_MS + 2000, THINKING_FILLER_DELAY_MS + 2500);
    await turn(result, THINKING_FILLER_DELAY_MS + 2500);

    expect(order.slice(1)).toEqual(["espera", "dice: Ya lo tengo."]);
    expect(PROCESSING_CUE_URLS.map((url) => `suena: ${url}`)).toContain(order[0]);
  });

  it("si no va a hablar la respuesta, tampoco hace el ruidito", async () => {
    const { result, playCue } = build(300, 400);
    await turn(result, 400, false);

    expect(playCue).not.toHaveBeenCalled();
  });

  it("a un saludo no le dice frase de espera aunque tarde: alcanza con el ruidito", async () => {
    const { result, speakFiller, playCue } = build(THINKING_FILLER_DELAY_MS + 2000, THINKING_FILLER_DELAY_MS + 2500);
    await turn(result, THINKING_FILLER_DELAY_MS + 2500, true, "Hola.");

    expect(speakFiller).not.toHaveBeenCalled();
    expect(playCue).toHaveBeenCalledTimes(1);
  });

  it("la frase de espera va según lo que pediste", async () => {
    const { result, speakFiller } = build(THINKING_FILLER_DELAY_MS + 2000, THINKING_FILLER_DELAY_MS + 2500);
    await turn(result, THINKING_FILLER_DELAY_MS + 2500, true, "Buscá el clima de mañana");

    expect(speakFiller).toHaveBeenCalledWith(expect.objectContaining({ kind: "search" }));
  });
});

describe("cortar a Daimon tocando los ojos", () => {
  it("calla la voz, frena lo que falta de la respuesta y no vuelve a escuchar", async () => {
    const { result, chat, voice } = build(5000, 6000);
    (chat as { isThinking: boolean }).isThinking = true;
    act(() => result.current.handleVoiceToggle());
    vi.mocked(voice.startListening).mockClear();

    act(() => result.current.handleInterruptSpeech());

    expect(voice.cancelSpeech).toHaveBeenCalledTimes(1);
    expect(chat.abort).toHaveBeenCalledTimes(1);
    expect(voice.startListening).not.toHaveBeenCalled();
  });
});
