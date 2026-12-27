import { logger } from "./logger";

/** Cómo está el permiso de pantalla donde la captura es nativa (Linux). */
export interface ScreenPermission {
  /** La pantalla se le pide al sistema desde el Rust, y el permiso queda guardado. */
  native: boolean;
  /** El sistema ya dio permiso: señalar no vuelve a preguntar. */
  granted: boolean;
}

const NONE: ScreenPermission = { native: false, granted: false };

export async function getScreenPermission(): Promise<ScreenPermission> {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<ScreenPermission>("screen_permission");
  } catch (cause) {
    // Fuera de Tauri no hay permiso guardado del que hablar.
    logger.warn("No se pudo leer el permiso de pantalla:", cause);
    return NONE;
  }
}

/** Olvida el permiso: la próxima vez que se señale, el sistema vuelve a preguntar. */
export async function forgetScreenPermission(): Promise<boolean> {
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    return await invoke<boolean>("forget_screen_permission");
  } catch (cause) {
    throw cause instanceof Error ? cause : new Error(String(cause));
  }
}
