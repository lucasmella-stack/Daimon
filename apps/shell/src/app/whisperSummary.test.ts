import { describe, expect, it } from "vitest";

import type { WhisperState } from "./sensesApi";
import { whisperSummary } from "./whisperSummary";

const model = (id: string, label: string, installed: boolean, download: WhisperState["models"][number]["download"] = null) => ({
  id, label, size_mb: 488, installed, download,
});
const state = (over: Partial<WhisperState> = {}): WhisperState => ({
  chosen: "small", running: "small", restarting: false, restart_error: null,
  models: [model("small", "Small", true), model("medium", "Medium", false)],
  ...over,
});

describe("whisperSummary: qué dice el oído", () => {
  it("dice el modelo que anda de verdad, no el elegido", () => {
    expect(whisperSummary(state({ chosen: "medium", running: "small" }), false)).toBe("Whisper · Small · andando");
    expect(whisperSummary(state({ running: null }), false)).toBe("Whisper · caído");
    expect(whisperSummary(state({ running: null, running_file: "ggml-large-v3.bin" }), false)).toBe("Whisper · ggml-large-v3.bin · andando");
  });

  it("mientras baja o reinicia lo cuenta; si falló, dice por qué", () => {
    const downloading = state({ models: [model("small", "Small", true), model("medium", "Medium", false, { state: "downloading", percent: 43, error: null })] });
    expect(whisperSummary(downloading, false)).toBe("Bajando Medium… 43 %");
    expect(whisperSummary(state({ restarting: true, chosen: "medium" }), false)).toBe("Reiniciando con Medium…");
    const broken = state({ models: [model("small", "Small", true), model("medium", "Medium", false, { state: "error", percent: 0, error: "sin red" })] });
    expect(whisperSummary(broken, false)).toBe("No se pudo bajar Medium: sin red");
    expect(whisperSummary(state({ restart_error: "no arrancó" }), false)).toBe("No se pudo reiniciar el oído: no arrancó");
  });

  it("sin ningún modelo bajado dice que falta instalarlo, no que se cayó", () => {
    const nothing = [model("small", "Small", false), model("medium", "Medium", false)];
    expect(whisperSummary(state({ running: null, models: nothing }), false)).toBe("Whisper · sin instalar");
    // Uno puesto a mano que la tabla no conoce, andando: no falta nada.
    expect(whisperSummary(state({ running: null, running_file: "propio.bin", models: nothing }), false)).toBe("Whisper · propio.bin · andando");
  });

  it("sin respuesta del host no inventa un modelo", () => {
    expect(whisperSummary(null, true)).toBe("Whisper · el host no informa el modelo");
    expect(whisperSummary(null, false)).toBe("Whisper · comprobando");
  });
});
