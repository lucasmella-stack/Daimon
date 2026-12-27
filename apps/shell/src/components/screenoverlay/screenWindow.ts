import { invoke } from "@tauri-apps/api/core";

import { logger } from "../../app/logger";

/**
 * Los comandos de la ventana externa (la pantallita). Los que pueden fallar sin romper nada
 * (estirarla, pedir el micrófono) no tiran el error: en un navegador normal no existe la
 * ventana de Tauri y la pantallita tiene que seguir andando. Pero lo dejan en el registro.
 * `dispatchScreenAction` sí lo tira: quien la llama decide.
 */

/**
 * La ventana que hace falta para lo que hay a la vista: la compacta o la ancha (la caja de
 * escribir o un aviso, al costado de Daimon). Señalar ya no la agranda: la estela la dibuja
 * otra capa (spec 2026-10-18).
 */
export type ScreenView = "compact" | "wide";

/** La caja y el aviso comparten la ancha. */
export function screenView(showing: { chat: boolean; notice: boolean }): ScreenView {
  return showing.chat || showing.notice ? "wide" : "compact";
}

/** Le pide al Rust el tamaño de ventana de esa vista. Lo estira sin mover a Daimon. */
export async function resizeScreen(view: ScreenView): Promise<void> {
  try {
    await invoke("set_screen_chat_open", { open: view === "wide" });
  } catch (cause) {
    // Fuera de Tauri no hay ventana externa que estirar; adentro, que no se estire se registra.
    logger.warn("La pantallita no pudo cambiar de tamaño:", cause);
  }
}

/** Lo que la pantallita le pide a la app: hablar, callarse, dictar o guardarla. */
export type ScreenWindowAction = "voice" | "voice-stop" | "close";

export async function dispatchScreenAction(action: ScreenWindowAction): Promise<void> {
  await invoke("dispatch_screen_action", { action });
}

/** `false` = no había ventana principal a quién preguntarle. */
export async function sendScreenChat(text: string): Promise<boolean> {
  try {
    await invoke("send_screen_chat", { text });
    return true;
  } catch (cause) {
    logger.warn("La pantallita no pudo mandar el mensaje:", cause);
    return false;
  }
}

/**
 * El permiso de micrófono SOLO se puede conceder desde una ventana VISIBLE y con
 * un gesto del usuario. Quien escucha es la ventana principal, que está OCULTA a
 * propósito: WebView2 no puede mostrarle el prompt ahí, así que la voz moría
 * muda. Lo pedimos desde la pantallita — es visible y tu tap ES el gesto — y
 * soltamos el stream enseguida: el permiso queda concedido para el origen, y la
 * ventana oculta (mismo origen) ya puede capturar sin volver a preguntar.
 */
export async function grantMicrophoneAccess(): Promise<boolean> {
  try {
    const granted = await navigator.mediaDevices.getUserMedia({ audio: true });
    granted.getTracks().forEach((track) => track.stop());
    return true;
  } catch (cause) {
    logger.warn("La pantallita no consiguió el micrófono:", cause);
    return false;
  }
}
