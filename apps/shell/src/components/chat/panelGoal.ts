import { useEffect, useRef } from 'react';

/**
 * Un pedido del input del chat para el panel abierto (navegador, compu o
 * código). Lleva un id porque el mismo texto dos veces son dos pedidos.
 */
export interface PanelGoal {
  text: string;
  id: number;
  /** El panel al que va: otro panel no lo corre aunque esté abierto. */
  panel: PanelKind;
}

let lastGoalId = 0;

/** Un pedido nuevo. El id es un contador: dos envíos en el mismo milisegundo son dos pedidos. */
export function newPanelGoal(text: string, panel: PanelKind): PanelGoal {
  lastGoalId += 1;
  return { text, id: lastGoalId, panel };
}

/** Qué dice el input del chat mientras un panel está abierto: le escribís a ese panel. */
export const PANEL_PLACEHOLDER = {
  browser: 'Pedile a Daimon que navegue…',
  computer: 'Pedile a Daimon que use la compu…',
  code: 'Pedile a Daimon que edite el repo…',
} as const;

export type PanelKind = keyof typeof PANEL_PLACEHOLDER;

export function isPanelKind(value: string): value is PanelKind {
  return Object.prototype.hasOwnProperty.call(PANEL_PLACEHOLDER, value);
}

/**
 * Corre en este panel los pedidos que son para él, en orden. Si el panel está
 * trabajando, esperan en cola y corren al terminar: el input del chat no se
 * bloquea y nada de lo que escribiste se pierde. Un pedido de otro panel se
 * ignora: si pasás del navegador a la compu, lo que era para el navegador no
 * lo ejecuta la compu.
 */
export function usePanelGoal(
  goal: PanelGoal | undefined,
  panel: PanelKind,
  busy: boolean,
  run: (text: string) => void,
) {
  const queue = useRef<PanelGoal[]>([]);
  const seen = useRef<number | null>(null);
  const runRef = useRef(run);
  runRef.current = run;

  useEffect(() => {
    if (goal && goal.panel === panel && goal.id !== seen.current) {
      seen.current = goal.id;
      queue.current.push(goal);
    }
    if (busy) return;
    const next = queue.current.shift();
    if (next) runRef.current(next.text);
  }, [goal, panel, busy]);
}
