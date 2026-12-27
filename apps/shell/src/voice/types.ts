import type { BubbleState } from '@daimon/core';

import { CLOUD_TTS_URL, LOCAL_TTS_BASE_URL } from './endpoints.js';

/** Fired continuously while audio is playing or being recorded. */
export interface AmplitudeUpdate {
  amplitude: number; // 0-1 RMS
}

/** A voice provider handles TTS output, optionally streaming amplitude. */
export interface VoiceProvider {
  readonly id: string;
  readonly label: string;

  /** Speak text. Fires onAmplitude callbacks live. Returns when done. */
  speak(text: string, opts: SpeakOptions, profile?: VoiceProfile): Promise<void>;

  /** Cancel any ongoing speech. */
  cancel(): void;

  /** Milisegundos hasta que no quede nada sonando (0 si ya está en silencio). */
  remainingMs?(): number;

  /**
   * Synthesize ahead of time (into the cache) so the next `speak` starts at once.
   * Resolves `true` when the phrase is in the cache. Never throws.
   */
  prefetch?(text: string, profile?: VoiceProfile): Promise<boolean>;

  /**
   * Suena un audio ya grabado (la risa de Daimon) donde iría una frase. Sólo lo tiene la voz
   * local: es la misma voz que grabó el audio.
   */
  playClip?(url: string, opts: SpeakOptions): Promise<void>;

  /** Whether this provider is ready (API key set, audio context available, etc.) */
  isAvailable(): boolean;
}

export interface SpeakOptions {
  onAmplitude?: (update: AmplitudeUpdate) => void;
  onStateChange?: (state: BubbleState) => void;
  lang?: string;
  /**
   * Encadenar con lo que ya está sonando en vez de cortarlo y esperar a que
   * termine. La promesa resuelve cuando el audio quedó PROGRAMADO, no cuando
   * terminó de sonar, así la oración siguiente se pega a esta sin hueco.
   */
  gapless?: boolean;
}

/** Identifies a named voice profile with provider-specific config. */
export interface VoiceProfile {
  id: string;
  label: string;
  providerId: 'browser' | 'elevenlabs' | 'local';
  /** Local voice pack id, ElevenLabs voice_id, or browser SpeechSynthesisVoice name filter */
  voiceRef: string;
  /** Additional provider params (model_id, stability, etc.) */
  params?: Record<string, unknown>;
}

/** El perfil que habla por el motor de nube elegido en Modelos. */
export const CLOUD_VOICE_PROFILE_ID = 'cloud';

/** Built-in voice profiles. More can be added by the user. */
export const VOICE_PROFILES: VoiceProfile[] = [
  {
    // La voz de Daimon: la de Marvin destilada a Piper (Task 5 of the
    // marvin-piper plan), real-time on CPU (RTF ~0.05), so it is the default
    // and the voice server's GPU stays free for the model. El id sigue siendo
    // `marvin-piper` (es el del voice pack); el nombre visible es "Daimon"
    //.
    id: 'marvin-piper',
    label: 'Daimon',
    providerId: 'local',
    voiceRef: 'marvin-piper',
    params: {
      endpoint: LOCAL_TTS_BASE_URL,
      language: 'es',
    },
  },
  {
    // Original Marvin: XTTS-v2 uses the user's reference recording, preserving
    // the timbre that identifies Daimon most closely. Kept selectable but runs
    // on CPU now (voice server launched with `voice:serve:cpu`, see
    // scripts/daimon) so it does not compete with the model for VRAM — RTF ~2.9
    // there, not real-time.
    id: 'marvin',
    label: 'Marvin original (XTTS, CPU)',
    providerId: 'local',
    voiceRef: import.meta.env.VITE_DAIMON_VOICE_ID ?? 'marvin',
    params: {
      endpoint: LOCAL_TTS_BASE_URL,
      language: 'es',
    },
  },
  {
    // Optional fast fallback: Piper pretrained voice (es-AR), real-time on CPU.
    // Not cloned — a different voice; offered for when speed matters over identity.
    id: 'daniela',
    label: 'Daniela',
    providerId: 'local',
    voiceRef: 'daniela',
    params: {
      endpoint: LOCAL_TTS_BASE_URL,
      language: 'es',
    },
  },
  {
    // Tercera voz de Piper, masculina y latina (es-MX). El servidor de voz la
    // baja sola de rhasspy/piper-voices la primera vez que se usa (63 MB).
    id: 'ald',
    label: 'Ald',
    providerId: 'local',
    voiceRef: 'ald',
    params: {
      endpoint: LOCAL_TTS_BASE_URL,
      language: 'es',
    },
  },
  {
    // Voz de nube: el host contesta como el servidor de voz local y por detrás
    // llama al proveedor elegido en Cerebro → Modelos (modelo y nombre de voz
    // viven en el host). Por eso es un perfil "local" con otro endpoint.
    id: CLOUD_VOICE_PROFILE_ID,
    label: 'Voz de nube',
    providerId: 'local',
    voiceRef: 'cloud',
    params: {
      endpoint: CLOUD_TTS_URL,
      language: 'es',
    },
  },
  {
    id: 'marvin-elevenlabs',
    label: 'Marvin ElevenLabs',
    providerId: 'elevenlabs',
    voiceRef: import.meta.env.VITE_ELEVENLABS_VOICE_ID ?? 'NFG5qt843uXKj4pFvR7C',
    params: {
      model_id: 'eleven_multilingual_v2',
      stability: 0.55,
      similarity_boost: 0.80,
      style: 0.25,
    },
  },
  {
    id: 'marvin-browser',
    label: 'Marvin Rapido (Browser)',
    providerId: 'browser',
    // Prefer a Spanish male voice; fallback to English male voices on Windows/Linux
    // Last-resort browser voice: preferí español latino (no de España) para que,
    // si alguna vez se usa, no suene con acento tan distinto al de marvin.
    voiceRef: 'Microsoft Raul|Raul|Google español de Estados Unidos|Microsoft Sabina|Sabina|Paulina|Pablo|Microsoft Pablo|Google español|David|Microsoft David|Daniel',
    params: {},
  },
];

// Daimon speaks with Marvin's Piper voice (real-time on CPU, no VRAM) unless
// the user deliberately picks the original XTTS clone in Settings.
export const DEFAULT_PROFILE_ID = 'marvin-piper';

export type VoiceEngineId = 'piper' | 'xtts' | 'cloud';

/** Los perfiles integrados que hablan con Piper; el resto de los locales es XTTS. */
const PIPER_PROFILE_IDS: readonly string[] = ['marvin-piper', 'daniela', 'ald'];

/**
 * Las voces que mandan el texto afuera para decirlo: la de nube (el host lo pasa
 * al proveedor elegido en Modelos) y ElevenLabs. La del navegador y las locales no.
 */
export function isCloudVoice(profile: VoiceProfile): boolean {
  return profile.id === CLOUD_VOICE_PROFILE_ID || profile.providerId === 'elevenlabs';
}

/**
 * Con qué motor local habla un perfil, para las cajitas de Cerebro → Modelos.
 * `null` si no es local (ElevenLabs, la voz del navegador). Una voz propia
 * importada es una clonación: XTTS.
 */
export function voiceEngineOf(profile: VoiceProfile): VoiceEngineId | null {
  if (profile.providerId !== 'local') return null;
  if (profile.id === CLOUD_VOICE_PROFILE_ID) return 'cloud';
  return PIPER_PROFILE_IDS.includes(profile.id) ? 'piper' : 'xtts';
}
