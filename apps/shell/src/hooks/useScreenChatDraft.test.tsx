// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

const events = vi.hoisted(() => ({ handlers: new Map<string, (event: { payload: unknown }) => void>() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    events.handlers.set(name, handler);
    return () => events.handlers.delete(name);
  }),
}));
vi.mock("../components/screenoverlay/screenWindow", () => ({
  sendScreenChat: vi.fn(async () => true),
}));
// El transcriptor de la pantallita: se guardan los callbacks para hacer de micrófono.
const stt = vi.hoisted(() => ({
  opens: true,
  instances: [] as Array<{ callbacks: Record<string, (...args: unknown[]) => void>; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }>,
}));
function micOf(index = 0) {
  const instance = stt.instances[index];
  if (!instance) throw new Error("la pantallita no abrió su micrófono");
  return { ...instance, say: (name: string, ...args: unknown[]) => instance.callbacks[name]?.(...args) };
}
vi.mock("../voice/WhisperSTT", () => ({
  WhisperSTT: vi.fn(function (this: unknown, callbacks: Record<string, (...args: unknown[]) => void>) {
    const instance = { callbacks, start: vi.fn(async () => stt.opens), stop: vi.fn(async () => undefined) };
    stt.instances.push(instance);
    return instance;
  }),
}));
vi.mock("../voice/sttRoute", () => ({
  loadSttRoute: vi.fn(async () => {}),
  sttBaseUrl: () => "http://whisper.test",
  sttHeaders: () => undefined,
  sttIsCloud: () => false,
}));

import { useScreenChatDraft } from "./useScreenChatDraft";

afterEach(() => {
  cleanup();
  events.handlers.clear();
  stt.instances.length = 0;
  stt.opens = true;
});

describe("useScreenChatDraft: si el micrófono no anda", () => {
  it("lo dice en la burbuja en vez de quedarse prendido sin escribir nada", async () => {
    const { result } = renderHook(() => useScreenChatDraft());
    await act(async () => {
      await result.current.dictate();
    });
    act(() => micOf().say("onError", "Falta el oído."));
    expect(result.current.answer).toBe("Falta el oído.");
  });
});

describe("useScreenChatDraft: mientras Daimon piensa", () => {
  it("al enviar queda esperando la respuesta, y al llegar deja de esperar", async () => {
    const { result } = renderHook(() => useScreenChatDraft());
    act(() => result.current.setDraft("¿qué hora es?"));
    await act(async () => {
      await result.current.send();
    });
    expect(result.current.waiting).toBe(true);
    expect(result.current.draft).toBe("");

    act(() => events.handlers.get("daimon-screen-answer")?.({ payload: { text: "Las 10." } }));
    expect(result.current.waiting).toBe(false);
    expect(result.current.answer).toBe("Las 10.");
  });

  it("cerrar el panel deja de esperar", async () => {
    const { result } = renderHook(() => useScreenChatDraft());
    act(() => result.current.setDraft("hola"));
    await act(async () => {
      await result.current.send();
    });
    act(() => result.current.reset());
    expect(result.current.waiting).toBe(false);
  });
});

describe("useScreenChatDraft: dictar en vivo", () => {
  it("graba en la propia pantallita: con la app oculta, pedírselo a ella dejaba el micrófono colgado", async () => {
    const { result } = renderHook(() => useScreenChatDraft());
    await act(async () => {
      await result.current.dictate();
    });
    expect(stt.instances).toHaveLength(1);
    expect(micOf().start).toHaveBeenCalled();
    expect(result.current.dictating).toBe(true);
  });

  it("lo que vas diciendo aparece en la caja mientras hablás, y la frase final lo deja fijo", async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useScreenChatDraft());
      await act(async () => {
        await result.current.dictate();
      });
      const mic = micOf();
      act(() => mic.say("onPartial", "abrí el"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      expect(result.current.draft).toBe("abrí el");

      act(() => mic.say("onTranscript", "Abrí el correo.", { levelDb: -20 }));
      expect(result.current.draft).toBe("Abrí el correo.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("dos frases seguidas se suman, y el micrófono sigue hasta que lo tocás de nuevo", async () => {
    const { result } = renderHook(() => useScreenChatDraft());
    await act(async () => {
      await result.current.dictate();
    });
    const mic = micOf();
    act(() => mic.say("onTranscript", "Hola.", { levelDb: -20 }));
    act(() => mic.say("onTranscript", "¿Cómo va?", { levelDb: -20 }));
    expect(result.current.draft).toBe("Hola. ¿Cómo va?");
    expect(result.current.dictating).toBe(true);

    await act(async () => {
      await result.current.dictate();
    });
    expect(mic.stop).toHaveBeenCalled();
    expect(result.current.dictating).toBe(false);
    expect(stt.instances).toHaveLength(1);
  });

  it("sin micrófono se apaga y se puede escribir igual", async () => {
    stt.opens = false;
    const { result } = renderHook(() => useScreenChatDraft());
    await act(async () => {
      await result.current.dictate();
    });
    expect(micOf().start).toHaveBeenCalled();
    expect(result.current.dictating).toBe(false);
  });
});
