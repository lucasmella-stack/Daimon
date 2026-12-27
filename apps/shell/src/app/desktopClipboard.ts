import { invoke } from '@tauri-apps/api/core';

import { isTauriRuntime } from './embeddedBrowser';

/**
 * La imagen del portapapeles, leída del lado nativo. WebKitGTK deja vacío el evento `paste`
 * cuando lo copiado es una imagen (probado el 28/10); la app de escritorio la pide con
 * `read_clipboard_image` sólo cuando se pegó y no llegó nada. En el navegador, `null`.
 */
export async function readDesktopClipboardImage(): Promise<File | null> {
  if (!isTauriRuntime()) return null;
  const base64 = await invoke<string | null>('read_clipboard_image');
  if (!base64) return null;
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  return new File([bytes], 'pegada.png', { type: 'image/png' });
}
