import { useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import { AudioModule, setAudioModeAsync, useAudioRecorder } from "expo-audio";
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from "expo-speech-recognition";

import { assetBlob } from "../files/assetBlob";
import { DICTATION_RECORDING } from "./voiceRecording";
import { hostRequest } from "./client";
import { limpiarDictado } from "./dictado";
import {
  MAX_DICTATION_MS,
  mergeRecognized,
  partialDue,
  type DictationListener,
} from "./dictationPlan";
import { REVEAL_END_MS } from "./dictationReveal";
import { whoListens } from "./whoListens";

export type DictationStage = "idle" | "recording" | "transcribing";

/**
 * Manda lo grabado al host (`POST /v1/bots/stt`) y devuelve el texto. En el
 * navegador la grabación es un `blob:` en webm; en el teléfono, un archivo m4a.
 */
export async function transcribeRecording(
  uri: string,
  { partial = false }: { partial?: boolean } = {},
): Promise<string> {
  const form = new FormData();
  // Un parcial del dictado en vivo: el host lo rechaza si ya hay otro en curso o si es largo.
  if (partial) form.append("partial", "1");
  if (Platform.OS === "web") {
    const blob = await (await fetch(uri)).blob();
    form.append("file", blob, "dictado.webm");
  } else {
    // El `fetch` del teléfono es el de Expo: no entiende el `{ uri, name, type }` viejo de React
    // Native («Unsupported FormDataPart implementation», 26/11). Va el archivo de expo-file-system,
    // como los adjuntos (`assetBlob`).
    // El nombre lleva la extensión real: ffmpeg en el host la usa para leer el audio.
    const extension = /\.(\w+)$/.exec(uri)?.[1] ?? "m4a";
    form.append("file", assetBlob({ uri }), `dictado.${extension}`);
  }
  // Por la ruta que haya: fuera de casa el audio viaja sellado por el relevo.
  const res = await hostRequest("/v1/bots/stt", { method: "POST", body: form });
  const body = (await res.json().catch(() => ({}))) as { text?: string; detail?: string };
  if (!res.ok) throw new Error(body.detail || `No se pudo pasar a texto (HTTP ${res.status})`);
  return limpiarDictado(body.text ?? "");
}

/** Lo que se espera a que el reconocedor de Android avise que terminó. */
const ANDROID_END_TIMEOUT_MS = 5000;
const NOTHING_HEARD = "No se entendió nada. Probá de nuevo, más cerca del micrófono.";

/** Mientras dura un dictado: se mira seguido si ya toca mandar un parcial. */
const PARTIAL_TICK_MS = 250;

/**
 * El micrófono de la caja: tocar para empezar, tocar para cortar (decisión de Lucas, 15/10/2026). Lo
 * dicho llega por `onText` para revisarlo en la caja antes de mandar: no se manda solo. Mientras se
 * habla, `partial` trae lo entendido hasta ahora (20/12). Escucha la PC, en vivo o al terminar, o el
 * reconocedor de Android si la PC no está y se lo eligió de respaldo.
 */
export function useDictation({
  onText,
  onError,
}: {
  onText: (text: string) => void;
  onError: (message: string) => void;
}) {
  const recorder = useAudioRecorder(DICTATION_RECORDING);
  const [stage, setStage] = useState<DictationStage>("idle");
  const [partial, setPartial] = useState("");
  const [listener, setListener] = useState<DictationListener | null>(null);
  const busy = useRef(false);
  const session = useRef(0);
  const android = useRef({
    on: false,
    finals: [] as string[],
    current: "",
    failed: false,
  });
  const androidGuard = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Los parciales de la PC: lo grabado hasta ahora, cada tanto, mientras se sigue grabando.
  useEffect(() => {
    if (stage !== "recording" || listener !== "pc-live") return;
    const mine = session.current;
    const startedAt = Date.now();
    let lastAt = startedAt;
    let inFlight = false;
    let gaveUp = false;
    const timer = setInterval(() => {
      const uri = recorder.uri;
      if (!uri || !partialDue({ now: Date.now(), startedAt, lastAt, inFlight, gaveUp })) return;
      inFlight = true;
      lastAt = Date.now();
      transcribeRecording(uri, { partial: true })
        .then((text) => {
          if (session.current === mine && text) setPartial(text);
        })
        // Un parcial que falla no corta el dictado: el texto final llega igual al terminar. Pero
        // no se manda otro: si la PC tardó, Whisper sigue con el anterior aunque acá se haya dejado.
        .catch((error: unknown) => {
          gaveUp = true;
          console.warn(
            "Daimon: un parcial del dictado falló:",
            error instanceof Error ? error.message : error,
          );
        })
        .finally(() => {
          inFlight = false;
        });
    }, PARTIAL_TICK_MS);
    return () => clearInterval(timer);
  }, [stage, listener, recorder]);

  // Un dictado olvidado se corta solo y lo dicho va a la caja, como si se hubiera tocado el micrófono.
  const toggleRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    if (stage !== "recording") return;
    const timer = setTimeout(() => void toggleRef.current(), MAX_DICTATION_MS);
    return () => clearTimeout(timer);
  }, [stage]);

  // El reconocedor de Android: frases cerradas y la que está en curso.
  useSpeechRecognitionEvent("result", (event) => {
    const a = android.current;
    if (!a.on) return;
    const text = event.results[0]?.transcript ?? "";
    if (event.isFinal) {
      if (text.trim()) a.finals.push(text);
      a.current = "";
    } else a.current = text;
    setPartial(mergeRecognized(a.finals, a.current));
  });
  useSpeechRecognitionEvent("error", (event) => {
    const a = android.current;
    if (!a.on || event.error === "aborted") return;
    a.failed = true;
    onError(
      event.error === "no-speech"
        ? NOTHING_HEARD
        : `Android no pudo dictar: ${event.message}`,
    );
  });
  // El cierre de un dictado de Android: con el evento «end» o, si nunca llega, al rato de cortarlo.
  const closeAndroid = () => {
    const a = android.current;
    if (!a.on) return;
    a.on = false;
    if (androidGuard.current) clearTimeout(androidGuard.current);
    androidGuard.current = null;
    const text = mergeRecognized(a.finals, a.current);
    if (text) onText(text);
    else if (!a.failed) onError(NOTHING_HEARD);
    setPartial("");
    setListener(null);
    setStage("idle");
  };
  useSpeechRecognitionEvent("end", closeAndroid);

  const finish = () => {
    session.current += 1;
    setPartial("");
    setListener(null);
    setStage("idle");
  };

  const toggle = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      if (stage === "idle") {
        const who = await whoListens();
        if (who === "none") {
          onError(
            "La PC no está y el dictado sin la PC está apagado: se prende en Cerebro → Modelos → Si la PC no está.",
          );
          return;
        }
        // El reconocedor del teléfono es el respaldo de Android: en otro sistema no hay.
        if (who === "android" && Platform.OS !== "android") {
          onError("La PC no está: el dictado sin la PC sólo existe en Android.");
          return;
        }
        if (who === "android") {
          const permission =
            await ExpoSpeechRecognitionModule.requestPermissionsAsync();
          if (!permission.granted) {
            onError("Daimon no tiene permiso para usar el micrófono.");
            return;
          }
          android.current = {
            on: true,
            finals: [],
            current: "",
            failed: false,
          };
          ExpoSpeechRecognitionModule.start({
            lang: "es-AR",
            interimResults: true,
            continuous: true,
          });
          setListener("android");
          setStage("recording");
          return;
        }
        const permission = await AudioModule.requestRecordingPermissionsAsync();
        if (!permission.granted) {
          onError("Daimon no tiene permiso para usar el micrófono.");
          return;
        }
        await setAudioModeAsync({
          allowsRecording: true,
          playsInSilentMode: true,
        });
        await recorder.prepareToRecordAsync();
        recorder.record();
        session.current += 1;
        // Sólo Android graba en un formato que se puede leer mientras sigue grabando.
        setListener(
          who === "pc-live" && Platform.OS !== "android" ? "pc" : who,
        );
        setStage("recording");
        return;
      }
      if (stage === "recording" && listener === "android") {
        // El texto llega con el evento «end».
        setStage("transcribing");
        ExpoSpeechRecognitionModule.stop();
        // Si el reconocedor se cae sin avisar, el micrófono no queda trabado en «pasando a texto».
        androidGuard.current = setTimeout(closeAndroid, ANDROID_END_TIMEOUT_MS);
        return;
      }
      if (stage === "recording") {
        await recorder.stop();
        const uri = recorder.uri;
        if (!uri) {
          finish();
          onError("No se grabó nada.");
          return;
        }
        setStage("transcribing");
        try {
          const text = await transcribeRecording(uri);
          if (text) {
            // El final también aparece de corrido: se deja ver antes de pasar a la caja.
            setPartial(text);
            await new Promise((resolve) => setTimeout(resolve, REVEAL_END_MS + 50));
            onText(text);
          } else
            onError(
              NOTHING_HEARD,
            );
        } catch (error) {
          onError(error instanceof Error ? error.message : String(error));
        } finally {
          finish();
        }
      }
    } catch (error) {
      finish();
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      busy.current = false;
    }
  }, [listener, onError, onText, recorder, stage]);

  toggleRef.current = toggle;

  // Al salir de la pantalla con el reconocedor de Android abierto: se corta, si no el micrófono seguía
  // escuchando. (La grabadora de la PC se suelta sola con su hook.)
  useEffect(
    () => () => {
      if (androidGuard.current) clearTimeout(androidGuard.current);
      if (!android.current.on) return;
      android.current.on = false;
      ExpoSpeechRecognitionModule.abort();
    },
    [],
  );

  return { stage, toggle, partial };
}
