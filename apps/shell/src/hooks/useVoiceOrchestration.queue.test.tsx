// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useVoiceOrchestration } from "./useVoiceOrchestration";
import { createLiveFrameStore } from "../app/shell/liveScreenFrame";
import type { ChatHookResult } from "./useChat";
import type { PwaApi } from "./usePwa";
import type { VoiceHookResult, VoiceUtterance } from "./useVoiceTypes";

/**
 * Prueba de Lucas del 22/12: dijo una segunda frase mientras Daimon pensaba la primera y se
 * perdió, porque el ruido de después («E… Ichón») la pisó y fue lo único que se mandó. Y al
 * cerrar la pantallita Daimon siguió hablando.
 */
function build() {
  const send = vi.fn(async (_text: string) => "Respuesta.");
  const abort = vi.fn();
  const makeChat = (isThinking: boolean) =>
    ({ send, abort, isThinking, appendAssistantMessage: vi.fn() }) as unknown as ChatHookResult;
  const cancelSpeech = vi.fn();
  const stopListening = vi.fn();
  const spoken = vi.fn(async () => {});
  const startListening = vi.fn();
  const makeVoice = (utterance: VoiceUtterance | null, state = "idle") =>
    ({
      state,
      canBargeIn: true,
      enqueueSpeak: spoken,
      awaitSpeechQueue: vi.fn(async () => {}),
      startListening,
      stopListening,
      cancelSpeech,
      utterance,
    }) as unknown as VoiceHookResult;
  const pwa = { acquireWakeLock: vi.fn(async () => true), releaseWakeLock: vi.fn(async () => {}) } as unknown as PwaApi;
  const liveFrames = createLiveFrameStore();
  const hook = renderHook(
    ({ voice, chat }: { voice: VoiceHookResult; chat: ChatHookResult }) =>
      useVoiceOrchestration({ chat, voice, pwa, settingsOpen: false, setActiveView: vi.fn(), liveFrames }),
    { initialProps: { voice: makeVoice(null), chat: makeChat(false) } },
  );
  const step = async (utterance: VoiceUtterance | null, thinking: boolean, state = "idle") => {
    await act(async () => {
      hook.rerender({ voice: makeVoice(utterance, state), chat: makeChat(thinking) });
    });
  };
  return { ...hook, send, abort, cancelSpeech, stopListening, startListening, spoken, step };
}

afterEach(cleanup);

describe("lo que se dice mientras Daimon piensa", () => {
  it("se junta y sale entero en el próximo mensaje, sin que la última frase pise a las anteriores", async () => {
    const { result, send, step } = build();
    act(() => result.current.handleVoiceToggle());

    await step({ id: 1, text: "buscá videos" }, false);
    expect(send).toHaveBeenCalledTimes(1);

    // Daimon piensa: llegan dos frases más.
    await step({ id: 1, text: "buscá videos" }, true);
    await step({ id: 2, text: "y también de gatos" }, true);
    await step({ id: 3, text: "de los graciosos" }, true);
    expect(send).toHaveBeenCalledTimes(1);

    // Termina de pensar: sale todo junto, una sola vez.
    await step({ id: 3, text: "de los graciosos" }, false);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]?.[0]).toBe("y también de gatos de los graciosos");

    await step({ id: 3, text: "de los graciosos" }, false);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("apagar la voz tira lo que quedó en espera: al volver no manda frases viejas", async () => {
    const { result, send, step } = build();
    act(() => result.current.handleVoiceToggle());
    await step({ id: 1, text: "hola" }, false);
    await step({ id: 2, text: "otra cosa" }, true);

    act(() => result.current.handleVoiceToggle());
    await step({ id: 2, text: "otra cosa" }, false);
    act(() => result.current.handleVoiceToggle());
    await step({ id: 2, text: "otra cosa" }, false);

    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("cerrar la pantallita de la voz", () => {
  it("calla a Daimon y frena la respuesta que viene llegando", async () => {
    const { result, step, cancelSpeech, abort, stopListening } = build();
    act(() => result.current.handleVoiceToggle());
    await step({ id: 1, text: "contame algo largo" }, true, "speaking");

    act(() => result.current.handleVoiceToggle());

    expect(result.current.voiceMode).toBe(false);
    expect(stopListening).toHaveBeenCalled();
    expect(cancelSpeech).toHaveBeenCalled();
    expect(abort).toHaveBeenCalled();
  });
});

/** Prueba de Lucas del 22/12, 22:11: la segunda frase salió 0,1 s después de llegar la respuesta, antes de que sonara. */
describe("entre que llega la respuesta y que empieza a sonar", () => {
  it("lo que se dijo espera: la voz se está preparando y mandarlo arrancaba otro turno encima", async () => {
    const { result, send, step } = build();
    act(() => result.current.handleVoiceToggle());
    await step({ id: 1, text: "hola" }, false);
    await step({ id: 2, text: "me escuchás bien" }, true);

    await step({ id: 2, text: "me escuchás bien" }, false, "thinking");
    await step({ id: 2, text: "me escuchás bien" }, false, "speaking");
    expect(send).toHaveBeenCalledTimes(1);

    await step({ id: 2, text: "me escuchás bien" }, false, "idle");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("tampoco sale mientras el turno anterior no terminó, aunque el chat ya no figure pensando", async () => {
    const { result, send, step } = build();
    let answer: (text: string) => void = () => {};
    send.mockImplementationOnce(() => new Promise<string>((resolve) => { answer = resolve; }));
    act(() => result.current.handleVoiceToggle());
    await step({ id: 1, text: "hola" }, false);
    await step({ id: 2, text: "me escuchás bien" }, false);
    expect(send).toHaveBeenCalledTimes(1);

    await act(async () => { answer("Sí."); });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]?.[0]).toBe("me escuchás bien");
  });
});

describe("el stop", () => {
  it("para de verdad: lo que estaba en espera no arranca otro turno", async () => {
    const { result, send, step, cancelSpeech, abort } = build();
    act(() => result.current.handleVoiceToggle());
    await step({ id: 1, text: "contame algo" }, false);
    await step({ id: 2, text: "no te entiendes" }, true, "speaking");

    act(() => result.current.handleInterruptSpeech());
    await step({ id: 2, text: "no te entiendes" }, false);

    expect(cancelSpeech).toHaveBeenCalled();
    expect(abort).toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);

    // Prendida otra vez, sale sólo lo nuevo.
    act(() => result.current.handleVoiceToggle());
    await step({ id: 3, text: "ahora sí" }, false);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]?.[0]).toBe("ahora sí");
  });

  // Prueba de Lucas del 23/12: «no corta el chat avanzado con stop». Callaba la voz y dejaba el
  // micrófono abierto: 14 s después lo que se oía arrancaba otro turno.
  it("cierra la voz avanzada: lo que se oiga después no le llega a Daimon", async () => {
    const { result, send, step, stopListening } = build();
    act(() => result.current.handleVoiceToggle());
    await step({ id: 1, text: "contame algo" }, false);
    await step({ id: 1, text: "contame algo" }, false, "speaking");

    act(() => result.current.handleInterruptSpeech());
    expect(result.current.voiceMode).toBe(false);
    // Lo que estabas diciendo a medias tampoco se transcribe.
    expect(stopListening).toHaveBeenLastCalledWith({ discard: true });

    await step({ id: 2, text: "ruido de la sala" }, false);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("el turno que se frenó no vuelve a abrir el micrófono al terminar", async () => {
    const { result, send, abort, step, startListening } = build();
    let answer: (text: string) => void = () => {};
    send.mockImplementationOnce(() => new Promise<string>((resolve) => { answer = resolve; }));
    // En la app cortar el chat termina el turno en el acto, antes de que React vuelva a dibujar.
    abort.mockImplementation(() => answer(""));
    act(() => result.current.handleVoiceToggle());
    await step({ id: 1, text: "contame algo" }, false);
    await step({ id: 1, text: "contame algo" }, true);
    startListening.mockClear();

    await act(async () => {
      result.current.handleInterruptSpeech();
      for (let i = 0; i < 20; i++) await Promise.resolve();
    });
    expect(startListening).not.toHaveBeenCalled();
  });

  it("lo que llegue después del turno frenado no se dice", async () => {
    const { result, send, step, spoken } = build();
    let answer: (text: string) => void = () => {};
    send.mockImplementationOnce(() => new Promise<string>((resolve) => { answer = resolve; }));
    act(() => result.current.handleVoiceToggle());
    await step({ id: 1, text: "contame algo" }, false);

    act(() => result.current.handleInterruptSpeech());
    await act(async () => { answer("Había una vez."); });

    expect(spoken).not.toHaveBeenCalled();
  });
});
