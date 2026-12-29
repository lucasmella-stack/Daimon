import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const senses = vi.hoisted(() => ({ getWhisper: vi.fn() }));
vi.mock("../app/sensesApi", () => senses);

import { requestWhisperText } from "./whisperRequest";

const MISSING = {
  chosen: "small", running: null, running_file: null, restarting: false, restart_error: null,
  models: [{ id: "small", label: "Small", size_mb: 488, installed: false, download: null }],
};
const fetchMock = vi.fn();
const ask = () => requestWhisperText("http://oido.test", undefined, [new Float32Array(1600)], { retries: true });

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  senses.getWhisper.mockResolvedValue(MISSING);
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("requestWhisperText: cuando no hay oído del otro lado", () => {
  // La app instalada le habla directo al oído; con el proxy de desarrollo o la nube contesta un 502.
  it.each([
    ["no hay nadie escuchando", () => Promise.reject(new TypeError("Load failed"))],
    ["el proxy no lo alcanza", () => Promise.resolve(new Response("", { status: 502 }))],
  ])("%s: dice qué falta y no el error de la conexión", async (_, answer) => {
    fetchMock.mockImplementation(answer);
    await expect(ask()).rejects.toThrow("Falta el oído. Se instala en Cerebro → Modelos → Transcripción.");
  });

  it("si el oído contestó con un error suyo, no dice que falta", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 500 }));
    await expect(ask()).rejects.toThrow("El oído (Whisper) contestó con un error (500).");
    expect(senses.getWhisper).not.toHaveBeenCalled();
  });
});
