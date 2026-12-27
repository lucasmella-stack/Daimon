import { invoke } from "@tauri-apps/api/core";

import { isTauriRuntime } from "./tauriRuntime";

/** ¿Hay pantallita? Sólo la app de escritorio tiene la ventana flotante. */
export function hasDesktopScreenWindow(): boolean {
  return isTauriRuntime();
}

/** Lo último que el escritorio supo: el Rust deja mirar la pantalla sólo con Daimon afuera. */
let desktopOut = false;
let waitingOut: Array<() => void> = [];

/** Cuánto se espera a que el escritorio se entere antes de seguir igual. */
export const OUT_WAIT_MS = 1500;

/**
 * Keep the desktop's external screen tied to a real active surface. Es la única que le dice al
 * escritorio si Daimon está afuera (la llama `useExternalScreenSignals`).
 */
export async function setDesktopScreenOverlayActive(active: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("set_screen_overlay_enabled", { enabled: active });
    desktopOut = active;
  } catch {
    // The browser/PWA has no native screen. This bridge must never affect chat.
  }
  if (active) releaseWaitingOut();
}

/**
 * Se cumple cuando el escritorio ya sabe que Daimon está afuera. Sacarlo es un cambio de estado
 * de React y el aviso sale en un efecto, después: quien arranca algo en la pantallita apenas lo
 * saca (Alt+Z) espera esto, o el Rust se lo rechaza por "guardado". Si el aviso no llega, no deja
 * a nadie colgado.
 */
export function whenDesktopScreenOut(): Promise<void> {
  if (!isTauriRuntime() || desktopOut) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      window.clearTimeout(timer);
      waitingOut = waitingOut.filter((waiter) => waiter !== done);
      resolve();
    };
    const timer = window.setTimeout(done, OUT_WAIT_MS);
    waitingOut.push(done);
  });
}

function releaseWaitingOut(): void {
  for (const waiter of [...waitingOut]) waiter();
}
