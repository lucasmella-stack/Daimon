import type { AgentRunSummary, ContextUsage } from '@daimon/core';

import { isFinished } from './runStatus';
import type { ProviderConnection } from './providerConnectionsApi';
import type { RunArtifact } from '../hooks/useAgentKernel';

/**
 * Las cuentas del Resumen de la sección Código (el panel derecho, como en
 * Claude): de dónde sale cada número, aparte del componente que lo dibuja.
 * `formatContext` y `diffTotals` viven en el core: el teléfono hace las mismas cuentas.
 */
export { diffTotals, formatContext, type ContextUsage } from '@daimon/core';

/**
 * Lo que ocupó la última tarea (el host lo deja en su artefacto `agent-output`).
 * Si esa tarea no lo informó (un agente por CLI), no hay dato: mostrar el de una
 * tarea anterior sería mostrar otra ventana.
 */
export function contextUsage(artifacts: RunArtifact[]): ContextUsage | null {
  const last = [...artifacts].reverse().find((artifact) => artifact.kind === 'agent-output');
  const used = last?.metadata.context_used;
  if (typeof used !== 'number' || used <= 0) return null;
  const window = last?.metadata.context_window;
  return { used, window: typeof window === 'number' && window > 0 ? window : null };
}

/**
 * Lo que lleva ocupado la tarea que está corriendo (el host lo avisa en cada vuelta del modelo).
 * Sin esto el Resumen decía «sin dato» durante toda la corrida y el número aparecía al terminar.
 */
export function liveContextUsage(
  tasks: readonly { status: string; progress?: { context?: { used: number; window: number | null } } | null }[],
): ContextUsage | null {
  const running = [...tasks].reverse().find((task) => task.status === 'running' && task.progress?.context);
  const context = running?.progress?.context;
  if (!context || context.used <= 0) return null;
  return { used: context.used, window: context.window && context.window > 0 ? context.window : null };
}

/** Las corridas de la sesión abierta: las que siguen trabajando (la más nueva primero) y cuántas terminaron. */
export function sessionRuns(
  runs: AgentRunSummary[],
  sessionId: string | null,
): { running: AgentRunSummary[]; finished: number } {
  const mine = sessionId ? runs.filter((run) => run.sessionId === sessionId) : [];
  return {
    running: mine.filter((run) => !isFinished(run.status)).sort((a, b) => b.createdAt - a.createdAt),
    finished: mine.filter((run) => isFinished(run.status)).length,
  };
}

/** Conectado de verdad es tener la clave cargada. */
export function connectedCount(connections: ProviderConnection[]): number {
  return connections.filter((connection) => connection.api_key_configured).length;
}

export function remoteLabel(host: string): string {
  return host.trim() ? host.trim() : 'Sólo esta computadora';
}

/** El último diff guardado de la corrida (uno por tarea que escribió). */
export function lastCodeDiffId(artifacts: RunArtifact[]): string | null {
  return [...artifacts].reverse().find((artifact) => artifact.kind === 'code-diff')?.id ?? null;
}
