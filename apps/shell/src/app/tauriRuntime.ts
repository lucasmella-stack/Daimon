/** Si la página corre dentro de la app de escritorio (Tauri) y no en un navegador o en el teléfono. */
export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
}
