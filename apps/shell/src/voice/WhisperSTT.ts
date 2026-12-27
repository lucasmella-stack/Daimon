/**
 * Whisper STT — Local speech-to-text using whisper.cpp server.
 *
 * Records audio from the microphone, detects silence to segment phrases,
 * and sends WAV chunks to the local whisper-server for transcription.
 */

import { LOCAL_WHISPER_BASE_URL } from './endpoints.js';
import { continuesPartial, isLikelyHallucination, loudnessDb, worthTranscribing } from './transcriptFilters.js';
import { MicrophoneTimeout, openMicrophone } from './microphone.js';
import { pickMicDevice, type MicChoice } from './micDevice.js';
import { calibrateVad, noiseFloorOf, quietestBucket, type VadThresholds } from './vadCalibration.js';
import { finalAudioCtx, partialAudioCtx, requestWhisperText, SAMPLE_RATE } from './whisperRequest.js';
import { messageOf } from '../app/errorText';

const DEFAULT_WHISPER_URL = LOCAL_WHISPER_BASE_URL;
/**
 * Los primeros milisegundos con el micrófono recién abierto se tiran.
 *
 * Dos motivos, los dos reales: (1) la cancelación de eco y el control de
 * ganancia del sistema tardan en converger y ese tramo entra sucio; (2) si
 * Marvin acaba de hablar, lo que sigue sonando por los parlantes es su cola —
 * y Whisper la transcribía como si la hubieras dicho vos (así apareció un
 * "¡Tená!" tuyo que nunca dijiste).
 */
const MIC_WARMUP_MS = 300;
/** Tramo de medición del ruido de sala, y cuántos tramos se recuerdan. */
const BUCKET_MS = 500;
const BUCKET_HISTORY = 8;
/**
 * Para cortar a Daimon el audio se mira en ventanas de 100 ms, no en los trozos de 8 ms que
 * entrega el worklet: a 8 ms cada respiro entre sílabas cae bajo el umbral, se aprendía como eco
 * y la voz nunca sumaba 220 ms seguidos (medido con audio real el 20/12: racha máxima 88 ms).
 */
const BARGE_IN_WINDOW_SAMPLES = 1600;
/** Hace falta voz en 3 de las últimas 4 ventanas: una tos o un golpe no lo callan. */
const BARGE_IN_WINDOWS_NEEDED = 3;
const BARGE_IN_WINDOWS_SPAN = 4;
/** Al empezar a hablar Daimon, este rato sólo se mide su eco: todavía no se lo puede cortar. */
const ECHO_LEARN_MS = 600;
/** Tu voz tiene que pasar este múltiplo del eco que se viene oyendo para cortarlo. */
const BARGE_IN_OVER_ECHO = 1.5;
/**
 * Cuánto se recuerda el pico de eco, por ventana. El eco que deja la cancelación viene a
 * ráfagas (0,001 entre palabras, 0,05 en las sílabas fuertes): con memoria corta, cada ráfaga
 * nueva parecía voz tuya.
 */
const ECHO_MEMORY_PER_WINDOW = 0.95;
/** Piso de partida; el umbral real se calibra con el ruido de la sala
 *  apenas se abre el micrófono (ver `vadCalibration.ts`). */
const SILENCE_THRESHOLD = 0.012;
const SILENCE_DURATION_MS = 750;      // How long silence must persist to finalize
const MAX_UTTERANCE_MS = 10000;       // Hard cap: always cut a segment by here, even
                                      // if silence is never detected (noisy phone mic)
/**
 * Al dictar se habla pensando: una pausa de 750 ms cortaba la frase al medio, y con un
 * micrófono bajo hasta el aire entre palabras cuenta como silencio (1/11/2026).
 */
const DICTATION_SILENCE_MS = 1500;
/** Whisper procesa ventanas de 30 s. El corte de 10 s partía frases dichas de corrido (1/11/2026). */
const DICTATION_MAX_UTTERANCE_MS = 25_000;
/**
 * Lo que se conserva de antes de la voz, para no comerse el principio de la primera palabra.
 * El resto del silencio se tira, dictando o charlando: quien se quedaba callado veinte segundos
 * antes de hablar le mandaba a Whisper esos veinte segundos de sala, y con eso inventa.
 */
const PREROLL_MS = 500;
/**
 * Lo último de la cola de Daimon (o del arranque) que se guarda por si arrancaste a hablar ahí:
 * tirarlo entero se comía tu primera sílaba («buscá en internet» llegaba como «Mocan internet»,
 * 20/12). Si no seguís hablando no se manda: el recorte de silencio lo descarta.
 */
const DEAF_PREROLL_MS = 400;
/** Un tramo con poca voz espera lo que sigue; si no sigue nada en este tiempo, era ruido. */
const DICTATION_MAX_WAIT_MS = 8000;
/** Cada cuánto se transcribe lo que va de la frase, si ya volvió el pedido anterior. */
const PARTIAL_EVERY_MS = 700;
/** Con menos voz que esto Whisper inventa: con 1,2 s dio «Rb.» donde se había dicho «Mirá». */
const PARTIAL_MIN_VOICED_MS = 1500;
/** Con el micrófono bajo casi nada cuenta como voz: pasado este tiempo alcanza con un poco. */
const PARTIAL_START_AFTER_MS = 3000;
const PARTIAL_LOW_MIC_VOICED_MS = 400;
/** Un parcial que tarda más que esto llega tarde: con la máquina ocupada, sólo suma carga. */
const PARTIAL_TOO_SLOW_MS = 5000;
/** Uno lento suelto puede ser un invento largo de Whisper: recién dos seguidos dicen que la máquina no da. */
const PARTIAL_TOO_SLOW_TIMES = 2;
const RECORDER_WORKLET_URL = '/worklets/whisper-recorder-processor.js';
export interface WhisperSTTCallbacks {
  onStart?: () => void;
  /** `levelDb`: qué tan fuerte sonó la frase (ver `keepNearestVoice`). */
  onTranscript?: (text: string, meta: { levelDb: number }) => void;
  onError?: (error: string) => void;
  onEnd?: () => void;
  onAmplitude?: (amp: number) => void;
  /** Dictado: admite pausas para pensar y no tira un tramo por tener poca voz. */
  dictation?: boolean;
  /**
   * Lo que va de la frase, mientras se habla. Vacío: la frase terminó sin texto y lo
   * parcial no vale. Sin este callback no se piden transcripciones parciales.
   */
  onPartial?: (text: string) => void;
  /**
   * Empezaste a hablar (voz sostenida, antes de que termine la frase). Sirve
   * para cortar a Daimon en el acto mientras habla. Sólo tiene sentido con el
   * micrófono sin eco: si no, se oiría a sí mismo y se cortaría solo.
   */
  onSpeechStart?: () => void;
  /**
   * Hasta cuándo lo que entra por el micrófono es la voz de Daimon (su frase y la cola que
   * sigue sonando en el parlante y en la sala). Se pregunta por cada tramo de audio AL
   * CAPTURARLO: decidirlo cuando vuelve el texto no sirve, porque Whisper tarda y el texto de
   * la cola llegaba cuando ya nadie hablaba. Medido el 7/12/2026: aun con la cancelación de
   * eco del sistema, 1,7 s de una frase de Daimon pasan el umbral de voz, y Whisper los
   * devuelve como «¡Suscríbete!» o «¡Para!».
   */
  deafUntil?: () => number;
}

function micConstraints(choice: MicChoice): MediaStreamConstraints {
  return {
    audio: {
      ...(choice.deviceId ? { deviceId: { exact: choice.deviceId } } : {}),
      sampleRate: SAMPLE_RATE,
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      // AGC pumps the noise floor up during pauses, so the RMS never drops
      // below the silence threshold on a phone mic and the VAD never cuts.
      autoGainControl: false,
    },
  };
}

export class WhisperSTT {
  private stream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private recorderNode: AudioWorkletNode | null = null;
  private recording = false;
  /**
   * Cada `start()` tiene su número. Abrir el micrófono tiene esperas (permiso,
   * worklet): si en el medio llega un `stop()` —o un `start()` nuevo—, el arranque
   * viejo queda vencido y tiene que soltar lo que abrió. Antes seguía de largo y el
   * micrófono quedaba abierto para siempre: el 28/9 la app llegó a tener tres.
   */
  private startAttempt = 0;
  private whisperUrl: string;
  private callbacks: WhisperSTTCallbacks;

  private audioChunks: Float32Array[] = [];
  private silenceStartAt = 0;
  private segmentStartAt = 0;
  private hasVoice = false;
  /** Transcripciones pedidas que todavía no volvieron: `stop()` las espera. */
  private pending = new Set<Promise<void>>();
  /** Cuánta voz de verdad (sobre el umbral) lleva el segmento, en muestras. */
  private voicedSamples = 0;
  /** El volumen de cada ventana de la frase en curso, para medir qué tan fuerte sonó. */
  private segmentRms: number[] = [];
  /** Cambia al cerrar cada frase: lo parcial de una frase vieja se descarta. */
  private segmentId = 0;
  private partialInFlight = false;
  private lastPartialAt = 0;
  private lastPartial = '';
  private slowPartials = 0;
  /** Momento hasta el cual se descarta todo lo que entre por el micrófono. */
  private mutedUntil = 0;
  private usingAecSource = false;
  /** Daimon está hablando: sólo pasa lo que supere el umbral de interrupción. */
  private speakingGuard = false;
  /** RMS medidos durante el arranque, para calibrar contra el ruido real. */
  private floorSamples: number[] = [];
  private thresholds: VadThresholds = calibrateVad(SILENCE_THRESHOLD);
  /** Nivel del eco de Daimon medido MIENTRAS habla (ver `setSpeakingGuard`). */
  private echoLevel = 0;
  /** Lo más fuerte que sonó la interrupción que se está armando, y la última que se avisó. */
  private onsetLevel = 0;
  private bargeInLevel = 0;
  /** Eco que ya se confundió con una voz (ver `learnSelfEcho`). */
  private knownEcho = 0;
  /** Cuándo se armó la guardia: los primeros `ECHO_LEARN_MS` sólo se aprende el eco. */
  private guardSince = 0;
  /** Lo que venís diciendo encima de Daimon: si termina cortándolo, es el principio de tu turno. */
  private onsetChunks: Float32Array[] = [];
  /** La ventana de 100 ms que se está juntando para mirar si le hablás encima. */
  private bargeInWindow: Float32Array[] = [];
  private bargeInWindowSamples = 0;
  /** Si hubo voz en cada una de las últimas ventanas. */
  private bargeInRecent: boolean[] = [];
  /** Mínimos por tramo de medio segundo: de ahí sale el ruido real de la sala. */
  private quietBuckets: number[] = [];
  private bucketMin = Infinity;
  private bucketStartedAt = 0;
  private onsetNotified = false;
  private rafId: number | null = null;

  /** Cabeceras del pedido: las del host cuando el motor es de nube; ninguna para el local. */
  private headers: Record<string, string> | undefined;

  constructor(callbacks: WhisperSTTCallbacks, whisperUrl?: string, headers?: Record<string, string>) {
    this.callbacks = callbacks;
    this.whisperUrl = whisperUrl ?? DEFAULT_WHISPER_URL;
    this.headers = headers;
  }

  /**
   * Descarta lo que entre por el micrófono durante `ms`.
   *
   * La cancelación de eco del navegador NO nos sirve contra la voz de Marvin:
   * sólo cancela lo que reproduce el propio navegador por sus caminos
   * conocidos, y nosotros armamos el audio a mano con Web Audio, así que para
   * la cancelación ese sonido no existe. La defensa que sí funciona siempre es
   * no escuchar mientras habla y un rato después (media dúplex).
   */
  muteFor(ms: number): void {
    this.mutedUntil = Math.max(this.mutedUntil, Date.now() + ms);
  }

  /**
   * Daimon está hablando: sólo pasa lo que supere el umbral de interrupción.
   *
   * La cancelación de eco del sistema deja un residuo de su voz; medido, algunas
   * ventanas pasan el umbral de habla normal, y entonces el micrófono
   * transcribía su propio "¡Hola!" y lo mandaba como tuyo (salió un "¡Poda!"
   * en el chat). Con la guardia puesta, ese residuo se descarta y sólo una voz
   * de verdad —bastante más fuerte— lo interrumpe.
   */
  setSpeakingGuard(active: boolean): void {
    this.speakingGuard = active;
    if (!active) this.knownEcho = 0;
    this.echoLevel = 0;
    this.guardSince = active ? Date.now() : 0;
    this.onsetNotified = false;
    this.onsetChunks = [];
    this.onsetLevel = 0;
    this.bargeInWindow = [];
    this.bargeInWindowSamples = 0;
    this.bargeInRecent = [];
    if (active) {
      this.audioChunks = [];
      this.hasVoice = false;
      this.voicedSamples = 0;
      this.segmentRms = [];
      this.silenceStartAt = 0;
      this.segmentStartAt = 0;
    }
  }

  /**
   * La última interrupción era el propio Daimon: con ese volumen no se lo corta mientras retoma lo
   * que decía. Al terminar se olvida: con el eco a 1,5 veces el grabado el 20/12, dejarlo para
   * siempre tampoco dejaba cortarlo a la persona (el volumen solo no los separa).
   */
  learnSelfEcho(): void {
    this.knownEcho = Math.max(this.knownEcho, this.bargeInLevel);
  }

  /** Si está escuchando sólo para que lo interrumpan. */
  get guarding(): boolean {
    return this.speakingGuard;
  }

  /** Si el micrófono en uso ya viene sin la voz de Daimon (AEC del sistema). */
  get echoCancelled(): boolean {
    return this.usingAecSource;
  }

  /** Abre el micrófono y empieza a escuchar. Devuelve si quedó escuchando. */
  async start(): Promise<boolean> {
    if (this.recording) return true;
    this.recording = true;
    const attempt = ++this.startAttempt;
    const stale = () => !this.recording || attempt !== this.startAttempt;
    this.muteFor(MIC_WARMUP_MS);

    try {
      // La fuente sin eco del sistema, si está: es la que permite escuchar
      // mientras Daimon habla. Si no está, `deviceId` queda indefinido y se usa
      // el micrófono de siempre (y el turno sigue siendo por turnos).
      let choice: MicChoice = { deviceId: undefined, echoCancelled: false };
      try {
        choice = pickMicDevice(await navigator.mediaDevices.enumerateDevices());
      } catch {
        // enumerateDevices puede fallar sin permisos todavía: default y listo.
      }

      let stream = await openMicrophone(micConstraints(choice));
      if (!choice.echoCancelled) {
        // Sin permiso todavía, la lista no trae nombres y la fuente sin eco no se ve. Recién
        // ahora se ve: se cambia ya, con la ventana a la vista. Si no, con el micrófono común
        // hay que turnarse, y volver a pedirlo con Daimon afuera (ventana oculta) quedaba
        // colgado para siempre en WebKitGTK: después de la primera respuesta no te oía más.
        try {
          const better = pickMicDevice(await navigator.mediaDevices.enumerateDevices());
          if (better.echoCancelled && !stale()) {
            const cancelled = await openMicrophone(micConstraints(better));
            stream.getTracks().forEach((t) => t.stop());
            stream = cancelled;
            choice = better;
          }
        } catch {
          // La fuente sin eco no abrió: se sigue con el micrófono común, por turnos.
        }
      }
      this.usingAecSource = choice.echoCancelled;
      if (stale()) {
        // Lo cortaron mientras se pedía el permiso: este micrófono ya no es de nadie.
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      this.stream = stream;

      this.audioContext = new AudioContext({ sampleRate: SAMPLE_RATE });
      const source = this.audioContext.createMediaStreamSource(this.stream);

      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 512;
      source.connect(this.analyser);

      await this.audioContext.audioWorklet.addModule(RECORDER_WORKLET_URL);
      if (stale()) {
        // `stop()` ya limpió; si fue un `start()` nuevo, esto es de un arranque viejo.
        if (attempt !== this.startAttempt) {
          stream.getTracks().forEach((t) => t.stop());
        } else {
          this._cleanup();
        }
        return false;
      }
      this.recorderNode = new AudioWorkletNode(this.audioContext, 'whisper-recorder-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      this.recorderNode.port.onmessage = (event: MessageEvent<unknown>) => {
        if (!this.recording) return;
        if (!(event.data instanceof Float32Array)) return;
        const inputData = event.data;
        this.audioChunks.push(inputData);
        this._checkSilence(inputData);
      };

      source.connect(this.recorderNode);
      this.recorderNode.connect(this.audioContext.destination);

      // Monitor amplitude for visual feedback
      this._startAmplitudeMonitor();

      this.audioChunks = [];
      this.silenceStartAt = 0;
      this.segmentStartAt = 0;
      this.hasVoice = false;
      this.voicedSamples = 0;
      this.segmentRms = [];

      this.callbacks.onStart?.();
      return true;
    } catch (err) {
      // Un arranque vencido no toca nada: si falla tarde, lo que hay ahora es de un
      // `start()` más nuevo, y cerrarlo lo tumbaría (lo vio ocr el 28/9).
      if (attempt !== this.startAttempt) return false;
      const stoppedMeanwhile = !this.recording;
      this.recording = false;
      // Si ya se había abierto el micrófono (o el contexto), se suelta: sin esto un
      // error después de `getUserMedia` dejaba la captura viva y `stop()` ya no
      // hacía nada porque `recording` era false.
      this._cleanup();
      // Un error después de que lo cortaron no es del usuario: no se anuncia. Salvo que el
      // micrófono no haya contestado: quien soltó Alt+Z antes del plazo tiene que saber por
      // qué no lo escuchó.
      if (!stoppedMeanwhile || err instanceof MicrophoneTimeout) {
        this.callbacks.onError?.(messageOf(err));
      }
      return false;
    }
  }

  /**
   * Corta el micrófono. La promesa se cumple cuando ya llegó (por `onTranscript`) todo lo
   * que se había dicho: quien manda un mensaje al soltar una tecla no puede esperar con un
   * temporizador, porque en una ventana oculta WebKitGTK los congela.
   */
  stop(): Promise<void> {
    if (this.recording) {
      this.recording = false;
      this.segmentId += 1;

      // If there's recorded audio, send it for transcription
      if (this.hasVoice && this.audioChunks.length > 0) {
        const chunks = this.audioChunks;
        this.audioChunks = [];
        this._transcribe(chunks, this.voicedSamples, loudnessDb(this.segmentRms));
      }

      this._cleanup();
      this.callbacks.onEnd?.();
    }
    return Promise.allSettled([...this.pending]).then(() => undefined);
  }

  /**
   * Con Daimon hablando: ¿arrancaste a hablar encima? El umbral no puede ser fijo, porque cuánto
   * eco deja depende del volumen, los parlantes y la sala. Se mide el eco EN VIVO y tu voz tiene que
   * pasarlo con margen en 3 de 4 ventanas de 100 ms, para que una tos o un portazo no lo callen. El
   * eco sólo aprende de las ventanas que no pasan el umbral. Hasta el 20/12 eso se miraba cada 8 ms
   * y los respiros entre tus sílabas subían el umbral con tu propia voz: nunca la dejaba pasar.
   */
  private _watchBargeIn(samples: Float32Array, now: number): Float32Array[] | null {
    this.bargeInWindow.push(samples);
    this.bargeInWindowSamples += samples.length;
    if (this.bargeInWindowSamples < BARGE_IN_WINDOW_SAMPLES) return null;
    const window = this.bargeInWindow;
    this.bargeInWindow = [];
    this.bargeInWindowSamples = 0;
    const rms = rmsOfChunks(window);

    const echo = Math.max(this.echoLevel, this.knownEcho);
    const floor = Math.max(this.thresholds.bargeIn, echo * BARGE_IN_OVER_ECHO);
    if (now - this.guardSince < ECHO_LEARN_MS) {
      this.echoLevel = Math.max(rms, this.echoLevel * ECHO_MEMORY_PER_WINDOW);
      return null;
    }
    const voiced = rms > floor;
    this.bargeInRecent = [...this.bargeInRecent, voiced].slice(-BARGE_IN_WINDOWS_SPAN);
    if (!voiced) this.echoLevel = Math.max(rms, this.echoLevel * ECHO_MEMORY_PER_WINDOW);
    if (!this.bargeInRecent.includes(true)) {
      this.onsetChunks = [];
      this.onsetLevel = 0;
      return null;
    }
    this.onsetLevel = Math.max(this.onsetLevel, rms);
    if (voiced || this.onsetChunks.length > 0) this.onsetChunks.push(...window);
    const voicedWindows = this.bargeInRecent.filter(Boolean).length;
    if (this.onsetNotified || voicedWindows < BARGE_IN_WINDOWS_NEEDED) return null;
    this.onsetNotified = true;
    this.bargeInLevel = this.onsetLevel;
    this.bargeInRecent = [];
    const said = this.onsetChunks;
    this.onsetChunks = [];
    this.callbacks.onSpeechStart?.();
    return said;
  }

  /** Lo que se venía juntando se tira: una cola de audio nunca queda pegada a lo próximo que digas. */
  private _discardSegment(): void {
    this.audioChunks = [];
    this.hasVoice = false;
    this.voicedSamples = 0;
    this.segmentRms = [];
    this.segmentId += 1;
    this.lastPartial = '';
    this.silenceStartAt = 0;
    this.segmentStartAt = 0;
  }

  private _transcribe(chunks: Float32Array[], voicedSamples: number, levelDb: number): void {
    const request: Promise<void> = this._sendForTranscription(chunks, voicedSamples, levelDb)
      .then((spoke) => {
        if (!spoke) this.callbacks.onPartial?.('');
      })
      .finally(() => {
        this.pending.delete(request);
      });
    this.pending.add(request);
  }

  private _checkSilence(samples: Float32Array): void {
    const rms = rmsOf(samples);

    const now = Date.now();
    if (this.speakingGuard) {
      // Mientras Daimon habla nada se transcribe: sólo se mira si arrancaste a hablar encima.
      const said = this._watchBargeIn(samples, now);
      this._discardSegment();
      if (said && !this.speakingGuard) {
        // Lo cortaste (quien escucha bajó la guardia): lo que dijiste desde que arrancaste es el
        // principio de tu turno. Si decidió no cortarlo, eso no es un turno.
        this.audioChunks = said;
        this.hasVoice = true;
        this.voicedSamples = said.reduce((total, chunk) => total + chunk.length, 0);
        this.segmentRms = said.map(rmsOf);
        this.segmentStartAt = now;
      }
      return;
    }
    const hearingDaimon = (this.callbacks.deafUntil?.() ?? 0) > now;

    if (hearingDaimon || this.mutedUntil > now) {
      // La ventana de mudo del arranque es también la de calibración: ahí se mide
      // el ruido de la sala. Con la guardia puesta o con Daimon sonando NO se
      // calibra: lo que suena es él, no el ruido de la sala.
      if (!hearingDaimon) this.floorSamples.push(rms);
      const recent = this.audioChunks;
      this._discardSegment();
      this.audioChunks = lastMs(recent, DEAF_PREROLL_MS);
      return;
    }

    if (this.floorSamples.length > 0) {
      this.thresholds = calibrateVad(noiseFloorOf(this.floorSamples));
      this.floorSamples = [];
    } else {
      // El piso se sigue midiendo con el micrófono abierto, por TRAMOS de medio
      // segundo: entre dos palabras siempre hay un respiro y ese respiro es el
      // ruido de la sala. Así una calibración alta se corrige sola sin que
      // hablar mucho rato levante el umbral (ver vadCalibration.ts).
      if (this.bucketStartedAt === 0) this.bucketStartedAt = now;
      this.bucketMin = Math.min(this.bucketMin, rms);
      if (now - this.bucketStartedAt >= BUCKET_MS) {
        this.quietBuckets.push(this.bucketMin);
        if (this.quietBuckets.length > BUCKET_HISTORY) this.quietBuckets.shift();
        this.bucketMin = Infinity;
        this.bucketStartedAt = now;
        const floor = quietestBucket(this.quietBuckets);
        if (floor > 0) this.thresholds = calibrateVad(floor);
      }
    }

    if (this.hasVoice || rms > this.thresholds.speech) this.segmentRms.push(rms);
    if (rms > this.thresholds.speech) {
      this.hasVoice = true;
      this.voicedSamples += samples.length;
      this.silenceStartAt = 0;
      if (this.segmentStartAt === 0) this.segmentStartAt = Date.now();
    } else if (this.hasVoice) {
      const silenceMs = this.callbacks.dictation ? DICTATION_SILENCE_MS : SILENCE_DURATION_MS;
      if (this.silenceStartAt === 0) {
        this.silenceStartAt = Date.now();
      } else if (Date.now() - this.silenceStartAt > silenceMs) {
        if (this.callbacks.dictation && !this._hasEnoughVoice()) {
          // Se conserva: tirarlo perdía palabras dichas con el micrófono bajo.
          this.hasVoice = false;
          this.silenceStartAt = 0;
          this.segmentStartAt = 0;
          return;
        }
        this._flushSegment();  // silence after speech
        return;
      }
    }

    // Hard cap: if speech runs on without a detectable pause (noisy mic, no AGC
    // help), cut anyway so dictation always produces text and the mic "breathes".
    const maxUtteranceMs = this.callbacks.dictation ? DICTATION_MAX_UTTERANCE_MS : MAX_UTTERANCE_MS;
    if (this.hasVoice && this.segmentStartAt > 0 && Date.now() - this.segmentStartAt > maxUtteranceMs) {
      this._flushSegment();
      return;
    }

    if (!this.hasVoice) this._trimSilence();
    this._sendPartial();
  }

  private _hasEnoughVoice(): boolean {
    const samples = this.audioChunks.reduce((acc, chunk) => acc + chunk.length, 0);
    return worthTranscribing({
      durationMs: (samples / SAMPLE_RATE) * 1000,
      voicedMs: (this.voicedSamples / SAMPLE_RATE) * 1000,
    });
  }

  /** El silencio largo no se manda: con eso Whisper inventa («Subtítulos por la comunidad…»). */
  private _trimSilence(): void {
    const keepMs = this.voicedSamples > 0 ? DICTATION_MAX_WAIT_MS : PREROLL_MS;
    const keep = (keepMs / 1000) * SAMPLE_RATE;
    let total = this.audioChunks.reduce((acc, chunk) => acc + chunk.length, 0);
    if (total <= keep) return;
    if (this.voicedSamples > 0) {
      this.audioChunks = [];
      this.voicedSamples = 0;
      this.segmentRms = [];
      return;
    }
    while (total > keep && this.audioChunks.length > 1) {
      total -= this.audioChunks.shift()!.length;
    }
  }

  /** Transcribe lo que va de la frase. Uno por vez, y nunca delante de una frase final. */
  private _sendPartial(): void {
    if (!this.callbacks.onPartial || !this.hasVoice || this.slowPartials >= PARTIAL_TOO_SLOW_TIMES) return;
    if (this.partialInFlight || this.pending.size > 0) return;
    const now = Date.now();
    const voicedMs = (this.voicedSamples / SAMPLE_RATE) * 1000;
    const lowMicReady = now - this.segmentStartAt >= PARTIAL_START_AFTER_MS && voicedMs >= PARTIAL_LOW_MIC_VOICED_MS;
    if (voicedMs < PARTIAL_MIN_VOICED_MS && !lowMicReady) return;
    if (now - this.lastPartialAt < PARTIAL_EVERY_MS) return;
    this.lastPartialAt = now;
    this.partialInFlight = true;
    const segment = this.segmentId;
    const samples = this.audioChunks.reduce((acc, chunk) => acc + chunk.length, 0);
    void this._requestText(this.audioChunks, { audioCtx: partialAudioCtx(samples), retries: false })
      .then((text) => {
        this.slowPartials = Date.now() - now > PARTIAL_TOO_SLOW_MS ? this.slowPartials + 1 : 0;
        if (segment !== this.segmentId || !text || isLikelyHallucination(text)) return;
        if (!continuesPartial(this.lastPartial, text)) return;
        this.lastPartial = text;
        this.callbacks.onPartial?.(text);
      })
      // Un parcial que falla no se le anuncia a la persona: la frase final avisará si Whisper no contesta.
      .catch((err: unknown) => {
        this.slowPartials += 1;
        console.warn('Parcial de Whisper falló:', err);
      })
      .finally(() => {
        this.partialInFlight = false;
      });
  }

  private _flushSegment(): void {
    const chunks = this.audioChunks;
    const voiced = this.voicedSamples;
    const levelDb = loudnessDb(this.segmentRms);
    this.audioChunks = [];
    this.silenceStartAt = 0;
    this.segmentStartAt = 0;
    this.hasVoice = false;
    this.voicedSamples = 0;
    this.segmentRms = [];
    this.segmentId += 1;
    this.lastPartial = '';
    this.onsetNotified = false;
    this._transcribe(chunks, voiced, levelDb);
  }

  /** Devuelve si hubo algo que entregar; un error cuenta como sí, para no borrar lo parcial. */
  private async _sendForTranscription(chunks: Float32Array[], voicedSamples: number, levelDb: number): Promise<boolean> {
    if (chunks.length === 0) return false;

    const totalSamples = chunks.reduce((acc, chunk) => acc + chunk.length, 0);
    const durationMs = (totalSamples / SAMPLE_RATE) * 1000;
    // Un golpe o un roce no es una frase: con ruido Whisper inventa (ver transcriptFilters).
    if (!worthTranscribing({ durationMs, voicedMs: (voicedSamples / SAMPLE_RATE) * 1000 })) return false;

    try {
      // Con reintentos aunque tarde más: es lo que queda escrito. La ventana justa de la frase a veces
      // devolvía otra cosa (1/11/2026); con piso, acierta más que sin ventana y tarda la mitad (17/12).
      const text = await this._requestText(chunks, { audioCtx: finalAudioCtx(totalSamples), retries: true });
      if (!text || isLikelyHallucination(text)) return false;
      this.callbacks.onTranscript?.(text, { levelDb });
      return true;
    } catch (err) {
      this.callbacks.onError?.(messageOf(err));
      return true;
    }
  }

  private _requestText(
    chunks: Float32Array[],
    options: { audioCtx?: number; retries: boolean },
  ): Promise<string | null> {
    return requestWhisperText(this.whisperUrl, this.headers, chunks, options);
  }

  private _startAmplitudeMonitor(): void {
    if (!this.analyser) return;
    const dataArray = new Uint8Array(this.analyser.frequencyBinCount);
    const monitor = () => {
      if (!this.recording || !this.analyser) return;
      this.analyser.getByteTimeDomainData(dataArray);
      let sum = 0;
      for (let i = 0; i < dataArray.length; i++) {
        const n = ((dataArray[i] ?? 128) - 128) / 128;
        sum += n * n;
      }
      const rms = Math.sqrt(sum / dataArray.length);
      this.callbacks.onAmplitude?.(Math.min(1, rms * 4));
      this.rafId = requestAnimationFrame(monitor);
    };
    this.rafId = requestAnimationFrame(monitor);
  }

  private _cleanup(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.recorderNode) {
      this.recorderNode.port.onmessage = null;
      this.recorderNode.disconnect();
      this.recorderNode = null;
    }
    if (this.analyser) {
      this.analyser.disconnect();
      this.analyser = null;
    }
    if (this.audioContext && this.audioContext.state !== 'closed') {
      void this.audioContext.close();
      this.audioContext = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    this.callbacks.onAmplitude?.(0);
  }
}

function rmsOf(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i]! * samples[i]!;
  }
  return Math.sqrt(sum / samples.length);
}

function rmsOfChunks(chunks: Float32Array[]): number {
  let sum = 0;
  let count = 0;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) sum += chunk[i]! * chunk[i]!;
    count += chunk.length;
  }
  return count > 0 ? Math.sqrt(sum / count) : 0;
}

/** Los tramos del final que suman a lo sumo `ms` de audio. */
function lastMs(chunks: Float32Array[], ms: number): Float32Array[] {
  const keep = (ms / 1000) * SAMPLE_RATE;
  const kept: Float32Array[] = [];
  let total = 0;
  for (let i = chunks.length - 1; i >= 0; i -= 1) {
    const chunk = chunks[i]!;
    if (total + chunk.length > keep) break;
    kept.unshift(chunk);
    total += chunk.length;
  }
  return kept;
}
