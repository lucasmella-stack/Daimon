/** Lo que devuelve `POST /v1/browser/agent` (ver `browser_agent.run_browser_agent`). */
export interface BrowserAgentResult {
  /** Siempre viene: lo que encontró, o por qué no pudo. */
  answer?: string;
  /** Si se pidió la nube y contestó el modelo local. */
  model_note?: string;
  /** El modelo que manejó el navegador. */
  model?: string;
  steps?: Array<{ answer?: string }>;
}

/**
 * El texto que muestra el panel al terminar. Antes, sin respuesta, decía «Listo.» y no se sabía
 * si había encontrado algo; ahora el host siempre contesta y, si no, se dice que no hubo respuesta.
 */
export function browserAgentAnswer(result: BrowserAgentResult | null): string {
  if (!result) return "No pude completar la tarea.";
  const answer =
    result.answer?.trim() ||
    [...(result.steps ?? [])].reverse().find((step) => step?.answer?.trim())?.answer?.trim() ||
    "No encontré una respuesta.";
  return result.model_note ? `${answer}\n${result.model_note}` : answer;
}
