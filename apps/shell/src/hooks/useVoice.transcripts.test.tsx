// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** El micrófono de mentira: guarda sus callbacks y deja resolver el corte a mano. */
const mic = vi.hoisted(() => ({
  callbacks: null as null | { onStart?: () => void; onTranscript?: (text: string) => void },
  finishStop: () => {},
}));

vi.mock("../voice/whisperProbe", () => ({ probeWhisperServer: vi.fn(async () => true) }));
vi.mock("../voice/WhisperSTT.js", () => ({
  WhisperSTT: class {
    constructor(callbacks: NonNullable<typeof mic.callbacks>) {
      mic.callbacks = callbacks;
    }
    setSpeakingGuard = vi.fn();
    getStream = vi.fn(() => null);
    start = vi.fn(async () => {
      mic.callbacks?.onStart?.();
      return true;
    });
    stop = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          mic.finishStop = resolve;
        }),
    );
  },
}));

import { useVoice } from "./useVoice";

beforeEach(() => {
  mic.callbacks = null;
  localStorage.clear();
});
afterEach(cleanup);

async function listening() {
  const hook = renderHook(() => useVoice());
  await act(async () => {
    await hook.result.current.startListening();
  });
  return hook;
}

describe("useVoice · frases transcriptas", () => {
  it("avisa cada frase a quien se suscribió, hasta que se da de baja", async () => {
    const { result } = await listening();
    const heard: string[] = [];
    const unsubscribe = result.current.subscribeTranscripts((text) => heard.push(text));

    act(() => mic.callbacks?.onTranscript?.("mirá esto"));
    unsubscribe();
    act(() => mic.callbacks?.onTranscript?.("ya no escucho"));

    expect(heard).toEqual(["mirá esto"]);
  });

  it("cortar no se da por terminado hasta que el micrófono entregó lo que quedaba", async () => {
    const { result } = await listening();
    let done = false;

    let stopping: Promise<void> = Promise.resolve();
    act(() => {
      stopping = result.current.stopListening().then(() => {
        done = true;
      });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(done).toBe(false);

    await act(async () => {
      mic.finishStop();
      await stopping;
    });
    expect(done).toBe(true);
  });

  // 20/12: la ✕ del acompañante en modo voz cortaba el micrófono, pero la frase a medio decir se transcribía igual y
  // se mandaba. Cerrar descarta: lo que el micrófono entrega después del corte no llega a nadie.
  it("cortar descartando no entrega lo que quedaba en camino", async () => {
    const { result } = await listening();
    const heard: string[] = [];
    result.current.subscribeTranscripts((text) => heard.push(text));

    let stopping: Promise<void> = Promise.resolve();
    act(() => {
      stopping = result.current.stopListening({ discard: true });
    });
    await act(async () => {
      mic.callbacks?.onTranscript?.("lo que estaba diciendo");
      mic.finishStop();
      await stopping;
    });

    expect(heard).toEqual([]);
    expect(result.current.utterance).toBeNull();
  });

  it("cortar sin descartar sigue entregando lo que quedaba", async () => {
    const { result } = await listening();
    const heard: string[] = [];
    result.current.subscribeTranscripts((text) => heard.push(text));

    let stopping: Promise<void> = Promise.resolve();
    act(() => {
      stopping = result.current.stopListening();
    });
    await act(async () => {
      mic.callbacks?.onTranscript?.("terminá esto");
      mic.finishStop();
      await stopping;
    });

    expect(heard).toEqual(["terminá esto"]);
  });
});
