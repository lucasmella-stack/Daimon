// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Lo que llegó a cada voz: `speak` lo dice y `prefetch` ya lo manda a sintetizar. */
const heard = vi.hoisted(() => [] as { via: "speak" | "prefetch"; voice: string; text: string }[]);

vi.mock("../voice/whisperProbe", () => ({ probeWhisperServer: vi.fn(async () => false) }));
vi.mock("./voiceProviderFactory.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./voiceProviderFactory.js")>();
  return {
    ...actual,
    buildProvider: () => ({
      speak: vi.fn(async (text: string, _options: unknown, profile: { id: string }) => {
        heard.push({ via: "speak", voice: profile.id, text });
      }),
      prefetch: vi.fn(async (text: string, profile: { id: string }) => {
        heard.push({ via: "prefetch", voice: profile.id, text });
      }),
      cancel: vi.fn(),
      remainingMs: () => 0,
    }),
  };
});

import { useVoice } from "./useVoice";

beforeEach(() => {
  heard.length = 0;
  localStorage.clear();
});
afterEach(cleanup);

const PRIVATE_LINE = "criás alpacas en Tandil";

async function say(profileId: string, isPrivate: boolean, cloudVoiceSpeaksPrivate = false) {
  const { result } = renderHook(() => useVoice(profileId, { cloudVoiceSpeaksPrivate }));
  await act(async () => {
    await result.current.enqueueSpeak(PRIVATE_LINE, { private: isPrivate });
  });
  // Sólo la frase de la respuesta: las de espera ("dejame pensarlo") se graban
  // con la voz elegida al elegirla y no llevan nada privado.
  return new Set(heard.filter((item) => item.text === PRIVATE_LINE).map((item) => item.voice));
}

describe("useVoice · respuestas privadas", () => {
  it("con la voz de nube, una respuesta privada la dice la voz local: ni la pide ni la dice la de nube", async () => {
    const voices = await say("cloud", true);

    expect(voices).toEqual(new Set(["marvin-piper"]));
    expect(heard.some((item) => item.via === "speak")).toBe(true);
  });

  it("con ElevenLabs pasa lo mismo", async () => {
    expect(await say("marvin-elevenlabs", true)).toEqual(new Set(["marvin-piper"]));
  });

  it("si la persona lo permitió, la dice la voz de nube", async () => {
    expect(await say("cloud", true, true)).toEqual(new Set(["cloud"]));
  });

  it("una respuesta que no es privada la dice la voz elegida", async () => {
    expect(await say("cloud", false)).toEqual(new Set(["cloud"]));
  });

  it("con una voz local no cambia nada", async () => {
    expect(await say("daniela", true)).toEqual(new Set(["daniela"]));
  });
});
