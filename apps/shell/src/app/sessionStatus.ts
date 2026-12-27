import type { AgentRunSummary, AgentSessionSummary } from "@daimon/core";

/**
 * En qué anda cada sesión de Código, según su última corrida (7/11/2026): el
 * ícono que va adelante del título en la barra. Una sesión sin corridas, o con la última
 * terminada bien o cancelada, está quieta y no aparece.
 */
export type SessionRunState = "working" | "approval" | "failed" | "paused";

const STATE_OF: Partial<Record<AgentRunSummary["status"], SessionRunState>> = {
  queued: "working",
  running: "working",
  waiting_approval: "approval",
  failed: "failed",
  paused: "paused",
};

export function sessionRunStates(runs: readonly AgentRunSummary[]): Record<string, SessionRunState> {
  const latest = new Map<string, AgentRunSummary>();
  for (const run of runs) {
    const seen = latest.get(run.sessionId);
    if (!seen || run.updatedAt > seen.updatedAt) latest.set(run.sessionId, run);
  }
  const states: Record<string, SessionRunState> = {};
  for (const [sessionId, run] of latest) {
    const state = STATE_OF[run.status];
    if (state) states[sessionId] = state;
  }
  return states;
}

/** Las sesiones que esperan un permiso y no son la que ya está al frente: por ellas llama Daimon en Argos. */
export function sessionsAsking(
  sessions: readonly AgentSessionSummary[],
  runs: readonly AgentRunSummary[],
  activeId: string | null,
): AgentSessionSummary[] {
  const states = sessionRunStates(runs);
  return sessions.filter((session) => session.id !== activeId && !session.archived && states[session.id] === "approval");
}
