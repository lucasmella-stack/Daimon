import { afterEach, describe, expect, it, vi } from "vitest";

import { activateWhisper, installWhisper, setSense } from "./sensesApi";

afterEach(() => vi.unstubAllGlobals());

function capture() {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response("{}", { status: 200 });
    }),
  );
  return calls;
}

describe("sensesApi: lo que se le pide al host", () => {
  // El "un clic" es del host: instalar pide también activar al terminar.
  it("instalar un modelo de Whisper pide activarlo al terminar", async () => {
    const calls = capture();
    await installWhisper("large-v3-turbo");
    expect(calls[0]!.url).toMatch(/\/v1\/senses\/whisper\/large-v3-turbo\/install\?activate=true$/);
    expect(calls[0]!.init.method).toBe("POST");
  });

  it("activar manda el modelo en el cuerpo", async () => {
    const calls = capture();
    await activateWhisper("small");
    expect(calls[0]!.init.method).toBe("PUT");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ model: "small" });
  });

  it("un sentido local no lleva modelo; uno de nube, sí; y sólo la voz lleva nombre de voz", async () => {
    const calls = capture();
    await setSense("vision", "local", null);
    await setSense("stt", "pc_groq", "whisper-large-v3-turbo");
    await setSense("tts", "pc_openai", "gpt-4o-mini-tts", "nova");
    expect(calls.map((call) => call.url.replace(/^.*\/v1\/senses\//, ""))).toEqual(["vision", "stt", "tts"]);
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ target: "local" });
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ target: "pc_groq", model: "whisper-large-v3-turbo" });
    expect(JSON.parse(String(calls[2]!.init.body))).toEqual({ target: "pc_openai", model: "gpt-4o-mini-tts", voice: "nova" });
  });
});
