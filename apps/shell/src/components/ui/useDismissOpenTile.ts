import { useEffect, type RefObject } from "react";

/**
 * Una cajita abierta como desplegable se cierra con Escape o tocando afuera. La comparten los
 * proveedores y los motores de Cerebro → Modelos: las dos se abren hacia abajo sobre su propio
 * ancho, encima de lo que hay debajo.
 *
 * Con un menú o un desplegable de la cajita abierto, Escape cierra primero eso; y los menús, las
 * listas de un desplegable y las confirmaciones que se dibujan fuera de ella (portal) no cuentan
 * como «afuera». Sin la lista (`listbox`), elegir una opción cerraba la cajita antes de que el
 * clic llegara y la elección se perdía (visto el 29/11/2026 con el permiso de una conexión).
 */
const OVERLAYS = '[role="menu"],[role="listbox"]';
export function useDismissOpenTile(ref: RefObject<HTMLElement | null>, active: boolean, close: () => void) {
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.querySelector(OVERLAYS)) close();
    };
    const onDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target || ref.current?.contains(target) || target.closest(`${OVERLAYS},[role="dialog"]`)) return;
      close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [ref, active, close]);
}
