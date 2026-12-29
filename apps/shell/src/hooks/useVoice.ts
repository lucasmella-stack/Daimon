import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { probeWhisperServer } from '../voice/whisperProbe';
import { isSelfEcho, repeatsDaimon, SELF_ECHO_TAIL_MS } from '../voice/transcriptFilters.js';

import type { BubbleState } from '@daimon/core';

import {
  BrowserTTSProvider,
  convertAudioFileToVoicePack,
  DEFAULT_PROFILE_ID,
  isCloudVoice,
  loadCustomVoiceProfiles,
  saveCustomVoicePack,
  uploadVoicePackToLocalServer,
  VOICE_PROFILES,
} from '../voice/index.js';
import type { SpeakOptions, VoiceProfile, VoiceProvider } from '../voice/index.js';
import { loadSttRoute, sttBaseUrl, sttHeaders, sttIsCloud } from '../voice/sttRoute.js';
import { noEarReason } from '../voice/noEar.js';
import { WhisperSTT } from '../voice/WhisperSTT.js';
import { textForSpeech } from '../voice/speechText.js';
import { LAUGH_CLIP_URL, LAUGH_VOICES, splitLaughter } from '../voice/laughter.js';
import { ALL_FILLERS, pickFiller, THINKING_FILLERS, type FillerKind } from '../voice/thinkingFillers.js';
import type {
  SpeechRecognitionEventLike,
  SpeechRecognitionLike,
  SpeechRecognitionWindow,
  VoiceHookResult,
  VoiceUtterance,
} from './useVoiceTypes.js';
import {
  buildProvider,
  errorToMessage,
  getBrowserFallbackProfile,
  getFallbackProfile,
} from './voiceProviderFactory.js';

export type { VoiceHookResult, VoiceUtterance } from './useVoiceTypes.js';

const AMPLITUDE_COMMIT_MS = 66;
const TRANSCRIPT_CLEAR_DELAY_MS = 3000;
/** Hasta cuándo puede volver de Whisper el texto de una interrupción: 10 s de frase más lo que tarda. */
const ECHO_SUSPECT_MS = 15_000;
/** Una frase que terminó hace menos que esto todavía puede ser lo que oyó el micrófono. */
const ECHO_RECENT_MS = 2000;

/** Una frase pedida: hasta cuándo suena, y si ya es la segunda vez que se dice. */
interface SpokenPhrase {
  text: string;
  request: SpeakRequest;
  endsAt: number;
  again: boolean;
}

/** A speak() rejected because it was intentionally cancelled (new line / stop). */
function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}


// Ver voice/whisperProbe.ts: GET / y OPTIONS mienten detrás del proxy de la app.
const probeWhisper = probeWhisperServer;

export interface UseVoiceOptions {
  /** Keep the mic open while Daimon speaks so a real voice can cut him off.
      Off by default: with a speaker the mic hears Daimon and his own words
      came back as messages from the person. */
  allowBargeIn?: boolean;
  /** Una respuesta armada con datos privados la puede decir la voz de nube.
      Apagado (lo normal), esa respuesta la dice la voz local: el texto no sale. */
  cloudVoiceSpeaksPrivate?: boolean;
}

/** Cómo decir una frase. */
export interface SpeakRequest {
  /** La frase es de una respuesta armada con datos privados. */
  private?: boolean;
}

export function useVoice(initialProfileId?: string, options: UseVoiceOptions = {}): VoiceHookResult {
  const allowBargeInRef = useRef(Boolean(options.allowBargeIn));
  allowBargeInRef.current = Boolean(options.allowBargeIn);
  const cloudSpeaksPrivateRef = useRef(Boolean(options.cloudVoiceSpeaksPrivate));
  cloudSpeaksPrivateRef.current = Boolean(options.cloudVoiceSpeaksPrivate);
  /** Hasta cuándo lo que transcribe el micrófono es Daimon oyéndose (Infinity mientras habla). */
  const speakingUntilRef = useRef(0);
  /** Suelta el micrófono y baja el estado cuando la última frase encadenada termina de sonar. */
  const speechEndTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [state, setState] = useState<BubbleState>('idle');
  /** Espejo de `state` para los callbacks del micrófono, que no re-suscriben. */
  const stateRef = useRef<BubbleState>('idle');
  /** ¿El micrófono en uso entrega la sala SIN la voz de Daimon? */
  const bargeInRef = useRef(false);
  /** Sube cada vez que se calla a Daimon: una frase de antes no suena ni toca el estado. */
  const speakEpochRef = useRef(0);
  /** `silence`, para el callback del micrófono (se define más abajo). */
  const silenceRef = useRef<() => void>(() => {});
  const [canBargeIn, setCanBargeIn] = useState(false);
  /** Hay un `startListening` en vuelo (cierra la carrera de doble captura). */
  const startingListeningRef = useRef(false);
  // Parar mientras el arranque todavía está en sus awaits (sondeo de Whisper,
  // permiso del micrófono) no encontraba nada que cerrar, y el arranque
  // terminaba después dejando el micrófono abierto: el botón "no paraba".
  // stopListening deja esta marca y el arranque, al terminar, se cierra solo.
  const cancelStartRef = useRef(false);
  const stopListeningRef = useRef<() => void>(() => {});
  // Micrófonos cortados descartando (la ✕ del acompañante): lo que entreguen después no llega a nadie.
  const discardedRef = useRef(new WeakSet<object>());
  const phrasesRef = useRef<SpokenPhrase[]>([]);
  /** Lo que Daimon decía cuando lo cortaron: si lo oído es eso mismo, se cortó solo (ver `repeatsDaimon`). */
  const echoSuspectRef = useRef<{ until: number; epoch: number; text: string; unsaid: SpokenPhrase[] } | null>(null);
  const resumeRef = useRef<(phrases: SpokenPhrase[]) => void>(() => {});
  const transcriptListenersRef = useRef(new Set<(text: string) => void>());
  const subscribeTranscripts = useCallback((listener: (text: string) => void) => {
    const listeners = transcriptListenersRef.current;
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  const interruptionListenersRef = useRef(new Set<() => void>());
  const subscribeInterruptions = useCallback((listener: () => void) => {
    const listeners = interruptionListenersRef.current;
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  const partialListenersRef = useRef(new Set<(text: string) => void>());
  const subscribePartials = useCallback((listener: (text: string) => void) => {
    const listeners = partialListenersRef.current;
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  const [amplitude, setAmplitude] = useState(0);
  const [isListening, setIsListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [utterance, setUtterance] = useState<VoiceUtterance | null>(null);
  const [profileId, setProfileId] = useState<string>(initialProfileId ?? DEFAULT_PROFILE_ID);
  const [customProfiles, setCustomProfiles] = useState<VoiceProfile[]>([]);
  const [isImportingVoice, setIsImportingVoice] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const profiles = useMemo(() => [...VOICE_PROFILES, ...customProfiles], [customProfiles]);

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === profileId) ?? getFallbackProfile(),
    [profileId, profiles],
  );

  const providerRef = useRef<VoiceProvider>(buildProvider(activeProfile));
  /** La voz local que dice lo privado cuando la elegida es de nube. */
  const homeProviderRef = useRef<VoiceProvider | null>(null);

  /** Qué voz dice esta frase: la elegida, salvo que sea de nube y la frase privada. */
  const voiceFor = useCallback(
    (request: SpeakRequest): { provider: VoiceProvider; profile: VoiceProfile } => {
      if (!request.private || !isCloudVoice(activeProfile) || cloudSpeaksPrivateRef.current) {
        return { provider: providerRef.current, profile: activeProfile };
      }
      const profile = getFallbackProfile();
      homeProviderRef.current ??= buildProvider(profile);
      return { provider: homeProviderRef.current, profile };
    },
    [activeProfile],
  );

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // El sondeo a Whisper se hace al montar, no cuando tocás el botón: era hasta
  // 1,5s de espera ANTES de abrir el micrófono, y en ese hueco se perdía el
  // primer "hola" — tocabas, hablabas, y el micrófono todavía no existía.
  useEffect(() => {
    if (whisperAvailableRef.current !== null) return;
    // Primero qué motor eligió la persona en Modelos: el sondeo va a ese.
    void loadSttRoute()
      .then(() => probeWhisper(sttBaseUrl()))
      .then((available) => {
        whisperAvailableRef.current = available;
      });
  }, []);

  // Rebuild provider when profile changes
  useEffect(() => {
    providerRef.current.cancel();
    providerRef.current = buildProvider(activeProfile);
  }, [activeProfile]);

  /** Las frases de espera que ya están grabadas con la voz elegida (ver `speakFiller`). */
  const fillersRef = useRef<{ profileId: string; ready: string[] }>({ profileId: '', ready: [] });
  const lastFillerRef = useRef<string | null>(null);

  // Elegida la voz, se graban las frases de espera de a una (no seis pedidos
  // juntos al motor). Las que ya estaban en la caché no se vuelven a pedir.
  useEffect(() => {
    const ready: string[] = [];
    fillersRef.current = { profileId: activeProfile.id, ready };
    const provider = providerRef.current;
    if (!provider.prefetch) return;
    let current = true;
    void (async () => {
      for (const phrase of ALL_FILLERS) {
        if (!current) return;
        if (await provider.prefetch?.(phrase, activeProfile)) ready.push(phrase);
      }
    })();
    return () => {
      current = false;
    };
  }, [activeProfile]);

  useEffect(() => {
    loadCustomVoiceProfiles()
      .then(setCustomProfiles)
      .catch((error: unknown) => setVoiceError(errorToMessage(error)));
  }, []);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const transcriptTimerRef = useRef<number | null>(null);
  const utteranceIdRef = useRef(0);
  const liveAmplitudeRef = useRef(0);
  const lastAmplitudeCommitAtRef = useRef(0);
  const whisperRef = useRef<WhisperSTT | null>(null);
  const whisperAvailableRef = useRef<boolean | null>(null);

  const clearTranscriptPreview = useCallback(() => {
    if (transcriptTimerRef.current) {
      window.clearTimeout(transcriptTimerRef.current);
      transcriptTimerRef.current = null;
    }
    setTranscript('');
  }, []);

  const showTranscriptPreview = useCallback((text: string) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return;

    if (transcriptTimerRef.current) {
      window.clearTimeout(transcriptTimerRef.current);
    }
    setTranscript(clean);
    transcriptTimerRef.current = window.setTimeout(() => {
      setTranscript('');
      transcriptTimerRef.current = null;
    }, TRANSCRIPT_CLEAR_DELAY_MS);
  }, []);

  const commitAmplitude = useCallback((nextAmplitude: number, force = false) => {
    const clamped = Math.max(0, Math.min(1, nextAmplitude));
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();

    liveAmplitudeRef.current = clamped;

    if (!force && now - lastAmplitudeCommitAtRef.current < AMPLITUDE_COMMIT_MS) {
      return;
    }

    lastAmplitudeCommitAtRef.current = now;
    setAmplitude(clamped);
  }, []);

  // Initialize speech recognition
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const SpeechRecognition =
      (window as SpeechRecognitionWindow).SpeechRecognition ??
      (window as SpeechRecognitionWindow).webkitSpeechRecognition;

    if (!SpeechRecognition) return;

    const recognition = new SpeechRecognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = 'es-ES';

    recognition.onstart = () => {
      setVoiceError(null);
      clearTranscriptPreview();
      setIsListening(true);
      setState('listening');
    };

    recognition.onresult = (event: SpeechRecognitionEventLike) => {
      if (discardedRef.current.has(recognition)) return;
      let finalTranscript = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const alternative = result?.[0];
        if (result?.isFinal && alternative) {
          finalTranscript += alternative.transcript;
        }
      }
      const text = finalTranscript.replace(/\s+/g, ' ').trim();
      if (!text) return;
      if (isSelfEcho(Date.now(), speakingUntilRef.current, bargeInRef.current)) return;

      transcriptListenersRef.current.forEach((listener) => listener(text));
      utteranceIdRef.current += 1;
      setUtterance({ id: utteranceIdRef.current, text });
      showTranscriptPreview(text);
    };

    recognition.onerror = () => {
      setIsListening(false);
      setState('idle');
    };

    recognition.onend = () => {
      setIsListening(false);
      setState((s) => (s === 'listening' ? 'idle' : s));
    };

    recognitionRef.current = recognition;

    return () => {
      recognition.stop();
      providerRef.current.cancel();
      if (animationFrameRef.current) cancelAnimationFrame(animationFrameRef.current);
      if (transcriptTimerRef.current) window.clearTimeout(transcriptTimerRef.current);
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
      audioContextRef.current?.close();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Audio amplitude monitoring
  const monitorAmplitude = useCallback(() => {
    if (!analyserRef.current) return;

    const dataArray = new Uint8Array(analyserRef.current.frequencyBinCount);
    analyserRef.current.getByteTimeDomainData(dataArray);

    // Calculate RMS amplitude
    let sum = 0;
    for (let i = 0; i < dataArray.length; i++) {
      const normalized = ((dataArray[i] ?? 128) - 128) / 128;
      sum += normalized * normalized;
    }
    const rms = Math.sqrt(sum / dataArray.length);

    liveAmplitudeRef.current = liveAmplitudeRef.current * 0.8 + rms * 0.2;
    commitAmplitude(liveAmplitudeRef.current);

    animationFrameRef.current = requestAnimationFrame(monitorAmplitude);
  }, [commitAmplitude]);

  const startListening = useCallback(async (options?: { livePartials?: boolean }): Promise<boolean> => {
    // `micStreamRef` recién se llena DESPUÉS de sondear Whisper y abrir el
    // micrófono (dos awaits). Dos llamadas seguidas —el fin de un turno y un
    // toque tuyo, por ejemplo— pasaban las dos por el guard y dejaban DOS
    // capturas vivas sobre el mismo micrófono: cada frase se transcribía y se
    // procesaba dos veces. La bandera se levanta de forma sincrónica, antes
    // del primer await, que es lo único que cierra la carrera.
    if (micStreamRef.current || startingListeningRef.current) return true;
    startingListeningRef.current = true;
    // Abrir el micrófono (permiso, contexto de audio, worklet) no es
    // instantáneo. Sin señal, el silencio parecía "no me escucha": la
    // pantallita muestra la barra de carga hasta que está lista.
    setState('thinking');

    try {
      setVoiceError(null);
      clearTranscriptPreview();
      liveAmplitudeRef.current = 0;

      // ¿Hay Whisper? Solo el SÍ se cachea. Cachear el "no" mataba el dictado
      // para toda la sesión si el server estaba reiniciándose justo cuando la
      // app sondeó (pasó el 22/8): el fallback Web Speech no existe en
      // WebKitGTK, así que el mic escuchaba pero no transcribía nunca.
      // Re-sondear cuesta un fetch con timeout de 1,5s por pulsación: nada.
      if (whisperAvailableRef.current !== true) {
        whisperAvailableRef.current = await probeWhisper(sttBaseUrl());
      }

      if (whisperAvailableRef.current) {
        // Use Whisper STT
        const whisper = new WhisperSTT({
          onStart: () => {
            setVoiceError(null);
            clearTranscriptPreview();
            setIsListening(true);
            setState('listening');
          },
          onTranscript: (text: string) => {
            if (discardedRef.current.has(whisper)) return;
            if (isSelfEcho(Date.now(), speakingUntilRef.current, bargeInRef.current)) return;
            const suspect = echoSuspectRef.current;
            if (suspect && Date.now() < suspect.until) {
              if (repeatsDaimon(text, suspect.text)) {
                // Se cortó con su propio eco: no es un mensaje, y sigue con lo que le faltaba decir.
                echoSuspectRef.current = null;
                whisper.learnSelfEcho();
                if (suspect.epoch === speakEpochRef.current) resumeRef.current(suspect.unsaid);
                return;
              }
              // Habló la persona: lo que quedó sin decir ya no va.
              suspect.unsaid = [];
            }
            transcriptListenersRef.current.forEach((listener) => listener(text));
            utteranceIdRef.current += 1;
            setUtterance({ id: utteranceIdRef.current, text });
            showTranscriptPreview(text);
          },
          onError: (err: string) => {
            setVoiceError(err);
          },
          onEnd: () => {
            setIsListening(false);
            setState((s) => (s === 'listening' ? 'idle' : s));
          },
          onAmplitude: (amp: number) => {
            commitAmplitude(amp);
          },
          // Mientras Daimon suena (y la cola de después) el micrófono no junta audio.
          deafUntil: () => speakingUntilRef.current,
          // Interrumpirlo: si empezás a hablar mientras Daimon habla, se
          // calla en el acto y lo tuyo pasa a ser el turno. Sólo se arma con
          // el micrófono sin eco del sistema (ver `bargeInRef`); con el
          // micrófono común se oiría a sí mismo y se cortaría solo.
          dictation: options?.livePartials,
          // En la nube cada pedido se paga: ahí la frase entra entera al terminar.
          onPartial: options?.livePartials && !sttIsCloud()
            ? (text: string) => {
                if (discardedRef.current.has(whisper)) return;
                if (isSelfEcho(Date.now(), speakingUntilRef.current, bargeInRef.current)) return;
                partialListenersRef.current.forEach((listener) => listener(text));
              }
            : undefined,
          onSpeechStart: () => {
            if (!bargeInRef.current) return;
            if (stateRef.current !== 'speaking') return;
            const now = Date.now();
            const heard = phrasesRef.current.filter((phrase) => phrase.endsAt > now - ECHO_RECENT_MS);
            silenceRef.current();
            echoSuspectRef.current = {
              until: now + ECHO_SUSPECT_MS,
              epoch: speakEpochRef.current,
              text: heard.map((phrase) => phrase.text).join(' '),
              unsaid: heard.filter((phrase) => phrase.endsAt > now && !phrase.again),
            };
            // Ya no suena nada: lo que estás diciendo no puede caer en la cola de sordera.
            speakingUntilRef.current = 0;
            setState('listening');
            interruptionListenersRef.current.forEach((listener) => listener());
          },
        }, sttBaseUrl(), sttHeaders());
        whisperRef.current = whisper;
        if (!(await whisper.start())) {
          // No arrancó (el micrófono no contestó, o lo cortaron): no se lo da por abierto,
          // así el próximo intento lo vuelve a pedir, y la pantallita no queda pensando.
          if (whisperRef.current === whisper) whisperRef.current = null;
          setState((s) => (s === 'thinking' ? 'idle' : s));
          return false;
        }
        // Interrumpir por voz sólo si el micrófono viene sin eco Y la persona
        // lo pidió: con un parlante, la cancelación de eco no alcanza.
        bargeInRef.current = whisper.echoCancelled && allowBargeInRef.current;
        setCanBargeIn(bargeInRef.current);
        // Mark mic as "active" so we know to clean up
        micStreamRef.current = new MediaStream();
      } else if (!recognitionRef.current) {
        // La ventana (WebKitGTK) no trae reconocedor: abrir el micrófono igual lo dejaba «pensando»
        // para siempre, sin nadie que transcribiera.
        setVoiceError(await noEarReason());
        setState((s) => (s === 'thinking' ? 'idle' : s));
        return false;
      } else {
        // Fallback: Browser Web Speech API
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        micStreamRef.current = stream;

        const audioContext = new AudioContext();
        audioContextRef.current = audioContext;
        if (audioContext.state === 'suspended') {
          await audioContext.resume();
        }

        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 256;
        analyserRef.current = analyser;

        const source = audioContext.createMediaStreamSource(stream);
        source.connect(analyser);

        monitorAmplitude();

        try {
          recognitionRef.current.start();
        } catch {
          // The browser throws if recognition was already started.
        }
      }
      return true;
    } catch (err) {
      setVoiceError(errorToMessage(err));
      // Un fallo abriendo el micrófono (permiso denegado, sin dispositivo) no
      // puede dejar la pantallita en "pensando" para siempre: se vuelve a reposo
      // igual que cuando `whisper.start()` no arranca.
      setIsListening(false);
      setState((s) => (s === 'thinking' ? 'idle' : s));
      return false;
    } finally {
      startingListeningRef.current = false;
      if (cancelStartRef.current) {
        cancelStartRef.current = false;
        stopListeningRef.current();
      }
    }
  }, [clearTranscriptPreview, monitorAmplitude, commitAmplitude, showTranscriptPreview]);

  const stopListening = useCallback((options?: { discard?: boolean }): Promise<void> => {
    if (startingListeningRef.current) cancelStartRef.current = true;
    // Stop Whisper if active. Lo que quedó en camino sigue llegando por `onTranscript`, salvo que se descarte.
    let settled = Promise.resolve();
    if (options?.discard) {
      if (whisperRef.current) discardedRef.current.add(whisperRef.current);
      if (recognitionRef.current) discardedRef.current.add(recognitionRef.current);
    }
    if (whisperRef.current) {
      settled = whisperRef.current.stop();
      whisperRef.current = null;
    }

    if (recognitionRef.current) {
      recognitionRef.current.stop();
    }

    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }

    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach(track => track.stop());
      micStreamRef.current = null;
    }

    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }

    liveAmplitudeRef.current = 0;
    commitAmplitude(0, true);
    setIsListening(false);
    setState('idle');
    return settled;
  }, [commitAmplitude]);
  stopListeningRef.current = stopListening;

  const speakQueueRef = useRef<Promise<void>>(Promise.resolve());

  const speak = useCallback(
    async (utterance: string | { clip: string }, gapless = false, request: SpeakRequest = {}): Promise<void> => {
      const { provider, profile } = voiceFor(request);
      // Con micrófono sin eco el micrófono NO se apaga: así se lo puede
      // interrumpir (ver `onSpeechStart`). Sin eso hay que turnarse, porque el
      // micrófono lo oiría a él y se cortaría a sí mismo.
      const epoch = speakEpochRef.current;
      const stillSpeaking = (provider.remainingMs?.() ?? 0) > 0;
      // La guardia empieza midiendo el eco, y ese rato no se lo puede cortar: se arma una vez por
      // párrafo. Rearmarla en cada oración lo dejaba sordo casi todo el tiempo que hablaba.
      if (!bargeInRef.current) stopListening();
      else if (!stillSpeaking || !whisperRef.current?.guarding) whisperRef.current?.setSpeakingGuard(true);
      speakingUntilRef.current = Number.POSITIVE_INFINITY;
      if (speechEndTimerRef.current) {
        clearTimeout(speechEndTimerRef.current);
        speechEndTimerRef.current = null;
      }
      // Encadenando detrás de audio que ya suena NO se vuelve a "pensando":
      // el párrafo es continuo y el indicador no tiene por qué parpadear
      // entre oración y oración.
      if (!gapless || !stillSpeaking) setState('thinking');
      setVoiceError(null);
      liveAmplitudeRef.current = 0;
      const speakOptions: SpeakOptions = {
        onAmplitude: ({ amplitude: a }) => commitAmplitude(a, a <= 0.01 || a >= 0.98),
        onStateChange: (s: BubbleState) => {
          if (epoch !== speakEpochRef.current) return;
          // Recién ahora se lo oye: el eco se mide desde acá, no desde que se pidió la frase.
          if (s === 'speaking' && !stillSpeaking && bargeInRef.current) whisperRef.current?.setSpeakingGuard(true);
          setState(s);
        },
        lang: 'es-ES',
        gapless,
      };

      try {
        if (typeof utterance !== 'string') {
          // Un audio grabado que no se pudo leer se saltea: no hay otra voz que lo reemplace.
          await provider.playClip?.(utterance.clip, speakOptions).catch((error: unknown) => {
            if (!isAbortError(error)) console.warn('[voz] no sonó el audio grabado', error);
          });
          return;
        }
        const text = utterance;
        await provider.speak(text, speakOptions, profile);
      } catch (error) {
        // Cancelación intencional (llegó otra frase / stop): silencio, no blurtear.
        if (isAbortError(error)) return;
        if (profile.providerId === 'browser') throw error;
        const text = utterance as string;
        // La voz local (marvin) tuvo un hipo en esta frase. El server casi siempre
        // responde bien, así que reintentamos UNA vez con la misma voz antes de
        // saltar a una voz del browser con otro acento (lo que se oía "de España").
        try {
          await provider.speak(text, speakOptions, profile);
        } catch (retryError) {
          if (isAbortError(retryError)) return;
          setVoiceError(errorToMessage(retryError));
          await new BrowserTTSProvider().speak(text, speakOptions, getBrowserFallbackProfile());
        }
      } finally {
        // Si la cortaron, quien la cortó ya dejó el micrófono y el estado como van.
        if (epoch === speakEpochRef.current) {
          // Termine bien, mal o cancelada, el micrófono vuelve a escuchar
          // normal. Sin esto una excepción dejaba la guardia puesta y había que
          // gritarle para que te oyera.
          // Encadenando, speak() vuelve cuando la frase quedó PROGRAMADA, no
          // cuando sonó: soltar el micrófono acá lo dejaría oyendo el resto del
          // párrafo. Se espera lo que falte de la línea de tiempo.
          const remaining = provider.remainingMs?.() ?? 0;
          speakingUntilRef.current = Date.now() + remaining + SELF_ECHO_TAIL_MS;
          if (remaining <= 0) {
            whisperRef.current?.setSpeakingGuard(false);
          } else {
            speechEndTimerRef.current = setTimeout(() => {
              speechEndTimerRef.current = null;
              whisperRef.current?.setSpeakingGuard(false);
              setState((current) => (current === 'speaking' ? 'idle' : current));
            }, remaining);
          }
        }
      }
    },
    [commitAmplitude, stopListening, voiceFor],
  );

  const enqueueSpeak = useCallback(
    (text: string, request: SpeakRequest = {}, again = false): Promise<void> => {
      // El TTS no ignora lo que no sabe pronunciar: lo intenta. Un emoji al
      // final de la frase le salía como un balbuceo.
      const { provider, profile } = voiceFor(request);
      // La risa grabada es la voz de Daimon: con otra voz el «jaja» se sigue leyendo como antes.
      const laughs = provider.playClip !== undefined && LAUGH_VOICES.includes(profile.voiceRef ?? 'marvin-piper');
      const parts = laughs ? splitLaughter(text) : [{ kind: 'text' as const, text }];
      let next: Promise<void> = Promise.resolve();
      for (const part of parts) {
        let utterance: string | { clip: string };
        let phrase: SpokenPhrase | null = null;
        if (part.kind === 'laugh') {
          utterance = { clip: LAUGH_CLIP_URL };
        } else {
          const trimmed = textForSpeech(part.text);
          if (!trimmed) continue;
          // Sintetizar YA, mientras suena la frase anterior: sin esto cada oración
          // se pedía al terminar la de antes y el párrafo salía entrecortado.
          // Pedirla por adelantado ya es mandarla: lo privado se pide a la voz que lo va a decir.
          void provider.prefetch?.(trimmed, profile);
          utterance = trimmed;
          phrase = { text: trimmed, request, endsAt: Number.POSITIVE_INFINITY, again };
          const recent = Date.now() - ECHO_RECENT_MS;
          phrasesRef.current = [...phrasesRef.current.filter((said) => said.endsAt > recent), phrase];
        }
        // Desde ya está ocupado: esperar a que suene dejaba un hueco donde lo que se
        // había dicho mientras tanto arrancaba otro turno encima.
        if ((provider.remainingMs?.() ?? 0) <= 0) setState('thinking');
        const epoch = speakEpochRef.current;
        next = speakQueueRef.current
          .catch(() => undefined)
          .then(async () => {
            if (epoch !== speakEpochRef.current) return;
            try {
              await speak(utterance, true, request);
            } finally {
              if (phrase) phrase.endsAt = Date.now() + (provider.remainingMs?.() ?? 0);
            }
          });
        speakQueueRef.current = next.catch(() => undefined);
      }
      return next;
    },
    [speak, voiceFor],
  );
  resumeRef.current = (phrases) => {
    for (const phrase of phrases) void enqueueSpeak(phrase.text, phrase.request, true);
  };

  /**
   * Una frase de espera ("a ver, dejame pensarlo") mientras la respuesta tarda.
   * Sólo si ya está grabada con la voz que va a hablar: esperar al motor para
   * llenar una espera no tiene sentido. Devuelve si dijo algo.
   */
  const playCue = useCallback(
    (url: string): void => {
      const { provider } = voiceFor({});
      if (!provider.playClip) return;
      const next = speakQueueRef.current.catch(() => undefined).then(() => speak({ clip: url }, true));
      speakQueueRef.current = next.catch(() => undefined);
    },
    [speak, voiceFor],
  );

  const speakFiller = useCallback(
    (request: SpeakRequest & { kind?: FillerKind } = {}): boolean => {
      const { profile } = voiceFor(request);
      const { profileId, ready } = fillersRef.current;
      if (profileId !== profile.id) return false;
      const fitting = THINKING_FILLERS[request.kind ?? 'think'];
      const phrase = pickFiller(ready.filter((filler) => fitting.includes(filler)), lastFillerRef.current);
      if (!phrase) return false;
      lastFillerRef.current = phrase;
      void enqueueSpeak(phrase, { private: request.private });
      return true;
    },
    [enqueueSpeak, voiceFor],
  );

  /** Calla lo que suena y descarta las frases en cola, con la voz que sea. */
  const silence = useCallback(() => {
    speakEpochRef.current += 1;
    phrasesRef.current = [];
    providerRef.current.cancel();
    homeProviderRef.current?.cancel();
    speakQueueRef.current = Promise.resolve();
    // Se cortó: el temporizador que esperaba el final del párrafo ya no aplica.
    if (speechEndTimerRef.current) {
      clearTimeout(speechEndTimerRef.current);
      speechEndTimerRef.current = null;
    }
    whisperRef.current?.setSpeakingGuard(false);
    commitAmplitude(0, true);
  }, [commitAmplitude]);
  silenceRef.current = silence;

  const cancelSpeech = useCallback(() => {
    silence();
    speakingUntilRef.current = Date.now() + SELF_ECHO_TAIL_MS;
    setState('idle');
  }, [silence]);

  const setProfile = useCallback((id: string) => {
    setProfileId(id);
  }, []);

  const importCustomVoice = useCallback(async (file: File) => {
    setIsImportingVoice(true);
    setVoiceError(null);
    try {
      const converted = await convertAudioFileToVoicePack(file);
      await saveCustomVoicePack(converted.profile, converted.wavBlob, converted.sourceName);
      await uploadVoicePackToLocalServer(converted.profile, converted.wavBlob);
      setCustomProfiles((current) => [
        ...current.filter((profile) => profile.id !== converted.profile.id),
        converted.profile,
      ]);
      setProfileId(converted.profile.id);
    } catch (error) {
      setVoiceError(errorToMessage(error));
    } finally {
      setIsImportingVoice(false);
    }
  }, []);

  const awaitSpeechQueue = useCallback(async () => {
    const epoch = speakEpochRef.current;
    try {
      await speakQueueRef.current;
    } catch {
      // Lo que falló al hablar ya quedó en `voiceError`; acá sólo importa que terminó.
    }
    // Encadenando, la cola se vacía al PROGRAMAR la última frase. Quien espera su turno abre el
    // micrófono al volver, y abrirlo antes de que termine de sonar era oírse a sí mismo.
    const remaining = () => speakingUntilRef.current - SELF_ECHO_TAIL_MS - Date.now();
    while (epoch === speakEpochRef.current && remaining() > 0) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(remaining(), 100)));
    }
  }, []);

  return {
    amplitude,
    state,
    isListening,
    /** El micrófono entrega la sala sin la voz de Daimon: se lo puede cortar. */
    canBargeIn,
    startListening,
    stopListening,
    subscribeTranscripts,
    subscribePartials,
    subscribeInterruptions,
    speak,
    enqueueSpeak,
    speakFiller,
    playCue,
    cancelSpeech,
    awaitSpeechQueue,
    transcript,
    utterance,
    activeProfile,
    profiles,
    setProfile,
    importCustomVoice,
    isImportingVoice,
    voiceError,
  };
}
