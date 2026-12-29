import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";

import { sendScreenChat } from "../components/screenoverlay/screenWindow";
import { useLiveDictation } from "./useLiveDictation";
import { useScreenDictation } from "./useScreenDictation";

export interface ScreenChatDraft {
  draft: string;
  answer: string | null;
  /** Se envió una pregunta y la respuesta todavía no llegó: el globo piensa. */
  waiting: boolean;
  unread: boolean;
  dictating: boolean;
  setDraft: (value: string) => void;
  markRead: () => void;
  /** Cierre del panel: se descarta lo escrito y la respuesta que estaba a la vista. */
  reset: () => void;
  /** Una línea de Daimon que no viene del modelo (avisar que ya vio lo señalado). */
  say: (text: string) => void;
  /** `false` = no se envió (vacío o sin ventana principal): el panel se queda abierto. */
  send: () => Promise<boolean>;
  dictate: () => Promise<void>;
}

/** El texto de la pantallita: lo que escribís, lo que dictás y lo que Daimon contesta. */
export function useScreenChatDraft(): ScreenChatDraft {
  const [draft, setDraft] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [unread, setUnread] = useState(false);

  // La respuesta llega desde la app (que corrió el turno por el chat normal): avisamos con
  // el punto y la abrís en la tarjeta al tocar el botón de chat.
  useEffect(() => {
    const off = listen<{ text: string }>("daimon-screen-answer", (event) => {
      setAnswer(event.payload.text);
      setWaiting(false);
      setUnread(true);
    });
    return () => {
      void off.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);

  // Lo que dictás se escribe en vivo, como en el input de la app: lo que va oyendo, cada frase final,
  // y sigue escuchando hasta que tocás de nuevo. Antes era de una sola frase y sin parciales (Lucas,
  // 19/12: funcionaba mal).
  const dictation = useLiveDictation(draft, setDraft);
  const say = useCallback((text: string) => {
    setWaiting(false);
    setAnswer(text);
  }, []);
  const mic = useScreenDictation(dictation.onText, dictation.live, say);
  const { dictating } = mic;

  const markRead = useCallback(() => setUnread(false), []);

  const reset = useCallback(() => {
    setAnswer(null);
    setWaiting(false);
    setDraft("");
  }, []);

  /** Enter: la pregunta se va al chat NORMAL de Daimon (queda en el historial y puede usar
   * herramientas) y el globo piensa hasta que llega la respuesta, que se escribe ahí. */
  const send = useCallback(async () => {
    // Enter a mitad del dictado corta el micrófono; mandar ahora perdería el final de la frase.
    if (dictation.isBusy()) {
      if (mic.dictating) await mic.stop();
      return false;
    }
    const text = draft.trim();
    if (!text) return false;
    // sin ventana principal no hay a quién preguntarle: dejamos el texto puesto.
    if (!(await sendScreenChat(text))) return false;
    setDraft("");
    setAnswer(null);
    setWaiting(true);
    return true;
  }, [dictation, draft, mic]);

  /** El mismo botón arranca y corta. */
  const dictate = useCallback(async () => {
    if (!mic.dictating) dictation.begin();
    await mic.toggle();
  }, [dictation, mic]);

  return {
    draft,
    answer,
    waiting,
    unread,
    dictating,
    setDraft,
    markRead,
    reset,
    say,
    send,
    dictate,
  };
}
