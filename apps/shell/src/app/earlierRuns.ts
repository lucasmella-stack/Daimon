import type { AgentRunSummary } from "@daimon/core";

/**
 * Los pedidos anteriores de la sesión, de más viejo a más nuevo: como en una sesión de Claude, el
 * segundo pedido queda abajo del primero en vez de reemplazarlo (#19, experimento del 16/11).
 * `runs` llega como lo da el host (el más nuevo primero).
 */
export function earlierRunsOf(
  runs: readonly AgentRunSummary[],
  sessionId: string | null | undefined,
  activeRunId: string | null | undefined,
): AgentRunSummary[] {
  if (!sessionId) return [];
  return runs.filter((run) => run.sessionId === sessionId && run.id !== activeRunId).reverse();
}
