// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * El micrófono del sistema rechaza el permiso. Sin Whisper disponible, en un navegador con
 * reconocedor propio se cae en ese camino (`getUserMedia`), que falla dentro del `try` de
 * `startListening`: el error se mostraba pero la voz se quedaba en "pensando".
 */
vi.mock("../voice/whisperProbe", () => ({ probeWhisperServer: vi.fn(async () => false) }));
// Las voces propias viven en IndexedDB, que jsdom no tiene: su error pisaría el del micrófono.
vi.mock("../voice/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../voice/index.js")>()),
  loadCustomVoiceProfiles: vi.fn(async () => []),
}));

import { useVoice } from "./useVoice";

const getUserMedia = vi.fn(async () => {
  // Un `Error` con el nombre del DOMException real: jsdom lo lanza desde otro realm
  // y `errorToMessage` no lo reconocería como Error.
  throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
});

beforeEach(() => {
  // El navegador lo tiene; jsdom no.
  vi.stubGlobal("MediaStream", class { getTracks = () => []; });
  vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia } });
  vi.stubGlobal("AudioContext", class {});
  vi.stubGlobal("webkitSpeechRecognition", class { start = vi.fn(); stop = vi.fn(); });
  getUserMedia.mockClear();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useVoice · un micrófono que el sistema no concede", () => {
  it("lo dice y vuelve a reposo en vez de quedarse pensando", async () => {
    const { result } = renderHook(() => useVoice());

    await act(async () => {
      await result.current.startListening();
    });

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(result.current.voiceError).toMatch(/denied/);
    expect(result.current.isListening).toBe(false);
    expect(result.current.state).toBe("idle");
  });
});
