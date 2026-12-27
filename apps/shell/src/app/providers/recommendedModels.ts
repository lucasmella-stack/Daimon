/**
 * Los modelos de la nube recomendados para cada tarea, con la medición que lo respalda.
 *
 * Sólo entra lo medido: proveedor, modelo exacto, tarea y número. Lo que no se midió no lleva estrella aunque
 * «debería andar». Para sumar uno, medirlo con `scripts/banco_hablationx_modelos.py` (o el banco de su tarea)
 * y anotar acá el resultado con su fecha.
 */

export type RecommendedTask = "hablationx" | "charla" | "codigo" | "vision";

export interface Recommendation {
  /** El id del proveedor de la conexión (`deepseek`, `openrouter`…): el mismo nombre en otro no se midió. */
  provider: string;
  model: string;
  task: RecommendedTask;
  /** El número que lo respalda, para la persona. */
  why: string;
}

export const TASK_NAMES: Record<RecommendedTask, string> = {
  hablationx: "Hablationx (manejar la compu)",
  charla: "la charla",
  codigo: "código",
  vision: "visión",
};

export const RECOMMENDED: readonly Recommendation[] = [
  {
    provider: "deepseek",
    model: "deepseek-flash",
    task: "hablationx",
    why: "9 de 9 tareas bien en 0,6 s por vuelta (20/12; Gemma local: 0 de 9)",
  },
];

/** Las recomendaciones de un modelo en una conexión de ese proveedor. */
export function recommendationsFor(provider: string | undefined, model: string): Recommendation[] {
  if (!provider) return [];
  return RECOMMENDED.filter((entry) => entry.provider === provider && entry.model === model);
}

/** Lo que dice la estrella al pasar el mouse o con lector de pantalla. */
export function starLabel(entries: Recommendation[]): string {
  return `Recomendado para ${entries.map((entry) => `${TASK_NAMES[entry.task]}: ${entry.why}`).join("; ")}`;
}
