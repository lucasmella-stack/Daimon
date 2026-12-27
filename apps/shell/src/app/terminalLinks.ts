import { invoke } from "@tauri-apps/api/core";

import { confirmAction, notify } from "./notify";
import { isTauriRuntime } from "./tauriRuntime";
import { messageOf } from "./errorText";

/** Igual que el tope del lado nativo (`is_openable_terminal_link`). */
const MAX_LINK_CHARS = 2048;

/**
 * El sitio al que va un enlace de la Terminal, o `null` si no se abre: sólo `https` a un dominio,
 * sin usuario ni clave adelante (`https://banco.com@malo.co` se lee como el banco y va a otro
 * lado). La salida de una terminal la escribe cualquiera; el lado nativo valida lo mismo.
 */
export function terminalLinkHost(uri: string): string | null {
  // Los mismos caracteres de control que rechaza el lado nativo (`char::is_control`): C0, DEL y C1.
  if (uri.length > MAX_LINK_CHARS || /[\u0000-\u001f\u007f-\u009f]/.test(uri)) return null;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const host = url.hostname;
  // Un dominio de afuera: ni una IP ni esta máquina (los servicios de Daimon viven ahí).
  // `localhost.` y `algo.localhost` resuelven acá igual que `localhost`.
  const name = host.replace(/\.+$/, "").toLowerCase();
  if (!name.includes(".") || /^[\d.]+$/.test(name) || host.startsWith("[")) return null;
  if (name === "localhost" || name.endsWith(".localhost")) return null;
  return host;
}

/**
 * Abre en el navegador del sistema un enlace tocado en la Terminal (el inicio de
 * sesión de Claude Code se abría adentro de la ventana de Daimon, con el cartel en inglés de
 * xterm). Antes pregunta mostrando el sitio: el texto de un enlace puede decir una cosa y llevar
 * a otra.
 */
export async function openTerminalLink(uri: string): Promise<void> {
  const host = terminalLinkHost(uri);
  if (!host) {
    notify("Ese enlace no se abre desde la Terminal: sólo direcciones https de un sitio.", "error");
    return;
  }
  const open = await confirmAction({ title: `¿Abrir ${host} en el navegador?`, detail: uri, confirmLabel: "Abrir" });
  if (!open) return;
  try {
    if (isTauriRuntime()) {
      await invoke("open_terminal_link", { url: uri });
    } else if (!window.open(uri, "_blank", "noopener,noreferrer")) {
      throw new Error("el navegador bloqueó la ventana");
    }
  } catch (error) {
    notify(`No se pudo abrir ${host}: ${messageOf(error)}`, "error");
  }
}
