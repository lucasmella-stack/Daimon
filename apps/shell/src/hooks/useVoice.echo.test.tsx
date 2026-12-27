// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SELF_ECHO_TAIL_MS } from "../voice/transcriptFilters";

/**
 * El micrófono tiene que saber, tramo por tramo, si lo que oye es Daimon. Antes eso se decidía
 * cuando volvía el texto de Whisper, que tarda: la cola de su voz llegaba transcripta cuando ya
 * nadie hablaba, y entraba al chat como dicha por la persona («¡Pues lo que es!», 7/12/2026).
 */
const mic = vi.hoisted(() => ({
  callbacks: [] as { onStart?: () => void; deafUntil?: () => number; onSpeechStart?: () => void }[],
  echoCancelled: false,
}));
const voz = vi.hoisted(() => ({
  remainingMs: 0,
  finish: [] as (() => void)[],
}));

vi.mock("../voice/whisperProbe", () => ({ probeWhisperServer: vi.fn(async () => true) }));
vi.mock("../voice/WhisperSTT.js", () => ({
  WhisperSTT: class {
    echoCancelled = mic.echoCancelled;
    constructor(callbacks: (typeof mic.callbacks)[number]) {
      mic.callbacks.push(callbacks);
    }
    setSpeakingGuard = vi.fn();
    start = vi.fn(async () => true);
    stop = vi.fn(async () => {});
  },
}));
vi.mock("./voiceProviderFactory.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./voiceProviderFactory.js")>();
  return {
    ...actual,
    buildProvider: () => ({
      speak: vi.fn((_text: string, options?: { onStateChange?: (s: string) => void }) => {
        options?.onStateChange?.("speaking");
        return new Promise<void>((resolve) => voz.finish.push(resolve));
      }),
      cancel: vi.fn(),
      remainingMs: () => voz.remainingMs,
    }),
  };
});

import { useVoice } from "./useVoice";

const NOW = 1_700_000_000_000;

beforeEach(() => {
  mic.callbacks.length = 0;
  mic.echoCancelled = false;
  voz.finish.length = 0;
  voz.remainingMs = 0;
  localStorage.clear();
  vi.spyOn(Date, "now").mockImplementation(() => NOW);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const deafUntil = () => mic.callbacks.at(-1)?.deafUntil?.() ?? -1;

describe("useVoice · el micrófono no oye a Daimon", () => {
  it("con Daimon callado el micrófono oye", async () => {
    const { result } = renderHook(() => useVoice());
    await act(async () => {
      await result.current.startListening();
    });

    expect(mic.callbacks.at(-1)?.deafUntil).toBeTypeOf("function");
    expect(deafUntil()).toBeLessThanOrEqual(NOW);
  });

  it("abierto mientras se arma la frase, queda sordo hasta que termine", async () => {
    const { result } = renderHook(() => useVoice());
    await act(async () => {
      void result.current.enqueueSpeak("Hola.");
      await vi.waitFor(() => expect(voz.finish).toHaveLength(1));
      await result.current.startListening();
    });

    expect(deafUntil()).toBe(Number.POSITIVE_INFINITY);
  });

  it("programada la frase, sigue sordo lo que falta de sonar y la cola de después", async () => {
    const { result } = renderHook(() => useVoice());
    voz.remainingMs = 2_000;
    await act(async () => {
      const speaking = result.current.enqueueSpeak("Hola, ¿en qué te ayudo?");
      await vi.waitFor(() => expect(voz.finish).toHaveLength(1));
      voz.finish[0]?.();
      await speaking;
    });
    // La charla reabre el micrófono cuando la frase quedó programada, no cuando sonó.
    await act(async () => {
      await result.current.startListening();
    });

    expect(deafUntil()).toBe(NOW + 2_000 + SELF_ECHO_TAIL_MS);
  });

  it("cortado en seco, la cola todavía suena", async () => {
    const { result } = renderHook(() => useVoice());
    await act(async () => {
      await result.current.startListening();
    });
    act(() => result.current.cancelSpeech());

    expect(deafUntil()).toBe(NOW + SELF_ECHO_TAIL_MS);
  });
});

describe("useVoice · interrumpirlo hablando", () => {
  it("cortado por tu voz, no queda la cola de sordera: lo que seguís diciendo se oye", async () => {
    mic.echoCancelled = true;
    const { result } = renderHook(() => useVoice(undefined, { allowBargeIn: true }));
    await act(async () => {
      await result.current.startListening();
    });
    voz.remainingMs = 1_500;
    let speaking: Promise<void> = Promise.resolve();
    await act(async () => {
      speaking = result.current.enqueueSpeak("Te cuento una historia larga.");
      await vi.waitFor(() => expect(voz.finish).toHaveLength(1));
    });
    expect(deafUntil()).toBe(Number.POSITIVE_INFINITY);

    await act(async () => {
      mic.callbacks.at(-1)?.onSpeechStart?.();
      voz.finish[0]?.();
      await speaking;
    });

    expect(deafUntil()).toBeLessThanOrEqual(NOW);
  });
});
