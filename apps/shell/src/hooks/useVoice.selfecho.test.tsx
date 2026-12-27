// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Callbacks = { onSpeechStart?: () => void; onTranscript?: (text: string) => void };
const mic = vi.hoisted(() => ({ callbacks: [] as Callbacks[], learned: 0 }));
const voz = vi.hoisted(() => ({ remainingMs: 0, said: [] as string[] }));

vi.mock("../voice/whisperProbe", () => ({ probeWhisperServer: vi.fn(async () => true) }));
vi.mock("../voice/WhisperSTT.js", () => ({
  WhisperSTT: class {
    echoCancelled = true;
    guarding = false;
    constructor(callbacks: Callbacks) {
      mic.callbacks.push(callbacks);
    }
    setSpeakingGuard(active: boolean) {
      this.guarding = active;
    }
    learnSelfEcho() {
      mic.learned += 1;
    }
    start = vi.fn(async () => true);
    stop = vi.fn(async () => {});
  },
}));
vi.mock("./voiceProviderFactory.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./voiceProviderFactory.js")>();
  return {
    ...actual,
    buildProvider: () => ({
      speak: vi.fn(async (text: string, options?: { onStateChange?: (s: string) => void }) => {
        voz.said.push(text);
        voz.remainingMs = 5_000;
        options?.onStateChange?.("speaking");
      }),
      cancel: vi.fn(() => {
        voz.remainingMs = 0;
      }),
      remainingMs: () => voz.remainingMs,
    }),
  };
});

import { useVoice } from "./useVoice";

const FRASE = "No te entendí bien, repetímelo.";

beforeEach(() => {
  mic.callbacks.length = 0;
  mic.learned = 0;
  voz.said.length = 0;
  voz.remainingMs = 0;
  localStorage.clear();
});
afterEach(cleanup);

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
async function interrupted() {
  const hook = renderHook(() => useVoice(undefined, { allowBargeIn: true }));
  await act(async () => { await hook.result.current.startListening(); });
  await act(async () => { await hook.result.current.enqueueSpeak(FRASE); });
  await settle();
  expect(hook.result.current.state).toBe("speaking");
  await act(async () => { mic.callbacks[0]!.onSpeechStart?.(); });
  return hook;
}

/** Prueba de Lucas del 22/12: Daimon dijo «No te entendí bien…» y el chat mostró «No te entiendes.» como suyo. */
describe("Daimon se oye a sí mismo con el micrófono abierto", () => {
  it("su propia frase no entra como mensaje, el micrófono aprende el eco y él sigue diciéndola", async () => {
    const { result } = await interrupted();
    await act(async () => { mic.callbacks[0]!.onTranscript?.("No te entiendes."); });
    await settle();

    expect(result.current.utterance).toBeNull();
    expect(mic.learned).toBe(1);
    expect(voz.said).toEqual([FRASE, FRASE]);
  });

  it("si se vuelve a cortar con la frase repetida no insiste: no queda en bucle", async () => {
    const { result } = await interrupted();
    for (let i = 0; i < 2; i++) {
      await act(async () => { mic.callbacks[0]!.onTranscript?.("No te entiendes."); });
      await settle();
      await act(async () => { mic.callbacks[0]!.onSpeechStart?.(); });
    }
    expect(voz.said).toHaveLength(2);
    expect(result.current.utterance).toBeNull();
  });

  it("si lo cortó la persona, lo que dijo entra y él no retoma", async () => {
    const { result } = await interrupted();
    await act(async () => { mic.callbacks[0]!.onTranscript?.("pará, buscá otra cosa"); });
    await settle();

    expect(result.current.utterance?.text).toBe("pará, buscá otra cosa");
    expect(mic.learned).toBe(0);
    expect(voz.said).toEqual([FRASE]);
  });

  it("si mientras tanto tocaron el stop, no retoma", async () => {
    const { result } = await interrupted();
    act(() => result.current.cancelSpeech());
    await act(async () => { mic.callbacks[0]!.onTranscript?.("No te entiendes."); });
    await settle();
    expect(voz.said).toEqual([FRASE]);
    expect(result.current.utterance).toBeNull();
  });

  it("apenas se pide una frase la voz figura preparándose, sin esperar a que suene", async () => {
    const { result } = renderHook(() => useVoice());
    act(() => { void result.current.enqueueSpeak(FRASE); });
    expect(result.current.state).toBe("thinking");
    await settle();
  });
});
