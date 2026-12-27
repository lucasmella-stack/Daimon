import type { AgentRunSummary } from '@daimon/core';

import type { AgentInputCommand } from './agentCommands';

export type RunSuggestionAction =
  | { kind: 'command'; command: AgentInputCommand }
  /** Abre un panel del chat: el diff se revisa en Cambios. */
  | { kind: 'pane'; pane: 'diff' }
  /** El texto de la sugerencia se manda como un pedido nuevo. */
  | { kind: 'prompt' };

export interface RunSuggestion {
  id: string;
  label: string;
  action: RunSuggestionAction;
}

const WORKING: AgentRunSummary['status'][] = ['running', 'queued', 'paused'];
const RETRY = 'Reintentá: ';

/**
 * Qué se le puede contestar a la corrida del chat, para mostrarlo en gris en el
 * cuadro de texto vacío, como Claude: reemplaza los botones de la
 * tarjeta de la corrida. El cuadro muestra la primera. Cada pedido arranca una
 * sesión nueva, así que una sugerencia de texto tiene que valer sola (lleva el
 * pedido entero). El host no integra un diff que nadie vio: con cambios sin
 * revisar se sugiere revisarlos. Revisado es una marca de la persona («Marcar
 * como revisado» en Cambios, o /diff), no abrir la ventana. `reviewed` sólo dice
 * que hay una marca: si el diff cambió después, el host rechaza integrar y el
 * error se muestra.
 */
export function runSuggestions(
  run: AgentRunSummary | null,
  artifacts: { kind: string }[],
  { reviewed = false }: { reviewed?: boolean } = {},
): RunSuggestion[] {
  // Mientras trabaja, el cuadro sigue diciendo lo de siempre y se frena con el cuadrado, como en
  // Claude: «Detener la corrida» en gris parecía el texto de ayuda, y Tab + Enter la cortaba (18/11).
  if (!run || WORKING.includes(run.status)) return [];
  if (run.status === 'completed') {
    const changed = artifacts.some((item) => item.kind === 'code-diff');
    const integrated = artifacts.some((item) => item.kind === 'integration-receipt');
    if (!changed || integrated) return [];
    if (!reviewed) return [{ id: 'review', label: 'Revisar los cambios', action: { kind: 'pane', pane: 'diff' } }];
    return [{ id: 'finish', label: 'Integrar los cambios', action: { kind: 'command', command: { name: 'finish', argument: '' } } }];
  }
  if (run.status === 'failed' || run.status === 'cancelled') {
    const objective = run.objective.replace(new RegExp(`^(${RETRY})+`), '');
    return [{ id: 'retry', label: `${RETRY}${objective}`, action: { kind: 'prompt' } }];
  }
  return [];
}
