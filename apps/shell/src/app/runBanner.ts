import type { AgentRunSummary } from '@daimon/core';

import { isFinished, isTaskClosed } from './runStatus';

/**
 * Lo que dice el recuadro de una corrida: qué está haciendo, por qué tarea va y cuánto tardó. Son
 * tareas (Investigar, Implementar, Revisar): «pasos» son los que el agente da dentro de cada una.
 *
 * `label` es lo mismo sin el reloj: es lo que se le anuncia a un lector de pantalla mientras la
 * corrida trabaja (con el reloj adentro anunciaba la línea entera cada segundo).
 */
export function bannerFor(run: AgentRunSummary, now: number) {
  const total = run.tasks.length;
  const done = run.tasks.filter((t) => isTaskClosed(t.status)).length;
  const current = run.tasks.find((t) => t.status === 'running') ?? run.tasks.find((t) => !isTaskClosed(t.status));
  const elapsed = formatElapsed((isFinished(run.status) ? run.updatedAt : now) - run.createdAt);
  const { tone, label } = describe(run, done, total, current?.title);
  return { tone, label, elapsed, text: `${label} · ${elapsed}`, done, total };
}

function describe(run: AgentRunSummary, done: number, total: number, current: string | undefined) {
  switch (run.status) {
    case 'completed':
      return { tone: 'ok', label: `Terminó · ${total} ${total === 1 ? 'tarea' : 'tareas'}` };
    case 'failed':
      return { tone: 'error', label: `Falló${current ? ` en «${current}»` : ''}` };
    case 'cancelled':
      return { tone: 'muted', label: 'Cancelada' };
    case 'waiting_approval':
      return { tone: 'warn', label: 'Espera tu aprobación' };
    case 'paused':
      return { tone: 'warn', label: 'En pausa' };
    default: {
      const step = total > 0 ? ` · tarea ${Math.min(done + 1, total)} de ${total}` : '';
      // El nombre de la tarea ya se lee en la conversación: acá va lo que en Claude dice la ruedita (18/11).
      return { tone: 'live', label: `${run.status === 'queued' ? 'En cola' : 'Trabajando'}${step}` };
    }
  }
}

export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

