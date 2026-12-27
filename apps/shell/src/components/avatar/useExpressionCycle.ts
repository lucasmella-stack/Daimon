import { useEffect, useState } from "react";
import type { BubbleState } from "@daimon/core";

import { STATE_SEQUENCES, type ExpressionId } from "./eyes";
import { prefersReducedMotion } from "./motion";

/**
 * La expresión que toca ahora: recorre la ronda del estado (`STATE_SEQUENCES`), cada
 * paso el tiempo que dice, y vuelve a empezar. Al cambiar de estado arranca la ronda
 * nueva desde el primer paso. Con movimiento reducido, siempre neutral.
 */
export function useExpressionCycle(state: BubbleState): ExpressionId {
  const [reduce] = useState(prefersReducedMotion);
  const [cycle, setCycle] = useState({ state, index: 0 });
  // El índice es del estado con el que se armó: si el estado cambió, la ronda nueva
  // empieza en 0 sin esperar a un efecto (que dejaría un cuadro con la vieja).
  const index = cycle.state === state ? cycle.index : 0;
  const steps = STATE_SEQUENCES[state];

  useEffect(() => {
    if (reduce || steps.length < 2) return;
    const timer = window.setTimeout(
      () => setCycle({ state, index: (index + 1) % steps.length }),
      steps[index]?.holdMs ?? 2000,
    );
    return () => clearTimeout(timer);
  }, [reduce, state, index, steps]);

  if (reduce) return "neutral";
  return steps[index]?.expression ?? "neutral";
}
