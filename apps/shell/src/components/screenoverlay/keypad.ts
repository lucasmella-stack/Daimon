/**
 * Dónde van los botones de la pantallita: al costado del monitor que da hacia
 * el centro de la pantalla, que es donde hay lugar. Con la pantallita pegada a
 * la derecha salen a su izquierda, y al revés.
 */

import { PRESENCE_MONITOR_SIZE } from "../bubble/presence";

export type KeypadSide = 'left' | 'right';

/** Mitad del monitor de la pantallita más el aire hasta el teclado. */
export const KEYPAD_GAP_FROM_CENTER = PRESENCE_MONITOR_SIZE / 2 + 8;

/**
 * Hacia qué lado sale: hacia el centro del monitor físico en el que está la ventana.
 * `windowCenterX` y el monitor, en px físicos. Sin datos (fuera de Tauri), a la derecha.
 */
export function keypadSide(
  windowCenterX: number | null,
  monitor: { x: number; width: number } | null,
): KeypadSide {
  if (windowCenterX === null || !monitor) return 'right';
  return windowCenterX > monitor.x + monitor.width / 2 ? 'left' : 'right';
}
