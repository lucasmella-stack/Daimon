import { CHAT_BASE_URL } from '../hooks/useChat';
import { jsonHostHeaders } from './http';

const MAX_DIFF_CHARS = 6000;

// Este pedido no lleva la ficha de la persona (`app/profile.ts`), a propósito:
// escribir un mensaje de commit no depende de quién es, y lo que no hace falta
// no se manda.
const SYSTEM_PROMPT =
  'Sos un generador de mensajes de commit. Respondés SOLO el mensaje, en formato ' +
  'conventional commits (tipo(scope): descripción), en español, primera línea de ' +
  'máximo 72 caracteres, sin comillas, sin markdown y sin explicaciones. Podés ' +
  'agregar hasta dos líneas más de detalle si el cambio lo amerita.';

/** Prompt para el modelo: status + diff recortado para no reventar el contexto. */
export function buildCommitPrompt(status: string, diff: string): string {
  const clippedDiff =
    diff.length > MAX_DIFF_CHARS ? `${diff.slice(0, MAX_DIFF_CHARS)}\n[diff truncado]` : diff;
  return [
    'Cambios pendientes (git status --porcelain):',
    status.trim() || '(vacío)',
    '',
    'Diff contra HEAD:',
    clippedDiff.trim() || '(sin diff)',
    '',
    'Escribí el mensaje de commit para estos cambios.',
  ].join('\n');
}

/** Limpia la respuesta del LLM: fences, comillas y máximo 3 líneas útiles. */
export function extractCommitMessage(raw: string): string {
  let text = raw.trim();
  text = text.replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/, '').trim();
  text = text.replace(/^["'`]+/, '').replace(/["'`]+$/, '').trim();
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join('\n');
}

/** Pide al LLM local un mensaje de commit; null si no hay respuesta usable. */
export async function requestCommitMessage(model: string, prompt: string): Promise<string | null> {
  const res = await fetch(`${CHAT_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: jsonHostHeaders(),
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: prompt },
      ],
      stream: false,
      temperature: 0.3,
      max_tokens: 120,
    }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const content = data.choices?.[0]?.message?.content;
  if (!content) return null;
  const message = extractCommitMessage(content);
  return message || null;
}
