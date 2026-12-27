// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useVoiceOrchestration } from "./useVoiceOrchestration";
import { createLiveFrameStore } from "../app/shell/liveScreenFrame";
import type { ChatHookResult } from "./useChat";
import type { PwaApi } from "./usePwa";
import type { VoiceHookResult } from "./useVoiceTypes";

function build() {
  const send = vi.fn(async () => "Respuesta del chat.");
  const appendAssistantMessage = vi.fn();
  const chat = { send, isThinking: false, appendAssistantMessage } as unknown as ChatHookResult;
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
  return { ...hook, send, appendAssistantMessage, enqueueSpeak };
}

afterEach(() => {
  cleanup();
});

describe("la voz desviada a otra charla", () => {
  it("con un destino puesto, el turno va ahí y se dice su respuesta sin el código", async () => {
    const { result, send, enqueueSpeak } = build();
    const target = vi.fn(async () => "Listo. ```js\nconsole.log(1)\n``` Ya está.");
    act(() => result.current.setVoiceTarget(target));

    await act(async () => {
      await result.current.runTurn("¿qué hay hoy?", { speakReply: true, voiceLoop: true });
    });

    expect(target).toHaveBeenCalledWith("¿qué hay hoy?");
    expect(send).not.toHaveBeenCalled();
    expect(enqueueSpeak).toHaveBeenCalledWith("Listo. Ya está.", { private: true });
  });

  it("una respuesta larga se dice oración por oración, en orden, como en el chat", async () => {
    const { result, enqueueSpeak } = build();
    act(() =>
      result.current.setVoiceTarget(async () => "Mañana tenés dentista a las diez. Después la reunión con Nacho en la oficina."),
    );

    await act(async () => {
      await result.current.runTurn("¿qué tengo?", { speakReply: true, voiceLoop: true });
    });

    expect(enqueueSpeak.mock.calls).toEqual([
      ["Mañana tenés dentista a las diez.", { private: true }],
      ["Después la reunión con Nacho en la oficina.", { private: true }],
    ]);
  });

  it("si el bot no contestó lo dice; si salió junto con otro mensaje, se calla", async () => {
    const { result, enqueueSpeak } = build();
    const target = vi.fn(async (): Promise<string | null> => "");
    act(() => result.current.setVoiceTarget(target));

    await act(async () => {
      await result.current.runTurn("hola", { speakReply: true, voiceLoop: true });
    });
    expect(enqueueSpeak).toHaveBeenCalledWith("No me llegó una respuesta esa vez. ¿Podés repetir?", { private: true });

    enqueueSpeak.mockClear();
    target.mockResolvedValueOnce(null);
    await act(async () => {
      await result.current.runTurn("y además", { speakReply: true, voiceLoop: true });
    });
    expect(enqueueSpeak).not.toHaveBeenCalled();
  });

  it("si el destino falla, avisa por voz pero no escribe en el chat principal", async () => {
    const { result, appendAssistantMessage, enqueueSpeak } = build();
    act(() => result.current.setVoiceTarget(async () => Promise.reject(new Error("caído"))));

    await act(async () => {
      await result.current.runTurn("hola", { speakReply: true, voiceLoop: true });
    });

    expect(appendAssistantMessage).not.toHaveBeenCalled();
    expect(enqueueSpeak).toHaveBeenCalledWith("Hubo un error respondiendo esa vez. ¿Podés repetir?");
  });

  it("sólo desvía la voz avanzada: la pantallita, una tarea o Alt+Z siguen yendo al chat", async () => {
    const { result, send } = build();
    const target = vi.fn(async () => "del bot");
    act(() => result.current.setVoiceTarget(target));

    await act(async () => {
      await result.current.runTurn("desde la pantallita", { speakReply: true });
    });

    expect(target).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("un turno desviado no deja tapada la respuesta escrita del chat", async () => {
    const { result } = build();
    act(() => result.current.setVoiceTarget(async () => "del bot"));

    await act(async () => {
      await result.current.runTurn("hola", { speakReply: true, voiceLoop: true });
    });

    expect(result.current.liveReplyReleased).toBe(true);
  });

  it("al sacarlo, la voz vuelve al chat", async () => {
    const { result, send } = build();
    const target = vi.fn(async () => "del bot");
    act(() => result.current.setVoiceTarget(target));
    act(() => result.current.setVoiceTarget(null));

    await act(async () => {
      await result.current.runTurn("hola", { speakReply: false, voiceLoop: true });
    });

    expect(target).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("la voz avanzada con una charla de bot abierta", () => {
  it("lo que la persona dice va al bot, no al chat principal", async () => {
    let voice = {
      state: "idle",
      enqueueSpeak: vi.fn(async () => {}),
      awaitSpeechQueue: vi.fn(async () => {}),
      startListening: vi.fn(async () => true),
      stopListening: vi.fn(),
      cancelSpeech: vi.fn(),
      utterance: null as { id: number; text: string } | null,
    };
    const send = vi.fn(async () => "del chat");
    const chat = { send, isThinking: false, appendAssistantMessage: vi.fn() } as unknown as ChatHookResult;
    const pwa = { acquireWakeLock: vi.fn(async () => true), releaseWakeLock: vi.fn(async () => {}) } as unknown as PwaApi;
    const hook = renderHook(
      ({ v }) =>
        useVoiceOrchestration({
          chat,
          voice: v as unknown as VoiceHookResult,
          pwa,
          settingsOpen: false,
          setActiveView: vi.fn(),
          liveFrames: createLiveFrameStore(),
        }),
      { initialProps: { v: voice } },
    );
    const target = vi.fn(async () => "Del bot.");
    act(() => hook.result.current.setVoiceTarget(target));
    act(() => hook.result.current.handleVoiceToggle());

    await act(async () => {
      voice = { ...voice, utterance: { id: 1, text: "¿qué tengo mañana?" } };
      hook.rerender({ v: voice });
    });

    await vi.waitFor(() => expect(target).toHaveBeenCalledWith("¿qué tengo mañana?"));
    expect(send).not.toHaveBeenCalled();
  });
});
