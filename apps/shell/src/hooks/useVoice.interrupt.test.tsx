// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mic = vi.hoisted(() => ({
  callbacks: [] as { onSpeechStart?: () => void }[],
  guard: [] as boolean[],
}));
const voz = vi.hoisted(() => ({ remainingMs: 0, said: [] as string[], finish: [] as (() => void)[] }));

vi.mock("../voice/whisperProbe", () => ({ probeWhisperServer: vi.fn(async () => true) }));
vi.mock("../voice/WhisperSTT.js", () => ({
  WhisperSTT: class {
    echoCancelled = true;
    guarding = false;
    constructor(callbacks: (typeof mic.callbacks)[number]) {
      mic.callbacks.push(callbacks);
    }
    setSpeakingGuard(active: boolean) {
      this.guarding = active;
      mic.guard.push(active);
    }
    start = vi.fn(async () => true);
    stop = vi.fn(async () => {});
  },
}));
vi.mock("./voiceProviderFactory.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./voiceProviderFactory.js")>();
  return {
    ...actual,
    // Como la voz local encadenada: `speak` vuelve al programar, y el audio sigue sonando.
    buildProvider: () => ({
      speak: vi.fn((text: string, options?: { onStateChange?: (s: string) => void }) => {
        voz.said.push(text);
        return new Promise<void>((resolve) =>
          voz.finish.push(() => {
            voz.remainingMs = 5_000;
            options?.onStateChange?.("speaking");
            resolve();
          }),
        );
      }),
      cancel: vi.fn(() => {
        voz.remainingMs = 0;
      }),
      remainingMs: () => voz.remainingMs,
    }),
  };
});

import { useVoice } from "./useVoice";

beforeEach(() => {
  mic.callbacks.length = 0;
  mic.guard.length = 0;
  voz.said.length = 0;
  voz.finish.length = 0;
  voz.remainingMs = 0;
  localStorage.clear();
});
afterEach(cleanup);

async function listening() {
  const hook = renderHook(() => useVoice(undefined, { allowBargeIn: true }));
  await act(async () => {
    await hook.result.current.startListening();
  });
  return hook;
}
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const scheduled = async (index: number) => {
  await act(async () => {
    await vi.waitFor(() => expect(voz.finish.length).toBeGreaterThan(index));
    voz.finish[index]!();
  });
  await settle();
};

describe("hablarle encima a Daimon", () => {
  it("lo calla, avisa a quien arma la respuesta y no dice las frases que estaban en cola", async () => {
    const { result } = await listening();
    const onInterrupt = vi.fn();
    result.current.subscribeInterruptions?.(onInterrupt);
    act(() => {
      void result.current.enqueueSpeak("Primera.");
      void result.current.enqueueSpeak("Segunda.");
      void result.current.enqueueSpeak("Tercera.");
    });
    await scheduled(0);
    expect(result.current.state).not.toBe("idle");

    // La segunda se está sintetizando cuando le hablás encima.
    await act(async () => mic.callbacks.at(-1)!.onSpeechStart!());
    await scheduled(1);

    expect(onInterrupt).toHaveBeenCalledTimes(1);
    expect(voz.said).toEqual(["Primera.", "Segunda."]);
  });

  it("cancelar la voz también vacía la cola", async () => {
    const { result } = await listening();
    act(() => {
      void result.current.enqueueSpeak("Primera.");
      void result.current.enqueueSpeak("Segunda.");
    });
    await settle();
    act(() => result.current.cancelSpeech());
    await scheduled(0);

    expect(voz.said).toEqual(["Primera."]);
  });

  it("cada frase nueva del mismo párrafo no vuelve a empezar a medir el eco: ahí no se lo podía cortar", async () => {
    const { result } = await listening();
    act(() => {
      void result.current.enqueueSpeak("Primera.");
      void result.current.enqueueSpeak("Segunda.");
      void result.current.enqueueSpeak("Tercera.");
    });
    await scheduled(0);
    const afterFirst = mic.guard.length;
    await scheduled(1);
    await scheduled(2);

    expect(mic.guard.at(-1)).toBe(true);
    expect(mic.guard.length).toBe(afterFirst);
  });
});
