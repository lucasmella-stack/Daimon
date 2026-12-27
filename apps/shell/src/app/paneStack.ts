export type PaneId = "summary" | "browser" | "terminal" | "files" | "diff" | "folder" | "git" | "vault";

/**
 * El orden de los íconos de la barra del chat, como en Claude, fijo: no depende
 * de lo que esté abierto. Dos no tienen ícono ahí: `files` es el Editor (se abre eligiendo un archivo)
 * y `vault` es la Bóveda (vive en el tablero de Argos, o se abre cuando un agente pide una clave).
 */
export const PANE_ORDER: PaneId[] = ["summary", "terminal", "diff", "browser", "folder", "git", "vault", "files"];

/**
 * Ventanas abiertas en la columna derecha, apiladas de arriba (índice 0)
 * hacia abajo. Un mismo id nunca aparece dos veces en la pila.
 */
export type PaneStack = PaneId[];

/** Agrega una ventana al fondo de la pila; si ya estaba abierta no hace nada. */
export function openPane(stack: PaneStack, pane: PaneId): PaneStack {
  return stack.includes(pane) ? stack : [...stack, pane];
}

/** Saca una ventana de la pila; las que quedan conservan su orden. */
export function closePane(stack: PaneStack, pane: PaneId): PaneStack {
  return stack.filter((p) => p !== pane);
}

/** Un toque abre, otro cierra: como los íconos de la barra del chat en Claude. */
export function togglePane(stack: PaneStack, pane: PaneId): PaneStack {
  return stack.includes(pane) ? closePane(stack, pane) : openPane(stack, pane);
}
