import { useEffect, useRef, useState } from "react";

/** Letras por cuadro aunque falte poco: a 60 cuadros, unas 120 por segundo. */
const MIN_STEP = 2;
/** Con mucho por escribir acelera: lo que falta se reparte en unos 40 cuadros. */
const CATCH_UP_FRAMES = 40;

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Escribe `target` de a poco, como un texto que se va tipeando. Si `target` crece sin cambiar lo
 * ya escrito (llegan más trozos, o el texto en curso pasa a ser el mensaje final), sigue desde
 * donde iba; si cambia, empieza de cero. Un modelo rápido o un turno que llega de un saque ya no
 * aparece de golpe. Con "reducir movimiento" lo devuelve entero.
 */
export function useSmoothReveal(target: string): string {
  const [shown, setShown] = useState(0);
  const writtenRef = useRef("");

  // Lo escrito tiene que seguir siendo el principio del texto; si no, es otro texto.
  const written = writtenRef.current.slice(0, shown);
  const continues = target.startsWith(written);
  const length = continues ? Math.min(shown, target.length) : 0;
  writtenRef.current = target;

  useEffect(() => {
    if (!continues) setShown(0);
  }, [continues, target]);

  useEffect(() => {
    if (length >= target.length) return;
    if (prefersReducedMotion()) {
      setShown(target.length);
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      const remaining = target.length - length;
      setShown(length + Math.max(MIN_STEP, Math.ceil(remaining / CATCH_UP_FRAMES)));
    });
    return () => window.cancelAnimationFrame(frame);
  }, [length, target]);

  return target.slice(0, length);
}
