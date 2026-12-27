import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import { PORTS, LOCAL_HOST_BASE_URL } from '../voice/endpoints';
import { getDaimonApiKey } from './remote';
import { parsePickAnswer, type PickAnswer } from './pickedElements';

/** Rectangle of the pane in logical (CSS) pixels, relative to the window. */
export interface PaneBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export { isTauriRuntime } from './tauriRuntime';

/** Same rule as the Rust side: no scheme means https; whitespace is not a URL. Vive en el core: el
 *  Navegador del teléfono usa la misma. */
export { normalizeUrl } from '@daimon/core';

/** CSS pixels are Tauri's logical pixels, so the DOM rect maps 1:1 to webview bounds. */
export function boundsFromRect(rect: { left: number; top: number; width: number; height: number }): PaneBounds {
  return {
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    width: Math.max(1, Math.round(rect.width)),
    height: Math.max(1, Math.round(rect.height)),
  };
}

export function samePaneBounds(a: PaneBounds | null, b: PaneBounds): boolean {
  return Boolean(a && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
}

function hostPort(): number {
  return Number(new URL(LOCAL_HOST_BASE_URL, window.location.href).port) || PORTS.host;
}

/** Thin wrapper over the desktop commands; every call surfaces its error to the caller. */
export const embeddedBrowser = {
  /** `keepCookies` en falso: lo que guarden las páginas se pierde al cerrar. */
  open: (url: string, bounds: PaneBounds, keepCookies: boolean) => invoke<string>('browser_open', { url, ...bounds, keepCookies }),
  setBounds: (bounds: PaneBounds) => invoke<void>('browser_set_bounds', { ...bounds }),
  close: () => invoke<void>('browser_close'),
  setVisible: (visible: boolean) => invoke<void>('browser_set_visible', { visible }),
  history: (action: 'back' | 'forward' | 'reload') => invoke<void>('browser_history', { action }),
  /** Modo selección: lo prende y trae lo marcado desde la última vez. `ids`, los que ya se tienen. */
  pick: async (ids: string[]): Promise<PickAnswer> => parsePickAnswer(await invoke<string>('browser_pick', { ids })),
  pickStop: () => invoke<void>('browser_pick_stop'),
  setZoom: (zoom: number) => invoke<void>('browser_set_zoom', { zoom }),
  /** Lo que se ve de la página, en PNG (base64). */
  capture: () => invoke<string>('browser_capture'),
  /** Pregunta dónde guardarla; `null` si se canceló. */
  saveCapture: () => invoke<string | null>('browser_save_capture'),
  pickHtml: () => invoke<string | null>('browser_pick_html'),
  openExternal: (url: string) => invoke<void>('browser_open_external', { url }),
  clearData: () => invoke<void>('browser_clear_data'),
  /** Pasa a la página las sesiones ya importadas. Los valores van del host al lado nativo: acá no llegan. */
  loadCookies: (domains: string[]) =>
    invoke<number | null>('browser_load_cookies', { port: hostPort(), apiKey: getDaimonApiKey() ?? '', domains }),
  onNavigated: (handler: (url: string) => void): Promise<UnlistenFn> =>
    listen<{ url: string }>('browser:navigated', (event) => handler(event.payload.url)),
};
