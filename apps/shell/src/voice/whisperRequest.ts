/** Un pedido al whisper-server: el audio en WAV y el texto que vuelve, con plazo. */

import { noEarReason } from './noEar.js';
import { cleanTranscript } from './transcriptFilters.js';

export const SAMPLE_RATE = 16000;            // Whisper expects 16kHz

/**
 * Sin plazo, un Whisper colgado dejaba `stop()` sin resolver y Enter bloqueado. La frase final
 * tardó hasta 40 s en la máquina cargada (1/11/2026); un parcial que tarda tanto ya no sirve.
 */
export const WHISPER_FINAL_TIMEOUT_MS = 60_000;
export const WHISPER_PARTIAL_TIMEOUT_MS = 10_000;

const SPANISH_DICTATION_PROMPT =
  'Transcripción literal en español rioplatense para dictado corto. Palabras frecuentes: hola, Daimon, código, repo, editor.';

/**
 * `audio_ctx` a la medida del audio: sin él Whisper procesa siempre 30 s y tarda 3 s con
 * cualquier tramo; así, 0,5 s con 2 s de audio (medido el 1/11/2026). Por encima de la
 * proporción (50 por segundo) se deja margen para no comerse el final. Lo parcial va además
 * sin reintentos (`temperature_inc`): con audio corto lo llevaban de 0,4 s a 7 s.
 */
export function partialAudioCtx(samples: number): number {
  return Math.min(1500, Math.ceil((samples / SAMPLE_RATE) * 50) + 64);
}

/**
 * Piso de la ventana para la frase final: con la ventana justa de una frase corta Whisper small se pierde, y sin
 * ventana procesa 30 s. Medido el 17/12 con la voz del autor (4 frases leídas) y 32 sintéticas a su nivel: sin
 * ventana erraba el 31 % de sus palabras y tardaba 4,5 s; con este piso, el 2 % y 2,2 s. Hablationx usa el mismo.
 */
export const MIN_FINAL_AUDIO_CTX = 500;

export function finalAudioCtx(samples: number): number {
  return Math.max(MIN_FINAL_AUDIO_CTX, partialAudioCtx(samples));
}

export async function requestWhisperText(
  whisperUrl: string,
  headers: Record<string, string> | undefined,
  chunks: Float32Array[],
  { audioCtx, retries }: { audioCtx?: number; retries: boolean },
): Promise<string | null> {
  // Merge all chunks into one buffer
  const totalSamples = chunks.reduce((acc, chunk) => acc + chunk.length, 0);
  const merged = new Float32Array(totalSamples);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  // Convert to WAV
  const wavBlob = float32ToWav(merged, SAMPLE_RATE);

  // Send to whisper-server
  const formData = new FormData();
  formData.append('file', wavBlob, 'audio.wav');
  formData.append('response_format', 'json');
  formData.append('temperature', '0.0');
  formData.append('language', 'es');
  formData.append('prompt', SPANISH_DICTATION_PROMPT);
  if (audioCtx) formData.append('audio_ctx', String(audioCtx));
  if (!retries) formData.append('temperature_inc', '0');

  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), retries ? WHISPER_FINAL_TIMEOUT_MS : WHISPER_PARTIAL_TIMEOUT_MS);
  try {
    const res = await fetch(`${whisperUrl}/inference`, {
      method: 'POST',
      body: formData,
      headers,
      signal: deadline.signal,
    }).catch(async (cause: unknown) => {
      // Nadie escuchando: la app instalada le habla directo y el navegador sólo dice «Load failed».
      throw deadline.signal.aborted ? cause : new Error(await noEarReason(), { cause });
    });

    // El proxy o el host contestan por él cuando no lo alcanzan.
    if (res.status >= 502 && res.status <= 504) throw new Error(await noEarReason());
    if (!res.ok) {
      throw new Error(`El oído (Whisper) contestó con un error (${res.status}).`);
    }

    const json = await res.json() as { text?: string };
    return cleanTranscript(json.text);
  } catch (err) {
    throw deadline.signal.aborted ? new Error('Whisper no contestó a tiempo. Probá de nuevo; si sigue así, reiniciá Daimon.') : err;
  } finally {
    clearTimeout(timer);
  }
}

/** Convert Float32Array audio to WAV blob. */
function float32ToWav(samples: Float32Array, sampleRate: number): Blob {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = samples.length * (bitsPerSample / 8);
  const headerSize = 44;

  const buffer = new ArrayBuffer(headerSize + dataSize);
  const view = new DataView(buffer);

  // WAV header
  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, headerSize + dataSize - 8, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true);  // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  // Convert float32 to int16
  let writeOffset = headerSize;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(writeOffset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    writeOffset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}
