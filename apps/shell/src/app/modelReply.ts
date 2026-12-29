/** Lo que contesta el host a un pedido suelto (`stream: false`). */
export interface CompletionWire {
  choices?: Array<{ message?: { content?: string }; finish_reason?: string | null }>;
}

/** Los cierres en que escribió un modelo; el segundo es el local, porque falló la nube. */
const ANSWERED = ['stop', 'cloud_unavailable'];

/**
 * Lo que escribió el modelo, o `null` si no contestó ninguno.
 *
 * Sin un modelo encendido el host igual responde 200, con la explicación escrita para la Charla. Como
 * mensaje de commit, dato de la ficha o aviso espontáneo es un disparate.
 */
export function modelReply(data: CompletionWire): string | null {
  const choice = data.choices?.[0];
  if (choice?.finish_reason && !ANSWERED.includes(choice.finish_reason)) return null;
  return choice?.message?.content?.trim() || null;
}
