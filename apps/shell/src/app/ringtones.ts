// Synthesized alert tones for radar trackers — Web Audio API, no asset files.
// Each object on the radar can carry its own ringtone for the proximity alarm
// and the "make it ring" action.

export const RINGTONES = [
  'Radar',
  'Cristal',
  'Señal',
  'Pulso',
  'Eco',
  'Naturaleza',
  'Campanilla',
  'Digital',
] as const;

export type RingtoneName = (typeof RINGTONES)[number];

// Sweep sounds for the radar "mapping" mode. Detector behaves like a metal
// detector: the click rises in pitch as a tracker gets closer.
export const SWEEP_SOUNDS = ['Detector', 'Sonar', 'Geiger'] as const;
export type SweepSound = (typeof SWEEP_SOUNDS)[number];

type WindowWithWebkitAudio = Window & { webkitAudioContext?: typeof AudioContext };

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

class RingtoneService {
  private context: AudioContext | null = null;
  private playing = false;
  private oscillators: OscillatorNode[] = [];
  private gains: GainNode[] = [];

  isAvailable(): boolean {
    return typeof window !== 'undefined' && !!(window.AudioContext ?? (window as WindowWithWebkitAudio).webkitAudioContext);
  }

  private getContext(): AudioContext | null {
    const Ctor = window.AudioContext ?? (window as WindowWithWebkitAudio).webkitAudioContext;
    if (!Ctor) return null;
    if (!this.context) this.context = new Ctor();
    if (this.context.state === 'suspended') void this.context.resume();
    return this.context;
  }

  /** Play a ringtone for `duration` ms. Replaces any tone already sounding. */
  async play(name: RingtoneName, duration = 2000): Promise<void> {
    if (this.playing) this.stop();
    const ctx = this.getContext();
    if (!ctx) return;
    this.playing = true;
    try {
      await this.render(name, ctx, duration);
    } finally {
      this.playing = false;
    }
  }

  /** Short audition of a ringtone, for the config preview button. */
  async preview(name: RingtoneName): Promise<void> {
    await this.play(name, 800);
  }

  /**
   * One sweep blip for the radar mapping. `proximity` 0 (nothing/far) → 1
   * (right here) drives the pitch — the metal-detector "getting warmer" cue.
   * One-shot and independent of play(), so it can tick over a ringing tone.
   */
  sweepTick(kind: SweepSound, proximity: number): void {
    const ctx = this.getContext();
    if (!ctx) return;
    const p = Math.min(1, Math.max(0, proximity));
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    if (kind === 'Sonar') {
      const freq = 700 + p * 700;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.6, now + 0.25);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.22, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
      osc.start(now);
      osc.stop(now + 0.32);
    } else if (kind === 'Geiger') {
      osc.type = 'square';
      osc.frequency.setValueAtTime(1100 + p * 900, now);
      gain.gain.setValueAtTime(0.16, now);
      gain.gain.setValueAtTime(0, now + 0.014);
      osc.start(now);
      osc.stop(now + 0.02);
    } else {
      // Detector
      osc.type = 'square';
      osc.frequency.setValueAtTime(520 + p * 1200, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.18, now + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.07);
      osc.start(now);
      osc.stop(now + 0.08);
    }
  }

  stop(): void {
    for (const osc of this.oscillators) {
      try {
        osc.stop();
      } catch {
        // already stopped
      }
    }
    for (const gain of this.gains) {
      try {
        gain.disconnect();
      } catch {
        // already disconnected
      }
    }
    this.oscillators = [];
    this.gains = [];
    this.playing = false;
  }

  private voice(
    ctx: AudioContext,
    type: OscillatorType,
    freq: number,
    start: number,
    stop: number,
  ): GainNode {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    osc.connect(gain);
    gain.connect(ctx.destination);
    this.oscillators.push(osc);
    this.gains.push(gain);
    osc.start(start);
    osc.stop(stop);
    return gain;
  }

  private async render(name: RingtoneName, ctx: AudioContext, duration: number): Promise<void> {
    switch (name) {
      case 'Cristal':
        return this.repeat(duration, 350, () => {
          [2400, 3200, 4000].forEach((freq, idx) => {
            const t = ctx.currentTime + idx * 0.02;
            const gain = this.voice(ctx, 'sine', freq, t, t + 0.3);
            gain.gain.setValueAtTime(0.15, t);
            gain.gain.exponentialRampToValueAtTime(0.01, t + 0.25);
          });
        });
      case 'Señal':
        return this.repeatIndexed(duration, 150, (i) => {
          const t = ctx.currentTime;
          const gain = this.voice(ctx, 'square', i % 2 === 0 ? 880 : 1100, t, t + 0.15);
          gain.gain.setValueAtTime(0.2, t);
          gain.gain.setValueAtTime(0, t + 0.12);
        });
      case 'Pulso':
        return this.repeat(duration, 550, () => {
          const t = ctx.currentTime;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(150, t);
          osc.frequency.exponentialRampToValueAtTime(80, t + 0.4);
          gain.gain.setValueAtTime(0.5, t);
          gain.gain.exponentialRampToValueAtTime(0.01, t + 0.5);
          osc.connect(gain);
          gain.connect(ctx.destination);
          this.oscillators.push(osc);
          this.gains.push(gain);
          osc.start(t);
          osc.stop(t + 0.5);
        });
      case 'Eco':
        return this.repeat(duration, 750, () => {
          for (let e = 0; e < 4; e += 1) {
            const t = ctx.currentTime + e * 0.1;
            const gain = this.voice(ctx, 'sine', 600 - e * 50, t, t + 0.2);
            gain.gain.setValueAtTime(0.3 / (e + 1), t);
            gain.gain.exponentialRampToValueAtTime(0.01, t + 0.15);
          }
        });
      case 'Naturaleza':
        return this.repeat(duration, 450, () => {
          const t = ctx.currentTime;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(1800, t);
          osc.frequency.exponentialRampToValueAtTime(2400, t + 0.05);
          osc.frequency.exponentialRampToValueAtTime(1600, t + 0.15);
          gain.gain.setValueAtTime(0.25, t);
          gain.gain.exponentialRampToValueAtTime(0.01, t + 0.2);
          osc.connect(gain);
          gain.connect(ctx.destination);
          this.oscillators.push(osc);
          this.gains.push(gain);
          osc.start(t);
          osc.stop(t + 0.25);
        });
      case 'Campanilla':
        return this.repeat(duration, 650, () => {
          [523, 659, 784, 1047].forEach((freq, idx) => {
            const t = ctx.currentTime;
            const gain = this.voice(ctx, 'sine', freq, t, t + 0.6);
            gain.gain.setValueAtTime(0.2 / (idx + 1), t);
            gain.gain.exponentialRampToValueAtTime(0.01, t + 0.5);
          });
        });
      case 'Digital': {
        const notes = [523, 659, 784, 659, 523];
        return this.repeatIndexed(duration, 180, (i) => {
          const t = ctx.currentTime;
          const gain = this.voice(ctx, 'square', notes[i % notes.length] ?? 523, t, t + 0.1);
          gain.gain.setValueAtTime(0.15, t);
          gain.gain.setValueAtTime(0, t + 0.08);
        });
      }
      case 'Radar':
      default:
        return this.repeat(duration, 450, () => {
          const t = ctx.currentTime;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(1200, t);
          osc.frequency.exponentialRampToValueAtTime(800, t + 0.15);
          gain.gain.setValueAtTime(0.4, t);
          gain.gain.exponentialRampToValueAtTime(0.01, t + 0.3);
          osc.connect(gain);
          gain.connect(ctx.destination);
          this.oscillators.push(osc);
          this.gains.push(gain);
          osc.start(t);
          osc.stop(t + 0.3);
        });
    }
  }

  private async repeat(duration: number, gap: number, beat: () => void): Promise<void> {
    const beats = Math.max(1, Math.floor(duration / gap));
    for (let i = 0; i < beats && this.playing; i += 1) {
      beat();
      await sleep(gap);
    }
  }

  private async repeatIndexed(
    duration: number,
    gap: number,
    beat: (i: number) => void,
  ): Promise<void> {
    const beats = Math.max(1, Math.floor(duration / gap));
    for (let i = 0; i < beats && this.playing; i += 1) {
      beat(i);
      await sleep(gap);
    }
  }
}

export const ringtoneService = new RingtoneService();
