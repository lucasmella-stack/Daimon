import { logger } from './logger';

/**
 * JSON (de)serialization over localStorage.
 *
 * Storage access can throw (SSR, disabled storage, quota) and stored blobs
 * can be corrupt — these helpers centralize the try/catch + JSON handling
 * every caller used to repeat.
 */

/** Parsed JSON under `key`, or `fallback` when absent, corrupt or unreadable. */
export function loadFromStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

/**
 * Persist `value` as JSON under `key`. Best-effort, pero no silencioso
 * (CONTRIBUTING §1): si el storage no está o se llenó, queda en el registro.
 */
export function saveToStorage(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    logger.warn(`No se pudo guardar ${key} en el navegador:`, error);
  }
}
