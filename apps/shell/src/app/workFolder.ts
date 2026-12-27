import { invoke } from '@tauri-apps/api/core';

import { isTauriRuntime } from './embeddedBrowser';
import { fetchJson, hostHeaders } from './http';
import { LOCAL_HOST_BASE_URL } from '../voice/endpoints.js';

export const WORK_FOLDER_KEY = 'daimon.chat.work-folder';

/**
 * Ask the person for a folder of this computer to work on.
 * Desktop: the system's native folder dialog (a real absolute path).
 * Web: there is no path-returning picker, so a typed path (absolute, or
 * relative to the Daimon install such as `repos/mi-app`) is the only option.
 */
export async function pickWorkFolder(prompt: (message: string, current: string) => string | null = (m, c) => window.prompt(m, c)): Promise<string | null> {
  if (isTauriRuntime()) {
    // `startIn`: la última carpeta elegida; el lado Rust la ignora si ya no existe.
    const picked = await invoke<string | null>('pick_folder', { title: 'Carpeta para trabajar', startIn: loadWorkFolder() });
    return picked ? picked.trim() || null : null;
  }
  const typed = prompt('Ruta de la carpeta (absoluta, o relativa a la instalación de Daimon, ej. repos/mi-app):', loadWorkFolder() ?? '');
  const cleaned = typed?.trim() ?? '';
  return cleaned || null;
}

export function loadWorkFolder(): string | null {
  try {
    return localStorage.getItem(WORK_FOLDER_KEY);
  } catch {
    return null;
  }
}

export function saveWorkFolder(path: string | null): void {
  try {
    if (path) localStorage.setItem(WORK_FOLDER_KEY, path);
    else localStorage.removeItem(WORK_FOLDER_KEY);
  } catch {
    // Storage can be unavailable (private mode); the choice just won't persist.
  }
}

/**
 * ¿Es una carpeta personal (Descargas, Documentos, fotos) y no un proyecto? Ahí Daimon busca lo que
 * se le pide y no escribe; el host lo decide (`work_folders.py`) y lo fuerza igual. Sin
 * host que conteste, se trata como proyecto: el host igual no la vuelve repo.
 */
export async function isPersonalWorkFolder(folder: string): Promise<boolean> {
  try {
    const answer = await fetchJson<{ personal?: unknown }>(
      `${LOCAL_HOST_BASE_URL}/v1/agent-kernel/work-folder?workspace=${encodeURIComponent(folder)}`,
      { headers: hostHeaders() },
    );
    return answer.personal === true;
  } catch {
    return false;
  }
}

/**
 * La carpeta de la persona que nombra el pedido, si es otra que la elegida («buscame una imagen en
 * descargas» con tienda elegida → Descargas). Ahí va el pedido, como haría Claude. Lo
 * decide el host (`work_folders.named_folder`); sin host que conteste, va a la elegida.
 */
export async function namedWorkFolder(folder: string, text: string): Promise<string | null> {
  try {
    const answer = await fetchJson<{ named?: unknown }>(
      `${LOCAL_HOST_BASE_URL}/v1/agent-kernel/work-folder?workspace=${encodeURIComponent(folder)}&text=${encodeURIComponent(text)}`,
      { headers: hostHeaders() },
    );
    return typeof answer.named === 'string' && answer.named ? answer.named : null;
  } catch {
    return null;
  }
}
