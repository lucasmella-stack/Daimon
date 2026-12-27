import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { CompanionReply } from "../app/companion";
import type { Point } from "../app/estela.js";
import { logger } from "../app/logger";
import { stopScreenStream } from "../app/screenCapture.js";
import { screenCaptureErrorMessage } from "../components/screenoverlay/captureError";
import {
  dispatchScreenAction,
  grantMicrophoneAccess,
  resizeScreen,
  screenView,
  type ScreenView,
} from "../components/screenoverlay/screenWindow";
import { useEstela, type EstelaMode } from "./useEstela";
import type { ScreenChatDraft } from "./useScreenChatDraft";

/**
 * Lo que pregunta Daimon apenas le señalaron algo para escribirle ("si
 * estás escribiendo, que te pregunte qué pasa con eso").
 */
export const ASK_PROMPT = "¿Qué pasa con esto?";
/** Cuánto queda a la vista un aviso de que no pudo mirar la pantalla. */
export const ERROR_VISIBLE_S = 10;

export interface ScreenOverlayWindow {
  /** La ventana que hay ahora, según lo que hay a la vista. */
  view: ScreenView;
  chatOpen: boolean;
  voiceActive: boolean;
  /** Cómo está mirando la estela, o `null` si está apagada. */
  estela: EstelaMode | null;
  /** La capa de la estela está a la vista: Daimon brilla y dice que mira. */
  looking: boolean;
  /** Dónde está el mouse mientras la estela mira (escritorio), para que los ojos lo sigan. */
  pointer: Point | null;
  /** Alt+Z: la estela de hablar se prende al apretar y lo dibujado sale al soltar. */
  talk: { start: () => void; beforeSaid: () => Promise<void>; onError: (message: string) => void };
  /** Por qué no pudo mirar la pantalla; se borra solo. */
  error: string | null;
  /** Tocar a Daimon: en modo voz empieza o corta la escucha; en escrito abre o cierra la caja. */
  tap: () => Promise<void>;
  /** El botón señalar: prende la estela para escribir; con la estela prendida, la apaga. */
  point: () => Promise<void>;
  /** Guarda a Daimon: corta la pantalla y la voz. */
  close: () => Promise<void>;
  /** Abre la caja de escribir y pide el teclado: para contestar un aviso ahí mismo (18/12). */
  write: () => Promise<void>;
  submitChat: () => Promise<void>;
}

/**
 * Lo que hace la pantallita cuando Daimon acompaña. Ya no tiene tablero: se lo
 * toca (y hace lo del modo elegido al sacarlo), se le señala algo, o se lo cierra.
 */
export function useScreenOverlayWindow(
  chat: ScreenChatDraft,
  reply: CompanionReply,
  /** Daimon está contando lo que hace en la pantalla (`useScreenActionRun`): su globo usa la ventana ancha. */
  narrating = false,
): ScreenOverlayWindow {
  const { markRead, reset, say, send } = chat;

  const [voiceActive, setVoiceActive] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const noticeTimer = useRef<number | null>(null);
  const [reassert, setReassert] = useState(0);

  // El tamaño de la ventana tiene un solo dueño: lo que hay a la vista. Si la caja y el
  // aviso lo pidieran cada uno, al cerrarse cada uno la mandaría a compacta sin mirar al
  // otro (el aviso quedaba recortado, o la caja abierta en 172 px).
  const view = screenView({ chat: chatOpen, notice: error !== null || narrating });
  useEffect(() => {
    void resizeScreen(view);
  }, [view, reassert]);

  /**
   * No pudo mirar la pantalla: lo dice. El aviso no entra en la ventana chiquita, así que
   * usa la ancha, y se va solo. Un aviso nuevo arranca su propio reloj: el del anterior se
   * frena, o le borraría el aviso antes de tiempo.
   */
  const fail = useCallback((cause: unknown) => {
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    setError(screenCaptureErrorMessage(cause));
    noticeTimer.current = window.setTimeout(() => {
      noticeTimer.current = null;
      setError(null);
    }, ERROR_VISIBLE_S * 1000);
  }, []);

  /** La caja se despliega AL LADO de la pantallita. */
  const openChat = useCallback(async () => {
    setChatOpen(true);
    markRead();
  }, [markRead]);

  /** La caja abierta y con el teclado: la pantallita no lo tiene si no lo pide. */
  const write = useCallback(async () => {
    await openChat();
    await import("@tauri-apps/api/core")
      .then(({ invoke }) => invoke("screen_want_keyboard"))
      .catch((cause: unknown) => {
        // Sin teclado igual se puede tocar la caja para escribir.
        logger.warn("La caja de la pantallita no pudo pedir el teclado:", cause);
      });
  }, [openChat]);

  /**
   * Le señalaron algo para escribirle: abre la caja, pregunta qué pasa con eso y pide el
   * teclado, como Alt+X (spec 2026-10-18, §2.2).
   */
  const ask = useCallback(() => {
    say(ASK_PROMPT);
    void write();
  }, [say, write]);

  const estela = useEstela({ onAsk: ask, onError: fail });
  const { cancel: cancelEstela, start: startEstela, finish: finishEstela } = estela;

  /**
   * Lo que estaba en marcha deja de valer: la estela y lo que hubiera a la vista. La ventana
   * se esconde pero esta página sigue viva: sin esto, al volver a sacar a Daimon aparecía con
   * la caja o el rótulo de antes.
   */
  const drop = useCallback(() => {
    cancelEstela();
    setError(null);
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = null;
    setChatOpen(false);
    setVoiceActive(false);
    reset();
    stopScreenStream();
  }, [cancelEstela, reset]);

  // Lo guardaron desde la app (el ítem del costado, Escape): el Rust esconde la ventana
  // sin pasar por la cruz, y avisa por acá.
  useEffect(() => {
    window.addEventListener("daimon-screen-reset", drop);
    return () => window.removeEventListener("daimon-screen-reset", drop);
  }, [drop]);

  // La app volvió al frente: se recogen la caja y la estela para no taparla. La voz no se
  // corta. El Rust achicó la ventana por su cuenta, así que se le vuelve a pedir la que
  // corresponde: un aviso que seguía a la vista necesita la ancha.
  useEffect(() => {
    const collapse = () => {
      setChatOpen(false);
      cancelEstela();
      setReassert((count) => count + 1);
    };
    window.addEventListener("daimon-screen-collapse", collapse);
    return () => window.removeEventListener("daimon-screen-collapse", collapse);
  }, [cancelEstela]);

  useEffect(
    () => () => {
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
      void resizeScreen("compact");
    },
    [],
  );

  // El atajo global de escribirle (lo manda el Rust): abre la caja, se haya elegido voz o
  // escrito. No es un interruptor: apretarlo con la caja abierta la deja abierta.
  useEffect(() => {
    const write = () => void openChat();
    window.addEventListener("daimon-screen-write", write);
    return () => window.removeEventListener("daimon-screen-write", write);
  }, [openChat]);

  // El Rust muestra la ventana siempre en compacta. Si esta página ya tenía algo abierto
  // (la caja que pidió el atajo con Daimon guardado), al aparecer vuelve a pedir su tamaño.
  useEffect(() => {
    const shown = () => setReassert((count) => count + 1);
    window.addEventListener("daimon-screen-shown", shown);
    return () => window.removeEventListener("daimon-screen-shown", shown);
  }, []);

  const closeChat = useCallback(async () => {
    setChatOpen(false);
    reset();
  }, [reset]);

  /** Enviar deja la caja abierta: el globo piensa y escribe la respuesta ahí mismo. */
  const submitChat = useCallback(async () => {
    await send();
  }, [send]);

  /** Habla con Daimon DESDE la pantallita: la app no se abre y la pantallita no se esconde. */
  const startVoice = useCallback(async () => {
    // Sin micrófono no hay voz: mejor quieta que "escuchando" sin oír nada.
    if (!(await grantMicrophoneAccess())) return;
    setVoiceActive(true);
    try {
      await dispatchScreenAction("voice");
    } catch (cause) {
      // Sin ventana principal no hay quién escuche.
      logger.warn("La pantallita no pudo pedir la voz:", cause);
      setVoiceActive(false);
    }
  }, []);

  const stopVoice = useCallback(async () => {
    try {
      await dispatchScreenAction("voice-stop");
    } catch (cause) {
      // ídem: no había a quién avisarle.
      logger.warn("La pantallita no pudo cortar la voz:", cause);
    }
    setVoiceActive(false);
  }, []);

  const tap = useCallback(async () => {
    if (reply === "voice") {
      await (voiceActive ? stopVoice() : startVoice());
      return;
    }
    await (chatOpen ? closeChat() : openChat());
  }, [chatOpen, closeChat, openChat, reply, startVoice, stopVoice, voiceActive]);

  const looking = estela.mode;
  const point = useCallback(async () => {
    if (looking !== null) {
      cancelEstela();
      return;
    }
    await startEstela("texto");
  }, [cancelEstela, looking, startEstela]);

  // Alt+C (lo avisa el Rust, con Daimon afuera o apenas aparece): lo mismo que el botón.
  useEffect(() => {
    const select = () => {
      if (looking === null) void startEstela("texto");
    };
    window.addEventListener("daimon-screen-select", select);
    return () => window.removeEventListener("daimon-screen-select", select);
  }, [looking, startEstela]);

  const talk = useMemo(
    () => ({
      start: () => void startEstela("voz"),
      beforeSaid: async () => {
        await finishEstela();
        // Por escrito la respuesta llega a la caja: se abre para verla.
        if (reply === "text") await openChat();
      },
      // El micrófono de Alt+Z no anduvo: se dice en el globo, como cuando no puede mirar.
      onError: (message: string) => fail(message),
    }),
    [fail, finishEstela, openChat, reply, startEstela],
  );

  // Cerrar escuchando no pasa por «voice-stop», que manda lo dicho: «close» lo corta y lo tira.
  const close = useCallback(async () => {
    drop();
    setVoiceActive(false);
    await dispatchScreenAction("close");
  }, [drop]);

  return {
    view,
    chatOpen,
    voiceActive,
    estela: estela.mode,
    looking: estela.looking,
    pointer: estela.pointer,
    talk,
    error,
    tap,
    point,
    close,
    write,
    submitChat,
  };
}
