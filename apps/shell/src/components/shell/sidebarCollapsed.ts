import { useCallback, useSyncExternalStore } from 'react';

/** Si la barra lateral está plegada, recordado por máquina. Una sola fuente: la leen la App (barra de la
 *  ventana), el costado y la barra de arriba del editor, que en el navegador muestra el botón para
 *  volver a abrirla cuando en Código se esconde entera. */
export const SIDEBAR_COLLAPSED_KEY = 'daimon.sidebar.collapsed';
const EVENT = 'daimon:sidebar-collapsed';

function read(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
  } catch {
    // Sin storage (privado, bloqueado) la barra arranca abierta.
    return false;
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

export function setSidebarCollapsed(next: boolean): void {
  try {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
  } catch (err) {
    console.warn('daimon: no se pudo guardar si la barra está plegada', err);
  }
  window.dispatchEvent(new Event(EVENT));
}

export function useSidebarCollapsed(): [boolean, () => void] {
  const collapsed = useSyncExternalStore(subscribe, read, () => false);
  const toggle = useCallback(() => setSidebarCollapsed(!read()), []);
  return [collapsed, toggle];
}
