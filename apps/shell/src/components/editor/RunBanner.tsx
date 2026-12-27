import { useEffect, useState, type ReactNode } from 'react';
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconLayoutSidebarRightExpand,
  IconCircle,
  IconCircleCheck,
  IconCircleX,
  IconHandStop,
  IconLoader2,
  IconMinus,
  IconPlayerPause,
  IconX,
} from '@tabler/icons-react';
import type { AgentRunSummary } from '@daimon/core';
import { bannerFor } from '../../app/runBanner';
import { isFinished, isTaskClosed } from '../../app/runStatus';

const TONE: Record<string, string> = {
  live: 'text-ink-soft',
  ok: 'text-emerald-400',
  error: 'text-rose-300',
  warn: 'text-amber-300',
  muted: 'text-ink-faint',
};

/** El ícono de cómo va la corrida entera. */
function runIcon(status: AgentRunSummary['status']): ReactNode {
  switch (status) {
    case 'completed':
      return <IconCircleCheck size={15} stroke={1.75} />;
    case 'failed':
      return <IconAlertTriangle size={15} stroke={1.75} />;
    case 'cancelled':
      return <IconCircleX size={15} stroke={1.75} />;
    case 'waiting_approval':
      return <IconHandStop size={15} stroke={1.75} />;
    case 'paused':
      return <IconPlayerPause size={15} stroke={1.75} />;
    default:
      return <IconLoader2 size={15} stroke={1.75} className="motion-safe:animate-spin" />;
  }
}

/** El ícono de una tarea: hecha, haciéndose, falló, salteada o por hacer. */
function taskIcon(status: string): ReactNode {
  switch (status) {
    case 'completed':
      return <IconCheck size={13} stroke={2} className="text-emerald-400" />;
    case 'running':
      return <IconLoader2 size={13} stroke={2} className="text-ink-soft motion-safe:animate-spin" />;
    case 'failed':
      return <IconX size={13} stroke={2} className="text-rose-300" />;
    case 'cancelled':
    case 'skipped':
      return <IconMinus size={13} stroke={2} className="text-ink-faint" />;
    default:
      return <IconCircle size={9} stroke={2} className="text-ink-faint" />;
  }
}

/**
 * Cómo va la corrida, en dos piezas que comparten si está abierto:
 *
 * - `badge`: chiquito, el ícono de cómo va la corrida y por qué tarea va («2/5»). Va DEBAJO del
 *   texto, en la fila de abajo del cuadro: en el Editor y, desde el 1/12, también en el Chat.
 * - `box`: el recuadro con las tareas, que se abre arriba del cuadro al tocar el badge. Cerrarlo lo
 *   devuelve al badge: no se va, así se puede volver a mirar, también con la corrida terminada.
 *
 * Cuando una está a la vista la otra es `null`. El hilo no lista las tareas que todavía no
 * empezaron (`RunTranscript`), así que acá es donde se ven todas.
 */
export function useRunTasks(
  run: AgentRunSummary | null,
  { onExpand }: { onExpand?: () => void } = {},
): { badge: ReactNode; box: ReactNode } {
  const [now, setNow] = useState(() => Date.now());
  // Qué corrida tiene el recuadro abierto; cualquier otra arranca como badge.
  const [openFor, setOpenFor] = useState<string | null>(null);
  const live = Boolean(run && !isFinished(run.status));
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);
  if (!run) return { badge: null, box: null };
  const banner = bannerFor(run, now);
  const share = banner.total > 0 ? banner.done / banner.total : 0;
  // En marcha, por cuál va; terminada, cuántas quedaron hechas.
  const count = banner.total > 0 ? `${live ? Math.min(banner.done + 1, banner.total) : banner.done}/${banner.total}` : '';
  if (openFor !== run.id) {
    const badge = (
      <span className="flex shrink-0 items-center">
        <button
          type="button"
          data-run-badge
          onClick={() => setOpenFor(run.id)}
          aria-expanded={false}
          aria-label="Ver las tareas"
          title={live ? banner.label : banner.text}
          className="flex h-6 items-center gap-1.5 rounded-full px-1.5 text-2xs text-ink-soft transition hover:bg-edge hover:text-ink"
        >
          {/* El mismo ícono que encabeza el recuadro: el tilde verde al terminar, la ruedita mientras trabaja. */}
          <span data-tone={banner.tone} className={`flex shrink-0 ${TONE[banner.tone]}`}>
            {runIcon(run.status)}
          </span>
          {count && <span data-count className="tabular-nums">{count}</span>}
        </button>
        {/* Lo que se anuncia: qué hace y por qué tarea va, sin el reloj (leería la línea cada segundo). */}
        <span role="status" className="sr-only">
          {live ? banner.label : banner.text}
        </span>
      </span>
    );
    return { badge, box: null };
  }
  const box = (
    <div data-run-banner className="w-full max-w-3xl rounded-xl border border-(--ed-border) bg-(--ed-card) px-3 py-1">
      <div className="flex min-h-7 items-center gap-2 text-xs">
        <span aria-hidden className={`flex shrink-0 ${TONE[banner.tone]}`}>
          {runIcon(run.status)}
        </span>
        <span className={`min-w-0 flex-1 truncate ${TONE[banner.tone]}`}>
          <span role="status">{live ? banner.label : banner.text}</span>
          {live && <span data-elapsed>{` · ${banner.elapsed}`}</span>}
        </span>
        {/* Expandir: las tareas pasan a una columna al costado del chat, como en Claude (15/12). */}
        {onExpand && (
          <button
            type="button"
            onClick={() => {
              setOpenFor(null);
              onExpand();
            }}
            aria-label="Abrir las tareas al costado"
            title="Abrir las tareas al costado"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-ink-faint transition hover:bg-edge hover:text-ink-soft"
          >
            <IconLayoutSidebarRightExpand size={14} />
          </button>
        )}
        <button
          type="button"
          onClick={() => setOpenFor(null)}
          aria-expanded
          aria-label="Ocultar las tareas"
          title="Ocultar las tareas"
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-ink-faint transition hover:bg-edge hover:text-ink-soft"
        >
          <IconChevronDown size={14} />
        </button>
      </div>
      {/* La barra de avance: una línea recta, sin redondeos. */}
      <div aria-hidden className="h-px w-full bg-divider">
        <div
          style={{ width: `${(live ? share : 1) * 100}%` }}
          className={`h-px bg-current motion-safe:transition-[width] motion-safe:duration-500 ${TONE[banner.tone]}`}
        />
      </div>
      {run.tasks.length > 0 && (
        <ol aria-label="Tareas de la corrida" className="mt-1.5 mb-1 max-h-36 space-y-1 overflow-y-auto">
          {orderedTasks(run.tasks).map((task) => (
            <li
              key={task.id}
              className={`flex items-center gap-2 text-xs ${
                task.status === 'running' ? 'text-ink' : isTaskClosed(task.status) ? 'text-ink-muted' : 'text-ink-faint'
              }`}
            >
              <span aria-hidden className="flex w-4 shrink-0 justify-center">
                {taskIcon(task.status)}
              </span>
              <span className="min-w-0 flex-1 truncate">{task.title}</span>
              {task.model && <span className="shrink-0 text-2xs text-ink-faint">{task.model}</span>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
  return { badge: null, box };
}

/**
 * Las tareas como se leen: las hechas arriba, la que anda y después las que faltan (el
 * host los manda en otro orden y «Diseñar», ya hecho, quedaba abajo de los pendientes). Dentro de
 * cada grupo, el orden en que llegaron.
 */
function orderedTasks(tasks: AgentRunSummary['tasks']): AgentRunSummary['tasks'] {
  const rank = (status: string) => (isTaskClosed(status) ? 0 : status === 'running' ? 1 : 2);
  return tasks
    .map((task, index) => ({ task, index }))
    .sort((a, b) => rank(a.task.status) - rank(b.task.status) || a.index - b.index)
    .map(({ task }) => task);
}

/**
 * Las tareas en una columna al costado del chat.
 * Arriba lo que corre o falta, abajo lo terminado, que se pliega.
 */
export function RunTasksPane({ run, onClose }: { run: AgentRunSummary | null; onClose: () => void }) {
  const [finishedOpen, setFinishedOpen] = useState(true);
  const tasks = run ? orderedTasks(run.tasks) : [];
  const pending = tasks.filter((task) => !isTaskClosed(task.status));
  const finished = tasks.filter((task) => isTaskClosed(task.status));
  const banner = run ? bannerFor(run, Date.now()) : null;
  const row = (task: AgentRunSummary['tasks'][number]) => (
    <li key={task.id} className="flex items-start gap-2 rounded-lg px-2 py-1.5 text-sm text-ink-soft">
      <span aria-hidden className="flex h-5 w-4 shrink-0 items-center justify-center">
        {taskIcon(task.status)}
      </span>
      {/* Al costado hay lugar: el nombre se lee entero, sin «…». */}
      <span className="min-w-0 flex-1 break-words">{task.title}</span>
      {task.model && <span className="shrink-0 text-2xs text-ink-faint">{task.model}</span>}
    </li>
  );
  return (
    <aside data-run-tasks-pane aria-label="Tareas" className="flex h-full min-h-0 w-full flex-col bg-(--ed-card)">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-divider px-3">
        <span className="min-w-0 flex-1 truncate text-sm text-ink">Tareas</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Cerrar las tareas"
          title="Cerrar las tareas"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-ink-faint transition hover:bg-edge hover:text-ink-soft"
        >
          <IconX size={15} />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
        {!run || tasks.length === 0 ? (
          <p className="px-2 text-sm text-ink-faint">No hay tareas en esta charla.</p>
        ) : (
          <>
            {banner && (
              <p className={`mb-3 flex items-center gap-2 px-2 text-xs ${TONE[banner.tone]}`}>
                <span aria-hidden className="flex shrink-0">
                  {runIcon(run.status)}
                </span>
                {/* En marcha, sin el reloj: la columna no se repinta cada segundo. */}
                <span className="min-w-0 truncate">{isFinished(run.status) ? banner.text : banner.label}</span>
              </p>
            )}
            {pending.length > 0 && (
              <>
                <p className="px-2 pb-1 text-xs text-ink-faint">En ejecución {pending.length}</p>
                <ul aria-label="En ejecución" className="mb-3 space-y-0.5">
                  {pending.map(row)}
                </ul>
              </>
            )}
            {finished.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setFinishedOpen((open) => !open)}
                  aria-expanded={finishedOpen}
                  className="flex items-center gap-1 px-2 pb-1 text-xs text-ink-faint transition hover:text-ink-soft"
                >
                  Finalizado {finished.length}
                  {finishedOpen ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
                </button>
                {finishedOpen && (
                  <ul aria-label="Finalizado" className="space-y-0.5">
                    {finished.map(row)}
                  </ul>
                )}
              </>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
