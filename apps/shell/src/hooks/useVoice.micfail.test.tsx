// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Un micrófono que no arranca (el sistema no contestó a tiempo). El 15/10/2026 la voz
 * quedaba "abriendo el micrófono" para siempre: la pantallita en pensando y Alt+Z sin
 * escuchar, porque se lo daba por abierto aunque no hubiera arrancado.
 */
const mic = vi.hoisted(() => ({
  callbacks: null as null | { onStart?: () => void; onError?: (message: string) => void },
  starts: 0,
  works: false,
}));

vi.mock("../voice/whisperProbe", () => ({ probeWhisperServer: vi.fn(async () => true) }));
// Las voces propias viven en IndexedDB, que jsdom no tiene: su error pisaría el del micrófono.
vi.mock("../voice/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../voice/index.js")>()),
  loadCustomVoiceProfiles: vi.fn(async () => []),
}));
vi.mock("../voice/WhisperSTT.js", () => ({
  WhisperSTT: class {
    constructor(callbacks: NonNullable<typeof mic.callbacks>) {
      mic.callbacks = callbacks;
    }
    setSpeakingGuard = vi.fn();
    getStream = vi.fn(() => null);
    echoCancelled = false;
    start = vi.fn(async () => {
      mic.starts += 1;
      if (mic.works) {
        mic.callbacks?.onStart?.();
        return true;
      }
      mic.callbacks?.onError?.("El micrófono no contestó. Probá de nuevo; si sigue así, reiniciá Daimon.");
      return false;
    });
    stop = vi.fn(async () => {});
  },
}));

import { useVoice } from "./useVoice";

beforeEach(() => {
  // El navegador lo tiene; jsdom no.
  vi.stubGlobal("MediaStream", class { getTracks = () => []; });
  mic.callbacks = null;
  mic.starts = 0;
  mic.works = false;
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useVoice · un micrófono que no arranca", () => {
  it("lo dice, vuelve a reposo y deja volver a intentar", async () => {
    const { result } = renderHook(() => useVoice());

    await act(async () => {
      await result.current.startListening();
    });

    expect(result.current.voiceError).toMatch(/micrófono no contestó/);
    expect(result.current.state).toBe("idle");
    expect(result.current.isListening).toBe(false);

    // No queda dado por abierto: el próximo intento vuelve a pedirlo, y esta vez anda.
    mic.works = true;
    await act(async () => {
      await result.current.startListening();
    });

    expect(mic.starts).toBe(2);
    expect(result.current.isListening).toBe(true);
    expect(result.current.state).toBe("listening");
  });
});
