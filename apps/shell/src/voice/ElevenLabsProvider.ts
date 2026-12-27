import type { VoiceProfile, VoiceProvider, SpeakOptions } from './types.js';

/**
 * La clave, sólo en desarrollo. Una variable `VITE_*` queda escrita en el JavaScript que se reparte:
 * compilada en el instalador, la podría leer cualquiera. La voz en la nube de la app sale por el host.
 */
function devApiKey(): string | undefined {
  return import.meta.env.DEV ? import.meta.env.VITE_ELEVENLABS_API_KEY : undefined;
}

/**
 * ElevenLabs TTS provider. Downloads the whole phrase, then plays it through WebAudio
 * with real amplitude; while downloading, the amplitude is simulated.
 */
export class ElevenLabsProvider implements VoiceProvider {
  readonly id = 'elevenlabs';
  readonly label = 'ElevenLabs';

  private currentController: AbortController | null = null;

  isAvailable(): boolean {
    return !!devApiKey() && typeof AudioContext !== 'undefined';
  }

  cancel(): void {
    this.currentController?.abort();
    this.currentController = null;
  }

  async speak(text: string, opts: SpeakOptions, profile?: VoiceProfile): Promise<void> {
    this.cancel();

    const apiKey = devApiKey();
    if (!apiKey) throw new Error('Falta la clave de ElevenLabs.');

    const voiceId = profile?.voiceRef ?? import.meta.env.VITE_ELEVENLABS_VOICE_ID ?? 'NFG5qt843uXKj4pFvR7C';
    const params = profile?.params ?? {};

    const controller = new AbortController();
    this.currentController = controller;

    opts.onStateChange?.('speaking');

    const response = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}/stream`,
      {
        method: 'POST',
        headers: {
          'xi-api-key': apiKey,
          'Content-Type': 'application/json',
          Accept: 'audio/mpeg',
        },
        body: JSON.stringify({
          text,
          model_id: params.model_id ?? 'eleven_multilingual_v2',
          voice_settings: {
            stability: params.stability ?? 0.55,
            similarity_boost: params.similarity_boost ?? 0.80,
            style: params.style ?? 0.25,
            use_speaker_boost: true,
          },
        }),
        signal: controller.signal,
      },
    );

    if (!response.ok) {
      throw new Error(`ElevenLabs error: ${response.status} ${await response.text()}`);
    }

    try {
      await this._streamAudio(response, opts, controller.signal);
    } finally {
      opts.onStateChange?.('idle');
      opts.onAmplitude?.({ amplitude: 0 });
    }
  }

  private async _streamAudio(response: Response, opts: SpeakOptions, signal: AbortSignal): Promise<void> {
    const audioCtx = new AudioContext();
    try {
      const encoded = await this._download(response, opts);
      const audioBuffer = await audioCtx.decodeAudioData(encoded);
      // Cortada mientras se preparaba: abortar el pedido ya no alcanza, no tiene que llegar a sonar.
      // En pausa (la política de sonido del navegador) la frase no termina nunca.
      if (audioCtx.state === 'suspended') {
        // Si el navegador no lo deja sonar, `resume` queda esperando: cortar tiene que poder más.
        await new Promise<void>((resolve, reject) => {
          signal.addEventListener('abort', () => resolve(), { once: true });
          audioCtx.resume().then(resolve, reject);
        });
      }
      signal.throwIfAborted();
      await this._play(audioCtx, audioBuffer, opts, signal);
      signal.throwIfAborted();
    } finally {
      await audioCtx.close();
    }
  }

  private async _download(response: Response, opts: SpeakOptions): Promise<ArrayBuffer> {
    const reader = response.body!.getReader();
    const chunks: Uint8Array[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      // Simulate amplitude during the download for responsiveness
      opts.onAmplitude?.({ amplitude: 0.3 + Math.random() * 0.4 });
    }
    const buffer = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
    let offset = 0;
    for (const chunk of chunks) {
      buffer.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return buffer.buffer;
  }

  /** Vuelve cuando la frase terminó de sonar o la cortaron. */
  private _play(audioCtx: AudioContext, audioBuffer: AudioBuffer, opts: SpeakOptions, signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve) => {
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;

      const source = audioCtx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(analyser);
      analyser.connect(audioCtx.destination);

      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      const monitorAmplitude = () => {
        analyser.getByteTimeDomainData(dataArray);
        let sum = 0;
        for (const sample of dataArray) sum += ((sample - 128) / 128) ** 2;
        opts.onAmplitude?.({ amplitude: Math.sqrt(sum / dataArray.length) * 4 });
        rafId = requestAnimationFrame(monitorAmplitude);
      };
      let rafId = requestAnimationFrame(monitorAmplitude);

      const stop = () => source.stop();
      signal.addEventListener('abort', stop, { once: true });
      source.onended = () => {
        cancelAnimationFrame(rafId);
        signal.removeEventListener('abort', stop);
        resolve();
      };
      source.start();
    });
  }
}
