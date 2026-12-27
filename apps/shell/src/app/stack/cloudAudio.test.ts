import { describe, expect, it } from "vitest";

import { audioModels } from "./cloudAudio";

describe("audioModels: qué modelos del catálogo sirven para cada sentido", () => {
  const catalog = ["gpt-4o", "whisper-1", "gpt-4o-mini-transcribe", "tts-1", "gpt-4o-mini-tts", "mimo-v2.5-asr", "mimo-v2.5-tts-voiceclone", "speech-to-text-v2"];

  it("para transcribir, los que se llaman como transcriptores", () => {
    expect(audioModels(catalog, "stt")).toEqual(["whisper-1", "gpt-4o-mini-transcribe", "mimo-v2.5-asr", "speech-to-text-v2"]);
  });

  it("para hablar, los de voz, sin colar un transcriptor", () => {
    expect(audioModels(catalog, "tts")).toEqual(["tts-1", "gpt-4o-mini-tts", "mimo-v2.5-tts-voiceclone"]);
  });

  // Antes, si ninguno coincidía se ofrecían todos "para no esconder el que sirve": el 5/10
  // eso ofreció deepseek-flash como voz y como oído, y DeepSeek no hace audio.
  it("un catálogo sin modelos de audio no ofrece nada", () => {
    expect(audioModels(["deepseek-flash", "deepseek-v4-pro"], "tts")).toEqual([]);
    expect(audioModels(["glm-5.2", "glm-4.6"], "stt")).toEqual([]);
    expect(audioModels([], "tts")).toEqual([]);
  });
});
