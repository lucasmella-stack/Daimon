/**
 * Las cuentas del Resumen de una sesión de Código, las mismas en el escritorio (`app/runSummary.ts`
 * las reexporta) y en el teléfono: el contexto usado y el total de los cambios.
 */

import type { CodeRun } from "./code";
import type { DiffFile } from "./diff";

export interface ContextUsage {
  used: number;
  /** El tamaño de la ventana; `null` si no se sabe (nube, o `DAIMON_CTX` sin definir). */
  window: number | null;
}

const count = (n: number) => n.toLocaleString("es-AR");

/** Sin ventana conocida no hay porcentaje: nunca se inventa el denominador. */
export function formatContext(
  usage: ContextUsage | null,
  hasRun: boolean,
  /** Hay una tarea corriendo que todavía no avisó: el dato está por llegar, no falta. */
  running = false,
): { text: string; percent: number | null } {
  if (!hasRun) return { text: "sin corridas", percent: null };
  if (!usage) return { text: running ? "midiendo…" : "sin dato", percent: null };
  if (usage.window === null) return { text: `${count(usage.used)} tokens`, percent: null };
  const percent = Math.min(100, Math.round((usage.used / usage.window) * 100));
  return { text: `${count(usage.used)} / ${count(usage.window)} · ${percent} %`, percent };
}

export function diffTotals(files: DiffFile[]): { files: number; additions: number; deletions: number } {
  return files.reduce(
    (totals, file) => ({
      files: totals.files + 1,
      additions: totals.additions + file.additions,
      deletions: totals.deletions + file.deletions,
    }),
    { files: 0, additions: 0, deletions: 0 },
  );
}

/**
 * Lo que ocupó la última tarea de la corrida que lo informó (el host lo deja en su resultado). Si la
 * última no lo dijo (un agente por CLI), no hay dato: mostrar el de otra sería mostrar otra ventana.
 */
export function codeRunContext(run: Pick<CodeRun, "tasks"> | null | undefined): ContextUsage | null {
  const tasks = run?.tasks ?? [];
  const last = [...tasks].reverse().find((task) => task.result && typeof task.result === "object");
  const result = (last?.result ?? null) as { context_used?: unknown; context_window?: unknown } | null;
  const used = result?.context_used;
  if (typeof used !== "number" || used <= 0) return null;
  const window = result?.context_window;
  return { used, window: typeof window === "number" && window > 0 ? window : null };
}
