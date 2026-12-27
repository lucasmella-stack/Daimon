import { describe, expect, it, vi } from "vitest";

vi.mock("expo-audio", () => ({
  RecordingPresets: {
    HIGH_QUALITY: {
      extension: ".m4a",
      sampleRate: 44100,
      numberOfChannels: 2,
      bitRate: 128000,
      android: { outputFormat: "mpeg4", audioEncoder: "aac" },
      ios: { audioQuality: 127 },
    },
  },
}));

const { VOICE_RECORDING } = await import("./voiceRecording");

describe("VOICE_RECORDING", () => {
  it("en Android graba con la fuente de reconocimiento de voz, sin el volumen automático del micrófono común", () => {
    expect(VOICE_RECORDING.android.audioSource).toBe("voice_recognition");
  });

  it("graba mono a 16 kHz, lo que usa Whisper", () => {
    expect(VOICE_RECORDING.sampleRate).toBe(16_000);
    expect(VOICE_RECORDING.numberOfChannels).toBe(1);
    expect(VOICE_RECORDING.extension).toBe(".m4a");
    // Lo que pesa lo que se sube por Wi-Fi: la mitad o menos del preset (128 kb/s).
    expect(VOICE_RECORDING.bitRate).toBeLessThanOrEqual(64_000);
  });
});
