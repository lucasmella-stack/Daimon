import type { PendingTask } from "../../app/settingsTypes";
import { Button, Row } from "../ui/panel";

function taskStatusLabel(status: PendingTask['status']): string {
  if (status === 'completed') return 'Completada';
  if (status === 'running') return 'Ejecutando';
  if (status === 'accepted') return 'Aceptada';
  return 'Pendiente';
}

function taskStatusClass(status: PendingTask['status']): string {
  if (status === 'completed') return 'bg-emerald-400/10 text-emerald-400 border border-emerald-400/30';
  if (status === 'running') return 'bg-amber-400/10 text-amber-400 border border-amber-400/30 animate-pulse';
  if (status === 'accepted') return 'bg-field text-ink-soft border border-edge';
  return 'bg-field text-ink-muted border border-edge';
}

/**
 * Queue of proactive task proposals: accept, mark done or clear the list. Sin
 * grupo propio — Ajustes lo monta en el paso "Proactividad".
 */
export function PendingTasksSection({
  pendingTasks,
  onAcceptTask,
  onCompleteTask,
  onClearTasks,
}: {
  pendingTasks: PendingTask[];
  onAcceptTask: (id: string) => void;
  onCompleteTask: (id: string) => void;
  onClearTasks: () => void;
}) {
  return (
    <>
      <Row
        title="Tareas pendientes"
        description={
          pendingTasks.length === 0
            ? "No hay tareas pendientes."
            : `${pendingTasks.length} en cola.`
        }
      >
        {pendingTasks.length > 0 && (
          <Button variant="ghost" onClick={onClearTasks}>
            Limpiar lista
          </Button>
        )}
      </Row>
      {pendingTasks.map((t) => (
        <Row key={t.id} title={t.title} description={t.description}>
          <span
            className={`rounded-full px-2 py-0.5 text-2xs font-semibold uppercase tracking-wider ${taskStatusClass(t.status)}`}
          >
            {taskStatusLabel(t.status)}
          </span>
          {t.status === "pending" && (
            <Button variant="primary" onClick={() => onAcceptTask(t.id)}>
              Trabajar
            </Button>
          )}
          {t.status === "accepted" && (
            <Button onClick={() => onCompleteTask(t.id)}>Marcar lista</Button>
          )}
        </Row>
      ))}
    </>
  );
}
