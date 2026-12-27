/**
 * Quién atiende Alt+Z / Alt+X por un rato (etapa 3 de Ajustes, "Daimon pregunta").
 *
 * Mientras una pregunta del recorrido está abierta, lo dicho con Alt+Z cae en su
 * casillero en vez de ir al chat, y Alt+X pone el cursor en su campo en vez de abrir
 * la caja de la pantallita. Quien abre la pregunta toma los atajos y los suelta al
 * cerrarla; sin nadie que los tome, `usePushToTalk` y `useGlobalShortcutActions`
 * hacen lo de siempre.
 */

export interface ShortcutCapture {
  /** Lo dicho con Alt+Z, ya junto, al soltar la tecla. */
  onTranscript: (text: string) => void;
  /** Alt+X: poner el cursor en el campo. */
  onWrite: () => void;
}

let current: ShortcutCapture | null = null;

/** Toma los atajos. Devuelve cómo soltarlos; soltar dos veces, o después de otro, no hace nada. */
export function captureShortcuts(capture: ShortcutCapture): () => void {
  current = capture;
  return () => {
    if (current === capture) current = null;
  };
}

/** Quién los tiene ahora, o `null`. */
export function shortcutCapture(): ShortcutCapture | null {
  return current;
}
