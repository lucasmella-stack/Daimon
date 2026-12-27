// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

import { useVoiceOrchestration } from "./useVoiceOrchestration";
import { createLiveFrameStore, type LiveFrameStore } from "../app/shell/liveScreenFrame";
import type { ChatHookResult } from "./useChat";
import type { PwaApi } from "./usePwa";
import type { VoiceHookResult } from "./useVoiceTypes";

/**
 * "Ver pantalla en vivo" (`realtimeActive`) era un booleano SIN NADA atrás: solo
 * cambiaba un ícono. Este archivo prueba lo que reemplaza esa cáscara: un
 * MediaStream real que se mantiene abierto (no vuelve a pedir permiso en cada
 * turno) y le saca una foto FRESCA a cada mensaje mientras está activo.
 */

const FAKE_FRAME = "ZmFrZS1mcmFtZQ=="; // "fake-frame" en base64

function mockScreenCapture() {
  const stop = vi.fn();
  const endedListeners: Array<() => void> = [];
  const track = {
    stop,
    addEventListener: (event: string, cb: () => void) => {
      if (event === "ended") endedListeners.push(cb);
    },
  };
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [track],
  } as unknown as MediaStream;

  const getDisplayMedia = vi.fn(async () => stream);
  vi.stubGlobal("navigator", {
    ...navigator,
    mediaDevices: { getDisplayMedia },
  });

  // jsdom no implementa reproducción de video ni canvas 2D: se mockean las
  // piezas mínimas que grabFrame() necesita para completar sin explotar.
  vi.spyOn(HTMLVideoElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
    `data:image/png;base64,${FAKE_FRAME}`,
  );

  return { getDisplayMedia, stop, fireEnded: () => endedListeners.forEach((cb) => cb()) };
}

type ChatSendMock = ReturnType<
  typeof vi.fn<(text: string, opts?: Record<string, unknown>) => Promise<string>>
>;

function buildOrchestration(
  chatSend: ChatSendMock,
  appendAssistantMessage = vi.fn(),
  liveFrames: LiveFrameStore = createLiveFrameStore(),
) {
  const chat = {
    send: chatSend,
    isThinking: false,
    appendAssistantMessage,
  } as unknown as ChatHookResult;
  const voice = {
    state: "idle",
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
      liveFrames,
    }),
  );
  return { ...hook, voice, pwa };
}

describe("toggleRealtimeScreen: mantiene UN stream vivo, no repide permiso", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("primer toggle pide permiso UNA vez y activa el estado", async () => {
    const { getDisplayMedia } = mockScreenCapture();
    const { result } = buildOrchestration(vi.fn(async (_text: string, _opts?: Record<string, unknown>) => "ok"));

    expect(result.current.realtimeActive).toBe(false);
    await act(async () => {
      await result.current.toggleRealtimeScreen();
    });

    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
    expect(result.current.realtimeActive).toBe(true);
  });

  it("segundo toggle NO vuelve a pedir permiso — para el stream ya abierto", async () => {
    const { getDisplayMedia, stop } = mockScreenCapture();
    const { result } = buildOrchestration(vi.fn(async (_text: string, _opts?: Record<string, unknown>) => "ok"));

    await act(async () => {
      await result.current.toggleRealtimeScreen();
    });
    await act(async () => {
      await result.current.toggleRealtimeScreen();
    });

    expect(getDisplayMedia).toHaveBeenCalledTimes(1); // no un segundo pedido de permiso
    expect(stop).toHaveBeenCalled(); // el track se cerró de verdad
    expect(result.current.realtimeActive).toBe(false);
  });

  it('la barra nativa de "dejar de compartir" del navegador también apaga el estado', async () => {
    const { fireEnded } = mockScreenCapture();
    const { result } = buildOrchestration(vi.fn(async (_text: string, _opts?: Record<string, unknown>) => "ok"));

    await act(async () => {
      await result.current.toggleRealtimeScreen();
    });
    expect(result.current.realtimeActive).toBe(true);

    act(() => fireEnded());
    expect(result.current.realtimeActive).toBe(false);
  });
});

describe("runTurn adjunta un frame FRESCO cuando el live está activo", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("manda `image` cuando hay un stream en vivo", async () => {
    mockScreenCapture();
    const send = vi.fn(async (_text: string, _opts?: Record<string, unknown>) => "listo");
    const { result } = buildOrchestration(send);

    await act(async () => {
      await result.current.toggleRealtimeScreen();
    });
    await act(async () => {
      await result.current.runTurn("qué ves en pantalla?");
    });

    expect(send).toHaveBeenLastCalledWith(
      "qué ves en pantalla?",
      expect.objectContaining({ image: FAKE_FRAME }),
    );
  });

  it("NO manda `image` cuando el live está apagado (comportamiento de siempre)", async () => {
    mockScreenCapture();
    const send = vi.fn(async (_text: string, _opts?: Record<string, unknown>) => "listo");
    const { result } = buildOrchestration(send);

    await act(async () => {
      await result.current.runTurn("hola");
    });

    const call = send.mock.calls[0];
    if (!call) throw new Error("expected chat.send to have been called");
    const [, opts] = call as [string, Record<string, unknown> | undefined];
    expect(opts?.image).toBeUndefined();
  });
});

describe("runTurn con algo señalado en la pantallita", () => {
  afterEach(cleanup);

  it("tu mensaje lleva lo que le señalaste", async () => {
    const liveFrames = createLiveFrameStore();
    liveFrames.point("CUADRO-EXTERNO");
    const send = vi.fn(async (_text: string, _opts?: Record<string, unknown>) => "listo");
    const { result } = buildOrchestration(send, vi.fn(), liveFrames);

    await act(async () => {
      await result.current.runTurn("¿qué ves?");
    });

    expect(send).toHaveBeenLastCalledWith(
      "¿qué ves?",
      expect.objectContaining({ image: "CUADRO-EXTERNO", imageMime: "jpeg" }),
    );
  });

  // "Señalar": lo apuntado es de ESE mensaje. Si quedara pegado, cada mensaje
  // siguiente mandaría la misma captura vieja al modelo.
  it("lo que señalaste viaja con tu próximo mensaje, y con el siguiente ya no", async () => {
    const liveFrames = createLiveFrameStore();
    liveFrames.point("LO-SEÑALADO");
    const send = vi.fn(async (_text: string, _opts?: Record<string, unknown>) => "listo");
    const { result } = buildOrchestration(send, vi.fn(), liveFrames);

    await act(async () => {
      await result.current.runTurn("¿qué es esto?");
    });
    expect(send).toHaveBeenLastCalledWith("¿qué es esto?", expect.objectContaining({ image: "LO-SEÑALADO", imageMime: "jpeg" }));

    await act(async () => {
      await result.current.runTurn("gracias");
    });
    expect(send.mock.calls[1]![1] ?? {}).not.toHaveProperty("image");
  });
});

describe("runTurn: un fallo o una respuesta vacía avisan, no dejan el mic escuchando en silencio", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("un chat.send que tira error NO cuelga la promise y avisa por texto y voz", async () => {
    const send = vi.fn(async () => {
      throw new Error("backend caído");
    });
    const appendAssistantMessage = vi.fn();
    const { result } = buildOrchestration(send, appendAssistantMessage);

    // Antes: sin catch en runTurn, esto rechazaba la promise sin que nadie la
    // escuchara (el voice-loop la llama con `void runTurn(...)`) -- acá se
    // verifica DIRECTAMENTE que runTurn ya no propaga el rechazo.
    const reply = await result.current.runTurn("hola", { speakReply: true, resumeListening: true });

    expect(reply).toBe("");
    expect(appendAssistantMessage).toHaveBeenCalledWith(expect.stringMatching(/error/i));
  });

  it("una respuesta vacía del backend también avisa, en vez de no hacer nada", async () => {
    const send = vi.fn(async () => "");
    const appendAssistantMessage = vi.fn();
    const { result } = buildOrchestration(send, appendAssistantMessage);

    await result.current.runTurn("hola", { speakReply: true, resumeListening: true });

    expect(appendAssistantMessage).toHaveBeenCalledWith(expect.stringMatching(/no me llegó/i));
  });

  it("el mic se reactiva igual después de un error (no queda trabado)", async () => {
    const send = vi.fn(async () => {
      throw new Error("backend caído");
    });
    const { result, voice } = buildOrchestration(send);

    // resumeListening solo aplica si voiceMode está activo.
    await act(async () => {
      result.current.handleVoiceToggle();
    });
    vi.mocked(voice.startListening).mockClear(); // descarta la llamada de handleVoiceToggle

    await result.current.runTurn("hola", { speakReply: true, resumeListening: true });

    expect(voice.startListening).toHaveBeenCalled();
  });
});

describe("sin getDisplayMedia (Android WebView): avisa, no falla en silencio", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("handleCaptureScreen avisa en el chat en vez de no hacer nada", async () => {
    vi.stubGlobal("navigator", { ...navigator, mediaDevices: {} }); // sin getDisplayMedia
    const appendAssistantMessage = vi.fn();
    const { result } = buildOrchestration(
      vi.fn(async (_t: string, _o?: Record<string, unknown>) => "ok"),
      appendAssistantMessage,
    );

    await act(async () => {
      await result.current.handleCaptureScreen();
    });

    expect(appendAssistantMessage).toHaveBeenCalledTimes(1);
    expect(appendAssistantMessage.mock.calls[0]?.[0]).toMatch(/no puedo ver tu pantalla/i);
  });

  it("toggleRealtimeScreen avisa en el chat, sin quedar 'activo' fingiendo que anda", async () => {
    vi.stubGlobal("navigator", { ...navigator, mediaDevices: {} });
    const appendAssistantMessage = vi.fn();
    const { result } = buildOrchestration(
      vi.fn(async (_t: string, _o?: Record<string, unknown>) => "ok"),
      appendAssistantMessage,
    );

    await act(async () => {
      await result.current.toggleRealtimeScreen();
    });

    expect(appendAssistantMessage).toHaveBeenCalledTimes(1);
    expect(result.current.realtimeActive).toBe(false);
  });
});
