import { useEffect, useRef, useState } from "react";

import { carryShown, REVEAL_MIN_MS, revealedAt, revealMs } from "../bots/dictationReveal";
import { useReducedMotion } from "./motion";

/** Lo dictado hasta ahora, apareciendo de corrido (`dictationReveal`). `ending`: ya no se habla. */
export function useDictationReveal(target: string, ending: boolean): string {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState("");
  const shownRef = useRef("");
  const arrivedAt = useRef<number | null>(null);
  const gap = useRef(REVEAL_MIN_MS);

  // Cada cuánto llegan las tandas. Va antes del efecto que las muestra: le marca el ritmo.
  useEffect(() => {
    const now = Date.now();
    if (target && arrivedAt.current !== null) gap.current = now - arrivedAt.current;
    if (!target) gap.current = REVEAL_MIN_MS;
    arrivedAt.current = target ? now : null;
  }, [target]);

  useEffect(() => {
    const show = (length: number) => {
      const text = target.slice(0, length);
      if (text === shownRef.current) return;
      shownRef.current = text;
      setShown(text);
    };
    const from = reduced ? target.length : carryShown(shownRef.current, target);
    show(from);
    if (from >= target.length) return;
    const startedAt = Date.now();
    const duration = revealMs(gap.current, ending);
    let frame = requestAnimationFrame(function step() {
      const length = revealedAt(from, target.length, Date.now() - startedAt, duration);
      show(length);
      if (length < target.length) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [target, ending, reduced]);

  return shown;
}
