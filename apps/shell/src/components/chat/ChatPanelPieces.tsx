import type { PendingTask } from "../../app/settingsTypes";

/** Compact pending-proposals strip shown above the composer on mobile only. */
export function PendingTasksStrip({
  pendingTasks,
  onAcceptTask,
}: {
  pendingTasks: PendingTask[];
  onAcceptTask?: (taskId: string) => void;
}) {
  const pending = pendingTasks.filter((t) => t.status === "pending");
  if (pending.length === 0) return null;
  return (
    <div className="px-4 pb-2 md:hidden space-y-1">
      {pending.map((task) => (
        <div key={task.id} className="flex items-center justify-between rounded-lg bg-field px-3 py-2 text-xs">
          <span className="min-w-0 truncate text-ink-muted">{task.title}</span>
          {onAcceptTask && (
            <button
              type="button"
              onClick={() => onAcceptTask(task.id)}
              className="press ml-3 shrink-0 rounded bg-ink px-2 py-0.5 text-2xs font-semibold text-surface transition hover:opacity-85"
            >
              ✓
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

export function ErrorCard({ title, message }: { title: string; message: string }) {
  return (
    <div role="alert" className="rounded-2xl border border-rose-300/12 bg-rose-500/8 px-4 py-3 text-sm text-rose-100">
      <span className="mb-1 block text-2xs uppercase tracking-widest text-rose-200/50">{title}</span>
      {message}
    </div>
  );
}
