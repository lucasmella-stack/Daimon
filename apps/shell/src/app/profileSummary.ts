/**
 * El resumen de una respuesta de "Daimon pregunta": una o dos líneas para la ficha.
 *
 * Sólo con el **modelo local** (decisión de Lucas, 15/10/2026): hasta la revisión no
 * se sabe qué casilleros van con candado, así que nada de lo que la persona cuenta
 * sale de la máquina antes de que lo vea. El pedido no lleva la ficha (como
 * `commitMessage.ts`): resumir una respuesta no depende de quién es.
 *
 * Sin modelo local, si falla o si tarda más de `SUMMARY_TIMEOUT_MS`, queda lo que la
 * persona dijo. Una respuesta ya corta no se resume.
 */
import { CHAT_BASE_URL } from '../hooks/useChat';
import { jsonHostHeaders } from './http';
import { MAX_PROFILE_ENTRY_CHARS } from './profile';

export const SUMMARY_TIMEOUT_MS = 15_000;
/** Lo que ya entra en una línea de la ficha no se manda a resumir. */
const SHORT_ENOUGH = 140;

const SYSTEM_PROMPT =
  'Reescribís la respuesta de una persona como un dato breve para su ficha: una o dos ' +
  'líneas, en primera persona, en español, sin inventar nada que no haya dicho, sin ' +
  'comillas, sin markdown y sin explicaciones. Respondés sólo el dato.';

export interface SummaryOptions {
  /** El modelo local; sin él, queda tal cual. */
  localModel: string | null;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Limpia lo que contesta el modelo: comillas, fences, y no más de dos líneas ni del largo de la ficha. */
export function cleanSummary(raw: string): string {
  const text = raw
    .trim()
    .replace(/^```[a-z]*\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  return text
    .split('\n')
    // Las comillas, de cada línea: el modelo a veces cita renglón por renglón.
    .map((line) => line.trim().replace(/^["'«`]+/, '').replace(/["'»`]+$/, '').trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(' ')
    .slice(0, MAX_PROFILE_ENTRY_CHARS);
}

export async function summarizeAnswer(question: string, answer: string, options: SummaryOptions): Promise<string> {
  const literal = answer.trim().slice(0, MAX_PROFILE_ENTRY_CHARS);
  if (!options.localModel || literal.length <= SHORT_ENOUGH) return literal;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? SUMMARY_TIMEOUT_MS);
  try {
    const res = await (options.fetchImpl ?? fetch)(`${CHAT_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: jsonHostHeaders(),
      signal: controller.signal,
      body: JSON.stringify({
        model: options.localModel,
        local_model: options.localModel,
        // Sólo la máquina: el host no escala a la nube un turno pedido como local.
        routing_mode: 'local',
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `Pregunta: ${question}\nRespuesta: ${literal}` },
        ],
        stream: false,
        temperature: 0.2,
        max_tokens: 90,
        knowledge: false,
        // Lo contestado en la ficha puede llevar candado: el resumen no lo copia a misMEM.
        remember: false,
      }),
    });
    if (!res.ok) return literal;
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const summary = cleanSummary(data.choices?.[0]?.message?.content ?? '');
    return summary || literal;
  } catch {
    return literal;
  } finally {
    clearTimeout(timer);
  }
}
