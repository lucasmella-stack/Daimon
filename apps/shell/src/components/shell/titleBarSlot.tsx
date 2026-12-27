import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * El lugar de la barra de la ventana donde la app pone sus controles (5/11/2026). La barra la
 * dibuja `WindowFrame`, afuera de la app; la app pone ahí lo que antes vivía en el riel del
 * costado (plegar el costado, las secciones, «Nuevo», el tema). En el navegador no hay barra:
 * el lugar es `null` y la app sigue con su riel de siempre.
 */
export const TitleBarSlotContext = createContext<HTMLElement | null>(null);

export function useTitleBarSlot(): HTMLElement | null {
  return useContext(TitleBarSlotContext);
}

export function TitleBarPortal({ children }: { children: ReactNode }) {
  const slot = useTitleBarSlot();
  return slot ? createPortal(children, slot) : null;
}

/**
 * El otro lugar de la barra: a la derecha, antes de minimizar (16/12). Ahí va la campanita de los
 * avisos. En el navegador y el teléfono sin barra es `null`.
 */
export const TitleBarEndSlotContext = createContext<HTMLElement | null>(null);

export function useTitleBarEndSlot(): HTMLElement | null {
  return useContext(TitleBarEndSlotContext);
}

export function TitleBarEndPortal({ children }: { children: ReactNode }) {
  const slot = useTitleBarEndSlot();
  return slot ? createPortal(children, slot) : null;
}
