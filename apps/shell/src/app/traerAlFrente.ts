import { isTauriRuntime } from "./tauriRuntime";

/**
 * Trae la ventana de la app al frente (16/12): un aviso elegido en la pantallita que sigue en el
 * chat («Revisar», «Responder») no se veía con la app atrás o minimizada. Fuera de Tauri no hace nada.
 */
export async function traerAppAlFrente(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const ventana = getCurrentWindow();
    await ventana.unminimize();
    await ventana.show();
    await ventana.setFocus();
  } catch (cause) {
    console.warn("[daimon] no pude traer la app al frente:", cause);
  }
}
