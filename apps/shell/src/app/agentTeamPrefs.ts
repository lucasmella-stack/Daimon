/**
 * Preferencias del equipo de código (pestaña Modelos del Cerebro).
 *
 * El host ya acepta configurar escritor, revisor y límites por corrida
 * (`CodingRunCreate` en `services/host/daimon_host/coding_workflow.py`), pero
 * el shell los tenía fijos en código. Acá viven los defaults, la validación y
 * la persistencia — `useAgentKernel` los lee en cada corrida y `agentModels`
 * saca de acá el escritor y la etiqueta por defecto.
 */

import { DEFAULT_TEAM_TAG, MODEL_TAGS, type ModelTag } from './modelTags';
import { loadFromStorage, saveToStorage } from './storage';
import type { AgentWriter } from './agentModels';

export const AGENT_TEAM_STORAGE_KEY = 'daimon.agentTeam';

/** Escritores que acepta `CodingRunCreate.writer_agent` en el host. */
export const AGENT_WRITERS: readonly AgentWriter[] = [
  'native-coder',
  'codex',
  'claude-code',
  'antigravity',
  'opencode-qwen',
];

// Rangos del host (`CodingRunCreate`): si el panel manda algo fuera de rango,
// el host rechaza la corrida — por eso se clampa al cargar y al guardar.
export const MIN_TEAM_STEPS = 4;
export const MAX_TEAM_STEPS = 60;
export const DEFAULT_TEAM_STEPS = 24;

export const MIN_TEAM_TOKENS = 256;
export const MAX_TEAM_TOKENS = 16384;
export const DEFAULT_TEAM_TOKENS = 4096;

export const MIN_TEAM_TIMEOUT_SECONDS = 30;
export const MAX_TEAM_TIMEOUT_SECONDS = 7200;
export const DEFAULT_TEAM_TIMEOUT_SECONDS = 1200;

export interface AgentTeamPrefs {
  writerAgent: AgentWriter;
  /** true = revisa el CLI de Qwen (exige `opencode`); false = revisor nativo. */
  qwenReview: boolean;
  /** Etiqueta con la que arranca una corrida cuando nadie eligió modelo. */
  defaultTag: ModelTag;
  maxSteps: number;
  maxTokens: number;
  timeoutSeconds: number;
}

export const DEFAULT_AGENT_TEAM_PREFS: AgentTeamPrefs = {
  writerAgent: 'native-coder',
  qwenReview: false,
  defaultTag: DEFAULT_TEAM_TAG,
  maxSteps: DEFAULT_TEAM_STEPS,
  maxTokens: DEFAULT_TEAM_TOKENS,
  timeoutSeconds: DEFAULT_TEAM_TIMEOUT_SECONDS,
};

/** Entero dentro de [min, max]; cualquier cosa rara cae al fallback. */
function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function isWriter(value: unknown): value is AgentWriter {
  return (AGENT_WRITERS as readonly unknown[]).includes(value);
}

function isTag(value: unknown): value is ModelTag {
  return typeof value === 'string' && (MODEL_TAGS as readonly string[]).includes(value);
}

/** Normaliza un blob parcial (o corrupto) a prefs completas y válidas. */
export function clampAgentTeamPrefs(raw: unknown): AgentTeamPrefs {
  const partial = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<AgentTeamPrefs>;
  const writerAgent = isWriter(partial.writerAgent) ? partial.writerAgent : DEFAULT_AGENT_TEAM_PREFS.writerAgent;
  // Booleano estricto: un string "false" guardado a mano no es false.
  const qwenReview = typeof partial.qwenReview === 'boolean' ? partial.qwenReview : false;
  return {
    writerAgent,
    qwenReview,
    defaultTag: isTag(partial.defaultTag) ? partial.defaultTag : DEFAULT_AGENT_TEAM_PREFS.defaultTag,
    maxSteps: clampInt(partial.maxSteps, MIN_TEAM_STEPS, MAX_TEAM_STEPS, DEFAULT_TEAM_STEPS),
    maxTokens: clampInt(partial.maxTokens, MIN_TEAM_TOKENS, MAX_TEAM_TOKENS, DEFAULT_TEAM_TOKENS),
    timeoutSeconds: clampInt(
      partial.timeoutSeconds,
      MIN_TEAM_TIMEOUT_SECONDS,
      MAX_TEAM_TIMEOUT_SECONDS,
      DEFAULT_TEAM_TIMEOUT_SECONDS,
    ),
  };
}

/** Prefs vigentes: lo guardado (validado y clampado) o los defaults. */
export function loadAgentTeamPrefs(): AgentTeamPrefs {
  const raw = loadFromStorage<unknown>(AGENT_TEAM_STORAGE_KEY, null);
  if (raw === null || raw === undefined) return { ...DEFAULT_AGENT_TEAM_PREFS };
  return clampAgentTeamPrefs(raw);
}

/** Persiste las prefs (clampadas primero, para no guardar basura). */
export function saveAgentTeamPrefs(prefs: AgentTeamPrefs): void {
  saveToStorage(AGENT_TEAM_STORAGE_KEY, clampAgentTeamPrefs(prefs));
}
