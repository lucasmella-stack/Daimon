import { LOCAL_TTS_BASE_URL } from './endpoints.js';
import type { VoiceProfile } from './types.js';

const TARGET_SAMPLE_RATE = 24_000;
const MAX_REFERENCE_SECONDS = 30;

export interface ConvertedVoicePack {
  profile: VoiceProfile;
  wavBlob: Blob;
  sourceName: string;
}

export async function convertAudioFileToVoicePack(file: File): Promise<ConvertedVoicePack> {
  if (!file.type.startsWith('audio/') && !/\.(mp3|wav|m4a|ogg)$/i.test(file.name)) {
    throw new Error('El archivo debe ser audio: mp3, wav, m4a u ogg.');
  }

  const audioContext = new AudioContext();
  try {
    const sourceBuffer = await audioContext.decodeAudioData(await file.arrayBuffer());
    const referenceBuffer = await resampleToMono(sourceBuffer);
    const wavBlob = encodePcm16Wav(referenceBuffer);
    const label = labelFromFilename(file.name);
    const id = `custom-${slugify(label)}-${crypto.randomUUID().slice(0, 8)}`;

    return {
      profile: {
        id,
        label,
        providerId: 'local',
        voiceRef: id,
        params: {
          // Una sola fuente de verdad para el origen del TTS: reimplementarla acá
          // se desincronizaba del resolver (ignoraba el backend host de Tailscale).
          endpoint: LOCAL_TTS_BASE_URL,
          language: 'es',
          referenceStorageKey: id,
          source: 'custom-upload',
        },
      },
      wavBlob,
      sourceName: file.name,
    };
  } finally {
    audioContext.close();
  }
}

async function resampleToMono(audioBuffer: AudioBuffer): Promise<AudioBuffer> {
  const frameCount = Math.min(
    audioBuffer.length,
    Math.floor(audioBuffer.sampleRate * MAX_REFERENCE_SECONDS),
  );
  const monoBuffer = new AudioBuffer({
    length: frameCount,
    numberOfChannels: 1,
    sampleRate: audioBuffer.sampleRate,
  });
  const monoData = monoBuffer.getChannelData(0);

  for (let i = 0; i < frameCount; i += 1) {
    let sum = 0;
    for (let channel = 0; channel < audioBuffer.numberOfChannels; channel += 1) {
      sum += audioBuffer.getChannelData(channel)[i] ?? 0;
    }
    monoData[i] = sum / audioBuffer.numberOfChannels;
  }

  if (audioBuffer.sampleRate === TARGET_SAMPLE_RATE) return monoBuffer;

  const outputFrames = Math.ceil((frameCount / audioBuffer.sampleRate) * TARGET_SAMPLE_RATE);
  const offlineContext = new OfflineAudioContext(1, outputFrames, TARGET_SAMPLE_RATE);
  const source = offlineContext.createBufferSource();
  source.buffer = monoBuffer;
  source.connect(offlineContext.destination);
  source.start();
  return offlineContext.startRendering();
}

function encodePcm16Wav(audioBuffer: AudioBuffer): Blob {
  const samples = audioBuffer.getChannelData(0);
  const byteRate = audioBuffer.sampleRate * 2;
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, audioBuffer.sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    offset += 2;
  }

  return new Blob([new Uint8Array(buffer)], { type: 'audio/wav' });
}

function writeAscii(view: DataView, offset: number, value: string): void {
  for (let i = 0; i < value.length; i += 1) {
    view.setUint8(offset + i, value.charCodeAt(i));
  }
}

function labelFromFilename(filename: string): string {
  const clean = filename.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
  return clean.length > 0 ? titleCase(clean) : 'Custom Voice';
}

function titleCase(value: string): string {
  return value.replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'voice';
}