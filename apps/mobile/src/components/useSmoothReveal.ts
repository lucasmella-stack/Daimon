import { useEffect, useRef, useState } from "react";

import { useReducedMotion } from "./motion";

/** Letras por cuadro aunque falte poco: a 60 cuadros, unas 120 por segundo. */
const MIN_STEP = 2;
/** Con mucho por escribir acelera: lo que falta se reparte en unos 40 cuadros. */
const CATCH_UP_FRAMES = 40;

/**
 * Escribe `target` de a poco, como un texto que se va tipeando: la respuesta no aparece de golpe.
 * El mismo cálculo que `apps/shell/src/hooks/useSmoothReveal.ts` (es un hook de React del
 * escritorio y el core no tiene React; cambiar los dos juntos). Si `target` crece sin cambiar lo
 * ya escrito sigue desde donde iba; si cambia, empieza de cero. Con «reducir movimiento», entero.
 */
export function useSmoothReveal(target: string): string {
  const [shown, setShown] = useState(0);
  const writtenRef = useRef("");
  const reduced = useReducedMotion();

  const written = writtenRef.current.slice(0, shown);
  const continues = target.startsWith(written);
  const length = continues ? Math.min(shown, target.length) : 0;
  writtenRef.current = target;

  useEffect(() => {
    if (!continues) setShown(0);
  }, [continues, target]);

  useEffect(() => {
    if (length >= target.length) return;
    if (reduced) {
      setShown(target.length);
      return;
    }
    const frame = requestAnimationFrame(() => {
      const remaining = target.length - length;
      setShown(length + Math.max(MIN_STEP, Math.ceil(remaining / CATCH_UP_FRAMES)));
    });
    return () => cancelAnimationFrame(frame);
  }, [length, reduced, target]);

  return target.slice(0, length);
}
