// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * El paquete no trae el modelo del oído y WebKitGTK no tiene reconocedor propio. Con las dos cosas
 * faltando, el micrófono se abría igual, quedaba «pensando» y no transcribía nada, sin decirlo.
 */
const senses = vi.hoisted(() => ({ getWhisper: vi.fn(), getSense: vi.fn(async () => ({ target: "local", model: null })) }));
vi.mock("../app/sensesApi", () => senses);
vi.mock("../voice/whisperProbe", () => ({ probeWhisperServer: vi.fn(async () => false) }));
// Las voces propias viven en IndexedDB, que jsdom no tiene: su error pisaría el del oído.
vi.mock("../voice/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../voice/index.js")>()),
  loadCustomVoiceProfiles: vi.fn(async () => []),
}));

import { useVoice } from "./useVoice";

const getUserMedia = vi.fn(async () => ({ getTracks: () => [] }));
const whisper = (installed: boolean) => ({
  chosen: "small", running: null, running_file: null, restarting: false, restart_error: null,
  models: [{ id: "small", label: "Small", size_mb: 488, installed, download: null }],
});

beforeEach(() => {
  vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia } });
  getUserMedia.mockClear();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function pressMic() {
  const { result } = renderHook(() => useVoice());
  let opened: boolean | undefined;
  await act(async () => {
    opened = await result.current.startListening();
  });
  return { opened, voice: result.current };
}

describe("useVoice · el micrófono sin oído que transcriba", () => {
  it("sin instalar, dice dónde se instala y no deja el micrófono abierto", async () => {
    senses.getWhisper.mockResolvedValue(whisper(false));

    const { opened, voice } = await pressMic();

    expect(opened).toBe(false);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(voice.voiceError).toBe("Falta el oído. Se instala en Cerebro → Modelos → Transcripción.");
    expect(voice.state).toBe("idle");
  });

  it("instalado pero sin contestar todavía (recién abierto), pide probar de nuevo", async () => {
    senses.getWhisper.mockResolvedValue(whisper(true));

    const { opened, voice } = await pressMic();

    expect(opened).toBe(false);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(voice.voiceError).toMatch(/no contesta.*Probá de nuevo/);
  });

  it("si el host tampoco contesta, no inventa que falta instalarlo", async () => {
    senses.getWhisper.mockRejectedValue(new Error("502"));

    const { voice } = await pressMic();

    expect(voice.voiceError).toMatch(/no contesta.*Probá de nuevo/);
  });
});
