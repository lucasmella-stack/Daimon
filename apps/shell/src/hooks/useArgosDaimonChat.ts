import { useCallback, useEffect, useRef, useState } from "react";

import { logger } from "../app/logger";
import { useLiveDictation } from "./useLiveDictation";
import { useScreenDictation } from "./useScreenDictation";

export const NO_REPLY = "No llegó la respuesta. Probá de nuevo.";

/**
 * La caja de Daimon en el tablero de Argos. Es la de la bola, pero ya está dentro de la app: lo que
 * se escribe va derecho a la Charla de siempre, sin pasar por el mensajero entre ventanas.
 */
export function useArgosDaimonChat({
  streaming,
  onSend,
}: {
  /** Lo que se va escribiendo de la respuesta en curso, si hay una. */
  streaming: string;
  onSend: (text: string) => Promise<string>;
}) {
  const [draft, setDraft] = useState("");
  const [settled, setSettled] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  /** Cada pregunta tiene su número: la que se cortó con otra no pisa a la nueva. */
  const asked = useRef(0);
  useEffect(
    () => () => {
      asked.current += 1;
    },
    [],
  );

  const dictation = useLiveDictation(draft, setDraft);
  const mic = useScreenDictation(dictation.onText, dictation.live, setSettled);

  const send = useCallback(async () => {
    // Enter a mitad del dictado corta el micrófono; mandar ahora perdería el final de la frase.
    if (dictation.isBusy()) {
      if (mic.dictating) await mic.stop();
      return;
    }
    const text = draft.trim();
    if (!text) return;
    const id = ++asked.current;
    setDraft("");
    setSettled(null);
    setWaiting(true);
    const reply = await onSend(text).catch((cause: unknown) => {
      logger.warn("Daimon no pudo contestar en el tablero:", cause);
      return "";
    });
    if (id !== asked.current) return;
    setSettled(reply.trim() || NO_REPLY);
    setWaiting(false);
  }, [dictation, draft, mic, onSend]);

  const dictate = useCallback(async () => {
    if (!mic.dictating) dictation.begin();
    await mic.toggle();
  }, [dictation, mic]);

  const partial = waiting && streaming.trim() ? streaming : null;
  return { draft, setDraft, answer: settled ?? partial, waiting: waiting && !partial, dictating: mic.dictating, send, dictate };
}
