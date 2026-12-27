import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

import { grabVideoFrame } from "../app/videoFrame";
import { useCameraVision, type CameraVisionApi } from "./useCameraVision";
import { logger } from "../app/logger";
import { chatImageMime, type PhotoAttachment } from "../app/photoAttachment";
import { clipForSpeech, createSpokenSentenceFilter, MAX_SPOKEN_CHARS, MAX_SPOKEN_SENTENCE_CHARS, speechText, spokenSentences } from "../app/speech";
import { playVoiceActivate } from "../app/sound";
import type { ShellView } from "../components/ShellSidebar";
import type { ChatTurnPhase } from "../app/chat/phases";
import type { DaimonRouting } from "../app/chat/messages";
import type { ChatHookResult } from "./useChat";
import type { PwaApi } from "./usePwa";
import type { DictationLive, VoiceHookResult, VoiceUtterance } from "./useVoiceTypes";
import { fillerKindFor, THINKING_FILLER_DELAY_MS } from "../voice/thinkingFillers";
import { pickProcessingCue } from "../voice/cues";
import type { LiveFrameStore } from "../app/shell/liveScreenFrame";

function shouldSummonVoiceFromUrl(): boolean {
  const summon = new URLSearchParams(window.location.search).get("summon");
  return summon === "voice" || summon === "1" || summon === "true";
}

function clearSummonUrlParam(): void {
  const params = new URLSearchParams(window.location.search);
  params.delete("summon");
  const search = params.toString();
  window.history.replaceState(null, "", `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`);
}

export type RunTurn = (
  userText: string,
  options?: {
    speakReply?: boolean;
    resumeListening?: boolean;
    /** Lo dijo la persona en la voz avanzada: es lo único que va a otra charla con `setVoiceTarget`. */
    voiceLoop?: boolean;
    /** La foto que la persona adjuntó en el input: va con el mensaje en vez de lo en vivo. */
    image?: PhotoAttachment;
  },
) => Promise<string>;

const NO_REPLY_NOTICE = "No me llegó una respuesta esa vez. ¿Podés repetir?";

/**
 * Quién contesta la voz avanzada cuando no es la charla principal (la charla de un bot):
 * recibe lo dicho y devuelve la respuesta, que se dice en voz alta ("" si no contestó;
 * `null` si lo dicho salió junto con otro mensaje y la respuesta la dice ése). Los otros
 * turnos (pantallita, tareas, Alt+Z) no pasan por acá.
 */
export type VoiceTarget = (userText: string) => Promise<string | null>;

interface UseVoiceOrchestrationOptions {
  chat: ChatHookResult;
  voice: VoiceHookResult;
  pwa: PwaApi;
  /** The Settings modal owns Escape while it is open. */
  settingsOpen: boolean;
  setActiveView: Dispatch<SetStateAction<ShellView>>;
  /** El último cuadro de la pantallita externa, que viaja con el próximo turno. */
  liveFrames: LiveFrameStore;
}

export interface VoiceOrchestrationApi {
  voiceMode: boolean;
  screenShareMode: boolean;
  setScreenShareMode: Dispatch<SetStateAction<boolean>>;
  /** True while a live screen stream is held open (see `toggleRealtimeScreen`). */
  realtimeActive: boolean;
  /**
   * Empieza/para "ver pantalla en vivo": mientras está activo, cada turno le
   * manda a Daimon una foto FRESCA de lo que hay en pantalla en ese momento
   * (no la de cuando lo activaste). Antes `realtimeActive` era un booleano sin
   * nada atrás — cambiaba un ícono y no hacía nada más.
   */
  toggleRealtimeScreen: () => Promise<void>;
  /** Que Daimon te vea por la cámara, desde la voz avanzada. Se apaga al cerrar la voz. */
  camera: CameraVisionApi;
  dictationMode: boolean;
  /** Gate so streamed text only shows once speech (if any) finished. */
  liveReplyReleased: boolean;
  runTurn: RunTurn;
  handleVoiceToggle: () => void;
  /** Tocar los ojos mientras habla: lo calla, frena la respuesta y vuelve a escuchar. */
  handleInterruptSpeech: () => void;
  handleDaimonCall: () => void;
  handleCloseDaimonSurface: () => void;
  /** Con `live` el texto se ve mientras se habla y el micrófono sigue hasta que lo apaguen. */
  handleDictate: (onText?: (text: string) => void, live?: DictationLive) => void;
  handleCaptureScreen: () => Promise<void>;
  /** Enter voice mode (chime + listen) without toggling anything else. */
  summonVoice: () => void;
  /** Stop the voice conversation but keep the sphere / screen-share alive. */
  stopVoice: () => void;
  /** Forget the last consumed utterance so the next one is sent again. */
  resetUtteranceGate: () => void;
  /** Desvía los turnos de voz a otra charla mientras esté puesto; `null` los devuelve al chat. */
  setVoiceTarget: (target: VoiceTarget | null) => void;
}

/**
 * Voice-mode/turn orchestration: runs chat turns (with streamed TTS), and owns
 * the interaction surfaces around them — voice overlay, screen share,
 * dictation, the ?summon= deep link and the Escape/wake-lock plumbing.
 */
export function useVoiceOrchestration({
  chat,
  voice,
  pwa,
  settingsOpen,
  setActiveView,
  liveFrames,
}: UseVoiceOrchestrationOptions): VoiceOrchestrationApi {
  const [voiceMode, setVoiceMode] = useState(false);
  const [screenShareMode, setScreenShareMode] = useState(false);
  const [realtimeActive, setRealtimeActive] = useState(false);
  const [dictationMode, setDictationMode] = useState(false);
  const [liveReplyReleased, setLiveReplyReleased] = useState(true);

  // El `runTurn` en vuelo conserva el `voiceMode` del arranque en su closure:
  // este ref deja ver si la superficie sigue abierta cuando el turno termina.
  const voiceModeRef = useRef(voiceMode);
  voiceModeRef.current = voiceMode;

  const dictationUtteranceRef = useRef(0);
  const dictationTargetRef = useRef<((text: string) => void) | null>(null);
  const dictationStopTimerRef = useRef<number | null>(null);
  // Tras parar: la transcripción final que llegue en 5 s todavía va al campo.
  const dictationFlushRef = useRef(false);
  /** Cómo cerrar el dictado en vivo: abierto o entregando lo que venía en camino. */
  const dictationLiveRef = useRef<(() => void) | null>(null);
  const urlSummonHandledRef = useRef(false);
  const sentUtteranceIdRef = useRef(0);
  // `useVoice` no borra la última frase oída. Reabrir la compuerta en 0 la volvía a mandar al
  // prender la voz o cambiar de charla; ahora se da por oída hasta la que ya está.
  const heardUtteranceIdRef = useRef(0);
  heardUtteranceIdRef.current = voice.utterance?.id ?? 0;
  /** Frases oídas mientras Daimon estaba ocupado: salen juntas en el próximo turno. */
  const heldUtterancesRef = useRef<VoiceUtterance[]>([]);
  /** El turno en curso, hasta que su respuesta quedó dicha o en la cola de la voz. */
  const activeTurnRef = useRef<{ stopped: boolean } | null>(null);
  const [turnsDone, setTurnsDone] = useState(0);
  const voiceTargetRef = useRef<VoiceTarget | null>(null);
  // El MediaStream de "ver pantalla en vivo" se mantiene ABIERTO acá (no en un
  // estado de React: cambiaría en cada frame) para no volver a pedir permiso
  // en cada turno — se le saca una foto fresca del stream YA vivo cada vez.
  const screenStreamRef = useRef<MediaStream | null>(null);
  const camera = useCameraVision();
  const stopCamera = camera.stop;
  const grabCameraFrame = camera.frame;

  const isSpeaking = voice.state === "speaking";

  // La cámara es parte de la voz avanzada: al cerrarla, se apaga.
  useEffect(() => {
    if (!voiceMode) stopCamera();
  }, [voiceMode, stopCamera]);

  // `pwa` es un objeto nuevo en cada render (usePwa/useShellServices): si el
  // efecto dependiera de él, cada render volvería a pedir el wake lock y el
  // sentinel nuevo provocaría otro render — un bucle que acumula sentinels.
  // La ref guarda la última versión sin volver a disparar el efecto.
  const pwaRef = useRef(pwa);
  pwaRef.current = pwa;

  useEffect(() => {
    if (voiceMode) {
      void pwaRef.current.acquireWakeLock();
    } else {
      void pwaRef.current.releaseWakeLock();
    }
  }, [voiceMode]);

  // El WebView de Capacitor (Android) NO implementa getDisplayMedia: antes esto
  // fallaba en silencio (try/catch + logger.error nomás), así que tocar "Capturar
  // pantalla" o "Ver pantalla en vivo" desde el celular no hacía NADA visible. La
  // captura nativa (MediaProjection) es una feature propia de Android que no existe
  // hoy — hasta que se construya, avisamos derecho en vez de fingir que funciona.
  const reportScreenCaptureUnsupported = useCallback(() => {
    logger.error("getDisplayMedia no está disponible en este entorno (Android WebView).");
    chat.appendAssistantMessage(
      "No puedo ver tu pantalla desde acá: compartir pantalla todavía no está " +
        "soportado en la app móvil (sí funciona en la de escritorio y en el navegador).",
    );
  }, [chat]);

  const stopRealtimeScreen = useCallback(() => {
    screenStreamRef.current?.getTracks().forEach((t) => t.stop());
    screenStreamRef.current = null;
    setRealtimeActive(false);
  }, []);

  const handleCloseDaimonSurface = useCallback(() => {
    if (dictationStopTimerRef.current) {
      window.clearTimeout(dictationStopTimerRef.current);
      dictationStopTimerRef.current = null;
    }
    dictationTargetRef.current = null;
    dictationLiveRef.current?.();
    // Cerrar no manda lo que se estaba diciendo (20/12): se descarta, como la ✕ con Alt+Z.
    void voice.stopListening({ discard: true });
    voice.cancelSpeech();
    setVoiceMode(false);
    setScreenShareMode(false);
    stopRealtimeScreen();
    setDictationMode(false);
  }, [voice, stopRealtimeScreen]);

  const handleCaptureScreen = useCallback(async () => {
    if (typeof navigator.mediaDevices?.getDisplayMedia !== "function") {
      reportScreenCaptureUnsupported();
      return;
    }
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: "monitor" } as MediaTrackConstraints,
      });
      const base64 = await grabVideoFrame(stream);
      if (!base64) return;
      await chat.send("Analiza esta captura de pantalla", { image: base64 });
    } catch (err) {
      logger.error("Screen capture failed:", err);
    } finally {
      stream?.getTracks().forEach((t) => t.stop());
    }
  }, [chat, reportScreenCaptureUnsupported]);

  // Empieza/para "ver pantalla en vivo". getDisplayMedia se llama DIRECTO desde acá
  // (no desde un useEffect reactivo a `realtimeActive`) porque necesita un gesto de
  // usuario real: si el pedido de permiso se dispara desde un efecto en vez del click
  // mismo, algunos navegadores lo rechazan por no verlo como una interacción directa.
  const toggleRealtimeScreen = useCallback(async () => {
    if (screenStreamRef.current) {
      stopRealtimeScreen();
      return;
    }
    if (typeof navigator.mediaDevices?.getDisplayMedia !== "function") {
      reportScreenCaptureUnsupported();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: "monitor" } as MediaTrackConstraints,
      });
      screenStreamRef.current = stream;
      setRealtimeActive(true);
      // El navegador tiene su PROPIA barra de "dejar de compartir": si el usuario la
      // usa ahí (no nuestro botón), el track termina solo y el estado tiene que
      // seguirlo — si no, el ícono seguiría diciendo "en vivo" con el stream muerto.
      stream.getVideoTracks()[0]?.addEventListener("ended", stopRealtimeScreen);
    } catch (err) {
      logger.error("No se pudo empezar a ver la pantalla en vivo:", err);
    }
  }, [stopRealtimeScreen, reportScreenCaptureUnsupported]);

  useEffect(() => {
    // In voice mode: reveal text only AFTER Marvin finishes speaking
    // In text mode: reveal immediately when thinking completes
    if (!chat.isThinking && !isSpeaking) {
      setLiveReplyReleased(true);
    }
  }, [chat.isThinking, isSpeaking]);

  /** El último ruidito de «procesando», para no repetirlo. */
  const lastCueRef = useRef<string | null>(null);

  const runTurn = useCallback<RunTurn>(
    async (userText, options) => {
      const trimmed = userText.trim();
      if (!trimmed) return "";

      const shouldResumeListening = Boolean(options?.resumeListening && voiceMode);
      const shouldSpeak = options?.speakReply ?? voiceMode;
      // Si la superficie estaba abierta al arrancar, un cierre durante el turno
      // (Escape, guardar, stopVoice) no debe hacerlo hablar ni reabrir el mic.
      const startedInVoiceMode = voiceMode;
      const surfaceStillOpen = () => voiceModeRef.current || !startedInVoiceMode;
      const turn = { stopped: false };
      activeTurnRef.current = turn;
      /** Si todavía corresponde hablar: con la superficie abierta y sin que hayan tocado el stop. */
      const maySpeak = () => !turn.stopped && surfaceStillOpen();

      // Con el micrófono sin eco el micrófono queda ABIERTO todo el turno: es
      // lo que permite cortarlo mientras habla. Sin eso hay que turnarse.
      if (shouldResumeListening && !voice.canBargeIn) {
        voice.stopListening();
      }

      // La pantallita, una tarea aceptada o Alt+Z le hablan a Daimon aunque haya otra charla abierta.
      const target = options?.voiceLoop ? voiceTargetRef.current : null;
      // La respuesta escrita del chat espera a la voz; la de otra charla no pasa por acá.
      if (!target) setLiveReplyReleased(!shouldSpeak);

      let spokenChars = 0;
      // El host avisa antes de la primera palabra si el turno lleva datos privados:
      // la voz elige con qué motor decirlo (ver `useVoice`).
      let privateTurn = false;
      const notePrivate = (_phase: ChatTurnPhase, routing: Partial<DaimonRouting>) => {
        if (routing.usedPrivate) privateTurn = true;
      };
      // Apenas entra lo que dijiste, un ruidito de disco: «te oí, estoy procesando». La espera
      // en silencio hasta la primera palabra se siente como que no llegó.
      if (shouldSpeak && maySpeak() && voice.playCue) {
        lastCueRef.current = pickProcessingCue(lastCueRef.current);
        voice.playCue(lastCueRef.current);
      }
      // Si la primera oración tarda, una frase de espera ya grabada y acorde a lo que pediste
      // («ya me fijo», «ahí lo hago»): el silencio largo se siente como que no te oyó. A un
      // saludo no se le dice nada: alcanza con el ruidito de arriba.
      const fillerKind = fillerKindFor(trimmed);
      let fillerTimer: ReturnType<typeof setTimeout> | null =
        shouldSpeak && fillerKind
          ? setTimeout(() => {
              fillerTimer = null;
              if (spokenChars === 0 && maySpeak()) {
                voice.speakFiller({ private: Boolean(target) || privateTurn, kind: fillerKind });
              }
            }, THINKING_FILLER_DELAY_MS)
          : null;
      const stopFiller = () => {
        if (fillerTimer) clearTimeout(fillerTimer);
        fillerTimer = null;
      };
      const isSpeakable = createSpokenSentenceFilter();
      const speakStreamingSentence = (sentence: string) => {
        stopFiller();
        if (!maySpeak()) return;
        if (spokenChars >= MAX_SPOKEN_CHARS) return;
        // Never read code/markup aloud (canvas artifacts, code blocks).
        if (!isSpeakable(sentence)) return;
        const remaining = MAX_SPOKEN_CHARS - spokenChars;
        const clipped = clipForSpeech(sentence, Math.min(remaining, MAX_SPOKEN_SENTENCE_CHARS));
        if (!clipped) return;
        spokenChars += clipped.length;
        void voice.enqueueSpeak(clipped, { private: privateTurn });
      };

      try {
        if (target) {
          // Otra charla contesta: no lleva fotos en vivo y su respuesta se dice de una vez al final.
          // Un bot puede estar leyendo correo: se dice siempre con la voz privada.
          const reply = await target(trimmed);
          stopFiller();
          if (reply === null) return "";
          // Oración por oración, como el chat: la siguiente se sintetiza mientras suena la anterior.
          const sentences = reply ? spokenSentences(reply) : [NO_REPLY_NOTICE];
          if (sentences.length && shouldSpeak && maySpeak()) {
            let last: Promise<void> = Promise.resolve();
            for (const sentence of sentences) last = voice.enqueueSpeak(sentence, { private: true });
            await last;
          }
          return reply;
        }
        // "Ver pantalla en vivo": una foto FRESCA del stream ya abierto en cada turno,
        // no la de cuando se activó — así Daimon ve lo que hay en pantalla AHORA.
        // Si el vivo viene de la pantallita externa, el último cuadro que mandó.
        // Con la cámara prendida, Daimon te ve a vos: ese cuadro va primero (un turno
        // lleva una sola imagen).
        // La foto que eligió la persona va sola: un turno lleva una sola imagen.
        const attached = options?.image;
        const cameraFrame = attached ? undefined : ((await grabCameraFrame()) ?? undefined);
        const screenFrame = !attached && !cameraFrame && screenStreamRef.current
          ? ((await grabVideoFrame(screenStreamRef.current).catch((err: unknown) => {
              logger.error("No se pudo sacar el frame en vivo:", err);
              return null;
            })) ?? undefined)
          : undefined;
        const liveFrame = cameraFrame ?? screenFrame;
        const externalFrame = attached || liveFrame ? null : liveFrames.fresh();
        // Cortado (otro mensaje, "detener") no es lo mismo que vacío: nadie quedó sin respuesta.
        let cut = false;
        const reply = await chat.send(trimmed, {
          onAborted: () => {
            cut = true;
          },
          ...(shouldSpeak ? { onSentence: speakStreamingSentence, onPhase: notePrivate } : {}),
          ...(liveFrame ? { image: liveFrame } : {}),
          ...(externalFrame ? { image: externalFrame, imageMime: "jpeg" as const } : {}),
          ...(attached ? { image: attached.base64, imageMime: chatImageMime(attached) } : {}),
        });
        stopFiller();
        // Lo señalado era de este mensaje: el siguiente no vuelve a mandar la misma captura.
        // Salvo que el turno se haya cortado: Daimon no llegó a contestar sobre eso.
        if (externalFrame && !cut) liveFrames.consumePointed(externalFrame);
        if (reply && shouldSpeak && spokenChars === 0) {
          const spoken = speechText(reply);
          if (spoken && maySpeak()) await voice.enqueueSpeak(clipForSpeech(spoken, MAX_SPOKEN_CHARS), { private: privateTurn });
        }
        if (!reply && !cut) {
          // chat.send resolvió pero sin texto (backend devolvió vacío) -- antes esto
          // no decía nada ni por texto ni por voz: en modo voz, donde el usuario ni
          // siquiera está mirando la pantalla, se sentía como que Daimon "no
          // contestó" o se quedó pensando para siempre.
          logger.error("Voice turn: el backend devolvió una respuesta vacía.");
          const notice = NO_REPLY_NOTICE;
          chat.appendAssistantMessage(notice);
          if (shouldSpeak && maySpeak()) void voice.enqueueSpeak(notice);
        }
        return reply;
      } catch (err) {
        // ANTES: sin catch, un error acá (backend caído, red, 500) se propagaba
        // como una promise rechazada que NADIE escuchaba (el "voice loop" de abajo
        // la dispara con `void runTurn(...)`) -- el usuario no veía ni oía nada, y
        // el `finally` de abajo igual reactivaba el micrófono, dejando la app
        // "escuchando" en silencio para siempre = el loop reportado.
        logger.error("Voice turn failed:", err);
        const notice = "Hubo un error respondiendo esa vez. ¿Podés repetir?";
        // La otra charla muestra su propio error; la principal no se entera.
        if (!target) chat.appendAssistantMessage(notice);
        if (shouldSpeak && maySpeak()) void voice.enqueueSpeak(notice);
        return "";
      } finally {
        stopFiller();
        if (shouldResumeListening && maySpeak()) {
          // Esperar a que termine de hablar sólo tiene sentido cuando hay que
          // turnarse; con micrófono sin eco ya viene escuchando y `startListening`
          // es idempotente.
          if (!voice.canBargeIn) await voice.awaitSpeechQueue();
          void voice.startListening();
        }
        if (activeTurnRef.current === turn) {
          activeTurnRef.current = null;
          setTurnsDone((done) => done + 1);
        }
      }
    },
    [chat, voice, voiceMode, grabCameraFrame, liveFrames],
  );

  // Si el componente se desmonta con el stream todavía vivo (ej. se cierra la app
  // sin pasar por handleCloseDaimonSurface), el track de captura no debe quedar
  // colgado — es la luz roja de "compartiendo pantalla" del navegador/SO.
  useEffect(() => {
    return () => {
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  // Voice loop: a finished utterance becomes the next spoken turn. Lo que se dice mientras
  // Daimon piensa o habla se junta y sale entero cuando se libera: antes sólo quedaba la
  // última frase y el ruido de después pisaba lo que se había dicho (prueba de Lucas, 22/12).
  useEffect(() => {
    const currentUtterance = voice.utterance;
    if (!voiceMode || !currentUtterance || currentUtterance.id === sentUtteranceIdRef.current) return;
    const held = heldUtterancesRef.current;
    if (!held.some((u) => u.id === currentUtterance.id)) held.push(currentUtterance);
    // «thinking» es la voz preparándose: la respuesta llegó y todavía no suena.
    if (voice.state === "speaking" || voice.state === "thinking" || chat.isThinking || activeTurnRef.current) return;

    heldUtterancesRef.current = [];
    sentUtteranceIdRef.current = currentUtterance.id;
    const text = held.map((u) => u.text.trim()).filter(Boolean).join(" ");
    void runTurn(text, { speakReply: true, resumeListening: true, voiceLoop: true });
  }, [chat.isThinking, runTurn, turnsDone, voice.state, voice.utterance, voiceMode]);

  /** Lo que estaba en espera se olvida y el turno en curso ya no habla. */
  const dropTurn = useCallback(() => {
    heldUtterancesRef.current = [];
    sentUtteranceIdRef.current = heardUtteranceIdRef.current;
    if (activeTurnRef.current) activeTurnRef.current.stopped = true;
    activeTurnRef.current = null;
  }, []);

  /**
   * El stop: calla la voz, frena lo que faltaba de la respuesta y cierra la voz avanzada. Hasta el
   * 23/12 dejaba el micrófono abierto y lo próximo que se oía arrancaba otro turno: para Lucas,
   * «no corta». Para interrumpirlo y seguir charlando está hablarle encima.
   */
  const handleInterruptSpeech = useCallback(() => {
    // Primero el turno: frenar el chat lo termina en el acto, y no tiene que reabrir el micrófono.
    dropTurn();
    if (voiceModeRef.current) void voice.stopListening({ discard: true });
    voice.cancelSpeech();
    if (chat.isThinking) chat.abort();
    setVoiceMode(false);
  }, [chat, voice, dropTurn]);

  const handleVoiceToggle = useCallback(() => {
    if (voiceMode) {
      handleInterruptSpeech();
      return;
    }

    playVoiceActivate();
    sentUtteranceIdRef.current = heardUtteranceIdRef.current;
    heldUtterancesRef.current = [];
    setVoiceMode(true);
    void voice.startListening();
  }, [voiceMode, voice, handleInterruptSpeech]);

  // Hablarle encima: la voz ya se calló sola, pero la respuesta seguía llegando y la oración
  // siguiente volvía a sonar. Lo que se diga ahora es el turno que sigue.
  const abortReplyRef = useRef<() => void>(() => {});
  abortReplyRef.current = () => {
    if (chat.isThinking) chat.abort();
  };
  const { subscribeInterruptions } = voice;
  useEffect(() => subscribeInterruptions?.(() => abortReplyRef.current()), [subscribeInterruptions]);

  const summonVoice = useCallback(() => {
    if (!voiceMode) {
      playVoiceActivate();
      sentUtteranceIdRef.current = heardUtteranceIdRef.current;
      heldUtterancesRef.current = [];
      setVoiceMode(true);
    }
    void voice.startListening();
  }, [voice, voiceMode]);

  /** Corta la conversación por voz pero DEJA VIVA la pantallita / el compartir pantalla.
   * Es el stop de la pantallita: calla a Daimon y devuelve el menú, sin cerrar nada más.
   * (handleCloseDaimonSurface, en cambio, apaga también screenShareMode — eso
   * esconderÍa la pantallita, que es justo lo que no queremos al frenar la voz.) */
  const stopVoice = useCallback(() => {
    voice.stopListening();
    voice.cancelSpeech();
    dropTurn();
    setVoiceMode(false);
  }, [voice, dropTurn]);

  /** Invocar a Daimon (`--summon`, la bandeja): la voz avanzada en el chat, o cortarla si ya está.
   * No lo saca a la pantallita: eso es el acompañante, y se elige aparte. */
  const handleDaimonCall = useCallback(() => {
    setActiveView("chat");
    if (voiceMode) {
      stopVoice();
      return;
    }
    summonVoice();
  }, [setActiveView, stopVoice, summonVoice, voiceMode]);

  useEffect(() => {
    if (urlSummonHandledRef.current || !shouldSummonVoiceFromUrl()) return;
    urlSummonHandledRef.current = true;
    clearSummonUrlParam();
    handleDaimonCall();
  }, [handleDaimonCall]);

  // Mic = dictation: speech-to-text into the active text field, no voice mode / no sphere centering.
  const handleDictate = useCallback((onText?: (text: string) => void, live?: DictationLive) => {
    if (dictationStopTimerRef.current) {
      window.clearTimeout(dictationStopTimerRef.current);
      dictationStopTimerRef.current = null;
    }

    if (dictationMode && dictationLiveRef.current) {
      // Las frases en camino siguen llegando hasta que `stopListening` se cumple.
      const close = dictationLiveRef.current;
      setDictationMode(false);
      void Promise.resolve(voice.stopListening()).finally(close);
      return;
    }

    if (dictationMode) {
      voice.stopListening();
      // El botón se apaga YA: antes el modo seguía encendido 5 s esperando la
      // transcripción final, el mic se veía activo y otro toque sólo volvía a
      // "parar". La frase que llegue en esa ventana se sigue entregando
      // (dictationFlushRef) al mismo campo.
      setDictationMode(false);
      dictationFlushRef.current = true;
      dictationStopTimerRef.current = window.setTimeout(() => {
        dictationStopTimerRef.current = null;
        dictationTargetRef.current = null;
        dictationFlushRef.current = false;
      }, 5000);
      return;
    }
    // Otra vuelta antes de que termine la anterior: una sola escucha, o las frases se duplican.
    dictationLiveRef.current?.();
    dictationFlushRef.current = false;
    dictationUtteranceRef.current = voice.utterance?.id ?? 0;
    setDictationMode(true);
    if (live && onText) {
      dictationTargetRef.current = null;
      const stopTexts = voice.subscribeTranscripts(onText);
      const stopPartials = voice.subscribePartials(live.onPartial);
      const close = () => {
        if (dictationLiveRef.current !== close) return;
        dictationLiveRef.current = null;
        stopTexts();
        stopPartials();
        live.onSettled();
      };
      dictationLiveRef.current = close;
      void voice.startListening({ livePartials: true }).then((opened) => {
        if (opened || dictationLiveRef.current !== close) return;
        close();
        setDictationMode(false);
      });
      return;
    }
    dictationTargetRef.current = onText ?? null;
    void voice.startListening();
  }, [dictationMode, voice]);

  useEffect(() => {
    if (!dictationMode && !dictationFlushRef.current) return;
    if (dictationLiveRef.current) return;
    const u = voice.utterance;
    if (!u || u.id === dictationUtteranceRef.current) return;
    dictationUtteranceRef.current = u.id;
    if (dictationStopTimerRef.current) {
      window.clearTimeout(dictationStopTimerRef.current);
      dictationStopTimerRef.current = null;
    }
    const target = dictationTargetRef.current;
    dictationTargetRef.current = null;
    dictationFlushRef.current = false;
    voice.stopListening();
    setDictationMode(false);
    if (target) {
      target(u.text);
    } else {
      void runTurn(u.text, { speakReply: false });
    }
  }, [dictationMode, voice, runTurn]);

  useEffect(() => {
    if (settingsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (!voiceMode && !screenShareMode && !dictationMode && !realtimeActive) return;
      event.preventDefault();
      event.stopPropagation();
      handleCloseDaimonSurface();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    dictationMode,
    handleCloseDaimonSurface,
    realtimeActive,
    screenShareMode,
    settingsOpen,
    voiceMode,
  ]);

  const resetUtteranceGate = useCallback(() => {
    sentUtteranceIdRef.current = heardUtteranceIdRef.current;
    heldUtterancesRef.current = [];
  }, []);

  const setVoiceTarget = useCallback((target: VoiceTarget | null) => {
    voiceTargetRef.current = target;
  }, []);

  return {
    voiceMode,
    screenShareMode,
    setScreenShareMode,
    realtimeActive,
    toggleRealtimeScreen,
    camera,
    dictationMode,
    liveReplyReleased,
    runTurn,
    handleVoiceToggle,
    handleInterruptSpeech,
    handleDaimonCall,
    handleCloseDaimonSurface,
    handleDictate,
    handleCaptureScreen,
    summonVoice,
    stopVoice,
    resetUtteranceGate,
    setVoiceTarget,
  };
}
