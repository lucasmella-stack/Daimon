import { useEffect } from "react";

import type { VoiceOrchestrationApi } from "./useVoiceOrchestration";

export interface ExternalScreenActionsInput {
  surface: VoiceOrchestrationApi;
}

/**
 * Lo que la pantallita externa PIDE: invocar a Daimon y las acciones del
 * anillo. Vuelven al mismo flujo que usa el anillo dentro de Daimon, así el
 * overlay no es un ícono estático ni mantiene una segunda lógica de compartir
 * pantalla.
 */
export function useExternalScreenActions({ surface }: ExternalScreenActionsInput): void {
  // `handleDaimonCall` es estable (`useCallback` dentro de la orquestación); se
  // saca del objeto para que el efecto de abajo dependa de la función y no de
  // `surface` entero, que se recrea en cada render.
  const { handleDaimonCall } = surface;

  // El escritorio (Tauri, `actions.rs::SUMMON_JS`) llama a Daimon con este evento.
  useEffect(() => {
    const summonFromScreen = () => handleDaimonCall();
    window.addEventListener("daimon-screen-summon", summonFromScreen);
    return () => window.removeEventListener("daimon-screen-summon", summonFromScreen);
  }, [handleDaimonCall]);

  useEffect(() => {
    const handleExternalScreenAction = (event: Event) => {
      const action = (event as CustomEvent<string>).detail;
      // Las que deja pasar el Rust (`ScreenAction` en actions.rs). Las del tablero de seis
      // teclas (chat, capture, realtime, theme) se fueron con él.
      switch (action) {
        // Tocar la pantallita para hablarle es Alt+Z en dos toques: graba la pantallita,
        // porque esta ventana está oculta y WebKitGTK no le da el micrófono (`usePushToTalk`).
        case "voice":
          window.dispatchEvent(new CustomEvent("daimon-shortcut", { detail: "talk-start" }));
          break;
        case "voice-stop":
          window.dispatchEvent(new CustomEvent("daimon-shortcut", { detail: "talk-end" }));
          if (surface.voiceMode) surface.stopVoice();
          break;
        case "close":
          // Si estaba escuchando, lo grabado se tira: la ✕ no manda.
          window.dispatchEvent(new CustomEvent("daimon-shortcut", { detail: "talk-cancel" }));
          surface.handleCloseDaimonSurface();
          break;
        default:
          break;
      }
    };
    window.addEventListener("daimon-external-screen-action", handleExternalScreenAction);
    return () => window.removeEventListener("daimon-external-screen-action", handleExternalScreenAction);
  }, [surface]);
}
