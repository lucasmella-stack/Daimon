import { invoke } from "@tauri-apps/api/core";

import { APROBACION_DE_ESCRITORIO, CLAVE_NO_CREADA } from "./approvalText";
import { isTauriRuntime } from "./tauriRuntime";

/**
 * La clave de aprobación de la ventana de escritorio: el secreto que el host pide en la cabecera
 * al aprobar un correo. Sólo la ventana principal la puede leer (el comando de Tauri lo chequea).
 *
 * Nunca se guarda: ni en `localStorage`, ni en logs, ni en `hostHeaders`. Cada llamada la lee de
 * nuevo del archivo y se usa en el único pedido que la necesita.
 *
 * `null` fuera de Tauri (el navegador o el teléfono no aprueban desde acá). Si el archivo no
 * está o está mal, la promesa se rechaza con el motivo que se le muestra a la persona.
 */
export async function approvalSecret(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<string>("approval_secret");
  } catch {
    // El motivo técnico no se muestra: la persona mira el log del host.
    throw new Error(CLAVE_NO_CREADA);
  }
}

/**
 * Si esta ventana puede aprobar: `null` si la clave está lista, o el motivo para la persona. No devuelve
 * la clave: el comando sólo comprueba el archivo (la ventana principal, igual que `approval_secret`).
 */
export async function approvalProblem(): Promise<string | null> {
  if (!isTauriRuntime()) return APROBACION_DE_ESCRITORIO;
  try {
    await invoke<void>("approval_available");
    return null;
  } catch {
    // Cualquier fallo de la clave (no está, no se lee, no hay carpeta) dice lo mismo: el detalle va al log.
    return CLAVE_NO_CREADA;
  }
}
