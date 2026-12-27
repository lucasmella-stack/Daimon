import { afterEach, describe, expect, it, vi } from "vitest";

import { ElevenLabsProvider } from "./ElevenLabsProvider";

describe("las claves no viajan dentro de la app", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("compilada, la app no usa la clave de ElevenLabs aunque esté puesta", () => {
    vi.stubGlobal("AudioContext", class {});
    vi.stubEnv("VITE_ELEVENLABS_API_KEY", "clave-de-prueba");
    expect(new ElevenLabsProvider().isAvailable()).toBe(true);
    vi.stubEnv("DEV", false);
    expect(new ElevenLabsProvider().isAvailable()).toBe(false);
  });
});
