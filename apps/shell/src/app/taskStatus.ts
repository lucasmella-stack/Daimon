/**
 * Cómo se nombra el estado de una tarea del equipo, en un solo lugar: la
 * transcripción y la tarjeta de la corrida se ven juntas en el chat, y antes
 * cada una tenía sus palabras ("listo" y "completado" para la misma tarea).
 */
const TASK_STATUS_LABEL: Record<string, string> = {
  queued: 'en cola',
  pending: 'en cola',
  ready: 'en cola',
  leased: 'en cola',
  blocked: 'esperando',
  running: 'trabajando…',
  waiting_approval: 'esperando aprobación',
  completed: 'listo',
  failed: 'falló',
  cancelled: 'cancelada',
  skipped: 'omitida',
};

/** Un estado nuevo del host se muestra tal cual en vez de inventarle un nombre. */
export function taskStatusLabel(status: string): string {
  return TASK_STATUS_LABEL[status] ?? status;
}
