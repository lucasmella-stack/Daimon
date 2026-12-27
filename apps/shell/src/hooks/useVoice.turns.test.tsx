// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const voz = vi.hoisted(() => ({ soundsUntil: 0 }));
const LAST_PHRASE_MS = 400;

vi.mock("../voice/whisperProbe", () => ({ probeWhisperServer: vi.fn(async () => false) }));
vi.mock("./voiceProviderFactory.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./voiceProviderFactory.js")>();
  return {
    ...actual,
    // Como la voz local encadenada: `speak` vuelve al programar la frase, no cuando terminó de sonar.
    buildProvider: () => ({
      speak: vi.fn(async () => {
        voz.soundsUntil = Date.now() + LAST_PHRASE_MS;
      }),
      cancel: vi.fn(() => {
        voz.soundsUntil = 0;
      }),
      remainingMs: () => Math.max(0, voz.soundsUntil - Date.now()),
    }),
  };
});

import { useVoice } from "./useVoice";

beforeEach(() => {
  voz.soundsUntil = 0;
  localStorage.clear();
});
afterEach(cleanup);

describe("hablar por turnos (sin poder interrumpirlo)", () => {
  it("no da por terminado el turno mientras la última frase sigue sonando: el micrófono lo oía a él", async () => {
    const { result } = renderHook(() => useVoice());

    await act(async () => {
      void result.current.enqueueSpeak("Eso es todo.");
      await result.current.awaitSpeechQueue();
    });

    expect(voz.soundsUntil).toBeGreaterThan(0);
    expect(Date.now()).toBeGreaterThanOrEqual(voz.soundsUntil);
  });

  it("si lo cortan, el turno termina ahí y no al final de la frase", async () => {
    const { result } = renderHook(() => useVoice());
    const started = Date.now();

    await act(async () => {
      void result.current.enqueueSpeak("Eso es todo.");
      const done = result.current.awaitSpeechQueue();
      await vi.waitFor(() => expect(voz.soundsUntil).toBeGreaterThan(0));
      result.current.cancelSpeech();
      await done;
    });

    expect(Date.now() - started).toBeLessThan(LAST_PHRASE_MS - 100);
  });

  it("quien esperaba el turno cortado no se queda esperando lo que se diga después", async () => {
    const { result } = renderHook(() => useVoice());
    let returnedAt = 0;

    await act(async () => {
      void result.current.enqueueSpeak("Eso es todo.");
      const done = result.current.awaitSpeechQueue().then(() => (returnedAt = Date.now()));
      await vi.waitFor(() => expect(voz.soundsUntil).toBeGreaterThan(0));
      result.current.cancelSpeech();
      await result.current.enqueueSpeak("Otra cosa.");
      await done;
    });

    expect(returnedAt).toBeLessThan(voz.soundsUntil - 100);
  });

  it("sin nada por decir vuelve enseguida", async () => {
    const { result } = renderHook(() => useVoice());
    const started = Date.now();
    await act(async () => result.current.awaitSpeechQueue());
    expect(Date.now() - started).toBeLessThan(100);
  });
});
