/**
 * Cada cuánto se reintenta la salida de una consola que se cortó: la misma espera en el escritorio
 * (`app/ptySession.ts`) y en la Terminal del teléfono. Crece al doble hasta el tope, así un host
 * caído o un teléfono sin red no se martillan cada segundo; con salida nueva vuelve a la primera.
 */
export const PTY_RETRY_FIRST_MS = 3_000;
export const PTY_RETRY_MAX_MS = 30_000;

/** La espera siguiente a `current`, sin pasar el tope. */
export function nextPtyRetryMs(current: number): number {
  return Math.min(Math.max(current, PTY_RETRY_FIRST_MS) * 2, PTY_RETRY_MAX_MS);
}
