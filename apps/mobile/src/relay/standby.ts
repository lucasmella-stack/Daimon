/**
 * El servidor que contesta con la PC apagada (etapa 3): qué se le puede pedir y
 * quién está contestando ahora. Cómo se enlaza este teléfono con él, en `../pairing/standbyLink`.
 */
/** Lo que atiende el servidor: las charlas. Bots, código, correo y archivos siguen siendo de la PC. */
export function servedByStandby(path: string): boolean {
  return /^\/v1\/chats(?:[/?]|$)/.test(path);
}

/** Lo que tiene candado en la ficha sólo sirve en la PC: al servidor no viaja. */
export function withoutPrivate(body: RequestInit["body"]): RequestInit["body"] {
  if (typeof body !== "string" || !body.includes("private_context")) return body;
  const data = JSON.parse(body) as Record<string, unknown>;
  delete data.private_context;
  return JSON.stringify(data);
}

/** La llave que el servidor dejó de aceptar: la próxima vez que la PC esté, se pide otra (`standbyLink`). */
let rejected: string | null = null;
export const standbyRejected = (token: string): boolean => rejected === token;
export function rejectStandby(token: string): void {
  rejected = token;
}

let answering = false;
const listeners = new Set<() => void>();

/** ¿La última charla la contestó el servidor? Para `useSyncExternalStore`. */
export const standbyAnswering = (): boolean => answering;

export function setStandbyAnswering(next: boolean): void {
  if (answering === next) return;
  answering = next;
  for (const listener of listeners) listener();
}

export function onStandbyAnswering(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
