import { RecordingPresets, type RecordingOptions } from "expo-audio";

/**
 * Cómo se graba lo que se le dice a Daimon (el dictado y la charla por voz).
 *
 * En Android la fuente es la de reconocimiento de voz: sin el control automático de
 * volumen del micrófono común, que con la pieza callada sube la ganancia hasta que el
 * silencio mide casi lo mismo que la voz (la pieza daba -26 dB y la voz
 * -19). Así el corte por silencio distingue una cosa de la otra y Whisper recibe la voz
 * sin procesar, que es lo que espera.
 *
 * Mono a 16 kHz, lo que usa Whisper: el archivo pesa unas seis veces menos que el
 * estéreo a 44,1 kHz, y eso se nota cuando el teléfono sube el audio por Wi-Fi.
 */
export const VOICE_RECORDING: RecordingOptions = {
  ...RecordingPresets.HIGH_QUALITY,
  sampleRate: 16_000,
  numberOfChannels: 1,
  bitRate: 48_000,
  android: { ...RecordingPresets.HIGH_QUALITY.android, audioSource: "voice_recognition" },
};

/**
 * El dictado del micrófono de la caja: igual, pero en Android en AAC «crudo» (ADTS). El m4a recién
 * se puede leer al cerrarse; el ADTS se puede mandar mientras se sigue grabando, y así el texto
 * aparece mientras se habla (20/12).
 */
export const DICTATION_RECORDING: RecordingOptions = {
  ...VOICE_RECORDING,
  android: { ...VOICE_RECORDING.android, extension: ".aac", outputFormat: "aac_adts", audioEncoder: "aac" },
};
