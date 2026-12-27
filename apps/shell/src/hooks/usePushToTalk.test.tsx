// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setDesktopScreenOverlayActive, whenDesktopScreenOut } from "../app/desktopScreenOverlay";
import { captureShortcuts } from "../app/shortcutCapture";
import { usePushToTalk, type PushToTalkSurface } from "./usePushToTalk";

vi.mock("../app/desktopScreenOverlay", () => ({
  setDesktopScreenOverlayActive: vi.fn(async () => {}),
  whenDesktopScreenOut: vi.fn(async () => {}),
}));

afterEach(() => {
  cleanup();
  vi.mocked(setDesktopScreenOverlayActive).mockReset().mockImplementation(async () => {});
  vi.mocked(whenDesktopScreenOut).mockReset().mockImplementation(async () => {});
});

/** Una voz de mentira: guarda a quién avisarle y deja resolver el corte a mano. */
function fakeVoice() {
  const listeners = new Set<(text: string) => void>();
  let settle: () => void = () => {};
  return {
    startListening: vi.fn(),
    stopListening: vi.fn(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    ),
    subscribeTranscripts: (listener: (text: string) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    hear: (text: string) => listeners.forEach((listener) => listener(text)),
    finishStopping: () => settle(),
    listening: () => listeners.size,
  };
}

function setup(over: Partial<PushToTalkSurface> = {}) {
  const voice = fakeVoice();
  const surface: PushToTalkSurface = {
    voiceMode: false,
    dictationMode: false,
    screenShareMode: true,
    setScreenShareMode: vi.fn(),
    runTurn: vi.fn(async () => ""),
    ...over,
  };
  const onSpoken = surface.runTurn;
  renderHook(() => usePushToTalk(voice, surface));
  const shortcut = (detail: string) =>
    act(() => {
      window.dispatchEvent(new CustomEvent("daimon-shortcut", { detail }));
    });
  const release = async () => {
    shortcut("talk-end");
    await act(async () => {
      voice.finishStopping();
      await Promise.resolve();
    });
  };
  return { voice, surface, onSpoken, shortcut, release };
}

describe("usePushToTalk", () => {
  it("al apretar abre el micrófono y al soltar manda lo dicho en un solo mensaje", async () => {
    const { voice, onSpoken, shortcut, release } = setup();

    shortcut("talk-start");
    expect(voice.startListening).toHaveBeenCalledTimes(1);
    voice.hear("mirá esto");
    voice.hear("y decime qué falla");
    expect(onSpoken).not.toHaveBeenCalled();

    await release();

    expect(voice.stopListening).toHaveBeenCalledTimes(1);
    expect(onSpoken).toHaveBeenCalledTimes(1);
    expect(onSpoken).toHaveBeenCalledWith("mirá esto y decime qué falla", { speakReply: true });
  });

  // «si elijo por voz me contesta hablando en sonido y si elijo por escrito con la ventana de chat».
  it("con el acompañante en escrito, lo dicho va a la caja de la pantallita y no se contesta hablando", async () => {
    const onScreenChat = vi.fn();
    window.addEventListener("daimon-screen-chat", onScreenChat);
    const { voice, surface, shortcut, release } = setup({ writtenReply: true });

    shortcut("talk-start");
    voice.hear("hola");
    await release();
    window.removeEventListener("daimon-screen-chat", onScreenChat);

    expect(surface.runTurn).not.toHaveBeenCalled();
    expect(onScreenChat).toHaveBeenCalledTimes(1);
    expect((onScreenChat.mock.calls[0]![0] as CustomEvent<string>).detail).toBe("hola");
  });

  it("con el acompañante por voz, lo hablado se contesta hablando", async () => {
    const onScreenChat = vi.fn();
    window.addEventListener("daimon-screen-chat", onScreenChat);
    const { voice, surface, shortcut, release } = setup();

    shortcut("talk-start");
    voice.hear("hola");
    await release();
    window.removeEventListener("daimon-screen-chat", onScreenChat);

    expect(surface.runTurn).toHaveBeenCalledWith("hola", { speakReply: true });
    expect(onScreenChat).not.toHaveBeenCalled();
  });

  it("espera a la última frase: no manda hasta que el micrófono terminó de transcribir", async () => {
    const { voice, onSpoken, shortcut } = setup();
    shortcut("talk-start");
    shortcut("talk-end");
    expect(onSpoken).not.toHaveBeenCalled();

    voice.hear("la frase que venía en camino");
    await act(async () => {
      voice.finishStopping();
      await Promise.resolve();
    });

    expect(onSpoken).toHaveBeenCalledWith("la frase que venía en camino", { speakReply: true });
  });

  it("con Daimon guardado, lo saca y escucha", () => {
    const { voice, surface, shortcut } = setup({ screenShareMode: false });
    shortcut("talk-start");
    expect(surface.setScreenShareMode).toHaveBeenCalledWith(true);
    expect(voice.startListening).toHaveBeenCalledTimes(1);
  });

  it("cancelar cierra el micrófono y tira lo que se había transcripto", async () => {
    const { voice, onSpoken, shortcut } = setup();
    shortcut("talk-start");
    act(() => voice.hear("esto no va"));
    shortcut("talk-cancel");
    await act(async () => {
      voice.finishStopping();
      await Promise.resolve();
    });
    expect(voice.stopListening).toHaveBeenCalledTimes(1);
    expect(voice.listening()).toBe(0);
    expect(onSpoken).not.toHaveBeenCalled();
  });

  it("un toque sin decir nada no manda ningún mensaje", async () => {
    const { onSpoken, shortcut, release } = setup();
    shortcut("talk-start");
    await release();
    expect(onSpoken).not.toHaveBeenCalled();
  });

  it("lo que se transcribe después de soltar y cerrar no entra en el mensaje siguiente", async () => {
    const { voice, onSpoken, shortcut, release } = setup();
    shortcut("talk-start");
    voice.hear("primero");
    await release();
    voice.hear("eco tardío");
    expect(voice.listening()).toBe(0);

    shortcut("talk-start");
    voice.hear("segundo");
    await release();

    expect(vi.mocked(onSpoken).mock.calls.map(([text]) => text)).toEqual(["primero", "segundo"]);
  });

  it.each([{ voiceMode: true }, { dictationMode: true }])(
    "si el micrófono ya es de otro modo (%o), el atajo no se mete",
    async (busy) => {
      const { voice, onSpoken, shortcut, release } = setup(busy);
      shortcut("talk-start");
      voice.hear("algo");
      await release();
      expect(voice.startListening).not.toHaveBeenCalled();
      expect(voice.stopListening).not.toHaveBeenCalled();
      expect(onSpoken).not.toHaveBeenCalled();
    },
  );

  it("soltar sin haber apretado no hace nada, y apretar dos veces abre el micrófono una sola", async () => {
    const { voice, shortcut, release } = setup();
    await release();
    expect(voice.stopListening).not.toHaveBeenCalled();

    shortcut("talk-start");
    shortcut("talk-start");
    expect(voice.startListening).toHaveBeenCalledTimes(1);
  });

  it("si la app se cierra con la tecla apretada, el micrófono no queda abierto", () => {
    const voice = fakeVoice();
    const surface: PushToTalkSurface = {
      voiceMode: false,
      dictationMode: false,
      screenShareMode: true,
      setScreenShareMode: vi.fn(),
      runTurn: vi.fn(async () => ""),
    };
    const { unmount } = renderHook(() => usePushToTalk(voice, surface));
    act(() => {
      window.dispatchEvent(new CustomEvent("daimon-shortcut", { detail: "talk-start" }));
    });

    unmount();

    expect(voice.stopListening).toHaveBeenCalledTimes(1);
    expect(voice.listening()).toBe(0);
  });
});

describe("usePushToTalk con una pregunta del recorrido abierta (etapa 3 de Ajustes)", () => {
  it("lo dicho va al casillero, no al chat, y Daimon no sale", async () => {
    const onTranscript = vi.fn();
    const release_capture = captureShortcuts({ onTranscript, onWrite: vi.fn() });
    const { voice, onSpoken, surface, shortcut, release } = setup({ screenShareMode: false });

    shortcut("talk-start");
    voice.hear("trabajo en música");
    await release();
    release_capture();

    expect(onTranscript).toHaveBeenCalledWith("trabajo en música");
    expect(onSpoken).not.toHaveBeenCalled();
    expect(surface.setScreenShareMode).not.toHaveBeenCalled();
  });

  it("al cerrar la pregunta, Alt+Z vuelve a mandar al chat", async () => {
    captureShortcuts({ onTranscript: vi.fn(), onWrite: vi.fn() })();
    const { voice, onSpoken, shortcut, release } = setup();

    shortcut("talk-start");
    voice.hear("hola");
    await release();

    expect(onSpoken).toHaveBeenCalledWith("hola", { speakReply: true });
  });
});

/**
 * En la app de escritorio graba la pantallita. La ventana principal está oculta cuando se
 * aprieta Alt+Z, y WebKitGTK no le entrega el micrófono a una ventana oculta: el pedido
 * quedaba frenado hasta que se tocaba Daimon (medido el 17/10: 39 s; desde la pantallita, 32 ms).
 */
describe("usePushToTalk · graba la pantallita", () => {
  function setupRemote(over: Partial<PushToTalkSurface> = {}, handsOn?: (text: string) => Promise<boolean>) {
    let said: (text: string) => void = () => {};
    const remote = {
      start: vi.fn(),
      stop: vi.fn(
        () =>
          new Promise<string>((resolve) => {
            said = resolve;
          }),
      ),
    };
    const voice = fakeVoice();
    const surface: PushToTalkSurface = {
      voiceMode: false,
      dictationMode: false,
      screenShareMode: false,
      setScreenShareMode: vi.fn(),
      runTurn: vi.fn(async () => ""),
      ...over,
    };
    renderHook(() => usePushToTalk(voice, surface, remote, handsOn));
    const shortcut = (detail: string) =>
      act(() => {
        window.dispatchEvent(new CustomEvent("daimon-shortcut", { detail }));
      });
    const release = async (text: string) => {
      shortcut("talk-end");
      await vi.waitFor(() => expect(remote.stop).toHaveBeenCalled());
      await act(async () => {
        said(text);
        await Promise.resolve();
      });
    };
    return { remote, voice, surface, shortcut, release };
  }

  // 27/10: con Daimon guardado, Alt+Z decía "Daimon está guardado: no mira la pantalla". La
  // pantallita arrancaba la estela de voz antes de que el Rust supiera que Daimon había salido
  // (eso lo hace un efecto, después), y el Rust la rechazaba.
  it("con Daimon guardado, la pantallita no arranca hasta que el escritorio sabe que salió", async () => {
    let settle: () => void = () => {};
    vi.mocked(whenDesktopScreenOut).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    );
    const { remote, shortcut } = setupRemote();

    shortcut("talk-start");
    expect(whenDesktopScreenOut).toHaveBeenCalled();
    expect(remote.start).not.toHaveBeenCalled();
    // Una sola fuente de verdad: al escritorio le avisa `useExternalScreenSignals`, no esto.
    expect(setDesktopScreenOverlayActive).not.toHaveBeenCalled();

    await act(async () => {
      settle();
      await Promise.resolve();
    });
    expect(remote.start).toHaveBeenCalledTimes(1);
  });

  it("si suelta antes de que salga, igual corta después de arrancar y manda lo dicho", async () => {
    let settle: () => void = () => {};
    vi.mocked(whenDesktopScreenOut).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    );
    const { remote, surface, shortcut, release } = setupRemote();
    const order: string[] = [];
    remote.start.mockImplementation(() => order.push("start"));
    const stop = remote.stop.getMockImplementation()!;
    remote.stop.mockImplementation(() => {
      order.push("stop");
      return stop();
    });

    shortcut("talk-start");
    const released = release("cerrá esta pestaña");
    expect(remote.stop).not.toHaveBeenCalled();
    settle();
    await released;

    expect(order).toEqual(["start", "stop"]);
    await vi.waitFor(() => expect(surface.runTurn).toHaveBeenCalledWith("cerrá esta pestaña", { speakReply: true }));
  });

  it("con Daimon ya afuera no vuelve a avisar al escritorio: arranca enseguida", () => {
    const { remote, shortcut } = setupRemote({ screenShareMode: true });

    shortcut("talk-start");
    expect(whenDesktopScreenOut).not.toHaveBeenCalled();
    expect(remote.start).toHaveBeenCalledTimes(1);
  });

  it("la ventana principal no pide el micrófono: lo pide la pantallita, y lo dicho va al chat hablando", async () => {
    const { remote, voice, surface, shortcut, release } = setupRemote();

    shortcut("talk-start");
    await vi.waitFor(() => expect(remote.start).toHaveBeenCalledTimes(1));
    expect(voice.startListening).not.toHaveBeenCalled();
    expect(surface.setScreenShareMode).toHaveBeenCalledWith(true);

    await release("probando uno dos tres");

    expect(remote.stop).toHaveBeenCalledTimes(1);
    expect(voice.stopListening).not.toHaveBeenCalled();
    expect(surface.runTurn).toHaveBeenCalledWith("probando uno dos tres", { speakReply: true });
  });

  // Fases 4–5 del acompañante: "cerrá esta pestaña" con las manos prendidas lo hace Daimon.
  // Lucas (19/12): la ✕ del acompañante mandaba lo que se estaba grabando. Cancelar corta y tira.
  it("cancelar corta la pantallita y no manda nada de lo dicho", async () => {
    const { remote, surface, shortcut } = setupRemote({ screenShareMode: true });
    shortcut("talk-start");
    shortcut("talk-cancel");
    await vi.waitFor(() => expect(remote.stop).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });
    expect(surface.runTurn).not.toHaveBeenCalled();
    shortcut("talk-end");
    expect(remote.stop).toHaveBeenCalledTimes(1);
  });

  it("lo dicho pasa primero por las manos: si las tomaron, no va al chat", async () => {
    const handsOn = vi.fn(async () => true);
    const { surface, shortcut, release } = setupRemote({}, handsOn);

    shortcut("talk-start");
    await release("cerrá esta pestaña");

    await vi.waitFor(() => expect(handsOn).toHaveBeenCalledWith("cerrá esta pestaña"));
    expect(surface.runTurn).not.toHaveBeenCalled();
  });

  it("si no era una orden, lo dicho va al chat como siempre", async () => {
    const handsOn = vi.fn(async () => false);
    const { surface, shortcut, release } = setupRemote({}, handsOn);

    shortcut("talk-start");
    await release("¿qué es esto?");

    await vi.waitFor(() => expect(surface.runTurn).toHaveBeenCalledWith("¿qué es esto?", { speakReply: true }));
  });

  it("sin nada dicho no manda nada", async () => {
    const { surface, shortcut, release } = setupRemote();

    shortcut("talk-start");
    await release("   ");

    expect(surface.runTurn).not.toHaveBeenCalled();
  });

  it("con una pregunta de Ajustes abierta graba la principal, que está a la vista; la pantallita no sale", async () => {
    const onTranscript = vi.fn();
    const releaseCapture = captureShortcuts({ onTranscript, onWrite: vi.fn() });
    const { remote, voice, surface, shortcut } = setupRemote();

    shortcut("talk-start");
    expect(remote.start).not.toHaveBeenCalled();
    expect(voice.startListening).toHaveBeenCalledTimes(1);
    voice.hear("soy músico");
    shortcut("talk-end");
    await act(async () => {
      voice.finishStopping();
      await Promise.resolve();
    });
    releaseCapture();

    expect(remote.stop).not.toHaveBeenCalled();
    expect(onTranscript).toHaveBeenCalledWith("soy músico");
    expect(surface.runTurn).not.toHaveBeenCalled();
    expect(surface.setScreenShareMode).not.toHaveBeenCalled();
  });
});
