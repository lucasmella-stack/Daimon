// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ALL_FILLERS, THINKING_FILLERS } from "../voice/thinkingFillers";

/** Qué pidió grabar cada voz, qué dijo, y qué frases quedan "en la caché". */
const provider = vi.hoisted(() => ({
  prefetched: [] as { voice: string; text: string }[],
  spoken: [] as { voice: string; text: string }[],
  cached: true,
  withPrefetch: true,
}));

vi.mock("../voice/whisperProbe", () => ({ probeWhisperServer: vi.fn(async () => false) }));
vi.mock("./voiceProviderFactory.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./voiceProviderFactory.js")>();
  return {
    ...actual,
    buildProvider: () => ({
      speak: vi.fn(async (text: string, _options: unknown, profile: { id: string }) => {
        provider.spoken.push({ voice: profile.id, text });
      }),
      ...(provider.withPrefetch
        ? {
            prefetch: vi.fn(async (text: string, profile: { id: string }) => {
              provider.prefetched.push({ voice: profile.id, text });
              return provider.cached;
            }),
          }
        : {}),
      cancel: vi.fn(),
      remainingMs: () => 0,
    }),
  };
});

import { useVoice } from "./useVoice";

beforeEach(() => {
  provider.prefetched.length = 0;
  provider.spoken.length = 0;
  provider.cached = true;
  provider.withPrefetch = true;
  localStorage.clear();
});
afterEach(cleanup);

async function allPrefetched(voice: string) {
  await waitFor(() =>
    expect(provider.prefetched.filter((item) => item.voice === voice).map((item) => item.text)).toEqual([...ALL_FILLERS]),
  );
}

describe("useVoice · frases de espera", () => {
  it("al elegir la voz graba todas las frases de espera con esa voz, y después dice una", async () => {
    const { result } = renderHook(() => useVoice("daniela"));
    await allPrefetched("daniela");

    let said = false;
    await act(async () => {
      said = result.current.speakFiller();
      await result.current.awaitSpeechQueue();
    });

    expect(said).toBe(true);
    expect(provider.spoken).toHaveLength(1);
    expect(provider.spoken[0]?.voice).toBe("daniela");
    expect(THINKING_FILLERS.think).toContain(provider.spoken[0]?.text);
  });

  it("dice una frase de la clase que se le pide: buscar suena a «ya me fijo»", async () => {
    const { result } = renderHook(() => useVoice("daniela"));
    await allPrefetched("daniela");

    await act(async () => {
      result.current.speakFiller({ kind: "search" });
      await result.current.awaitSpeechQueue();
    });
    expect(THINKING_FILLERS.search).toContain(provider.spoken[0]?.text);
  });

  it("al cambiar de voz las vuelve a grabar con la nueva y dice la de la nueva", async () => {
    const { result } = renderHook(() => useVoice("daniela"));
    await allPrefetched("daniela");

    act(() => result.current.setProfile("marvin-piper"));
    await allPrefetched("marvin-piper");

    await act(async () => {
      result.current.speakFiller();
      await result.current.awaitSpeechQueue();
    });
    expect(provider.spoken.map((item) => item.voice)).toEqual(["marvin-piper"]);
  });

  it("si no quedaron grabadas no dice nada: no se espera al motor para llenar una espera", async () => {
    provider.cached = false;
    const { result } = renderHook(() => useVoice("daniela"));
    await allPrefetched("daniela");

    let said = true;
    await act(async () => {
      said = result.current.speakFiller();
      await result.current.awaitSpeechQueue();
    });
    expect(said).toBe(false);
    expect(provider.spoken).toEqual([]);
  });

  it("una voz que no sabe grabar por adelantado no dice frases de espera", async () => {
    provider.withPrefetch = false;
    const { result } = renderHook(() => useVoice("cloud"));

    let said = true;
    await act(async () => {
      said = result.current.speakFiller();
      await result.current.awaitSpeechQueue();
    });
    expect(said).toBe(false);
    expect(provider.spoken).toEqual([]);
  });

  it("dos seguidas no son la misma", async () => {
    const { result } = renderHook(() => useVoice("daniela"));
    await allPrefetched("daniela");

    await act(async () => {
      result.current.speakFiller();
      result.current.speakFiller();
      await result.current.awaitSpeechQueue();
    });
    expect(provider.spoken).toHaveLength(2);
    expect(provider.spoken[0]?.text).not.toBe(provider.spoken[1]?.text);
  });
});
