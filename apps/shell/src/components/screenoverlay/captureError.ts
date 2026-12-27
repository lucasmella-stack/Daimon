/**
 * El sistema no entregó la pantalla. El navegador lo informa igual si la persona
 * canceló el diálogo que si nunca lo vio: en GNOME sobre Wayland ese diálogo no
 * se engancha a la ventana de Daimon (que corre en X11) y puede abrirse fuera de
 * la vista. Por eso no se calla: dice dónde buscarlo.
 */
export const SCREEN_NOT_GRANTED =
  "El sistema no me dio la pantalla. Si no viste el diálogo «Compartición de pantalla», buscalo con Alt+Tab y aceptalo.";

/** Qué contar cuando no se pudo mirar la pantalla. */
export function screenCaptureErrorMessage(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "AbortError") return SCREEN_NOT_GRANTED;
  if (error instanceof Error) return error.message;
  // Los comandos del Rust rechazan con el motivo como texto.
  if (typeof error === "string" && error.trim()) return error;
  return "No se pudo capturar la pantalla.";
}
