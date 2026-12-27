/**
 * Cómo ejecuta el equipo de código, como los modos de Claude Code:
 * - Auto: implementa sin pedir permiso.
 * - Manual: pregunta antes de cada escritura o comando (usa el agente nativo,
 *   el único que puede frenar a mitad de camino).
 * - Plan: un planificador lee el repo y nada se toca hasta aprobar el plan.
 * - Consulta: un agente lee el repo y contesta; no se implementa ni se revisa nada.
 *   Una pregunta sale sola por acá aunque esté elegido otro modo (`runModeFor`).
 * El host lo recibe como `run_mode` (coding_workflow.py).
 */
import { CODE_RUN_MODES, type CodeRunMode } from '@daimon/core';

import { loadFromStorage, saveToStorage } from './storage';
import { detectWorkIntent, isAcceptance, isFollowUp, isSmallTalk } from './workIntent';

// La lista vive en el core: el teléfono ofrece los mismos modos en su caja de Código.
export type RunMode = CodeRunMode;
/** Con lo que sale un pedido: un modo de los que se eligen, o `talk` si el texto no pide nada. */
export type SentRunMode = RunMode | 'talk';

export const RUN_MODES = CODE_RUN_MODES;

export const RUN_MODE_STORAGE_KEY = 'daimon.editor.runMode';

export function readRunMode(): RunMode {
  const saved = loadFromStorage<unknown>(RUN_MODE_STORAGE_KEY, 'auto');
  return RUN_MODES.some((mode) => mode.value === saved) ? (saved as RunMode) : 'auto';
}

export function saveRunMode(mode: RunMode): void {
  saveToStorage(RUN_MODE_STORAGE_KEY, mode);
}

/**
 * El modo con el que sale un pedido del Editor: el elegido, salvo que el texto sea una pregunta.
 *
 * Probándolo el 19/11/2026, «¿Qué hace el archivo scripts/daimon? … sin cambiar nada» en Auto armó
 * programador y revisor y tardó más de 11 minutos. Usa el mismo detector que el chat en modo Work:
 * sin una orden de cambio es consulta («que haga lo que se le ordene»).
 *
 * Un saludo o un «gracias» no es ni una cosa ni la otra: sale como `talk` y no se lee el repo.
 * Tampoco una pregunta que sólo señala lo que se venía hablando («¿por?»): quien contesta recibe
 * lo conversado en la sesión.
 */
export function runModeFor(text: string, mode: RunMode = readRunMode(), followsAnswer = false): SentRunMode {
  // «dale» después de una respuesta acepta lo propuesto: sale con el modo elegido, como un cambio.
  if (acceptsPrevious(text, followsAnswer)) return mode;
  if (isSmallTalk(text) || followsThread(text, followsAnswer)) return 'talk';
  return detectWorkIntent(text) === 'ask' ? 'ask' : mode;
}

/** El pedido sólo acepta lo que el agente propuso recién (hay una respuesta antes en la sesión). */
export function acceptsPrevious(text: string, followsAnswer: boolean): boolean {
  return followsAnswer && isAcceptance(text);
}

/** El pedido sólo pregunta por lo que se venía hablando (hay una respuesta antes en la sesión). */
export function followsThread(text: string, followsAnswer: boolean): boolean {
  return followsAnswer && isFollowUp(text);
}
