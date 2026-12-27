/**
 * Quién hizo cada paso del Equipo, para los sellos de la corrida.
 *
 * Los ids de agente son los del host (`agent_kernel/equipo.py`): `arquitecto`
 * escribe la spec, `arquitecto-revision` revisa cada micro-tarea y `peon` las
 * hace. Lo que devuelven el Arquitecto y su revisión es JSON; acá se vuelve
 * legible para la transcripción, sin inventar nada que no esté en el JSON.
 */

import { MODEL_TAG_LABELS, type ModelTag } from './modelTags';

export const ARQUITECTO_AGENT = 'arquitecto';
export const REVIEW_AGENT = 'arquitecto-revision';
export const PEON_AGENT = 'peon';

/** El puesto del Equipo de un agente; null si no es del Equipo. */
export function teamRole(agentId: string): ModelTag | null {
  if (agentId === ARQUITECTO_AGENT || agentId === REVIEW_AGENT) return 'arquitecto';
  if (agentId === PEON_AGENT) return 'peon';
  return null;
}

export function roleLabel(agentId: string): string {
  const role = teamRole(agentId);
  if (!role) return agentId;
  return agentId === REVIEW_AGENT ? `${MODEL_TAG_LABELS[role]} · revisión` : MODEL_TAG_LABELS[role];
}

/**
 * El bloque ```json de una respuesta. Mismo patrón que `_FENCE` en
 * `agent_kernel/equipo.py` (el mirror test compara los dos): si difieren, la
 * transcripción mostraría una spec distinta de la que juzgó el host.
 */
export const JSON_FENCE = /```(?:json)?\s*(\{.*?\})\s*```/gs;

/**
 * El objeto JSON de la respuesta, en el mismo orden que el host: primero el
 * ÚLTIMO bloque ```json, después del primer `{` al último `}`.
 */
function jsonObject(output: string): Record<string, unknown> | null {
  const candidates: string[] = [];
  const fenced = [...output.matchAll(JSON_FENCE)];
  const lastFenced = fenced.at(-1)?.[1];
  if (lastFenced !== undefined) candidates.push(lastFenced);
  const start = output.indexOf('{');
  const end = output.lastIndexOf('}');
  if (start !== -1 && end > start) candidates.push(output.slice(start, end + 1));
  for (const candidate of candidates) {
    let value: unknown;
    try {
      value = JSON.parse(candidate);
    } catch {
      // Este candidato no es JSON; se prueba el siguiente. Si ninguno lo es,
      // no es el JSON del Equipo y la transcripción muestra el texto tal cual.
      continue;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  }
  return null;
}

export type ReviewVerdict = 'aprobada' | 'devuelta';

/** El veredicto de una revisión del Arquitecto; null si todavía no hay o no se entiende. */
export function reviewVerdict(agentId: string, output: string): ReviewVerdict | null {
  if (agentId !== REVIEW_AGENT) return null;
  const data = jsonObject(output);
  if (typeof data?.approved !== 'boolean') return null;
  return data.approved ? 'aprobada' : 'devuelta';
}

/** Lo que dejó el agente, legible: la spec con sus micro-tareas, o la corrección. */
export function readableOutput(agentId: string, output: string): string {
  const data = agentId === ARQUITECTO_AGENT || agentId === REVIEW_AGENT ? jsonObject(output) : null;
  if (!data) return output;
  if (agentId === ARQUITECTO_AGENT && typeof data.spec === 'string' && Array.isArray(data.tasks)) {
    const titles = data.tasks.map((task, index) => {
      const title = task && typeof task === 'object' ? (task as Record<string, unknown>).title : null;
      return `${index + 1}. ${typeof title === 'string' ? title : '(sin título)'}`;
    });
    return `${data.spec.trim()}\n\nMicro-tareas:\n${titles.join('\n')}`;
  }
  if (agentId === REVIEW_AGENT && typeof data.approved === 'boolean') {
    const correction = typeof data.correction === 'string' ? data.correction.trim() : '';
    return data.approved ? 'Aprobada.' : `Devuelta: ${correction}`;
  }
  return output;
}
