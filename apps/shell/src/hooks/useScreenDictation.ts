import { useCallback, useEffect, useRef, useState } from "react";

import { logger } from "../app/logger";
import { loadSttRoute, sttBaseUrl, sttHeaders, sttIsCloud } from "../voice/sttRoute";
import { WhisperSTT } from "../voice/WhisperSTT";
import type { DictationLive } from "./useVoiceTypes";

/**
 * El micrófono de la caja de la pantallita, grabado en la PROPIA pantallita.
 *
 * Antes se le pedía a la ventana principal, que con Daimon afuera está oculta, y WebKitGTK deja
 * colgado el `getUserMedia` de una ventana oculta: el botón latía unos segundos y se apagaba sin
 * escribir nada, salvo si el micrófono ya estaba abierto. La pantallita es la que está a la vista, así que el permiso y la captura van acá.
 *
 * `onProblem` dice por qué no se escribe nada: sin eso el botón latía y la persona le hablaba a nadie.
 */
export function useScreenDictation(onText: (text: string) => void, live: DictationLive, onProblem: (message: string) => void) {
  const [dictating, setDictating] = useState(false);
  const sttRef = useRef<WhisperSTT | null>(null);
  /** El arranque en curso: cortar o cerrar mientras se prepara lo anula, o el micrófono se abría solo después. */
  const starting = useRef<symbol | null>(null);
  const handlers = useRef({ onText, live, onProblem });
  handlers.current = { onText, live, onProblem };

  const stop = useCallback(async () => {
    const stt = sttRef.current;
    const wasStarting = starting.current !== null;
    sttRef.current = null;
    starting.current = null;
    setDictating(false);
    if (!stt) {
      if (wasStarting) handlers.current.live.onSettled();
      return;
    }
    // Lo que se estaba transcribiendo al cortar sigue llegando hasta que esto se cumple.
    await stt.stop();
    handlers.current.live.onSettled();
  }, []);

  const toggle = useCallback(async () => {
    if (sttRef.current || starting.current) {
      await stop();
      return;
    }
    setDictating(true);
    const attempt = Symbol();
    starting.current = attempt;
    try {
      await loadSttRoute();
    } catch (cause) {
      logger.warn("La pantallita no pudo leer la ruta de transcripción; usa la local:", cause);
    }
    if (starting.current !== attempt) return;
    starting.current = null;
    const stt = new WhisperSTT(
      {
        dictation: true,
        onTranscript: (text) => {
          if (text.trim()) handlers.current.onText(text.trim());
        },
        // En la nube cada pedido se paga: ahí la frase entra entera al terminar.
        onPartial: sttIsCloud() ? undefined : (text) => handlers.current.live.onPartial(text),
        onError: (error) => {
          logger.warn("Dictado de la pantallita:", error);
          handlers.current.onProblem(error);
        },
      },
      sttBaseUrl(),
      sttHeaders(),
    );
    sttRef.current = stt;
    if (!(await stt.start())) {
      // Sin micrófono no hay dictado: se puede escribir igual.
      if (sttRef.current === stt) sttRef.current = null;
      setDictating(false);
      handlers.current.live.onSettled();
    }
  }, [stop]);

  // Cerrar la pantallita con el micrófono prendido no lo deja grabando.
  useEffect(
    () => () => {
      starting.current = null;
      void sttRef.current?.stop();
      sttRef.current = null;
    },
    [],
  );

  return { dictating, toggle, stop };
}
