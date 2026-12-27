import { createContext, useContext } from "react";
import type { HelpTarget } from "@daimon/core";

/** El estado de la Ayuda, sin nada de pantalla: los botones lo usan sin traer la burbuja. */
interface HelpContext {
  /** Ayuda prendida: mantener apretado algo lo explica en vez de hacer lo suyo. */
  on: boolean;
  setOn: (on: boolean) => void;
  explain: (target: Partial<HelpTarget> & { label: string }) => void;
}

export const HelpCtx = createContext<HelpContext>({ on: false, setOn: () => undefined, explain: () => undefined });

export function useHelp(): HelpContext {
  return useContext(HelpCtx);
}

/**
 * Lo que un botón necesita para la Ayuda: con la Ayuda prendida, mantenerlo apretado lo explica (y
 * no hace lo suyo de mantener apretado). Apagada, deja el `onLongPress` propio, si lo hay.
 */
export function useHelpPress(target: Partial<HelpTarget> & { label: string }, own?: () => void): { onLongPress?: () => void; delayLongPress?: number } {
  const help = useHelp();
  if (help.on) return { onLongPress: () => help.explain(target), delayLongPress: 400 };
  return own ? { onLongPress: own } : {};
}

