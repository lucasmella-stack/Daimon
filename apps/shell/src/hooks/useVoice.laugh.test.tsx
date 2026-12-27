// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LAUGH_CLIP_URL } from "../voice/laughter";

/** Lo que sonó, en orden: frases dichas por el motor y audios grabados. */
const provider = vi.hoisted(() => ({
  heard: [] as string[],
  clipFails: false,
}));

vi.mock("../voice/whisperProbe", () => ({ probeWhisperServer: vi.fn(async () => false) }));
vi.mock("./voiceProviderFactory.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./voiceProviderFactory.js")>();
  return {
    ...actual,
    buildProvider: () => ({
      speak: vi.fn(async (text: string) => {
        provider.heard.push(`dice: ${text}`);
      }),
      playClip: vi.fn(async (url: string) => {
        if (provider.clipFails) throw new Error("sin audio");
        provider.heard.push(`suena: ${url}`);
      }),
      prefetch: vi.fn(async () => false),
      cancel: vi.fn(),
      remainingMs: () => 0,
    }),
  };
});

import { useVoice } from "./useVoice";

beforeEach(() => {
  provider.heard.length = 0;
  provider.clipFails = false;
  localStorage.clear();
});
afterEach(cleanup);

async function say(voice: string, text: string) {
  const { result } = renderHook(() => useVoice(voice));
  await act(async () => {
    await result.current.enqueueSpeak(text);
    await result.current.awaitSpeechQueue();
  });
}

describe("useVoice · la risa de Daimon", () => {
  it("con la voz de Daimon, el «jaja» suena grabado en su lugar y el resto se dice en orden", async () => {
    await say("marvin-piper", "¡Jajaja! Qué bueno eso.");
    expect(provider.heard).toEqual([`suena: ${LAUGH_CLIP_URL}`, "dice: Qué bueno eso."]);
  });

  it("la risa queda en el medio cuando el texto se ríe en el medio", async () => {
    await say("marvin-piper", "Me mataste jajaja, de verdad");
    expect(provider.heard).toEqual(["dice: Me mataste", `suena: ${LAUGH_CLIP_URL}`, "dice: de verdad"]);
  });

  it("con otra voz no suena la risa de Daimon: el texto se lee como antes", async () => {
    await say("daniela", "¡Jajaja! Qué bueno eso.");
    expect(provider.heard).toEqual(["dice: ¡Jajaja! Qué bueno eso."]);
  });

  it("si el audio de la risa no se puede leer, la frase sigue igual", async () => {
    provider.clipFails = true;
    await say("marvin-piper", "Jaja, buenísimo.");
    expect(provider.heard).toEqual(["dice: buenísimo."]);
  });

  it("un ruidito (procesando) suena con cualquier voz que sepa tocar audios grabados", async () => {
    const { result } = renderHook(() => useVoice("daniela"));
    await act(async () => {
      result.current.playCue!("/voice/procesando.wav");
      await result.current.awaitSpeechQueue();
    });
    expect(provider.heard).toEqual(["suena: /voice/procesando.wav"]);
  });
});
