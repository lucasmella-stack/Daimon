/**
 * Un turno al que se le cortó la conexión a mitad de camino. La PC guarda el pedido antes de contestar (el
 * evento `user`) y el turno sigue corriendo allá aunque el teléfono se quede sin internet: ese mensaje salió, y
 * devolverlo a la caja hacía mandarlo dos veces. Acá se relee la charla hasta que termine.
 */
interface TurnMessage {
  id: string;
  role: string;
  status: string;
}

export interface TurnTrace {
  /** El pedido que la PC ya guardó; `null` si no llegó a guardarlo. */
  askedId: string | null;
  /** Llegó el final del turno: la respuesta o su falla. */
  ended: boolean;
}

export const NEW_TRACE: TurnTrace = { askedId: null, ended: false };

export function traceTurn(trace: TurnTrace, event: { type: string; message?: { id: string } }): TurnTrace {
  if (event.type === "user" || event.type === "retry") return { ...trace, askedId: event.message?.id ?? trace.askedId };
  if (event.type === "done" || event.type === "error") return { ...trace, ended: true };
  return trace;
}

/** Salió pero no se vio terminar. */
export function wasCut(trace: TurnTrace): trace is TurnTrace & { askedId: string } {
  return trace.askedId !== null && !trace.ended;
}

export const FOLLOW_EVERY_MS = 3000;
/** Lecturas fallidas seguidas antes de rendirse: unos dos minutos sin red. */
export const FOLLOW_MAX_FAILURES = 40;

export const CUT_LOST = "Se cortó la conexión y no hay noticias de la PC. El mensaje salió: la respuesta queda en esta charla.";
export const CUT_NO_ANSWER = "Se cortó la conexión y la respuesta no llegó a guardarse. Volvé a pedirla.";

/** Relee hasta que la PC termine el turno y devuelve la charla y la respuesta. Tira si no vuelve la conexión. */
export async function followTurn<M extends TurnMessage>({
  askedId,
  read,
  live = () => true,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: {
  askedId: string;
  read: () => Promise<{ messages: M[]; busy: boolean }>;
  /** `false` cuando ya nadie espera (se cerró la pantalla): se deja de releer. */
  live?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
}): Promise<{ messages: M[]; reply: M | null } | null> {
  let failures = 0;
  while (live()) {
    try {
      const { messages, busy } = await read();
      failures = 0;
      if (!busy) {
        const asked = messages.findIndex((message) => message.id === askedId);
        const answer = asked < 0 ? undefined : messages.slice(asked + 1).find((message) => message.role === "assistant");
        if (!answer) throw new NoAnswer(CUT_NO_ANSWER);
        return { messages, reply: answer.status === "ok" ? answer : null };
      }
    } catch (error) {
      if (error instanceof NoAnswer) throw error;
      failures += 1;
      if (failures >= FOLLOW_MAX_FAILURES) throw new Error(CUT_LOST, { cause: error });
    }
    await sleep(FOLLOW_EVERY_MS);
  }
  return null;
}

class NoAnswer extends Error {}
