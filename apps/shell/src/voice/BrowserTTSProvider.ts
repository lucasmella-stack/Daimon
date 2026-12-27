import type { VoiceProfile, VoiceProvider, SpeakOptions } from './types.js';

/**
 * Browser native TTS provider via Web Speech API.
 * Automatically selects the closest match to the profile's voiceRef pattern.
 */
export class BrowserTTSProvider implements VoiceProvider {
  readonly id = 'browser';
  readonly label = 'Browser TTS';

  private currentUtterance: SpeechSynthesisUtterance | null = null;
  private ampInterval: ReturnType<typeof setInterval> | null = null;

  isAvailable(): boolean {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  cancel(): void {
    if (this.currentUtterance) {
      window.speechSynthesis.cancel();
      this.currentUtterance = null;
    }
    if (this.ampInterval) {
      clearInterval(this.ampInterval);
      this.ampInterval = null;
    }
  }

  async speak(text: string, opts: SpeakOptions, profile?: VoiceProfile): Promise<void> {
    this.cancel();

    const synth = window.speechSynthesis;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = opts.lang ?? 'es-ES';

    // Select best matching voice from the voiceRef pattern
    const voice = await this._selectVoice(profile?.voiceRef);
    if (voice) utterance.voice = voice;

    // Tune pitch/rate for a deep Marvin-like tone on fallback
    const isMarvin = profile?.id === 'marvin' || profile?.id === 'marvin-browser';
    utterance.pitch = isMarvin ? 0.75 : 1.0;
    utterance.rate = isMarvin ? 0.88 : 1.0;
    utterance.volume = 1.0;

    this.currentUtterance = utterance;

    return new Promise<void>((resolve, reject) => {
      opts.onStateChange?.('speaking');

      this.ampInterval = setInterval(() => {
        opts.onAmplitude?.({ amplitude: 0.25 + Math.random() * 0.45 });
      }, 80);

      utterance.onend = () => {
        this._cleanup();
        opts.onAmplitude?.({ amplitude: 0 });
        opts.onStateChange?.('idle');
        resolve();
      };

      utterance.onerror = (e) => {
        this._cleanup();
        opts.onAmplitude?.({ amplitude: 0 });
        opts.onStateChange?.('idle');
        reject(e);
      };

      // Chrome bug: after cancel() the synth can be paused — resume() unblocks it
      synth.resume();
      synth.speak(utterance);
    });
  }

  private _cleanup(): void {
    this.currentUtterance = null;
    if (this.ampInterval) {
      clearInterval(this.ampInterval);
      this.ampInterval = null;
    }
  }

  /** Pick the first voice whose name or lang matches any pattern in the |-separated voiceRef. */
  private async _selectVoice(voiceRef?: string): Promise<SpeechSynthesisVoice | null> {
    if (!voiceRef) return null;

    const voices = await this._getVoices();
    const patterns = voiceRef.split('|').map((p) => p.toLowerCase().trim());

    return (
      voices.find((v) =>
        patterns.some(
          (p) => v.name.toLowerCase().includes(p) || v.lang.toLowerCase().includes(p),
        ),
      ) ?? null
    );
  }

  private _getVoices(): Promise<SpeechSynthesisVoice[]> {
    return new Promise((resolve) => {
      const voices = window.speechSynthesis.getVoices();
      if (voices.length > 0) {
        resolve(voices);
        return;
      }
      window.speechSynthesis.onvoiceschanged = () => {
        resolve(window.speechSynthesis.getVoices());
      };
    });
  }
}
