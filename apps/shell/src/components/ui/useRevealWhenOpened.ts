import { useEffect, type RefObject } from "react";

/**
 * Lleva la pantalla a lo que se acaba de abrir: el detalle de un módulo se abre al
 * pie de su grupo y lo de una cajita cuelga debajo de ella, y si eso caía fuera de la vista no se
 * notaba que algo se había abierto. Se mueve lo justo (`nearest`): lo que ya se ve entero no se toca.
 *
 * `opened` identifica lo abierto; con `null` no hay nada que mostrar. `find` elige, dentro de
 * `ref`, qué tiene que quedar a la vista; sin él, es `ref` entero. Tiene que ser una
 * función estable (de módulo): una nueva en cada dibujo volvería a mover la pantalla.
 */
export function useRevealWhenOpened(
  ref: RefObject<HTMLElement | null>,
  opened: string | null,
  find?: (root: HTMLElement) => HTMLElement | null,
) {
  useEffect(() => {
    if (opened === null || !ref.current) return;
    const target = find ? find(ref.current) : ref.current;
    target?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [ref, opened, find]);
}
