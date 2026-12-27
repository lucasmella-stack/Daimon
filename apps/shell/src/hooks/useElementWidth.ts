import { useEffect, useState, type RefObject } from "react";

/**
 * El ancho de un elemento, al día con `ResizeObserver`. `null` mientras no se midió o donde no hay
 * `ResizeObserver` (jsdom): quien lo usa decide qué hacer sin medida.
 */
export function useElementWidth(ref: RefObject<HTMLElement | null>): number | null {
  return useElementSide(ref, "width");
}

/** El alto, con las mismas reglas. */
export function useElementHeight(ref: RefObject<HTMLElement | null>): number | null {
  return useElementSide(ref, "height");
}

function useElementSide(ref: RefObject<HTMLElement | null>, side: "width" | "height"): number | null {
  const [size, setSize] = useState<number | null>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect[side];
      if (next === undefined) return;
      // En el cuadro siguiente: cambiar el armado dentro del aviso del observer hace que el
      // navegador avise «ResizeObserver loop completed with undelivered notifications».
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setSize(Math.round(next)));
    });
    observer.observe(element);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [ref, side]);
  return size;
}
