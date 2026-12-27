/**
 * Lo que otra parte de la app le pide escribir a la Terminal del Editor (p. ej. Agentes: instalar
 * o abrir un CLI). La Terminal vive dentro del Editor y puede no estar montada: los pedidos
 * esperan acá, en orden, hasta que ella los tome.
 */
export interface TerminalRequest {
  /** El comando, tal cual se escribiría a mano. */
  text: string;
  /** `true` lo ejecuta (Enter); `false` lo deja escrito para que la persona lo mire y lo corra. */
  run: boolean;
}

export const TERMINAL_REQUEST_EVENT = "daimon-terminal-request";

/** Lo único que se ejecuta solo: el nombre de un programa, sin argumentos ni nada que encadene otro comando. */
const BARE_PROGRAM = /^[\w.-]+$/;

const pending: TerminalRequest[] = [];

/**
 * Pide escribir un comando en la Terminal y avisa para que la app la muestre.
 *
 * Con `run` sólo pasa el nombre pelado de un programa (`opencode`): el texto viene del host y
 * ejecutar lo que mande sería darle la terminal. Sin `run` se escribe en una sola línea, porque
 * un salto de línea adentro lo ejecutaría igual. Lo que no cumple se ignora y devuelve `false`.
 */
export function sendToTerminal(request: TerminalRequest): boolean {
  const text = request.run ? request.text.trim() : request.text.replace(/[\r\n]+/g, " ").trim();
  if (!text || (request.run && !BARE_PROGRAM.test(text))) return false;
  pending.push({ text, run: request.run });
  window.dispatchEvent(new Event(TERMINAL_REQUEST_EVENT));
  return true;
}

/** Los pedidos en espera, en el orden en que llegaron; se entregan una sola vez. */
export function takeTerminalRequests(): TerminalRequest[] {
  return pending.splice(0);
}
