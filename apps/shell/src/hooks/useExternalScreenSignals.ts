import { useEffect, useRef } from "react";
import { emit } from "@tauri-apps/api/event";

import { setDesktopScreenOverlayActive } from "../app/desktopScreenOverlay";
import type { BubblePresentation } from "../app/bubblePresentation";
import { parsePointedFrame, parsePointedPointer, screenBubbleAmplitude } from "../app/shell/externalScreen";
import type { LiveFrameStore } from "../app/shell/liveScreenFrame";
import type { ChatHookResult } from "./useChat";
import type { ConversationLifecycleApi } from "./useConversationLifecycle";

export interface ExternalScreenSignalsInput {
  /** Si la pantallita del sistema debe seguir disponible fuera de Daimon. */
  active: boolean;
  chat: ChatHookResult;
  conversation: ConversationLifecycleApi;
  presentation: BubblePresentation;
  liveFrames: LiveFrameStore;
  /** Una orden de hacer algo en la pantalla: true si la tomó Daimon y no va al chat. */
  act?: (text: string) => Promise<boolean>;
}

/**
 * El ida y vuelta con la pantallita externa: qué le entra al chat de la app y
 * qué señales (respuesta, dictado, carita) salen hacia la ventana Tauri.
 */
export function useExternalScreenSignals({
  active,
  chat,
  conversation,
  presentation,
  liveFrames,
  act,
}: ExternalScreenSignalsInput): void {
  useEffect(() => {
    void setDesktopScreenOverlayActive(active);
    // Sin pantallita, lo señalado no viaja con el próximo mensaje.
    if (!active) liveFrames.reset();
  }, [active, liveFrames]);

  // Chat escrito DESDE la pantallita: lo corre el chat NORMAL de la app (mismo Daimon, mismo
  // historial, mismas herramientas) y le devolvemos la respuesta a la pantallita cuando el turno
  // termina. Reimplementar el chat dentro del overlay daría dos Daimons con memorias
  // separadas — justo lo que no queremos.
  const screenTurnRef = useRef(false);
  useEffect(() => {
    const handleScreenChat = (event: Event) => {
      const text = (event as CustomEvent<string>).detail;
      if (!text) return;
      void (async () => {
        // Una orden de hacer algo en la pantalla, con las manos prendidas, la hace Daimon y no
        // va al chat (fases 4–5 del acompañante, `useScreenAction`).
        if (await act?.(text)) return;
        screenTurnRef.current = true;
        await conversation.handleSendMessage(text);
      })();
    };
    window.addEventListener("daimon-screen-chat", handleScreenChat);
    return () => window.removeEventListener("daimon-screen-chat", handleScreenChat);
  }, [conversation, act]);

  // Lo que la persona señaló EN la pantallita: se guarda y acompaña su próximo mensaje (ver
  // `runTurn`). No abre un turno.
  useEffect(() => {
    const handlePointed = (event: Event) => {
      const payload = (event as CustomEvent<string>).detail ?? "";
      const image = parsePointedFrame(payload);
      if (!image) return;
      // Con Daimon guardado no se recibe nada: una captura que terminó tarde no se queda
      // esperando el próximo mensaje del chat.
      if (!active) return;
      liveFrames.point(image, undefined, parsePointedPointer(payload) ?? undefined);
    };
    window.addEventListener("daimon-screen-frame", handlePointed);
    return () => window.removeEventListener("daimon-screen-frame", handlePointed);
  }, [active, liveFrames]);

  // Mientras la nube escribe, cada pedazo nuevo viaja al momento (18/12): la pantallita lo
  // escribía recién cuando el turno terminaba entero.
  const sentPartial = useRef("");
  const streaming = chat.isThinking ? (chat.streamingReply ?? "") : "";
  useEffect(() => {
    if (!screenTurnRef.current || !streaming.trim() || streaming === sentPartial.current) return;
    sentPartial.current = streaming;
    void emit("daimon-screen-answer", { text: streaming }).catch(() => {
      // Sin ventana externa no hay a quién mandarle el pedazo.
    });
  }, [streaming]);

  const lastChatMessage = chat.history[chat.history.length - 1];
  useEffect(() => {
    if (!screenTurnRef.current || chat.isThinking) return;
    if (lastChatMessage?.role !== "assistant" || !lastChatMessage.content) return;
    screenTurnRef.current = false;
    sentPartial.current = "";
    void emit("daimon-screen-answer", { text: lastChatMessage.content }).catch(() => {
      // Sin ventana externa no hay a quién devolverle la respuesta.
    });
  }, [chat.isThinking, lastChatMessage]);

  // La pantallita externa tiene su PROPIO <Bubble> y no conoce el estado de la voz: sin esto se
  // queda clavada en "listening" y la animación de hablar (talking) nunca corre — la carita no
  // se mueve cuando Daimon habla. Le transmitimos el estado real.
  const screenAmplitude = screenBubbleAmplitude(presentation.activeAmplitude);
  useEffect(() => {
    void emit("daimon-screen-bubble", {
      state: presentation.bubbleState,
      amplitude: screenAmplitude,
    }).catch(() => {
      // Fuera de Tauri (PWA/navegador) no hay ventana externa a la que avisarle.
    });
  }, [presentation.bubbleState, screenAmplitude]);
}
