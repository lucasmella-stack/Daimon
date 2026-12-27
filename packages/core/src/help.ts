/**
 * La ayuda de Daimon: la persona señala algo y Daimon explica para qué sirve. La misma pregunta y la
 * misma consigna en el escritorio (pasar el mouse y hacer clic) y en el teléfono (mantener apretado;
 * ). Cada app le pasa su mapa: las pantallas no son las mismas.
 */

import { failure, type BotsClientOptions } from "./bots";

export interface HelpTarget {
  /** Cómo se llama: etiqueta accesible, título o texto visible. */
  label: string;
  /** Qué es, en castellano: botón, pestaña, interruptor… */
  kind: string;
  /** La región con nombre donde está (p. ej. "Salud del equipo"), si hay. */
  region: string;
  /** El texto de alrededor, para dar contexto (recortado). */
  text: string;
}

export function helpQuestion(target: HelpTarget, section: string): string {
  const where = [section && `la sección ${section}`, target.region && `la parte "${target.region}"`].filter(Boolean).join(", en ");
  return (
    `En la app Daimon, la persona señaló un ${target.kind} llamado "${target.label}"` +
    (where ? `, en ${where}` : "") +
    (target.text ? `. Alrededor dice: "${target.text}"` : "") +
    `. Explicale para qué sirve y cómo se usa.`
  );
}

/** La consigna de la ayuda, con el mapa de la app que la persona está usando. */
export function helpSystemPrompt(appMap: string): string {
  return (
    "Estás enseñando a usar la app Daimon: la persona señala algo de la pantalla y vos le explicás para qué sirve y cómo se usa. " +
    "Respondé en español rioplatense, en 2 o 3 oraciones, sin markdown ni listas. Si con lo que ves no alcanza para saber qué hace, " +
    "decí lo que se deduce del nombre y del lugar, sin inventar funciones. Así está armada la app:\n" +
    appMap
  );
}

/** Lo que se dice si el modelo no contestó. */
export const HELP_NO_ANSWER = "No pude preguntarle al modelo ahora. Probá de nuevo en un rato.";

/**
 * Le pregunta a la Ayuda del host (`POST /v1/phone/help`): el mismo turno del chat que la ayuda del
 * escritorio, sin módulos de conocimiento (la pregunta es sobre la app). `null` si no contestó.
 */
export async function askHelp(options: BotsClientOptions, system: string, question: string): Promise<string | null> {
  const base = typeof options.baseUrl === "function" ? options.baseUrl() : options.baseUrl;
  const res = await options.fetch(`${base}/v1/phone/help`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(options.headers?.() ?? {}) },
    body: JSON.stringify({ system, question }),
  });
  if (!res.ok) throw await failure(res, "La ayuda no pudo preguntarle al modelo");
  const data = (await res.json()) as { answer?: string | null };
  return data.answer?.trim() || null;
}
