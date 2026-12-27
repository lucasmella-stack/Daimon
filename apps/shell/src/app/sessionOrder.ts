import type { AgentSessionSummary } from '@daimon/core';

/**
 * El orden de las sesiones de Código en la lista: fijadas
 * primero; dentro de cada grupo, arriba las que nunca se movieron, por fecha
 * (así una sesión nueva aparece arriba), y después las que se ordenaron a mano,
 * por su `order`.
 */
export function sortSessions(sessions: AgentSessionSummary[]): AgentSessionSummary[] {
  return [...sessions].sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
    const aOrdered = typeof a.order === 'number';
    const bOrdered = typeof b.order === 'number';
    if (aOrdered && bOrdered) return a.order! - b.order!;
    if (aOrdered !== bOrdered) return aOrdered ? 1 : -1;
    return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
  });
}

/** ¿Se puede mover un lugar? La primera no sube y la última no baja. */
export function canMove(group: AgentSessionSummary[], id: string, step: -1 | 1): boolean {
  const index = group.findIndex((session) => session.id === id);
  return index >= 0 && index + step >= 0 && index + step < group.length;
}

/**
 * Los cambios de `order` para mover `id` un lugar dentro de `group` (la lista
 * ya ordenada de un mismo repo y estado de fijada). Renumera el grupo con el
 * movimiento hecho y devuelve sólo las sesiones cuyo orden cambió. `all` es el grupo con las que no
 * se ven en esa lista (las del modo Argos): conservan su lugar, y ningún número se repite.
 */
export function movePatches(
  group: AgentSessionSummary[],
  id: string,
  step: -1 | 1,
  all: AgentSessionSummary[] = group,
): { id: string; order: number }[] {
  if (!canMove(group, id, step)) return [];
  const index = group.findIndex((session) => session.id === id);
  const moved = [...group];
  [moved[index], moved[index + step]] = [moved[index + step]!, moved[index]!];
  const next = all.map((session) => (group.some((shown) => shown.id === session.id) ? moved.shift()! : session));
  return next.flatMap((session, order) => (session.order === order ? [] : [{ id: session.id, order }]));
}

/**
 * El grupo de una sesión para moverla desde fuera de la lista (el ⋮ de la barra
 * del chat): de las sesiones de su repo —agrupadas como en la lista, con
 * `groupSessionsByRepo`—, las visibles con su mismo estado de fijada.
 */
export function sessionGroup(repoSessions: AgentSessionSummary[], session: AgentSessionSummary): AgentSessionSummary[] {
  return sortSessions(
    repoSessions.filter((other) => !other.archived && Boolean(other.pinned) === Boolean(session.pinned)),
  );
}

/**
 * Las fijadas van arriba de todo, juntas, no dentro de su repo:
 * las de todos los repos, en su orden. Una archivada sigue en las archivadas
 * de su repo.
 */
export function pinnedSessions(sessions: AgentSessionSummary[]): AgentSessionSummary[] {
  return sortSessions(sessions.filter(isListedAsPinned));
}

/** Va en "Fijadas" (y no en su repo): fijada y no archivada. Una sola copia de la regla. */
export function isListedAsPinned(session: AgentSessionSummary): boolean {
  return Boolean(session.pinned) && !session.archived;
}

/**
 * Entre qué sesiones se mueve una con "Mover hacia arriba/abajo": una fijada,
 * entre todas las fijadas (están juntas arriba); una suelta, en su repo.
 */
export function moveGroup(
  allSessions: AgentSessionSummary[],
  repoSessions: AgentSessionSummary[],
  session: AgentSessionSummary,
): AgentSessionSummary[] {
  return isListedAsPinned(session) ? pinnedSessions(allSessions) : sessionGroup(repoSessions, session);
}
