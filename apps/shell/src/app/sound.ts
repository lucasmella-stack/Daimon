type WindowWithWebkitAudio = Window & {
  webkitAudioContext?: typeof AudioContext;
};

function getAudioContext(): AudioContext | null {
  const Ctx = window.AudioContext ?? (window as WindowWithWebkitAudio).webkitAudioContext;
  return Ctx ? new Ctx() : null;
}

function playTones(tones: Array<{ frequency: number; offset: number; duration: number; volume: number }>): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    for (const tone of tones) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = now + tone.offset;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(tone.frequency, start);
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(tone.volume, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + tone.duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + tone.duration);
    }
  } catch {
    // optional
  }
}

export function playVoiceActivate(): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const tone = (freq: number, start: number, dur: number, vol: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(vol, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + dur);
    };

    // Soft rising crystal arpeggio C5→E5→G5→C6
    tone(523.25, now,        0.55, 0.07);
    tone(659.25, now + 0.07, 0.50, 0.055);
    tone(783.99, now + 0.14, 0.60, 0.04);
    tone(1046.5, now + 0.21, 0.70, 0.03);
  } catch {
    // optional
  }
}

export function playTurnCue(kind: 'received' | 'cloud' | 'complete' | 'error'): void {
  if (kind === 'received') {
    playTones([{ frequency: 440, offset: 0, duration: 0.12, volume: 0.035 }]);
    return;
  }
  if (kind === 'cloud') {
    playTones([
      { frequency: 659.25, offset: 0, duration: 0.13, volume: 0.035 },
      { frequency: 987.77, offset: 0.08, duration: 0.16, volume: 0.028 },
    ]);
    return;
  }
  if (kind === 'error') {
    playTones([{ frequency: 220, offset: 0, duration: 0.18, volume: 0.035 }]);
    return;
  }
  playTones([
    { frequency: 523.25, offset: 0, duration: 0.11, volume: 0.028 },
    { frequency: 783.99, offset: 0.07, duration: 0.14, volume: 0.022 },
  ]);
}
