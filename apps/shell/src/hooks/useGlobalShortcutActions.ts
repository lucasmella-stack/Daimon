import { useEffect } from "react";

import { shortcutCapture } from "../app/shortcutCapture";

/** Lo que los atajos necesitan de la app: saber si Daimon está afuera, y poder sacarlo. */
export interface ShortcutSurface {
  screenShareMode: boolean;
  setScreenShareMode: (out: boolean) => void;
}

/**
 * Los atajos globales (Alt+letra): los aprueba el sistema, los recibe el Rust
 * (`shortcuts.rs`) con Daimon al frente o no, y llegan acá como
 * `daimon-shortcut` con el nombre del atajo.
 *
 * Traer a Daimon con el atajo no pasa por el modal de «Sacar a…»: sale con lo
 * último que se eligió ahí. Mantener para hablar (`talk-start` / `talk-end`) lo
 * atiende `usePushToTalk`.
 */
export function useGlobalShortcutActions(surface: ShortcutSurface): void {
  const { screenShareMode, setScreenShareMode } = surface;

  useEffect(() => {
    const onShortcut = (event: Event) => {
      switch ((event as CustomEvent<string>).detail) {
        case "toggle":
          // Alt+C con Daimon afuera prende la estela, y eso lo atiende la pantallita (el Rust
          // le avisa a ella). Guardarlo queda para la cruz.
          if (!screenShareMode) setScreenShareMode(true);
          break;
        case "write": {
          // Una pregunta del recorrido de Ajustes abierta: el cursor va a su campo.
          const capture = shortcutCapture();
          if (capture) {
            capture.onWrite();
            break;
          }
          // La caja vive en la pantallita, y el Rust le avisa a ella: acá sólo hace
          // falta que Daimon esté afuera.
          if (!screenShareMode) setScreenShareMode(true);
          break;
        }
        default:
          break;
      }
    };
    window.addEventListener("daimon-shortcut", onShortcut);
    return () => window.removeEventListener("daimon-shortcut", onShortcut);
  }, [screenShareMode, setScreenShareMode]);
}
