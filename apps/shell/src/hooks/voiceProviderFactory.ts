import {
  BrowserTTSProvider,
  DEFAULT_PROFILE_ID,
  ElevenLabsProvider,
  LocalVoiceProvider,
  VOICE_PROFILES,
} from '../voice/index.js';
import type { VoiceProfile, VoiceProvider } from '../voice/index.js';
import { messageOf } from '../app/errorText';

export function buildProvider(profile: VoiceProfile): VoiceProvider {
  if (profile.providerId === 'local') {
    return new LocalVoiceProvider();
  }
  if (profile.providerId === 'elevenlabs') {
    const provider = new ElevenLabsProvider();
    if (provider.isAvailable()) return provider;
  }
  return new BrowserTTSProvider();
}

export function getFallbackProfile(): VoiceProfile {
  const profile = VOICE_PROFILES.find((candidate) => candidate.id === DEFAULT_PROFILE_ID)
    ?? VOICE_PROFILES[0];
  if (!profile) throw new Error('No voice profiles configured.');
  return profile;
}

export function getBrowserFallbackProfile(): VoiceProfile {
  return VOICE_PROFILES.find((profile) => profile.id === 'marvin-browser') ?? getFallbackProfile();
}

export function errorToMessage(error: unknown): string {
  return messageOf(error, 'Error inesperado en el sistema de voz.');
}
