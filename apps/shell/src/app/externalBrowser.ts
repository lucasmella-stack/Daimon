import { invoke } from '@tauri-apps/api/core';

import { embeddedBrowser } from './embeddedBrowser';
import { isTauriRuntime } from './tauriRuntime';

export function isGithubVerificationUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:'
      && url.hostname === 'github.com'
      && (url.pathname === '/login/device' || url.pathname === '/login/device/');
  } catch {
    return false;
  }
}

/** Open GitHub in the operating system browser instead of inside the app WebView. */
export async function openGithubVerification(value: string): Promise<void> {
  if (!isGithubVerificationUrl(value)) throw new Error('La dirección de GitHub no es válida.');
  if (isTauriRuntime()) {
    await invoke('open_external_url', { url: value });
    return;
  }
  const opened = window.open(value, '_blank', 'noopener,noreferrer');
  if (!opened) throw new Error('El navegador bloqueó la ventana de GitHub.');
}

/** Un enlace de una respuesta, en el navegador de la persona y nunca dentro del webview de Daimon. */
export function openWebLink(url: string): void {
  if (!isTauriRuntime()) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }
  embeddedBrowser.openExternal(url).catch((error: unknown) => console.warn('No se pudo abrir el enlace', error));
}
