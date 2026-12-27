/**
 * El micrófono de Hablationx: manos libres, como Skydive. Manda trozos de PCM de 16 bits a 16 kHz
 * al host, que detecta la voz y la transcribe con el Whisper local; acá no se decide nada.
 */
import { openMicrophone } from "./microphone";

const SAMPLE_RATE = 16_000;
/** Un trozo cada 250 ms: el oído del host corta una frase tras 0,65 s de silencio. */
const CHUNK_SAMPLES = SAMPLE_RATE / 4;
const RECORDER_WORKLET_URL = "/worklets/whisper-recorder-processor.js";

export interface MicStream {
  stop(): void;
}

/** Float32 de −1 a 1 → PCM de 16 bits little-endian, en base64. */
export function float32ToPcm16Base64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, index) => {
    const clamped = Math.max(-1, Math.min(1, sample));
    view.setInt16(index * 2, Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff), true);
  });
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export async function streamMicrophone(onChunk: (pcmBase64: string) => void): Promise<MicStream> {
  const stream = await openMicrophone({
    audio: { sampleRate: SAMPLE_RATE, channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: false },
  });
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  try {
    await context.audioWorklet.addModule(RECORDER_WORKLET_URL);
  } catch (err) {
    stream.getTracks().forEach((track) => track.stop());
    void context.close();
    throw err;
  }
  const source = context.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(context, "whisper-recorder-processor", {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
  });
  let pending: Float32Array[] = [];
  let count = 0;
  node.port.onmessage = (event: MessageEvent<unknown>) => {
    if (!(event.data instanceof Float32Array)) return;
    pending.push(event.data);
    count += event.data.length;
    if (count < CHUNK_SAMPLES) return;
    const chunk = new Float32Array(count);
    let offset = 0;
    for (const part of pending) {
      chunk.set(part, offset);
      offset += part.length;
    }
    pending = [];
    count = 0;
    onChunk(float32ToPcm16Base64(chunk));
  };
  source.connect(node);
  node.connect(context.destination);
  return {
    stop() {
      node.port.onmessage = null;
      source.disconnect();
      node.disconnect();
      stream.getTracks().forEach((track) => track.stop());
      void context.close();
    },
  };
}
