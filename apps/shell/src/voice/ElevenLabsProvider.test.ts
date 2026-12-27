// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ElevenLabsProvider } from "./ElevenLabsProvider";

const audio = { initial: "running", started: 0, stopped: 0, closed: 0, decode: Promise.resolve() as Promise<void> };

class FakeSource {
  buffer: unknown = null;
  onended: (() => void) | null = null;
  connect = vi.fn();
  constructor(private readonly context: FakeAudioContext) {}
  start = () => {
    if (this.context.state === "running") audio.started += 1;
  };
  stop = () => {
    audio.stopped += 1;
    this.onended?.();
  };
}
class FakeAudioContext {
  state = audio.initial;
  get resumeBlocked() {
    return false;
  }
  resume = async () => {
    if (this.resumeBlocked) await new Promise(() => {});
    this.state = "running";
  };
  destination = {};
  createAnalyser = () => ({ fftSize: 0, frequencyBinCount: 4, connect: vi.fn(), getByteTimeDomainData: vi.fn() });
  createBufferSource = () => new FakeSource(this);
  decodeAudioData = async () => {
    await audio.decode;
    return {};
  };
  close = async () => {
    this.state = "closed";
    audio.closed += 1;
  };
}

beforeEach(() => {
  Object.assign(audio, { initial: "running", started: 0, stopped: 0, closed: 0, decode: Promise.resolve() });
  vi.stubEnv("VITE_ELEVENLABS_API_KEY", "clave-de-prueba");
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([1, 2, 3]))));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("cortar la voz de ElevenLabs", () => {
  it("calla lo que ya está sonando y suelta el audio", async () => {
    const provider = new ElevenLabsProvider();
    const speaking = provider.speak("Hola.", {});
    await vi.waitFor(() => expect(audio.started).toBe(1));

    provider.cancel();

    expect(audio.stopped).toBe(1);
    await expect(speaking).rejects.toMatchObject({ name: "AbortError" });
    expect(audio.closed).toBe(1);
  });

  it("si el navegador entrega el audio en pausa, lo pone a andar: si no, la frase no terminaba nunca", async () => {
    audio.initial = "suspended";
    const provider = new ElevenLabsProvider();
    const speaking = provider.speak("Hola.", {});
    const outcome = expect(speaking).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(audio.started).toBe(1));
    provider.cancel();
    await outcome;
  });

  it("si el navegador no deja sonar, igual se puede cortar y avisa que quedó en silencio", async () => {
    audio.initial = "suspended";
    vi.spyOn(FakeAudioContext.prototype, "resumeBlocked", "get").mockReturnValue(true);
    const states: string[] = [];
    const provider = new ElevenLabsProvider();
    const speaking = provider.speak("Hola.", { onStateChange: (state) => states.push(state) });
    const outcome = expect(speaking).rejects.toMatchObject({ name: "AbortError" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    provider.cancel();
    await outcome;
    expect(audio.closed).toBe(1);
    expect(states.at(-1)).toBe("idle");
  });

  it("si la cortan mientras se prepara, no llega a sonar", async () => {
    let decoded = () => {};
    audio.decode = new Promise((resolve) => (decoded = resolve));
    const provider = new ElevenLabsProvider();
    const speaking = provider.speak("Hola.", {});
    const outcome = expect(speaking).rejects.toMatchObject({ name: "AbortError" });
    await new Promise((resolve) => setTimeout(resolve, 10));

    provider.cancel();
    decoded();

    await outcome;
    expect(audio.started).toBe(0);
    expect(audio.closed).toBe(1);
  });
});
