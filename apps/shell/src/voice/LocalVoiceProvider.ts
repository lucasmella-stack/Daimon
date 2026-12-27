import type { SpeakOptions, VoiceProfile, VoiceProvider } from './types.js';
import { hostHeaders } from '../app/http';
import { daimonKeyHeaders } from '../app/remote';
import { CLOUD_TTS_URL, LOCAL_TTS_BASE_URL } from './endpoints.js';
import { audioCacheGet, audioCachePut } from './audioCacheStorage.js';
import { getStringParam } from './params.js';
import { AudioTimeline } from './audioTimeline.js';
import {
  createResampleState,
  mergeChunksToBlob,
  pcm16ToFloat32,
  resampleContinuous,
} from './pcmAudio.js';

const DEFAULT_ENDPOINT = LOCAL_TTS_BASE_URL;
const DEFAULT_SAMPLE_RATE = 24000;
const BYTES_PER_SAMPLE = 2;
const MIN_FLUSH_SECONDS = 0.08;
const PREBUFFER_SECONDS = 1.2;
const MIN_PLAYABLE_SECONDS = 0.2;
const LEAD_IN_SECONDS = 0.02;
const CHUNK_EDGE_FADE_SECONDS = 0.006;
const MIN_CHUNK_EDGE_FADE_SECONDS = 0.0015;
const SILENCE_PAD_SAMPLES = 480; // 20ms of silence at 24kHz to prevent pops

interface LocalTtsPayload {
  text: string;
  voice_id: string;
  language: string;
}

/**
 * Al host (voz de nube) se le habla con sus cabeceras. Al servidor de voz local, sólo con la
 * clave compartida (nunca la sesión de la cuenta): la pide cuando lo abrieron a la red para un
 * shell remoto por tailnet; desde esta máquina no hace falta.
 */
export function ttsHeaders(endpoint: string): Record<string, string> {
  const json = { 'Content-Type': 'application/json' };
  return endpoint === CLOUD_TTS_URL ? hostHeaders(json) : { ...json, ...daimonKeyHeaders() };
}

function getEndpoint(profile?: VoiceProfile): string {
  return getStringParam(profile?.params, 'endpoint') ?? DEFAULT_ENDPOINT;
}

function getLanguage(opts: SpeakOptions, profile?: VoiceProfile): string {
  return getStringParam(profile?.params, 'language') ?? opts.lang?.split('-')[0] ?? 'es';
}

export class LocalVoiceProvider implements VoiceProvider {
  readonly id = 'local';
  readonly label = 'Local Voice (Piper / XTTS stream)';

  private currentController: AbortController | null = null;
  private scheduledSources: AudioBufferSourceNode[] = [];
  private rafId: number | null = null;

  // Persistent AudioContext — reused across speak() calls to prevent race conditions
  private persistentContext: AudioContext | null = null;
  private persistentAnalyser: AnalyserNode | null = null;
  private lastSampleRate = DEFAULT_SAMPLE_RATE;

  private getOrCreateContext(sampleRate: number): { ctx: AudioContext; analyser: AnalyserNode } {
    // Reuse existing context if sample rate matches and it's still open
    if (
      this.persistentContext &&
      this.persistentContext.state !== 'closed' &&
      this.lastSampleRate === sampleRate &&
      this.persistentAnalyser
    ) {
      return { ctx: this.persistentContext, analyser: this.persistentAnalyser };
    }

    // Close stale context if any
    if (this.persistentContext && this.persistentContext.state !== 'closed') {
      try { this.persistentContext.close(); } catch { /* ignore */ }
    }

    const ctx = new AudioContext({ latencyHint: 'interactive', sampleRate });
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.connect(ctx.destination);

    this.persistentContext = ctx;
    this.persistentAnalyser = analyser;
    this.lastSampleRate = sampleRate;
    return { ctx, analyser };
  }

  /**
   * Milisegundos hasta que deje de sonar. El reloj del contexto marca lo que ya se MEZCLÓ, no
   * lo que ya SONÓ: entre medio está el buffer del sistema (`outputLatency`). Sin contarlo,
   * quien esperaba este tiempo para volver a escuchar oía el final de la frase.
   */
  remainingMs(): number {
    const ctx = this.persistentContext;
    if (!ctx || ctx.state === 'closed') return 0;
    const outputLatency = ctx.outputLatency || ctx.baseLatency || 0;
    return Math.ceil(this.timeline.remainingSeconds(ctx.currentTime - outputLatency) * 1000);
  }

  isAvailable(): boolean {
    return typeof fetch !== 'undefined' && typeof AudioContext !== 'undefined';
  }

  /**
   * Mide la voz mientras suene algo y se apaga sola al terminar. Vive lo que vive el SONIDO, no
   * lo que tarda `speak()`: encadenando, `speak()` vuelve cuando la frase quedó programada.
   */
  private _startAmplitudeMonitor(
    audioContext: AudioContext,
    analyser: AnalyserNode,
    opts: SpeakOptions,
  ): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    const dataArray = new Uint8Array(analyser.frequencyBinCount);
    const tick = () => {
      this.rafId = null;
      if (this.remainingMs() <= 0) {
        opts.onAmplitude?.({ amplitude: 0 });
        return;
      }
      analyser.getByteTimeDomainData(dataArray);
      let sum = 0;
      for (let i = 0; i < dataArray.length; i++) {
        const n = ((dataArray[i] ?? 128) - 128) / 128;
        sum += n * n;
      }
      const rms = Math.sqrt(sum / dataArray.length);
      opts.onAmplitude?.({ amplitude: Math.min(1, rms * 4) });
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  cancel(): void {
    this.currentController?.abort();
    this.currentController = null;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    for (const src of this.scheduledSources) {
      try {
        src.stop();
      } catch {
        // already stopped
      }
    }
    this.scheduledSources = [];
    this.timeline.clear();
    // NOTE: We do NOT close the AudioContext here — it will be reused.
  }

  /** Sentences being synthesized ahead of playback, by `voiceId::text`. */
  private prefetches = new Map<string, Promise<boolean>>();

  /** Cursor compartido: dónde termina lo último programado, para pegar la frase siguiente. */
  private timeline = new AudioTimeline(LEAD_IN_SECONDS);

  /**
   * Synthesize `text` now and park it in the cache. Replies are spoken one
   * sentence at a time; without this each sentence was requested only after
   * the previous one finished playing (plus the stream's prebuffer), which
   * made paragraphs sound like "sentence, pause, sentence". Never throws: a
   * failed prefetch just means `speak` synthesizes as before. Resolves `true`
   * when the phrase ended up in the cache.
   */
  async prefetch(text: string, profile?: VoiceProfile): Promise<boolean> {
    const voiceId = profile?.voiceRef ?? 'marvin-piper';
    const key = `${voiceId}::${text}`;
    const inflight = this.prefetches.get(key);
    if (inflight) return inflight;
    const job = (async (): Promise<boolean> => {
      try {
        if (await audioCacheGet(text, voiceId)) return true;
        const endpoint = getEndpoint(profile).replace(/\/$/, '');
        const payload: LocalTtsPayload = { text, voice_id: voiceId, language: getLanguage({}, profile) };
        const response = await fetch(`${endpoint}/v1/tts/stream`, {
          method: 'POST',
          headers: ttsHeaders(endpoint),
          body: JSON.stringify(payload),
        });
        if (!response.ok || !response.body) return false;
        const sampleRate = Number(response.headers.get('X-Daimon-Sample-Rate')) || DEFAULT_SAMPLE_RATE;
        const chunks: Uint8Array[] = [];
        const reader = response.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.length) chunks.push(value);
        }
        if (chunks.length === 0) return false;
        await audioCachePut(text, voiceId, mergeChunksToBlob(chunks), sampleRate);
        return true;
      } catch {
        // Best effort: the sentence will be synthesized when it is spoken.
        return false;
      } finally {
        this.prefetches.delete(key);
      }
    })();
    this.prefetches.set(key, job);
    return job;
  }

  async speak(text: string, opts: SpeakOptions, profile?: VoiceProfile): Promise<void> {
    // Encadenando NO se corta lo que suena: esta frase se programa detrás.
    if (!opts.gapless) this.cancel();

    const controller = new AbortController();
    this.currentController = controller;
    const voiceId = profile?.voiceRef ?? 'marvin-piper';
    try {
      // A sentence still being prefetched is about to land in the cache: wait
      // for it instead of opening a second, competing synthesis.
      const pending = this.prefetches.get(`${voiceId}::${text}`);
      if (pending) await pending;
      if (controller.signal.aborted) return;
      // Cache hit: a phrase synthesized before (greetings, confirmations, proactive
      // lines) plays back instantly — no synth latency, no round-trip to the server.
      const cached = await audioCacheGet(text, voiceId);
      if (cached && !controller.signal.aborted) {
        try {
          await this._playCachedPcm(cached.pcmBlob, cached.sampleRate, opts, controller.signal);
          return;
        } catch {
          // Cached playback hiccup (rare) — fall through to a fresh synth, never throw.
        }
      }

      const endpoint = getEndpoint(profile).replace(/\/$/, '');
      const payload: LocalTtsPayload = {
        text,
        voice_id: voiceId,
        language: getLanguage(opts, profile),
      };

      const response = await fetch(`${endpoint}/v1/tts/stream`, {
        method: 'POST',
        headers: ttsHeaders(endpoint),
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`La voz contestó con un error (${response.status}): ${await response.text()}`);
      }
      if (!response.body) {
        throw new Error('La voz contestó sin audio.');
      }

      const sampleRate = Number(response.headers.get('X-Daimon-Sample-Rate')) || DEFAULT_SAMPLE_RATE;
      const captured: Uint8Array[] = [];
      const didPlayStream = await this._consumeStream(response.body, sampleRate, opts, controller.signal, captured);
      if (didPlayStream && !controller.signal.aborted && captured.length > 0) {
        // Persist the freshly synthesized PCM so the next time this phrase is spoken
        // it is served from the cache. Fire-and-forget; cache failures are non-fatal.
        void audioCachePut(text, voiceId, mergeChunksToBlob(captured), sampleRate);
      }
      if (!didPlayStream && !controller.signal.aborted) {
        await this._speakWavFallback(endpoint, payload, sampleRate, opts, controller.signal);
      }
    } finally {
      this._settle(controller, opts);
    }
  }

  /**
   * Fin de una frase. Encadenada puede quedar programada y sonando: ahí no se apaga nada. Antes
   * se avisaba «idle» y se olvidaban las fuentes igual, y mientras Daimon hablaba la app creía
   * que no: no se lo podía interrumpir y la cara no se movía.
   */
  private _settle(controller: AbortController, opts: SpeakOptions): void {
    // Otra frase tomó el lugar de esta: el estado ahora es suyo.
    if (this.currentController !== null && this.currentController !== controller) return;
    this.currentController = null;
    if (opts.gapless && !controller.signal.aborted && this.remainingMs() > 0) return;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    opts.onAmplitude?.({ amplitude: 0 });
    opts.onStateChange?.('idle');
  }

  /** Audios ya bajados de la app (la risa), por URL: se piden una sola vez. */
  private clips = new Map<string, Promise<ArrayBuffer>>();

  /**
   * Suena un audio grabado (la risa de Daimon) en la misma línea de tiempo que las frases:
   * pegado a la anterior cuando se encadena, cortado por `cancel()` como cualquier frase.
   */
  async playClip(url: string, opts: SpeakOptions): Promise<void> {
    if (!opts.gapless) this.cancel();
    const controller = new AbortController();
    this.currentController = controller;
    try {
      let pending = this.clips.get(url);
      if (!pending) {
        pending = fetch(url).then(async (response) => {
          if (!response.ok) throw new Error(`No se pudo leer el audio ${url}: ${response.status}`);
          return response.arrayBuffer();
        });
        this.clips.set(url, pending);
        // Un fallo no queda guardado: la próxima risa lo vuelve a intentar.
        pending.catch(() => this.clips.delete(url));
      }
      const data = await pending;
      if (controller.signal.aborted) return;
      const { ctx: audioContext, analyser } = this.getOrCreateContext(this.lastSampleRate);
      if (audioContext.state === 'suspended') await audioContext.resume();
      // decodeAudioData se queda con el buffer: se decodifica una copia para poder repetirlo.
      const buffer = await audioContext.decodeAudioData(data.slice(0));
      if (controller.signal.aborted) return;
      await this._playDecodedBuffer(audioContext, analyser, buffer, opts, controller.signal);
    } finally {
      this._settle(controller, opts);
    }
  }

  private async _consumeStream(
    stream: ReadableStream<Uint8Array>,
    sampleRate: number,
    opts: SpeakOptions,
    signal: AbortSignal,
    captured?: Uint8Array[],
  ): Promise<boolean> {
    const { ctx: audioContext, analyser } = this.getOrCreateContext(sampleRate);
    if (audioContext.state === 'suspended') {
      await audioContext.resume();
    }

    let scheduledUntil = audioContext.currentTime;
    let pending = new Uint8Array(0);
    let playbackStarted = false;
    let hasScheduledAudio = false;
    let signaledSpeaking = false;
    const reader = stream.getReader();
    const minFlushBytes = Math.floor(sampleRate * BYTES_PER_SAMPLE * MIN_FLUSH_SECONDS);
    const prebufferBytes = Math.floor(sampleRate * BYTES_PER_SAMPLE * PREBUFFER_SECONDS);
    const minPlayableBytes = Math.floor(sampleRate * BYTES_PER_SAMPLE * MIN_PLAYABLE_SECONDS);
    let receivedBytes = 0;

    // Si el contexto no corre a la tasa del TTS (WebKitGTK suele imponer la
    // del sistema), remuestreamos NOSOTROS con la fase viva entre chunks. Si
    // dejáramos que cada AudioBuffer se remuestree solo, cada junta redondea
    // por su cuenta y se oye un microcorte por chunk — decenas por frase.
    const resampleStep = sampleRate / audioContext.sampleRate;
    const resampleState = createResampleState();

    const scheduleSamples = (raw: Float32Array<ArrayBuffer>, isFinal = false): void => {
      if (raw.length === 0 || signal.aborted) return;
      const float32 = resampleContinuous(raw, resampleState, resampleStep);
      if (float32.length === 0) return;
      const buffer = audioContext.createBuffer(1, float32.length, audioContext.sampleRate);
      buffer.copyToChannel(float32, 0);
      const source = audioContext.createBufferSource();
      const gain = audioContext.createGain();
      source.buffer = buffer;
      source.connect(gain);
      gain.connect(analyser);
      const previousEnd = this.timeline.endsAt;
      const startAt = this.timeline.reserve(buffer.duration, audioContext.currentTime);
      const endAt = startAt + buffer.duration;

      const isFirst = !hasScheduledAudio;
      const isAfterGap = startAt > previousEnd + 0.01;
      const shouldFadeIn = isFirst || isAfterGap;

      const fadeSeconds = Math.max(
        MIN_CHUNK_EDGE_FADE_SECONDS,
        Math.min(CHUNK_EDGE_FADE_SECONDS, buffer.duration / 8),
      );

      gain.gain.cancelScheduledValues(startAt);
      if (shouldFadeIn) {
        gain.gain.setValueAtTime(0, startAt);
        gain.gain.linearRampToValueAtTime(1, startAt + fadeSeconds);
      } else {
        gain.gain.setValueAtTime(1, startAt);
      }

      if (isFinal) {
        gain.gain.setValueAtTime(1, endAt - fadeSeconds);
        gain.gain.linearRampToValueAtTime(0.0001, endAt);
      } else {
        gain.gain.setValueAtTime(1, endAt);
      }

      if (!signaledSpeaking) {
        signaledSpeaking = true;
        this._startAmplitudeMonitor(audioContext, analyser, opts);
        opts.onStateChange?.('speaking');
      }

      source.start(startAt);
      source.onended = () => {
        this.scheduledSources = this.scheduledSources.filter((scheduled) => scheduled !== source);
        try {
          source.disconnect();
          gain.disconnect();
        } catch {
          // already disconnected
        }
      };

      scheduledUntil = endAt;
      hasScheduledAudio = true;
      this.scheduledSources.push(source);
    };

    const drain = (force: boolean): void => {
      const usable = pending.length - (pending.length % 2);
      if (usable === 0) return;
      if (!playbackStarted) {
        if (!force && usable < prebufferBytes) return;
        playbackStarted = true;
      }
      if (!force && usable < minFlushBytes) return;
      const float32 = pcm16ToFloat32(pending, usable);
      scheduleSamples(float32, force);
      pending = pending.slice(usable);
    };

    try {
      while (true) {
        if (signal.aborted) break;
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.length === 0) continue;
        receivedBytes += value.length;
        captured?.push(value);

        const merged = new Uint8Array(pending.length + value.length);
        merged.set(pending, 0);
        merged.set(value, pending.length);
        pending = merged;
        drain(false);
      }
      if (!playbackStarted && receivedBytes < minPlayableBytes) {
        return false;
      }
      drain(true);

      // Pad silence at the end to prevent pops/clicks from abrupt stop
      if (!signal.aborted && hasScheduledAudio) {
        const silence = new Float32Array(SILENCE_PAD_SAMPLES);
        scheduleSamples(silence, true);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // stream may already be released
      }
    }

    if (signal.aborted || !hasScheduledAudio) return false;
    // Encadenando, la frase queda programada y se devuelve el control ya: la
    // siguiente se pega detrás mientras esta suena. Quién espera el silencio
    // real es useVoice, con `remainingMs()`.
    if (opts.gapless) return true;

    // `currentTime` marca lo que ya se MEZCLÓ, no lo que ya SONÓ: entre medio
    // está el buffer del sistema (`outputLatency`). Sin sumarlo, speak()
    // resolvía con Marvin todavía saliendo por los parlantes, el micrófono se
    // reabría ahí nomás y Whisper transcribía su propia cola como si fuera tuya.
    const outputLatency = audioContext.outputLatency || audioContext.baseLatency || 0;
    const remainingMs = Math.max(
      0,
      Math.ceil(
        (scheduledUntil - audioContext.currentTime + CHUNK_EDGE_FADE_SECONDS + outputLatency) * 1000,
      ),
    );
    if (remainingMs > 0) {
      await new Promise<void>((resolve) => {
        globalThis.setTimeout(resolve, remainingMs);
      });
    }
    return true;
  }

  private async _playCachedPcm(
    pcmBlob: Blob,
    sampleRate: number,
    opts: SpeakOptions,
    signal: AbortSignal,
  ): Promise<void> {
    const arrayBuffer = await pcmBlob.arrayBuffer();
    if (signal.aborted) return;

    const bytes = new Uint8Array(arrayBuffer);
    const float32 = pcm16ToFloat32(bytes, bytes.byteLength);
    if (float32.length === 0) return;

    const { ctx: audioContext, analyser } = this.getOrCreateContext(sampleRate);
    if (audioContext.state === 'suspended') {
      await audioContext.resume();
    }

    const audioBuffer = audioContext.createBuffer(1, float32.length, sampleRate);
    audioBuffer.copyToChannel(float32, 0);
    await this._playDecodedBuffer(audioContext, analyser, audioBuffer, opts, signal);
  }

  private async _speakWavFallback(
    endpoint: string,
    payload: LocalTtsPayload,
    sampleRate: number,
    opts: SpeakOptions,
    signal: AbortSignal,
  ): Promise<void> {
    const response = await fetch(`${endpoint}/v1/tts`, {
      method: 'POST',
      headers: ttsHeaders(endpoint),
      body: JSON.stringify(payload),
      signal,
    });

    if (!response.ok) {
      throw new Error(`La voz de repuesto contestó con un error (${response.status}): ${await response.text()}`);
    }

    const { ctx: audioContext, analyser } = this.getOrCreateContext(sampleRate);
    if (audioContext.state === 'suspended') {
      await audioContext.resume();
    }

    const wav = await response.arrayBuffer();
    const audioBuffer = await audioContext.decodeAudioData(wav.slice(0));
    await this._playDecodedBuffer(audioContext, analyser, audioBuffer, opts, signal);
  }

  private async _playDecodedBuffer(
    audioContext: AudioContext,
    analyser: AnalyserNode,
    buffer: AudioBuffer,
    opts: SpeakOptions,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) return;

    const source = audioContext.createBufferSource();
    const gain = audioContext.createGain();
    source.buffer = buffer;
    source.connect(gain);
    gain.connect(analyser);

    const startAt = this.timeline.reserve(buffer.duration, audioContext.currentTime);
    const endAt = startAt + buffer.duration;
    const fadeSeconds = Math.max(
      MIN_CHUNK_EDGE_FADE_SECONDS,
      Math.min(CHUNK_EDGE_FADE_SECONDS, buffer.duration / 8),
    );

    gain.gain.setValueAtTime(0, startAt);
    gain.gain.linearRampToValueAtTime(1, startAt + fadeSeconds);
    gain.gain.setValueAtTime(1, endAt - fadeSeconds);
    gain.gain.linearRampToValueAtTime(0.0001, endAt);

    this._startAmplitudeMonitor(audioContext, analyser, opts);
    opts.onStateChange?.('speaking');
    this.scheduledSources.push(source);

    const finished = new Promise<void>((resolve) => {
      source.onended = () => {
        this.scheduledSources = this.scheduledSources.filter((scheduled) => scheduled !== source);
        try {
          source.disconnect();
          gain.disconnect();
        } catch {
          // ya desconectado
        }
        resolve();
      };
      source.start(startAt);
    });

    // Encadenando se devuelve el control apenas queda programado.
    if (!opts.gapless) await finished;
  }
}
